/**
 * 全局电平动画驱动：**整个应用只有这一个 rAF 循环**（引用计数，多组件复用不叠加）。
 *
 * 每帧把电平写成 CSS 变量（`--lvl-rms/low/mid/high/beat` 与 12 路 `--lvl-b*`，值域 0..1），
 * 由 CSS 里的 `calc()` 消费。**不 setState、不触发重渲染**——动画走合成层，
 * 60fps 也不会把 React 拖进每帧渲染。
 *
 * 数据来源分两级（见 README「真实播放」）：
 *  - 有 AnalyserNode → 真实 FFT/时域 RMS，外加 `readSpectrum` 的对数分带（每档再做自校准归一）；
 *  - 没有（jsdom、AudioContext 不可用、建图失败）→ 若存在可选本地 envelope.peaks 则按
 *    currentTime 插值，否则回落中性/实时权重；动画仍有内容且不报错。
 *    注意：连包络都没有时频带是**常数**——宁可不抖，也不给一条与音频无关的正弦。
 *  - prefers-reduced-motion / motion=off / fx=off → 冻结为中性值（音频照常出声）。
 */

import { useEffect } from 'react';
import { envelopeOf, type TrackEnvelope } from '../lib/audioAssets';
import { audioEngine } from '../lib/audioEngine';
import { WAVE_BANDS, bandCenterHz, pulseWeight, waveBandVar } from '../lib/wave';
import { currentTrackOf, usePlayerStore } from '../store/playerStore';

/* 权重曲线住在 lib/wave.ts（频谱画布 spectrumViz 同一条），这里转出以保持既有引用不变 */
export { pulseWeight };

export interface LevelFrame {
  rms: number;
  low: number;
  mid: number;
  high: number;
  beat: number;
  /** 对数分带频谱（长度 WAVE_BANDS，0..1）→ `--lvl-b*`，逐条驱动 .wave__bar 的律动 */
  bands: number[];
}

/** 标量通道名（bands 单独写，见 writeLevelVars） */
const VAR_NAMES: readonly ('rms' | 'low' | 'mid' | 'high' | 'beat')[] = ['rms', 'low', 'mid', 'high', 'beat'];

/** 起振快、衰减慢：脉冲有打击感，回落不生硬 */
const ATTACK = 0.45;
const RELEASE = 0.12;
/** 暂停 / 未就绪时每帧向 0 收敛 */
const DECAY = 0.86;

/* 频带通道比标量通道要"跟手"：起振一帧到位，回落比 rms 快，踩点才不会被抹平 */
const BAND_ATTACK = 0.5;
const BAND_RELEASE = 0.18;
/**
 * 每档自校准（AGC）系数。真机读数（Audius 流、48kHz、5–6s 窗口）：12 档的**绝对**电平挤在
 * 0.24–0.67，低频档 p05/p50/p95 = 0.24/0.27/0.28——拿 raw 直接喂 CSS 的 .78–1.16 刻度，
 * 一秒只挪 0.02 scaleY，就是用户报的「几乎不动」。同一批读数里按本档平均偏差折算的 z 是
 * p50 0.9 / p95 4.2 / p99 17.6：节奏信息确实在，只是量纲是「比本档平时响几倍偏差」。
 * 所以参照系换成这一档自己的均值与平均偏差；绝对响度另由 presence 闸门保留（静段真的收拢）。
 */
const AGC_MEAN_K = 0.006;
/** 偏差跟踪快于均值：段落切换后 ~1s 内重新校准，又不至于跟着单个拍点跑 */
const AGC_DEV_K = 0.02;
/** 偏差下限：本档均值的 6%，再夹一个绝对地板，免得死静段把量化噪声放大成抖动 */
const AGC_DEV_REL = 0.06;
const AGC_DEV_ABS = 0.008;
/** z 的中位数（「这一档平时的偏离度」），减掉它才把常态落到刻度中段而不是偏上 */
const Z_CENTER = 0.9;
/** 0.13/单位 z：z≈4（实测 p95）接近满幅，常态落在 0.5 上下，于是强拍顶到顶、静段收到底 */
const SHAPE_GAIN = 0.13;
/** presence 闸门：档内「均值 + 偏差」达到这个量级才算真有内容，静音时整排收拢 */
const PRESENCE_REF = 0.16;
/** 拍点脉冲只统计低频那几档的正向 z 增量（底鼓/军鼓住的地方） */
const PULSE_BANDS = 4;
/** 单档单帧最多贡献这么大地基增量：一次毛刺（实测 onset 最大值 161）不许把脉冲钉在顶上 */
const ONSET_STEP_CAP = 6;
/**
 * 拍点刻度。onset 已经按「本档自己的平均偏差」归一，量纲与母带响度无关，所以直接用一个
 * 固定参照换算：实测分布 p50 0.02 / p80 0.08 / p95 0.14，取 0.14 为满幅 ⇒ 拍间回到 0.1 以下、
 * 只有真正的起振才把脉冲打满。（早先用 onset 的慢速均值做分母，得到的是「一直是 0.5 的直流」，
 * 看着就是整排鼓包不动。）
 */
const PULSE_REF = 0.14;
const FLUX_ATTACK = 0.65;
const FLUX_RELEASE = 0.14;
/**
 * 谱形与拍点两路各占多少。给拍点留大头不是妥协：响度归一化的成品里「谁在响」变得很慢
 * （分带能量在 0.5 附近飘），只有起振是每 0.4–0.5s 一次的强事件——把上沿让给它，
 * 竖条才在踩点那一下弹起、拍间落回，而不是整排挂在中段轻微发亮。
 */
const SHAPE_MIX = 0.5;
/** 脉冲往每档上叠的上限比例（低频吃满、高频吃四成，见 pulseWeight） */
const PULSE_MIX = 0.55;
/** 写 CSS 的最小变化量：所有通道都低于它就跳过整帧（频带每帧都在动，实际很少命中） */
const LEVEL_WRITE_EPS = 0.004;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function approachTo(prev: number, next: number, attack: number, release: number): number {
  return prev + (next - prev) * (next > prev ? attack : release);
}

function approach(prev: number, next: number): number {
  return approachTo(prev, next, ATTACK, RELEASE);
}

/**
 * 冻结 / 首帧之前的中性频带：不是 0（0 会让整排竖条塌成一条线），而是一条
 * 从低频档到高频档缓降的安静谱形——与真实频谱的宏观形状一致，界面才不会「一片平地」。
 */
export const NEUTRAL_BANDS: readonly number[] = Object.freeze(
  Array.from({ length: WAVE_BANDS }, (_, i) => Number((0.44 - i * 0.012).toFixed(3))),
);

/** 冻结态：不是 0（0 会让均衡器塌成一条线），而是「安静时在播」的中性观感 */
export const NEUTRAL_LEVELS: LevelFrame = {
  rms: 0.32,
  low: 0.4,
  mid: 0.3,
  high: 0.22,
  beat: 0,
  bands: [...NEUTRAL_BANDS],
};

/** 包络插值电平：4Hz 的 peaks 线性内插，三段按频带常识加权 */
export function levelsFromEnvelope(peaks: number[], fps: number, t: number): BandFallback {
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

/* ---------- 频带律动通道 ---------- */

/** 无 analyser 时的频带回落输入：只有总电平与三条宽带 */
type BandFallback = Pick<LevelFrame, 'rms' | 'low' | 'mid' | 'high'>;

/**
 * 带中心频率在三条实测宽带（low≈20–160Hz、mid≈160Hz–2k、high≈2k–8k）之间对数插值。
 * 8k 以上按 high 的 0.85 收尾——真实高频内容少，硬抬到 1 只会让右端一条直线。
 */
function bandFromAnchors(hz: number, l: BandFallback): number {
  if (hz <= 160) return l.low;
  if (hz <= 2000) return l.low + (l.mid - l.low) * (Math.log(hz / 160) / Math.log(2000 / 160));
  if (hz <= 8000) return l.mid + (l.high - l.mid) * (Math.log(hz / 2000) / Math.log(4));
  return l.high * 0.85;
}

/** 把 rms/low/mid/high 摊成 WAVE_BANDS 档（导出给单测：回落形状要能脱离 rAF 断言） */
export function bandsFromLevels(l: BandFallback, bands = WAVE_BANDS): number[] {
  const out: number[] = new Array(bands);
  for (let i = 0; i < bands; i++) out[i] = clamp01(bandFromAnchors(bandCenterHz(i, bands), l));
  return out;
}

const bandRaw = new Float32Array(WAVE_BANDS);
const bandMean = new Float32Array(WAVE_BANDS);
const bandDev = new Float32Array(WAVE_BANDS);
/** 上一帧的归一化偏差 z，用于「本帧比平时跳了多少」的拍点检测 */
const bandZPrev = new Float32Array(WAVE_BANDS);
const bandLevel = new Float32Array(WAVE_BANDS);
let pulseLevel = 0;

function resetBandState(): void {
  bandRaw.fill(0);
  bandMean.fill(0);
  bandDev.fill(0);
  bandZPrev.fill(0);
  for (let i = 0; i < WAVE_BANDS; i++) bandLevel[i] = NEUTRAL_BANDS[i] ?? 0;
  pulseLevel = 0;
}

/**
 * 算一帧频带（返回新数组，调用方拿到的是快照而非共享缓冲）。
 *
 * 每一步都对着真机读数设计：
 *  1. `readSpectrum` 给出 12 档对数分带的绝对能量——用它自己的慢速均值/平均偏差（AGC）
 *     折算成「这一档比平时响多少」的 z，于是各档都在自己刻度的中段起伏、强拍顶到上沿，
 *     而不是低频档永远贴着 0.3；
 *  2. `presence` 闸门（本档均值 + 偏差）把「这一档此刻到底有没有内容」乘回去，
 *     静音或只有贝斯的段落右端真的会收拢，不是人人都满幅抖；
 *  3. 拍点脉冲＝低频几档正向 z 增量的均值（响度归一化的成品里 RMS 几乎不变，
 *     但底鼓在「相对本档平时的偏差」上是一根尖峰），按「低频吃满、高频吃四成」叠上去。
 *
 * `live` 为假（暂停 / 无曲目 / 被拦截）时整组向 0 收敛，与标量通道同一套衰减口径；
 * analyser 缺席时用 rms/low/mid/high 摊出来的形状顶上——若那三个本身是常数，频带也就是常数。
 */
export function computeWaveBands(live: boolean, fallback: BandFallback): number[] {
  const out: number[] = new Array(WAVE_BANDS);
  if (!live) {
    /* 与 live 分支同一套映射，只把两路都按帧衰减：暂停那一帧不许因为换了公式而跳一下 */
    for (let i = 0; i < WAVE_BANDS; i++) {
      bandLevel[i] = bandLevel[i] * DECAY;
      bandRaw[i] = 0;
      bandZPrev[i] = 0;
    }
    pulseLevel = pulseLevel * DECAY;
    for (let i = 0; i < WAVE_BANDS; i++) {
      out[i] = clamp01(bandLevel[i] * SHAPE_MIX + pulseLevel * PULSE_MIX * pulseWeight(i));
    }
    return out;
  }
  const real = audioEngine.readSpectrum(bandRaw);
  if (!real) {
    const shaped = bandsFromLevels(fallback);
    for (let i = 0; i < WAVE_BANDS; i++) bandRaw[i] = shaped[i];
  }
  let onset = 0;
  for (let i = 0; i < WAVE_BANDS; i++) {
    const v = clamp01(bandRaw[i]);
    /* 均值与偏差都是慢速量：它们描述「这一档平时的样子」，所以拍点才会显形成偏离 */
    const m = bandMean[i] + (v - bandMean[i]) * AGC_MEAN_K;
    bandMean[i] = m;
    const d = bandDev[i] + (Math.abs(v - m) - bandDev[i]) * AGC_DEV_K;
    bandDev[i] = d;
    const devEff = Math.max(d, m * AGC_DEV_REL, AGC_DEV_ABS);
    const z = (v - m) / devEff;
    if (real && i < PULSE_BANDS) {
      const dz = z - bandZPrev[i];
      if (dz > 0) onset += Math.min(dz, ONSET_STEP_CAP);
    }
    bandZPrev[i] = z;
    const shape = clamp01(0.5 + (z - Z_CENTER) * SHAPE_GAIN);
    const presence = clamp01((m + d) / PRESENCE_REF);
    bandLevel[i] = approachTo(bandLevel[i], shape * presence, BAND_ATTACK, BAND_RELEASE);
  }
  /* 只有真频谱才喂脉冲：回落形状是插值出来的，拿它算差分等于凭空造拍点 */
  pulseLevel = approachTo(
    pulseLevel,
    real ? clamp01(onset / PULSE_BANDS / PULSE_REF) : 0,
    FLUX_ATTACK,
    FLUX_RELEASE,
  );
  for (let i = 0; i < WAVE_BANDS; i++) {
    out[i] = clamp01(bandLevel[i] * SHAPE_MIX + pulseLevel * PULSE_MIX * pulseWeight(i));
  }
  return out;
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

/** 标量通道的平滑态（频带有自己的 bandLevel 缓冲，见 computeWaveBands） */
const smoothed: Omit<LevelFrame, 'bands'> = { rms: 0.32, low: 0.4, mid: 0.3, high: 0.22, beat: 0 };
let lastWritten: LevelFrame | null = null;

/** 计算一帧电平（导出给单测：不依赖 rAF 就能断言真实电平与包络回落） */
export function computeLevelFrame(): LevelFrame {
  if (levelsFrozen()) return { ...NEUTRAL_LEVELS, bands: [...NEUTRAL_BANDS] };
  const store = usePlayerStore.getState();
  const track = currentTrackOf(store);
  const env = track ? envelopeOf(track.id) : undefined;
  const t = audioEngine.getState() === 'unsupported' ? store.time : audioEngine.getCurrentTime();
  const live = store.playing && !!track && audioEngine.getState() !== 'blocked';

  let raw: Omit<LevelFrame, 'bands'>;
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
  return { ...smoothed, bands: computeWaveBands(live, smoothed) };
}

function bandsClose(prev: readonly number[] | undefined, next: readonly number[]): boolean {
  if (!prev || prev.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) if (Math.abs(prev[i] - next[i]) >= LEVEL_WRITE_EPS) return false;
  return true;
}

/** 写 CSS 变量；与上一帧几乎相同就跳过，省掉无谓的样式失效 */
export function writeLevelVars(frame: LevelFrame): void {
  const prev = lastWritten;
  if (prev && VAR_NAMES.every((k) => Math.abs(prev[k] - frame[k]) < LEVEL_WRITE_EPS) && bandsClose(prev.bands, frame.bands)) {
    return;
  }
  lastWritten = { ...frame, bands: [...frame.bands] };
  const root = document.documentElement;
  root.style.setProperty('--lvl-rms', frame.rms.toFixed(3));
  root.style.setProperty('--lvl-low', frame.low.toFixed(3));
  root.style.setProperty('--lvl-mid', frame.mid.toFixed(3));
  root.style.setProperty('--lvl-high', frame.high.toFixed(3));
  root.style.setProperty('--lvl-beat', frame.beat.toFixed(3));
  for (let i = 0; i < frame.bands.length; i++) {
    root.style.setProperty(waveBandVar(i), frame.bands[i].toFixed(3));
  }
}

let subscribers = 0;
let raf = 0;
let frozenApplied = false;

/* ---------- 逐帧订阅 ----------
   波浪线的脊线要**逐点**改高度，CSS 变量只能作用于整块元素，做不到 per-x，
   所以消费侧需要每帧拿到数值本身。这里不新增 rAF：订阅者挂在上面那唯一一条循环上。 */
type FrameListener = (frame: LevelFrame) => void;
const listeners = new Set<FrameListener>();

/**
 * 订阅每一帧的电平读数，返回退订函数。
 * 冻结态（`levelsFrozen()`）也会收到**恰好一帧**中性读数：否则消费侧会停在被冻结前
 * 那一帧的活形状上，看着像「关了动效还在动」。
 */
export function subscribeLevels(fn: FrameListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function notifyListeners(frame: LevelFrame): void {
  for (const fn of [...listeners]) fn(frame);
}

function step(): void {
  raf = requestAnimationFrame(step);
  const frozen = levelsFrozen();
  if (frozen) {
    /* 冻结态只写一次，之后完全不碰样式；订阅侧同样只收这一帧中性读数 */
    if (!frozenApplied) {
      frozenApplied = true;
      writeLevelVars(NEUTRAL_LEVELS);
      notifyListeners(NEUTRAL_LEVELS);
    }
    return;
  }
  frozenApplied = false;
  const frame = computeLevelFrame();
  writeLevelVars(frame);
  notifyListeners(frame);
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

/** 仅供测试与调试：手动跑一帧（订阅者同样收到，逐帧回路的测试不必去戳 rAF） */
export function pumpLevelFrame(): LevelFrame {
  const frame = computeLevelFrame();
  writeLevelVars(frame);
  notifyListeners(frame);
  return frame;
}

/** 仅供测试：复位模块级平滑状态、循环计数与逐帧订阅者 */
export function resetAudioLevels(): void {
  stop();
  subscribers = 0;
  frozenApplied = false;
  lastWritten = null;
  listeners.clear();
  smoothed.rms = NEUTRAL_LEVELS.rms;
  smoothed.low = NEUTRAL_LEVELS.low;
  smoothed.mid = NEUTRAL_LEVELS.mid;
  smoothed.high = NEUTRAL_LEVELS.high;
  smoothed.beat = NEUTRAL_LEVELS.beat;
  resetBandState();
}
