/**
 * 本地歌单 ↔ 服务端 `/api/v1/library/playlists*` 的双向同步控制器。
 *
 * 同步口径（与后端 handlers_library.go / store/library.go 契约对齐）：
 * - 本地歌单是内容真源：`store/playlistStore.ts` 只存 key（`source:id` 或本地演示 `t1..t8`）。
 *   只有带音源身份的 key 才会上传；本地演示 key 留在本机、不参与签名比较。
 * - 拉取：`GET /library/playlists?limit=200` 必须一次拿全（`total` 与条数一致），再逐张
 *   `GET /library/playlists/:id` 取有序曲目。响应残缺一律按失败处理，保留本地原样——绝不拿
 *   半截远端数据覆盖用户的歌单。
 * - 合并（`planPlaylistPull`，纯函数）：
 *   - 本地带 `remoteId` 且匹配远端：本地有未同步修改（名称/曲目签名 ≠ 基线）⇒ 本地优先并
 *     把基线推进到远端当前值（下一轮推送覆盖远端）；本地干净 ⇒ 采纳远端名称/曲目。
 *   - 本地带 `remoteId` 但远端已无：本地干净 ⇒ 传播远端删除（移除本地）；本地脏 ⇒ 清远端
 *     绑定、保留本地内容，下一轮重建到服务端。
 *   - 本地纯本地歌单（无 `remoteId`）⇒ 保留并排队创建到服务端（首次登录上传本机歌单）。
 *   - 远端有而本地无 ⇒ 导入为新本地歌单（确定性 id `pl-r<remoteId>`），并记录基线。
 *   - 本地删掉的云歌单在 `playlistStore.playlistTombstones` 留墓碑；拉取时跳过其 `remoteId`，
 *     推送时发 DELETE。远端已没有（404/不在列表）⇒ 直接丢弃墓碑。
 * - 推送（防抖）：先兑现墓碑 DELETE，再逐张歌单处理：无 remoteId ⇒ POST 创建并立刻记录绑定
 *   （重试不会重复建单）；改名 ⇒ PATCH；曲目签名变化 ⇒ PUT 整表有序替换（`tracks` 路径）。
 *   创建/改名/替换遇 404 ⇒ 清远端绑定，下一轮按新歌单重建；其余错误交给失败分类。
 * - 账号隔离：带 `remoteOwnerId` 且与当前登录账号（`authStore.user.id`）不同的歌单视为
 *   外账号缓存，原样保留、不推送、不清理；外账号墓碑也不由当前账号兑现。
 * - 失败分类与队列同步同构：401/403 ⇒ 停止并保留本机；429 ⇒ 限流态按 Retry-After（缺省 60s）
 *   退避；网络不可达 ⇒ 离线态；其他 ⇒ 错误态；后三类各给 15s 自动重试与手动重试，
 *   并经 `hooks/failureNotice` 按类别只提示一次。
 * - 所有请求带代际号：退出/过期/切换账号/卸载后迟到的响应一律丢弃。
 *
 * 本模块不含 React：`App.tsx` 随登录态启停；`LibraryView` 只读状态与调用重试。
 */
import { create } from 'zustand';
import {
  ApiError,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  listPlaylists,
  replacePlaylistTracks,
  rowToApiTrack,
  updatePlaylist,
  type ApiPlaylistDetail,
  type ApiPlaylistListResult,
  type ApiPlaylistSummary,
  type ApiTrack,
  type ApiTrackRow,
} from '../lib/api';
import { notifyPlaylistSyncFailure } from '../hooks/failureNotice';
import { splitKey } from '../lib/favoritesSync';
import { remoteOf } from '../lib/trackBridge';
import { expireSession, useAuthStore } from './authStore';
import { usePlayerStore } from './playerStore';
import {
  MAX_KEYS_PER_PLAYLIST,
  MAX_PLAYLISTS,
  RESERVED_PLAYLIST_IDS,
  USER_PLAYLIST_PREFIX,
  cleanPlaylistName,
  usePlaylistStore,
  type PlaylistDataState,
  type PlaylistRemoteMeta,
  type PlaylistTombstone,
  type UserPlaylist,
} from './playlistStore';

export type PlaylistSyncPhase =
  | 'idle'
  | 'pulling'
  | 'pushing'
  | 'pending'
  | 'synced'
  | 'error'
  | 'offline'
  | 'rate-limited'
  | 'stopped';

export interface PlaylistSyncState {
  phase: PlaylistSyncPhase;
  /** 最近一次失败的人话原因（成功清空） */
  error: string;
  lastSyncedAt: number | null;
  /** 限流/退避后的最早可重试时间戳；无则 null */
  retryAt: number | null;
}

export const usePlaylistSyncStore = create<PlaylistSyncState>(() => ({
  phase: 'idle',
  error: '',
  lastSyncedAt: null,
  retryAt: null,
}));

function setSyncState(patch: Partial<PlaylistSyncState>): void {
  usePlaylistSyncStore.setState(patch);
}

/** 防抖窗口：连续加删曲目/改名只发最后一份歌单 */
export const PLAYLIST_SYNC_DEBOUNCE_MS = 350;
/** 离线/5xx 的自动重试间隔（限流按服务端 Retry-After） */
export const PLAYLIST_SYNC_RETRY_MS = 15_000;

/* ==========================================================================
   纯函数：key 投影、签名、远端解析与合并计划
   ========================================================================== */

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= Number.MAX_SAFE_INTEGER;
}

/** 本地 key 列表 → 可上传的规范 key 列表（`source:id`，去重保序，封顶 2000） */
export function syncableKeysOf(keys: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(keys) ? keys : []) {
    const parts = splitKey(raw);
    if (!parts) continue;
    const key = `${parts.source}:${parts.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= MAX_KEYS_PER_PLAYLIST) break;
  }
  return out;
}

/**
 * 歌单曲目签名：只覆盖可同步 key 的顺序与身份（不把整表塞进 localStorage）。
 * 形制 `${数量}.${fnv1a32 base36}.${djb2 base36}`，满足 `playlistStore` 的 `[0-9a-z.]{1,64}` 净化。
 */
export function keysSigOf(keys: readonly string[]): string {
  const list = syncableKeysOf(keys);
  const payload = list.join('\u0001');
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i);
    fnv ^= code;
    fnv = Math.imul(fnv, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) + code) >>> 0;
  }
  return `${list.length}.${fnv.toString(36)}.${djb.toString(36)}`;
}

/** 该歌单是否属于「其他账号的本地缓存」：外账号歌单不推送、不清远端也不清理本地 */
export function isForeignPlaylist(pl: Pick<UserPlaylist, 'remoteOwnerId'>, uid: number | null): boolean {
  return uid !== null && isPositiveInt(pl.remoteOwnerId) && pl.remoteOwnerId !== uid;
}

/** 本地歌单是否有待上传的差异（创建 / 改名 / 曲目顺序或成员变化） */
export function playlistNeedsSync(pl: UserPlaylist, uid: number | null): boolean {
  if (isForeignPlaylist(pl, uid)) return false;
  if (!isPositiveInt(pl.remoteId)) return true;
  if (pl.remoteName === undefined || pl.remoteKeysSig === undefined) return true;
  if (pl.name !== pl.remoteName) return true;
  return keysSigOf(pl.keys) !== pl.remoteKeysSig;
}

/** 墓碑是否归当前账号兑现：有 owner 的墓碑只由同账号处理，当前账号未知时先不碰 */
export function tombstoneApplies(t: PlaylistTombstone, uid: number | null): boolean {
  if (uid === null) return t.ownerId === undefined;
  return t.ownerId === undefined || t.ownerId === uid;
}

/** 当前登录账号 id（`authStore.user` 未就绪时为 null）；用于账号隔离与远端 owner 标记 */
function currentUid(): number | null {
  const id = useAuthStore.getState().user?.id;
  return isPositiveInt(id) ? id : null;
}

export function hasPendingPlaylistWork(
  state: Pick<PlaylistDataState, 'playlists' | 'playlistTombstones'>,
  uid: number | null,
): boolean {
  const bound = new Set<number>();
  for (const pl of state.playlists) if (isPositiveInt(pl.remoteId)) bound.add(pl.remoteId);
  for (const t of state.playlistTombstones) {
    if (!tombstoneApplies(t, uid)) continue;
    if (bound.has(t.remoteId)) continue;
    return true;
  }
  return state.playlists.some((pl) => playlistNeedsSync(pl, uid));
}

/** 远端单张歌单的完整快照（拉取详情后的纯数据） */
export interface RemotePlaylistSnapshot {
  remoteId: number;
  name: string;
  /** 规范可同步 key，顺序即服务端顺序 */
  keys: string[];
  keysSig: string;
  updatedAt: string;
}

function normalizeRemoteSummary(raw: unknown): ApiPlaylistSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<ApiPlaylistSummary>;
  if (!isPositiveInt(r.id)) return null;
  const name = cleanPlaylistName(r.name);
  if (!name) return null;
  const trackCount = Number(r.trackCount);
  if (!Number.isInteger(trackCount) || trackCount < 0) return null;
  return {
    id: r.id,
    name,
    description: typeof r.description === 'string' ? r.description : '',
    trackCount,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt.trim() : '',
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt.trim() : '',
  };
}

/**
 * 校验列表响应：`total` 必须与返回条数一致（一次拿全），id 唯一且合法；
 * 否则返回 null 交给上层按「响应不完整」失败处理——不拿残缺清单覆盖本地。
 */
export function normalizeRemotePlaylistList(result: ApiPlaylistListResult): ApiPlaylistSummary[] | null {
  if (!result || !Array.isArray(result.playlists)) return null;
  const total = Number(result.total);
  if (!Number.isInteger(total) || total < 0) return null;
  if (result.playlists.length !== total) return null;
  const out: ApiPlaylistSummary[] = [];
  const ids = new Set<number>();
  for (const raw of result.playlists) {
    const summary = normalizeRemoteSummary(raw);
    if (!summary || ids.has(summary.id)) return null;
    ids.add(summary.id);
    out.push(summary);
  }
  return out;
}

function validRow(row: ApiTrackRow | null | undefined): row is ApiTrackRow {
  if (!row || typeof row !== 'object') return false;
  const id = Number(row.id);
  const source = typeof row.source === 'string' ? row.source.trim() : '';
  const externalId = typeof row.externalId === 'string' ? row.externalId.trim() : '';
  return Number.isInteger(id) && id > 0 && source.length > 0 && externalId.length > 0;
}

/**
 * 把单张歌单详情换算成远端快照；`trackCount` 与行数不一致、行缺身份或歌单 id 对不上
 * 都返回 null（残缺响应不落本地）。
 */
export function parseRemotePlaylistDetail(
  summary: ApiPlaylistSummary,
  detail: ApiPlaylistDetail,
): RemotePlaylistSnapshot | null {
  if (!detail || typeof detail !== 'object') return null;
  const meta = detail.playlist;
  if (!meta || typeof meta !== 'object') return null;
  const id = Number(meta.id);
  if (!isPositiveInt(id) || id !== summary.id) return null;
  const name = cleanPlaylistName(meta.name);
  if (!name) return null;
  const trackCount = Number(meta.trackCount);
  if (!Number.isInteger(trackCount) || trackCount < 0) return null;
  const rows = Array.isArray(detail.tracks) ? detail.tracks : null;
  if (!rows || rows.length !== trackCount) return null;

  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!validRow(row)) return null;
    const api = rowToApiTrack(row);
    const source = api.source.trim();
    const externalId = api.id.trim();
    if (!source || !externalId) return null;
    registerPlaylistMeta([{ ...api, source, id: externalId }]);
    const key = `${source}:${externalId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (keys.length < MAX_KEYS_PER_PLAYLIST) keys.push(key);
  }
  const updatedAt =
    typeof meta.updatedAt === 'string' && meta.updatedAt.trim()
      ? meta.updatedAt.trim()
      : typeof summary.updatedAt === 'string'
        ? summary.updatedAt.trim()
        : '';
  return { remoteId: id, name, keys, keysSig: keysSigOf(keys), updatedAt };
}

export interface PlaylistPullPlan {
  playlists: UserPlaylist[];
  tombstones: PlaylistTombstone[];
  /** 远端新增、导入为本地的歌单数 */
  created: number;
  /** 既有本地歌单采纳了远端名称/曲目变化的数量 */
  adopted: number;
  /** 因远端已删除而移除的本地歌单数 */
  removed: number;
  /** 合并后仍需推送到服务端的本地歌单 id */
  dirty: string[];
  /** 仍需向服务端发 DELETE 的墓碑 remoteId */
  pendingDeletes: number[];
}

function isoMs(s: string | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) && t >= 0 ? Math.trunc(t) : null;
}

function withoutRemote(pl: UserPlaylist): UserPlaylist {
  const next: UserPlaylist = {
    id: pl.id,
    name: pl.name,
    keys: [...pl.keys],
    createdAt: pl.createdAt,
    updatedAt: pl.updatedAt,
  };
  if (pl.art !== undefined) next.art = pl.art;
  return next;
}

/** 采纳远端曲目时保留不含冒号的本地演示 key（它们永远不上传），接在远端顺序之后 */
function mergeRemoteKeys(localKeys: readonly string[], remoteKeys: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of remoteKeys) {
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= MAX_KEYS_PER_PLAYLIST) break;
  }
  for (const k of localKeys) {
    if (splitKey(k) !== null) continue;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= MAX_KEYS_PER_PLAYLIST) break;
  }
  return out;
}

/**
 * 拉取后的纯合并计划。完整冲突/删除/导入/墓碑规则见文件头注释。
 * 输入按净化后的形状假定，但内部仍做防御性拷贝，不改入参对象。
 */
export function planPlaylistPull(input: {
  local: readonly UserPlaylist[];
  tombstones: readonly PlaylistTombstone[];
  remote: readonly RemotePlaylistSnapshot[];
  uid: number | null;
  now: number;
}): PlaylistPullPlan {
  const { uid, now } = input;
  const remoteById = new Map<number, RemotePlaylistSnapshot>();
  for (const snap of input.remote) {
    if (snap && isPositiveInt(snap.remoteId) && !remoteById.has(snap.remoteId)) remoteById.set(snap.remoteId, snap);
  }

  const boundRemoteIds = new Set<number>();
  for (const pl of input.local) if (isPositiveInt(pl.remoteId)) boundRemoteIds.add(pl.remoteId);

  /* 墓碑预扫：可兑现且远端仍在的保留并封住同 id 的远端导入；远端已无的直接兑现掉 */
  const tombstones: PlaylistTombstone[] = [];
  const pendingDeletes: number[] = [];
  const blocked = new Set<number>();
  for (const t of input.tombstones) {
    if (!tombstoneApplies(t, uid)) {
      tombstones.push({ ...t });
      continue;
    }
    if (boundRemoteIds.has(t.remoteId)) continue;
    if (!remoteById.has(t.remoteId)) continue;
    tombstones.push({ ...t });
    pendingDeletes.push(t.remoteId);
    blocked.add(t.remoteId);
  }

  const playlists: UserPlaylist[] = [];
  const usedIds = new Set<string>();
  const matchedRemoteIds = new Set<number>();
  const dirty: string[] = [];
  let adopted = 0;
  let removed = 0;
  let created = 0;

  for (const raw of input.local) {
    if (!raw || typeof raw.id !== 'string' || !raw.id) continue;
    const pl: UserPlaylist = { ...raw, keys: Array.isArray(raw.keys) ? [...raw.keys] : [] };
    if (isForeignPlaylist(pl, uid)) {
      playlists.push(pl);
      usedIds.add(pl.id);
      continue;
    }
    const rid = isPositiveInt(pl.remoteId) ? pl.remoteId : 0;
    if (rid === 0) {
      /* 纯本地歌单：保留并排队创建到服务端 */
      playlists.push(pl);
      usedIds.add(pl.id);
      dirty.push(pl.id);
      continue;
    }
    const owner = isPositiveInt(pl.remoteOwnerId)
      ? pl.remoteOwnerId
      : uid !== null
        ? uid
        : undefined;
    const baselineName = pl.remoteName ?? '';
    const baselineSig = pl.remoteKeysSig ?? '';
    const localSig = keysSigOf(pl.keys);
    const localDirty = pl.name !== baselineName || localSig !== baselineSig;

    const snap = remoteById.get(rid);
    if (!snap) {
      if (!localDirty) {
        /* 远端已删除（或已不属于当前账号）：本地干净 ⇒ 传播删除 */
        removed += 1;
        continue;
      }
      /* 本地有未同步修改：保留本地内容，清远端绑定，下一轮重建 */
      const rebound = withoutRemote(pl);
      playlists.push(rebound);
      usedIds.add(rebound.id);
      dirty.push(rebound.id);
      continue;
    }

    matchedRemoteIds.add(rid);
    const withBaseline: UserPlaylist = { ...pl, remoteName: snap.name, remoteKeysSig: snap.keysSig };
    if (owner !== undefined) withBaseline.remoteOwnerId = owner;
    if (snap.updatedAt) withBaseline.remoteUpdatedAt = snap.updatedAt;
    else delete withBaseline.remoteUpdatedAt;

    if (localDirty) {
      /* 本地优先：内容原样保留，基线推进到远端当前值，待推送覆盖远端 */
      playlists.push(withBaseline);
      usedIds.add(withBaseline.id);
      if (playlistNeedsSync(withBaseline, uid)) dirty.push(withBaseline.id);
      continue;
    }

    const remoteChanged = snap.name !== baselineName || snap.keysSig !== baselineSig;
    if (remoteChanged) {
      const remoteMs = isoMs(snap.updatedAt);
      const candidate: UserPlaylist = {
        ...withBaseline,
        name: snap.name,
        keys: mergeRemoteKeys(pl.keys, snap.keys),
        updatedAt: remoteMs !== null ? remoteMs : pl.updatedAt,
      };
      /* 本地没有可上传统计的纯本地歌单在上游被改名后，仍需按新基线检查是否干净 */
      playlists.push(candidate);
      usedIds.add(candidate.id);
      adopted += 1;
      if (playlistNeedsSync(candidate, uid)) dirty.push(candidate.id);
      continue;
    }

    playlists.push(withBaseline);
    usedIds.add(withBaseline.id);
    if (playlistNeedsSync(withBaseline, uid)) dirty.push(withBaseline.id);
  }

  /* 远端有而本地无：导入为新本地歌单（跳过墓碑封住的与外账号占用的 id） */
  for (const snap of remoteById.values()) {
    if (matchedRemoteIds.has(snap.remoteId) || blocked.has(snap.remoteId)) continue;
    if (playlists.length >= MAX_PLAYLISTS) break;
    let localId = `${USER_PLAYLIST_PREFIX}r${snap.remoteId}`;
    let n = 2;
    while (usedIds.has(localId) || RESERVED_PLAYLIST_IDS.includes(localId)) {
      localId = `${USER_PLAYLIST_PREFIX}r${snap.remoteId}-${n}`;
      n += 1;
    }
    const remoteMs = isoMs(snap.updatedAt);
    const imported: UserPlaylist = {
      id: localId,
      name: snap.name,
      keys: [...snap.keys],
      createdAt: now,
      updatedAt: remoteMs !== null ? remoteMs : now,
      remoteId: snap.remoteId,
      remoteName: snap.name,
      remoteKeysSig: snap.keysSig,
    };
    if (uid !== null) imported.remoteOwnerId = uid;
    if (snap.updatedAt) imported.remoteUpdatedAt = snap.updatedAt;
    playlists.push(imported);
    usedIds.add(localId);
    created += 1;
  }

  return { playlists, tombstones, created, adopted, removed, dirty, pendingDeletes };
}

/* ==========================================================================
   远端曲目元数据登记簿（key → 完整 ApiTrack）
   --------------------------------------------------------------------------
   整表替换走 `tracks` 路径时后端会 upsert 并覆盖元数据，前端必须带上完整曲目 JSON。
   拉详情与当前曲库都能提供完整元数据；登记簿只是本会话的内存缓存（不落盘）。
   ========================================================================== */

const PLAYLIST_META_CAP = 4000;
const metaRegistry = new Map<string, ApiTrack>();

export function registerPlaylistMeta(tracks: Iterable<ApiTrack>): void {
  for (const t of tracks) {
    if (!t || typeof t !== 'object') continue;
    const source = typeof t.source === 'string' ? t.source.trim() : '';
    const id = typeof t.id === 'string' ? t.id.trim() : '';
    if (!source || !id) continue;
    const key = `${source}:${id}`;
    if (metaRegistry.has(key)) metaRegistry.delete(key);
    metaRegistry.set(key, { ...t, source, id });
    while (metaRegistry.size > PLAYLIST_META_CAP) {
      const oldest = metaRegistry.keys().next().value;
      if (oldest === undefined) break;
      metaRegistry.delete(oldest);
    }
  }
}

function harvestCatalogMeta(): void {
  const tracks = usePlayerStore.getState().tracks;
  for (const track of tracks) {
    const api = remoteOf(track)?.api;
    if (api) registerPlaylistMeta([api]);
  }
}

function apiTrackForKey(key: string): ApiTrack {
  const hit = metaRegistry.get(key);
  if (hit) return hit;
  const parts = splitKey(key);
  const source = parts?.source ?? '';
  const id = parts?.id ?? key;
  /* 兜底：元数据未知时仍给出合法形状（后端会 upsert），元数据齐全时永远走上面的命中分支 */
  return { source, id, title: id, artist: '', duration: 0, previewOnly: false, lossless: false };
}

/* ==========================================================================
   控制器内部状态
   ========================================================================== */

let started = false;
let runGen = 0;
let unsubscribe: (() => void) | null = null;
/** 启动拉取已给出结论（远端/本地合并完成） */
let baselineReady = false;
let applyingRemote = false;
let pullPromise: Promise<void> | null = null;
let pushPromise: Promise<void> | null = null;
let pushInFlight = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAllowedAt = 0;

/** 单轮推送的步数上限：防坏状态让循环空转（正常每步都会改变本地状态） */
const MAX_PUSH_STEPS = MAX_PLAYLISTS * 4 + 16;

function clearTimer(which: 'debounce' | 'retry'): void {
  if (which === 'debounce' && debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (which === 'retry' && retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function clearAllTimers(): void {
  clearTimer('debounce');
  clearTimer('retry');
}

function isActive(gen: number): boolean {
  return started && gen === runGen;
}

function applyRemote(fn: () => void): void {
  const prev = applyingRemote;
  applyingRemote = true;
  try {
    fn();
  } finally {
    applyingRemote = prev;
  }
}

function scheduleDebounce(gen: number): void {
  if (!isActive(gen)) return;
  clearTimer('debounce');
  const now = Date.now();
  const wait = Math.max(PLAYLIST_SYNC_DEBOUNCE_MS, Math.max(0, retryAllowedAt - now));
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (!isActive(gen)) return;
    void pushCurrent(gen);
  }, wait);
}

function scheduleRetry(gen: number, waitMs: number): void {
  if (!isActive(gen)) return;
  clearTimer('retry');
  const delay = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : PLAYLIST_SYNC_RETRY_MS;
  retryAllowedAt = Date.now() + delay;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!isActive(gen)) return;
    retryAllowedAt = 0;
    if (!baselineReady) {
      pullPromise = pullPlaylists(gen);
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
      error: apiErr.message || '歌单同步被限流',
      retryAt: retryAllowedAt,
    });
    notifyPlaylistSyncFailure({ kind: 'rate-limited', retryAfterMs: wait });
    scheduleRetry(gen, wait);
    return;
  }
  const offline = !!apiErr && (apiErr.status === 0 || apiErr.code === 'unreachable');
  const message = apiErr?.message || (err instanceof Error ? err.message : '') || '歌单同步失败';
  retryAllowedAt = Date.now() + PLAYLIST_SYNC_RETRY_MS;
  setSyncState({
    phase: offline ? 'offline' : 'error',
    error: message,
    retryAt: retryAllowedAt,
  });
  notifyPlaylistSyncFailure({ kind: offline ? 'offline' : 'other', message });
  scheduleRetry(gen, PLAYLIST_SYNC_RETRY_MS);
}

/* ==========================================================================
   拉取与合并
   ========================================================================== */

async function fetchRemoteSnapshots(): Promise<RemotePlaylistSnapshot[] | null> {
  const list = await listPlaylists(MAX_PLAYLISTS);
  const summaries = normalizeRemotePlaylistList(list);
  if (!summaries) return null;
  const snapshots: RemotePlaylistSnapshot[] = [];
  for (const summary of summaries) {
    const detail = await getPlaylist(summary.id);
    const snap = parseRemotePlaylistDetail(summary, detail);
    if (!snap) return null;
    snapshots.push(snap);
  }
  return snapshots;
}

function adoptOwnerUid(): void {
  const uid = currentUid();
  if (uid === null) return;
  const st = usePlaylistStore.getState();
  const stale = st.playlists.filter(
    (p) => isPositiveInt(p.remoteId) && !isPositiveInt(p.remoteOwnerId),
  );
  if (!stale.length) return;
  applyRemote(() => {
    for (const p of stale) {
      const meta: PlaylistRemoteMeta = { remoteId: p.remoteId as number, remoteOwnerId: uid };
      if (p.remoteName !== undefined) meta.remoteName = p.remoteName;
      if (p.remoteKeysSig !== undefined) meta.remoteKeysSig = p.remoteKeysSig;
      if (p.remoteUpdatedAt !== undefined) meta.remoteUpdatedAt = p.remoteUpdatedAt;
      usePlaylistStore.getState().setPlaylistRemote(p.id, meta);
    }
  });
}

async function pullPlaylists(gen: number): Promise<void> {
  if (!isActive(gen)) return;
  setSyncState({ phase: 'pulling', error: '', retryAt: null });
  let snapshots: RemotePlaylistSnapshot[] | null;
  try {
    snapshots = await fetchRemoteSnapshots();
  } catch (err) {
    if (!isActive(gen)) return;
    handleFailure('pull', err, gen);
    return;
  }
  if (!isActive(gen)) return;
  if (!snapshots) {
    handleFailure('pull', new Error('歌单响应不完整'), gen);
    return;
  }

  adoptOwnerUid();
  if (!isActive(gen)) return;
  baselineReady = true;
  retryAllowedAt = 0;

  const uid = currentUid();
  const cur = usePlaylistStore.getState();
  const plan = planPlaylistPull({
    local: cur.playlists,
    tombstones: cur.playlistTombstones,
    remote: snapshots,
    uid,
    now: Date.now(),
  });
  applyRemote(() => {
    cur.applyPlaylistPull(plan.playlists, plan.tombstones);
  });
  if (!isActive(gen)) return;
  if (hasPendingPlaylistWork(usePlaylistStore.getState(), currentUid())) {
    await pushCurrent(gen);
  } else {
    setSyncState({ phase: 'synced', error: '', lastSyncedAt: Date.now(), retryAt: null });
  }
}

/* ==========================================================================
   推送
   ========================================================================== */

async function pushOneTombstone(gen: number): Promise<boolean> {
  const st = usePlaylistStore.getState();
  const uid = currentUid();
  const bound = new Set<number>();
  for (const pl of st.playlists) if (isPositiveInt(pl.remoteId)) bound.add(pl.remoteId);
  const target = st.playlistTombstones.find((t) => tombstoneApplies(t, uid) && !bound.has(t.remoteId));
  if (!target) return false;
  try {
    await deletePlaylist(target.remoteId);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  if (!isActive(gen)) return true;
  usePlaylistStore.getState().removePlaylistTombstone(target.remoteId, target.ownerId);
  return true;
}

async function pushOnePlaylist(gen: number): Promise<boolean> {
  const uid = currentUid();
  const st = usePlaylistStore.getState();
  const pl = st.playlists.find((p) => playlistNeedsSync(p, uid));
  if (!pl) return false;

  /* 1) 新建：先 POST 拿到远端 id 并立刻落绑定，重试时不重复建单 */
  if (!isPositiveInt(pl.remoteId)) {
    const summary = await createPlaylist(pl.name);
    if (!isActive(gen)) return true;
    const remoteId = isPositiveInt(summary?.id) ? summary.id : null;
    if (remoteId === null) throw new Error('歌单创建响应缺少有效 id');
    const cur = usePlaylistStore.getState();
    const still = cur.playlists.find((p) => p.id === pl.id);
    if (!still) {
      /* 创建途中本地删掉了它：补登记墓碑，让下一轮删除远端新歌单 */
      const entry: PlaylistTombstone = { remoteId, deletedAt: Date.now() };
      if (uid !== null) entry.ownerId = uid;
      applyRemote(() => {
        cur.applyPlaylistPull(cur.playlists, [entry, ...cur.playlistTombstones]);
      });
      return true;
    }
    const title = cleanPlaylistName(summary?.name) || pl.name;
    const meta: PlaylistRemoteMeta = {
      remoteId,
      remoteName: title,
      remoteKeysSig: keysSigOf([]),
    };
    if (uid !== null) meta.remoteOwnerId = uid;
    if (typeof summary?.updatedAt === 'string' && summary.updatedAt.trim()) {
      meta.remoteUpdatedAt = summary.updatedAt.trim();
    }
    applyRemote(() => {
      usePlaylistStore.getState().setPlaylistRemote(pl.id, meta);
    });
    return true;
  }

  /* 2) 改名：PATCH 只发 name */
  if (pl.remoteName === undefined || pl.name !== pl.remoteName) {
    let summary: ApiPlaylistSummary;
    try {
      summary = await updatePlaylist(pl.remoteId, { name: pl.name });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        /* 远端已不存在（或不属于当前账号）：清绑定，下一轮按新歌单重建 */
        applyRemote(() => {
          usePlaylistStore.getState().setPlaylistRemote(pl.id, null);
        });
        return true;
      }
      throw err;
    }
    if (!isActive(gen)) return true;
    const cur = usePlaylistStore.getState();
    if (cur.playlists.some((p) => p.id === pl.id)) {
      const baseline: { name: string; updatedAt?: string } = { name: pl.name };
      const serverName = cleanPlaylistName(summary?.name);
      if (serverName) baseline.name = serverName;
      if (typeof summary?.updatedAt === 'string' && summary.updatedAt.trim()) {
        baseline.updatedAt = summary.updatedAt.trim();
      }
      applyRemote(() => {
        cur.markPlaylistSynced(pl.id, baseline);
      });
    }
    return true;
  }

  /* 3) 曲目整表有序替换：PUT tracks 路径（带完整元数据） */
  const sentKeys = syncableKeysOf(pl.keys);
  const sentSig = keysSigOf(sentKeys);
  harvestCatalogMeta();
  const tracks = sentKeys.map(apiTrackForKey);
  let res: Awaited<ReturnType<typeof replacePlaylistTracks>>;
  try {
    res = await replacePlaylistTracks(pl.remoteId, { tracks });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      applyRemote(() => {
        usePlaylistStore.getState().setPlaylistRemote(pl.id, null);
      });
      return true;
    }
    throw err;
  }
  if (!isActive(gen)) return true;
  const cur = usePlaylistStore.getState();
  if (cur.playlists.some((p) => p.id === pl.id)) {
    const baseline: { keysSig: string; name?: string; updatedAt?: string } = { keysSig: sentSig };
    const serverName = cleanPlaylistName(res?.playlist?.name);
    if (serverName) baseline.name = serverName;
    if (typeof res?.playlist?.updatedAt === 'string' && res.playlist.updatedAt.trim()) {
      baseline.updatedAt = res.playlist.updatedAt.trim();
    }
    applyRemote(() => {
      cur.markPlaylistSynced(pl.id, baseline);
    });
  }
  return true;
}

async function pushCurrent(gen: number, opts: { force?: boolean } = {}): Promise<void> {
  if (!isActive(gen)) return;
  if (!baselineReady) return;
  if (pushInFlight) return;
  adoptOwnerUid();
  if (!opts.force && !hasPendingPlaylistWork(usePlaylistStore.getState(), currentUid())) {
    if (usePlaylistSyncStore.getState().phase !== 'synced') {
      setSyncState({ phase: 'synced', error: '', retryAt: null });
    }
    return;
  }

  pushInFlight = true;
  clearTimer('debounce');
  setSyncState({ phase: 'pushing', error: '', retryAt: null });

  pushPromise = (async () => {
    try {
      for (let step = 0; step < MAX_PUSH_STEPS; step += 1) {
        if (!isActive(gen)) return;
        adoptOwnerUid();
        let worked = await pushOneTombstone(gen);
        if (!isActive(gen)) return;
        if (!worked) {
          worked = await pushOnePlaylist(gen);
          if (!isActive(gen)) return;
        }
        if (!worked) break;
      }
      if (!isActive(gen)) return;
      adoptOwnerUid();
      if (hasPendingPlaylistWork(usePlaylistStore.getState(), currentUid())) {
        setSyncState({ phase: 'pending', error: '', retryAt: null });
        scheduleDebounce(gen);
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
  })();
  await pushPromise;
}

/* ==========================================================================
   订阅：本地歌单变化 → 防抖上传
   ========================================================================== */

function onPlaylistState(state: PlaylistDataState): void {
  if (!started || applyingRemote) return;
  if (!baselineReady) return;
  const gen = runGen;
  if (!isActive(gen)) return;
  if (!hasPendingPlaylistWork(state, currentUid())) {
    if (usePlaylistSyncStore.getState().phase === 'pending' && !pushInFlight) {
      clearTimer('debounce');
      setSyncState({ phase: 'synced', error: '', retryAt: null });
    }
    return;
  }
  if (usePlaylistSyncStore.getState().phase === 'pushing' && pushInFlight) return;
  if (usePlaylistSyncStore.getState().phase !== 'pending') {
    setSyncState({ phase: 'pending', error: '', retryAt: null });
  }
  scheduleDebounce(gen);
}

/** 登录/会话恢复后启动歌单同步；重复调用同一代际时忽略 */
export function startPlaylistSync(): void {
  if (started) return;
  started = true;
  const gen = ++runGen;
  baselineReady = false;
  applyingRemote = false;
  pushInFlight = false;
  retryAllowedAt = 0;
  clearAllTimers();
  unsubscribe = usePlaylistStore.subscribe((state) => {
    onPlaylistState(state);
  });
  setSyncState({ phase: 'pulling', error: '', retryAt: null });
  pullPromise = pullPlaylists(gen);
}

/** 退出登录/会话过期/卸载时停止；不撤回本机歌单，也不清本机数据 */
export function stopPlaylistSync(): void {
  if (!started) return;
  started = false;
  runGen += 1;
  baselineReady = false;
  clearAllTimers();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  pullPromise = null;
  pushPromise = null;
  pushInFlight = false;
  if (usePlaylistSyncStore.getState().phase !== 'idle') {
    setSyncState({ phase: 'stopped', error: '', retryAt: null });
  }
}

/** 手动重试（界面按钮）：拉取失败重拉，推送失败重推待同步歌单 */
export async function retryPlaylistSync(): Promise<void> {
  if (!started) return;
  const gen = runGen;
  clearAllTimers();
  retryAllowedAt = 0;
  setSyncState({ error: '', retryAt: null });
  if (!baselineReady) {
    pullPromise = pullPlaylists(gen);
    await pullPromise;
    return;
  }
  await pushCurrent(gen, { force: true });
}

/**
 * 测试/验收用的确定性冲刷：等启动拉取落定，若有待推送的本地变化则立即推送并等完成。
 * 不走防抖计时器，也不改正常路径的节流逻辑。
 */
export async function flushPlaylistSync(): Promise<void> {
  if (!started) return;
  const gen = runGen;
  clearAllTimers();
  retryAllowedAt = 0;
  if (!baselineReady && pullPromise) await pullPromise;
  if (!isActive(gen)) return;
  if (pushPromise) await pushPromise;
  if (!isActive(gen)) return;
  /* 只有正常待推送态才补推；失败态（error/offline/rate-limited/stopped）留给自动退避或手动重试，
     别让测试冲刷悄悄把一次失败掩盖成成功 */
  const ph = usePlaylistSyncStore.getState().phase;
  if (
    baselineReady &&
    (ph === 'pending' || ph === 'synced') &&
    hasPendingPlaylistWork(usePlaylistStore.getState(), currentUid())
  ) {
    await pushCurrent(gen, { force: true });
  }
}

/** 单测复位：停表、清状态与曲目元数据登记簿；不动本机歌单与登录态 */
export function resetPlaylistSyncForTests(): void {
  started = false;
  runGen += 1;
  baselineReady = false;
  applyingRemote = false;
  pullPromise = null;
  pushPromise = null;
  pushInFlight = false;
  retryAllowedAt = 0;
  clearAllTimers();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  metaRegistry.clear();
  usePlaylistSyncStore.setState({ phase: 'idle', error: '', lastSyncedAt: null, retryAt: null });
}
