/**
 * 全局电平动画驱动：**整个应用只有这一个 rAF 循环**（引用计数，多组件复用不叠加）。
 *
 * 每帧把电平写成 CSS 变量（`--lvl-rms/low/mid/high/beat`，值域 0..1），
 * 由 CSS 里的 `calc()` 消费。**不 setState、不触发重渲染**——动画走合成层，
 * 60fps 也不会把 React 拖进每帧渲染。
 *
 * 数据来源分两级（见 README「真实播放」）：
 *  - 有 AnalyserNode → 真实 FFT/时域 RMS；
 *  - 没有（jsdom、AudioContext 不可用、建图失败）→ 用构建期 envelope.peaks 按 currentTime 插值，
 *    动画仍有内容且不报错。
 *  - prefers-reduced-motion / motion=off / fx=off → 冻结为中性值（音频照常出声）。
 */

import { useEffect } from 'react';
import { envelopeOf, type TrackEnvelope } from '../lib/audioAssets';
import { audioEngine } from '../lib/audioEngine';
import { currentTrackOf, usePlayerStore } from '../store/playerStore';

export interface LevelFrame {
  rms: number;
  low: number;
  mid: number;
  high: number;
  beat: number;
}

/** 冻结态：不是 0（0 会让均衡器塌成一条线），而是「安静时在播」的中性观感 */
export const NEUTRAL_LEVELS: LevelFrame = { rms: 0.32, low: 0.4, mid: 0.3, high: 0.22, beat: 0 };

const VAR_NAMES: readonly (keyof LevelFrame)[] = ['rms', 'low', 'mid', 'high', 'beat'];

/** 起振快、衰减慢：脉冲有打击感，回落不生硬 */
const ATTACK = 0.45;
const RELEASE = 0.12;
/** 暂停 / 未就绪时每帧向 0 收敛 */
const DECAY = 0.86;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function approach(prev: number, next: number): number {
  return prev + (next - prev) * (next > prev ? ATTACK : RELEASE);
}

/** 包络插值电平：4Hz 的 peaks 线性内插，三段按频带常识加权 */
export function levelsFromEnvelope(peaks: number[], fps: number, t: number): Omit<LevelFrame, 'beat'> {
  const n = peaks.length;
  if (n === 0) return { rms: 0, low: 0, mid: 0, high: 0 };
  const step = fps > 0 ? 1 / fps : 1;
  const pos = Math.max(0, Math.min(n - 1, t / step));
  const i = Math.floor(pos);
  const frac = pos - i;
  const a = clamp01(peaks[i] ?? 0);
  const b = clamp01(peaks[Math.min(n - 1, i + 1)] ?? a);
  const v = a + (b - a) * frac;
  /* 纯插值会让三根均衡器条等高，叠一个与时间相关的确定性权重把它们拉开 */
  const w = Math.sin(t * 6.283 * 0.7) * 0.5 + 0.5;
  return {
    rms: v,
    low: clamp01(v * (0.82 + w * 0.18)),
    mid: clamp01(v * (0.68 + (1 - w) * 0.22)),
    high: clamp01(v * (0.46 + w * 0.12)),
  };
}

/**
 * 拍点相位包络：拍点瞬间为 1，拍间按幂次回落。
 * beats 缺失时按 bpm 推算，再退化为跟随 rms 的伪拍点。
 */
export function beatEnvelope(env: TrackEnvelope | undefined, t: number, rms: number): number {
  if (!(t > 0)) return 0;
  const beats = env?.beats;
  if (beats && beats.length >= 2) {
    let lo = 0;
    let hi = beats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (beats[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    const last = beats[lo - 1];
    const next = beats[lo] ?? (last ?? 0) + (60 / (env?.bpm || 120));
    const span = next - (last ?? 0);
    if (!(span > 0) || last === undefined) return clamp01(rms);
    const phase = clamp01((t - last) / span);
    return Math.pow(1 - phase, 2.4);
  }
  const bpm = env?.bpm ?? 120;
  if (bpm > 0) {
    const span = 60 / bpm;
    return Math.pow(1 - ((t % span) / span), 2.4);
  }
  return clamp01(rms);
}

/**
 * 动画是否应冻结（音频不受影响）。
 * 注意 store 里 motion 轴的语义：`motion === true` 表示「关闭动效」（html[data-motion=off]），
 * `fx === false` 表示「关闭炫彩特效」（html[data-fx=off]）——与 usePlayerTheme 保持一致。
 */
export function levelsFrozen(): boolean {
  const s = usePlayerStore.getState();
  if (s.motion || !s.fx) return true;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

const smoothed: LevelFrame = { ...NEUTRAL_LEVELS };
let lastWritten: LevelFrame | null = null;

/** 计算一帧电平（导出给单测：不依赖 rAF 就能断言真实电平与包络回落） */
export function computeLevelFrame(): LevelFrame {
  if (levelsFrozen()) return { ...NEUTRAL_LEVELS };
  const store = usePlayerStore.getState();
  const track = currentTrackOf(store);
  const env = envelopeOf(track.id);
  const t = audioEngine.getState() === 'unsupported' ? store.time : audioEngine.getCurrentTime();
  const live = store.playing && audioEngine.getState() !== 'blocked';

  let raw: LevelFrame;
  if (audioEngine.hasAnalyser()) {
    const lv = audioEngine.readLevels();
    raw = { ...lv, beat: live ? beatEnvelope(env, t, lv.rms) : 0 };
  } else {
    const peaks = env?.peaks;
    const lv = peaks && peaks.length > 0
      ? levelsFromEnvelope(peaks, env?.fps ?? 4, t)
      : { rms: live ? 0.45 : 0, low: live ? 0.5 : 0, mid: live ? 0.42 : 0, high: live ? 0.3 : 0 };
    raw = { ...lv, beat: live ? beatEnvelope(env, t, lv.rms) : 0 };
  }

  if (!live) {
    /* 暂停时平滑衰减到 0，而不是瞬间归零 */
    smoothed.rms = smoothed.rms * DECAY;
    smoothed.low = smoothed.low * DECAY;
    smoothed.mid = smoothed.mid * DECAY;
    smoothed.high = smoothed.high * DECAY;
    smoothed.beat = smoothed.beat * DECAY;
  } else {
    smoothed.rms = approach(smoothed.rms, clamp01(raw.rms));
    smoothed.low = approach(smoothed.low, clamp01(raw.low));
    smoothed.mid = approach(smoothed.mid, clamp01(raw.mid));
    smoothed.high = approach(smoothed.high, clamp01(raw.high));
    smoothed.beat = approach(smoothed.beat, clamp01(raw.beat));
  }
  return { ...smoothed };
}

/** 写 CSS 变量；与上一帧几乎相同就跳过，省掉无谓的样式失效 */
export function writeLevelVars(frame: LevelFrame): void {
  const prev = lastWritten;
  if (prev && VAR_NAMES.every((k) => Math.abs(prev[k] - frame[k]) < 0.004)) return;
  lastWritten = { ...frame };
  const root = document.documentElement;
  root.style.setProperty('--lvl-rms', frame.rms.toFixed(3));
  root.style.setProperty('--lvl-low', frame.low.toFixed(3));
  root.style.setProperty('--lvl-mid', frame.mid.toFixed(3));
  root.style.setProperty('--lvl-high', frame.high.toFixed(3));
  root.style.setProperty('--lvl-beat', frame.beat.toFixed(3));
}

let subscribers = 0;
let raf = 0;
let frozenApplied = false;

function step(): void {
  raf = requestAnimationFrame(step);
  const frozen = levelsFrozen();
  if (frozen) {
    /* 冻结态只写一次，之后完全不碰样式 */
    if (!frozenApplied) {
      frozenApplied = true;
      writeLevelVars(NEUTRAL_LEVELS);
    }
    return;
  }
  frozenApplied = false;
  writeLevelVars(computeLevelFrame());
}

function start(): void {
  if (raf !== 0) return;
  raf = requestAnimationFrame(step);
}

function stop(): void {
  if (raf === 0) return;
  cancelAnimationFrame(raf);
  raf = 0;
}

/** 挂载电平驱动（引用计数，全局恒定一个 rAF 循环） */
export function useAudioLevels(): void {
  useEffect(() => {
    subscribers += 1;
    start();
    return () => {
      subscribers = Math.max(0, subscribers - 1);
      if (subscribers === 0) stop();
    };
  }, []);
}

/** 仅供测试与调试：手动跑一帧 */
export function pumpLevelFrame(): LevelFrame {
  const frame = computeLevelFrame();
  writeLevelVars(frame);
  return frame;
}

/** 仅供测试：复位模块级平滑状态与循环计数 */
export function resetAudioLevels(): void {
  stop();
  subscribers = 0;
  frozenApplied = false;
  lastWritten = null;
  Object.assign(smoothed, NEUTRAL_LEVELS);
}
