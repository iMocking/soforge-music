import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WaveProgress } from './WaveProgress';
import { resetPlayerStore } from '../test/utils';
import { usePlayerStore } from '../store/playerStore';
import { pumpLevelFrame, resetAudioLevels } from '../hooks/useAudioLevels';
import { WAVE_BANDS, WAVE_RIDGE, bandOfIndex, waveBandVar } from '../lib/wave';

/**
 * 竖条律动的**接线**锁：hooks/useAudioLevels 每帧往 <html> 写 12 档 `--lvl-b*`，
 * 但只有当每条 `.wave__bar` 真的按位置绑上 `--lv: var(--lvl-bN)`，那 12 档才有消费者。
 * 少一次绑定（例如改了 bandOfIndex 却没重发内联样式）会让整排退回总电平，
 * 表现就是「律动又不动了」——CSS 与单测都看不见，只能在这里锁住 DOM 侧。
 */
describe('WaveProgress · 律动通道绑定', () => {
  beforeEach(() => {
    resetPlayerStore();
  });
  afterEach(() => {
    cleanup();
  });

  it('每条竖条按位置绑定自己那一档频带变量与逐条静态增益', () => {
    usePlayerStore.getState().seek(30);
    const { container } = render(<WaveProgress />);
    const bars = Array.from(container.querySelectorAll<HTMLElement>('.wave__bar'));
    expect(bars.length).toBeGreaterThan(0);
    const n = bars.length;
    const bound = new Set<string>();
    bars.forEach((el, i) => {
      expect(el.style.getPropertyValue('--lv')).toBe(`var(${waveBandVar(bandOfIndex(i, n))})`);
      bound.add(el.style.getPropertyValue('--lv'));
      const amp = Number(el.style.getPropertyValue('--lv-amp'));
      expect(Number.isFinite(amp)).toBe(true);
      expect(amp).toBeGreaterThanOrEqual(0.55);
      expect(amp).toBeLessThanOrEqual(1);
    });
    /* 12 档全都有条接上，否则某一档改了 CSS 变量也没人显示 */
    expect(bound.size).toBe(WAVE_BANDS);
  });

  it('换曲重绑：包络与档位随曲目 id 一起换，不沿用上一首的形状', () => {
    const first = render(<WaveProgress />);
    const before = Array.from(first.container.querySelectorAll<HTMLElement>('.wave__bar')).map((el) =>
      el.style.getPropertyValue('height'),
    );
    first.unmount();
    const store = usePlayerStore.getState();
    store.playTrack(store.tracks[1] ?? store.tracks[0]);
    const second = render(<WaveProgress />);
    const after = Array.from(second.container.querySelectorAll<HTMLElement>('.wave__bar')).map((el) =>
      el.style.getPropertyValue('height'),
    );
    expect(after).toHaveLength(before.length);
    expect(after).not.toEqual(before);
    second.unmount();
  });

  it('没有曲目时不画竖条（空包络不再喂给 buildBars）', () => {
    resetPlayerStore({ seed: false });
    const { container } = render(<WaveProgress />);
    expect(container.querySelectorAll('.wave__bar')).toHaveLength(0);
  });
});

/**
 * 波浪线的逐帧律动接线锁：线形不像竖条能吃 CSS 变量——一条 `<path>` 是一个元素，
 * 「每个 x 各自多高」只能逐帧重写 `d`。几何本身在 `src/lib/wave.test.ts` 里锁，
 * 这里只锁链路：订阅全局那唯一一条 rAF → 已播层被重画 → 未播层不动 → 游标跟着同一条曲线。
 *
 * jsdom 没有可用的 rAF，驱动一律走导出的 `pumpLevelFrame()`（与循环体同一个
 * computeLevelFrame + notifyListeners），所以这几条断言验的是真链路而不是复刻品。
 */

/** 从写进 DOM 的 d 串独立还原采样点（每段 3 个控制坐标 + 1 个终点，第 0 与每第 3 个是曲线经过的点） */
function pathSamples(d: string): Array<[number, number]> {
  const nums = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pairs.push([nums[i], nums[i + 1]]);
  return pairs.filter((_, k) => k % 3 === 0);
}

interface Seg4 {
  s: [number, number];
  c1: [number, number];
  c2: [number, number];
  e: [number, number];
}

function pathSegments(d: string): Seg4[] {
  const all = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < all.length; i += 2) pairs.push([all[i], all[i + 1]]);
  const segs: Seg4[] = [];
  for (let i = 0; i + 3 < pairs.length; i += 3) {
    segs.push({ s: pairs[i], c1: pairs[i + 1], c2: pairs[i + 2], e: pairs[i + 3] });
  }
  return segs.length ? segs : [];
}

function cubicAt(a: number, b: number, c: number, dd: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t * t * t * dd;
}

/** 独立裁判：在还原出的贝塞尔上二分反解 x=target 再取 y，不复用 lib/wave 的求解器 */
function yOnRenderedPath(d: string, targetX: number): number {
  const segs = pathSegments(d);
  const seg = segs.find((s) => s.s[0] <= targetX && targetX <= s.e[0]) ?? segs[segs.length - 1];
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (cubicAt(seg.s[0], seg.c1[0], seg.c2[0], seg.e[0], mid) < targetX) lo = mid;
    else hi = mid;
  }
  return cubicAt(seg.s[1], seg.c1[1], seg.c2[1], seg.e[1], (lo + hi) / 2);
}

describe('WaveProgress · 波浪线逐帧律动', () => {
  beforeEach(() => {
    resetPlayerStore();
    act(() => usePlayerStore.getState().setWave('line'));
  });
  afterEach(() => {
    cleanup();
    resetAudioLevels();
  });

  const dOf = (container: HTMLElement, id: string): string =>
    container.querySelector('#' + id)?.getAttribute('d') ?? '';

  it('首帧之前已播层与未播层同源，吃过电平帧之后已播层被重画、未播层不动', () => {
    const { container } = render(<WaveProgress />);
    const idle = dOf(container, 'wavePathIdle');
    expect(idle).not.toBe('');
    expect(dOf(container, 'wavePathPlay')).toBe(idle);

    act(() => usePlayerStore.getState().setPlaying(true));
    const frame = pumpLevelFrame();
    const live = dOf(container, 'wavePathPlay');
    expect(frame.bands).toHaveLength(WAVE_BANDS);
    /* 电平静音时两者本来就该重合，所以先确认这一帧真的有内容可看 */
    expect(live).not.toBe(idle);
    expect(dOf(container, 'wavePathIdle')).toBe(idle);
  });

  it('律动只改高度：已播层与静态地图同横坐标、同点数', () => {
    const { container } = render(<WaveProgress />);
    act(() => usePlayerStore.getState().setPlaying(true));
    pumpLevelFrame();
    const idle = pathSamples(dOf(container, 'wavePathIdle'));
    const live = pathSamples(dOf(container, 'wavePathPlay'));
    expect(live).toHaveLength(idle.length);
    expect(live.map((p) => p[0])).toEqual(idle.map((p) => p[0]));
    /* 单侧脊线：所有采样点都在基线之上或贴地，没有一根穿过地板 */
    for (const [, y] of live) {
      expect(y).toBeLessThanOrEqual(WAVE_RIDGE.base + 0.05);
      expect(y).toBeGreaterThanOrEqual(WAVE_RIDGE.base - WAVE_RIDGE.max - 0.05);
    }
    expect(Math.max(...live.map((p) => WAVE_RIDGE.base - p[1]))).toBeGreaterThan(4);
  });

  it('逐帧跟随电平：换一个时刻再泵一帧，线形跟着变', () => {
    const { container } = render(<WaveProgress />);
    act(() => {
      usePlayerStore.getState().setPlaying(true);
      usePlayerStore.getState().seek(37);
    });
    const a = pumpLevelFrame();
    const dA = dOf(container, 'wavePathPlay');
    act(() => usePlayerStore.getState().seek(173));
    const b = pumpLevelFrame();
    const dB = dOf(container, 'wavePathPlay');
    /* 前提：这一对帧的电平确实不同（否则下面只是把同一条线比了两遍） */
    expect(a.bands.some((v, i) => Math.abs(v - b.bands[i]) > 1e-6)).toBe(true);
    expect(dB).not.toBe(dA);
    /* 但形状不是任意重画：横坐标一格没动，拖到哪儿还是哪儿 */
    expect(pathSamples(dB).map((p) => p[0])).toEqual(pathSamples(dA).map((p) => p[0]));
  });

  it('游标贴的是画出来的那条活线，不是静态地图', () => {
    const { container } = render(<WaveProgress />);
    act(() => {
      usePlayerStore.getState().setPlaying(true);
      usePlayerStore.getState().seek(61);
    });
    pumpLevelFrame();
    const live = dOf(container, 'wavePathPlay');
    const head = container.querySelector('#waveHead');
    expect(head).not.toBeNull();
    const cx = Number(head?.getAttribute('cx'));
    const cy = Number(head?.getAttribute('cy'));
    expect(Number.isFinite(cx)).toBe(true);
    /* DOM 两侧的写值都量化到 0.1，容差取量化半步再加二分残差 */
    expect(Math.abs(cy - yOnRenderedPath(live, cx))).toBeLessThan(0.2);
    /* 与静态地图不同高才有意义：贴的是活线 */
    const idleY = yOnRenderedPath(dOf(container, 'wavePathIdle'), cx);
    expect(Math.abs(cy - idleY)).toBeGreaterThan(0.05);
  });

  it('React 重渲染不把活曲线打回静态地图，且圆点按新位置重新贴线', () => {
    const { container } = render(<WaveProgress />);
    act(() => {
      usePlayerStore.getState().setPlaying(true);
      usePlayerStore.getState().seek(40);
    });
    pumpLevelFrame();
    const live = dOf(container, 'wavePathPlay');
    expect(live).not.toBe(dOf(container, 'wavePathIdle'));
    /* seek 触发一次真实重渲染（store.time → 游标 / clip / d），它必须沿用同一组活采样点 */
    act(() => usePlayerStore.getState().seek(120));
    expect(dOf(container, 'wavePathPlay')).toBe(live);
    const head = container.querySelector('#waveHead');
    const cx = Number(head?.getAttribute('cx'));
    expect(cx).toBeGreaterThan(120);
    expect(Math.abs(Number(head?.getAttribute('cy')) - yOnRenderedPath(live, cx))).toBeLessThan(0.2);
  });

  it('竖条款式不订阅线形重画：改的是 CSS 变量，path 保持静态地图', () => {
    const { container } = render(<WaveProgress />);
    act(() => {
      usePlayerStore.getState().setWave('bars');
      usePlayerStore.getState().setPlaying(true);
    });
    const idle = dOf(container, 'wavePathIdle');
    pumpLevelFrame();
    pumpLevelFrame();
    expect(dOf(container, 'wavePathPlay')).toBe(idle);
  });
});
