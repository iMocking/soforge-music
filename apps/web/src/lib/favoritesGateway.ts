/**
 * 收藏的**接线层**：把 `lib/favoritesSync.ts` 的抽象接口（`FavoritesGateway` / `FavoriteSeed`）
 * 嫁接到 `lib/api.ts` 的真实端点上，并给 UI 提供唯一一套「取 seed / 探票 / 装配 gateway」的入口。
 *
 * 为什么要有这一层，而不是让 playlistStore 直接 import api.ts：
 * - **形状不一样**。状态机只认 `{ id, key }` 与 `FavoriteSeed{source,id,title,artist,album,duration}`；
 *   `api.ts` 发的是整条 `music.Track` JSON（`musicTrackBody`），收的是落库行 `ApiTrackRow`
 *   （字段名是 `externalId` / `artworkUrl`）。换算只在这里发生一次。
 * - **seed 字段不全**。远端行只有 `source` + `externalId` 时拼不出好看的后端行，而
 *   `FavoriteSeed` 结构上就装不下 artwork / bitrateKbps / previewOnly / detailUrl
 *   （`favoritesSync.ts` 不归本轮改）。所以这里维护一份 `source:id → ApiTrack` 的**元数据登记簿**：
 *   `favoriteSeedOf()` 与 `registerFavoriteTracks()` 顺手填充，`add()` 命中就发整条、
 *   没命中就按 seed 现拼一份最小合法体（宁可少字段，也不能不发）。登记簿是内存态、有容量上限，
 *   不落盘——`loadCatalog()` 每轮都会把它重新灌满。
 * - **掉票必须可判定**。`list()` 对 401/403 **原样抛 `ApiError`**：`classifySyncError()` 是鸭子类型，
 *   认 `status`/`code`，会把它们收成 `unauthorized`/`forbidden`，`reconcileFavorites` 随即把会话
 *   降成 guest 并让排队项退回 local-only。要是这里替用户「兜底成空列表」，
 *   `planReconcile` 会把 401 当成「云端收藏为空」——那是把用户的收藏判成没了，不是降级。
 *
 * 后端缺席（`127.0.0.1:9000` 没起）时 `request()` 抛 `ApiError(0,'unreachable')` →
 * 分类成 offline → 只写本地状态，不打扰播放，也不弹错。
 */
import type { Track } from '../data/music';
import {
  addFavorite,
  ApiError,
  getToken,
  listFavorites,
  removeFavorite,
  rowKey,
  rowToApiTrack,
  trackKey,
  type ApiTrack,
} from './api';
import { splitKey, type AuthState, type FavoriteRemoteRow, type FavoriteSeed, type FavoritesGateway } from './favoritesSync';
import { remoteOf } from './trackBridge';

/** 对齐一次最多拉多少行：后端 `listFavorites` 自己会夹到 200，和 `MAX_FAVORITES` 同量级 */
export const FAVORITES_LIST_LIMIT = 200;
/** 元数据登记簿容量：一轮 /trending 最多 200 条，留两倍余量 */
export const FAVORITE_META_CAP = 400;

/* ==========================================================================
   元数据登记簿（内存态）
   ========================================================================== */

const metaRegistry = new Map<string, ApiTrack>();

/** 一次性播种/收藏上传都靠它；无远端身份（本地演示曲目）直接忽略 */
export function rememberFavoriteApi(track: Track | ApiTrack | null | undefined): void {
  const api = normalizeApi(track);
  if (!api) return;
  const key = trackKey(api);
  if (!splitKey(key)) return;
  /* Map 的插入序当 FIFO：命中就重新插到队尾，超容量从最老的开始丢 */
  if (metaRegistry.has(key)) metaRegistry.delete(key);
  metaRegistry.set(key, api);
  while (metaRegistry.size > FAVORITE_META_CAP) {
    const oldest = metaRegistry.keys().next();
    if (oldest.done) break;
    metaRegistry.delete(oldest.value);
  }
}

/** 整张曲库登记一遍（`loadCatalog()` 落地后调用，之后上传收藏就带得出完整字段） */
export function registerFavoriteTracks(tracks: readonly Track[]): void {
  for (const t of tracks) rememberFavoriteApi(t);
}

/** 清空登记簿（单测之间互不污染） */
export function resetFavoriteMeta(): void {
  metaRegistry.clear();
}

/** 读出已登记的整条 JSON（无登记回 undefined）；给「同步详情」之类的展示与单测用 */
export function favoriteApiOf(key: string): ApiTrack | undefined {
  const clean = typeof key === 'string' ? key.trim() : '';
  return clean ? metaRegistry.get(clean) : undefined;
}

/** `Track`（可能带 `remote.api`）或裸 `ApiTrack` → 能发给后端的那条 JSON */
function normalizeApi(input: Track | ApiTrack | null | undefined): ApiTrack | null {
  if (!input || typeof input !== 'object') return null;
  const meta = remoteOf(input as Track);
  if (meta?.api) return meta.api;
  const raw = input as Partial<ApiTrack>;
  const source = typeof raw.source === 'string' ? raw.source.trim() : '';
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  /* 裸 Track（本地演示曲目）没有 source，硬登记会造出一个必然 400 的假身份 */
  if (!source || !id) return null;
  return {
    source,
    id,
    title: typeof raw.title === 'string' ? raw.title : '',
    artist: typeof raw.artist === 'string' ? raw.artist : '',
    duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? Math.max(0, Math.round(raw.duration)) : 0,
    previewOnly: raw.previewOnly === true,
    lossless: raw.lossless === true,
    ...(typeof raw.album === 'string' && raw.album ? { album: raw.album } : {}),
    ...(typeof raw.artwork === 'string' && raw.artwork ? { artwork: raw.artwork } : {}),
    ...(typeof raw.license === 'string' && raw.license ? { license: raw.license } : {}),
    ...(typeof raw.attribution === 'string' && raw.attribution ? { attribution: raw.attribution } : {}),
    ...(typeof raw.bitrateKbps === 'number' && raw.bitrateKbps > 0 ? { bitrateKbps: Math.round(raw.bitrateKbps) } : {}),
    ...(typeof raw.detailUrl === 'string' && raw.detailUrl ? { detailUrl: raw.detailUrl } : {}),
  };
}

/* ==========================================================================
   seed：Track → 状态机要的收藏载荷
   ========================================================================== */

/**
 * 一条曲目能给出什么样的收藏 seed。
 *
 * - 远端曲目（`track.id === source:id`）：给出带身份的 seed，顺带把整条 `remote.api` 记进登记簿，
 *   于是 `add()` 发出去的是完整 JSON 而不是光秃秃两件套。
 * - **本地演示曲目（`t1..t8`，裸 key）返回 `undefined`**——这正是「裸 key 永不出队」的落点：
 *   收藏照记（本机可见、红心照样亮），但它没有远端身份，状态机把它钉在 local-only，
 *   一次请求都不会发。
 * - 手工造出来的、id 带冒号却没有 `remote` 元数据的曲目（单测与二次映射场景）：
 *   从 key 反解出 source/id，够 `addFavorite` 的本地守卫用。
 */
export function favoriteSeedOf(track: Track | null | undefined): FavoriteSeed | undefined {
  const key = typeof track?.id === 'string' ? track.id.trim() : '';
  const parts = splitKey(key);
  if (!parts) return undefined;
  const api = normalizeApi(track);
  if (api) rememberFavoriteApi(api);
  const seed: FavoriteSeed = { source: parts.source, id: parts.id };
  const title = cleanText(api?.title) || cleanText(track?.title);
  const artist = cleanText(api?.artist) || cleanText(track?.artist);
  const album = cleanText(api?.album) || cleanText(track?.album);
  const duration = pickDuration(api?.duration) ?? pickDuration(track?.dur);
  if (title) seed.title = title;
  if (artist) seed.artist = artist;
  if (album) seed.album = album;
  if (duration) seed.duration = duration;
  return seed;
}

function cleanText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function pickDuration(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

/**
 * 按 key 反查 seed 的工厂，喂给 `setAuth({ seedFor })` / `reconcileFavorites({ seedFor })`。
 * 查不到曲目时退化到登记簿；两处都没有就返回 undefined ⇒ 该 key 留在 local-only（诚实，不是失败）。
 */
export function seedForCatalog(catalog: readonly Track[]): (key: string) => FavoriteSeed | undefined {
  const index = new Map<string, Track>();
  for (const t of catalog) {
    const k = cleanText(t?.id);
    if (k && !index.has(k)) index.set(k, t);
  }
  return (key: string) => {
    const clean = cleanText(key);
    const hit = index.get(clean);
    if (hit) return favoriteSeedOf(hit);
    const api = metaRegistry.get(clean);
    return api ? seedOfApi(api) : undefined;
  };
}

function seedOfApi(api: ApiTrack): FavoriteSeed | undefined {
  const parts = splitKey(trackKey(api));
  if (!parts) return undefined;
  const seed: FavoriteSeed = { source: parts.source, id: parts.id };
  const title = cleanText(api.title);
  const artist = cleanText(api.artist);
  const album = cleanText(api.album);
  const duration = pickDuration(api.duration);
  if (title) seed.title = title;
  if (artist) seed.artist = artist;
  if (album) seed.album = album;
  if (duration) seed.duration = duration;
  return seed;
}

/* ==========================================================================
   票
   ========================================================================== */

/**
 * 现在到底有没有票。`unknown` 留给「还没探过」的初始态（playlistStore 里 `auth: null` 那一格），
 * 本函数已经真的读了 token，所以只回 `member` / `guest`。
 * 注意它只看本地有没有 token，不验证有效性——有效性由第一个 401 来教（`reconcileFavorites`
 * 会把它降级成 guest），省一次「探票」请求。
 */
export function authStateOf(): AuthState {
  try {
    return getToken() ? 'member' : 'guest';
  } catch {
    return 'guest';
  }
}

/* ==========================================================================
   gateway
   ========================================================================== */

/** seed → 可发的整条 JSON：优先登记簿，没命中就现拼一份合法最小体 */
function apiTrackForSeed(seed: FavoriteSeed): ApiTrack {
  const hit = metaRegistry.get(`${seed.source}:${seed.id}`);
  if (hit) return hit;
  const api: ApiTrack = {
    source: seed.source,
    id: seed.id,
    title: cleanText(seed.title) || `${seed.source}:${seed.id}`,
    artist: cleanText(seed.artist),
    duration: pickDuration(seed.duration) ?? 0,
    previewOnly: false,
    lossless: false,
  };
  const album = cleanText(seed.album);
  if (album) api.album = album;
  return api;
}

/**
 * 装到 `reconcileFavorites({ gateway })` / `syncFavorites({ gateway })` 上的实现。
 * 三个方法都**不吞异常**——失败分类、退避、掉票判定是状态机的职责，这里翻译一次就丢一层信息。
 */
export function favoritesGateway(): FavoritesGateway {
  return {
    /** 游客/掉票：401/403 的 `ApiError` 原样抛出，让上层认成「掉票」而不是「云端没收藏」 */
    async list(): Promise<FavoriteRemoteRow[]> {
      const rows = await listFavorites(FAVORITES_LIST_LIMIT);
      const out: FavoriteRemoteRow[] = [];
      const seen = new Set<string>();
      for (const row of Array.isArray(rows) ? rows : []) {
        const id = typeof row?.id === 'number' && Number.isInteger(row.id) && row.id > 0 ? row.id : 0;
        const key = rowKey(row);
        if (!(id > 0)) continue;
        /* 没有冒号就不是远端身份；重复行（服务端 upsert 竞态）只留第一条 */
        if (!splitKey(key) || seen.has(key)) continue;
        seen.add(key);
        out.push({ id, key });
        /* 云端行自带标题/封面/时长，顺手登记进元数据簿：这样「只在云端有」的收藏，
           即便还没 loadCatalog（或那首已经不在当前曲库里），也能拿到完整 seed 而不是空壳。
           登记失败不影响对齐流程，所以 normalizeApi 返回 null 时什么都不做。 */
        const api = normalizeApi(rowToApiTrack(row));
        if (api) rememberFavoriteApi(api);
      }
      return out;
    },

    /** 成功回服务端 upsert 出来的数字行 id；后端没给就回 0（删除时会走 list 回填） */
    async add(seed: FavoriteSeed): Promise<number> {
      const parts = splitKey(`${seed?.source ?? ''}:${seed?.id ?? ''}`);
      if (!parts) {
        /* 裸 key 一旦漏到这里，打过去必然 400：本地先挡，抛的形状和 api.ts 一致 */
        throw new ApiError(400, 'bad_request', 'source 与 id 不能为空');
      }
      const saved = await addFavorite(apiTrackForSeed({ ...seed, source: parts.source, id: parts.id }));
      const id = typeof saved?.id === 'number' && Number.isInteger(saved.id) && saved.id > 0 ? saved.id : 0;
      if (saved && id > 0) {
        /* 服务端回来的行字段比请求更全（比如补了 artworkUrl），用它覆盖登记簿 */
        metaRegistry.set(`${parts.source}:${parts.id}`, normalizeApi(fromRow(saved)) ?? apiTrackForSeed(seed));
      }
      return id;
    },

    /** 只认数字行 id；404 由 `drainSyncQueue` 当幂等成功消化，这里不翻译 */
    async remove(rowId: number): Promise<void> {
      await removeFavorite(rowId);
    },
  };
}

/** `ApiTrackRow` → `ApiTrack` 的兜底换算（api.ts 导出同名实现，这里只做形状防御） */
function fromRow(row: ApiTrackRowLike): ApiTrack {
  return {
    source: row.source,
    id: row.externalId,
    title: row.title,
    artist: row.artist,
    duration: row.duration,
    previewOnly: row.previewOnly === true,
    lossless: row.lossless === true,
    ...(row.album ? { album: row.album } : {}),
    ...(row.artworkUrl ? { artwork: row.artworkUrl } : {}),
    ...(row.license ? { license: row.license } : {}),
    ...(row.attribution ? { attribution: row.attribution } : {}),
    ...(row.bitrateKbps && row.bitrateKbps > 0 ? { bitrateKbps: row.bitrateKbps } : {}),
    ...(row.sourceUrl ? { detailUrl: row.sourceUrl } : {}),
  };
}

/** 只声明用得到的字段，免得 api.ts 加列就把本文件逼着改 */
interface ApiTrackRowLike {
  source: string;
  externalId: string;
  title: string;
  artist: string;
  duration: number;
  previewOnly: boolean;
  lossless: boolean;
  album?: string;
  artworkUrl?: string;
  license?: string;
  attribution?: string;
  bitrateKbps?: number;
  sourceUrl?: string;
}
