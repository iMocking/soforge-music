import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { CSSProperties } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIO_ELEMENT_ID, audioEngine } from '../lib/audioEngine';
import { pumpLevelFrame, resetAudioLevels } from '../hooks/useAudioLevels';
import { playDurationOf, usePlayerStore } from '../store/playerStore';
import { resetPlayerStore } from '../test/utils';
import { SpectrumCanvas } from './SpectrumCanvas';

/**
 * 频谱画布宿主的接线契约（算法本体在 `lib/spectrumViz.test.ts`）：
 *  1. 读到真谱 ⇒ 写 `html[data-viz-live]="1"` 并开始画；读不到 ⇒ 落回 0，把这一行交还 CSS 静态柱；
 *  2. 关炫彩 / 波浪线形态 ⇒ 交还（画布被 CSS 撤下，接管标志留着会让这一行两头都没有）；
 *  3. 减弱动效 ⇒ 只摆一张静帧，且同尺寸同皮肤不重画；seek 换了播放头要重画；
 *  4. 卸载 ⇒ 一定交还，不给下一个挂载留脏轴；
 *  5. 帧**来自那条唯一的电平循环**（`subscribeLevels`），宿主自己不再起 rAF。
 *
 * 所以这里的驱动原语是 `pumpLevelFrame()`（电平侧公开的同一颗手动帧），而不是戳 rAF。
 * jsdom 的两个坑都要自己填：`HTMLCanvasElement.getContext('2d')` 不装 `canvas` 包就拿不到
 * 上下文（这里换成记账用的假上下文），而布局盒恒为 0（照 PlayerPage.test 的做法 stub
 * `getBoundingClientRect`，`--wave-h` 由挂载位所在那一行的内联样式给）。
 */

const srcDir = dirname(fileURLToPath(import.meta.url));
const stylesDir = resolve(srcDir, '../styles');

let el: HTMLAudioElement | null = null;
const paint = { clear: 0, round: 0, gradient: 0 };

function fakeContext() {
  const ctx = {
    fillStyle: '' as unknown,
    globalCompositeOperation: 'source-over',
    setTransform: () => {},
    clearRect: () => {
      paint.clear += 1;
    },
    beginPath: () => {},
    roundRect: () => {
      paint.round += 1;
    },
    fill: () => {},
    fillRect: () => {},
    save: () => {},
    restore: () => {},
    createLinearGradient: () => {
      paint.gradient += 1;
      return { addColorStop: () => {} };
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
}

/** 把画布摆进一个 `.wave` 兄弟位置，并给它能量到的行宽与行高（jsdom 自己算不出布局） */
function mountRow() {
  const view = render(
    <div data-testid="row" style={{ '--wave-h': '46px', padding: '12px 20px' } as CSSProperties}>
      <SpectrumCanvas />
      <div className="wave__bars" data-testid="bars" />
    </div>,
  );
  const row = view.getByTestId('row');
  row.getBoundingClientRect = () =>
    ({ width: 400, height: 70, left: 0, top: 0, right: 400, bottom: 70, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  /* 挂载本身不给帧：电平循环的 rAF 在测试里不被泵，第一帧由下面的 pumpLevelFrame 手动送 */
  return view;
}

/** 建好音频图并交出「按帧改写谱形」的 analyser 桩（与 useAudioLevels.test 同一个接缝） */
async function withAnalyser(fill = 180): Promise<void> {
  audioEngine.resetEngine();
  el = document.createElement('audio');
  el.id = AUDIO_ELEMENT_ID;
  document.body.appendChild(el);
  audioEngine.attach(el);
  audioEngine.loadTrack('t1', '/audio/t1.mp3');
  await audioEngine.ensureStarted();
  const analyser = window.__soforgeAudio?.analyser as unknown as
    | { getByteFrequencyData: (out: Uint8Array) => void }
    | undefined;
  if (!analyser) throw new Error('音频图没接上，拿不到 analyser');
  analyser.getByteFrequencyData = (out: Uint8Array) => out.fill(fill);
}

const live = () => document.documentElement.dataset.vizLive;

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  audioEngine.resetEngine();
  resetAudioLevels();
  usePlayerStore.getState().setPlaying(true);
  delete document.documentElement.dataset.vizLive;
  paint.clear = paint.round = paint.gradient = 0;
  fakeContext();
});

afterEach(() => {
  cleanup();
  resetAudioLevels();
  audioEngine.resetEngine();
  el?.remove();
  el = null;
  vi.restoreAllMocks();
  delete document.documentElement.dataset.vizLive;
});

describe('SpectrumCanvas · 接管与交还', () => {
  it('读到真谱：接管这一行并开始画（画布尺寸按行宽与 --wave-h 定）', async () => {
    await withAnalyser();
    const view = mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    expect(live()).toBe('1');
    /* 400 − 左右内边距 40 = 360px 行宽，行高读 --wave-h 的 46px */
    const canvas = view.container.querySelector('canvas') as HTMLCanvasElement;
    expect(canvas.width).toBe(360);
    expect(canvas.height).toBe(46);
    expect(paint.clear).toBeGreaterThan(0);
    /* 360px ⇒ 56 根（lib/wave 的 barCountForWidth），梳齿至少每人一根 */
    expect(paint.round).toBeGreaterThanOrEqual(56);
  });

  it('没有音频图（jsdom / 建图失败）：不接管，静态柱继续顶着这一行', () => {
    mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    expect(audioEngine.hasAnalyser()).toBe(false);
    expect(live()).toBe('0');
    /* 也不该烧画布：没有真谱就没有可画的东西，交还比画一片平地诚实 */
    expect(paint.clear).toBe(0);
  });

  it('拿不到 2d 上下文（老浏览器 / 未装 canvas 包的 jsdom）：整块不启动，连接管轴都不写', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    /* 轴缺省 = 与落码前逐字一致（viz.css 的 .viz--now 默认 display:none 已经够静态柱显形） */
    expect(live()).toBeUndefined();
    expect(paint.clear).toBe(0);
  });

  it('关掉炫彩：画布被 CSS 撤下，接管标志必须一起落回（否则这一行两头都没有）', async () => {
    await withAnalyser();
    mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    expect(live()).toBe('1');
    /* 关炫彩让电平循环进入冻结态（只通知一帧），所以这里靠 store 订阅补上那一次交还 */
    act(() => usePlayerStore.getState().setFx(false));
    expect(live()).toBe('0');
  });

  it('波浪线形态：那一行还是 SVG 包络，画布不参与', async () => {
    await withAnalyser();
    mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    expect(live()).toBe('1');
    /* 线形态不冻结动画，交还发生在下一帧 */
    act(() => usePlayerStore.getState().setWave('line'));
    pumpLevelFrame();
    expect(live()).toBe('0');
  });

  it('卸载把轴写回 0 并退订，不给下一个挂载留接管标志', async () => {
    await withAnalyser();
    const view = mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    expect(live()).toBe('1');
    view.unmount();
    expect(live()).toBe('0');
    const before = paint.clear;
    /* 退订之后再来的帧不该画到一块已经离开 DOM 的画布上 */
    pumpLevelFrame();
    pumpLevelFrame();
    expect(paint.clear).toBe(before);
  });
});

describe('SpectrumCanvas · 冻结态与进度', () => {
  it('减弱动效：接管但只画一张静帧，重复帧不再烧画布', () => {
    act(() => usePlayerStore.getState().setMotion(true));
    mountRow();
    pumpLevelFrame();
    expect(live()).toBe('1');
    const after = paint.clear;
    expect(after).toBeGreaterThan(0);
    pumpLevelFrame();
    pumpLevelFrame();
    /* 皮肤、尺寸、曲目、条数都没变 ⇒ 静帧只画一次（设计稿 stillKey 同一口径） */
    expect(paint.clear).toBe(after);
  });

  it('减弱动效且没有静止包络：不接管（平地不是「这首歌的波形」）', () => {
    act(() => usePlayerStore.getState().setMotion(true));
    /* 摘掉当前曲目的包络，模拟远端曲目还没算出波形 */
    act(() => {
      usePlayerStore.setState((st) => {
        const list = [...st.tracks];
        const cur = st.order[st.idx];
        if (cur !== undefined && list[cur]) list[cur] = { ...list[cur], wave: [] };
        return { tracks: list };
      });
    });
    mountRow();
    pumpLevelFrame();
    expect(live()).toBe('0');
  });

  it('减弱动效且没在出声：交还静态柱（画布不挂着接管标志画一条平地）', () => {
    act(() => {
      usePlayerStore.getState().setMotion(true);
      usePlayerStore.getState().setPlaying(false);
    });
    mountRow();
    pumpLevelFrame();
    /* 静止判据与 WaveProgress 同源：没在出声就不由画布表达，那一行由 CSS 静态柱压平成同一条带 */
    expect(live()).toBe('0');
    expect(paint.clear).toBe(0);
  });

  it('动画态暂停：仍由画布顶着这一行（平带由内核的静止因子画出来）', async () => {
    await withAnalyser();
    mountRow();
    pumpLevelFrame();
    pumpLevelFrame();
    expect(live()).toBe('1');
    act(() => usePlayerStore.getState().setPlaying(false));
    pumpLevelFrame();
    /* 关动效那一支才交还；跑帧这一支继续接管，否则 CSS 柱子会带着另一套高度插进来 */
    expect(live()).toBe('1');
    expect(paint.clear).toBeGreaterThan(0);
  });

  it('冻结态下 seek 也要重画静帧（播放头是这一行的进度反馈，不能停在原地）', () => {
    act(() => usePlayerStore.getState().setMotion(true));
    mountRow();
    pumpLevelFrame();
    const after = paint.clear;
    expect(after).toBeGreaterThan(0);
    const total = playDurationOf(usePlayerStore.getState());
    expect(total).toBeGreaterThan(0);
    /* 冻结态没有下一帧可等：这一次重画只能由 store 订阅送进来 */
    act(() => usePlayerStore.getState().seek(total / 2));
    expect(paint.clear).toBeGreaterThan(after);
  });
});

describe('viz.css 与接线（样式表在 vitest 里不参与断言，按文本锁）', () => {
  const css = () => readFileSync(resolve(stylesDir, 'viz.css'), 'utf8');
  const host = () => readFileSync(resolve(srcDir, 'SpectrumCanvas.tsx'), 'utf8');

  it('静态柱与画布互斥：接管那一刻才隐藏 .wave__bars', () => {
    const text = css();
    expect(text).toMatch(/html\[data-viz-live="1"\][\s\S]{0,40}\.wave__bars\s*\{\s*display:\s*none/);
    /* 画布默认不显示，等 live 才接管——两端任何一侧漏了这一闸，
       都会出现「画布与静态柱各占一行高」或「空白进度条」 */
    expect(text).toMatch(/\.viz--now\s*\{[^}]*display:\s*none/);
    expect(text).toMatch(/html\[data-viz-live="1"\][\s\S]{0,40}\.viz--now\s*\{\s*display:\s*block/);
    expect(text).toMatch(/\.viz--now\s*\{[^}]*height:\s*var\(--wave-h\)/);
    expect(text).toMatch(/html\[data-fx="off"\][\s\S]{0,20}\.viz\s*\{\s*display:\s*none/);
    expect(text).toMatch(/html\[data-wave="line"\][\s\S]{0,20}\.viz--now\s*\{\s*display:\s*none/);
    /* 样式表里不该有第二份色值副本：颜色只在 lib/spectrumViz 解析令牌 */
    expect(text).not.toMatch(/rgba?\(|#[0-9a-f]{3,8}\b/i);
    expect(text).not.toContain('--viz-');
  });

  it('宿主不自己起 rAF，帧挂在电平循环上（README 口径：全应用唯一一条动画循环）', () => {
    const src = host();
    expect(src).not.toMatch(/requestAnimationFrame|cancelAnimationFrame/);
    expect(src).toContain('subscribeLevels');
    /* 订阅者要能保证那条循环在跑：引用计数由 hook 自己加 */
    expect(src).toContain('useAudioLevels()');
  });

  it('main.tsx 引了 viz.css，且排在 player.css 之后', () => {
    const main = readFileSync(resolve(srcDir, '../main.tsx'), 'utf8');
    const at = main.indexOf("import './styles/viz.css'");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeGreaterThan(main.indexOf("import './styles/player.css'"));
  });

  it('WaveProgress 把画布放在静态柱之前（左边缘对齐那一排）', () => {
    const wave = readFileSync(resolve(srcDir, 'WaveProgress.tsx'), 'utf8');
    const at = wave.indexOf('<SpectrumCanvas />');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(wave.indexOf('className="wave__bars"'));
    expect(wave).toContain("from './SpectrumCanvas'");
  });
});
