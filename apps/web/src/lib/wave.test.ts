import { describe, expect, it } from 'vitest';
import {
  barCountForWidth,
  buildBars,
  buildWaveLinePath,
  hash01,
  lineCountForWidth,
  smoothPath,
  waveIconName,
  waveLineYAt,
  waveSeed,
} from './wave';

const SRC = Array.from({ length: 16 }, (_, i) => 0.2 + (i % 5) * 0.12);
/* 满幅交替包络：最坏情形的切线溢出，用来验证「贴线」在极端输入下依旧成立 */
const ALT_SRC = Array.from({ length: 64 }, (_, i) => (i % 2 ? 1 : 0));

/* 把 M/C 指令拆成坐标对：每段 3 对，第 0 与每第 3 对是曲线经过的采样点 */
function pathPoints(d: string): Array<[number, number]> {
  return d
    .replace(/[MC]/g, ' ')
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(',').map(Number);
      return [x, y] as [number, number];
    });
}

interface Segment {
  start: [number, number];
  c1: [number, number];
  c2: [number, number];
  end: [number, number];
}

/* 直接从渲染出的 d 字符串还原每段三次贝塞尔，作为「线上真实 y」的裁判 */
function pathSegments(d: string): Segment[] {
  const pts = pathPoints(d);
  const segs: Segment[] = [];
  for (let i = 0; i + 3 < pts.length; i += 3) {
    segs.push({ start: pts[i], c1: pts[i + 1], c2: pts[i + 2], end: pts[i + 3] });
  }
  return segs;
}

function cubicAt(a: number, b: number, c: number, dd: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t * t * t * dd;
}

/* 独立实现：二分反解 x(t)=targetX 后取 y(t)，与 waveLineYAt 的算法互不引用 */
function yOnPath(segs: Segment[], targetX: number): number {
  const x = Math.min(1, Math.max(0, targetX / 1000)) * 1000;
  const seg = segs.find((s) => s.start[0] <= x && x <= s.end[0]) ?? segs[segs.length - 1];
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (cubicAt(seg.start[0], seg.c1[0], seg.c2[0], seg.end[0], mid) < x) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return cubicAt(seg.start[1], seg.c1[1], seg.c2[1], seg.end[1], t);
}

const RATIOS = [0, 0.13, 0.37, 0.5, 0.72, 0.9, 1];
const WIDTHS = [375, 720, 864, 1024, 1440];

describe('wave lib', () => {
  it('hash01 is deterministic and stays in [0, 1)', () => {
    const a = hash01(3, 42);
    expect(a).toBe(hash01(3, 42));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
    expect(hash01(4, 42)).not.toBe(a);
  });

  it('clamps bar and line counts to design range', () => {
    expect(barCountForWidth(100)).toBe(56);
    expect(barCountForWidth(10000)).toBe(190);
    expect(barCountForWidth(640)).toBe(100);
    expect(lineCountForWidth(100)).toBe(40);
    expect(lineCountForWidth(10000)).toBe(150);
    expect(lineCountForWidth(900)).toBe(100);
  });

  it('builds stable bars with phase period in 1050-2550ms', () => {
    const seed = waveSeed('t1');
    expect(seed).toBe('t1'.charCodeAt(0) + 't1'.charCodeAt(1));
    const bars = buildBars(SRC, 800, seed);
    expect(bars.length).toBe(barCountForWidth(800));
    expect(buildBars(SRC, 800, seed)).toEqual(bars);
    for (const b of bars) {
      expect(b.heightPct).toBeGreaterThanOrEqual(16);
      expect(b.heightPct).toBeLessThanOrEqual(100);
      expect(b.wd).toBeGreaterThanOrEqual(1050);
      expect(b.wd).toBeLessThanOrEqual(2550);
      expect(b.wdl).toBeLessThanOrEqual(0);
      expect(b.wdl).toBeGreaterThanOrEqual(-2600);
    }
    const other = buildBars(SRC, 800, seed + 1);
    expect(other[0].wd).not.toBe(bars[0].wd);
  });

  it('smoothPath emits cubic bezier segments', () => {
    expect(smoothPath([])).toBe('');
    expect(smoothPath([[0, 0]])).toBe('');
    const d = smoothPath([
      [0, 10],
      [10, 20],
      [20, 10],
    ]);
    expect(d.startsWith('M0.0,10.0C')).toBe(true);
    expect((d.match(/C/g) ?? []).length).toBe(2);
  });

  it('wave line path is one continuous stroke around the mid axis', () => {
    const d = buildWaveLinePath(SRC, 800);
    expect(d.startsWith('M')).toBe(true);
    expect(d).toContain('C');
    expect(d).not.toContain('Z');
    /* 单线：只有一条子路径，无竖直封口 */
    expect(d.split('M').length - 1).toBe(1);
    expect(d).toBe(buildWaveLinePath(SRC, 800));
    expect(buildWaveLinePath(SRC, 800, 3)).not.toBe(buildWaveLinePath(SRC, 800, 9));

    const samples = pathPoints(d).filter((_, i) => i % 3 === 0);
    expect(samples).toHaveLength(lineCountForWidth(800));
    expect(samples[0][0]).toBe(0);
    expect(samples[samples.length - 1][0]).toBe(1000);

    /* 线绕中轴上下摆动：两侧都得有点，且振幅不越出包络 */
    const ys = samples.map((p) => p[1]);
    expect(ys.some((y) => y < 50)).toBe(true);
    expect(ys.some((y) => y > 50)).toBe(true);
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
      expect(Math.abs(y - 50)).toBeLessThanOrEqual(48);
    }
    /* 控制点允许极小溢出，但整体仍贴着 viewBox */
    for (const [, y] of pathPoints(d)) {
      expect(y).toBeGreaterThan(-8);
      expect(y).toBeLessThan(108);
    }
  });

  it('waveLineYAt lands on the rendered bezier, not on the nearest sample point', () => {
    for (const src of [SRC, ALT_SRC]) {
      /* 采样点夹在 ±48，Catmull-Rom 切线最多让曲线鼓出 1 单位 */
      const bound = src === SRC ? 48 : 49;
      for (const width of WIDTHS) {
        for (const seed of [0, 5, 233]) {
          const d = buildWaveLinePath(src, width, seed);
          const segs = pathSegments(d);
          const samples = pathPoints(d).filter((_, i) => i % 3 === 0);
          expect(segs.length).toBe(lineCountForWidth(width) - 1);

          for (const q of RATIOS) {
            const expected = yOnPath(segs, q * 1000);
            const got = waveLineYAt(src, q, width, seed);
            expect(Number.isFinite(got)).toBe(true);
            /* 与同一条 Catmull-Rom 曲线的解析值对齐：游标贴线 */
            expect(Math.abs(got - expected)).toBeLessThan(1e-2);
            /* 振幅契约：不脱出包络 */
            expect(got).toBeGreaterThanOrEqual(50 - bound);
            expect(got).toBeLessThanOrEqual(50 + bound);
            /* 端点取采样点本身 */
            if (q === 0) expect(got).toBe(samples[0][1]);
            if (q === 1) expect(got).toBe(samples[samples.length - 1][1]);
          }
        }
      }
    }
  });

  it('waveLineYAt beats the old nearest-sample shortcut', () => {
    /* 符号交替让相邻采样点分居上下，旧实现「取最近点」的误差可达整段振幅 */
    const width = 1024;
    const d = buildWaveLinePath(SRC, width, 11);
    const segs = pathSegments(d);
    const samples = pathPoints(d).filter((_, i) => i % 3 === 0);
    const n = samples.length;
    let worstShortcut = 0;
    for (const q of RATIOS) {
      const onLine = yOnPath(segs, q * 1000);
      const nearest = samples[Math.min(n - 1, Math.round(q * (n - 1)))][1];
      worstShortcut = Math.max(worstShortcut, Math.abs(nearest - onLine));
      expect(Math.abs(waveLineYAt(SRC, q, width, 11) - onLine)).toBeLessThan(1e-2);
    }
    expect(worstShortcut).toBeGreaterThan(1);
  });

  it('waveLineYAt clamps dirty ratios and survives degenerate input', () => {
    const width = 800;
    expect(waveLineYAt(SRC, -1, width, 5)).toBe(waveLineYAt(SRC, 0, width, 5));
    expect(waveLineYAt(SRC, 2, width, 5)).toBe(waveLineYAt(SRC, 1, width, 5));
    expect(waveLineYAt(SRC, Number.NaN, width, 5)).toBe(waveLineYAt(SRC, 0, width, 5));
    expect(waveLineYAt(SRC, Number.POSITIVE_INFINITY, width, 5)).toBe(waveLineYAt(SRC, 1, width, 5));
    /* 采样点不足 2 个（宽度非有限 → lineCountForWidth 变 NaN）退回中轴，不抛错 */
    expect(waveLineYAt(SRC, 0.4, Number.NaN)).toBe(50);
    expect(() => buildWaveLinePath(SRC, Number.NaN)).not.toThrow();
    expect(buildWaveLinePath(SRC, Number.NaN)).toBe('');
    /* 空包络与全 0.5 包络同源 */
    expect(waveLineYAt([], 0.4)).toBe(waveLineYAt([0.5], 0.4));
    /* 单线形态下中轴不经过曲线，游标不该钉死在 50 */
    expect(waveLineYAt(SRC, 0.5, width, 5)).not.toBe(50);
    /* 确定性：同一输入两次调用逐位相等 */
    expect(waveLineYAt(SRC, 0.13, width, 5)).toBe(waveLineYAt(SRC, 0.13, width, 5));
    /* 全程扫描都不脱线 */
    const segs = pathSegments(buildWaveLinePath(SRC, width, 5));
    for (let i = 0; i <= 200; i++) {
      const q = i / 200;
      expect(Math.abs(waveLineYAt(SRC, q, width, 5) - yOnPath(segs, q * 1000))).toBeLessThan(1e-2);
    }
  });

  it('maps wave shape to icon names', () => {
    expect(waveIconName('bars')).toBe('waveform');
    expect(waveIconName('line')).toBe('wave-line');
  });
});
