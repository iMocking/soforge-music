/* 音浪纯函数：稳定散列、Catmull-Rom → 贝塞尔、竖条与波浪线包络、律动分带映射 */

export function hash01(i: number, s: number): number {
  const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function waveSeed(id: string): number {
  let seed = 0;
  for (let c = 0; c < id.length; c++) seed += id.charCodeAt(c);
  return seed;
}

/* 路径坐标系：viewBox 为 0 0 1000 100，基线 92（见 `WAVE_RIDGE.base`），横向铺满 1000 */
const X_SPAN = 1000;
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
  /** 这条竖条吃哪一路实时频带（0..WAVE_BANDS-1），左→右由低到高 */
  band: number;
  /** 每条自己的静态增益（0.55–1），让同带相邻条不同幅，避免「一整块齐动」的台阶 */
  amp: number;
}

/* ---------- 律动分带（与 hooks/useAudioLevels 写到 <html> 的 --lvl-b* 通道一一对应） ----------
   竖条的高度真源是包络（第 i 条 = 第 i 个时间点），律动只是叠加在上面的缩放。
   分带把 30Hz–9kHz 对数等分：音乐内容按八度分布，线性分带会把九成竖条塞进低频，
   看起来又变回「整排齐动」。 */
export const WAVE_BANDS = 12;
export const WAVE_BAND_HZ_LO = 30;
export const WAVE_BAND_HZ_HI = 9000;

/** 第 band 档的边界频率（Hz）；band 越界按两端夹住，不抛 */
export function bandEdgesHz(band: number, bands = WAVE_BANDS): [number, number] {
  const count = bands > 1 ? bands : 1;
  const k = Math.min(Math.max(band, 0), count - 1);
  const ratio = WAVE_BAND_HZ_HI / WAVE_BAND_HZ_LO;
  return [WAVE_BAND_HZ_LO * Math.pow(ratio, k / count), WAVE_BAND_HZ_LO * Math.pow(ratio, (k + 1) / count)];
}

/** 第 band 档的几何中心频率（Hz）：斜率补偿与无 analyser 回落都按它取权重 */
export function bandCenterHz(band: number, bands = WAVE_BANDS): number {
  const [f0, f1] = bandEdgesHz(band, bands);
  return Math.sqrt(f0 * f1);
}

/**
 * 竖条序号 → 频带：按位置连续分块（不是交错），律动才呈「左厚右亮」的频谱形状。
 * 条高真源仍是包络（第 i 条 = 第 i 个时间点，拖到哪儿就是哪儿），分带只决定
 * 「这一条跟着音乐里哪一段内容起伏」；交错分配会让整排读起来是随机闪烁而非节奏。
 */
export function bandOfIndex(i: number, n: number, bands = WAVE_BANDS): number {
  if (!(n > 0) || !(bands > 1)) return 0;
  return Math.min(bands - 1, Math.max(0, Math.floor((i / n) * bands)));
}

/** 第 band 档写到 <html> 的 CSS 变量名：初值表、每帧写入、竖条绑定都走这里，避免三处各拼字符串 */
export function waveBandVar(band: number): string {
  return `--lvl-b${band}`;
}

/**
 * 拍点脉冲的逐档权重：底鼓能量住在低频，高频只吃四成，免得整排被同一标量齐抬。
 * CSS 那路（`hooks/useAudioLevels` 按 12 档）与频谱画布（`lib/spectrumViz` 按条数，
 * 桌面一屏 160 多档）用的是同一条曲线，只是 `count` 不同——分两处写迟早会漂移。
 */
export function pulseWeight(index: number, count = WAVE_BANDS): number {
  return 0.4 + 0.6 * (1 - Math.min(Math.max(index, 0), count - 1) / Math.max(1, count - 1));
}

export function barCountForWidth(width: number): number {
  return Math.max(56, Math.min(190, Math.round(width / 6.4)));
}

export function lineCountForWidth(width: number): number {
  return Math.max(40, Math.min(150, Math.round(width / 9)));
}

export function buildBars(src: number[], width: number, seed: number, bands = WAVE_BANDS): WaveBarSpec[] {
  const n = barCountForWidth(width);
  const bars: WaveBarSpec[] = [];
  for (let i = 0; i < n; i++) {
    const v = src[Math.floor((i / n) * src.length)] ?? 0.5;
    bars.push({
      heightPct: 16 + v * 84,
      wd: Math.round(1050 + hash01(i, seed) * 1500),
      wdl: -Math.round(hash01(i, seed + 7) * 2600),
      band: bandOfIndex(i, n, bands),
      amp: 0.55 + hash01(i, seed + 13) * 0.45,
    });
  }
  return bars;
}

/**
 * 没有包络可读时的柱形（曲库为空、还没选曲）：条数、分带、逐条增益都与 `buildBars` 同式，
 * 只有高度换成静止那一档。渲染期还会按静止态再压一次高度（`WaveProgress` 的 `rest`），
 * 所以这里给的是「列数与真柱对得上」的底形，而不是另一种形制。
 */
export function restBars(width: number, bands = WAVE_BANDS): WaveBarSpec[] {
  const n = barCountForWidth(width);
  const out: WaveBarSpec[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      heightPct: WAVE_REST_BAR_PCT,
      wd: 1050,
      wdl: 0,
      band: bandOfIndex(i, n, bands),
      amp: 1,
    });
  }
  return out;
}

/* ---------- 波浪线：贴着基线的单侧脊线 ----------
   参考图实测（1296×660 的底部波形带，逐列取亮度 >168 的像素）：648 个采样列里 387 列的描边
   **下缘**恒落在同一条 y=88 上，69% 的列贴地 ≤1px，其余是稀疏的圆头峰——最高的那枚在 85% 宽度处，
   44px 高、上升 32px / 下降 40px 的不对称钟形；描边 1–2px，上下各 1–2 行亮度就回到背景，
   既没有面积填充也没有宽光晕。所以线形不是绕中轴的对称锯齿，而是「一条地板 + 向上起峰」。
   峰高分两段（见 `ridgeRelief`）：`cut` 以下只给 `dead` 那一截缓坡，以上按 `env^1.35` 陡升。
   连续的幂映射（哪怕 env^1.7）在归一化包络上仍会把整条线抬成鼓包——地板来自阈值，不是指数。 */
export const WAVE_RIDGE = {
  base: 92,       /* 基线（viewBox 100 高），与 `#waveHeadBar` 的 y2 同值 */
  rest: 2,        /* 贴地那一截描边，静音也不塌成零 */
  cut: 0.55,      /* 死区阈值：包络低于它就是「平地」，参考图 69% 的列贴地 ≤1px */
  dead: 10,       /* 阈值以下只走 0..10 的缓坡（量程的 15%），安静段落仍读得出起伏 */
  shape: 50,      /* 阈值以上的峰增益：cut→1 之间最多再抬 50 */
  pow: 1.35,      /* 阈值以上的幂曲线：「很响」比「中等」高出一大截，峰才稀疏 */
  max: 84,        /* 峰顶上限（含律动放大后夹取），留 8 单位给描边与光晕 */
  liveMin: 0.86,  /* 电平归零时的缩放：静段略塌，但仍是读得出的脊 */
  liveSpan: 0.62, /* 电平打满时多抬起来的那一截 */
  jitter: 0.12,   /* ±12% 确定性抖动，避免机械等幅 */
} as const;

/** 拍点给整条线的地基抬升上限（viewBox 单位）：峰夹在 `max` 以内，抬升在夹取之后另加 */
export const WAVE_RIDGE_BEAT_LIFT = 5;

/**
 * 静止（没在出声）时整条脊线贴回基线：`amp` 是峰高与拍点抬升共用的缩放，0 = 一条平线。
 * 平直而不是「留在最后一帧的活形状」是产品口径——暂停 / 停止 / 没有曲目时这一行必须读得出
 * 「没在播」，只有播放才起峰律动（见根 README「界面收敛」）。
 */
export const WAVE_RIDGE_REST_AMP = 0;
/** 静止时竖条的同一档高度（`--wave-h` 的百分比）：与频谱画布那条平梳齿同量级，读成一条细带 */
export const WAVE_REST_BAR_PCT = 6;

/** 一帧的律动输入：缺省即静态包络（冻结、首帧之前都是这一态） */
export interface RidgeLive {
  /** 12 档实时电平（0..1），来自 `hooks/useAudioLevels` 每帧写出的同一组读数 */
  bands?: readonly number[] | null;
  /** 这一层吃多少律动（0..1），缺省 1。未播层不吃电平而是整个不传 `bands`：那是「即将拖进去的那一段」的静态地图，跟着一起抖就读不出时间位置 */
  mix?: number;
  /** 拍点抬升（viewBox 单位，调用方按 `WAVE_RIDGE_BEAT_LIFT` 缩放好再传） */
  lift?: number;
  /**
   * 峰高缩放（0..1，缺省 1）：调用方用它表达静止态。传 0 ⇒ 每个采样点都落在基线，
   * 画出来就是一条平线；传 1 ⇒ 完全按包络起峰。暂停 / 停止 / 无曲目传 0（`WAVE_RIDGE_REST_AMP`）。
   * 与 `bands` 是两件事：`bands` 只改「同一张地图呼吸多深」，`amp` 决定「这张地图画不画」。
   */
  amp?: number;
}

/**
 * 第 i 点吃到的实时电平：档间**连续插值**。取整档（竖条那一路 `bandOfIndex`）在 40–150 个
 * 采样点上会露出 12 段等高台阶——竖条之间本来有 2px 缝看不出来，线形没有缝可藏。
 */
export function ridgeGainAt(i: number, n: number, bands: readonly number[]): number {
  if (bands.length === 0) return 0;
  if (bands.length === 1) return bands[0];
  const pos = n > 1 ? (i / (n - 1)) * (bands.length - 1) : 0;
  const k = Math.min(bands.length - 1, Math.max(0, Math.floor(pos)));
  const f = Math.min(1, Math.max(0, pos - k));
  const b1 = Math.min(bands.length - 1, k + 1);
  return bands[k] + (bands[b1] - bands[k]) * f;
}

/**
 * 包络 → 离基线多高（未乘抖动与律动）：`cut` 处两段的取值与连续性都成立（左极限 = 右起点 = dead），
 * 但斜率不连续——Catmull-Rom 会把那一点抹成圆头，正是参考图峰脚的形状。
 */
function ridgeRelief(v: number): number {
  if (v <= WAVE_RIDGE.cut) return (v / WAVE_RIDGE.cut) * WAVE_RIDGE.dead;
  const t = (v - WAVE_RIDGE.cut) / (1 - WAVE_RIDGE.cut);
  return WAVE_RIDGE.dead + Math.pow(t, WAVE_RIDGE.pow) * WAVE_RIDGE.shape;
}

/* 单点 y：路径与播放头共用这一份公式，保证游标正好落在画出的线上。
   `amp`（静止因子）同时缩峰高与拍点抬升——传 0 时两点都落在基线，整条就是平线，
   而不是「峰还在、只是不抖」。 */
function ridgeY(src: number[], n: number, i: number, seed: number, live?: RidgeLive): number {
  const v = Math.min(1, Math.max(0, src[Math.floor((i / n) * src.length)] ?? 0.5));
  const jit = 1 + (hash01(i, seed) * 2 - 1) * WAVE_RIDGE.jitter;
  let a = WAVE_RIDGE.rest + ridgeRelief(v) * jit;
  const bands = live?.bands;
  if (bands && bands.length > 0) {
    const mix = live?.mix ?? 1;
    a *= WAVE_RIDGE.liveMin + WAVE_RIDGE.liveSpan * mix * ridgeGainAt(i, n, bands);
  }
  const amp = live?.amp ?? 1;
  return WAVE_RIDGE.base - Math.min(WAVE_RIDGE.max, a) * amp - (live?.lift ?? 0) * amp;
}

/* 唯一的采样源：`buildWaveLinePath` 与 `waveLineYAt*` 都吃这组点 */
export function waveLinePoints(src: number[], width: number, seed = 0, live?: RidgeLive): Array<[number, number]> {
  const raw = lineCountForWidth(width);
  const count = Number.isFinite(raw) ? Math.floor(raw) : 0;
  if (count < 2) return [];
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) pts.push([(i / (count - 1)) * X_SPAN, ridgeY(src, count, i, seed, live)]);
  return pts;
}

export function buildWaveLinePath(src: number[], width: number, seed = 0, live?: RidgeLive): string {
  return smoothPath(waveLinePoints(src, width, seed, live));
}

/**
 * 平直脊线的采样点：横坐标与 `waveLinePoints` 同式（等距铺满 1000），纵坐标恒为基线。
 * 没有包络可画时（曲库为空、还没选曲）用它顶上这一行的形制——静止态本来就是一条平线，
 * 于是「有曲目但暂停」与「没有曲目」读起来是同一件事，而不是一个空盒。
 * 走 `smoothPath` 而不是 `M…L…`：共线点经过 Catmull-Rom 仍是直线，但点数与横坐标与活帧一致，
 * 播放头那条解算（`waveLineYAtPoints`）与已播层裁剪才不用分两套口径。
 */
export function flatRidgePoints(width: number): Array<[number, number]> {
  const raw = lineCountForWidth(width);
  const count = Number.isFinite(raw) ? Math.floor(raw) : 0;
  if (count < 2) return [];
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) pts.push([(i / (count - 1)) * X_SPAN, WAVE_RIDGE.base]);
  return pts;
}

export function flatRidgePath(width: number): string {
  return smoothPath(flatRidgePoints(width));
}

/* 折线的三次贝塞尔求值：start/c1/c2/end 与写入 d 属性的四个坐标同源 */
function cubicValue(a: number, b: number, c: number, d: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t * t * t * d;
}

/**
 * 播放头 y：沿 `buildWaveLinePath` 真正画出的那条 Catmull-Rom 曲线解析求值。
 * 旧实现取「最近采样点」，误差可达整段振幅；这里先定位目标 x 落在哪一段，
 * 再在该段的三次贝塞尔上二分反解 t，返回 y(t)。
 * `ratio` 一律 clamp 到 [0,1]；采样点不足 2 个（空包络 / 脏 width）时退回**基线**，不抛错。
 */
export function waveLineYAtPoints(pts: Array<[number, number]>, ratio: number): number {
  if (pts.length < 2) return WAVE_RIDGE.base;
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

/**
 * 便捷入口：自己按 `live` 采样再求值。逐帧调用方（`WaveProgress` 的律动回路）应当先取
 * `waveLinePoints` 一次、把同一组点同时喂给 `smoothPath` 与这里，免得两条路径各解一遍。
 */
export function waveLineYAt(
  src: number[],
  ratio: number,
  width = 1000,
  seed = 0,
  live?: RidgeLive,
): number {
  return waveLineYAtPoints(waveLinePoints(src, width, seed, live), ratio);
}

function clampRatio(r: number): number {
  if (!(r > 0)) return 0;
  return r > 1 ? 1 : r;
}

export function waveIconName(wave: 'bars' | 'line'): string {
  return wave === 'line' ? 'wave-line' : 'waveform';
}
