import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import type { Track } from '../data/music';
import { fetchTrending, type ApiTrack } from '../lib/api';
import {
  backoffMsOf,
  classifyFailure,
  qualityRankOf,
  remoteOf,
  toLocalTracks,
  type FailureInfo,
} from '../lib/trackBridge';
import { primeStreamCORS } from './audioBind';
import {
  ACCENT_IDS,
  THEME_IDS,
  type AccentId,
  type Density,
  type LyricMode,
  type RepeatMode,
  type ThemeId,
  type ViewId,
  type WaveMode,
} from '../data/themes';
import { clamp } from '../lib/format';

export const STORAGE_KEY = 'soforge-music-design-v1';

/* 背景虚化：v2 起默认落在「满版海报」区间（见 usePlayerTheme 的 POSTER_BLUR_MAX_PX），
   64px 是 v1 时代从未调过滑杆的旧默认，迁移时替换，用户自定义值原样保留。 */
export const DEFAULT_BLUR = 8;
const LEGACY_DEFAULT_BLUR = 64;
/** v1 → v2 的虚化默认迁移只在该版本之前执行一次，别在后续升版时顺手重放它 */
const BLUR_MIGRATED_FROM = 2;
/**
 * v2 → v3：存档里的 `idx` 从「本地 8 首的第几个」变成「哪一首」（`currentId`）。
 * 曲库真源不再定长之后，只存位置会让远端列表一换、老存档静默指到另一首歌。
 */
export const PERSIST_VERSION = 3;

/** 曲库真源：尚未加载（空）、测试/本地夹具、或后端列表 */
export type CatalogKind = 'empty' | 'local' | 'remote';
export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 后端 /trending 一次会回上百条（上游未必理会 limit），列表侧的默认截断长度 */
export const CATALOG_LIMIT_DEFAULT = 24;
export const CATALOG_LIMIT_MAX = 200;
/** 曲目身份前缀分隔符：远端键是 `source:id`，本地演示曲目的裸 id（t1..t8）不含它 */
const REMOTE_KEY_SEP = ':';
/**
 * 一次性播种（legacy `liked` → playlistStore 收藏集）最多取多少个键。
 * 收藏真源已经在 `soforge-music-playlists-v1` 那边封顶（`MAX_FAVORITES`），这里只是
 * 防止一份坏存档往内存里塞几万条；超出部分按插入顺序丢弃。
 */
const LEGACY_LIKED_CAP = 512;

export interface PlayerDataState {
  view: ViewId;
  /**
   * 当前曲库真源（唯一）。生产初始为空数组，`loadCatalog()` 成功后换成后端映射出来的
   * 远端曲目；后端缺席时保持空曲库与诚实空态，不再回落任何本地 mock 曲目。
   * 所有派生（`currentTrackOf` / `order` 长度 / 收藏初值）都只读它。
   */
  tracks: Track[];
  catalogKind: CatalogKind;
  catalogStatus: CatalogStatus;
  /** 最近一次装载失败的可判定形态（区分「后端没起」与「搜太快了」），成功或未失败为 null */
  catalogError: FailureInfo | null;
  /** 已生效/正在请求的列表签名（`limit|genre`），用来做「切页面不重复拉」 */
  catalogSig: string;
  catalogLoadedAt: number;
  /** 限流退避的最早重试时刻（`Date.now()` 口径）；0 表示没有闸门 */
  catalogRetryAt: number;
  /**
   * 旧存档（`soforge-music-design-v1` 里那份 `liked`）带来的待播种收藏键。
   * **内存态、不落盘**：`partialize` 里没有它，取走（`takeLegacyLikedSeeds`）即清空。
   * 收藏的唯一真源是 `store/playlistStore.ts`，播放器存档从此不再持有收藏语义。
   */
  legacyLiked: string[];
  /**
   * 待恢复的曲目身份（内存态，**不落盘**）。
   * 来源：存档里的 `currentId` 在重水合那一刻还没进表（初始曲库为空），远端曲目要等
   * `loadCatalog()` 才进表。把这个键留到这里，列表落地时由 `setTracks` 按身份续上同一首歌；
   * 找不到就诚实回到 0。一次性消费（任何一次非空 `setTracks` 都会清掉它），
   * 之后所有落盘的 `currentId` 都反映用户真实在播的曲目，不会反过来劫持手动切歌。
   */
  resumeId: string;
  order: number[];
  idx: number;
  time: number;
  playing: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  volume: number;
  muted: boolean;
  photo: boolean;
  showLyric: boolean;
  theme: ThemeId;
  accent: AccentId;
  fx: boolean;
  motion: boolean;
  density: Density;
  lymode: LyricMode;
  wave: WaveMode;
  blur: number;
  trackEpoch: number;
  seekNonce: number;
  /**
   * 「同一首原地重来一次」的信号：单曲循环走到曲尾时曲目身份不变（`trackEpoch` 不动，
   * 免得封面/波形/歌词白重建一轮），时钟 hook 靠它把被 `ended` 原生暂停的 <audio> 推回去。
   */
  replayNonce: number;
  /** 来自 <audio>.duration 的真实秒数；0 表示还没拿到，回落 track.dur */
  realDur: number;
  /**
   * 队列是否已被「账号队列 / 手动入队结果」钉住（内存态、不落盘）。
   * 置位后远端曲库刷新只更新曲目表，不重排/清空当前队列；退出登录也保留队列与这把锁。
   */
  queueLocked: boolean;
}

export type RemoveResult = 'removed' | 'last' | 'missing';

/** 播放状态快照：随机/循环/播放暂停/进度/音量/静音，与 `/library/queue` 快照同口径 */
export interface PlayerPlaybackState {
  shuffle: boolean;
  repeat: RepeatMode;
  playing: boolean;
  positionSeconds: number;
  volume: number;
  muted: boolean;
}

export interface LoadCatalogOptions {
  limit?: number;
  genre?: string;
  /** 忽略「已成功 / 仍在退避」的判定，强制再打一次（重放入口） */
  force?: boolean;
  /** 已经拿到手的响应（搜索页复用、单测注入）：给了就不发 /trending */
  list?: ApiTrack[];
}

export interface LoadCatalogResult {
  ok: boolean;
  /** 本轮之后真正生效的曲目表——失败时保持原来的表（初始空曲库仍为空），不会被清空 */
  tracks: Track[];
  /** 命中缓存或复用了在飞的请求 ⇒ 这一轮一个请求都没发 */
  reused: boolean;
  failure: FailureInfo | null;
}

export interface PlayerActions {
  setView: (view: ViewId) => void;
  /** 替换曲库真源（会按曲目身份重定位 `idx`，并对远端项预先打开 CORS 模式） */
  setTracks: (list: Track[], kind?: CatalogKind) => void;
  loadCatalog: (opts?: LoadCatalogOptions) => Promise<LoadCatalogResult>;
  reloadCatalog: (opts?: Omit<LoadCatalogOptions, 'force'>) => Promise<LoadCatalogResult>;
  /** 显式清空曲库回到空态（不再回落本地演示曲目） */
  resetCatalog: () => void;
  playTrack: (track: Track) => void;
  /**
   * 整张专辑/合集播放（设计稿 `playList`）：用 `list` 替换队列（按 id 去重、保持传入顺序），
   * 从 `startId` 对应项或第一首开始播；空列表是 no-op（不改变当前播放）。
   * 不在 `tracks` 真源里的曲目会先并进真源，队列里存的是 `tracks` 下标。
   */
  playTracks: (list: Track[], startId?: string) => void;
  /** 追加到队尾但不切歌；返回是否真的新增了队列项 */
  queueTrack: (track: Track) => boolean;
  /**
   * 取走旧存档 `liked` 里点过赞的键（一次性播种给 playlistStore）。
   * **取走即清空**，且它从不落盘，所以同一个键最多被播种一次，取消收藏不会被旧存档复活。
   */
  takeLegacyLikedSeeds: () => string[];
  togglePlay: () => void;
  setPlaying: (on: boolean) => void;
  seek: (sec: number) => void;
  advance: (dt: number) => void;
  /** 真实时钟写入（音频 currentTime 驱动），与 advance 的模拟累加互斥 */
  setTime: (sec: number) => void;
  setRealDur: (sec: number) => void;
  next: (auto?: boolean) => void;
  prev: () => void;
  playTrackById: (id: string) => void;
  toggleShuffle: () => boolean;
  cycleRepeat: () => RepeatMode;
  setVolume: (v: number) => void;
  setMuted: (muted: boolean) => void;
  toggleMute: () => void;
  adjustVolume: (delta: number) => void;
  setTheme: (theme: ThemeId) => void;
  cycleTheme: (dir?: number) => ThemeId;
  setAccent: (accent: AccentId) => void;
  setFx: (on: boolean) => void;
  toggleFx: () => void;
  setMotion: (on: boolean) => void;
  toggleMotion: () => void;
  setDensity: (d: Density) => void;
  setLymode: (m: LyricMode) => void;
  setWave: (w: WaveMode) => void;
  toggleWave: () => WaveMode;
  setBlur: (v: number) => void;
  setPhoto: (on: boolean) => void;
  togglePhoto: () => void;
  setShowLyric: (on: boolean) => void;
  toggleShowLyric: () => void;
  sortQueueByQuality: () => void;
  removeFromQueue: (trackId: string) => RemoveResult;
  clearQueue: () => void;
  /**
   * 队列内拖动/键盘调位：把 `order` 第 `from` 项移到第 `to` 位（两者都是 `order` 下标）。
   * 当前曲目身份保持不变（`idx` 跟着它走），不重载音频、不重置进度；越界或原地不动返回 false。
   */
  reorderQueue: (from: number, to: number) => boolean;
  /**
   * 用服务端队列整体替换本地队列（启动同步 / 冲突时服务端非空优先）：
   * `list` 按服务端顺序给出本地曲目，`currentId` 是服务端当前曲目身份（null 取第一首）。
   * 返回是否真的应用（空列表或身份不合法返回 false，调用方保留本地队列）。
   */
  hydrateQueue: (list: Track[], currentId: string | null) => boolean;
  /**
   * 用服务端快照应用播放状态（随机/循环/播放暂停/音量/静音/进度），不改动队列。
   * `applyPosition:false` 用于服务端没有当前曲目（如空队列快照）时保留本机进度；
   * 应用位置时会夹紧到当前曲目时长并推进 `seekNonce`，让时钟把音频元素 seek 过去。
   */
  hydratePlayback: (playback: PlayerPlaybackState, opts?: { applyPosition?: boolean }) => void;
  /** 钉住当前队列：之后远端曲库刷新不再重排队列（空服务端上传本地队列后用） */
  pinQueue: () => void;
}

export type PlayerState = PlayerDataState & PlayerActions;

export function systemTheme(): ThemeId {
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'linen' : 'obsidian';
  } catch {
    return 'obsidian';
  }
}

export function systemMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * 旧存档 `state.liked` → 待播种键数组（只取值为 `true` 的键，形状不对一律丢掉）。
 * 纯函数，独立导出是为了让单测能直接喂一份 v1/v2 形状的信封内容验证迁移口径。
 * 冒号规则与 `lib/favoritesSync.ts` 一致：本地演示曲目的裸 id（t1..t8）也照样播种，
 * 收藏集对两类键一视同仁，只有「出队同步」那一步才区分远端身份。
 */
export function legacyLikedKeys(raw: unknown, limit = LEGACY_LIKED_CAP): string[] {
  if (!isRecord(raw)) return [];
  const keys: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value !== true) continue;
    const k = key.trim();
    /* 与 isRemoteTrackId 同一套形状判定：空串、首尾冒号的脏键不进收藏 */
    if (!k || k.startsWith(REMOTE_KEY_SEP) || k.endsWith(REMOTE_KEY_SEP)) continue;
    keys.push(k);
    if (keys.length >= limit) break;
  }
  return keys;
}

/**
 * 读真源的统一口径。`tracks` 缺失时返回空数组（生产初始即空曲库），不回落任何 mock 曲目。
 */
export function trackListOf(state: { tracks?: Track[] } | null | undefined): Track[] {
  const list = state?.tracks;
  return Array.isArray(list) ? list : [];
}

export function allTrackOrder(tracks: Track[] = []): number[] {
  return tracks.map((_, i) => i);
}

export function createInitialData(): PlayerDataState {
  return {
    view: 'now',
    tracks: [],
    catalogKind: 'empty',
    catalogStatus: 'idle',
    catalogError: null,
    catalogSig: '',
    catalogLoadedAt: 0,
    catalogRetryAt: 0,
    /* 一次性播种槽：merge 里从 raw.liked 填，取走即空，从不写回 localStorage */
    legacyLiked: [],
    resumeId: '',
    order: [],
    idx: 0,
    time: 0,
    playing: false,
    shuffle: false,
    repeat: 'all',
    volume: 72,
    muted: false,
    photo: true,
    showLyric: true,
    theme: systemTheme(),
    accent: 'moonlight',
    fx: true,
    motion: systemMotion(),
    density: 'normal',
    lymode: 'karaoke',
    wave: 'bars',
    blur: DEFAULT_BLUR,
    trackEpoch: 0,
    seekNonce: 0,
    replayNonce: 0,
    realDur: 0,
    queueLocked: false,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pickBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function pickNumber(v: unknown, min: number, max: number, fallback: number, integer = false): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const n = integer ? Math.round(v) : v;
  return clamp(n, min, max);
}

function pickEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

const DENSITIES: readonly Density[] = ['compact', 'normal', 'roomy'];
const LYC_MODES: readonly LyricMode[] = ['karaoke', 'line', 'static'];
const WAVE_MODES: readonly WaveMode[] = ['bars', 'line'];
const REPEAT_MODES: readonly RepeatMode[] = ['all', 'one', 'off'];

/* 重水合防御：任何坏 JSON / 未知字段 / 越界值都回退默认，绝不崩溃 */
export function sanitizePersisted(raw: unknown, fallback: PlayerDataState): Partial<PlayerDataState> {
  if (!isRecord(raw)) {
    return {
      theme: fallback.theme,
      accent: fallback.accent,
      fx: fallback.fx,
      motion: fallback.motion,
      density: fallback.density,
      lymode: fallback.lymode,
      wave: fallback.wave,
      blur: fallback.blur,
      volume: fallback.volume,
      muted: fallback.muted,
      repeat: fallback.repeat,
      shuffle: fallback.shuffle,
      idx: fallback.idx,
      resumeId: '',
      /* 坏存档里没有 liked 可读，播种槽留空 */
      legacyLiked: [],
      photo: fallback.photo,
      showLyric: fallback.showLyric,
    };
  }

  const theme = pickEnum(raw.theme, THEME_IDS, fallback.theme);
  const accent = pickEnum(raw.accent, ACCENT_IDS, fallback.accent);
  const density = pickEnum(raw.density, DENSITIES, fallback.density);
  const lymode = pickEnum(raw.lymode, LYC_MODES, fallback.lymode);
  const wave = pickEnum(raw.wave, WAVE_MODES, fallback.wave);
  const repeat = pickEnum(raw.repeat, REPEAT_MODES, fallback.repeat);
  const blur = Math.round(pickNumber(raw.blur, 0, 100, fallback.blur));
  const volume = Math.round(pickNumber(raw.volume, 0, 100, fallback.volume));
  const rawMuted = pickBool(raw.muted, volume === 0);
  const muted = rawMuted || volume === 0;
  const idx = resolveIdx(raw, fallback);
  /* 旧那份 liked 不再进状态，只留下「曾经点过赞」的键给一次性播种（见 takeLegacyLikedSeeds） */
  const legacyLiked = legacyLikedKeys(raw.liked);

  return {
    theme,
    accent,
    fx: pickBool(raw.fx, fallback.fx),
    motion: pickBool(raw.motion, fallback.motion),
    density,
    lymode,
    wave,
    blur,
    volume,
    muted,
    repeat,
    shuffle: pickBool(raw.shuffle, fallback.shuffle),
    idx,
    /* 存档指的是当前表里没有的那一首：把身份留给下一次 setTracks，别在列表落地前就丢掉 */
    resumeId: recoverPosition(raw, fallback).resumeId,
    legacyLiked,
    photo: pickBool(raw.photo, fallback.photo),
    showLyric: pickBool(raw.showLyric, fallback.showLyric),
  };
}

/**
 * 恢复「上次播的是哪一首」，同时给出还没兑现的身份。
 *
 * 优先按身份（`currentId`）在当前列表里找位置：列表长度一变，纯下标就会指错歌。
 * 有身份但当前表里没有 ⇒ `idx` 诚实回到 0，并把键放进 `resumeId`，等真源换成远端列表时再由
 * `setTracks` 续上（重水合时远端曲目还没进表，这是必然发生的中间态，不是错误）。
 * 完全没有身份（v2 及更早的存档，且 migrate 没能补上）⇒ 才按下标夹紧，与旧行为一致。
 */
export function recoverPosition(
  raw: Record<string, unknown>,
  fallback: PlayerDataState,
): { idx: number; resumeId: string } {
  const list = trackListOf(fallback);
  const key = typeof raw.currentId === 'string' ? raw.currentId.trim() : '';
  if (key) {
    const at = list.findIndex((t) => t.id === key);
    return at >= 0 ? { idx: at, resumeId: '' } : { idx: 0, resumeId: key };
  }
  return { idx: pickNumber(raw.idx, 0, Math.max(0, list.length - 1), fallback.idx, true), resumeId: '' };
}

export function resolveIdx(raw: Record<string, unknown>, fallback: PlayerDataState): number {
  return recoverPosition(raw, fallback).idx;
}

/**
 * persist 迁移：zustand 传入的是内层 state（不是 { state, version } 信封），版本号是第二个入参。
 * v1 → v2 只做一件事：把「从未调过滑杆」的旧默认虚化 64 换成海报态默认 8（用户主动调过的值原样保留）；
 * v2 → v3 起存档以曲目身份 `currentId` 为准；本地演示曲目表已移除，因此旧 v2 的纯下标
 * 不再能翻译成具体曲目身份，重水合时诚实回到空曲库第 0 位，等远端列表落地。
 *
 * 收藏退休（不升版本号）：`liked` / `favoriteRowIds` 从状态与 `partialize` 里删掉了，真源换成
 * `soforge-music-playlists-v1`。这里**故意保留** `state.liked` 原样往下传——它是 merge 里
 * `legacyLikedKeys` 唯一的读取点；升版反而会让 v3 那份带 liked 的存档绕过 migrate。
 * 坏形状一律交给 merge 里的 sanitizePersisted 兜底。
 */
export function migratePersisted(state: unknown, version: number): Partial<PlayerDataState> {
  if (!isRecord(state)) return {};
  const next = { ...state } as Partial<PlayerDataState> & { currentId?: string };
  if (version < BLUR_MIGRATED_FROM && next.blur === LEGACY_DEFAULT_BLUR) {
    next.blur = DEFAULT_BLUR;
  }
  if (version < PERSIST_VERSION && typeof next.currentId !== 'string') {
    /* 旧本地曲目表已删除，无法再把下标映射成曲目身份；保留 idx 交由空曲库夹紧 */
    next.currentId = '';
  }
  return next;
}

/* 仅当持久化切片真正变化时才落盘：rAF 时钟每帧更新 time 不会触发 localStorage 写入 */
const lastWritten = new Map<string, string>();

const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      const raw = localStorage.getItem(name);
      if (!raw) return null;
      JSON.parse(raw);
      return raw;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      if (lastWritten.get(name) === value) return;
      localStorage.setItem(name, value);
      lastWritten.set(name, value);
    } catch {
      /* 隐私模式等场景忽略 */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
      lastWritten.delete(name);
    } catch {
      /* ignore */
    }
  },
};

export function currentTrackOf(state: Pick<PlayerDataState, 'order' | 'idx' | 'tracks'>): Track | null {
  const list = trackListOf(state);
  const order = Array.isArray(state?.order) ? state.order : [];
  if (!list.length || !order.length) return null;
  const trackIndex = order[state.idx] ?? order[0];
  return list[trackIndex] ?? list[order[0]] ?? list[0] ?? null;
}

export function selectCurrentTrack(state: PlayerState): Track | null {
  return currentTrackOf(state);
}

/** 当前曲目的远端身份（`source:id`）；非远端曲目回自己的裸 id，无曲目为空串 */
export function currentTrackKeyOf(state: Pick<PlayerDataState, 'order' | 'idx' | 'tracks'>): string {
  const track = currentTrackOf(state);
  return remoteOf(track)?.key ?? track?.id ?? '';
}

/**
 * 播放总长的唯一口径：拿到 <audio>.duration 就以它为准，
 * 拿不到（未装载 / 加载失败 / jsdom）再回落曲目文案里的 track.dur。
 */
export function playDurationOf(
  state: Pick<PlayerDataState, 'realDur' | 'order' | 'idx' | 'tracks'>,
): number {
  return state.realDur > 0 ? state.realDur : (currentTrackOf(state)?.dur ?? 0);
}

interface NextResult {
  idx: number;
  time: number;
  playing?: boolean;
  /** 单曲循环的曲尾自动重播：曲目身份不变，靠 replayNonce 通知时钟原地重新起播 */
  replay?: boolean;
  trackEpoch: number;
}

function computeNext(s: PlayerDataState, auto: boolean): NextResult {
  const len = s.order.length;
  if (len === 0) return { idx: 0, time: 0, playing: false, trackEpoch: s.trackEpoch };
  if (len <= 1) {
    /* 队列只剩一首：单曲循环仍是原地重来，不抖 epoch */
    if (auto && s.repeat === 'one') return { idx: s.idx, time: 0, replay: true, trackEpoch: s.trackEpoch };
    if (auto && s.repeat === 'off') return { idx: s.idx, time: 0, playing: false, trackEpoch: s.trackEpoch };
    if (s.shuffle && len === 1) return { idx: 0, time: 0, trackEpoch: s.trackEpoch + 1 };
    return { idx: 0, time: 0, trackEpoch: s.trackEpoch + 1 };
  }
  /* 单曲循环优先于随机：曲尾自动重播当前，不被 shuffle 打乱 */
  if (auto && s.repeat === 'one') {
    return { idx: s.idx, time: 0, replay: true, trackEpoch: s.trackEpoch };
  }
  if (s.shuffle) {
    const pool = s.order.map((_, i) => i).filter((i) => i !== s.idx);
    const pick = pool[Math.floor(Math.random() * pool.length)] ?? s.idx;
    return { idx: pick, time: 0, trackEpoch: s.trackEpoch + 1 };
  }
  if (s.idx < len - 1) {
    return { idx: s.idx + 1, time: 0, trackEpoch: s.trackEpoch + 1 };
  }
  /* 队列尾部 */
  if (auto && s.repeat === 'off') {
    return { idx: s.idx, time: 0, playing: false, trackEpoch: s.trackEpoch };
  }
  return { idx: 0, time: 0, trackEpoch: s.trackEpoch + 1 };
}

interface PersistedShape {
  theme: ThemeId;
  accent: AccentId;
  fx: boolean;
  motion: boolean;
  density: Density;
  lymode: LyricMode;
  wave: WaveMode;
  blur: number;
  volume: number;
  muted: boolean;
  repeat: RepeatMode;
  shuffle: boolean;
  idx: number;
  /** 当前曲目的身份（`source:id` 或本地 t1..t8）：列表长度会变，光靠 idx 会指错歌 */
  currentId: string;
  /* 收藏字段已退休：真源在 soforge-music-playlists-v1，这份存档不再出现 liked */
  photo: boolean;
  showLyric: boolean;
}

/* ------------------------------------------------------------------ 曲库装载 */

/**
 * 在飞的请求（模块级而不是 state）：两个组件同一帧各调一次 `loadCatalog()` 必须只发一个请求，
 * 而 `set({catalogStatus:'loading'})` 要等 React 提交才可见，靠 state 判重会漏。
 * 完成/失败后由自己摘掉（比较的是对象身份，不会误伤后来者）。
 */
interface Inflight {
  sig: string;
  promise: Promise<LoadCatalogResult>;
}
let inflight: Inflight | null = null;

function limitOf(value: unknown): number {
  const n = typeof value === 'number' ? Math.round(value) : CATALOG_LIMIT_DEFAULT;
  if (!Number.isFinite(n) || n <= 0) return CATALOG_LIMIT_DEFAULT;
  return Math.min(CATALOG_LIMIT_MAX, n);
}

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => ({
      ...createInitialData(),

      setView: (view) => set({ view }),

      /**
       * 替换曲库真源。队列（`order`）仍是下标数组，但长度跟着 `tracks` 走；
       * 当前曲目按**身份**在新表里重定位，找不到就诚实回到 0（并抖一次 epoch 让时钟重装载）。
       * 远端列表落地时顺手把 `#soAudio` 的 CORS 模式打开——必须在任何装载之前，
       * 事后改属性不生效（见 store/audioBind.ts 的注释）。
       */
      setTracks: (list, kind = 'remote') => {
        const next = (Array.isArray(list) ? list : []).filter(
          (t) => !!t && typeof t.id === 'string' && t.id.length > 0,
        );
        const s = get();
        /* 空结果：远端刷新只更新真源，不保留过期队列；但被服务端/手动结果钉住的队列仍原样保留 */
        if (!next.length) {
          if (kind === 'remote' && s.queueLocked && s.order.length > 0 && s.tracks.length > 0) {
            set({ catalogKind: kind });
            return;
          }
          const had = s.tracks.length > 0 || s.order.length > 0;
          set({
            tracks: [],
            catalogKind: kind,
            order: [],
            idx: 0,
            time: 0,
            realDur: 0,
            playing: false,
            queueLocked: false,
            ...(had ? { trackEpoch: s.trackEpoch + 1, seekNonce: s.seekNonce + 1 } : {}),
          });
          return;
        }
        if (kind === 'remote') primeStreamCORS();
        /* 队列已被服务端/手动结果钉住：远端曲库刷新只合并曲目表，保留当前队列顺序与当前曲目。
           队列里不在新曲库中的歌补到表尾，保证 order 引用的下标始终有效。 */
        if (kind === 'remote' && s.queueLocked && s.order.length > 0) {
          const merged = next.slice();
          const indexById = new Map<string, number>();
          merged.forEach((t, i) => { if (!indexById.has(t.id)) indexById.set(t.id, i); });
          const queueTracks = s.order.map((oi) => s.tracks[oi]).filter((t): t is Track => !!t && typeof t.id === 'string' && t.id.length > 0);
          for (const t of queueTracks) {
            if (!indexById.has(t.id)) {
              indexById.set(t.id, merged.length);
              merged.push(t);
            }
          }
          const mapOi = (oi: number): number | null => {
            const t = s.tracks[oi];
            if (!t) return null;
            const at = indexById.get(t.id);
            return at === undefined ? null : at;
          };
          const order: number[] = [];
          let nextIdx = 0;
          const currentId = s.order[s.idx] !== undefined ? s.tracks[s.order[s.idx]]?.id : undefined;
          for (const oi of s.order) {
            const at = mapOi(oi);
            if (at === undefined || at === null) continue;
            if (currentId && s.tracks[oi]?.id === currentId) nextIdx = order.length;
            order.push(at);
          }
          if (!order.length) return;
          const kept = currentId ? order.some((_, i) => merged[order[i]]?.id === currentId) : false;
          set({
            tracks: merged,
            catalogKind: kind,
            resumeId: '',
            order,
            idx: kept ? nextIdx : 0,
            ...(kept ? {} : { time: 0, realDur: 0, trackEpoch: s.trackEpoch + 1, seekNonce: s.seekNonce + 1 }),
          });
          return;
        }
        const hadCatalog = s.tracks.length > 0;
        /* 先兑现「待恢复身份」（重水合时远端曲目还没进表留下的那一个），再退回「当前这首」 */
        const wanted = s.resumeId && next.some((t) => t.id === s.resumeId)
          ? s.resumeId
          : currentTrackOf(s)?.id && next.some((t) => t.id === currentTrackOf(s)?.id)
            ? currentTrackOf(s)?.id ?? ''
            : '';
        const at = wanted ? next.findIndex((t) => t.id === wanted) : -1;
        const kept = at >= 0;
        set({
          tracks: next,
          catalogKind: kind,
          resumeId: '',
          order: allTrackOrder(next),
          idx: kept ? at : 0,
          queueLocked: kind === 'remote' ? s.queueLocked : false,
          /* 从空曲库切到有声曲库：自动起播第一首（与旧版本地初始即播口径一致） */
          ...(hadCatalog ? {} : { playing: true }),
          /* 换了歌就把进度与真实时长清掉；同一首则原样继续，别打断正在播的 */
          ...(kept ? {} : { time: 0, realDur: 0, trackEpoch: s.trackEpoch + 1, seekNonce: s.seekNonce + 1 }),
        });
      },

      loadCatalog: (opts = {}) => {
        const limit = limitOf(opts.limit);
        const genre = typeof opts.genre === 'string' ? opts.genre.trim() : '';
        const sig = `${limit}|${genre}`;
        const s = get();

        /* 1) 在飞去重：同一签名并发只发一个请求；2) 已成功：切页面/重挂载不重复拉；
           3) 刚被限流：服务端 Retry-After（或分钟窗）没到之前不打第二下。 */
        if (!opts.force && inflight && inflight.sig === sig) return inflight.promise;
        if (!opts.force && s.catalogKind === 'remote' && s.catalogStatus === 'ready' && s.catalogSig === sig) {
          return Promise.resolve({ ok: true, tracks: s.tracks, reused: true, failure: null });
        }
        if (!opts.force && s.catalogStatus === 'error' && s.catalogSig === sig && s.catalogRetryAt > Date.now()) {
          return Promise.resolve({ ok: false, tracks: s.tracks, reused: true, failure: s.catalogError });
        }

        set({ catalogStatus: 'loading', catalogError: null, catalogSig: sig });

        const entry: Inflight = { sig, promise: null as unknown as Promise<LoadCatalogResult> };
        const run = async (): Promise<LoadCatalogResult> => {
          try {
            const list = opts.list ?? (await fetchTrending(limit, genre));
            /* 上游不一定理会 limit（实测 /trending 一次回 100+ 条），列表侧再截一道 */
            const mapped = toLocalTracks(Array.isArray(list) ? list.slice(0, limit) : []);
            get().setTracks(mapped, 'remote');
            const now = Date.now();
            set({
              catalogStatus: 'ready',
              catalogError: null,
              catalogLoadedAt: now,
              catalogRetryAt: 0,
              catalogSig: sig,
            });
            return { ok: true, tracks: get().tracks, reused: false, failure: null };
          } catch (err) {
            const failure = classifyFailure(err);
            /* 失败绝不清空真源：保持已加载的远端曲目（初始空曲库仍为空），只记录失败状态 */
            set({
              catalogStatus: 'error',
              catalogError: failure,
              catalogRetryAt: Date.now() + backoffMsOf(err),
              catalogSig: sig,
            });
            return { ok: false, tracks: get().tracks, reused: false, failure };
          } finally {
            if (inflight === entry) inflight = null;
          }
        };
        entry.promise = run();
        inflight = entry;
        return entry.promise;
      },

      reloadCatalog: (opts = {}) => get().loadCatalog({ ...opts, force: true }),

      resetCatalog: () => {
        const s = get();
        const had = s.tracks.length > 0 || s.order.length > 0;
        set({
          tracks: [],
          catalogKind: 'empty',
          catalogStatus: 'idle',
          catalogError: null,
          catalogSig: '',
          catalogLoadedAt: 0,
          catalogRetryAt: 0,
          order: [],
          idx: 0,
          time: 0,
          realDur: 0,
          playing: false,
          resumeId: '',
          queueLocked: false,
          ...(had ? { trackEpoch: s.trackEpoch + 1, seekNonce: s.seekNonce + 1 } : {}),
        });
      },

      /** 播放一首（不在真源里就先并进去）：远端曲目走这条路进队列，本地曲目与 playTrackById 同义 */
      playTrack: (track) => {
        if (!track || typeof track.id !== 'string' || !track.id) return;
        const s = get();
        let tracks = s.tracks;
        let at = tracks.findIndex((t) => t.id === track.id);
        if (at < 0) {
          tracks = [...tracks, track];
          at = tracks.length - 1;
        }
        let order = s.order;
        let pos = order.findIndex((oi) => tracks[oi]?.id === track.id);
        if (pos < 0) {
          order = [...order, at];
          pos = order.length - 1;
        }
        if (remoteOf(track)) primeStreamCORS();
        set({
          tracks,
          order,
          idx: pos,
          time: 0,
          playing: true,
          view: 'now',
          realDur: 0,
          trackEpoch: s.trackEpoch + 1,
          seekNonce: s.seekNonce + 1,
        });
      },

      playTracks: (list, startId) => {
        const input = Array.isArray(list) ? list : [];
        const s = get();
        let tracks = s.tracks;
        const seen = new Set<string>();
        const order: number[] = [];
        let startPos = -1;
        for (const track of input) {
          if (!track || typeof track.id !== 'string' || !track.id || seen.has(track.id)) continue;
          seen.add(track.id);
          let at = tracks.findIndex((t) => t.id === track.id);
          if (at < 0) {
            tracks = [...tracks, track];
            at = tracks.length - 1;
          }
          if (startId && startPos < 0 && track.id === startId) startPos = order.length;
          order.push(at);
        }
        if (!order.length) return;
        if (order.some((oi) => remoteOf(tracks[oi]))) primeStreamCORS();
        // 同一首开始也按「换队列+重新起播」处理：epoch 抖动让音频元素重装载到起点
        set({
          tracks,
          order,
          idx: startPos < 0 ? 0 : startPos,
          time: 0,
          playing: true,
          view: 'now',
          realDur: 0,
          trackEpoch: s.trackEpoch + 1,
          seekNonce: s.seekNonce + 1,
        });
      },

      queueTrack: (track) => {
        if (!track || typeof track.id !== 'string' || !track.id) return false;
        const s = get();
        let tracks = s.tracks;
        let at = tracks.findIndex((t) => t.id === track.id);
        if (at < 0) {
          tracks = [...tracks, track];
          at = tracks.length - 1;
        }
        if (s.order.some((oi) => tracks[oi]?.id === track.id)) return false;
        if (remoteOf(track)) primeStreamCORS();
        set({ tracks, order: [...s.order, at] });
        return true;
      },

      /** 取走旧存档 liked 里点过赞的键（一次性播种给 playlistStore 收藏集）：取走即清空、从不落盘 */
      takeLegacyLikedSeeds: () => {
        const keys = get().legacyLiked;
        if (!keys.length) return [];
        /* 摘走的那一步就触发落盘：partialize 已不含 liked，旧字段当场从存档消失，
           于是「上个会话取消掉的收藏」不会在这次刷新被旧键复活 */
        set({ legacyLiked: [] });
        return keys;
      },

      togglePlay: () => set((s) => (currentTrackOf(s) ? { playing: !s.playing } : { playing: false })),

      setPlaying: (on) => set((s) => {
        if (on && !currentTrackOf(s)) return { playing: false };
        return { playing: on };
      }),

      seek: (sec) => {
        const s = get();
        if (!currentTrackOf(s)) return;
        const max = Math.max(0, playDurationOf(s) - 0.2);
        set({ time: clamp(sec, 0, max), seekNonce: s.seekNonce + 1 });
      },

      /**
       * 真实音频时钟写入：不做累加，只做夹紧。
       * 变化小于 20ms 直接忽略，省掉一半以上的无意义重渲染。
       */
      setTime: (sec) => {
        const s = get();
        const t = Math.max(0, Number.isFinite(sec) ? sec : 0);
        if (Math.abs(t - s.time) < 0.02) return;
        set({ time: t });
      },

      setRealDur: (sec) => {
        const d = Number.isFinite(sec) && sec > 0 ? sec : 0;
        if (get().realDur === d) return;
        set({ realDur: d });
      },

      advance: (dt) => {
        const s = get();
        if (!s.playing || !(dt > 0) || !currentTrackOf(s)) return;
        const nt = s.time + dt;
        if (nt < playDurationOf(s)) {
          set({ time: nt });
          return;
        }
        const res = computeNext(s, true);
        set({
          idx: res.idx,
          time: res.time,
          ...(res.playing === undefined ? {} : { playing: res.playing }),
          ...(res.replay ? { replayNonce: s.replayNonce + 1 } : {}),
          ...(res.idx === s.idx ? {} : { realDur: 0 }),
          trackEpoch: res.trackEpoch,
          seekNonce: s.seekNonce + 1,
        });
      },

      next: (auto = false) => {
        const s = get();
        if (!s.order.length || !currentTrackOf(s)) return;
        const res = computeNext(s, auto);
        set({
          idx: res.idx,
          time: res.time,
          ...(res.playing === undefined ? {} : { playing: res.playing }),
          ...(res.replay ? { replayNonce: s.replayNonce + 1 } : {}),
          ...(res.idx === s.idx ? {} : { realDur: 0 }),
          trackEpoch: res.trackEpoch,
          seekNonce: s.seekNonce + 1,
        });
      },

      prev: () => {
        const s = get();
        if (!currentTrackOf(s)) return;
        if (s.time > 4) {
          set({ time: 0, seekNonce: s.seekNonce + 1 });
          return;
        }
        const len = s.order.length;
        const idx = s.idx > 0 ? s.idx - 1 : Math.max(0, len - 1);
        set({ idx, time: 0, realDur: 0, trackEpoch: s.trackEpoch + 1, seekNonce: s.seekNonce + 1 });
      },

      playTrackById: (id) => {
        const s = get();
        const existingIndex = s.tracks.findIndex((t) => t.id === id);
        if (existingIndex < 0) return;
        const tracks = s.tracks;
        let order = s.order;
        let pos = order.findIndex((oi) => tracks[oi]?.id === id);
        if (pos < 0) {
          order = [...order, existingIndex];
          pos = order.length - 1;
        }
        if (remoteOf(tracks[existingIndex])) primeStreamCORS();
        set({
          order,
          idx: pos,
          time: 0,
          playing: true,
          view: 'now',
          realDur: 0,
          trackEpoch: s.trackEpoch + 1,
          seekNonce: s.seekNonce + 1,
        });
      },

      toggleShuffle: () => {
        const nextVal = !get().shuffle;
        set({ shuffle: nextVal });
        return nextVal;
      },

      cycleRepeat: () => {
        const modes: RepeatMode[] = ['all', 'one', 'off'];
        const s = get();
        const nextMode = modes[(modes.indexOf(s.repeat) + 1) % modes.length];
        set({ repeat: nextMode });
        return nextMode;
      },

      setVolume: (v) => {
        const volume = Math.round(clamp(v, 0, 100));
        set({ volume, muted: volume === 0 });
      },

      setMuted: (muted) => {
        const s = get();
        if (muted) {
          set({ muted: true });
        } else {
          set({ muted: false, volume: s.volume > 0 ? s.volume : 72 });
        }
      },

      toggleMute: () => {
        const s = get();
        if (s.muted || s.volume === 0) {
          set({ muted: false, volume: s.volume > 0 ? s.volume : 72 });
        } else {
          set({ muted: true });
        }
      },

      adjustVolume: (delta) => {
        const s = get();
        const base = s.muted ? 0 : s.volume;
        const volume = Math.round(clamp(base + delta, 0, 100));
        set({ volume, muted: volume === 0 });
      },

      setTheme: (theme) => {
        if (!THEME_IDS.includes(theme)) return;
        set({ theme });
      },

      cycleTheme: (dir = 1) => {
        const cur = get().theme;
        const i = THEME_IDS.indexOf(cur);
        const nextTheme = THEME_IDS[(i + dir + THEME_IDS.length) % THEME_IDS.length];
        set({ theme: nextTheme });
        return nextTheme;
      },

      setAccent: (accent) => {
        if (!ACCENT_IDS.includes(accent)) return;
        set({ accent });
      },

      setFx: (on) => set({ fx: on }),
      toggleFx: () => set((s) => ({ fx: !s.fx })),
      setMotion: (on) => set({ motion: on }),
      toggleMotion: () => set((s) => ({ motion: !s.motion })),
      setDensity: (density) => set({ density }),
      setLymode: (lymode) => set({ lymode }),
      setWave: (wave) => set({ wave }),
      toggleWave: () => {
        const wave: WaveMode = get().wave === 'bars' ? 'line' : 'bars';
        set({ wave });
        return wave;
      },
      setBlur: (v) => set({ blur: Math.round(clamp(v, 0, 100)) }),
      setPhoto: (on) => set({ photo: on }),
      togglePhoto: () => set((s) => ({ photo: !s.photo })),
      setShowLyric: (on) => set({ showLyric: on }),
      toggleShowLyric: () => set((s) => ({ showLyric: !s.showLyric })),

      sortQueueByQuality: () => {
        const s = get();
        const list = trackListOf(s);
        if (!s.order.length) return;
        const currentOrderIndex = s.order[s.idx] ?? s.order[0];
        const currentId = list[currentOrderIndex]?.id;
        const order = s.order.slice().sort((a, b) => {
          const x = list[a];
          const y = list[b];
          if (!x || !y) return 0;
          if (x.id === currentId) return -1;
          if (y.id === currentId) return 1;
          /* qualityRankOf 而不是 parseFloat(spec.rate)：远端曲目的采样率是「未标明」，
             parseFloat 会得到 NaN，比较器返回 NaN 后整串顺序不确定（同一队列刷新前后不同）。 */
          return qualityRankOf(y) - qualityRankOf(x);
        });
        const idx = Math.max(0, order.indexOf(currentOrderIndex));
        set({ order, idx });
      },

      removeFromQueue: (trackId) => {
        const s = get();
        const list = trackListOf(s);
        const pos = s.order.findIndex((oi) => list[oi]?.id === trackId);
        if (pos < 0) return 'missing';
        if (s.order.length <= 1) return 'last';
        const order = s.order.filter((_, i) => i !== pos);
        let idx = s.idx;
        let time = s.time;
        let { seekNonce, trackEpoch } = s;
        if (pos === s.idx) {
          idx = pos < order.length ? pos : pos - 1;
          time = 0;
          seekNonce += 1;
          trackEpoch += 1;
        } else if (pos < s.idx) {
          idx = s.idx - 1;
        }
        set({
          order,
          idx,
          time,
          seekNonce,
          trackEpoch,
          ...(trackEpoch !== s.trackEpoch ? { realDur: 0 } : {}),
        });
        return 'removed';
      },

      clearQueue: () => {
        const s = get();
        const currentOrderIndex = s.order[s.idx] ?? s.order[0];
        if (currentOrderIndex === undefined) return;
        set({ order: [currentOrderIndex], idx: 0 });
      },

      reorderQueue: (from, to) => {
        const s = get();
        const len = s.order.length;
        if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
        if (from === to || from < 0 || to < 0 || from >= len || to >= len) return false;
        const currentOrderIndex = s.order[s.idx];
        const order = s.order.slice();
        const [moved] = order.splice(from, 1);
        order.splice(to, 0, moved);
        const at = order.indexOf(currentOrderIndex);
        set({ order, idx: at >= 0 ? at : Math.max(0, Math.min(s.idx, order.length - 1)) });
        return true;
      },

      hydrateQueue: (list, currentId) => {
        const input = Array.isArray(list) ? list : [];
        const s = get();
        const queueTracks: Track[] = [];
        const seen = new Set<string>();
        for (const t of input) {
          if (!t || typeof t.id !== 'string' || !t.id || seen.has(t.id)) continue;
          seen.add(t.id);
          queueTracks.push(t);
        }
        if (!queueTracks.length) return false;
        const nextTracks = s.tracks.slice();
        const indexById = new Map<string, number>();
        nextTracks.forEach((t, i) => { if (t && !indexById.has(t.id)) indexById.set(t.id, i); });
        const order: number[] = [];
        for (const t of queueTracks) {
          let at = indexById.get(t.id);
          if (at === undefined) {
            at = nextTracks.length;
            nextTracks.push(t);
            indexById.set(t.id, at);
          } else {
            nextTracks[at] = t;
          }
          order.push(at);
        }
        if (queueTracks.some((t) => remoteOf(t))) primeStreamCORS();
        const oldCurrentId = currentTrackOf(s)?.id;
        const at = currentId ? queueTracks.findIndex((t) => t.id === currentId) : -1;
        const idx = at >= 0 ? at : 0;
        const nextCurrentId = nextTracks[order[idx]]?.id;
        const sameCurrent = !!oldCurrentId && oldCurrentId === nextCurrentId && s.order.length > 0 && s.tracks.length > 0;
        set({
          tracks: nextTracks,
          catalogKind: 'remote',
          order,
          idx,
          queueLocked: true,
          resumeId: '',
          ...(sameCurrent ? {} : { time: 0, realDur: 0, trackEpoch: s.trackEpoch + 1, seekNonce: s.seekNonce + 1 }),
        });
        return true;
      },

      hydratePlayback: (playback, opts = {}) => {
        const s = get();
        const rawVolume = Number.isFinite(playback.volume) ? playback.volume : s.volume;
        const volume = Math.round(clamp(rawVolume, 0, 100));
        const repeat = REPEAT_MODES.includes(playback.repeat) ? playback.repeat : s.repeat;
        const patch: Partial<PlayerDataState> = {
          shuffle: !!playback.shuffle,
          repeat,
          playing: !!playback.playing && !!currentTrackOf(s),
          volume,
          muted: !!playback.muted || volume === 0,
        };
        if (opts.applyPosition !== false) {
          const max = Math.max(0, playDurationOf(s) - 0.2);
          const raw = Number.isFinite(playback.positionSeconds) ? playback.positionSeconds : 0;
          const nextTime = clamp(raw, 0, max);
          if (Math.abs(nextTime - s.time) >= 0.05) {
            patch.time = nextTime;
            patch.seekNonce = s.seekNonce + 1;
          }
        }
        set(patch);
      },

      pinQueue: () => set({ queueLocked: true }),
    }),
    {
      name: STORAGE_KEY,
      version: PERSIST_VERSION,
      migrate: migratePersisted,
      storage: createJSONStorage(() => safeStorage),
      partialize: (s): PersistedShape => ({
        theme: s.theme,
        accent: s.accent,
        fx: s.fx,
        motion: s.motion,
        density: s.density,
        lymode: s.lymode,
        wave: s.wave,
        blur: s.blur,
        volume: s.volume,
        muted: s.muted,
        repeat: s.repeat,
        shuffle: s.shuffle,
        idx: s.idx,
        /* 身份而不是位置：曲库换成远端（长度会变）之后，这个键仍能把播放位置恢复到同一首歌 */
        currentId: currentTrackOf(s)?.id ?? '',
        photo: s.photo,
        showLyric: s.showLyric,
      }),
      merge: (persisted, current) => {
        /* 兜底表用当前真源（初始为空，曲库装载发生在挂载之后），
           让 resolveIdx 的身份查找与 order 的重建看的是同一张表 */
        const tracks = trackListOf(current);
        const cleaned = sanitizePersisted(persisted, { ...createInitialData(), tracks });
        return {
          ...current,
          ...cleaned,
          view: 'now',
          /* 真源此刻为空（曲库装载发生在挂载之后），队列跟着它的长度走 */
          order: allTrackOrder(tracks),
          queueLocked: false,
          time: 0,
          realDur: 0,
          playing: false,
          trackEpoch: 0,
          seekNonce: 0,
          replayNonce: 0,
        };
      },
    },
  ),
);
