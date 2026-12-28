/**
 * 真实播放引擎（模块级单例，不是 React 组件）。
 *
 * 音频图（顺序与连接点是硬要求，漏接 destination 就是全场静音）：
 *
 *   MediaElementAudioSourceNode ─→ gainNode ─→ audioContext.destination   // 声音出口
 *                                 └→ gainNode ─→ analyserNode             // 旁路取电平
 *
 * analyser 刻意不再连 destination：它只是分一路去测量，直接连会让信号多走一次、
 * 并把 analyser 的输出叠加进总线。
 *
 * 三条最容易踩的坑，都在这里显式处理：
 *  1. `createMediaElementSource` 对同一个 <audio> 只能调一次，第二次抛 InvalidStateError
 *     ⇒ 用 `sourceTried` 保证幂等，抛错则退化为「元素自己出声」（有声无电平），绝不打断播放。
 *  2. AudioContext 必须在用户手势里创建 / resume；`ctx.state==='suspended'` 时元素照样推进
 *     currentTime 但一声不出 ⇒ 只有 ctx 真的 running 才接图，否则让元素直连硬件出声。
 *  3. 音量只有一个真源：`audioEl.volume` / `audioEl.muted`，gainNode.gain 固定 1，避免双重衰减。
 */

import { audioSrcOf } from './audioAssets';
import { bandEdgesHz } from './wave';

export const AUDIO_ELEMENT_ID = 'soAudio';

export type EngineState = 'idle' | 'ready' | 'blocked' | 'suspended' | 'unsupported';

export interface AudioLevels {
  rms: number;
  low: number;
  mid: number;
  high: number;
}

export interface AudioDebugHandle {
  readonly el: HTMLAudioElement | null;
  readonly ctx: AudioContext | null;
  readonly analyser: AnalyserNode | null;
  readonly state: EngineState;
}

declare global {
  interface Window {
    /** 仅供调试：在控制台里直接看/改音频元素、上下文与分析器（见 README「真实播放」） */
    __soforgeAudio?: AudioDebugHandle;
  }
}

type AudioContextCtor = typeof AudioContext;

/** seek 写入元素 currentTime 的最小间隔：拖拽时不超过 10 次/秒 */
const SEEK_MIN_INTERVAL_MS = 100;

const NO_LEVELS: AudioLevels = { rms: 0, low: 0, mid: 0, high: 0 };

let el: HTMLAudioElement | null = null;
let ctx: AudioContext | null = null;
let gainNode: GainNode | null = null;
let analyserNode: AnalyserNode | null = null;

/** createMediaElementSource 只允许尝试一次（幂等保护） */
let sourceTried = false;
/** 建图失败：元素自己出声，只是没有电平数据 */
let graphDegraded = false;
/** 这个浏览器压根没有 WebAudio：元素照样出声，只是读不到 FFT */
let webAudioUnavailable = false;

let state: EngineState = 'idle';
let loadedId = '';
let loadedSrc = '';

let pendingSeek: number | null = null;
let lastSeekWrite = 0;
let seekTimer: ReturnType<typeof setTimeout> | null = null;

let freqData: Uint8Array<ArrayBuffer> | null = null;
let timeData: Uint8Array<ArrayBuffer> | null = null;
let gestureBound = false;
let debugInstalled = false;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function doc(): Document | null {
  return typeof document === 'undefined' ? null : document;
}

function audioCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor };
  return typeof w.AudioContext === 'function' ? w.AudioContext : null;
}

/** 状态写进 DOM，用户自己就能看出为什么没声音 */
function sync(): void {
  const d = doc();
  if (!d) return;
  try {
    d.documentElement.dataset.audio = state;
    d.documentElement.dataset.ctxState = ctx?.state ?? 'none';
  } catch {
    /* 非 DOM 环境忽略 */
  }
}

function installDebugHandle(): void {
  if (debugInstalled || typeof window === 'undefined') return;
  debugInstalled = true;
  try {
    Object.defineProperty(window, '__soforgeAudio', {
      configurable: true,
      enumerable: true,
      get(): AudioDebugHandle {
        return {
          get el() {
            return el;
          },
          get ctx() {
            return ctx;
          },
          get analyser() {
            return analyserNode;
          },
          get state() {
            return state;
          },
        };
      },
    });
  } catch {
    /* 只读 window 等异常环境忽略 */
  }
}

/** 找到（或确认丢失）承载声音的 <audio> 元素 */
function resolveElement(): HTMLAudioElement | null {
  if (el) return el;
  const d = doc();
  const found = d?.getElementById(AUDIO_ELEMENT_ID);
  if (found instanceof HTMLAudioElement) el = found;
  return el;
}

function warn(...args: unknown[]): void {
  try {
    if (typeof console !== 'undefined') console.warn(...args);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ 建图 */

/**
 * 只在 ctx 已 running 时调用：接上 destination。
 * 任何异常都退化为「元素直接出声」，不抛出、不中断播放。
 */
function buildGraph(): void {
  if (sourceTried || graphDegraded) return;
  if (!ctx || !el) return;
  sourceTried = true;
  try {
    const source = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    /* 音量真源是元素本身，gain 固定 1，避免双重衰减 */
    gain.gain.value = 1;
    source.connect(gain);
    gain.connect(ctx.destination);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    /* smoothingTimeConstant 是「上一批数据的权重」：0.78 时按 60fps 每帧读一次，
       阶跃要走 10 帧（≈165ms）才到目标的 90%，底鼓起振被滤成「一直挺响」。
       降到 0.6 后 5 帧（≈85ms）到位，瞬态留给上层，观感上的抖动由 useAudioLevels
       自己的 attack/release 收住——eq 三条也一起受益，不会额外抖。 */
    analyser.smoothingTimeConstant = 0.6;
    try {
      analyser.minDecibels = -85;
      analyser.maxDecibels = -10;
    } catch {
      /* 桩实现可能没有这两个 setter */
    }
    gain.connect(analyser);

    gainNode = gain;
    analyserNode = analyser;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    timeData = new Uint8Array(analyser.fftSize);
  } catch (err) {
    gainNode = null;
    analyserNode = null;
    freqData = null;
    timeData = null;
    graphDegraded = true;
    warn('[soforge] WebAudio 图搭建失败，退化为元素直接出声（仍可听，无电平动画）：', err);
  }
}

/** ctx 还没 running 就接图，会得到「有进度没声音」，所以先 resume 再接 */
function resumeContext(): Promise<boolean> {
  if (!ctx) return Promise.resolve(false);
  if (ctx.state === 'running') return Promise.resolve(true);
  if (ctx.state === 'closed') {
    ctx = null;
    state = 'unsupported';
    sync();
    return Promise.resolve(false);
  }
  return ctx
    .resume()
    .then(() => {
      const running = ctx?.state === 'running';
      state = running ? 'ready' : 'suspended';
      sync();
      return running;
    })
    .catch(() => {
      /* 自动播放策略：手势之外无法 resume */
      state = 'suspended';
      sync();
      return false;
    });
}

/**
 * 在用户手势里创建 / 唤醒 AudioContext 并接上音频图。
 * 返回 true 表示「上下文正在跑」，此时才真的有声音出口。
 */
export function ensureStarted(): Promise<boolean> {
  installDebugHandle();
  bindGesture();
  const node = resolveElement();
  const Ctor = audioCtor();
  if (!node) {
    /* 连承载声音的元素都没有：交由上层回落到模拟时钟 */
    if (state !== 'blocked') state = 'unsupported';
    sync();
    return Promise.resolve(false);
  }
  if (!Ctor) {
    /* 没有 WebAudio：元素自己就能出声，只是拿不到电平——不能误标 unsupported 让时钟改去累加 dt */
    webAudioUnavailable = true;
    if (state !== 'ready' && state !== 'blocked') state = 'idle';
    sync();
    return Promise.resolve(false);
  }
  if (!ctx) {
    try {
      ctx = new Ctor();
    } catch (err) {
      ctx = null;
      state = 'unsupported';
      sync();
      warn('[soforge] AudioContext 创建失败：', err);
      return Promise.resolve(false);
    }
    sync();
  }
  if (ctx.state === 'running') {
    buildGraph();
    if (state !== 'blocked') state = 'ready';
    sync();
    return Promise.resolve(true);
  }
  return resumeContext().then((running) => {
    if (running) {
      buildGraph();
      if (state !== 'blocked') state = 'ready';
      sync();
    }
    return running;
  });
}

/* ------------------------------------------------------------------ 手势 */

function onGesture(): void {
  if (state === 'unsupported') return;
  const node = resolveElement();
  if (!node) return;
  /* 元素已在播却还没接上（被拦截 / 未 resume）：重试真实播放 */
  if (!node.paused && state !== 'ready') {
    void play();
    return;
  }
  /* 已暂停时只做「解锁」：建好上下文，等用户按播放键时立刻有声，不擅自开播 */
  if (!ctx || ctx.state !== 'running') void ensureStarted();
}

/** pointerdown / keydown 都尝试 resume——覆盖键盘与触屏用户 */
function bindGesture(): void {
  if (gestureBound) return;
  const d = doc();
  if (!d) return;
  gestureBound = true;
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  d.addEventListener('pointerdown', onGesture, opts);
  d.addEventListener('keydown', onGesture, opts);
}

/** 卸载（测试隔离用） */
function unbindGesture(): void {
  const d = doc();
  if (!gestureBound || !d) return;
  gestureBound = false;
  d.removeEventListener('pointerdown', onGesture, { capture: true });
  d.removeEventListener('keydown', onGesture, { capture: true });
}

/* ------------------------------------------------------------------ 装载 */

/** 绑定元素（由 React 挂载 #soAudio 后调用） */
export function attach(node: HTMLAudioElement | null): void {
  installDebugHandle();
  if (node && node !== el) {
    el = node;
    loadedId = '';
    loadedSrc = '';
    sourceTried = false;
    graphDegraded = false;
  }
  bindGesture();
  sync();
}

/** 当前 #soAudio 元素（可能为 null） */
export function getElement(): HTMLAudioElement | null {
  return resolveElement();
}

/**
 * 装载某条曲目的真实音源。同一 id + 同一 src 重复调用是 no-op
 * （React StrictMode 双调用、路由切换重挂载都依赖这个幂等性）。
 * 资产缺席时把状态标成 unsupported，让时钟回落到 rAF 模拟。
 */
export function loadTrack(id: string, src?: string): void {
  installDebugHandle();
  const node = resolveElement();
  const nextSrc = src ?? audioSrcOf(id) ?? '';
  if (loadedId === id && loadedSrc === nextSrc) return;
  loadedId = id;
  loadedSrc = nextSrc;
  pendingSeek = null;
  if (seekTimer !== null) {
    clearTimeout(seekTimer);
    seekTimer = null;
  }
  if (!node) return;
  if (!nextSrc) {
    /* 没有 mp3：别把元素清空成无效 URL，直接标记不可用 */
    state = 'unsupported';
    sync();
    return;
  }
  try {
    node.src = nextSrc;
    node.load();
  } catch (err) {
    warn('[soforge] 音源装载失败：', err);
  }
  if (state === 'blocked' || state === 'unsupported') state = 'idle';
  sync();
}

/** 已装载的曲目 id（'' 表示还没有） */
export function getLoadedTrackId(): string {
  return loadedId;
}

/* ------------------------------------------------------------------ 传输 */

export function play(): Promise<EngineState> {
  const node = resolveElement();
  if (!node) {
    state = 'unsupported';
    sync();
    return Promise.resolve(state);
  }
  if (!loadedSrc) {
    state = 'unsupported';
    sync();
    return Promise.resolve(state);
  }
  return ensureStarted().then((running) =>
    node
      .play()
      .then(() => {
        /* 元素在播但 ctx 没跑起来 = 有进度没声音，诚实标成 suspended；
           浏览器根本没有 WebAudio 时元素直连出声，那是真的 ready */
        state = running || webAudioUnavailable ? 'ready' : 'suspended';
        sync();
        return state;
      })
      .catch(() => {
        state = 'blocked';
        sync();
        return state;
      }),
  );
}

export function pause(): void {
  const node = resolveElement();
  try {
    node?.pause();
  } catch (err) {
    warn('[soforge] 暂停失败：', err);
  }
  if (state === 'ready') {
    /* 'blocked' 是策略信号而不是播放态，暂停不该把它抹掉（dataset 要留得住原因） */
    state = 'idle';
    sync();
  }
}

export function getState(): EngineState {
  return state;
}

export function isAudible(): boolean {
  const node = resolveElement();
  return state === 'ready' && !!node && !node.paused && !node.ended;
}

/** 元素是否已经接进 analyser（决定动画吃真实电平还是吃包络） */
export function hasAnalyser(): boolean {
  return analyserNode !== null && freqData !== null && timeData !== null;
}

/** 图节点访问器：调试句柄、单测断言连接顺序都靠它 */
export function getContext(): AudioContext | null {
  return ctx;
}

export function getGainNode(): GainNode | null {
  return gainNode;
}

export function getAnalyserNode(): AnalyserNode | null {
  return analyserNode;
}

export function isGraphDegraded(): boolean {
  return graphDegraded;
}

/** 浏览器是否具备 WebAudio（false 时动画走 envelope 回落，声音仍来自元素） */
export function isWebAudioAvailable(): boolean {
  return audioCtor() !== null;
}

export function getCurrentTime(): number {
  const t = resolveElement()?.currentTime;
  return typeof t === 'number' && Number.isFinite(t) ? t : 0;
}

/** 真实时长；未知（NaN / jsdom）返回 0，由上层回落 track.dur */
export function getDuration(): number {
  const d = resolveElement()?.duration;
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : 0;
}

/* ------------------------------------------------------------------ seek */

function writeCurrentTime(sec: number): void {
  const node = resolveElement();
  if (!node) return;
  try {
    node.currentTime = Math.max(0, sec);
  } catch (err) {
    warn('[soforge] seek 失败：', err);
  }
}

function clearSeekTimer(): void {
  if (seekTimer !== null) {
    clearTimeout(seekTimer);
    seekTimer = null;
  }
}

function flushPendingSeek(): void {
  clearSeekTimer();
  if (pendingSeek === null) return;
  const t = pendingSeek;
  pendingSeek = null;
  lastSeekWrite = Date.now();
  writeCurrentTime(t);
}

/**
 * seek 元素。`immediate`（pointerup / 键盘跳段）立即精确写入；
 * 拖拽过程中的写入按 ≤10 次/秒节流，并在窗口末尾补写最后一次目标值。
 * readyState<1（元数据还没到）时排队，等 loadedmetadata 再落。
 */
export function seek(sec: number, immediate = false): void {
  const node = resolveElement();
  const target = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  if (!node) return;
  if (immediate) {
    pendingSeek = null;
    clearSeekTimer();
    lastSeekWrite = Date.now();
    writeCurrentTime(target);
    return;
  }
  if (node.readyState < 1) {
    pendingSeek = target;
    return;
  }
  const elapsed = Date.now() - lastSeekWrite;
  if (elapsed >= SEEK_MIN_INTERVAL_MS) {
    lastSeekWrite = Date.now();
    writeCurrentTime(target);
    return;
  }
  pendingSeek = target;
  if (seekTimer === null) {
    seekTimer = setTimeout(flushPendingSeek, SEEK_MIN_INTERVAL_MS - elapsed);
  }
}

/** 元数据到位后补写排队的 seek（由时钟 hook 在 loadedmetadata 里调） */
export function flushSeek(): void {
  flushPendingSeek();
}

/* ------------------------------------------------------------------ 音量 */

export function setVolume(v01: number): void {
  const node = resolveElement();
  if (!node) return;
  const next = clamp01(v01);
  if (Math.abs(node.volume - next) < 0.001) return;
  try {
    node.volume = next;
  } catch (err) {
    warn('[soforge] 音量设置失败：', err);
  }
}

export function getVolume(): number {
  const v = resolveElement()?.volume;
  return typeof v === 'number' && Number.isFinite(v) ? clamp01(v) : 1;
}

export function setMuted(muted: boolean): void {
  const node = resolveElement();
  if (!node) return;
  const next = Boolean(muted);
  if (node.muted === next) return;
  try {
    node.muted = next;
  } catch (err) {
    warn('[soforge] 静音设置失败：', err);
  }
}

export function isMuted(): boolean {
  return Boolean(resolveElement()?.muted);
}

/* ------------------------------------------------------------------ 电平 */

function bandAverage(startHz: number, endHz: number): number {
  if (!freqData || !ctx) return 0;
  const nyquist = (ctx.sampleRate || 48000) / 2;
  const bins = freqData.length;
  const from = Math.max(0, Math.floor((startHz / nyquist) * bins));
  const to = Math.min(bins, Math.max(from + 1, Math.ceil((endHz / nyquist) * bins)));
  let sum = 0;
  for (let i = from; i < to; i++) sum += freqData[i];
  return clamp01(sum / (to - from) / 255);
}

/**
 * 真实电平：rms 走时域（RMS），三个频段按 FFT 能量均值。
 * 频段划分按任务约定：low≈20–160Hz，mid≈160–2k，high≈2k–8k。
 * 没有 analyser 时返回全 0（上层用 envelope.peaks 插值兜底）。
 */
export function readLevels(): AudioLevels {
  const analyser = analyserNode;
  if (!analyser || !freqData || !timeData) return NO_LEVELS;
  try {
    analyser.getByteTimeDomainData(timeData);
    analyser.getByteFrequencyData(freqData);
  } catch (err) {
    warn('[soforge] 电平读取失败：', err);
    return NO_LEVELS;
  }
  let acc = 0;
  for (let i = 0; i < timeData.length; i++) {
    const v = (timeData[i] - 128) / 128;
    acc += v * v;
  }
  const rms = Math.sqrt(acc / Math.max(1, timeData.length));
  return {
    /* 音乐信号的时域 RMS 通常在 0.05–0.35，放大到观感合适的 0..1 */
    rms: clamp01(rms * 3.1),
    low: bandAverage(20, 160),
    mid: bandAverage(160, 2000),
    high: bandAverage(2000, 8000),
  };
}

/* ------------------------------------------------------------------ 频谱 */

/**
 * 斜率补偿基准与强度。这里的 (f/1k)^0.25 **不是**为了让频谱「看起来平」（那是
 * `useAudioLevels` 每档自校准该管的事），只为把低频档从 `getByteFrequencyData` 的
 * 饱和区拉出来：底鼓常年顶着 maxDecibels 时读数恒为 1，动态被不可逆地削掉，
 * 后面再怎么归一都救不回来。实测补偿后低频档落在 0.27–0.34、高频档 0.34–0.67。
 */
const TILT_REF_HZ = 1000;
const TILT_EXP = 0.25;
/** 低频端不因补偿而反噬（30Hz 档的中心 ≈ 35Hz，0.43× 已足够把底鼓从饱和区拉回来） */
const TILT_MAX = 2.2;

function tiltOf(hz: number): number {
  if (!(hz > 0)) return 1;
  return Math.min(TILT_MAX, Math.pow(hz / TILT_REF_HZ, TILT_EXP));
}

/**
 * 对数分带的实时频谱能量（写进 out[0..n-1]，值域 0..1），供波形竖条的逐条律动使用。
 *
 * 与 readLevels 的三条宽带是两件事：`rms` 在响度归一化的成品里几乎不变（这正是
 * 「整排竖条看着不动」的主因），节奏信息住在**各频带各自的相对起伏**里，
 * 量纲换算与动态拉伸由 `useAudioLevels.computeWaveBands` 负责。
 *
 *  - 分带边界取 `wave.ts` 的 bandEdgesHz，与界面 `--lvl-b*` 通道同一份真源；
 *  - 每带乘 (f/1k)^0.25 的斜率补偿，夹在 TILT_MAX 内（理由见 tiltOf 上方注释）；
 *  - 无 analyser / 读失败返回 false 且**不写 out**，由调用方决定回落哪一路。
 */
export function readSpectrum(out: Float32Array): boolean {
  const analyser = analyserNode;
  if (!analyser || !freqData || !ctx || out.length === 0) return false;
  const bins = freqData.length;
  if (bins === 0) return false;
  try {
    analyser.getByteFrequencyData(freqData);
  } catch (err) {
    warn('[soforge] 频谱读取失败：', err);
    return false;
  }
  const nyquist = (ctx.sampleRate || 48000) / 2;
  for (let b = 0; b < out.length; b++) {
    const [f0, f1] = bandEdgesHz(b, out.length);
    const from = Math.min(bins - 1, Math.max(0, Math.floor((f0 / nyquist) * bins)));
    const to = Math.min(bins, Math.max(from + 1, Math.ceil((f1 / nyquist) * bins)));
    let sum = 0;
    for (let i = from; i < to; i++) sum += freqData[i];
    out[b] = clamp01((sum / (to - from) / 255) * tiltOf(Math.sqrt(f0 * f1)));
  }
  return true;
}

/* ------------------------------------------------------------------ 复位 */

/** 全量复位（仅测试与热更新用）：断开手势、丢弃上下文、清掉所有模块级标记 */
export function resetEngine(): void {
  unbindGesture();
  clearSeekTimer();
  pendingSeek = null;
  lastSeekWrite = 0;
  if (ctx && ctx.state !== 'closed') {
    try {
      void ctx.close();
    } catch {
      /* 桩实现可能没有 close */
    }
  }
  ctx = null;
  gainNode = null;
  analyserNode = null;
  freqData = null;
  timeData = null;
  sourceTried = false;
  graphDegraded = false;
  webAudioUnavailable = false;
  loadedId = '';
  loadedSrc = '';
  el = null;
  state = 'idle';
  sync();
}

/** 引擎聚合导出，便于 `audioEngine.play()` 这种读法 */
export const audioEngine = {
  attach,
  ensureStarted,
  loadTrack,
  play,
  pause,
  seek,
  flushSeek,
  setVolume,
  getVolume,
  setMuted,
  isMuted,
  readLevels,
  readSpectrum,
  hasAnalyser,
  getDuration,
  getCurrentTime,
  getState,
  isAudible,
  getElement,
  getLoadedTrackId,
  resetEngine,
};

export default audioEngine;
