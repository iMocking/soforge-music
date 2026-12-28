/**
 * 歌单数据层：四类歌单 + 播放计数 + 收藏同步队列的持久化落点。
 *
 * ```
 *   默认 default  = 当前曲库顺序（不复制数据，纯 resolver 现算，长度跟着曲库走）
 *   收藏 favorites = key → { addedAt }（本地立即生效；远端队列在 lib/favoritesSync）
 *   常听 frequent  = playStats 的指数衰减榜（近 14 天权重高）
 *   自建 playlists = UserPlaylist[]（增删改排序，删除绝不碰收藏）
 * ```
 *
 * ## 三条硬规则
 * 1. **一切以 key 为元素**（`source:id` 或本地 `t1..t8`）。不存 Track：`Track` 形状正在被别人改，
 *    存档里塞标题/封面/波形既没必要也会撑爆 localStorage。展示时由上层把当前曲库传进来解析
 *    （`resolveTracks` / `resolvePlaylist`）。因此本文件**不 import playerStore**，也不 import api.ts。
 * 2. **另起 storage key**（`soforge-music-playlists-v1`，版本 1）。`playerStore` 用它自己的
 *    `soforge-music-design-v1` / v3，两边互不干扰：播放器的存档不该被歌单层写脏。
 * 3. **常听必须本地统计**。后端 `/stats` 是全局计数且要登录，跟「我常听什么」无关。
 *
 * 系统歌单是**派生视图**，不存在 `playlists` 里，所以没有「误删收藏」这种状态可言：
 * `deletePlaylist(SYSTEM_*)` 一律返回 false，收藏表原样不动。
 */
import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import {
  createUnavailableGateway,
  drainSyncQueue,
  classifySyncError,
  demoteSession,
  describePhase,
  dueEntries,
  planReconcile,
  promoteSession,
  pruneTombstones,
  sanitizeSyncState,
  wantAbsent,
  wantPresent,
  retryNow as retryQueueNow,
  type AuthState,
  type FavoriteRemoteRow,
  type FavoriteSeed,
  type FavoritesGateway,
  type FavoritesSyncState,
  type SyncError,
  type SyncPhase,
} from '../lib/favoritesSync';

/* ==========================================================================
   常量
   ========================================================================== */

/** 独立存档键：不与 `playerStore` 的 `soforge-music-design-v1` 抢，也不碰它的版本 */
export const PLAYLIST_STORAGE_KEY = 'soforge-music-playlists-v1';
export const PLAYLIST_PERSIST_VERSION = 1;

export const SYSTEM_DEFAULT_ID = 'default';
export const SYSTEM_FAVORITES_ID = 'favorites';
export const SYSTEM_FREQUENT_ID = 'frequent';
/** 保留字：自建歌单的 id 必须带 `pl-` 前缀，杜绝 `default`/`favorites` 这类冒名顶替 */
export const USER_PLAYLIST_PREFIX = 'pl-';
export const RESERVED_PLAYLIST_IDS: readonly string[] = [SYSTEM_DEFAULT_ID, SYSTEM_FAVORITES_ID, SYSTEM_FREQUENT_ID];

export const MAX_PLAYLISTS = 200;
export const MAX_KEYS_PER_PLAYLIST = 2000;
/** 云端删除墓碑上限：超出时丢「最老」的，避免坏数据/长期离线让存档无限长 */
export const MAX_PLAYLIST_TOMBSTONES = 200;
export const MAX_FAVORITES = 1000;
export const MAX_TRACKED_KEYS = 5000;
export const MAX_PLAYLIST_NAME = 40;
export const MAX_KEY_LENGTH = 200;

/** 常听榜：半衰期 14 天的指数衰减 */
export const FREQUENT_HALF_LIFE_MS = 14 * 24 * 3_600_000;
/** 每首最多留这么多个播放时刻参与衰减——顺带把存档大小钉死 */
export const RECENT_CAP = 25;
/** 榜单长度上限（UI 只可能展示这么多） */
export const FREQUENT_LIMIT = 50;

/** 同一 key 的两次计数之间至少隔这么久（防止重渲染/时钟抖动刷榜） */
export const REPEAT_GUARD_MS = 5_000;
/** 判定「整圈重播」要听完的时长比例：0.9 圈 */
export const FULL_SPIN_RATIO = 0.9;
/** 比例算出来的门槛的下界：短视频/试听片段不该 1 秒就算一圈 */
export const MIN_SPIN_FLOOR_MS = 5_000;
/** 拿不到时长时，同一首要隔多久才算又听了一整圈（单曲循环没有 duration 时的兜底） */
export const LOOP_FALLBACK_MS = 120_000;

/* ==========================================================================
   形状
   ========================================================================== */

/** 只需要 `id` 就能解析：上层传 `Track[]` 或 `ApiTrack[]` 都行 */
export interface CatalogItem {
  id: string;
}

export interface UserPlaylist {
  id: string;
  name: string;
  /** 有序，元素是 key；同一首歌只出现一次 */
  keys: string[];
  createdAt: number;
  updatedAt: number;
  /** 封面由上层给（本层不 import 资源）；没有就用 id 现算占位 */
  art?: string;
  /**
   * 服务端身份与最近一次同步基线（仅同步层读写；本层不 import api/playerStore）。
   * `remoteName` / `remoteKeysSig` 是「上次与服务端对齐时」的值，本地现值与基线不同 ⇒ 待推送。
   */
  remoteId?: number;
  remoteOwnerId?: number;
  remoteName?: string;
  remoteKeysSig?: string;
  remoteUpdatedAt?: string;
}

/** `setPlaylistRemote` 的远端元信息（除 remoteId 外都可缺省） */
export interface PlaylistRemoteMeta {
  remoteId: number;
  remoteOwnerId?: number;
  remoteName?: string;
  remoteKeysSig?: string;
  remoteUpdatedAt?: string;
}

/** 本地删掉的云歌单墓碑：等同步层向服务端发 DELETE，成功后移除 */
export interface PlaylistTombstone {
  remoteId: number;
  deletedAt: number;
  /** 该云歌单属于哪个账号；有值时只对同账号生效（账号隔离） */
  ownerId?: number;
}

export interface FavoriteMark {
  addedAt: number;
}

export interface PlayStat {
  /** 只统计「计入」的播放，与 recent 同口径 */
  count: number;
  firstAt: number;
  lastAt: number;
  /** 最近至多 RECENT_CAP 次播放的时刻，常听榜靠它算衰减 */
  recent: number[];
}

export interface PlaySession {
  key: string;
  /** 这一次收听从头开始的时刻（整圈判定的基准） */
  startedAt: number;
  /** 最后一次被计入播放计数的时刻（去重硬闸的基准） */
  lastCountedAt: number;
  /** 最后一次有任何动静（含 tick/seek）的时刻，仅用于展示与老化 */
  lastSeenAt: number;
}

/** `registerPlay` 的语义提示。省略按 `start` 处理 */
export type PlayReason = 'start' | 'next' | 'resume' | 'seek' | 'loop' | 'tick';

export interface PlayOptions {
  reason?: PlayReason;
  /** 当前曲目总时长（毫秒）。给了就按 `时长 × 0.9` 判整圈，比兜底值准得多 */
  durationMs?: number;
}

export interface FavoriteOptions {
  now?: number;
  /** 远端收藏接口要收的整条曲目 JSON；本地演示曲目给不出，收藏就永久停在 local-only */
  seed?: FavoriteSeed;
  rowId?: number;
}

export interface ToggleFavoriteResult {
  liked: boolean;
  /** 收藏格在同步状态机里的位置 */
  phase: SyncPhase;
  /** 该 key 有没有远端身份（false ⇒ 本地演示曲目，永不上传，不是错误） */
  syncable: boolean;
}

export interface RegisterPlayResult {
  counted: boolean;
  reason: PlayReason;
  /** 该 key 的累计计数（含本次与否都按 counted 反映） */
  count: number;
}

export interface PlaylistDataState {
  playlists: UserPlaylist[];
  /** 待向服务端兑现的云歌单删除 */
  playlistTombstones: PlaylistTombstone[];
  favorites: Record<string, FavoriteMark>;
  playStats: Record<string, PlayStat>;
  /** 当前这一次收听会话——去重的判据（没有它，暂停恢复必然被算成第二次播放） */
  playSession: PlaySession | null;
  sync: FavoritesSyncState;
  /** 有没有票。null = 还没探过，与 'guest' 一样不发请求 */
  auth: AuthState | null;
}

export interface FlushResult {
  ok: boolean;
  synced: string[];
  failed: string[];
  rateLimited: string[];
  parked: string[];
  authRevoked: boolean;
  /** 跑完还剩多少条没落地 */
  remaining: number;
  reason?: 'no-gateway' | 'no-ticket';
}

export interface ReconcileResult {
  ok: boolean;
  /** 从云端并进本地的 key */
  added: string[];
  /** 排进上传队列的本地 key */
  queued: string[];
  /** 被墓碑压住、没有复活的远端行 */
  tombstoned: string[];
  /** 远端拉到几行 */
  remoteCount: number;
  reason?: 'no-gateway' | 'no-ticket' | 'failed';
  error?: SyncError;
}

export interface PlaylistActions {
  resetLibrary(): void;
  /**
   * 探到票 / 登录成功传 'member'（会把攒着的 local-only 收藏 promote 进队），
   * 登出或 401 传 'guest'（demote，队列退回本地态但不丢动作）。
   * `now` / `seedFor` 注入是为了让上层（和单测的假时钟）能决定「何时到期」——
   * promote 出来的 `nextAt` 若写死真实墙钟，调用方用自己的时间轴就永远等不到它。
   */
  setAuth(auth: AuthState | null, opts?: { now?: number; seedFor?: (key: string) => FavoriteSeed | undefined }): void;

  createPlaylist(name: string, opts?: { art?: string; keys?: string[]; now?: number }): string | null;
  renamePlaylist(id: string, name: string, opts?: { now?: number }): boolean;
  /** 删本地歌单；若带远端身份则同时登记墓碑，等同步层去服务端删除 */
  deletePlaylist(id: string, opts?: { now?: number }): boolean;
  /** 写/清远端绑定（`null` 清掉所有远端字段，保留本地内容待重建） */
  setPlaylistRemote(id: string, remote: PlaylistRemoteMeta | null): boolean;
  /** 更新「上次与服务端对齐」的基线（改名/整表替换成功后调用；只改给出的字段） */
  markPlaylistSynced(id: string, baseline: { name?: string; keysSig?: string; updatedAt?: string }): boolean;
  /** 同步控制器拉取合并后的唯一落点：整表写入唱单与墓碑（内部重新净化） */
  applyPlaylistPull(playlists: readonly UserPlaylist[], tombstones: readonly PlaylistTombstone[]): void;
  /** 墓碑兑现成功（或远端已不存在）后移除；`ownerId` 省略只匹配无 owner 的墓碑 */
  removePlaylistTombstone(remoteId: number, ownerId?: number): boolean;
  addToPlaylist(id: string, key: string, opts?: { now?: number }): boolean;
  addManyToPlaylist(id: string, keys: readonly string[], opts?: { now?: number }): number;
  removeFromPlaylist(id: string, key: string, opts?: { now?: number }): boolean;
  togglePlaylistKey(id: string, key: string, opts?: { now?: number }): boolean;
  movePlaylistKey(id: string, from: number, to: number, opts?: { now?: number }): boolean;
  /** 整表替换（拖拽排序落定后一次写完） */
  setPlaylistKeys(id: string, keys: readonly string[], opts?: { now?: number }): boolean;
  clearPlaylistKeys(id: string, opts?: { now?: number }): boolean;
  /** 把曲目加进多个自建歌单（多选菜单「添加到歌单」） */
  addKeyToPlaylists(ids: readonly string[], key: string, opts?: { now?: number }): number;

  setFavorite(key: string, on: boolean, opts?: FavoriteOptions): ToggleFavoriteResult;
  toggleFavorite(key: string, opts?: FavoriteOptions): ToggleFavoriteResult;
  clearFavorites(opts?: { now?: number }): void;

  registerPlay(key: string, atMs?: number, opts?: PlayOptions): RegisterPlayResult;
  /** 停止/切走会话：下一次 `registerPlay` 同 key 也会被当成新的收听 */
  closePlaySession(): void;
  clearPlayStats(key?: string): void;

  /** 跑一轮收藏同步队列（不要求票——没票时它自己返回 no-ticket） */
  syncFavorites(opts?: { gateway?: FavoritesGateway; now?: number; limit?: number }): Promise<FlushResult>;
  /** 首次/手动对齐：拉远端列表，按并集 + 墓碑合并，然后立刻跑一轮队列 */
  reconcileFavorites(opts: {
    gateway?: FavoritesGateway;
    now?: number;
    seedFor?: (key: string) => FavoriteSeed | undefined;
    /** 上层注入的「远端一行」来源，绕开 gateway 时用它 */
    remote?: FavoriteRemoteRow[];
  }): Promise<ReconcileResult>;
  /** 唤醒所有（或某个）等待中的同步：返回唤醒条数 */
  retrySyncNow(key?: string, opts?: { now?: number }): number;
}

export type PlaylistState = PlaylistDataState & PlaylistActions;

/* ==========================================================================
   小工具
   ========================================================================== */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nowMs(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.trunc(v);
  return Date.now();
}

function cleanKey(k: unknown): string | null {
  if (typeof k !== 'string') return null;
  const s = k.trim();
  if (!s || s.length > MAX_KEY_LENGTH) return null;
  for (const ch of s) if (ch < ' ' || ch === '\u007f') return null;
  return s;
}

/** key 数组净化：丢脏元素、去重、封顶 */
function cleanKeys(raw: unknown, cap = MAX_KEYS_PER_PLAYLIST): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const k = cleanKey(item);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * 歌单名净化：控制字符换成空格（存档里塞 `\n`、`\u0000` 只会把 UI 搞坏），
 * 折叠空白、限长。空串由调用方判为非法（不给建无名字单）。
 * 不用 `[\u0000-\u001f]` 这类正则：ESLint 的 `no-control-regex` 会挡，逐字符反而更直白。
 */
export function cleanPlaylistName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    out += code <= 0x1f || code === 0x7f ? ' ' : ch;
  }
  const collapsed = out.split(/\s+/).filter(Boolean).join(' ');
  /* 按码点截断（与后端 rune 上限一致）：`.slice` 按 UTF-16 会把 emoji/增补平面字符劈成半个代理对 */
  const chars = Array.from(collapsed);
  return chars.length > MAX_PLAYLIST_NAME ? chars.slice(0, MAX_PLAYLIST_NAME).join('') : collapsed;
}

let seq = 0;

function newPlaylistId(now: number, rand: () => number = Math.random): string {
  seq = (seq + 1) % 0xffff;
  const r = Math.floor(rand() * 0xffffff)
    .toString(36)
    .padStart(4, '0');
  return `${USER_PLAYLIST_PREFIX}${now.toString(36)}${seq.toString(36)}${r}`;
}

export function isReservedPlaylist(id: unknown): boolean {
  return typeof id === 'string' && RESERVED_PLAYLIST_IDS.includes(id);
}

/** 只有带 `pl-` 前缀的 id 才允许被增删改——`default`/`favorites`/`frequent` 及任何冒名 id 都不行 */
export function isUserPlaylistId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(USER_PLAYLIST_PREFIX) && !isReservedPlaylist(id);
}

/* ==========================================================================
   派生：四类歌单
   ========================================================================== */

/** 默认歌单 = 当前曲库顺序，现算不复制 */
export function defaultKeys<T extends CatalogItem>(catalog: readonly T[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of catalog) {
    const k = cleanKey(item?.id);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

/** 收藏 key 列表：新收藏在前（`addedAt` 倒序，同刻按 key 保证稳定） */
export function favoriteKeys(favorites: Readonly<Record<string, FavoriteMark>>): string[] {
  return Object.entries(favorites)
    .filter(([, mark]) => isRecord(mark) && typeof (mark as FavoriteMark).addedAt === 'number')
    .sort((a, b) => b[1].addedAt - a[1].addedAt || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key]) => key);
}

/**
 * 常听榜：`score = Σ 0.5^(年龄/14天)`，对每首最近至多 25 次播放求和。
 * 为什么不是「纯计数」：纯计数只会单调上升，早期刷出来的数字永远压在头上，
 * 用户两周没听的东西照样霸榜——那不是「常听」，是「历史总量」。
 * 为什么不是「纯最近」：那叫最近播放，跟队列历史重复，且一次连播就能把冷门票顶上去。
 * 衰减兼顾两者：听得频繁 → 参与求和的项多；最近没听 → 每一项自己就在变小，自然沉底。
 * 同分再按「最近播放时间」倒序，最后按 key 字典序，保证同样输入永远同样输出（可测、可渲染）。
 */
export function frequentScoreOf(stat: PlayStat | undefined, now: number): number {
  if (!stat || !Array.isArray(stat.recent) || !stat.recent.length) return 0;
  let score = 0;
  for (const at of stat.recent) {
    if (typeof at !== 'number' || !Number.isFinite(at)) continue;
    const age = Math.max(0, now - at);
    score += 0.5 ** (age / FREQUENT_HALF_LIFE_MS);
  }
  return score;
}

export interface FrequentRow {
  key: string;
  score: number;
  count: number;
  lastAt: number;
}

export function frequentRows(
  playStats: Readonly<Record<string, PlayStat>>,
  now: number,
  limit = FREQUENT_LIMIT,
): FrequentRow[] {
  const rows: FrequentRow[] = [];
  for (const [key, stat] of Object.entries(playStats)) {
    if (!isRecord(stat) || !Array.isArray(stat.recent)) continue;
    const score = frequentScoreOf(stat, now);
    if (!(score > 0)) continue;
    rows.push({ key, score, count: stat.count, lastAt: stat.lastAt });
  }
  rows.sort((a, b) => b.score - a.score || b.lastAt - a.lastAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return rows.slice(0, Math.max(0, Math.trunc(limit)));
}

export function frequentKeys(
  playStats: Readonly<Record<string, PlayStat>>,
  now: number,
  limit = FREQUENT_LIMIT,
): string[] {
  return frequentRows(playStats, now, limit).map((r) => r.key);
}

/** 按 id 取某张歌单的 key 列表（系统单现算，自建单直接读） */
export function keysOfPlaylist<T extends CatalogItem>(
  state: PlaylistDataState,
  id: string,
  catalog: readonly T[],
  now?: number,
): string[] {
  if (id === SYSTEM_DEFAULT_ID) return defaultKeys(catalog);
  if (id === SYSTEM_FAVORITES_ID) return favoriteKeys(state.favorites);
  if (id === SYSTEM_FREQUENT_ID) return frequentKeys(state.playStats, nowMs(now));
  const pl = state.playlists.find((p) => p.id === id);
  return pl ? [...pl.keys] : [];
}

/** 把 key 列表解析成曲目对象（顺序不变，库里没有的 key 直接跳过——不做占位） */
export function resolveTracks<T extends CatalogItem>(catalog: readonly T[], keys: readonly string[]): T[] {
  const index = new Map<string, T>();
  for (const item of catalog) {
    const k = cleanKey(item?.id);
    if (k && !index.has(k)) index.set(k, item);
  }
  const out: T[] = [];
  for (const key of keys) {
    const hit = index.get(key);
    if (hit) out.push(hit);
  }
  return out;
}

export interface ResolvedPlaylist<T extends CatalogItem> {
  found: boolean;
  id: string;
  name: string;
  kind: 'system' | 'user';
  keys: string[];
  tracks: T[];
  /** 有几个 key 在当前曲库里找不到（远端收藏在本地曲库之外，这是常态，不是错误） */
  missing: number;
}

/** 上层唯一的解析入口：给定「当前曲库」把任一歌单还原成曲目列表 */
export function resolvePlaylist<T extends CatalogItem>(
  state: PlaylistDataState,
  id: string,
  catalog: readonly T[],
  now?: number,
): ResolvedPlaylist<T> {
  const keys = keysOfPlaylist(state, id, catalog, now);
  const tracks = resolveTracks(catalog, keys);
  const card = cardOf(state, id, catalog, { now });
  return {
    found: card !== undefined,
    id,
    name: card?.name ?? '',
    kind: card?.kind ?? 'system',
    keys,
    tracks,
    missing: keys.length - tracks.length,
  };
}

export interface PlaylistCard {
  id: string;
  name: string;
  kind: 'system' | 'user';
  count: number;
  art?: string;
  /** 系统单不可删 */
  deletable: boolean;
  /** 副标题：直接给 LibraryView 用，省得组件里再算 */
  description: string;
}

export interface CardsOptions {
  now?: number;
  /** 上层提供封面（本层不 import 图片资源）；返回 undefined 则由 UI 走占位 */
  artFor?: (id: string, index: number) => string | undefined;
}

/** 系统三单的显示名（`pl-` 前缀保证自建单不会跟它们撞名） */
export const SYSTEM_PLAYLIST_NAMES: Record<string, string> = {
  [SYSTEM_DEFAULT_ID]: '默认',
  [SYSTEM_FAVORITES_ID]: '收藏',
  [SYSTEM_FREQUENT_ID]: '常听',
};

/** 单张卡片的派生逻辑：收藏/常听要现算长度，这里一次算完 */
export function cardOf<T extends CatalogItem>(
  state: PlaylistDataState,
  id: string,
  catalog: readonly T[],
  opts: CardsOptions = {},
): PlaylistCard | undefined {
  const now = nowMs(opts.now);
  const lib = catalog.length;
  const fav = Object.keys(state.favorites).length;
  const freq = frequentRows(state.playStats, now).length;
  if (id === SYSTEM_DEFAULT_ID) {
    return { id, name: SYSTEM_PLAYLIST_NAMES[id], kind: 'system', count: lib, art: opts.artFor?.(id, 0), deletable: false, description: `全部 ${lib} 首` };
  }
  if (id === SYSTEM_FAVORITES_ID) {
    const waiting = pendingCount(state.sync);
    const suffix = waiting ? `${waiting} 首待同步` : '已同步';
    return { id, name: SYSTEM_PLAYLIST_NAMES[id], kind: 'system', count: fav, art: opts.artFor?.(id, 1), deletable: false, description: fav ? `${fav} 首 · ${suffix}` : '还没有收藏' };
  }
  if (id === SYSTEM_FREQUENT_ID) {
    return { id, name: SYSTEM_PLAYLIST_NAMES[id], kind: 'system', count: freq, art: opts.artFor?.(id, 2), deletable: false, description: freq ? '按 14 天半衰期的播放权重排序' : '听得还不够多' };
  }
  const pl = state.playlists.find((p) => p.id === id);
  if (!pl) return undefined;
  return { id: pl.id, name: pl.name, kind: 'user', count: pl.keys.length, art: pl.art, deletable: true, description: `${pl.keys.length} 首` };
}

/** 渲染顺序：系统三单在前，自建按创建时间（稳定排序，不做「最近用的置顶」那种跳动） */
export function playlistCards<T extends CatalogItem>(
  state: PlaylistDataState,
  catalog: readonly T[],
  opts: CardsOptions = {},
): PlaylistCard[] {
  const cards: PlaylistCard[] = [];
  for (const id of RESERVED_PLAYLIST_IDS) {
    const card = cardOf(state, id, catalog, opts);
    if (card) cards.push(card);
  }
  state.playlists.forEach((pl, i) => {
    const card = cardOf(state, pl.id, catalog, opts);
    if (!card) return;
    cards.push({ ...card, art: card.art ?? opts.artFor?.(pl.id, i + RESERVED_PLAYLIST_IDS.length) });
  });
  return cards;
}

function pendingCount(sync: FavoritesSyncState): number {
  let n = 0;
  for (const e of Object.values(sync.entries)) {
    if (e.phase === 'pending' || e.phase === 'failed' || e.phase === 'rate-limited') n += 1;
  }
  return n;
}

/** 某条收藏的同步格（UI 徽标 / 一句话说明） */
export function favoritePhaseOf(state: PlaylistDataState, key: string): SyncPhase | null {
  return state.sync.entries[key]?.phase ?? null;
}

export function favoriteStatusText(state: PlaylistDataState, key: string): string {
  return describePhase(favoritePhaseOf(state, key), key);
}

/** 队列里现在有几格、分别什么状态（调试面板 / 设置页） */
export function syncSummary(state: PlaylistDataState): Record<SyncPhase, number> {
  const out: Record<SyncPhase, number> = { 'local-only': 0, pending: 0, synced: 0, failed: 0, 'rate-limited': 0 };
  for (const e of Object.values(state.sync.entries)) out[e.phase] += 1;
  return out;
}

/* ==========================================================================
   播放计数去重
   ========================================================================== */

/** 整圈门槛：有 duration 就按 0.9 圈（但不低于 5s 的下界），没有就用 2 分钟兜底 */
export function spinThresholdMs(durationMs: unknown): number {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return LOOP_FALLBACK_MS;
  return Math.max(MIN_SPIN_FLOOR_MS, durationMs * FULL_SPIN_RATIO);
}

export interface PlayDecision {
  counted: boolean;
  /** 解释为什么（写进测试与调试面板，别让用户猜） */
  /** 判定依据，写进测试与调试面板，别让用户猜 */
  why: 'new-track' | 'full-spin' | 'same-key-guard' | 'position-change' | 'partial-spin';
  reason: PlayReason;
  /** 会话起点：新会话从今天开始，老会话延续 */
  session: PlaySession;
}

/**
 * 判定表（`reason` 省略按 `start` 处理）：
 *
 * | 触发场景              | reason   | 计一次？ | 为什么 |
 * |-----------------------|----------|----------|--------|
 * | 点了另一首/下一首     | start/next | 计      | 新的收听意图，key 变了 |
 * | 暂停后恢复            | resume   | 不计     | 播放头不在 0，是同一次收听的延续。没有 `startedAt` 这种会话概念时，靠「时长」区分恢复和重播会误判 |
 * | seek 回退/快进        | seek     | 不计     | 位置变化不是新的收听；回退重听最容易被重复计数 |
 * | 时钟每帧回调          | tick     | 不计     | 纯心跳，只是把 lastSeenAt 往前推 |
 * | 同一首从头重开        | start    | 只计一次 | key 没变，只有「距会话开始 ≥ 0.9 圈」才算真的又听完了 |
 * | **单曲循环整圈重播**  | loop     | **计**   | 用户确实又听完了一遍，这正是常听榜想捕捉的信号。但 loop 开关开着时 `next()` 会每秒重发，所以再加两道闸：≥0.9 圈 **且** 距上次计数 ≥5s |
 * | 任意原因的连发        | —        | 不计     | 距上次计数 <5s 一律丢弃（兜底：调用方忘了传 reason 也不会刷榜） |
 *
 * 单曲循环这条最容易被做错，两种典型错法：
 * ①「loop 一律不计」——循环一晚等于只听了一次，常听榜把用户最爱的歌排在末尾；
 * ②「loop 一律计」——播放器每秒回调就每秒 +1，榜被一首短视频刷爆。
 * 所以这里用「听完一圈」做主判据、5s 硬闸做兜底：200 秒一首的整圈重播必然计入，
 * 连发与抖动必然不计。
 */
export function decidePlay(
  session: PlaySession | null,
  key: string,
  atMs: number,
  opts: PlayOptions = {},
): PlayDecision {
  const reason: PlayReason = opts.reason ?? 'start';
  if (!session || session.key !== key) {
    return { counted: true, why: 'new-track', reason, session: { key, startedAt: atMs, lastCountedAt: atMs, lastSeenAt: atMs } };
  }
  const continued: PlaySession = {
    key,
    startedAt: session.startedAt,
    lastCountedAt: session.lastCountedAt,
    lastSeenAt: Math.max(session.lastSeenAt, atMs),
  };
  /* 位置类动静先挡：哪怕隔了很久，恢复/拖动/心跳也不该变成「又一次收听」 */
  if (reason === 'resume' || reason === 'seek' || reason === 'tick') {
    return { counted: false, why: 'position-change', reason, session: continued };
  }
  /* 硬闸：距上次计入不足 REPEAT_GUARD_MS 的同名重发（连点、重渲染、时钟抖动、时间倒流）一律丢弃 */
  if (atMs - session.lastCountedAt < REPEAT_GUARD_MS) {
    return { counted: false, why: 'same-key-guard', reason, session: continued };
  }
  /* 整圈判定以「这次收听从头开始」为基准：单曲循环在曲尾重发，此时恰好 ≈ 一个时长 */
  if (atMs - session.startedAt < spinThresholdMs(opts.durationMs)) {
    return { counted: false, why: 'partial-spin', reason, session: continued };
  }
  return { counted: true, why: 'full-spin', reason, session: { key, startedAt: atMs, lastCountedAt: atMs, lastSeenAt: atMs } };
}

function bumpPlayStat(stats: Record<string, PlayStat>, key: string, atMs: number): Record<string, PlayStat> {
  const prev = stats[key];
  const recent = [...(prev?.recent ?? []), atMs].sort((a, b) => a - b).slice(-RECENT_CAP);
  const next: PlayStat = {
    count: (prev?.count ?? 0) + 1,
    firstAt: prev ? prev.firstAt : atMs,
    lastAt: atMs,
    recent,
  };
  let out: Record<string, PlayStat> = { ...stats, [key]: next };
  /* 封顶：丢「最久没播」的那几个。5000 条 × 25 个时间戳已经超过 localStorage 的舒适区 */
  const keys = Object.keys(out);
  if (keys.length > MAX_TRACKED_KEYS) {
    const keep = keys
      .sort((a, b) => out[b].lastAt - out[a].lastAt || (a < b ? -1 : 1))
      .slice(0, MAX_TRACKED_KEYS);
    out = {};
    for (const k of keep) out[k] = k === key ? next : stats[k];
  }
  return out;
}

/* ==========================================================================
   存档净化
   ========================================================================== */

function pickNumber(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

const AUTH_STATES: readonly AuthState[] = ['unknown', 'guest', 'member'];

export function sanitizePlayStats(raw: unknown): Record<string, PlayStat> {
  if (!isRecord(raw)) return {};
  const out: Record<string, PlayStat> = {};
  const pairs = Object.entries(raw)
    .map(([k, v]) => ({ k, v, lastAt: isRecord(v) && typeof v.lastAt === 'number' ? v.lastAt : 0 }))
    .sort((a, b) => b.lastAt - a.lastAt);
  for (const { k, v } of pairs.slice(0, MAX_TRACKED_KEYS)) {
    const key = cleanKey(k);
    const stat = isRecord(v) ? v : null;
    if (!key || !stat) continue;
    const recentRaw = Array.isArray(stat.recent) ? stat.recent : [];
    const valid: number[] = [];
    for (const t of recentRaw) {
      /* 9e99 这种「有限但离谱」的时刻会算出负年龄/无意义权重，一并挡掉 */
      if (typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= Number.MAX_SAFE_INTEGER) valid.push(Math.trunc(t));
    }
    /* 超封顶时留最近的：丢掉最旧的时间戳才符合 recent 的语义（先排序再截尾） */
    const recent = valid.sort((a, b) => a - b).slice(-RECENT_CAP);
    /*
     * 一个时间戳都不剩 ⇒ 整条丢掉。理由：常听榜完全靠时间戳衰减打分，「只有 count、没有
     * 任何播放时刻」的记录既排不进榜、也算不出衰减，留着只会让「播放次数」的显示口径和
     * 榜单口径对不上（那是坏存档或别的写入方留下的噪音，不是我们能解释的状态）。
     */
    if (recent.length === 0) continue;
    const lastAt = typeof stat.lastAt === 'number' && Number.isFinite(stat.lastAt) && stat.lastAt >= 0 ? Math.trunc(stat.lastAt) : recent[recent.length - 1] ?? 0;
    out[key] = {
      /* count 与 recent 同口径：净化时也不让「计数」比「时间戳」自吹出一倍 */
      count: Math.max(recent.length, pickNumber(stat.count, 0, 1e7, recent.length)),
      firstAt: pickNumber(stat.firstAt, 0, Number.MAX_SAFE_INTEGER, recent[0] ?? lastAt),
      lastAt,
      recent,
    };
  }
  return out;
}

export function sanitizeFavorites(raw: unknown): Record<string, FavoriteMark> {
  if (!isRecord(raw)) return {};
  const out: Record<string, FavoriteMark> = {};
  const pairs = Object.entries(raw)
    .map(([k, v]) => ({ k, v, addedAt: isRecord(v) && typeof v.addedAt === 'number' ? v.addedAt : 0 }))
    .sort((a, b) => b.addedAt - a.addedAt);
  for (const { k, v } of pairs.slice(0, MAX_FAVORITES)) {
    const key = cleanKey(k);
    if (!key) continue;
    /* 老形状 `Record<key, boolean>` 也认（true 才算收藏），免得早期存档一读就全丢 */
    if (typeof v === 'boolean') {
      if (v) out[key] = { addedAt: 0 };
      continue;
    }
    const mark = isRecord(v) ? v : null;
    if (!mark) continue;
    out[key] = { addedAt: pickNumber(mark.addedAt, 0, Number.MAX_SAFE_INTEGER, 0) };
  }
  return out;
}

function positiveInt(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0 || v > Number.MAX_SAFE_INTEGER) return null;
  return v;
}

/** 远端曲目签名形制：`长度.fnv36.djb36`（不超过 64 字符的 `[0-9a-z.]`） */
const REMOTE_SIG_RE = /^[0-9a-z.]{1,64}$/;

function cleanRemoteSig(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return REMOTE_SIG_RE.test(s) ? s : null;
}

function cleanRemoteTimestamp(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > 64) return null;
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return null;
  }
  return s;
}

export function sanitizePlaylists(raw: unknown): UserPlaylist[] {
  if (!Array.isArray(raw)) return [];
  const out: UserPlaylist[] = [];
  const ids = new Set<string>();
  /* 同一远端歌单只能绑到一张本地单：坏存档里重复的 remoteId 只认第一张 */
  const remoteIds = new Set<number>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    /* 保留字/非 `pl-` 前缀一律丢弃：存档不能凭一个 id 就顶替收藏单 */
    if (!isUserPlaylistId(id) || ids.has(id)) continue;
    const name = cleanPlaylistName(item.name);
    if (!name) continue;
    const pl: UserPlaylist = {
      id,
      name,
      keys: cleanKeys(item.keys),
      createdAt: pickNumber(item.createdAt, 0, Number.MAX_SAFE_INTEGER, 0),
      updatedAt: pickNumber(item.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    };
    if (typeof item.art === 'string' && item.art && item.art.length <= 512) pl.art = item.art;
    const remoteId = positiveInt(item.remoteId);
    if (remoteId !== null && !remoteIds.has(remoteId)) {
      pl.remoteId = remoteId;
      remoteIds.add(remoteId);
      const ownerId = positiveInt(item.remoteOwnerId);
      if (ownerId !== null) pl.remoteOwnerId = ownerId;
      const remoteName = cleanPlaylistName(item.remoteName);
      if (remoteName) pl.remoteName = remoteName;
      const remoteSig = cleanRemoteSig(item.remoteKeysSig);
      if (remoteSig !== null) pl.remoteKeysSig = remoteSig;
      const remoteUpdatedAt = cleanRemoteTimestamp(item.remoteUpdatedAt);
      if (remoteUpdatedAt !== null) pl.remoteUpdatedAt = remoteUpdatedAt;
    }
    out.push(pl);
    ids.add(id);
    if (out.length >= MAX_PLAYLISTS) break;
  }
  return out;
}

export function sanitizePlaylistTombstones(raw: unknown): PlaylistTombstone[] {
  if (!Array.isArray(raw)) return [];
  const out: PlaylistTombstone[] = [];
  const seen = new Set<number>();
  const rows = raw
    .filter(isRecord)
    .map((item) => ({ item, deletedAt: pickNumber(item.deletedAt, 0, Number.MAX_SAFE_INTEGER, 0) }))
    .sort((a, b) => b.deletedAt - a.deletedAt);
  for (const { item, deletedAt } of rows) {
    const remoteId = positiveInt(item.remoteId);
    if (remoteId === null || seen.has(remoteId)) continue;
    seen.add(remoteId);
    const t: PlaylistTombstone = { remoteId, deletedAt };
    const ownerId = positiveInt(item.ownerId);
    if (ownerId !== null) t.ownerId = ownerId;
    out.push(t);
    if (out.length >= MAX_PLAYLIST_TOMBSTONES) break;
  }
  return out;
}

function sanitizeSession(raw: unknown): PlaySession | null {
  const rec = isRecord(raw) ? raw : null;
  if (!rec) return null;
  const key = cleanKey(rec.key);
  if (!key) return null;
  const startedAt = pickNumber(rec.startedAt, 0, Number.MAX_SAFE_INTEGER, 0);
  const lastSeenAt = Math.max(startedAt, pickNumber(rec.lastSeenAt, 0, Number.MAX_SAFE_INTEGER, startedAt));
  /* 老存档没有 lastCountedAt：退回 startedAt，宁可少计一次也不要刷榜 */
  const lastCountedAt = Math.max(startedAt, pickNumber(rec.lastCountedAt, 0, Number.MAX_SAFE_INTEGER, startedAt));
  return { key, startedAt, lastSeenAt, lastCountedAt };
}

/** 严格净化：脏数据/超长/非字符串一律丢弃而不是让 store 崩 */
export function sanitizePlaylistState(raw: unknown, fallback: PlaylistDataState = createInitialPlaylistData()): PlaylistDataState {
  if (!isRecord(raw)) return fallback;
  const auth = typeof raw.auth === 'string' && (AUTH_STATES as readonly string[]).includes(raw.auth) ? (raw.auth as AuthState) : null;
  return {
    playlists: sanitizePlaylists(raw.playlists),
    playlistTombstones: sanitizePlaylistTombstones(raw.playlistTombstones),
    favorites: sanitizeFavorites(raw.favorites),
    playStats: sanitizePlayStats(raw.playStats),
    playSession: sanitizeSession(raw.playSession),
    sync: sanitizeSyncState(raw.sync),
    auth,
  };
}

/** v1 还没有需要翻译的历史形状；留这个钩子是给 v2 用的（别在升版时顺手重放 v1 的逻辑） */
export function migratePlaylistState(state: unknown, version: number): Record<string, unknown> | null {
  if (!isRecord(state)) return null;
  const next = { ...state };
  if (version < PLAYLIST_PERSIST_VERSION) {
    /* 例如今后把 `favorites: Record<key, boolean>` 升级成 `{ addedAt }`，就在这里翻译一次 */
  }
  return next;
}

/* ==========================================================================
   存档介质
   ========================================================================== */

/** 只在切片真的变了时落盘；顺带挡掉隐私模式/超额异常 */
function createSafeStorage(): StateStorage {
  const cache = new Map<string, string>();
  return {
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
        if (cache.get(name) === value) return;
        localStorage.setItem(name, value);
        cache.set(name, value);
      } catch {
        /* 隐私模式 / 配额不足：静默，但内存态仍然可用 */
      }
    },
    removeItem: (name) => {
      try {
        localStorage.removeItem(name);
        cache.delete(name);
      } catch {
        /* ignore */
      }
    },
  };
}

/** 供测试注入内存 storage；默认用 localStorage */
export type PlaylistStorageFactory = () => StateStorage;

/** 一次性会话 / SSR / 单测用：建一个不碰 localStorage 的歌单 store */
export const NOOP_STORAGE: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

/**
 * 把外部注入的介质再包一层「不会抛」。
 * 必要性：zustand 的 persist 在 `set()` 里同步调用 `setItem`，介质一旦抛（配额、只读、
 * 被别的 tab 关掉）异常就会顺着业务动作冒到调用方——用户点一下「喜欢」就白屏。
 * 存档永远只是加速，绝不能反过来劫持动作，所以这里统一吞掉，内存态照旧可用。
 */
export function withSafeStorage(raw: StateStorage): StateStorage {
  return {
    getItem: (name) => {
      try {
        return raw.getItem(name);
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      try {
        raw.setItem(name, value);
      } catch {
        /* 落盘失败：静默，内存态仍然算数 */
      }
    },
    removeItem: (name) => {
      try {
        raw.removeItem(name);
      } catch {
        /* ignore */
      }
    },
  };
}

/* ==========================================================================
   初始态
   ========================================================================== */

export function createInitialPlaylistData(): PlaylistDataState {
  return {
    playlists: [],
    playlistTombstones: [],
    favorites: {},
    playStats: {},
    playSession: null,
    sync: sanitizeSyncState(null),
    auth: null,
  };
}

interface PersistedShape {
  playlists: UserPlaylist[];
  playlistTombstones: PlaylistTombstone[];
  favorites: Record<string, FavoriteMark>;
  playStats: Record<string, PlayStat>;
  playSession: PlaySession | null;
  sync: FavoritesSyncState;
  auth: AuthState | null;
}

function findPlaylist(list: UserPlaylist[], id: string): UserPlaylist | undefined {
  if (!isUserPlaylistId(id)) return undefined;
  return list.find((p) => p.id === id);
}

/** 去掉远端绑定，保留本地内容 */
function stripRemote(pl: UserPlaylist): UserPlaylist {
  const next: UserPlaylist = { id: pl.id, name: pl.name, keys: pl.keys, createdAt: pl.createdAt, updatedAt: pl.updatedAt };
  if (pl.art !== undefined) next.art = pl.art;
  return next;
}

/** 登记墓碑：同一 remoteId 覆盖旧墓碑，按删除时间倒序封顶 */
function pushPlaylistTombstone(list: PlaylistTombstone[], entry: PlaylistTombstone): PlaylistTombstone[] {
  const next = [entry, ...list.filter((t) => t.remoteId !== entry.remoteId)];
  return next.slice(0, MAX_PLAYLIST_TOMBSTONES);
}

/* ==========================================================================
   store
   ========================================================================== */

/**
 * 建一个歌单 store。
 * - 默认：localStorage + `soforge-music-playlists-v1` + v1 + partialize + migrate + 严格净化。
 * - `storage`：注入内存/自定义介质（多实例互不污染的用例靠它）。
 * - `storage: null` 或 `noPersist: true`：完全不落盘（SSR、一次性会话、单测）。
 */
export function createPlaylistStore(options: { storage?: StateStorage | null; noPersist?: boolean; initial?: Partial<PlaylistDataState> } = {}) {
  const storage: StateStorage =
    options.noPersist || options.storage === null
      ? NOOP_STORAGE
      : options.storage
        ? withSafeStorage(options.storage)
        : createSafeStorage();
  const fallback = { ...createInitialPlaylistData(), ...(options.initial ?? {}) };
  return create<PlaylistState>()(
    persist(
      (set, get) => ({
        ...fallback,

        resetLibrary: () => set({ ...createInitialPlaylistData() }),

        setAuth: (auth, opts) =>
          set((s) => {
            const at = nowMs(opts?.now);
            if (auth === 'member') {
              return { auth, sync: promoteSession(pruneTombstones(s.sync, at), { now: at, seedFor: opts?.seedFor }) };
            }
            if (auth === 'guest') return { auth, sync: demoteSession(s.sync, at) };
            return { auth: null };
          }),

        createPlaylist: (name, opts) => {
          const title = cleanPlaylistName(name);
          if (!title) return null;
          const s = get();
          if (s.playlists.length >= MAX_PLAYLISTS) return null;
          const now = nowMs(opts?.now);
          const id = newPlaylistId(now);
          const playlist: UserPlaylist = { id, name: title, keys: cleanKeys(opts?.keys ?? []), createdAt: now, updatedAt: now };
          if (typeof opts?.art === 'string' && opts.art) playlist.art = opts.art.slice(0, 512);
          set({ playlists: [...s.playlists, playlist] });
          return id;
        },

        renamePlaylist: (id, name, opts) => {
          const title = cleanPlaylistName(name);
          if (!title) return false;
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          set({
            playlists: s.playlists.map((p) => (p.id === id ? { ...p, name: title, updatedAt: nowMs(opts?.now) } : p)),
          });
          return true;
        },

        /** 只删自建歌单。系统单（含收藏）一律 false——数据结构上收藏与歌单本就是两张表，删不到 */
        deletePlaylist: (id, opts) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          const remoteId = positiveInt(pl.remoteId);
          if (remoteId !== null) {
            const entry: PlaylistTombstone = { remoteId, deletedAt: nowMs(opts?.now) };
            const ownerId = positiveInt(pl.remoteOwnerId);
            if (ownerId !== null) entry.ownerId = ownerId;
            set({
              playlists: s.playlists.filter((p) => p.id !== id),
              playlistTombstones: pushPlaylistTombstone(s.playlistTombstones, entry),
            });
            return true;
          }
          set({ playlists: s.playlists.filter((p) => p.id !== id) });
          return true;
        },

        setPlaylistRemote: (id, remote) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          if (remote === null) {
            if (pl.remoteId === undefined) return true;
            set({ playlists: s.playlists.map((p) => (p.id === id ? stripRemote(p) : p)) });
            return true;
          }
          const remoteId = positiveInt(remote.remoteId);
          if (remoteId === null) return false;
          const next: UserPlaylist = { ...stripRemote(pl), remoteId };
          const ownerId = positiveInt(remote.remoteOwnerId);
          if (ownerId !== null) next.remoteOwnerId = ownerId;
          const remoteName = cleanPlaylistName(remote.remoteName);
          if (remoteName) next.remoteName = remoteName;
          const remoteSig = cleanRemoteSig(remote.remoteKeysSig);
          if (remoteSig !== null) next.remoteKeysSig = remoteSig;
          const remoteUpdatedAt = cleanRemoteTimestamp(remote.remoteUpdatedAt);
          if (remoteUpdatedAt !== null) next.remoteUpdatedAt = remoteUpdatedAt;
          set({
            playlists: s.playlists.map((p) => {
              if (p.id === id) return next;
              /* 同一个远端 id 不能同时绑两张本地单：旧绑定的清掉 */
              return p.remoteId === remoteId ? stripRemote(p) : p;
            }),
          });
          return true;
        },

        markPlaylistSynced: (id, baseline) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl || positiveInt(pl.remoteId) === null) return false;
          const next: UserPlaylist = { ...pl };
          let changed = false;
          if (baseline.name !== undefined) {
            const name = cleanPlaylistName(baseline.name);
            if (!name) return false;
            next.remoteName = name;
            changed = true;
          }
          if (baseline.keysSig !== undefined) {
            const sig = cleanRemoteSig(baseline.keysSig);
            if (sig === null) return false;
            next.remoteKeysSig = sig;
            changed = true;
          }
          if (baseline.updatedAt !== undefined) {
            const updatedAt = cleanRemoteTimestamp(baseline.updatedAt);
            if (updatedAt !== null) {
              next.remoteUpdatedAt = updatedAt;
              changed = true;
            }
          }
          if (!changed) return false;
          set({ playlists: s.playlists.map((p) => (p.id === id ? next : p)) });
          return true;
        },

        applyPlaylistPull: (playlists, tombstones) => {
          set({
            playlists: sanitizePlaylists(playlists),
            playlistTombstones: sanitizePlaylistTombstones(tombstones),
          });
        },

        removePlaylistTombstone: (remoteId, ownerId) => {
          const rid = positiveInt(remoteId);
          if (rid === null) return false;
          const s = get();
          const next = s.playlistTombstones.filter((t) => !(t.remoteId === rid && (t.ownerId ?? 0) === (ownerId ?? 0)));
          if (next.length === s.playlistTombstones.length) return false;
          set({ playlistTombstones: next });
          return true;
        },

        addToPlaylist: (id, key, opts) => {
          const clean = cleanKey(key);
          if (!clean) return false;
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          if (pl.keys.includes(clean) || pl.keys.length >= MAX_KEYS_PER_PLAYLIST) return false;
          set({
            playlists: s.playlists.map((p) => (p.id === id ? { ...p, keys: [...p.keys, clean], updatedAt: nowMs(opts?.now) } : p)),
          });
          return true;
        },

        addManyToPlaylist: (id, keys, opts) => {
          const clean = keys.map(cleanKey).filter((k): k is string => !!k);
          if (!clean.length) return 0;
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return 0;
          const nextKeys = [...pl.keys];
          let added = 0;
          for (const k of clean) {
            if (nextKeys.includes(k)) continue;
            if (nextKeys.length >= MAX_KEYS_PER_PLAYLIST) break;
            nextKeys.push(k);
            added += 1;
          }
          if (!added) return 0;
          set({ playlists: s.playlists.map((p) => (p.id === id ? { ...p, keys: nextKeys, updatedAt: nowMs(opts?.now) } : p)) });
          return added;
        },

        removeFromPlaylist: (id, key, opts) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          const idx = pl.keys.indexOf(key);
          if (idx < 0) return false;
          const keys = [...pl.keys.slice(0, idx), ...pl.keys.slice(idx + 1)];
          set({ playlists: s.playlists.map((p) => (p.id === id ? { ...p, keys, updatedAt: nowMs(opts?.now) } : p)) });
          return true;
        },

        togglePlaylistKey: (id, key, opts) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          if (pl.keys.includes(key)) {
            get().removeFromPlaylist(id, key, opts);
            return false;
          }
          return get().addToPlaylist(id, key, opts);
        },

        movePlaylistKey: (id, from, to, opts) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          const n = pl.keys.length;
          if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= n || to < 0 || to >= n || from === to) return false;
          const keys = [...pl.keys];
          const [moved] = keys.splice(from, 1);
          keys.splice(to, 0, moved);
          set({ playlists: s.playlists.map((p) => (p.id === id ? { ...p, keys, updatedAt: nowMs(opts?.now) } : p)) });
          return true;
        },

        setPlaylistKeys: (id, keys, opts) => {
          const s = get();
          const pl = findPlaylist(s.playlists, id);
          if (!pl) return false;
          const next = cleanKeys(keys);
          /* 允许减少（删除）与换序，但一次替换塞进比原表还多的 key 只会是越权/坏输入 */
          if (next.length > Math.max(pl.keys.length, MAX_KEYS_PER_PLAYLIST)) return false;
          set({ playlists: s.playlists.map((p) => (p.id === id ? { ...p, keys: next, updatedAt: nowMs(opts?.now) } : p)) });
          return true;
        },

        clearPlaylistKeys: (id, opts) => {
          const s = get();
          if (!findPlaylist(s.playlists, id)) return false;
          set({ playlists: s.playlists.map((p) => (p.id === id ? { ...p, keys: [], updatedAt: nowMs(opts?.now) } : p)) });
          return true;
        },

        addKeyToPlaylists: (ids, key, opts) => {
          let n = 0;
          for (const id of ids) if (get().addToPlaylist(id, key, opts)) n += 1;
          return n;
        },

        /**
         * 收藏：本地写入立即生效（乐观），远端只进队列。
         * 没有票 / key 没有音源身份都会得到 `local-only`，两者都不算失败。
         */
        setFavorite: (key, on, opts) => {
          const clean = cleanKey(key);
          const now = nowMs(opts?.now);
          if (!clean) {
            return { liked: false, phase: 'local-only' as SyncPhase, syncable: false };
          }
          const s = get();
          const auth: AuthState = s.auth ?? 'unknown';
          const wasLiked = !!s.favorites[clean];
          const favorites = { ...s.favorites };
          let sync = s.sync;
          if (on) {
            if (!wasLiked && Object.keys(favorites).length >= MAX_FAVORITES) {
              return { liked: false, phase: favoritePhaseOf(s, clean) ?? 'local-only', syncable: false };
            }
            favorites[clean] = { addedAt: wasLiked ? s.favorites[clean].addedAt : now };
            sync = wantPresent(sync, clean, { now, auth, seed: opts?.seed, rowId: opts?.rowId });
          } else {
            delete favorites[clean];
            sync = wantAbsent(sync, clean, { now, auth, seed: opts?.seed, rowId: opts?.rowId });
          }
          set({ favorites, sync });
          return {
            liked: on,
            phase: sync.entries[clean]?.phase ?? 'local-only',
            syncable: clean.includes(':'),
          };
        },

        toggleFavorite: (key, opts) => {
          const clean = cleanKey(key);
          if (!clean) return { liked: false, phase: 'local-only' as SyncPhase, syncable: false };
          return get().setFavorite(clean, !get().favorites[clean], opts);
        },

        clearFavorites: (opts) => {
          const now = nowMs(opts?.now);
          const s = get();
          const auth: AuthState = s.auth ?? 'unknown';
          let sync = s.sync;
          for (const key of Object.keys(s.favorites)) sync = wantAbsent(sync, key, { now, auth });
          set({ favorites: {}, sync });
        },

        registerPlay: (key, atMs, opts) => {
          const clean = cleanKey(key);
          if (!clean) return { counted: false, reason: opts?.reason ?? 'start', count: 0 };
          const at = nowMs(atMs);
          const s = get();
          const decision = decidePlay(s.playSession, clean, at, opts ?? {});
          if (!decision.counted) {
            set({ playSession: decision.session });
            return { counted: false, reason: decision.reason, count: s.playStats[clean]?.count ?? 0 };
          }
          set({ playSession: decision.session, playStats: bumpPlayStat(s.playStats, clean, at) });
          return { counted: true, reason: decision.reason, count: get().playStats[clean].count };
        },

        closePlaySession: () => set({ playSession: null }),

        clearPlayStats: (key) => {
          const s = get();
          if (key === undefined) {
            set({ playStats: {}, playSession: null });
            return;
          }
          if (!s.playStats[key]) return;
          const playStats = { ...s.playStats };
          delete playStats[key];
          set({ playStats });
        },

        syncFavorites: async (opts) => {
          const s = get();
          const gateway = opts?.gateway;
          const empty: FlushResult = { ok: false, synced: [], failed: [], rateLimited: [], parked: [], authRevoked: false, remaining: pendingCount(s.sync) };
          if (!gateway) return { ...empty, reason: 'no-gateway' };
          if (s.auth !== 'member') return { ...empty, reason: 'no-ticket' };
          const result = await drainSyncQueue(s.sync, gateway, { now: opts?.now, auth: 'member', limit: opts?.limit });
          /* 掉票就把票清成 guest：下一次 setAuth('member') 会把排队项重新 promote，动作不丢 */
          set(result.authRevoked ? { sync: result.state, auth: 'guest' } : { sync: result.state });
          return {
            ok: !result.authRevoked,
            synced: result.synced,
            failed: result.failed,
            rateLimited: result.rateLimited,
            parked: result.parked,
            authRevoked: result.authRevoked,
            remaining: pendingCount(result.state),
          };
        },

        /**
         * 首次对齐：拉远端列表 → 并集 + 墓碑合并 → 立即补跑一轮队列。
         * `remote` 可以直接注入（测试或上层已有列表时跳过 gateway.list）。
         */
        reconcileFavorites: async (opts) => {
          const s = get();
          const empty: ReconcileResult = { ok: false, added: [], queued: [], tombstoned: [], remoteCount: 0 };
          if (s.auth !== 'member') return { ...empty, reason: 'no-ticket' };
          const gateway = opts.gateway ?? createUnavailableGateway();
          let remote = opts.remote;
          if (!remote) {
            try {
              remote = await gateway.list();
            } catch (err) {
              const info = classifySyncError(err);
              if (info.kind === 'unauthorized' || info.kind === 'forbidden') {
                set({ auth: 'guest', sync: demoteSession(s.sync, nowMs(opts.now)) });
              }
              return { ...empty, reason: 'failed', error: info };
            }
          }
          const now = nowMs(opts.now);
          const localKeys = Object.keys(s.favorites);
          const plan = planReconcile(s.sync, { remote: Array.isArray(remote) ? remote : [], localKeys, auth: 'member', now, seedFor: opts.seedFor });
          const favorites = { ...s.favorites };
          for (const key of plan.addLocal) {
            if (favorites[key]) continue;
            if (Object.keys(favorites).length >= MAX_FAVORITES) break;
            favorites[key] = { addedAt: now };
          }
          set({ favorites, sync: plan.state });
          const drained = await get().syncFavorites({ gateway, now, limit: dueEntries(plan.state, { now, auth: 'member' }).length });
          return {
            ok: drained.ok,
            added: plan.addLocal,
            queued: plan.queued,
            tombstoned: plan.tombstoned,
            remoteCount: Array.isArray(remote) ? remote.length : 0,
            ...(drained.reason ? {} : {}),
          };
        },

        retrySyncNow: (key, opts) => {
          const s = get();
          const now = nowMs(opts?.now);
          const next = retryQueueNow(s.sync, key, { now, auth: s.auth ?? 'member' });
          const woke = Object.keys(next.entries).filter((k) => next.entries[k].phase === 'pending' && s.sync.entries[k]?.phase !== 'pending').length;
          set({ sync: next });
          return woke;
        },
      }),
      {
        name: PLAYLIST_STORAGE_KEY,
        version: PLAYLIST_PERSIST_VERSION,
        migrate: (state, version) => (migratePlaylistState(state, version) ?? {}) as Partial<PlaylistState>,
        storage: createJSONStorage(() => storage),
        /* 只落数据，不落函数 */
        partialize: (s): PersistedShape => ({
          playlists: s.playlists,
          playlistTombstones: s.playlistTombstones,
          favorites: s.favorites,
          playStats: s.playStats,
          playSession: s.playSession,
          sync: s.sync,
          auth: s.auth,
        }),
        merge: (persisted, current) => {
          /* 存档里的任何坏形状都在这一层挡掉：坏数据 = 丢那一格，绝不是 store 崩 */
          const cleaned = sanitizePlaylistState((persisted as { state?: unknown } | null)?.state ?? persisted, current);
          return { ...current, ...cleaned };
        },
      },
    ),
  );
}

export const usePlaylistStore = createPlaylistStore();

/** 给上层的便捷读取：不 subscribe 也能拿当前派生结果 */
export function librarySnapshot<T extends CatalogItem>(catalog: readonly T[], now?: number) {
  const state = usePlaylistStore.getState();
  return {
    cards: playlistCards(state, catalog, { now }),
    favorites: favoriteKeys(state.favorites),
    frequent: frequentRows(state.playStats, nowMs(now)),
    pending: pendingCount(state.sync),
  };
}

export type { AuthState, FavoriteSeed, FavoritesGateway, FavoritesSyncState, SyncPhase, SyncError };
