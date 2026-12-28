import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetPlayerStore } from '../test/utils';
import { AUDIO_ELEMENT_ID, audioEngine } from '../lib/audioEngine';
import type { TrackEnvelope } from '../lib/audioAssets';
import { WAVE_BANDS, waveBandVar } from '../lib/wave';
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
const stylesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../styles');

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
  for (let i = 0; i < WAVE_BANDS; i++) root.style.removeProperty(waveBandVar(i));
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

describe('useAudioLevels · 频带律动通道（--lvl-b*）', () => {
  /** 建好音频图并交出「能按帧改写谱形」的 analyser 桩；返回设谱函数 */
  async function withAnalyser(): Promise<(fill: number) => void> {
    audioEngine.resetEngine();
    el = document.createElement('audio');
    el.id = AUDIO_ELEMENT_ID;
    document.body.appendChild(el);
    audioEngine.attach(el);
    audioEngine.loadTrack('t1', '/audio/t1.mp3');
    await audioEngine.ensureStarted();
    /* 调试句柄是官方出口（README「真实播放」），比给引擎再加一个 getter 划算 */
    const analyser = window.__soforgeAudio?.analyser as unknown as {
      getByteFrequencyData: (out: Uint8Array) => void;
    } | undefined;
    if (!analyser) throw new Error('音频图没接上，拿不到 analyser');
    expect(audioEngine.hasAnalyser()).toBe(true);
    usePlayerStore.getState().setPlaying(true);
    return (fill: number) => {
      analyser.getByteFrequencyData = (out: Uint8Array) => out.fill(fill);
    };
  }

  it('bandsFromLevels 把三条宽带摊成 12 档：低频档最响、值域 0..1', () => {
    const bands = levels.bandsFromLevels({ rms: 0.6, low: 0.7, mid: 0.45, high: 0.25 });
    expect(bands).toHaveLength(WAVE_BANDS);
    for (const v of bands) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    /* 第一档中心 ≈ 38Hz，整档落在 low 段 */
    expect(bands[0]).toBeCloseTo(0.7, 6);
    expect(bands[0]).toBeGreaterThan(bands[WAVE_BANDS - 1]);
  });

  it('pumpLevelFrame 写满 12 档变量，且各档互不相等（不是又一份总电平）', async () => {
    const setSpectrum = await withAnalyser();
    setSpectrum(140);
    const frame = levels.pumpLevelFrame();
    expect(frame.bands).toHaveLength(WAVE_BANDS);
    const vars = frame.bands.map((_, i) => root.style.getPropertyValue(waveBandVar(i)));
    for (const raw of vars) {
      expect(raw).not.toBe('');
      expect(Number(raw)).toBeGreaterThanOrEqual(0);
      expect(Number(raw)).toBeLessThanOrEqual(1);
    }
    expect(new Set(vars).size).toBeGreaterThan(1);
  });

  it('谱面抬升当帧就抬高读数：律动拿得到瞬态而非静止常数', async () => {
    const setSpectrum = await withAnalyser();
    setSpectrum(24);
    let before = 1;
    for (let i = 0; i < 40; i++) before = levels.pumpLevelFrame().bands[0];
    expect(before).toBeLessThan(0.12);
    setSpectrum(210);
    const after = levels.pumpLevelFrame().bands[0];
    expect(after - before).toBeGreaterThan(0.1);
    /* 脉冲按「低频吃满、高频吃四成」分配，右端不会被同一标量齐抬 */
    expect(levels.pulseWeight(0)).toBeCloseTo(1, 6);
    expect(levels.pulseWeight(WAVE_BANDS - 1)).toBeCloseTo(0.4, 6);
  });

  /* 用户报的「几乎不动」的真身：成品母带做过响度归一化，每档的**绝对**能量近乎常数
     （真机读数：低频档 p05/p50/p95 = 0.24/0.27/0.28），拿 raw 直接喂刻度一秒只挪 0.02 scaleY。
     夹具用 ±9% 的绝对调制复现那个形制，断言每档自校准把它折算成了可见的纵向位移。
     阈值两侧都有余量：当前实现在夹具内极差 0.333；把 shape 退回 raw×3.6、去掉 presence 闸门、
     再关掉起振路（也就是用户报障那一版的口径）后只剩 0.028。 */
  it('每档自校准：近乎常数的绝对能量也被折算成可见起伏', async () => {
    const setSpectrum = await withAnalyser();
    setSpectrum(66);
    for (let i = 0; i < 80; i++) levels.pumpLevelFrame();
    const probe = new Float32Array(WAVE_BANDS);
    const raw: number[] = [];
    const shown: number[] = [];
    for (let round = 0; round < 6; round++) {
      for (const v of [78, 66]) {
        setSpectrum(v);
        for (let i = 0; i < (v === 78 ? 3 : 9); i++) {
          shown.push(levels.pumpLevelFrame().bands[0]);
          audioEngine.readSpectrum(probe);
          raw.push(probe[0]);
        }
      }
    }
    const ptp = (a: number[]) => Math.max(...a) - Math.min(...a);
    /* raw 先自证非零：readSpectrum 返回的是布尔，读错返回值会静默得到 0 */
    expect(raw[0]).toBeGreaterThan(0);
    expect(ptp(raw)).toBeLessThan(0.05);
    expect(ptp(shown)).toBeGreaterThan(0.2);
  });
  it('暂停时频带与标量通道一起按帧衰减，不留在高位', async () => {
    const setSpectrum = await withAnalyser();
    setSpectrum(200);
    for (let i = 0; i < 20; i++) levels.pumpLevelFrame();
    usePlayerStore.getState().setPlaying(false);
    let v = 1;
    for (let i = 0; i < 90; i++) v = levels.pumpLevelFrame().bands[0];
    expect(v).toBeLessThan(0.02);
  });

  it('样式侧接线：base.css 给满 12 档初值，竖条规则经 --lv 消费档位', () => {
    const base = readFileSync(resolve(stylesDir, 'base.css'), 'utf8');
    const player = readFileSync(resolve(stylesDir, 'player.css'), 'utf8');
    for (let i = 0; i < WAVE_BANDS; i++) expect(base).toContain(`${waveBandVar(i)}:`);
    const barRule = /\.wave__bar\s*\{[^}]*\}/.exec(player)?.[0] ?? '';
    expect(barRule).toContain('--lv: var(--lvl-rms)');
    expect(barRule).toMatch(/transform:\s*scaleY\(calc\([^)]*var\(--lv\)/);
    /* 旧的 nth-child 分档让位给逐条 --lv-amp，留着会让同块竖条再次齐动 */
    expect(player).not.toMatch(/\.wave__bar:nth-child/);
  });
});
