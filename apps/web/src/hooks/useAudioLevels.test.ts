import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPlayerStore } from '../test/utils';
import { AUDIO_ELEMENT_ID, audioEngine } from '../lib/audioEngine';
import type { TrackEnvelope } from '../lib/audioAssets';
import { usePlayerStore } from '../store/playerStore';

/**
 * 电平驱动的回落链（任务 C/E：没有 AnalyserNode 也不能抛，动画还得有内容）：
 *   AnalyserNode 真实 FFT → envelope.peaks 按 currentTime 插值 → 中性值（冻结态）
 * 本文件不挂 React，直接测纯函数与一次 CSS 变量写入；阶段 1 契约用 mock 顶上，
 * 资产没生成时单测也照样跑。
 */
const stub = vi.hoisted(() => {
  const peaks = Array.from({ length: 80 }, (_, i) => 0.2 + ((i * 5) % 17) / 20);
  const beats = Array.from({ length: 60 }, (_, i) => i * 0.5);
  const envelope = {
    id: 't1',
    dur: 20,
    fps: 4,
    peaks,
    beats,
    bpm: 120,
    sections: [{ t: 0, label: 'intro', energy: 0.5 }],
  };
  return {
    peaks,
    beats,
    envelope,
    audioAssetsAvailable: () => true,
    envelopeOf: (id: string) => ({ ...envelope, id }),
    peaksOf: () => peaks,
    audioSrcOf: (id: string) => `/audio/${id}.mp3`,
    loadAudioAssets: () => Promise.resolve(),
  };
});

vi.mock('../lib/audioAssets', () => stub);

let levels: typeof import('./useAudioLevels');
let el: HTMLAudioElement | null = null;
const root = document.documentElement;

function setReducedMotion(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: on && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

/** 只摆时钟，不启播放：让 computeLevelFrame 稳定走「无 analyser」的包络分支 */
function atTime(sec: number) {
  audioEngine.resetEngine();
  el = document.createElement('audio');
  el.id = AUDIO_ELEMENT_ID;
  document.body.appendChild(el);
  audioEngine.attach(el);
  window.__soMedia.state(el).currentTime = sec;
  const store = usePlayerStore.getState();
  store.setPlaying(true);
  store.setTime(sec);
}

beforeEach(async () => {
  localStorage.clear();
  resetPlayerStore();
  audioEngine.resetEngine();
  setReducedMotion(false);
  levels = await import('./useAudioLevels');
  levels.resetAudioLevels();
});

afterEach(() => {
  levels.resetAudioLevels();
  audioEngine.resetEngine();
  el?.remove();
  for (const name of ['--lvl-rms', '--lvl-low', '--lvl-mid', '--lvl-high', '--lvl-beat']) {
    root.style.removeProperty(name);
  }
});

describe('useAudioLevels · 电平与包络回落', () => {
  it('包络插值：peaks 线性内插，值域 0..1，三条频带不全等高', () => {
    const { peaks } = stub;
    const a = levels.levelsFromEnvelope(peaks, 4, 1);
    const b = levels.levelsFromEnvelope(peaks, 4, 1.125);
    /* 4fps ⇒ 每 0.25s 一个采样，1.125s 正好落在两点正中 */
    expect(a.rms).toBeCloseTo(peaks[4], 6);
    expect(b.rms).toBeCloseTo((peaks[4] + peaks[5]) / 2, 6);
    for (const v of [a.rms, a.low, a.mid, a.high, b.low, b.mid, b.high]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(new Set([a.low.toFixed(3), a.mid.toFixed(3), a.high.toFixed(3)]).size).toBe(3);
    expect(levels.levelsFromEnvelope([], 4, 3)).toEqual({ rms: 0, low: 0, mid: 0, high: 0 });
  });

  it('拍点相位：踩点为 1、拍间幂次回落；beats 缺失时按 bpm 推算', () => {
    const env = stub.envelope as TrackEnvelope;
    expect(levels.beatEnvelope(env, 5, 0.4)).toBeCloseTo(1, 6);
    const mid = levels.beatEnvelope(env, 5.25, 0.4);
    const late = levels.beatEnvelope(env, 5.45, 0.4);
    expect(mid).toBeLessThan(0.6);
    expect(late).toBeLessThan(mid);
    /* beats 缺席也不能抛：bpm 120 ⇒ 每 0.5s 一拍 */
    const fallback = levels.beatEnvelope({ ...env, beats: [] }, 2.35, 0.4);
    expect(fallback).toBeGreaterThan(0);
    expect(fallback).toBeLessThanOrEqual(1);
    /* 契约允许整条 beats / bpm 都不给（节奏不明显的曲子）：按 120bpm 兜底，仍要有值 */
    const bare = { id: 'x', dur: 20, fps: 4, peaks: stub.peaks } as TrackEnvelope;
    expect(levels.beatEnvelope(bare, 2.35, 0.4)).toBeGreaterThan(0);
    expect(levels.beatEnvelope(undefined, 3, 0.62)).toBeGreaterThan(0);
    expect(levels.beatEnvelope(undefined, 0, 0.5)).toBe(0);
  });

  it('没有 AnalyserNode（jsdom / 建图失败）：不抛错，电平回落到包络', () => {
    atTime(3);
    expect(audioEngine.hasAnalyser()).toBe(false);
    const frame = levels.computeLevelFrame();
    expect(frame.rms).toBeGreaterThan(0.2);
    expect(frame.rms).toBeLessThanOrEqual(1);
    expect(frame.beat).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(frame.low + frame.mid + frame.high)).toBe(true);
  });

  it('pumpLevelFrame 把五个通道写成 :root 上的 CSS 变量（0..1），不碰 store', () => {
    atTime(2.5);
    const before = usePlayerStore.getState().time;
    const frame = levels.pumpLevelFrame();
    for (const [name, value] of [
      ['--lvl-rms', frame.rms],
      ['--lvl-low', frame.low],
      ['--lvl-mid', frame.mid],
      ['--lvl-high', frame.high],
      ['--lvl-beat', frame.beat],
    ] as const) {
      const raw = root.style.getPropertyValue(name);
      expect(raw).not.toBe('');
      expect(Number(raw)).toBeCloseTo(value, 3);
      expect(Number(raw)).toBeGreaterThanOrEqual(0);
      expect(Number(raw)).toBeLessThanOrEqual(1);
    }
    expect(usePlayerStore.getState().time).toBe(before);
  });

  it('设置里关动效 / 关特效 / 系统要求减少动态 → 冻结成中性值，音频链路不受影响', () => {
    atTime(3);
    const store = usePlayerStore.getState();
    /* 默认 data-motion=on、data-fx=on：动画应当是活的 */
    expect(levels.levelsFrozen()).toBe(false);

    store.setFx(false);
    expect(levels.levelsFrozen()).toBe(true);
    expect(levels.computeLevelFrame()).toEqual(levels.NEUTRAL_LEVELS);
    store.setFx(true);
    expect(levels.levelsFrozen()).toBe(false);

    /* store 的 motion 轴语义是「关闭动效」开关（html[data-motion=off]） */
    store.setMotion(true);
    expect(levels.levelsFrozen()).toBe(true);
    store.setMotion(false);
    expect(levels.levelsFrozen()).toBe(false);

    setReducedMotion(true);
    expect(levels.levelsFrozen()).toBe(true);
    expect(levels.computeLevelFrame().rms).toBe(levels.NEUTRAL_LEVELS.rms);
    setReducedMotion(false);
    /* 冻结只管动画：引擎状态、元素播放态都没被动过 */
    expect(audioEngine.getState()).toBe('idle');
    expect(el?.paused).toBe(true);
  });

  it('暂停时电平按帧衰减到 0，而不是瞬间归零', () => {
    atTime(3);
    const loud = levels.pumpLevelFrame().rms;
    expect(loud).toBeGreaterThan(0.2);
    usePlayerStore.getState().setPlaying(false);
    const first = levels.computeLevelFrame().rms;
    expect(first).toBeLessThan(loud);
    expect(first).toBeGreaterThan(0);
    let v = first;
    for (let i = 0; i < 60; i++) v = levels.computeLevelFrame().rms;
    expect(v).toBeLessThan(0.02);
  });
});
