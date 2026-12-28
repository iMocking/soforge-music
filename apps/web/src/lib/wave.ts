/* 音浪纯函数：稳定散列、Catmull-Rom → 贝塞尔、竖条与波浪线包络 */

export function hash01(i: number, s: number): number {
  const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function waveSeed(id: string): number {
  let seed = 0;
  for (let c = 0; c < id.length; c++) seed += id.charCodeAt(c);
  return seed;
}

/* 路径坐标系：viewBox 为 0 0 1000 100，中轴 50，横向铺满 1000 */
const X_SPAN = 1000;
const MID_AXIS = 50;
/* 与 smoothPath 输出 toFixed(1) 同精度量化，解析求值才谈得上与渲染路径严格一致 */
const PATH_DECIMALS = 1;
/* 二分求解 x(t)=target 的迭代次数：24 次可收敛到 6e-8，远超 1e-3 需求 */
const SOLVE_ITERATIONS = 24;

function quant(v: number): number {
  return Number(v.toFixed(PATH_DECIMALS));
}

/** 一段三次贝塞尔：起点、两个控制点、终点（数值与 smoothPath 写出的坐标一一对应） */
interface CubicSegment {
  start: [number, number];
  c1: [number, number];
  c2: [number, number];
  end: [number, number];
}

/* Catmull-Rom → 三次贝塞尔的控制点构造：路径与播放头共用这一份，杜绝两处公式漂移 */
function catmullSegments(pts: Array<[number, number]>): CubicSegment[] {
  const segs: CubicSegment[] = [];
  if (pts.length < 2) return segs;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    segs.push({
      start: [p1[0], p1[1]],
      c1: [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      c2: [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
      end: [p2[0], p2[1]],
    });
  }
  return segs;
}

/* Catmull-Rom → 三次贝塞尔，让折线读起来是「波浪」而不是锯齿 */
export function smoothPath(pts: Array<[number, number]>): string {
  const segs = catmullSegments(pts);
  if (segs.length === 0) return '';
  const xy = (p: [number, number]) => `${p[0].toFixed(PATH_DECIMALS)},${p[1].toFixed(PATH_DECIMALS)}`;
  let d = `M${xy(segs[0].start)}`;
  for (const s of segs) d += `C${xy(s.c1)} ${xy(s.c2)} ${xy(s.end)}`;
  return d;
}

export interface WaveBarSpec {
  heightPct: number;
  wd: number;
  wdl: number;
}

export function barCountForWidth(width: number): number {
  return Math.max(56, Math.min(190, Math.round(width / 6.4)));
}

export function lineCountForWidth(width: number): number {
  return Math.max(40, Math.min(150, Math.round(width / 9)));
}

export function buildBars(src: number[], width: number, seed: number): WaveBarSpec[] {
  const n = barCountForWidth(width);
  const bars: WaveBarSpec[] = [];
  for (let i = 0; i < n; i++) {
    const v = src[Math.floor((i / n) * src.length)] ?? 0.5;
    bars.push({
      heightPct: 16 + v * 84,
      wd: Math.round(1050 + hash01(i, seed) * 1500),
      wdl: -Math.round(hash01(i, seed + 7) * 2600),
    });
  }
  return bars;
}

/* 波浪线与竖条吃同一条包络：单条线绕中轴上下摆动，符号交替出连续起伏，不闭合 */
const LINE_BASE = 7; /* 静音也保留的最低振幅 */
const LINE_GAIN = 41; /* 包络增益，与竖条 heightPct 同源 */
const LINE_JITTER = 0.12; /* 确定性抖动上限 ±12%，避免机械等幅 */
const LINE_MAX = 48; /* 夹在 viewBox 100 高度内，留 2 单位呼吸 */

/* 单点 y：同一公式供路径与播放头共用，保证游标正好落在线上 */
function lineY(src: number[], n: number, i: number, seed: number): number {
  const v = src[Math.floor((i / n) * src.length)] ?? 0.5;
  const jitter = 1 + (hash01(i, seed) * 2 - 1) * LINE_JITTER;
  const a = Math.min(LINE_MAX, (LINE_BASE + v * LINE_GAIN) * jitter);
  return MID_AXIS - a * (i % 2 === 0 ? 1 : -1);
}

/* 唯一的采样源：buildWaveLinePath 与 waveLineYAt 都吃这组点 */
function linePoints(src: number[], n: number, seed: number): Array<[number, number]> {
  const count = Number.isFinite(n) ? Math.floor(n) : 0;
  if (count < 2) return [];
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) pts.push([(i / (count - 1)) * X_SPAN, lineY(src, count, i, seed)]);
  return pts;
}

export function buildWaveLinePath(src: number[], width: number, seed = 0): string {
  return smoothPath(linePoints(src, lineCountForWidth(width), seed));
}

/* 折线的三次贝塞尔求值：start/c1/c2/end 与写入 d 属性的四个坐标同源 */
function cubicValue(a: number, b: number, c: number, d: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t * t * t * d;
}

/**
 * 播放头 y：沿 buildWaveLinePath 真正画出的那条 Catmull-Rom 曲线解析求值。
 * 旧实现取「最近采样点」，而相邻采样点分居上下两侧，插值误差最大可达整段振幅；
 * 这里先定位目标 x 落在哪一段，再在该段的三次贝塞尔上二分反解 t，返回 y(t)。
 * ratio 一律 clamp 到 [0,1]；采样点不足 2 个（空包络 / 脏 width）时退回中轴，不抛错。
 */
export function waveLineYAt(src: number[], ratio: number, width = 1000, seed = 0): number {
  const pts = linePoints(src, lineCountForWidth(width), seed);
  if (pts.length < 2) return MID_AXIS;
  const q = clampRatio(ratio);
  const segs = catmullSegments(pts);
  /* 全部横坐标与 d 字符串同精度（定位段要用量化后的边界），纵坐标只解算中的那一段 */
  const xs = pts.map((p) => quant(p[0]));
  const yOf = (s: CubicSegment): CubicSegment => ({
    start: [quant(s.start[0]), quant(s.start[1])],
    c1: [quant(s.c1[0]), quant(s.c1[1])],
    c2: [quant(s.c2[0]), quant(s.c2[1])],
    end: [quant(s.end[0]), quant(s.end[1])],
  });
  if (q <= 0) return yOf(segs[0]).start[1];
  if (q >= 1) return yOf(segs[segs.length - 1]).end[1];

  const targetX = q * X_SPAN;
  /* 采样点横等距，先估段号再用量化边界校正，保证 targetX 落在 [start.x, end.x] */
  let idx = Math.min(segs.length - 1, Math.max(0, Math.floor(q * segs.length)));
  while (idx > 0 && xs[idx] > targetX) idx--;
  while (idx < segs.length - 1 && xs[idx + 1] < targetX) idx++;

  const s = yOf(segs[idx]);
  if (!(s.end[0] > s.start[0])) return s.end[1];
  /* 段内 x 单调递增，二分反解 x(t) = targetX */
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < SOLVE_ITERATIONS; k++) {
    const mid = (lo + hi) / 2;
    if (cubicValue(s.start[0], s.c1[0], s.c2[0], s.end[0], mid) < targetX) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return cubicValue(s.start[1], s.c1[1], s.c2[1], s.end[1], t);
}

function clampRatio(r: number): number {
  if (!(r > 0)) return 0;
  return r > 1 ? 1 : r;
}

export function waveIconName(wave: 'bars' | 'line'): string {
  return wave === 'line' ? 'wave-line' : 'waveform';
}
