import { describe, expect, it } from 'vitest';
import {
  barCountForWidth,
  bandCenterHz,
  bandEdgesHz,
  bandOfIndex,
  buildBars,
  buildWaveLinePath,
  hash01,
  lineCountForWidth,
  smoothPath,
  WAVE_BANDS,
  WAVE_BAND_HZ_HI,
  WAVE_BAND_HZ_LO,
  WAVE_RIDGE,
  WAVE_RIDGE_BEAT_LIFT,
  waveBandVar,
  waveIconName,
  ridgeGainAt,
  waveLinePoints,
  waveLineYAt,
  waveLineYAtPoints,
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

  /**
   * 本批推翻的旧口径（原断言逐字留在下面）：
   *   it('wave line path is one continuous stroke around the mid axis')
   *   expect(ys.some((y) => y < 50)).toBe(true);
   *   expect(ys.some((y) => y > 50)).toBe(true);
   * 「绕中轴上下摆动、两侧都得有点」是符号交替那版线形的定义，与参考图不符：实测底部波形带
   * 648 个采样列里 387 列的描边**下缘**恒落在同一条 y=88 上、69% 的列贴地 ≤1px，其余是稀疏的
   * 圆头峰——线形是「一条地板 + 向上起峰」的单侧脊线，地板下面没有线。
   */
  it('wave line path is a one-sided ridge standing on the baseline', () => {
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

    /* 单侧：所有采样点都在基线之上或贴地，一个都不许掉到地板下面 */
    const ys = samples.map((p) => p[1]);
    for (const y of ys) {
      expect(y).toBeLessThanOrEqual(WAVE_RIDGE.base);
      expect(y).toBeGreaterThanOrEqual(WAVE_RIDGE.base - WAVE_RIDGE.max);
    }
    const amps = ys.map((y) => WAVE_RIDGE.base - y);
    expect(Math.max(...amps)).toBeGreaterThan(10);
    expect(Math.min(...amps)).toBeLessThan(Math.max(...amps) / 2);
    /* 控制点允许极小溢出，但整体仍贴着 viewBox */
    for (const [, y] of pathPoints(d)) {
      expect(y).toBeGreaterThan(WAVE_RIDGE.base - WAVE_RIDGE.max - 12);
      expect(y).toBeLessThan(WAVE_RIDGE.base + 12);
    }
  });

  /* 恒定包络：用来锁「峰高分两段（阈值 + 陡升）」这条映射，而不是连续幂曲线 */
  const FLAT_ZERO = Array.from({ length: 24 }, () => 0);
  const FLAT_MID = Array.from({ length: 24 }, () => 0.5);
  const FLAT_TOP = Array.from({ length: 24 }, () => 1);

  /**
   * 本批第二次改口径（原断言逐字留在下面）：
   *   expect(mean(top) / mean(mid)).toBeGreaterThan(2.6);
   *   expect(mean(top) / mean(mid)).toBeLessThan(3.9);
   * 第一版只把 `env` 换成 `env^1.7`，浏览器普查设计稿的静态脊线得到 150 个采样点里 0 个贴地、
   * 中位幅 18/84——线是「一整条鼓包」，不是参考图的地板加稀峰。连续幂映射改指数改不出地板，
   * 地板来自阈值：`cut` 以下只给 `dead` 那一截缓坡。
   */
  it('ridge relief has a dead zone under the cut, then climbs steeply', () => {
    const ampOf = (src: number[]) => waveLinePoints(src, 900).map((p) => WAVE_RIDGE.base - p[1]);
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    /* 完全静音 = 只剩描边 */
    expect(mean(ampOf(FLAT_ZERO))).toBeCloseTo(WAVE_RIDGE.rest, 6);
    /* 阈值以下（0.5 < cut 0.55）：最多吃到缓坡顶，仍是贴地那一截 */
    const mid = ampOf(FLAT_MID);
    expect(Math.max(...mid)).toBeLessThan(WAVE_RIDGE.rest + WAVE_RIDGE.dead * 1.35);
    /* 满幅吃到 dead + shape 的主体：两档之比 ≈ 5.6，远大于连续幂映射的 3.25 */
    const top = ampOf(FLAT_TOP);
    expect(mean(top)).toBeGreaterThan(WAVE_RIDGE.rest + WAVE_RIDGE.dead + WAVE_RIDGE.shape * 0.8);
    expect(mean(top) / mean(mid)).toBeGreaterThan(4);
    /* 单调且上段更陡：0.6→0.9 只涨 0.3 的包络，高度却翻 3 倍以上（实测 14.5 → 47.5） */
    const m6 = mean(ampOf(Array.from({ length: 24 }, () => 0.6)));
    const m9 = mean(ampOf(Array.from({ length: 24 }, () => 0.9)));
    expect(m9).toBeGreaterThan(m6 * 2.5);
    /* 满幅（含 +12% 抖动）仍夹在上限内，既不顶穿 viewBox 顶部也不掉到地板下 */
    for (const a of top) {
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(WAVE_RIDGE.max);
    }
    /* 恒定包络仍然有起伏：±12% 确定性抖动让相邻点不等幅，线才不像尺子画的 */
    expect(new Set(top.map((v) => v.toFixed(2))).size).toBeGreaterThan(1);
  });

  /**
   * 参考图的性格落在「平滑的中段包络」上，所以这条用设计稿 `scripts/data.js:164` 的同一个
   * 生成器（均值实测 0.539），而不是用人为的极端输入：普查口径是列数占比，与参考图的
   * 387/648（60%）和「最高一枚 44 单位」直接对得上。
   */
  function mockEnvelope(seed: string, n: number): number[] {
    let s = 0;
    for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
    const out: number[] = [];
    for (let j = 0; j < n; j++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const r = (s >>> 8) / 16777216;
      const env = 0.42 + 0.58 * Math.abs(Math.sin((j / n) * Math.PI * 3.2 + (seed.length % 5)));
      out.push(Math.max(0.12, Math.min(1, (0.35 + r * 0.65) * env)));
    }
    return out;
  }

  it('a smooth mid-level envelope still reads as floor plus sparse crests', () => {
    const amps = waveLinePoints(mockEnvelope('t1云海尽处', 128), 900).map(
      (p) => WAVE_RIDGE.base - p[1],
    );
    const nearFloor = amps.filter((a) => a <= WAVE_RIDGE.rest + WAVE_RIDGE.dead * 1.2).length;
    /* 实测 53/100 贴地、16/100 起峰（≥30）、最高 57.9：断言留下余量，锁的是性格不是读数 */
    expect(nearFloor).toBeGreaterThan(amps.length * 0.45);
    expect(amps.filter((a) => a >= 30).length).toBeLessThan(amps.length / 4);
    expect(Math.max(...amps)).toBeGreaterThan(40);
    /* 地板是真的「平」：贴地那一截的落差只有描边宽度，不是一片乱草 */
    const floorHeights = amps.filter((a) => a <= WAVE_RIDGE.rest + WAVE_RIDGE.dead * 0.4);
    if (floorHeights.length > 4) {
      expect(Math.max(...floorHeights) - Math.min(...floorHeights)).toBeLessThan(4);
    }
  });

  it('waveLineYAt lands on the rendered bezier, not on the nearest sample point', () => {
    for (const src of [SRC, ALT_SRC]) {
      /* 本批改口径：采样点从「绕中轴 ±48」变成「贴着基线向上 0..max」。
         上限一侧实测不越界；下限一侧满幅交替（ALT_SRC 那种针状峰）时 Catmull-Rom 的切线会让曲线
         鼓到基线下 5.24 单位（`base+6` 是这轮扫 width×seed 的最大溢出），所以地板允许 6 的余量。 */
      const lo = WAVE_RIDGE.base - WAVE_RIDGE.max;
      const hi = WAVE_RIDGE.base + 6;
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
            expect(got).toBeGreaterThanOrEqual(lo);
            expect(got).toBeLessThanOrEqual(hi);
            /* 端点取采样点本身 */
            if (q === 0) expect(got).toBe(samples[0][1]);
            if (q === 1) expect(got).toBe(samples[samples.length - 1][1]);
          }
        }
      }
    }
  });

  it('waveLineYAt beats the old nearest-sample shortcut', () => {
    /* 包络落差让相邻采样点差到十几个单位，旧实现「取最近点」在段中点的误差随落差涨 */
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
    /* 采样点不足 2 个（宽度非有限 → lineCountForWidth 变 NaN）退回基线，不抛错 */
    expect(waveLineYAt(SRC, 0.4, Number.NaN)).toBe(WAVE_RIDGE.base);
    expect(() => buildWaveLinePath(SRC, Number.NaN)).not.toThrow();
    expect(buildWaveLinePath(SRC, Number.NaN)).toBe('');
    /* 空包络与全 0.5 包络同源 */
    expect(waveLineYAt([], 0.4)).toBe(waveLineYAt([0.5], 0.4));
    /* 基线不是曲线的必经点：0.5 处正起峰，游标不该钉死在地板上 */
    expect(waveLineYAt(SRC, 0.5, width, 5)).toBeLessThan(WAVE_RIDGE.base);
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

describe('wave lib · 律动分带', () => {
  it('bandEdgesHz 对数等分且首尾对齐声明的频区', () => {
    const [lo0] = bandEdgesHz(0);
    const [, hiLast] = bandEdgesHz(WAVE_BANDS - 1);
    expect(lo0).toBeCloseTo(WAVE_BAND_HZ_LO, 6);
    expect(hiLast).toBeCloseTo(WAVE_BAND_HZ_HI, 6);
    /* 等比：每档上边界 = 下一档下边界 */
    for (let i = 0; i < WAVE_BANDS - 1; i++) {
      expect(bandEdgesHz(i)[1]).toBeCloseTo(bandEdgesHz(i + 1)[0], 9);
    }
    /* 越界夹住而不是 NaN / 抛错 */
    expect(bandEdgesHz(-3)[0]).toBeCloseTo(WAVE_BAND_HZ_LO, 6);
    expect(bandEdgesHz(99)[1]).toBeCloseTo(WAVE_BAND_HZ_HI, 6);
    const c = bandCenterHz(4);
    expect(c).toBeGreaterThan(bandEdgesHz(4)[0]);
    expect(c).toBeLessThan(bandEdgesHz(4)[1]);
  });

  it('bandOfIndex 连续分块、单调不减、两端取到极值', () => {
    const n = barCountForWidth(1200);
    const bands: number[] = [];
    for (let i = 0; i < n; i++) bands.push(bandOfIndex(i, n));
    expect(bands[0]).toBe(0);
    expect(bands[n - 1]).toBe(WAVE_BANDS - 1);
    for (let i = 1; i < n; i++) expect(bands[i] - bands[i - 1]).toBeLessThanOrEqual(1);
    /* 每档都真的有人接，否则那一档的 CSS 变量改了也看不见 */
    expect(new Set(bands).size).toBe(WAVE_BANDS);
    expect(bandOfIndex(0, 0)).toBe(0);
    expect(bandOfIndex(3, 10, 1)).toBe(0);
  });

  it('buildBars 给每条配档号与静态增益，且同种子逐条可重放', () => {
    const seed = waveSeed('t1');
    const bars = buildBars(SRC, 1200, seed);
    expect(buildBars(SRC, 1200, seed)).toEqual(bars);
    const n = bars.length;
    bars.forEach((b, i) => {
      expect(b.band).toBe(bandOfIndex(i, n));
      expect(b.amp).toBeGreaterThanOrEqual(0.55);
      expect(b.amp).toBeLessThanOrEqual(1);
    });
    /* 同档内相邻条的增益不能全等——否则「分档」会退化成整块齐动 */
    const sameBand = bars.filter((b) => b.band === bars[0].band).map((b) => b.amp);
    expect(new Set(sameBand.map((v) => v.toFixed(3))).size).toBeGreaterThan(1);
    /* 换一首（换种子）形状不同 */
    expect(buildBars(SRC, 1200, seed + 13)[0].amp).not.toBe(bars[0].amp);
  });

  it('waveBandVar 与 CSS 侧的通道名同形制', () => {
    expect(waveBandVar(0)).toBe('--lvl-b0');
    expect(waveBandVar(WAVE_BANDS - 1)).toBe(`--lvl-b${WAVE_BANDS - 1}`);
  });
});

/**
 * 脊线的律动层：`WaveProgress` 每帧把 `hooks/useAudioLevels` 的同一组 12 档读数喂进
 * `waveLinePoints(..., { bands, lift })`，所以这里锁的是「逐帧改的是什么、不许改的是什么」。
 * 不许改的那件事是 x→时间（拖到哪儿就是哪儿）：律动只能动高度。
 */
describe('wave lib · 脊线律动', () => {
  const TOP = Array.from({ length: 24 }, () => 1);
  const RAMP = Array.from({ length: WAVE_BANDS }, (_, i) => i / (WAVE_BANDS - 1));
  /* `hooks/useAudioLevels` 的冻结 / 首帧之前那一路读数：不是 0，是一条缓降的安静谱形 */
  const NEUTRAL = Array.from({ length: WAVE_BANDS }, (_, i) => Number((0.44 - i * 0.012).toFixed(3)));

  /** 采样点 → 离基线多高（越大越起峰）；固定 width/seed，差值只可能来自 live */
  const amps = (src: number[], live?: { bands?: readonly number[] | null; mix?: number; lift?: number }) =>
    waveLinePoints(src, 900, 7, live).map((p) => WAVE_RIDGE.base - p[1]);
  const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
  const flat = (v: number) => Array.from({ length: WAVE_BANDS }, () => v);

  it('ridgeGainAt 档间连续插值，线形上不露 12 段等高台阶', () => {
    const n = lineCountForWidth(900);
    expect(ridgeGainAt(0, n, RAMP)).toBe(0);
    expect(ridgeGainAt(n - 1, n, RAMP)).toBe(1);
    let worstStep = 0;
    let plateau = 1;
    let run = 1;
    for (let i = 1; i < n; i++) {
      const step = ridgeGainAt(i, n, RAMP) - ridgeGainAt(i - 1, n, RAMP);
      worstStep = Math.max(worstStep, step);
      run = step === 0 ? run + 1 : 1;
      plateau = Math.max(plateau, run);
    }
    /* 按 `bandOfIndex` 取整分档会出现 9 点一段的等高原、段界一次跳 1/11；连续插值两头都不许出现 */
    expect(plateau).toBe(1);
    expect(worstStep).toBeLessThan(1 / (WAVE_BANDS - 1) / 2);
    /* 脏输入夹住而不是 NaN / 越界 */
    expect(ridgeGainAt(0, 0, RAMP)).toBe(0);
    expect(ridgeGainAt(9, 1, RAMP)).toBe(0);
    expect(ridgeGainAt(0, 2, [])).toBe(0);
    expect(ridgeGainAt(0, 2, [0.4])).toBe(0.4);
  });

  it('律动只改高度：横坐标仍是那条等距时间轴', () => {
    const stat = waveLinePoints(SRC, 900, 7);
    const live = waveLinePoints(SRC, 900, 7, { bands: RAMP });
    expect(live).toHaveLength(stat.length);
    for (let i = 0; i < stat.length; i++) expect(live[i][0]).toBe(stat[i][0]);
    /* lift 在夹取之后另加：只改 lift 时逐点位移恰好等于它 */
    const lifted = waveLinePoints(SRC, 900, 7, { bands: RAMP, lift: 3 });
    for (let i = 0; i < live.length; i++) {
      expect(lifted[i][0]).toBe(live[i][0]);
      expect(lifted[i][1]).toBeCloseTo(live[i][1] - 3, 9);
    }
    /* 电平确实在动：逐点高度与静态地图不同，且左右两端吃到的档不一样 */
    expect(live.some((p, i) => p[1] !== stat[i][1])).toBe(true);
  });

  it('没有电平可吃时退回静态地图（暂停、冻结、首帧之前都是这一态）', () => {
    const staticPath = buildWaveLinePath(SRC, 800, 5);
    expect(buildWaveLinePath(SRC, 800, 5, { bands: null })).toBe(staticPath);
    expect(buildWaveLinePath(SRC, 800, 5, { bands: [] })).toBe(staticPath);
    expect(buildWaveLinePath(SRC, 800, 5, {})).toBe(staticPath);
    /* 真的静音（全 0 档）也不是塌成零，而是整条脊按 liveMin 略塌，描边那截 rest 还在 */
    const quiet = amps(SRC, { bands: flat(0) });
    const base = amps(SRC);
    expect(quiet.every((a, i) => Math.abs(a - base[i] * WAVE_RIDGE.liveMin) < 1e-9)).toBe(true);
    expect(Math.min(...quiet)).toBeGreaterThan(WAVE_RIDGE.rest * WAVE_RIDGE.liveMin - 1e-9);
  });

  it('电平越高脊越高，顶到上限就夹住', () => {
    const quiet = amps(TOP, { bands: flat(0) });
    const loud = amps(TOP, { bands: flat(1) });
    expect(mean(loud)).toBeGreaterThan(mean(quiet) * 1.5);
    for (const a of loud) {
      expect(a).toBeLessThanOrEqual(WAVE_RIDGE.max);
      expect(a).toBeGreaterThanOrEqual(0);
    }
    /* 满幅包络 + 满电平必然撞夹子，否则 max 那道约束是死代码 */
    expect(Math.max(...loud)).toBe(WAVE_RIDGE.max);
    /* mix=0 与「吃到电平」不同源：它是把律动权重归零，只剩 liveMin 那一截 */
    const noMix = amps(TOP, { bands: flat(1), mix: 0 });
    expect(mean(noMix)).toBeCloseTo(mean(quiet), 6);
    expect(Math.max(...noMix)).toBeLessThan(WAVE_RIDGE.max);
    /* 冻结态（NEUTRAL_BANDS）离静态地图很近：观感是「安静时在播」，不是平地也不是爆峰 */
    const frozen = amps(TOP, { bands: NEUTRAL });
    const ratio = mean(frozen) / mean(amps(TOP));
    expect(ratio).toBeGreaterThan(1.02);
    expect(ratio).toBeLessThan(1.16);
  });

  it('游标沿活曲线取 y，与静态地图解得开', () => {
    const live = { bands: RAMP, lift: WAVE_RIDGE_BEAT_LIFT };
    const pts = waveLinePoints(SRC, 800, 5, live);
    /* 逐帧调用方喂同一组点：两处解算必须逐位相等，圆点才不会离线 */
    for (const q of RATIOS) {
      expect(waveLineYAtPoints(pts, q)).toBe(waveLineYAt(SRC, q, 800, 5, live));
    }
    expect(waveLineYAt(SRC, 0.5, 800, 5, live)).not.toBe(waveLineYAt(SRC, 0.5, 800, 5));
    /* 拍点抬升叠加以后仍在 viewBox 内：下限留得出描边与光晕 */
    let min = Infinity;
    for (let i = 0; i <= 100; i++) min = Math.min(min, waveLineYAt(TOP, i / 100, 1200, 5, live));
    expect(min).toBeGreaterThanOrEqual(0);
  });
});
