/**
 * 音浪行的频谱画布内核（Canvas 2D）—— `design/scripts/viz.js` 的落码版。
 *
 * 搬过来的是设计稿点头的那五段：**分带**（不重复实现，见下）、**AGC**、**平滑**、
 * **取色**、**降级**，外加一段画法（居中胶囊柱 + 已播/未播分色 + 低频 bloom）。
 * 常量不是拍脑袋：`design/README.md`「频谱可视化」记录了 absW / onsetGate / shapeMix /
 * pulseMix 各档的配对 A/B 读数（真谱回放、rAF 停摆、900 帧、n=162），本文件照抄那批结论。
 *
 * 刻意没搬的部分（README「设计迁移说明」有账）：
 *  - **§实验台面板 / 真谱回放（`.spec.bin`）/ 峰值帽 / 时域示波器**：调参与对照工具，不是产品行为；
 *  - **`dock` / `stage` 两个对照挂载位**：只有 ★ 默认的 `now`（音浪那一行）落码，
 *    所以设计稿的 `data-viz` 轴在这里不存在——没有切换器却留三块画布，等于交付两份死代码；
 *  - **演示谱形 `synth`**：那是按拍点合成的假节奏。本仓口径是「宁可不抖也不造假」
 *    （见 README「音浪竖条的律动改为吃真实分带频谱」），读不到真谱就把这一行**交还 CSS 静态柱**
 *    （`data-viz-live=0`），行为等于设计稿兜底矩阵里 `viz=off` 那一格。
 *
 * **分带不在这里再写一遍**：`audioEngine.readSpectrum()` 与 viz.js 的 `fold()` 逐字同形制
 * （30Hz–9kHz 对数分带 + 每档 `(f/1k)^0.25` 斜率补偿，边界见 `lib/wave.ts` 的 `bandEdgesHz`），
 * 而且只有它能读引擎自己那张图——`createMediaElementSource` 对同一个 `<audio>` 只能调一次，
 * 这里另建一份图等于把声音接走（`lib/audioEngine.ts` 的 `sourceTried` 就是防这件事的）。
 * 因此本模块只吃一个 `read` 注入点，自己只管「读数之后怎么变成柱子」。
 */

import { bandCenterHz, barCountForWidth, pulseWeight } from './wave';

/* ============================== 参数 ==============================
   与 CSS 那版音浪、与 audioEngine 对齐的项都在注释里点了出处；带 ★ 的是设计稿
   实验台调出来的结论（A/B 读数见 design/README.md）。 */

export interface SpectrumParams {
  /** 条距（px）：照 `.wave__bars { gap: 2px }` 写死，不随音高自适应 */
  gapPx: number;
  /** 平滑：起振快、回落慢（同 hooks/useAudioLevels 的 BAND_ATTACK / BAND_RELEASE） */
  attack: number;
  release: number;
  /** 暂停 / 未就绪时每帧向 0 收敛，而不是瞬掉（DECAY） */
  decay: number;
  /** 每档自校准 AGC，系数与 useAudioLevels 那套真机读数支撑的值同源 */
  agcMeanK: number;
  agcDevK: number;
  agcDevRel: number;
  agcDevAbs: number;
  /**
   * ★ 柱高由「绝对电平」与「比本档平时响多少」两项合成。绝对项是主（0.82）：
   * 独立频谱要全刻度动态，0 权重会让反差塌掉、12.3% 的帧出现死柱；
   * 再往上是 1.0，但那一档 p95 已顶到 1.000、14.3% 的帧整排被削平，反而丢细节。
   */
  absW: number;
  absFloor: number;
  absHi: number;
  zLo: number;
  zHi: number;
  /** presence 闸门：档内「均值 + 偏差」到量才算真有内容，静音时整排收拢 */
  presenceRef: number;
  /**
   * 拍点脉冲只看低频前 `pulseBands` 档的正向 z 增量。★ `onsetGate` 是这一版新增的阈值：
   * 不设阈值有 77.1% 的帧 pulse > 0.2（等于一直在亮，「起拍那一击」就没了），
   * 1.2 降到 32.7%，而脉冲峰值只从 .975 掉到 .939——尖峰保住、常亮没有。
   */
  pulseBands: number;
  pulseRef: number;
  onsetGate: number;
  /** 单档单帧的增量上限：一次毛刺不许把脉冲钉在顶上 */
  onsetCap: number;
  fluxAttack: number;
  fluxRelease: number;
  /**
   * ★ 谱形吃大头（1.0）、脉冲吃小头（0.25）：脉冲项抬的是整排，权重越大越像「整体闪」
   * 而不是「柱子在跳」——0.55 那一档顶格从 3.3% 冲到 11.3%。
   */
  shapeMix: number;
  pulseMix: number;
  /** 静档留一小截：CSS 竖条是 `16% + v·84%`，同形制 */
  minH: number;
  /**
   * 静止（没在出声）时的底高，取代 `minH`。0.06 = 行高的 6%，与 `lib/wave.ts` 的
   * `WAVE_REST_BAR_PCT` 同档——两条渲染路（CSS 静态柱 / 本画布）必须落在同一档高度，
   * 否则画布接管那一刻整排会跳一下。0.16 那一档是给「有内容但这一档很安静」留的，
   * 静止态不是安静而是**没在播**，读起来要是一条平带，不是矮梳齿。
   */
  restMinH: number;
  /** 包络淡化的每帧逼近系数：60fps 下 τ≈250ms，与 decay 同为帧基 */
  envRate: number;
  /**
   * 静止因子（`restMix`）的每帧逼近系数：决定底高从 `minH` 滑到 `restMinH` 有多快。
   * 柱高本身的下落由既有 `decay` 负责，两者量级接近才读成「一起落回静止」；
   * 这里比 `decay` 略快（τ≈100ms），免得出现「柱子已经矮了、底还在 16%」那种拖尾。
   */
  restRate: number;
  /** 低频发光：宽带低频能量给「厚度」，脉冲给「起拍那一击」 */
  glow: number;
  glowRef: number;
  glowGain: number;
  glowScale: number;
  /** 条带 bloom 的叠加上限：对同一批柱形再走一遍 lighter，不扩边、不铺底 */
  bloomGain: number;
  /** 播放头那一根的额外高度，对应 `.wave__bar.is-head { transform: scaleY(1.16) }` */
  headGain: number;
  /** 低于这个归一化高度就不画：静档由 barIdle 梳齿统一表达，逐根重复是白烧 */
  drawFloor: number;
  /* 性能帽 */
  maxDpr: number;
  pxBudget: number;
  /** 单帧超过 slowMs 连续 slowFrames 帧 ⇒ 降一档（DPR → 条数减半 → 停画） */
  slowMs: number;
  slowFrames: number;
  /** 跨这么多毫秒的帧间隔当作「后台标签页回来」，整帧丢掉不许跳变 */
  dropFrameMs: number;
}

export const SPECTRUM_DEFAULTS: SpectrumParams = {
  gapPx: 2,
  attack: 0.5,
  release: 0.16,
  decay: 0.86,
  agcMeanK: 0.006,
  agcDevK: 0.02,
  agcDevRel: 0.06,
  agcDevAbs: 0.008,
  absW: 0.82,
  absFloor: 0.06,
  absHi: 0.72,
  zLo: 0.15,
  zHi: 3.6,
  presenceRef: 0.3,
  pulseBands: 4,
  pulseRef: 0.55,
  onsetGate: 1.2,
  onsetCap: 6,
  fluxAttack: 0.65,
  fluxRelease: 0.14,
  shapeMix: 1.0,
  pulseMix: 0.25,
  minH: 0.16,
  restMinH: 0.06,
  envRate: 0.09,
  restRate: 0.16,
  glow: 1,
  glowRef: 0.16,
  glowGain: 0.5,
  glowScale: 0.012,
  bloomGain: 0.5,
  headGain: 1.16,
  drawFloor: 0.012,
  maxDpr: 2,
  pxBudget: 2.5e6,
  slowMs: 20,
  slowFrames: 30,
  dropFrameMs: 240,
};

/* 低频发光只看这一段：160Hz 以下（底鼓 / 贝斯），与 useAudioLevels 的 low 带同口径 */
const BASS_CUTOFF_HZ = 160;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function approach(prev: number, next: number, attack: number, release: number): number {
  return prev + (next - prev) * (next > prev ? attack : release);
}

/* ============================ 取色（canvas 不吃 var()） ============================
   `--accent` 存的是 `hsl(var(--a-h) var(--a-s) var(--a-l))` 这种**未解析**串，直接喂
   fillStyle 会整条不画；照 lib/contrast.ts 的做法用离屏探针取计算后的值。
   颜色只在这里读一次令牌，样式表里没有第二份副本（`--wave-play` 就是 `--accent`、
   `--wave-head` 就是 `--accent-hi`，见 tokens.css 的「波形」段，所以已播柱与播放头
   直接复用 mid/hi，不再单独发探针）。 */

let probe: HTMLSpanElement | null = null;

/** 离屏探针：把 `var(--x)` 解析成 computed color 串（每次新建的 span 会带回缓存开销，复用一枚） */
export function tokenColor(name: string): string {
  if (typeof document === 'undefined') return '';
  if (!probe || !probe.isConnected) {
    probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0';
    (document.body || document.documentElement).appendChild(probe);
  }
  /* 同值重赋不触发重算，先清空再写 */
  probe.style.color = '';
  probe.style.color = `var(${name})`;
  return getComputedStyle(probe).color || '';
}

/** 探针读回来的色串 → 0..255 分量；第四项是令牌自带的 alpha（0..1），无 alpha 时为 1 */
export type Rgba = [number, number, number, number];

/**
 * 认两种形制：`rgb()/rgba()`，以及 `--wave-idle` 那种 `color-mix(...)` 解析出来的
 * `color(srgb .51 .545 .592 / .62)`——分量是 0..1 且自带 alpha。只认 rgb() 的话会静默
 * 掉进 128 灰兜底，暖调皮肤的静止底变成中性灰，还丢掉令牌那 62% 的透明度。
 */
export function parseTokenColor(str: string): Rgba {
  const text = str || '';
  /* alpha 允许 `0.4`、`40%`（现代斜杠语法）两种写法，后者要除回去 */
  const alpha = (raw: string | undefined): number => {
    if (raw === undefined) return 1;
    const percent = raw.endsWith('%');
    const n = Number(percent ? raw.slice(0, -1) : raw);
    return percent ? n / 100 : Number.isFinite(n) ? n : 1;
  };
  const rgb = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(text);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alpha(rgb[4])];
  const srgb = /color\(\s*srgb[^\d]*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*\/\s*([\d.]+%?))?/.exec(text);
  if (!srgb) return [128, 128, 128, 1];
  return [
    Math.round(Number(srgb[1]) * 255),
    Math.round(Number(srgb[2]) * 255),
    Math.round(Number(srgb[3]) * 255),
    alpha(srgb[4]),
  ];
}

/** 令牌自带的 alpha 要乘进来：`rgba(idle, .55)` 在 idle=.62 时是 .34，不是 .55 */
export function rgbaString(c: Rgba, a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${a * c[3]})`;
}

export interface SpectrumPalette {
  lo: Rgba;
  mid: Rgba;
  hi: Rgba;
  /** 素白皮肤：发光改用普通叠加，lighter 会在浅底上糊成一片 */
  light: boolean;
  barTop: string;
  barMid: string;
  barIdle: string;
  barUnplayed: string;
  head: string;
  /** bloom 的着色（暗底用强调色，浅底用深色档，避免浅皮肤整排发白） */
  glowTint: Rgba;
}

export interface SpectrumSkinAxis {
  theme?: string;
  accent?: string;
}

/** 换肤判据：与 viz.css 的 `html[data-theme]` / `html[data-accent]` 两轴一致 */
export function skinKey(axis: SpectrumSkinAxis = readSkinAxis()): string {
  return `${axis.theme ?? ''}|${axis.accent ?? ''}`;
}

export function readSkinAxis(): SpectrumSkinAxis {
  if (typeof document === 'undefined') return {};
  const d = document.documentElement.dataset;
  return { theme: d.theme, accent: d.accent };
}

/** 五个令牌 → 一套画柱用的色（探针解析一次，alpha 组合在这里定死） */
export function buildPalette(axis: SpectrumSkinAxis = readSkinAxis(), read: (n: string) => string = tokenColor): SpectrumPalette {
  const lo = parseTokenColor(read('--accent-lo'));
  const mid = parseTokenColor(read('--accent'));
  const hi = parseTokenColor(read('--accent-hi'));
  const idle = parseTokenColor(read('--wave-idle'));
  return {
    lo,
    mid,
    hi,
    light: axis.theme === 'linen',
    barTop: rgbaString(hi, 0.96),
    barMid: rgbaString(mid, 0.9),
    barIdle: rgbaString(idle, 0.55),
    /* 未播柱吃 --wave-idle 原色（含令牌自己那 62% alpha） */
    barUnplayed: rgbaString(idle, 1),
    head: rgbaString(hi, 1),
    glowTint: axis.theme === 'linen' ? lo : mid,
  };
}

/* ============================ 几何（与 CSS 音浪逐条对齐） ============================ */

/**
 * 播放头落在第几根：`floor(r·n)` 夹在 [0, n-1]。
 * `r < 0` 表示宿主没接进度（整排按已播着色 = 纯频谱）。设计稿的实测锚点是
 * 10%/50%/90% 三档 seek → 首个未播柱 5/29/52（n=58）。
 */
export function playedHeadIndex(n: number, ratio: number): number {
  if (n <= 0) return -1;
  if (!(ratio >= 0)) return n - 1;
  return Math.min(n - 1, Math.floor(ratio * n));
}

/**
 * 条宽与条距：n 根条 + (n−1) 个缝 ⇒ `(W − (n−1)·gap) / n`，与 CSS flex 的分配同式。
 * 写成 `pitch − gap` 会少摊一个 `gap/n`（358px / 58 根上差 0.03px），并排看不出，
 * 但没必要留一个解释不清的误差。
 */
export function barGeometry(width: number, n: number, gapPx: number): { gap: number; barWidth: number; step: number } {
  const pitch = n > 0 ? width / n : width;
  const gap = Math.max(0.5, Math.min(gapPx, pitch * 0.5));
  const barWidth = Math.max(1, (width - (n - 1) * gap) / Math.max(1, n));
  return { gap, barWidth, step: barWidth + gap };
}

/** 柱高（CSS px）：静档 minH 打底，居中胶囊要乘以 2 */
export function barHeightPx(half: number, v: number, minH: number): number {
  return half * (minH + clamp01(v) * (1 - minH));
}

/** 胶囊圆角：条宽与柱高取小，超过一半会变成药丸头 */
export function barRadius(barWidth: number, height: number): number {
  return Math.min(barWidth / 2, height / 2);
}

/* ============================ 内核 ============================ */

export interface SpectrumStats {
  frames: number;
  hidden: number;
  /** 帧耗时指数滑动均值（ms）——随宿主负载浮动，口径只看是否越 slowMs 帽 */
  ema: number;
  fps: number;
  slow: number;
  degrade: number;
}

export interface SpectrumEngineOptions {
  /** 分带读数注入点：真源是 `audioEngine.readSpectrum`，返回 false = 这一帧没有谱可读 */
  read: (out: Float32Array) => boolean;
  params?: Partial<SpectrumParams>;
}

export interface SpectrumEngine {
  /** 条数（随宽度与降档变化）；0 表示还没量过 */
  readonly n: number;
  /** CSS 尺寸（画布布局盒），由 setViewport 写入 */
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  /** 位图尺寸：组件按它写 `canvas.width/height`，与 CSS 尺寸是两个量纲，别混用 */
  readonly bitmapWidth: number;
  readonly bitmapHeight: number;
  /** 0..3；3 = 停画（交还 CSS 静态柱） */
  readonly degraded: number;
  readonly ok: boolean;
  readonly stats: SpectrumStats;
  /** 返回 false 表示尺寸不可用（画布未入布局 / `display:none`），这一帧不该画 */
  setViewport: (cssW: number, cssH: number, dpr: number) => boolean;
  /** 播放头比例；传非数或 <0 撤掉进度着色 */
  setProgress: (ratio: number) => void;
  /**
   * 曲目振幅包络（0..1）：现在只在 `poseStill()`（关动效 + 真在出声）那一步顶上来，
   * 让冻结态的静帧仍然是「这首歌的波形」。跑帧路径的暂停不再回落它——
   * 暂停 / 停止 / 没选曲的终态是一条 `restMinH` 高的平带（见 `restMix`）。
   */
  setEnvelope: (env: readonly number[] | null) => void;
  /** 换曲 / 换源 / 建图失败：AGC 与平滑态清零 */
  reset: () => void;
  /**
   * 冻结态（关动效 / 系统减弱动效）**且真在出声**时一步摆到位：`blendHeights` 的淡化是每帧逼近，
   * 而跑帧本身就是动效，所以这里直接给终值——这一行仍要说得出「这首歌长什么样」。
   * 没在出声的情况不在这里表达：宿主那一支直接把这一行交还 CSS 静态柱（`rest` 已经把它压平），
   * 挂着接管标志画一条平地反而两头不一致。
   * 设计稿没有这一步——它靠 `barHeight` 在绘制期取值，冻结时 `mix` 停在 0，静帧就是平的梳齿。
   */
  poseStill: () => void;
  /** 推一帧。返回 false = 没有真读数（不接管这一行） */
  advance: (dtMs: number, live: boolean) => boolean;
  /**
   * 本帧柱形高度（0..1，已叠加包络淡化）——绘制与单测共用这一份。
   * 类型是 `ArrayLike<number>`：真身是复用的 Float32Array 缓冲（每帧只覆盖，不重新分配），
   * 所以它是**活引用**，调用方要快照请自己 `[...]`，别把它存起来跨帧比较。
   */
  heights: () => ArrayLike<number>;
  /** 发光量（0..1，含 bloomGain 上限），测试与调试读数用 */
  glowAmount: () => number;
  /** 静止因子（0..1，1 = 整排压平）：测试与调试读数用，宿主不参与决策 */
  readonly restMix: number;
  paint: (g: CanvasRenderingContext2D, pal: SpectrumPalette) => void;
}

export function createSpectrumEngine(opts: SpectrumEngineOptions): SpectrumEngine {
  const P: SpectrumParams = { ...SPECTRUM_DEFAULTS, ...opts.params };
  const read = opts.read;

  /* --- 视口 --- */
  let width = 0;
  let height = 0;
  let dpr = 1;
  let bitmapWidth = 0;
  let bitmapHeight = 0;
  let degraded = 0;
  let ok = true;

  /* --- 每档状态（长度随条数变，条数变了整套重建） --- */
  let n = 0;
  let raw = new Float32Array(0);
  let mean = new Float32Array(0);
  let dev = new Float32Array(0);
  let zPrev = new Float32Array(0);
  let level = new Float32Array(0);
  let out = new Float32Array(0);
  let sh = new Float32Array(0);
  let warm = false;
  let pulse = 0;
  let bass = 0;
  let rms = 0;
  let glowA = 0;

  /* --- 宿主接线 --- */
  let progress = -1;
  let env: readonly number[] | null = null;
  /** 包络混合：暂停时爬到 1（柱高交给静止包络），恢复播放落回 0。直接切会跳一下 */
  let envMix = 0;
  /**
   * 静止因子（0 = 按实时谱起峰，1 = 底高换到静止档 `restMinH`）：暂停 / 停止 / 没有曲目时爬到 1。
   * 与 `envMix` 是两件事——`envMix` 决定柱高的**真源**是实时谱还是这首歌的静态包络，
   * `restMix` 决定这一行的**底**有多高；配合 `process` 里既有的 `decay`（把柱高收敛到 0），
   * 静止态读出来就是一条平带。产品口径是平直而不是「留在最后一帧的活形状 / 定格成波形」
   * （见根 README「界面收敛」与 `lib/wave.ts` 的 `WAVE_RIDGE_REST_AMP`）。
   */
  let restMix = 0;

  /* --- 帧预算 --- */
  const stats: SpectrumStats = { frames: 0, hidden: 0, ema: 16, fps: 60, slow: 0, degrade: 0 };
  /* 渐变缓存：高度或换肤变了要重建 */
  let grad: CanvasGradient | null = null;
  let gradHalf = 0;

  function ensureState(bars: number): void {
    if (n === bars) return;
    n = bars;
    raw = new Float32Array(bars);
    mean = new Float32Array(bars);
    dev = new Float32Array(bars);
    zPrev = new Float32Array(bars);
    level = new Float32Array(bars);
    out = new Float32Array(bars);
    sh = new Float32Array(bars);
    warm = false;
    pulse = 0;
    bass = 0;
    rms = 0;
  }

  function reset(): void {
    if (!n) return;
    mean.fill(0);
    dev.fill(0);
    zPrev.fill(0);
    level.fill(0);
    out.fill(0);
    sh.fill(0);
    raw.fill(0);
    warm = false;
    pulse = 0;
    bass = 0;
    rms = 0;
    glowA = 0;
    envMix = 0;
  }

  /**
   * 量一次画布：CSS 尺寸 → 位图尺寸（DPR 受 maxDpr 与 pxBudget 双帽）→ 条数。
   * 降档 1 强压 DPR=1，降档 2 起条数减半（`>> degraded-1`，最多再减半两次）。
   * 返回 false 表示尺寸不可用（画布还没摆进布局、或 display:none）。
   */
  function setViewport(cssW: number, cssH: number, devicePixelRatio: number): boolean {
    const w = Math.round(cssW);
    const h = Math.round(cssH);
    if (!(w >= 8) || !(h >= 8)) return false;
    let next = Math.min(P.maxDpr, devicePixelRatio > 0 ? devicePixelRatio : 1);
    if (degraded >= 1) next = 1;
    while (next > 1 && w * h * next * next > P.pxBudget) next -= 0.5;
    width = w;
    height = h;
    dpr = next;
    bitmapWidth = Math.max(1, Math.round(w * next));
    bitmapHeight = Math.max(1, Math.round(h * next));
    grad = null;
    /* 降档 2 起条数减半（与 viz.js:397 同式）；下限 6 根，否则一半宽度下几何就退化了 */
    ensureState(Math.max(6, barCountForWidth(w) >> (degraded >= 2 ? 1 : 0)));
    return true;
  }

  /**
   * 交叉淡化：把实时谱按 envMix 向静止包络靠。
   *
   * 跑帧时 envMix 只朝 **0** 走（见 `process`），所以这里在动画态的实际作用是把 `poseStill`
   * 摆上去的那张包络脸平滑收回；包络数组长度与条数无关，按 i/n 取整映射。
   * 「压平」不在这里做：柱高由既有的 `decay`（每帧 ×0.86 收敛到 0）落下来，底高由绘制期
   * 从 `minH` 滑到 `restMinH` 收细——两条叠起来就是「缓缓躺平成一条平带」，不需要第三个乘子。
   */
  function blendHeights(): void {
    const m = env ? env.length : 0;
    for (let i = 0; i < n; i++) {
      let v = clamp01(out[i]);
      if (envMix > 0.002 && m > 0) {
        v = v * (1 - envMix) + clamp01(env![Math.min(m - 1, Math.floor((i / n) * m))]) * envMix;
      }
      sh[i] = v;
    }
  }

  /**
   * 一帧：raw →（冷启动播种）AGC z → shape × presence → 平滑 → 叠脉冲。
   * `live` 为假（暂停 / 无曲目 / 被策略拦住）时整组按 decay 收敛、不读谱，并把静止因子推向 1，
   * 于是柱高一边落向 0、一边把底高换到静止档 —— 这一行读成平带，只有真在出声才起峰。
   */
  function process(real: boolean, live: boolean): void {
    /* 暂停不再把柱高交给静止包络（旧口径是「定格成这首歌的波形」，与「平直」冲突）：
       envMix 在跑帧路径里恒朝 0，包络只在 poseStill 摆冻结静帧那一步顶上来 */
    envMix += (0 - envMix) * P.envRate;
    restMix += ((live ? 0 : 1) - restMix) * P.restRate;
    if (!live) {
      for (let i = 0; i < n; i++) {
        level[i] *= P.decay;
        zPrev[i] = 0;
        out[i] = level[i] * P.shapeMix + pulse * P.pulseMix * pulseWeight(i, n);
      }
      pulse *= P.decay;
      bass *= P.decay;
      rms *= P.decay;
      glowA = glowAmountFor(bass);
      blendHeights();
      return;
    }
    /* 冷启动播种：均值/偏差都从 0 爬要 ~3s（AGC_MEAN_K 0.6%/帧），表现是
       「刚切歌那几秒频谱是死的」。第一帧直接把本帧值当均值、按 22% 当偏差，
       从第二帧起就是真实起伏，之后仍按慢速自校准收敛。 */
    const cold = !warm;
    let onset = 0;
    let bassAcc = 0;
    let bassCnt = 0;
    let rmsAcc = 0;
    for (let i = 0; i < n; i++) {
      const v = clamp01(raw[i]);
      let m: number;
      let d: number;
      if (cold) {
        m = v;
        d = Math.max(v * 0.22, P.agcDevAbs);
      } else {
        m = mean[i] + (v - mean[i]) * P.agcMeanK;
        d = dev[i] + (Math.abs(v - m) - dev[i]) * P.agcDevK;
      }
      mean[i] = m;
      dev[i] = d;
      const devEff = Math.max(d, m * P.agcDevRel, P.agcDevAbs);
      const z = (v - m) / devEff;
      /* 只有真谱才喂脉冲：回落形状是插值出来的，拿它算差分等于凭空造拍点 */
      if (real && i < P.pulseBands) {
        const dz = z - zPrev[i];
        if (dz > P.onsetGate) onset += Math.min(dz, P.onsetCap);
      }
      zPrev[i] = z;
      const shape =
        P.absW * clamp01((v - P.absFloor) / (P.absHi - P.absFloor)) +
        (1 - P.absW) * clamp01((z - P.zLo) / (P.zHi - P.zLo));
      const presence = clamp01((m + d) / P.presenceRef);
      level[i] = approach(level[i], shape * presence, P.attack, P.release);
      if (bandCenterHz(i, n) <= BASS_CUTOFF_HZ) {
        bassAcc += v;
        bassCnt += 1;
      }
      rmsAcc += v;
    }
    warm = true;
    pulse = approach(pulse, real ? clamp01(onset / P.pulseBands / P.pulseRef) : 0, P.fluxAttack, P.fluxRelease);
    const bassRaw = bassCnt ? bassAcc / bassCnt : 0;
    bass = approach(bass, clamp01(bassRaw * 0.55 + pulse * 0.8), P.attack, P.release * 1.4);
    rms = approach(rms, clamp01(rmsAcc / Math.max(1, n)), P.attack, P.release);
    for (let i = 0; i < n; i++) {
      out[i] = clamp01(level[i] * P.shapeMix + pulse * P.pulseMix * pulseWeight(i, n));
    }
    glowA = glowAmountFor(bass);
    blendHeights();
  }

  /** 发光量：超出 glowRef 的那部分才给光，并夹在 bloomGain 内（条带不铺底，只让柱子自己变亮） */
  function glowAmountFor(bassValue: number): number {
    if (!(P.glow > 0)) return 0;
    const a = clamp01((bassValue - P.glowRef) / (1 - P.glowRef)) * P.glowGain * P.glow;
    return a > 0.004 ? Math.min(P.bloomGain, a) : 0;
  }

  /**
   * 推一帧：读谱 → 处理 → 记账帧耗时。
   * 返回 false 表示没读到真谱（音频图没接上），调用方据此把这一行交还 CSS 静态柱。
   */
  function advance(dtMs: number, live: boolean): boolean {
    stats.frames += 1;
    if (!ok || n === 0) return false;
    if (dtMs > P.dropFrameMs) {
      /* 后台标签页回来那一帧：整排不许跳变，只补时间不补状态 */
      noteFrameTime(P.slowMs * 0.5);
      return true;
    }
    let real = false;
    try {
      real = read(raw);
    } catch {
      real = false;
    }
    if (!real) {
      warm = false;
      return false;
    }
    process(real, live);
    noteFrameTime(dtMs);
    return true;
  }

  /**
   * 帧耗时自适应降级：DPR → 条数减半 → 停画（保留 CSS 那条音浪）。
   * 连续 slowFrames 帧超标才降一档，回落一帧就扣一帧，避免毛刺把画质一路砸到底。
   */
  function noteFrameTime(dtMs: number): void {
    stats.ema = stats.ema * 0.9 + dtMs * 0.1;
    stats.fps = Math.round(1000 / Math.max(1, stats.ema));
    if (dtMs > P.slowMs) {
      if (++stats.slow >= P.slowFrames) {
        stats.slow = 0;
        if (degraded < 3) {
          degraded += 1;
          stats.degrade += 1;
          if (degraded === 3) ok = false;
        }
      }
    } else if (stats.slow) stats.slow = Math.max(0, stats.slow - 1);
  }

  /* ---------------------------- 画法 ---------------------------- */

  function ensureGrad(g: CanvasRenderingContext2D, pal: SpectrumPalette, axis: number, half: number): CanvasGradient | null {
    if (grad && gradHalf === half) return grad;
    /* 镜像条是一根跨过中线的胶囊，渐变必须对称铺满（两端深、中间浅）；
       只铺上半截的话下半截会接出一段不连续的色阶。 */
    const built = g.createLinearGradient(0, axis - half, 0, axis + half);
    built.addColorStop(0, pal.barTop);
    built.addColorStop(0.5, pal.barMid);
    built.addColorStop(1, pal.barTop);
    grad = built;
    gradHalf = half;
    return grad;
  }

  /** 居中胶囊：圆角过条宽一半会戳出上下两端，故 min */
  function capsule(g: CanvasRenderingContext2D, x: number, axis: number, barWidth: number, h: number): void {
    if (h <= 0) return;
    const r = barRadius(barWidth, h);
    const y = axis - h / 2;
    if (typeof g.roundRect === 'function') {
      g.beginPath();
      g.roundRect(x, y, barWidth, h, r);
      g.fill();
      return;
    }
    /* 老浏览器方角兜底：圆角只是观感，不影响读法 */
    g.fillRect(x, y, barWidth, h);
  }

  /**
   * 画一帧。柱高走 heights()（实时谱的平滑结果，冻结静帧才掺包络），
   * 柱色按播放头分已播/未播——这一行的底色就是进度反馈（seek 在右栏 `.slider--seek`），
   * 它不只是一条频谱。
   * 已播/未播分两趟画：每根换一次 fillStyle（尤其指向渐变对象）实测比多跑一趟循环贵。
   */
  function paint(g: CanvasRenderingContext2D, pal: SpectrumPalette): void {
    if (!ok || n === 0 || width < 8 || height < 8) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const axis = height / 2;
    const half = height / 2;
    /* gap 只在 barGeometry 里参与算条宽，这里要的是步距与条宽 */
    const { barWidth, step } = barGeometry(width, n, P.gapPx);
    /* 底高随静止因子从 minH 滑到 restMinH：缓动途中读得出「落回」，满档就是一条平带 */
    const mh = P.minH + (P.restMinH - P.minH) * restMix;
    const stub = Math.max(1, half * mh);
    /* 绘制下限同样按静止因子收：h[i] 已被压向 0，沿用 drawFloor 会把整排跳过去，
       已播/未播的分色（也就是这一行唯一的进度反馈）就跟着没了 */
    const floor = P.drawFloor * (1 - restMix);

    /* 静止底：一条极淡的梳齿，让「有画面没声音」和「静音」在界面上不是一回事 */
    g.fillStyle = pal.barIdle;
    for (let i = 0; i < n; i++) capsule(g, i * step, axis, barWidth, stub * 2);

    const head = playedHeadIndex(n, progress);
    const h = sh;
    g.fillStyle = pal.barUnplayed;
    for (let i = head + 1; i < n; i++) {
      if (h[i] < floor) continue;
      capsule(g, i * step, axis, barWidth, barHeightPx(half, h[i], mh) * 2);
    }
    const gradient = ensureGrad(g, pal, axis, half);
    g.fillStyle = gradient ?? pal.barMid;
    for (let i = 0; i <= head; i++) {
      if (h[i] < floor) continue;
      capsule(g, i * step, axis, barWidth, barHeightPx(half, h[i], mh) * 2);
    }
    /* 播放头那一根：CSS 是 `.wave__bar.is-head` 换 --wave-head 并 scaleY(1.16)，同形制 */
    if (progress >= 0 && head >= 0 && head < n) {
      const hv = Math.min(1, h[head] * P.headGain);
      g.fillStyle = pal.head;
      capsule(g, head * step, axis, barWidth, barHeightPx(half, hv, mh) * 2);
    }
    /* 低频发光：同一批柱形再叠一遍 lighter，不扩边——扩边会吃掉 2px 条距，
       整排糊成一条带，圆角一裁就读成「柱子后面有块底板」。这里只让柱子自己变亮。 */
    if (glowA > 0) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = rgbaString(pal.glowTint, glowA);
      for (let i = 0; i < n; i++) {
        if (h[i] < floor) continue;
        capsule(g, i * step, axis, barWidth, barHeightPx(half, h[i], mh) * 2);
      }
      g.restore();
    }
  }

  return {
    get n() {
      return n;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get dpr() {
      return dpr;
    },
    get bitmapWidth() {
      return bitmapWidth;
    },
    get bitmapHeight() {
      return bitmapHeight;
    },
    get degraded() {
      return degraded;
    },
    get ok() {
      return ok;
    },
    stats,
    setViewport,
    setProgress(ratio: number) {
      /* 非数与负数都表示「宿主没接进度」→ 整排按已播着色（纯频谱）；>1 夹到末尾 */
      progress = Number.isFinite(ratio) ? (ratio < 0 ? -1 : Math.min(1, ratio)) : -1;
    },
    setEnvelope(next) {
      env = next && next.length ? next : null;
    },
    reset,
    poseStill() {
      /* 关动效但在出声：这一帧摆成「这首歌的波形」，envMix 一步到位（没有下一帧去缓动它）；
         静止因子按同一趟归零，否则从暂停态直接进静帧会带着一层压平的底高 */
      envMix = env ? 1 : 0;
      restMix = 0;
      blendHeights();
    },
    advance,
    heights() {
      return sh;
    },
    /** 静止因子（0..1）：测试与调试读数用，宿主不参与决策 */
    get restMix() {
      return restMix;
    },
    glowAmount() {
      return glowA;
    },
    paint,
  };
}
