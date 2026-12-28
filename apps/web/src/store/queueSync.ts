/**
 * 本地播放队列 ↔ 服务端 `/api/v1/library/queue` 的双向同步控制器。
 *
 * 同步口径（与后端 handlers_library.go / store/queue.go 契约对齐）：
 * - 只有带远端身份（`remote.api.source` + `remote.api.id`）的曲目才可上传；本地演示集
 *   （t1..t8）没有音源身份，留在本机队列里，不上传也不让整条队列因此失败。
 * - 上传走 `PUT /library/queue` 的 `tracks` + `currentIndex` 原始曲目路径：后端按
 *   `source+id` upsert 主键再整体替换队列；不依赖先落库的行 id。最多 2000 首。
 * - 启动（登录/带票挂载）先拉一次 `GET /library/queue`：
 *   - 服务端有快照（`updatedAt` 非空）⇒ 队列与播放状态都以服务端为准：优先还原本地队列与
 *     当前曲目，并应用随机/循环/播放暂停/进度/音量/静音；服务端队列为空但本地有远端曲目时
 *     仍上传本地队列（沿用既有口径）；
 *   - 服务端无快照且本地有可同步曲目 ⇒ 把本地队列连同当前播放状态上传（首次登录同步本机队列）；
 *   - 双方都无远端曲目且播放状态为默认值 ⇒ 视为已同步，本地演示队列原样保留；若本机有非默认
 *     播放状态（随机/循环/音量/静音），也会上传空队列快照保存偏好。
 * - 启动拉取完成后，任何队列顺序 / 成员 / 当前曲目（按远端身份）或播放状态（随机/循环/暂停/
 *   音量/静音）变化都会防抖后整体 PUT。seek 与暂停等显式进度变化立即排一次防抖；持续播放时
 *   每 5 秒静默补传一次进度（不改状态条相位，失败仍按同一套错误状态处理）。
 *   清空队列也是 PUT 本地剩余项（本地 `clearQueue` 保留当前曲目；不用 DELETE 整条清空）。
 * - 401/403 ⇒ 会话层清票/降级（`authStore`），本层停同步并保留本机队列；
 *   429/离线/5xx ⇒ 保留本机队列，记录可重试状态并在退避后自动重试，界面可手动重试。
 * - 所有请求都带当前会话的代际号：退出登录/切换账号/卸载后迟到的响应一律丢弃，
 *   不会把上一账号的队列写进下一账号，也不会在组件卸载后改状态。
 *
 * 本模块不含 React：`App.tsx` 负责在登录态变化时 start/stop；`QueueView` 只读状态与调用重试。
 */
import { create } from 'zustand';
import {
  ApiError,
  MAX_QUEUE_TRACKS,
  getQueue,
  rowToApiTrack,
  saveQueue,
  type ApiQueueDetail,
  type ApiTrack,
  type ApiTrackRow,
} from '../lib/api';
import { notifyQueueSyncFailure } from '../hooks/failureNotice';
import { remoteOf, toLocalTrack } from '../lib/trackBridge';
import type { Track } from '../data/music';
import {
  currentTrackOf,
  usePlayerStore,
  type PlayerDataState,
  type PlayerPlaybackState,
} from './playerStore';
import { expireSession } from './authStore';

export type QueueSyncPhase =
  | 'idle'
  | 'pulling'
  | 'pushing'
  | 'pending'
  | 'synced'
  | 'error'
  | 'offline'
  | 'rate-limited'
  | 'stopped';

export interface QueueSyncState {
  phase: QueueSyncPhase;
  /** 最近一次失败的人话原因（成功清空） */
  error: string;
  lastSyncedAt: number | null;
  /** 限流/退避后的最早可重试时间戳；无则 null */
  retryAt: number | null;
}

export const useQueueSyncStore = create<QueueSyncState>(() => ({
  phase: 'idle',
  error: '',
  lastSyncedAt: null,
  retryAt: null,
}));

function setSyncState(patch: Partial<QueueSyncState>): void {
  useQueueSyncStore.setState(patch);
}

/** 防抖窗口：连续拖动/切歌只发最后一份队列 */
export const QUEUE_SYNC_DEBOUNCE_MS = 350;
/** 离线/5xx 的自动重试间隔（限流按服务端 Retry-After） */
export const QUEUE_SYNC_RETRY_MS = 15_000;
/** 持续播放时静默补传进度的间隔 */
export const QUEUE_POSITION_SYNC_MS = 5_000;
/** 进度同步的最小差异（秒）：周期补传与 flush 用，避免时钟抖动制造无意义请求 */
export const QUEUE_POSITION_MIN_DELTA_SECONDS = 1;
/** seek 显式改变了位置时的最小差异（秒） */
const SEEK_POSITION_MIN_DELTA_SECONDS = 0.05;
/** pushCurrent 判断「位置有变化」的阈值（秒） */
const POSITION_EPSILON_SECONDS = 0.01;
/** 服务端快照最大进度上限（与 store.MaxQueuePositionSeconds / api.MAX_QUEUE_POSITION_SECONDS 同值） */
const MAX_QUEUE_POSITION_SECONDS = 24 * 60 * 60;

export type SyncablePlayback = PlayerPlaybackState;

export interface SyncableQueueItem {
  /** 远端身份 `source:id` */
  key: string;
  api: ApiTrack;
}

export interface SyncableQueue {
  items: SyncableQueueItem[];
  /** 当前曲目在 items 里的下标；当前是本地演示曲目或不在可同步项里时为 null */
  currentIndex: number | null;
}

/** 服务端无快照时的默认播放状态（与 playerStore 默认值/后端默认列一致） */
export const DEFAULT_QUEUE_PLAYBACK: SyncablePlayback = {
  shuffle: false,
  repeat: 'all',
  playing: true,
  positionSeconds: 0,
  volume: 72,
  muted: false,
};

function roundPositionSeconds(sec: number): number {
  const n = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  return Math.min(MAX_QUEUE_POSITION_SECONDS, Math.round(n * 1000) / 1000);
}

/** 纯函数：从播放器状态抽出可上传到服务端的队列投影（按本地队列顺序，去重，封顶 2000） */
export function syncableQueueOf(
  state: Pick<PlayerDataState, 'order' | 'idx' | 'tracks'>,
): SyncableQueue {
  const seen = new Set<string>();
  const items: SyncableQueueItem[] = [];
  const order = Array.isArray(state.order) ? state.order : [];
  const tracks = Array.isArray(state.tracks) ? state.tracks : [];
  for (const oi of order) {
    const t = tracks[oi];
    if (!t) continue;
    const meta = remoteOf(t);
    const api = meta?.api;
    if (!api) continue;
    const source = typeof api.source === 'string' ? api.source.trim() : '';
    const id = typeof api.id === 'string' ? api.id.trim() : '';
    if (!source || !id) continue;
    const key = `${source}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ key, api });
    if (items.length >= MAX_QUEUE_TRACKS) break;
  }

  const current = currentTrackOf(state as PlayerDataState);
  const currentMeta = remoteOf(current);
  const currentApi = currentMeta?.api;
  const curSource = typeof currentApi?.source === 'string' ? currentApi.source.trim() : '';
  const curId = typeof currentApi?.id === 'string' ? currentApi.id.trim() : '';
  const currentKey = curSource && curId ? `${curSource}:${curId}` : '';
  let currentIndex: number | null = null;
  if (currentKey) {
    const at = items.findIndex((it) => it.key === currentKey);
    currentIndex = at >= 0 ? at : null;
  }
  return { items, currentIndex };
}

/** 队列同步签名：成员顺序 + 当前曲目下标；签名相同表示服务端无需更新 */
export function queueSyncSignatureOf(
  state: Pick<PlayerDataState, 'order' | 'idx' | 'tracks'>,
): string {
  const sync = syncableQueueOf(state);
  return `${sync.items.map((it) => it.key).join('\u0001')}#${sync.currentIndex === null ? 'none' : sync.currentIndex}`;
}

/**
 * 纯函数：从播放器状态抽出可上传的播放状态投影。
 * 进度只在当前曲目可同步（远端身份在队列内）时上报；当前是本地演示曲目时记 0，
 * 避免把本地演示曲目的进度错配到服务端队列的当前曲目上。
 */
export function syncablePlaybackOf(
  state: Pick<
    PlayerDataState,
    'order' | 'idx' | 'tracks' | 'time' | 'shuffle' | 'repeat' | 'playing' | 'volume' | 'muted'
  >,
): SyncablePlayback {
  const sync = syncableQueueOf(state);
  const repeat = state.repeat === 'one' || state.repeat === 'off' ? state.repeat : 'all';
  const rawVolume = Number.isFinite(state.volume) ? state.volume : DEFAULT_QUEUE_PLAYBACK.volume;
  const volume = Math.round(Math.min(100, Math.max(0, rawVolume)));
  const muted = !!state.muted || volume === 0;
  return {
    shuffle: !!state.shuffle,
    repeat,
    playing: !!state.playing,
    positionSeconds: sync.currentIndex === null ? 0 : roundPositionSeconds(state.time),
    volume,
    muted,
  };
}

/** 播放状态里需要触发上传的离散字段签名（不含随播放不断增长的进度） */
export function playbackSyncSignatureOf(playback: SyncablePlayback): string {
  return `${playback.shuffle ? 1 : 0}|${playback.repeat}|${playback.playing ? 1 : 0}|${playback.volume}|${playback.muted ? 1 : 0}`;
}

/** 队列 + 播放状态离散字段的完整签名；进度由单独的节流/seek 检测处理 */
export function sessionSyncSignatureOf(
  state: Pick<
    PlayerDataState,
    'order' | 'idx' | 'tracks' | 'time' | 'shuffle' | 'repeat' | 'playing' | 'volume' | 'muted'
  >,
): string {
  return `${queueSyncSignatureOf(state)}|${playbackSyncSignatureOf(syncablePlaybackOf(state))}`;
}

function emptySessionSignatureOf(playback: SyncablePlayback): string {
  return `#none|${playbackSyncSignatureOf(playback)}`;
}

/* ==========================================================================
   控制器内部状态
   ========================================================================== */

let started = false;
let runGen = 0;
let unsubscribe: (() => void) | null = null;
let baselineSig = '';
/** 最近一次上传/还原的进度（秒）；进度不进入连续签名，靠显式 seek 与周期补传对齐它 */
let baselinePos = 0;
/** 上次观察到的 seekNonce；变化表示显式跳转/换曲，需要检查进度是否要上报 */
let lastSeenSeekNonce = 0;
/** 订阅快路径缓存：只有队列引用/播放离散字段/seekNonce 变化才重算投影 */
let seenOrder: unknown = null;
let seenTracks: unknown = null;
let seenIdx = -1;
let seenShuffle = false;
let seenRepeat = '';
let seenPlaying = false;
let seenVolume = -1;
let seenMuted = false;
/** 启动拉取已给出结论（服务端优先还原 / 本地上传 / 双空） */
let baselineReady = false;
let applyingRemote = false;
let pullPromise: Promise<void> | null = null;
let pushPromise: Promise<void> | null = null;
let pushInFlight = false;
let pendingPush = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let positionTimer: ReturnType<typeof setTimeout> | null = null;
let retryAllowedAt = 0;

function clearTimer(which: 'debounce' | 'retry' | 'position'): void {
  if (which === 'debounce' && debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (which === 'retry' && retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (which === 'position' && positionTimer !== null) {
    clearTimeout(positionTimer);
    positionTimer = null;
  }
}

function clearAllTimers(): void {
  clearTimer('debounce');
  clearTimer('retry');
  clearTimer('position');
}

function rememberState(state: PlayerDataState): void {
  seenOrder = state.order;
  seenTracks = state.tracks;
  seenIdx = state.idx;
  seenShuffle = state.shuffle;
  seenRepeat = state.repeat;
  seenPlaying = state.playing;
  seenVolume = state.volume;
  seenMuted = state.muted;
  lastSeenSeekNonce = state.seekNonce;
}

interface SyncSnapshot {
  sync: SyncableQueue;
  playback: SyncablePlayback;
  sig: string;
}

function snapshotOf(state: PlayerDataState = usePlayerStore.getState()): SyncSnapshot {
  const sync = syncableQueueOf(state);
  const playback = syncablePlaybackOf(state);
  return {
    sync,
    playback,
    sig: `${queueSyncSignatureOf(state)}|${playbackSyncSignatureOf(playback)}`,
  };
}

function isActive(gen: number): boolean {
  return started && gen === runGen;
}

function scheduleDebounce(gen: number): void {
  if (!isActive(gen)) return;
  clearTimer('debounce');
  const now = Date.now();
  const wait = Math.max(QUEUE_SYNC_DEBOUNCE_MS, Math.max(0, retryAllowedAt - now));
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (!isActive(gen)) return;
    void pushCurrent(gen);
  }, wait);
}

function scheduleRetry(gen: number, waitMs: number): void {
  if (!isActive(gen)) return;
  clearTimer('retry');
  const delay = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : QUEUE_SYNC_RETRY_MS;
  retryAllowedAt = Date.now() + delay;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!isActive(gen)) return;
    retryAllowedAt = 0;
    if (!baselineReady) {
      pullPromise = pullQueue(gen);
    } else {
      void pushCurrent(gen);
    }
  }, delay);
}

function handleFailure(_op: 'pull' | 'push', err: unknown, gen: number): void {
  if (!isActive(gen)) return;
  const apiErr = err instanceof ApiError ? err : null;
  if (apiErr && (apiErr.status === 401 || apiErr.status === 403)) {
    /* 401 已由 api 层 onUnauthorized 通知 authStore；403 这里补一刀（无票/角色不符） */
    if (apiErr.status === 403) expireSession('expired');
    baselineReady = false;
    clearAllTimers();
    setSyncState({ phase: 'stopped', error: '', retryAt: null });
    return;
  }
  if (apiErr && apiErr.status === 429) {
    const wait =
      typeof apiErr.retryAfterMs === 'number' && apiErr.retryAfterMs > 0
        ? apiErr.retryAfterMs
        : 60_000;
    retryAllowedAt = Date.now() + wait;
    setSyncState({
      phase: 'rate-limited',
      error: apiErr.message || '播放队列同步被限流',
      retryAt: retryAllowedAt,
    });
    notifyQueueSyncFailure({ kind: 'rate-limited', retryAfterMs: wait });
    scheduleRetry(gen, wait);
    return;
  }
  /* 只有 api 层标记的不可达/网络失败才算离线；响应残缺、队列数据无效等逻辑失败归「其他」，
     文案要保留真实原因，不能让用户以为只是断网 */
  const offline = !!apiErr && (apiErr.status === 0 || apiErr.code === 'unreachable');
  const message = apiErr?.message || (err instanceof Error ? err.message : '') || '播放队列同步失败';
  retryAllowedAt = Date.now() + QUEUE_SYNC_RETRY_MS;
  setSyncState({
    phase: offline ? 'offline' : 'error',
    error: message,
    retryAt: retryAllowedAt,
  });
  notifyQueueSyncFailure({ kind: offline ? 'offline' : 'other', message });
  scheduleRetry(gen, QUEUE_SYNC_RETRY_MS);
}

/* ==========================================================================
   拉取与还原
   ========================================================================== */

interface ParsedRemoteQueue {
  tracks: Track[];
  currentKey: string | null;
  /** 服务端 trackCount 校验值 */
  trackCount: number;
  /** 服务端快照里的播放状态；旧响应缺少/非法字段时为 null（保留本机播放状态） */
  playback: SyncablePlayback | null;
  /** 服务端是否已有快照（updatedAt 非空）；为 false 时播放状态字段只是默认值，不覆盖本机 */
  hasSnapshot: boolean;
}

function validRow(row: ApiTrackRow | null | undefined): row is ApiTrackRow {
  if (!row || typeof row !== 'object') return false;
  const id = Number(row.id);
  const source = typeof row.source === 'string' ? row.source.trim() : '';
  const externalId = typeof row.externalId === 'string' ? row.externalId.trim() : '';
  return Number.isFinite(id) && id > 0 && source.length > 0 && externalId.length > 0;
}

function parseRemotePlayback(
  summary: ApiQueueDetail['queue'] | undefined,
): SyncablePlayback | null {
  if (!summary || typeof summary !== 'object') return null;
  const { shuffle, repeat, playing, positionSeconds, volume, muted } = summary;
  if (typeof shuffle !== 'boolean' || typeof playing !== 'boolean' || typeof muted !== 'boolean') {
    return null;
  }
  if (repeat !== 'all' && repeat !== 'one' && repeat !== 'off') return null;
  if (
    typeof positionSeconds !== 'number' ||
    !Number.isFinite(positionSeconds) ||
    positionSeconds < 0 ||
    positionSeconds > MAX_QUEUE_POSITION_SECONDS
  ) {
    return null;
  }
  if (typeof volume !== 'number' || !Number.isInteger(volume) || volume < 0 || volume > 100) {
    return null;
  }
  return {
    shuffle,
    repeat,
    playing,
    positionSeconds: roundPositionSeconds(positionSeconds),
    volume,
    muted: muted || volume === 0,
  };
}

/**
 * 把 GET 响应换算成本地队列。响应必须是完整信封（summary.trackCount 与 rows 条数一致），
 * 否则返回 null：残缺响应宁可保留本地队列，也不能拿它覆盖用户正在听的队列。
 */
export function parseRemoteQueue(detail: ApiQueueDetail): ParsedRemoteQueue | null {
  if (!detail || !Array.isArray(detail.tracks)) return null;
  const rows = detail.tracks;
  const count = detail.queue?.trackCount;
  if (typeof count !== 'number' || !Number.isFinite(count) || count !== rows.length) return null;
  const tracks: Track[] = [];
  const seen = new Set<string>();
  const rowIdToKey = new Map<number, string>();
  for (const row of rows) {
    if (!validRow(row)) return null;
    const api = rowToApiTrack(row);
    const key = `${api.source}:${api.id}`;
    rowIdToKey.set(Number(row.id), key);
    if (seen.has(key)) continue;
    seen.add(key);
    tracks.push(toLocalTrack(api));
  }
  const currentRowId = detail.queue?.currentTrackId;
  let currentKey: string | null = null;
  if (currentRowId !== null && currentRowId !== undefined) {
    const id = Number(currentRowId);
    if (!Number.isFinite(id) || id <= 0) return null;
    currentKey = rowIdToKey.get(id) ?? null;
  }
  const updatedAt = detail.queue?.updatedAt;
  const hasSnapshot = typeof updatedAt === 'string' && updatedAt.trim().length > 0;
  return {
    tracks,
    currentKey,
    trackCount: count,
    playback: hasSnapshot ? parseRemotePlayback(detail.queue) : null,
    hasSnapshot,
  };
}

async function pullQueue(gen: number): Promise<void> {
  if (!isActive(gen)) return;
  setSyncState({ phase: 'pulling', error: '', retryAt: null });
  let detail: ApiQueueDetail;
  try {
    detail = await getQueue();
  } catch (err) {
    if (!isActive(gen)) return;
    handleFailure('pull', err, gen);
    return;
  }
  if (!isActive(gen)) return;
  const parsed = parseRemoteQueue(detail);
  if (!parsed) {
    handleFailure('pull', new Error('播放队列响应不完整'), gen);
    return;
  }

  retryAllowedAt = 0;

  if (parsed.tracks.length > 0) {
    /* 服务端非空：服务端优先还原本地队列、当前曲目与播放状态（loadCatalog 之后也不会被重排） */
    applyingRemote = true;
    try {
      const applied = usePlayerStore.getState().hydrateQueue(parsed.tracks, parsed.currentKey);
      if (!applied) {
        baselineReady = false;
        handleFailure('pull', new Error('播放队列曲目无效'), gen);
        return;
      }
      if (parsed.playback) {
        usePlayerStore.getState().hydratePlayback(parsed.playback, {
          applyPosition: parsed.currentKey !== null,
        });
      }
    } finally {
      applyingRemote = false;
    }
    const state = usePlayerStore.getState();
    rememberState(state);
    baselineSig = sessionSyncSignatureOf(state);
    baselinePos = syncablePlaybackOf(state).positionSeconds;
    baselineReady = true;
    setSyncState({ phase: 'synced', error: '', lastSyncedAt: Date.now(), retryAt: null });
    schedulePositionTick(gen);
    return;
  }

  /* 服务端队列为空：若已有快照，先应用其中的播放状态（偏好/暂停状态跨设备保留；
     服务端没有当前曲目，不拿它的 0 进度覆盖本机演示曲目的播放位置）。 */
  const serverPlayback = parsed.playback;
  if (serverPlayback) {
    applyingRemote = true;
    try {
      usePlayerStore.getState().hydratePlayback(serverPlayback, { applyPosition: false });
    } finally {
      applyingRemote = false;
    }
  }
  const basePlayback = serverPlayback ?? DEFAULT_QUEUE_PLAYBACK;
  baselineSig = emptySessionSignatureOf(basePlayback);
  baselinePos = 0;
  const localSnap = snapshotOf();

  /* 本地有远端曲目：钉住队列并首次上传（上传的是当前本机快照，含刚应用/保留的播放状态） */
  if (localSnap.sync.items.length > 0) {
    applyingRemote = true;
    try {
      usePlayerStore.getState().pinQueue();
    } finally {
      applyingRemote = false;
    }
    baselineReady = true;
    rememberState(usePlayerStore.getState());
    await pushCurrent(gen);
    schedulePositionTick(gen);
    return;
  }

  /* 本地只有演示曲目：若本机播放状态与服务端默认/快照不同（如随机开着、音量调过），
     也上传空队列快照同步偏好；一致则无需上传 */
  if (localSnap.sig !== baselineSig) {
    baselineReady = true;
    rememberState(usePlayerStore.getState());
    await pushCurrent(gen);
    schedulePositionTick(gen);
    return;
  }

  baselineReady = true;
  rememberState(usePlayerStore.getState());
  setSyncState({ phase: 'synced', error: '', lastSyncedAt: Date.now(), retryAt: null });
  schedulePositionTick(gen);
}

/* ==========================================================================
   上传
   ========================================================================== */

function currentStateSnap(): SyncSnapshot {
  return snapshotOf(usePlayerStore.getState());
}

function positionDiffers(pos: number): boolean {
  return Math.abs(pos - baselinePos) >= POSITION_EPSILON_SECONDS;
}

/** 持续播放时每 5 秒静默补传一次进度，不改变状态条相位；失败仍按统一错误流程处理 */
function schedulePositionTick(gen: number): void {
  if (!isActive(gen)) return;
  clearTimer('position');
  positionTimer = setTimeout(() => {
    positionTimer = null;
    if (!isActive(gen) || !baselineReady) return;
    const phase = useQueueSyncStore.getState().phase;
    if (phase === 'synced' && !pushInFlight && debounceTimer === null) {
      const snap = currentStateSnap();
      if (
        snap.playback.playing &&
        snap.sync.currentIndex !== null &&
        Math.abs(snap.playback.positionSeconds - baselinePos) >= QUEUE_POSITION_MIN_DELTA_SECONDS
      ) {
        void pushCurrent(gen, { force: true, quiet: true });
      }
    }
    schedulePositionTick(gen);
  }, QUEUE_POSITION_SYNC_MS);
}

interface PushOptions {
  force?: boolean;
  /** 进度周期补传不打断状态条（仍携带完整队列/播放状态） */
  quiet?: boolean;
}

async function pushCurrent(gen: number, opts: PushOptions = {}): Promise<void> {
  if (!isActive(gen)) return;
  if (!baselineReady) return;
  if (pushInFlight) {
    pendingPush = true;
    return;
  }
  const snap = currentStateSnap();
  const { sync, playback, sig } = snap;
  const pos = playback.positionSeconds;
  if (!opts.force && sig === baselineSig && !positionDiffers(pos) && !pendingPush) {
    /* 改回与基线一致（如拖动后又拖回原位）：没有要传的差异，别让相位停在 pending */
    if (useQueueSyncStore.getState().phase !== 'synced') {
      setSyncState({ phase: 'synced', error: '', retryAt: null });
    }
    return;
  }

  pushInFlight = true;
  pendingPush = false;
  clearTimer('debounce');
  if (!opts.quiet) {
    setSyncState({ phase: 'pushing', error: '', retryAt: null });
  }

  async function pushTask(): Promise<void> {
    try {
      await saveQueue({
        tracks: sync.items.map((it) => it.api),
        currentIndex: sync.currentIndex,
        shuffle: playback.shuffle,
        repeat: playback.repeat,
        playing: playback.playing,
        positionSeconds: pos,
        volume: playback.volume,
        muted: playback.muted,
      });
      if (!isActive(gen)) return;
      baselineSig = sig;
      baselinePos = pos;
      const nowSnap = currentStateSnap();
      const hadPending = pendingPush;
      pendingPush = false;
      const nowPosChanged =
        nowSnap.sync.currentIndex !== null && positionDiffers(nowSnap.playback.positionSeconds);
      if (nowSnap.sig !== baselineSig || (hadPending && nowPosChanged)) {
        /* 上传途中本地又变了：再排一轮防抖 */
        pendingPush = true;
        setSyncState({ phase: 'pending', error: '', retryAt: null });
        scheduleDebounce(gen);
      } else if (opts.quiet) {
        /* 静默补传成功：只刷新时间戳，不打断已同步相位 */
        if (useQueueSyncStore.getState().phase === 'synced') {
          setSyncState({ lastSyncedAt: Date.now() });
        }
      } else {
        setSyncState({ phase: 'synced', error: '', lastSyncedAt: Date.now(), retryAt: null });
      }
    } catch (err) {
      if (!isActive(gen)) return;
      handleFailure('push', err, gen);
    } finally {
      pushInFlight = false;
      pushPromise = null;
    }
  }
  pushPromise = pushTask();
  await pushPromise;
}

/* ==========================================================================
   订阅：本地队列/当前曲目变化 → 防抖上传
   ========================================================================== */

function onPlayerState(state: PlayerDataState): void {
  const seekChanged = state.seekNonce !== lastSeenSeekNonce;
  const discreteChanged =
    state.order !== seenOrder ||
    state.tracks !== seenTracks ||
    state.idx !== seenIdx ||
    state.shuffle !== seenShuffle ||
    state.repeat !== seenRepeat ||
    state.playing !== seenPlaying ||
    state.volume !== seenVolume ||
    state.muted !== seenMuted;
  rememberState(state);
  if (!started || applyingRemote || !baselineReady) return;
  const gen = runGen;
  if (!isActive(gen)) return;
  /* 只有 time 在 rAF 里每帧变化：不重算大队列投影，进度由周期补传与 seek 检测负责 */
  if (!discreteChanged && !seekChanged) return;

  const snap = snapshotOf(state);
  const sigChanged = snap.sig !== baselineSig;
  const seekDirty =
    seekChanged &&
    snap.sync.currentIndex !== null &&
    Math.abs(snap.playback.positionSeconds - baselinePos) >= SEEK_POSITION_MIN_DELTA_SECONDS;
  if (!sigChanged && !seekDirty) {
    /* 本地改动又回到了与基线一致（如拖出去再拖回来）：清掉待发防抖，别停在 pending */
    if (useQueueSyncStore.getState().phase === 'pending' && !pushInFlight) {
      clearTimer('debounce');
      setSyncState({ phase: 'synced', error: '', retryAt: null });
    }
    return;
  }
  if (pushInFlight) {
    pendingPush = true;
    if (useQueueSyncStore.getState().phase !== 'pushing') {
      setSyncState({ phase: 'pending', error: '', retryAt: null });
    }
    return;
  }
  if (useQueueSyncStore.getState().phase !== 'pending') {
    setSyncState({ phase: 'pending', error: '', retryAt: null });
  }
  scheduleDebounce(gen);
}

/** 登录/会话恢复后启动同步；重复调用同一代际时忽略 */
export function startQueueSync(): void {
  if (started) return;
  started = true;
  const gen = ++runGen;
  baselineSig = '';
  baselinePos = 0;
  baselineReady = false;
  applyingRemote = false;
  pushInFlight = false;
  pendingPush = false;
  retryAllowedAt = 0;
  clearAllTimers();
  rememberState(usePlayerStore.getState());
  unsubscribe = usePlayerStore.subscribe((state) => {
    onPlayerState(state);
  });
  setSyncState({ phase: 'pulling', error: '', retryAt: null });
  pullPromise = pullQueue(gen);
}

/** 退出登录/会话过期/卸载时停止；不撤回本机队列，也不清本机数据 */
export function stopQueueSync(): void {
  if (!started) return;
  started = false;
  runGen += 1;
  baselineReady = false;
  baselinePos = 0;
  clearAllTimers();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  pullPromise = null;
  pushPromise = null;
  pushInFlight = false;
  pendingPush = false;
  if (useQueueSyncStore.getState().phase !== 'idle') {
    setSyncState({ phase: 'stopped', error: '', retryAt: null });
  }
}

/** 手动重试（界面按钮）：拉取失败重拉，上传失败重传当前队列 */
export async function retryQueueSync(): Promise<void> {
  if (!started) return;
  const gen = runGen;
  clearAllTimers();
  retryAllowedAt = 0;
  setSyncState({ error: '', retryAt: null });
  if (!baselineReady) {
    pullPromise = pullQueue(gen);
    await pullPromise;
    return;
  }
  await pushCurrent(gen, { force: true });
  if (isActive(gen) && baselineReady) schedulePositionTick(gen);
}

/**
 * 测试/验收用的确定性冲刷：等启动拉取落定，若有未上传的本地改动则立即上传并等它完成。
 * 不走防抖计时器，也不改正常路径的节流逻辑。
 */
export async function flushQueueSync(): Promise<void> {
  if (!started) return;
  const gen = runGen;
  clearAllTimers();
  retryAllowedAt = 0;
  if (!baselineReady && pullPromise) await pullPromise;
  if (!isActive(gen)) return;
  if (pushPromise) await pushPromise;
  if (!isActive(gen)) return;
  if (baselineReady) {
    const snap = currentStateSnap();
    const posChanged =
      snap.sync.currentIndex !== null &&
      Math.abs(snap.playback.positionSeconds - baselinePos) >= QUEUE_POSITION_MIN_DELTA_SECONDS;
    if (snap.sig !== baselineSig || posChanged || pendingPush) {
      await pushCurrent(gen, { force: true });
    }
    if (isActive(gen) && baselineReady) schedulePositionTick(gen);
  }
}

/** 单测复位：停表、清状态；不动本机队列与登录态 */
export function resetQueueSyncForTests(): void {
  started = false;
  runGen += 1;
  baselineSig = '';
  baselinePos = 0;
  baselineReady = false;
  applyingRemote = false;
  pullPromise = null;
  pushPromise = null;
  pushInFlight = false;
  pendingPush = false;
  retryAllowedAt = 0;
  rememberState(usePlayerStore.getState());
  clearAllTimers();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  useQueueSyncStore.setState({ phase: 'idle', error: '', lastSyncedAt: null, retryAt: null });
}
