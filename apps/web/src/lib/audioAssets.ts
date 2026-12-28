/**
 * 阶段 1 音频资产的读取桥（阶段 2 侧唯一入口）。
 *
 * 契约（由 `npm run gen:audio` 生成，本文件不定义数据、也不做 stub）：
 *   src/data/audio.ts  自包含（mp3 + 包络数据都在这一份里）
 *                      export interface TrackAudio { src: string; envelope?: TrackEnvelope | string }
 *                      export const TRACK_AUDIO: Record<string, TrackAudio>   // t1..t8 各一条
 *                      export function audioOf(id): TrackAudio | undefined
 *                      // TrackEnvelope = { id, dur, fps, peaks, beats, bpm, sections }
 *                      // 契约补充：beats 可能不存在（节奏不明显的曲子不硬标）
 *
 * `TrackAudio.envelope` 三种情况都要吃（阶段 1 说「只可能是内联对象或外部 id」）：
 *  - 内联对象：直接用，这是与 mp3 同批合成的数据，天然对齐；
 *  - 外部 id（字符串）：先查 audio.ts 自带的 ENVELOPES / envelopeOf，再查懒加载的
 *    data/envelopes/index.ts（该目录可能整体缺席，查不到就当查不到）；
 *  - 字段缺席（undefined）：按曲目 id 试一次上面两张表。
 * 都拿不到时返回 undefined，调用方各自回落（makeWave 波形、中性电平），不猜别处的数据。
 *
 * 这里用 `import.meta.glob(...)` 而不是裸 `import`，原因很实际：资产是本地生成物（未入库），
 * 没跑 `gen:audio` 时静态 import 会让 typecheck / build / test 全部炸掉；glob 匹配不到文件时
 * 只是返回空表，于是播放器自动回落到 rAF 模拟时钟 + makeWave 波形，界面照常可评审。
 *
 * 并且刻意用**懒** glob（不加 `eager`）：`data/audio.ts` 内部是 `import t5 from '../assets/audio/t5.mp3'`，
 * mp3 只生成了一半时 eager 会在 vite 的**转换期**抛 "Failed to resolve import"，把整条 import 链
 * （包括与音频无关的单测）一起带崩。动态 import 的失败只落在这个 promise 上，catch 掉就等价于
 * 「资产缺席」，走下面的回落分支；资产到位后通过 `subscribeAudioAssets` 通知调用方补装。
 *
 * 类型在本文件重复声明了一份结构等价的定义（TypeScript 结构化类型 ⇒ 与阶段 1 的
 * TrackEnvelope 可以互换），这样即使生成物缺席也能编译。
 */

export type SectionLabel = 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro';

export interface TrackEnvelopeSection {
  t: number;
  label: SectionLabel;
  energy: number;
}

export interface TrackEnvelope {
  id: string;
  /** 曲目秒数，应与 music.ts 的 dur 一致 */
  dur: number;
  /** 包络采样率（Hz），当前契约固定 4；缺席时按 4 处理 */
  fps?: number;
  /** 长度 === round(dur * fps)，取值 0..1，整曲按 max===1 归一化 */
  peaks: number[];
  /** 每拍的绝对秒数，升序；节奏不明显的曲子可以不给（拍点动画退回到 bpm / rms） */
  beats?: number[];
  bpm?: number;
  sections?: TrackEnvelopeSection[];
}

export interface TrackAudio {
  /** Vite 处理后的 mp3 URL */
  src: string;
  /** 与 src 同一次合成的包络：内联对象，或指向包络表的外部 id；可以整体缺席 */
  envelope?: TrackEnvelope | string;
}

/** 包络表提供方：audio.ts 与 data/envelopes/index.ts 都按这个形状被查询 */
interface EnvelopeSource {
  ENVELOPES?: Record<string, TrackEnvelope> | TrackEnvelope[];
  envelopeOf?: (id: string) => TrackEnvelope | undefined;
}

interface AudioModule extends EnvelopeSource {
  TRACK_AUDIO?: Record<string, TrackAudio>;
  audioOf?: (id: string) => TrackAudio | undefined;
}

const EMPTY_AUDIO: AudioModule = {};
const EMPTY_ENVELOPES: EnvelopeSource = {};

/** 运行期填充（模块级可变表；读函数每次现取，所以装载完成立刻生效） */
let audioMod: AudioModule = EMPTY_AUDIO;
let envelopeMod: EnvelopeSource = EMPTY_ENVELOPES;

const audioLoaders = Object.values(import.meta.glob<AudioModule>('../data/audio.ts'));
/* 可选来源：阶段 1 把包络内联进 audio.ts 时这里就是空数组，不报错也不发请求 */
const envelopeLoaders = Object.values(import.meta.glob<EnvelopeSource>('../data/envelopes/index.ts'));

const listeners = new Set<() => void>();

function notify(): void {
  for (const cb of [...listeners]) {
    try {
      cb();
    } catch {
      /* 订阅方自己兜，不能把桥打断 */
    }
  }
}

/** glob 的键顺序不保证稳定：命中与否以「能否拿到那个模块」为准 */
function onlyLoader<T>(list: Array<() => Promise<T>>): (() => Promise<T>) | null {
  return list.length > 0 ? list[0] : null;
}

let boot: Promise<void> | null = null;
let booted = false;

async function doBoot(): Promise<void> {
  const envLoader = onlyLoader(envelopeLoaders);
  if (envLoader) {
    try {
      envelopeMod = (await envLoader()) ?? EMPTY_ENVELOPES;
    } catch {
      /* 该目录可能整体不存在或生成到一半：只是少一个可选的包络来源，不算错 */
      envelopeMod = EMPTY_ENVELOPES;
    }
  }
  const loader = onlyLoader(audioLoaders);
  if (loader) {
    try {
      audioMod = (await loader()) ?? EMPTY_AUDIO;
    } catch (err) {
      /* 资产没生成齐（mp3 缺文件）：等价于「无资产」，播放器留在回落态 */
      audioMod = EMPTY_AUDIO;
      warnOnce(err);
    }
  }
  booted = true;
  notify();
}

let warned = false;
function warnOnce(err: unknown): void {
  if (warned) return;
  warned = true;
  try {
    console.info('[soforge] 未找到可用的音频资产（跑一次 npm run gen:audio），播放器回落到模拟时钟与合成波形：', err);
  } catch {
    /* 无 console 环境忽略 */
  }
}

/** 触发（并去重）资产模块的加载；重复调用返回同一个 promise */
export function loadAudioAssets(): Promise<void> {
  if (!boot) boot = doBoot();
  return boot;
}

/** 订阅「资产表可能变了」：装载完成与失败都会通知；已经装载完的立刻补一次 */
export function subscribeAudioAssets(cb: () => void): () => void {
  listeners.add(cb);
  if (booted) {
    /* 桥比 React effect 更早就绪是常态，别让订阅者等一个再也不会来的事件 */
    try {
      cb();
    } catch {
      /* 订阅方自己兜 */
    }
    return () => {
      listeners.delete(cb);
    };
  }
  void loadAudioAssets();
  return () => {
    listeners.delete(cb);
  };
}

/** 模块被 import 即预取，别等到第一个 effect 才开始加载 */
void loadAudioAssets();

/** 该构建里是否存在任何真实音频资产（缺资产 → 播放器回落到模拟时钟） */
export function audioAssetsAvailable(): boolean {
  return Object.keys(audioMod.TRACK_AUDIO ?? {}).length > 0 || typeof audioMod.audioOf === 'function';
}

/**
 * 某条曲目的音源就绪回调：src 现在就已知则同步回调，否则等懒加载完成后回调一次。
 * 时钟靠它把「换曲」和「资产到位」两件事解耦——`data/audio.ts` 只 import 生成物自己那批
 * mp3/包络，装载失败（mp3 没生成齐）就是不回调，绝不会牵连调用方。
 * 返回退订函数（重复触发只会有一次，退订后不再回调）。
 */
export function onTrackAudioReady(
  id: string,
  cb: (src: string, envelope: TrackEnvelope | undefined) => void,
): () => void {
  const fireNow = audioSrcOf(id);
  if (fireNow) {
    cb(fireNow, envelopeOf(id));
    return noop;
  }
  let fired = false;
  let off: (() => void) | null = null;
  off = subscribeAudioAssets(() => {
    if (fired) return;
    const src = audioSrcOf(id);
    if (!src) return;
    fired = true;
    off?.();
    cb(src, envelopeOf(id));
  });
  return () => {
    fired = true;
    off?.();
  };
}

function noop(): void {}

/** 一条曲目的资产记录：audioOf 优先，其次直接查表（两者都缺席返回 undefined） */
function audioEntry(id: string): TrackAudio | undefined {
  const direct = typeof audioMod.audioOf === 'function' ? audioMod.audioOf(id) : undefined;
  return direct ?? audioMod.TRACK_AUDIO?.[id];
}

function usableEnvelope(env: unknown): TrackEnvelope | undefined {
  if (!env || typeof env !== 'object') return undefined;
  const e = env as TrackEnvelope;
  if (!Array.isArray(e.peaks) || e.peaks.length === 0) return undefined;
  return e;
}

/** 从某个包络提供方按 id 取一条（envelopeOf 优先，其次 ENVELOPES 表，表允许对象或数组） */
function lookupEnvelope(src: EnvelopeSource, key: string): TrackEnvelope | undefined {
  if (!key) return undefined;
  try {
    if (typeof src.envelopeOf === 'function') {
      const hit = usableEnvelope(src.envelopeOf(key));
      if (hit) return hit;
    }
  } catch {
    /* 生成物内部抛错也只当作查不到 */
  }
  const raw = src.ENVELOPES;
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    for (const env of raw) if (env && typeof env === 'object' && env.id === key) return usableEnvelope(env);
    return undefined;
  }
  return usableEnvelope(raw[key]);
}

/**
 * 曲目的包络。TrackAudio.envelope 支持内联对象与外部 id 两种写法（阶段 1 契约）：
 *  - 内联对象：直接用它，并且只信它——哪怕 peaks 非法也不再回头查表，否则「给了却不可用」
 *    会被误判成「查到了另一条」，波形/动画吃错数据比回落更难查。
 *  - 外部 id：只按这个 key 查表（audio.ts 自带的表优先，其次可选的 data/envelopes 侧表）。
 *  - 完全没给 envelope：才按曲目 id 试侧表（早期契约的形状）。
 * 拿不到即返回 undefined，交给调用方回落。
 */
export function envelopeOf(id: string): TrackEnvelope | undefined {
  try {
    const ref = audioEntry(id)?.envelope;
    if (ref && typeof ref === 'object') return usableEnvelope(ref);
    const key = typeof ref === 'string' && ref ? ref : id;
    return lookupEnvelope(audioMod, key) ?? lookupEnvelope(envelopeMod, key);
  } catch {
    /* 极端情况：阶段 1 模块与 music.ts 形成循环依赖时求值为 undefined，回落即可 */
    return undefined;
  }
}

/** 波形竖条/波浪线的采样源：真实包络优先，长度过短视为不可用 */
export function peaksOf(id: string): number[] | undefined {
  const env = envelopeOf(id);
  if (!env) return undefined;
  const peaks = env.peaks.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return peaks.length >= 8 ? peaks : undefined;
}

/** mp3 URL；资产缺席返回 undefined */
export function audioSrcOf(id: string): string | undefined {
  try {
    const entry = audioEntry(id);
    if (!entry || typeof entry.src !== 'string') return undefined;
    return entry.src.length > 0 ? entry.src : undefined;
  } catch {
    return undefined;
  }
}
