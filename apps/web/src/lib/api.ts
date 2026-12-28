/**
 * 后端音源服务的客户端。
 *
 * 只走同源相对路径：apps/web 的 vite dev 代理把 /api 转到 config 的 app.apiport，
 * 生产环境由同一个域名反代，所以这里不出现任何端口或域名，也无需 CORS 配置。
 */

export const API_BASE = '/api/v1';

const TOKEN_KEY = 'soforge.token';

/** 与 internal/music/provider.go 的 Track JSON tag 一一对应。 */
export interface ApiTrack {
  source: string;
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  artwork?: string;
  license?: string;
  attribution?: string;
  previewOnly: boolean;
  bitrateKbps?: number;
  lossless: boolean;
  detailUrl?: string;
}

export class ApiError extends Error {
  readonly status: number;
  /** 后端 response.go 的 codeFor()：bad_request / unauthenticated / forbidden / ... */
  readonly code: string;
  /**
   * 429/503 响应头 `Retry-After` 换算出的等待毫秒（`internal/server/helpers.go:76` 只在限流时写这个头）。
   * 没有该头、或不是限流 ⇒ null。桥接层 `trackBridge.readRetryAfter` 认的就是这个字段名，
   * 所以它一挂上，`classifyFailure().copy` 与 `backoffMsOf()` 立刻改用服务端口径而不必改桥接层。
   */
  readonly retryAfterMs: number | null;

  constructor(status: number, code: string, message: string, retryAfterMs: number | null = null) {
    super(message || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** 后端连不上（vite 代理到了但服务没起、或代理本身解析失败）时的统一形态。 */
export function isUnreachable(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'unreachable';
}

/** 失败形态收敛成一句人话，交给界面直接显示。 */
export function describeApiError(err: unknown): string {
  if (err instanceof ApiError) return err.message || `请求失败（HTTP ${err.status}）`;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setToken(value: string): void {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 隐私模式下 localStorage 会抛，登录态降级为内存内即可，不该打断播放 */
  }
}

export function clearToken(): void {
  setToken('');
}

/* 已认证请求收到 401 时通知会话层：任何接口先撞上过期票都能统一清票/降级，
   不必让每个调用点各写一遍。公开端点匿名重试后的 401 不触发（游客本来就没票）。 */
type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  for (const listener of [...unauthorizedListeners]) {
    try {
      listener();
    } catch {
      /* 通知失败不能盖住原本的 ApiError */
    }
  }
}

/**
 * 取流地址。交给 <audio> / audioEngine.loadTrack 直接用：
 * 后端按出口不同会回 302（自家桶预签名 / 上游直连）或 200（代理中转），浏览器自己跟随。
 */
export function streamUrl(t: Pick<ApiTrack, 'source' | 'id'>): string {
  return `${API_BASE}/tracks/${encodeURIComponent(t.id)}/stream?source=${encodeURIComponent(t.source)}`;
}

/** 远端曲目的本地唯一键；引擎用它做「同曲重复装载 no-op」判定。 */
export function trackKey(t: Pick<ApiTrack, 'source' | 'id'>): string {
  return `${t.source}:${t.id}`;
}

/* ==========================================================================
   Retry-After（从 lib/trackBridge.ts 上移到这里：只有 request() 摸得到响应头）
   桥接层保留同名再导出，既有调用点与用例不受影响。
   ========================================================================== */

/**
 * `Retry-After` 的解析：支持 delta-seconds 与 HTTP-date 两种形态（RFC 9110 §10.2.3）。
 * 解析不出来一律 null，交给调用方按分钟窗兜底（见 trackBridge.RATE_LIMIT_BACKOFF_MS）。
 */
export function parseRetryAfter(raw?: string | null, now: number = Date.now()): number | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at - now);
}

/** Headers、普通对象或整个 Response 都吃 */
export type HeaderLike = Headers | Response | Record<string, string | undefined> | null | undefined;

export function retryAfterFromHeaders(headers: HeaderLike, now: number = Date.now()): number | null {
  if (!headers) return null;
  const asResponse = headers as { headers?: Headers };
  const bag: unknown =
    asResponse.headers && typeof asResponse.headers.get === 'function' ? asResponse.headers : headers;
  const record = bag as { get?: (name: string) => string | null };
  if (typeof record.get === 'function') return parseRetryAfter(record.get('Retry-After'), now);
  const plain = bag as Record<string, string | undefined>;
  return parseRetryAfter(plain['Retry-After'] ?? plain['retry-after'] ?? null, now);
}

interface RequestOptions extends RequestInit {
  /** casbin 里 guest 也允许的端点：带废票时被 401 挡住要能匿名重试。 */
  public?: boolean;
}

async function parse(res: Response): Promise<{ data?: unknown; error?: string; code?: string }> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as { data?: unknown; error?: string; code?: string };
  } catch {
    // 代理把请求打到前端自己身上时会回 HTML，别让它伪装成成功响应。
    return { error: text.slice(0, 160), code: res.ok ? 'bad_json' : '' };
  }
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { public: isPublic, headers, ...rest } = options;

  const send = (token: string) => {
    const h = new Headers(headers);
    h.set('Accept', 'application/json');
    if (token) h.set('Authorization', `Bearer ${token}`);
    return fetch(API_BASE + path, { ...rest, headers: h });
  };

  let res: Response;
  try {
    res = await send(getToken());
  } catch (err) {
    throw new ApiError(0, 'unreachable', `连不上音源服务：${(err as Error).message}`);
  }

  // 过期票会在 casbin 判定之前就被 identify 拦成 401（middleware.go:120），
  // 于是「手里有废票的访客」反而不如「不带票的访客」。公开端点清掉票再匿名走一次。
  if (res.status === 401 && isPublic && getToken()) {
    clearToken();
    try {
      res = await send('');
    } catch (err) {
      throw new ApiError(0, 'unreachable', `连不上音源服务：${(err as Error).message}`);
    }
  }

  const body = await parse(res);
  if (!res.ok) {
    if (res.status === 401 && !isPublic) notifyUnauthorized();
    // 后端自己回的 5xx 一定带 error 文案（response.go 的信封）；空 body 的 500 只有
    // 「同源代理连不上后端」这一种来源，直说 HTTP 500 只会让人去查错地方。
    const viaProxy = res.status >= 500 && !body.error && !body.code;
    throw new ApiError(
      res.status,
      body.code || (viaProxy ? 'proxy_unreachable' : 'internal_error'),
      body.error ||
        (viaProxy ? '连不上音源服务：dev 代理按 config 的 app.apiport 转发，确认后端已启动' : `HTTP ${res.status}`),
      retryAfterFromHeaders(res.headers),
    );
  }
  // 2xx 却解不出 JSON：代理把 /api 指到了前端自己身上，回的是 index.html。
  // 不拦的话它会以「成功但空曲库」的面目出现，比报错更难查。
  if (body.code === 'bad_json') {
    throw new ApiError(res.status, 'bad_json', body.error || '响应不是合法 JSON');
  }
  return body.data as T;
}

export async function fetchTrending(limit = 24, genre = ''): Promise<ApiTrack[]> {
  const q = new URLSearchParams({ limit: String(limit) });
  if (genre) q.set('genre', genre);
  const data = await request<{ tracks?: ApiTrack[] }>(`/trending?${q.toString()}`, { public: true });
  return data?.tracks ?? [];
}

export async function searchTracks(query: string, limit = 20): Promise<ApiTrack[]> {
  const q = new URLSearchParams({ q: query, limit: String(limit) });
  const data = await request<{ tracks?: ApiTrack[] }>(`/search?${q.toString()}`, { public: true });
  return data?.tracks ?? [];
}

/* ==========================================================================
   歌词：GET /api/v1/tracks/:id/lyrics?title=&artist=&album=&duration=
   --------------------------------------------------------------------------
   `handlers_music.go:80-106` 只认查询参数，`:id` 仅用于路由与日志；`title` 缺失是 400
   （不是「没词」），上游未命中与「没启用歌词源」都被收敛成 404 `not_found`——
   按后端注释「前端只需要『这首没歌词』一种处理」，这里把 404 翻成 `null`，
   其余失败（离线 / 限流 / 5xx）继续抛 ApiError，让上层能把「这首没词」和「请求失败」分开说。
   ========================================================================== */

/** `internal/music/provider.go:50` 的 Lyrics JSON */
export interface ApiLyrics {
  source?: string;
  track?: string;
  artist?: string;
  album?: string;
  syncedLyrics?: string;
  plainLyrics?: string;
  duration?: number;
}

/** 取歌词只需要标题 + 那几样可选线索（ApiTrack 直接可用） */
export type LyricsRef = Pick<ApiTrack, 'id'> & Partial<ApiTrack>;

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function posInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** 歌词查询串：缺席字段不进 URL（后端对空串与缺失一视同仁，但少一个参数少一分歧义） */
export function lyricsParams(ref: LyricsRef): URLSearchParams {
  const q = new URLSearchParams();
  const title = str(ref.title);
  if (title) q.set('title', title);
  const artist = str(ref.artist);
  if (artist) q.set('artist', artist);
  const album = str(ref.album);
  if (album) q.set('album', album);
  const dur = posInt(ref.duration);
  if (dur > 0) q.set('duration', String(dur));
  return q;
}

/** 歌词取数地址（从 trackBridge 上移，桥接层原样再导出，行为与旧实现逐字符一致） */
export function lyricsUrl(ref: LyricsRef): string {
  const query = lyricsParams(ref).toString();
  return `${API_BASE}/tracks/${encodeURIComponent(str(ref.id))}/lyrics${query ? `?${query}` : ''}`;
}

/** 404 `not_found`：这首没词（后端把「未命中」和「未启用歌词源」都算进这一类） */
export function isLyricsMiss(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.code === 'not_found';
}

/**
 * 取一条曲目的歌词。
 * 返回 `null` ⇒ 后端明确说「这首没词」；抛 `ApiError` ⇒ 请求本身失败（离线 / 限流 / 5xx）。
 * `title` 缺失时不发请求，直接抛 400 `bad_request`（后端 `handlers_music.go:91` 同一条款），
 * 免得把一个必然失败的请求记成「后端没起」。
 */
export async function fetchLyrics(
  ref: LyricsRef,
  opts: { signal?: AbortSignal } = {},
): Promise<ApiLyrics | null> {
  const id = str(ref.id);
  if (!str(ref.title)) {
    throw new ApiError(400, 'bad_request', '歌词检索需要 title');
  }
  const query = lyricsParams(ref).toString();
  try {
    const data = await request<ApiLyrics>(
      `/tracks/${encodeURIComponent(id)}/lyrics${query ? `?${query}` : ''}`,
      { public: true, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
    return data ?? {};
  } catch (err) {
    /* 「这首没词」是一次成功的查询结论，不是失败：翻成 null 让调用方能直接显示空态。
       其它错误（离线 / 429 / 5xx）继续抛，否则断网会被误报成「这首歌没有歌词」。 */
    if (isLyricsMiss(err)) return null;
    throw err;
  }
}

/* ==========================================================================
   收藏：/api/v1/library/favorites（rbac.go:44-46 只发给 listener 角色 ⇒ 游客一律 401）
   --------------------------------------------------------------------------
   写的是整条 `music.Track` JSON（= 本文件的 ApiTrack），不是本地 Track 的展示形状：
   服务端 `addFavorite` 先 ShouldBindJSON 到 music.Track，再 `toRow()` upsert 出
   **数字行 id**（store/models.go:22 的 `json:"id"`），并在 `{data: saved}` 里回它。
   取消收藏要用的正是那个数字 id，不是 `source:id`：所以 listFavorites 的产物是
   store.Track 行（字段名是 externalId / artworkUrl / sourceUrl），与 ApiTrack 不同形，
   这里用 rowToApiTrack 显式换算，别让调用方以为两边同一个形状。
   ========================================================================== */

/** `internal/store/models.go:22` 的落库行（数字主键） */
export interface ApiTrackRow {
  id: number;
  source: string;
  externalId: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  artworkUrl?: string;
  license?: string;
  attribution?: string;
  sourceUrl?: string;
  objectKey?: string;
  previewOnly: boolean;
  bitrateKbps?: number;
  lossless: boolean;
  playCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export const FAVORITES_PATH = '/library/favorites';

/** 行 → ApiTrack：本地数字 id 丢掉，流地址与去重键都只认 `source + externalId` */
export function rowToApiTrack(row: ApiTrackRow): ApiTrack {
  const r = row && typeof row === 'object' ? row : ({} as ApiTrackRow);
  return {
    source: str(r.source),
    id: str(r.externalId),
    title: str(r.title),
    artist: str(r.artist),
    ...(str(r.album) ? { album: str(r.album) } : {}),
    duration: posInt(r.duration),
    ...(str(r.artworkUrl) ? { artwork: str(r.artworkUrl) } : {}),
    ...(str(r.license) ? { license: str(r.license) } : {}),
    ...(str(r.attribution) ? { attribution: str(r.attribution) } : {}),
    previewOnly: r.previewOnly === true,
    ...(posInt(r.bitrateKbps) > 0 ? { bitrateKbps: posInt(r.bitrateKbps) } : {}),
    lossless: r.lossless === true,
    ...(str(r.sourceUrl) ? { detailUrl: str(r.sourceUrl) } : {}),
  };
}

/** 行的远端键，与 `trackKey(rowToApiTrack(row))` 同值，直接对应 RemoteTrack.id */
export function rowKey(row: ApiTrackRow): string {
  return `${str(row?.source)}:${str(row?.externalId)}`;
}

/** 发给后端的 `music.Track` JSON：只留契约里的字段，别把前端自己的字段带过去 */
export function musicTrackBody(t: ApiTrack): ApiTrack {
  const src = str(t?.source);
  const id = str(t?.id);
  const body: ApiTrack = {
    source: src,
    id,
    title: str(t?.title),
    artist: str(t?.artist),
    duration: posInt(t?.duration),
    previewOnly: t?.previewOnly === true,
    lossless: t?.lossless === true,
  };
  const album = str(t?.album);
  if (album) body.album = album;
  const artwork = str(t?.artwork);
  if (artwork) body.artwork = artwork;
  const license = str(t?.license);
  if (license) body.license = license;
  const attribution = str(t?.attribution);
  if (attribution) body.attribution = attribution;
  const kbps = posInt(t?.bitrateKbps);
  if (kbps > 0) body.bitrateKbps = kbps;
  const detail = str(t?.detailUrl);
  if (detail) body.detailUrl = detail;
  return body;
}

/** 列表（服务端把 limit 夹到 200）；游客会拿到 401 `unauthenticated` */
export async function listFavorites(limit = 50): Promise<ApiTrackRow[]> {
  const q = new URLSearchParams({ limit: String(limit) });
  const data = await request<{ tracks?: ApiTrackRow[] }>(`${FAVORITES_PATH}?${q.toString()}`);
  return Array.isArray(data?.tracks) ? data.tracks : [];
}

/** 201 + `{data: saved}`：saved 是落库行，`saved.id` 才是取消收藏要用的数字 id */
export async function addFavorite(track: ApiTrack): Promise<ApiTrackRow> {
  const src = str(track?.source);
  const id = str(track?.id);
  if (!src || !id) {
    // 后端 handlers_music.go:234 同样先挡这一条；本地演示曲目（t1..t8）没有音源身份，
    // 不发这个必然 400 的请求，直接给上层一个可判定的失败。
    throw new ApiError(400, 'bad_request', 'source 与 id 不能为空');
  }
  const data = await request<ApiTrackRow>(FAVORITES_PATH, {
    method: 'POST',
    body: JSON.stringify(musicTrackBody(track)),
    headers: { 'Content-Type': 'application/json' },
  });
  return data as ApiTrackRow;
}

/** 取消收藏：入参是数字行 id（`addFavorite().id` / `listFavorites()[].id`），不是 `source:id` */
export async function removeFavorite(id: number): Promise<number> {
  const rowId = posInt(id);
  if (!(rowId > 0)) {
    throw new ApiError(400, 'bad_request', 'trackId 不是合法数字');
  }
  const data = await request<{ removed?: number }>(`${FAVORITES_PATH}/${rowId}`, { method: 'DELETE' });
  return posInt(data?.removed) || rowId;
}


/* ==========================================================================
   曲库目录：/api/v1/catalog/tracks 与 /api/v1/catalog/albums
   --------------------------------------------------------------------------
   rbac.go 给了 guest 只读：不带票也能查，带废票时 request 会清票匿名重试。
   tracks 是落库行（ApiTrackRow，数字主键 + externalId），albums 按（专辑名, 歌手）聚合。
   ========================================================================== */

/** 目录筛选与分页：q 模糊匹配曲名/歌手/专辑；album / artist 精确过滤；limit 上限 200 */
export interface CatalogFilter {
  q?: string;
  album?: string;
  artist?: string;
  limit?: number;
  offset?: number;
}

export interface CatalogTracksResult {
  tracks: ApiTrackRow[];
  total: number;
  limit: number;
  offset: number;
}

/** `internal/store/library.go` 的 AlbumGroup JSON */
export interface ApiAlbumGroup {
  name: string;
  artist: string;
  trackCount: number;
  artworkUrl?: string;
}

export interface CatalogAlbumsResult {
  albums: ApiAlbumGroup[];
  total: number;
  limit: number;
  offset: number;
}

function catalogQuery(filter: CatalogFilter = {}): string {
  const q = new URLSearchParams();
  const query = str(filter.q);
  if (query) q.set('q', query);
  const album = str(filter.album);
  if (album) q.set('album', album);
  const artist = str(filter.artist);
  if (artist) q.set('artist', artist);
  const limit = posInt(filter.limit);
  if (limit > 0) q.set('limit', String(limit));
  const offset = Number(filter.offset);
  if (Number.isFinite(offset) && offset > 0) q.set('offset', String(Math.round(offset)));
  const text = q.toString();
  return text ? `?${text}` : '';
}

/** 曲库曲目列表（游客可读）。空结果与缺字段一律收敛成数组 + 非负计数 */
export async function fetchCatalogTracks(filter: CatalogFilter = {}): Promise<CatalogTracksResult> {
  const data = await request<Partial<CatalogTracksResult>>(`/catalog/tracks${catalogQuery(filter)}`, {
    public: true,
  });
  return {
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
    total: posInt(data?.total),
    limit: posInt(data?.limit),
    offset: posInt(data?.offset),
  };
}

/** 曲库专辑聚合（游客可读），不含空专辑名曲目 */
export async function fetchCatalogAlbums(filter: CatalogFilter = {}): Promise<CatalogAlbumsResult> {
  const data = await request<Partial<CatalogAlbumsResult>>(`/catalog/albums${catalogQuery(filter)}`, {
    public: true,
  });
  return {
    albums: Array.isArray(data?.albums) ? data.albums : [],
    total: posInt(data?.total),
    limit: posInt(data?.limit),
    offset: posInt(data?.offset),
  };
}

/* ==========================================================================
   用户歌单：/api/v1/library/playlists（rbac.go 只发给 listener，游客 401）
   --------------------------------------------------------------------------
   歌单名 ≤ 40 字、简介 ≤ 200 字、每人 ≤ 200 张、每单 ≤ 2000 首，与 playlistStore.ts 同口径；
   入单可用本地曲目 ID（trackIds）或上游曲目 JSON（tracks，服务端先 upsert 落库）。
   ========================================================================== */

export interface ApiPlaylistSummary {
  id: number;
  name: string;
  description: string;
  trackCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ApiPlaylistListResult {
  playlists: ApiPlaylistSummary[];
  total: number;
  limit: number;
}

export interface ApiPlaylistDetail {
  playlist: ApiPlaylistSummary;
  tracks: ApiTrackRow[];
}

export interface AddPlaylistTracksResult {
  playlistId: number;
  added: number;
  total: number;
}

export interface ReplacePlaylistTracksResult {
  playlistId: number;
  total: number;
  playlist: ApiPlaylistSummary;
}

function playlistIdOf(id: number): number {
  const n = posInt(id);
  if (!(n > 0)) {
    throw new ApiError(400, 'bad_request', '歌单 id 不是合法数字');
  }
  return n;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return {
    method,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  };
}

export async function listPlaylists(limit = 50): Promise<ApiPlaylistListResult> {
  const q = new URLSearchParams({ limit: String(posInt(limit) || 50) });
  const data = await request<{ playlists?: ApiPlaylistSummary[]; total?: number; limit?: number }>(
    `/library/playlists?${q.toString()}`,
  );
  return {
    playlists: Array.isArray(data?.playlists) ? data.playlists : [],
    total: posInt(data?.total),
    limit: posInt(data?.limit),
  };
}

export async function createPlaylist(name: string, description = ''): Promise<ApiPlaylistSummary> {
  if (!str(name)) {
    throw new ApiError(400, 'bad_request', '歌单名不能为空');
  }
  const data = await request<ApiPlaylistSummary>(
    '/library/playlists',
    jsonBody('POST', { name, description }),
  );
  return data as ApiPlaylistSummary;
}

export async function getPlaylist(id: number): Promise<ApiPlaylistDetail> {
  const pid = playlistIdOf(id);
  const data = await request<Partial<ApiPlaylistDetail>>(`/library/playlists/${pid}`);
  return {
    playlist: data?.playlist as ApiPlaylistSummary,
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
  };
}

/** PATCH 语义：只发出现的字段，name 与 description 至少给一个（后端同款校验） */
export async function updatePlaylist(
  id: number,
  patch: { name?: string; description?: string },
): Promise<ApiPlaylistSummary> {
  const pid = playlistIdOf(id);
  const body: { name?: string; description?: string } = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.description !== undefined) body.description = patch.description;
  if (body.name === undefined && body.description === undefined) {
    throw new ApiError(400, 'bad_request', '至少需要 name 或 description');
  }
  const data = await request<ApiPlaylistSummary>(
    `/library/playlists/${pid}`,
    jsonBody('PATCH', body),
  );
  return data as ApiPlaylistSummary;
}

export async function deletePlaylist(id: number): Promise<number> {
  const pid = playlistIdOf(id);
  const data = await request<{ deleted?: number }>(`/library/playlists/${pid}`, { method: 'DELETE' });
  return posInt(data?.deleted) || pid;
}

/** 入单：trackIds（本地行 id）或 tracks（上游曲目，服务端 upsert）；重复曲目会被跳过计入 total */
export async function addPlaylistTracks(
  id: number,
  input: { trackIds?: number[]; tracks?: ApiTrack[] },
): Promise<AddPlaylistTracksResult> {
  const pid = playlistIdOf(id);
  const trackIds = Array.isArray(input.trackIds)
    ? input.trackIds.map((n) => posInt(n)).filter((n) => n > 0)
    : undefined;
  const tracks = Array.isArray(input.tracks) ? input.tracks.map(musicTrackBody) : undefined;
  if (!trackIds?.length && !tracks?.length) {
    throw new ApiError(400, 'bad_request', '需要 trackIds 或 tracks');
  }
  const body: { trackIds?: number[]; tracks?: ApiTrack[] } = {};
  if (trackIds?.length) body.trackIds = trackIds;
  if (tracks?.length) body.tracks = tracks;
  const data = await request<Partial<AddPlaylistTracksResult>>(
    `/library/playlists/${pid}/tracks`,
    jsonBody('POST', body),
  );
  return {
    playlistId: posInt(data?.playlistId) || pid,
    added: posInt(data?.added),
    total: posInt(data?.total),
  };
}

/** 后端 store.MaxTracksPerPlaylist —— 本地先挡一道，避免发一个必 400 的超大请求 */
export const MAX_PLAYLIST_TRACKS = 2000;

/**
 * 整体替换歌单曲目（排列即展示顺序，空数组表示清空）。
 * trackIds（落库行 id）与 tracks（上游曲目 JSON，服务端先 upsert）必须且只能传一种；
 * 成功返回最新摘要（含 trackCount 与 updatedAt），同步层据此更新远端基线。
 */
export async function replacePlaylistTracks(
  id: number,
  input: { trackIds?: number[]; tracks?: ApiTrack[] },
): Promise<ReplacePlaylistTracksResult> {
  const pid = playlistIdOf(id);
  const hasIds = input?.trackIds !== undefined;
  const hasTracks = input?.tracks !== undefined;
  if (!hasIds && !hasTracks) {
    throw new ApiError(400, 'bad_request', 'trackIds 与 tracks 必须且只能传一种');
  }
  if (hasIds && hasTracks) {
    throw new ApiError(400, 'bad_request', 'trackIds 与 tracks 必须且只能传一种');
  }
  let body: { trackIds?: number[]; tracks?: ApiTrack[] };
  if (hasIds) {
    const raw = Array.isArray(input.trackIds) ? input.trackIds : null;
    if (!raw) {
      throw new ApiError(400, 'bad_request', 'trackIds 需要正整数数组');
    }
    if (raw.length > MAX_PLAYLIST_TRACKS) {
      throw new ApiError(400, 'bad_request', `歌单最多收录 ${MAX_PLAYLIST_TRACKS} 首`);
    }
    const trackIds = raw.map((n) => posInt(n));
    if (trackIds.some((n) => !(n > 0))) {
      throw new ApiError(400, 'bad_request', 'trackIds 需要正整数数组');
    }
    if (new Set(trackIds).size !== trackIds.length) {
      throw new ApiError(400, 'bad_request', 'trackIds 不能包含重复曲目');
    }
    body = { trackIds };
  } else {
    const raw = Array.isArray(input.tracks) ? input.tracks : null;
    if (!raw) {
      throw new ApiError(400, 'bad_request', 'tracks 需要曲目数组');
    }
    if (raw.length > MAX_PLAYLIST_TRACKS) {
      throw new ApiError(400, 'bad_request', `歌单最多收录 ${MAX_PLAYLIST_TRACKS} 首`);
    }
    const seen = new Set<string>();
    const tracks: ApiTrack[] = [];
    for (const item of raw) {
      const source = str(item?.source);
      const tid = str(item?.id);
      if (!source || !tid) {
        throw new ApiError(400, 'bad_request', 'tracks 里每项都需要 source 与 id');
      }
      const key = `${source}\u0000${tid}`;
      if (seen.has(key)) {
        throw new ApiError(400, 'bad_request', 'tracks 不能包含重复曲目');
      }
      seen.add(key);
      tracks.push(musicTrackBody(item));
    }
    body = { tracks };
  }
  const data = await request<
    Partial<{ playlistId: number; total: number; playlist: Partial<ApiPlaylistSummary> }>
  >(`/library/playlists/${pid}/tracks`, jsonBody('PUT', body));
  const rawSummary = data?.playlist && typeof data.playlist === 'object' ? data.playlist : {};
  const playlist: ApiPlaylistSummary = {
    id: posInt(rawSummary.id) || pid,
    name: str(rawSummary.name),
    description: str(rawSummary.description),
    trackCount: posInt(rawSummary.trackCount),
    createdAt: str(rawSummary.createdAt),
    updatedAt: str(rawSummary.updatedAt),
  };
  return {
    playlistId: posInt(data?.playlistId) || pid,
    total: data?.total === undefined ? playlist.trackCount : posInt(data?.total),
    playlist,
  };
}

export async function removePlaylistTrack(
  id: number,
  trackId: number,
): Promise<{ removed: number; playlistId: number }> {
  const pid = playlistIdOf(id);
  const tid = posInt(trackId);
  if (!(tid > 0)) {
    throw new ApiError(400, 'bad_request', 'trackId 不是合法数字');
  }
  const data = await request<{ removed?: number; playlistId?: number }>(
    `/library/playlists/${pid}/tracks/${tid}`,
    { method: 'DELETE' },
  );
  return {
    removed: posInt(data?.removed) || tid,
    playlistId: posInt(data?.playlistId) || pid,
  };
}

/* ==========================================================================
   播放队列：/api/v1/library/queue（rbac.go 只发给 listener，游客 401）
   --------------------------------------------------------------------------
   每个用户一份队列快照：PUT 整体替换曲目顺序与当前曲目标识（trackIds 是落库行 id，
   排列即播放顺序，空数组表示清空），GET 读回摘要 + 展开后的曲目行，DELETE 清空。
   ========================================================================== */

export type ApiQueueRepeat = 'all' | 'one' | 'off';

export interface ApiQueueSummary {
  trackCount: number;
  currentTrackId: number | null;
  updatedAt?: string | null;
  /* 播放状态字段：旧服务端可能缺省，消费方用 parseRemoteQueue 统一判缺 */
  shuffle?: boolean;
  repeat?: ApiQueueRepeat;
  playing?: boolean;
  positionSeconds?: number;
  volume?: number;
  muted?: boolean;
}

export interface ApiQueueDetail {
  queue: ApiQueueSummary;
  tracks: ApiTrackRow[];
}

export interface SaveQueueInput {
  /** 落库行 id 列表（既有路径）：排列即播放顺序，空数组表示清空 */
  trackIds?: number[];
  /** 原始曲目列表（上游形制）：服务端先按 source+id upsert 成主键再入队；与 trackIds 二选一 */
  tracks?: ApiTrack[];
  /** 当前播放曲目在队列中的行 id；省略或 null 表示没有当前曲目 */
  currentTrackId?: number | null;
  /** 当前播放曲目在本次提交队列中的下标；与 currentTrackId 二选一 */
  currentIndex?: number | null;
  /* 播放状态（均可选：省略时服务端保留既有快照值，首次保存用默认值） */
  shuffle?: boolean;
  repeat?: ApiQueueRepeat;
  playing?: boolean;
  /** 当前曲目已播放秒数，0..86400，服务端四舍五入到毫秒 */
  positionSeconds?: number;
  /** 音量 0..100 的整数 */
  volume?: number;
  muted?: boolean;
}

/** 后端 store.MaxQueueTracks —— 本地先挡一道，避免发一个必 400 的超大请求 */
export const MAX_QUEUE_TRACKS = 2000;
/** 后端 store.MaxQueuePositionSeconds（24 小时）—— 挡住明显越界的脏进度 */
export const MAX_QUEUE_POSITION_SECONDS = 24 * 60 * 60;

function queuePlaybackFieldsOf(q: Partial<ApiQueueSummary>): Partial<ApiQueueSummary> {
  const out: Partial<ApiQueueSummary> = {};
  if (typeof q.shuffle === 'boolean') out.shuffle = q.shuffle;
  if (q.repeat === 'all' || q.repeat === 'one' || q.repeat === 'off') out.repeat = q.repeat;
  if (typeof q.playing === 'boolean') out.playing = q.playing;
  if (
    typeof q.positionSeconds === 'number' &&
    Number.isFinite(q.positionSeconds) &&
    q.positionSeconds >= 0 &&
    q.positionSeconds <= MAX_QUEUE_POSITION_SECONDS
  ) {
    out.positionSeconds = Math.round(q.positionSeconds * 1000) / 1000;
  }
  if (typeof q.volume === 'number' && Number.isInteger(q.volume) && q.volume >= 0 && q.volume <= 100) {
    out.volume = q.volume;
  }
  if (typeof q.muted === 'boolean') out.muted = q.muted;
  return out;
}

function queueDetailOf(data: Partial<ApiQueueDetail> | undefined): ApiQueueDetail {
  const q = data?.queue && typeof data.queue === 'object' ? data.queue : ({} as Partial<ApiQueueSummary>);
  const currentId =
    q.currentTrackId === null || q.currentTrackId === undefined ? null : posInt(q.currentTrackId) || null;
  const updatedAt = typeof q.updatedAt === 'string' && q.updatedAt.trim() ? q.updatedAt.trim() : null;
  return {
    queue: {
      trackCount: posInt(q.trackCount),
      currentTrackId: currentId,
      updatedAt,
      ...queuePlaybackFieldsOf(q),
    },
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
  };
}

export async function getQueue(): Promise<ApiQueueDetail> {
  const data = await request<Partial<ApiQueueDetail>>('/library/queue');
  return queueDetailOf(data);
}

/**
 * 整体保存队列顺序与当前曲目。两种载荷二选一：
 * - `trackIds` + `currentTrackId`：既有落库行路径（本地先挡非法/重复 id 与不属于队列的 currentTrackId）；
 * - `tracks` + `currentIndex`：尚未落库的远端曲目路径（本地先挡空身份/重复/超长/越界下标）。
 */
export async function saveQueue(input: SaveQueueInput): Promise<ApiQueueDetail> {
  const hasIds = input?.trackIds !== undefined;
  const hasTracks = input?.tracks !== undefined;
  if (!hasIds && !hasTracks) {
    throw new ApiError(400, 'bad_request', 'trackIds 需要正整数数组');
  }
  if (hasIds && hasTracks) {
    throw new ApiError(400, 'bad_request', 'trackIds 与 tracks 只能传一种');
  }
  if (input.currentTrackId !== undefined && input.currentIndex !== undefined) {
    throw new ApiError(400, 'bad_request', 'currentTrackId 与 currentIndex 只能传一种');
  }

  let body: {
    trackIds?: number[];
    tracks?: ApiTrack[];
    currentTrackId?: number | null;
    currentIndex?: number | null;
    shuffle?: boolean;
    repeat?: ApiQueueRepeat;
    playing?: boolean;
    positionSeconds?: number;
    volume?: number;
    muted?: boolean;
  };
  let size = 0;

  if (hasIds) {
    const raw = Array.isArray(input.trackIds) ? input.trackIds : null;
    if (!raw) {
      throw new ApiError(400, 'bad_request', 'trackIds 需要正整数数组');
    }
    const trackIds = raw.map((n) => posInt(n));
    if (trackIds.some((n) => !(n > 0))) {
      throw new ApiError(400, 'bad_request', 'trackIds 需要正整数数组');
    }
    if (new Set(trackIds).size !== trackIds.length) {
      throw new ApiError(400, 'bad_request', 'trackIds 不能包含重复曲目');
    }
    body = { trackIds };
    size = trackIds.length;
  } else {
    const raw = Array.isArray(input.tracks) ? input.tracks : null;
    if (!raw) {
      throw new ApiError(400, 'bad_request', 'tracks 需要曲目数组');
    }
    if (raw.length > MAX_QUEUE_TRACKS) {
      throw new ApiError(400, 'bad_request', `队列最多 ${MAX_QUEUE_TRACKS} 首`);
    }
    const seen = new Set<string>();
    const tracks: ApiTrack[] = [];
    for (const item of raw) {
      const source = str(item?.source);
      const id = str(item?.id);
      if (!source || !id) {
        throw new ApiError(400, 'bad_request', 'tracks 里每项都需要 source 与 id');
      }
      const key = `${source}\u0000${id}`;
      if (seen.has(key)) {
        throw new ApiError(400, 'bad_request', 'tracks 不能包含重复曲目');
      }
      seen.add(key);
      tracks.push(musicTrackBody(item));
    }
    body = { tracks };
    size = tracks.length;
  }

  if (input.currentTrackId !== undefined) {
    if (input.currentTrackId === null) {
      body.currentTrackId = null;
    } else {
      const cur = posInt(input.currentTrackId);
      if (!(cur > 0)) {
        throw new ApiError(400, 'bad_request', 'currentTrackId 不是合法数字');
      }
      if (hasIds && !(body.trackIds ?? []).includes(cur)) {
        throw new ApiError(400, 'bad_request', 'currentTrackId 必须属于队列');
      }
      body.currentTrackId = cur;
    }
  } else if (input.currentIndex !== undefined) {
    if (input.currentIndex === null) {
      body.currentIndex = null;
    } else {
      const rawIndex = input.currentIndex;
      if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= size) {
        throw new ApiError(400, 'bad_request', 'currentIndex 必须是队列内的位置');
      }
      body.currentIndex = rawIndex;
    }
  }

  if (input.shuffle !== undefined) {
    if (typeof input.shuffle !== 'boolean') {
      throw new ApiError(400, 'bad_request', 'shuffle 需要布尔值');
    }
    body.shuffle = input.shuffle;
  }
  if (input.repeat !== undefined) {
    if (input.repeat !== 'all' && input.repeat !== 'one' && input.repeat !== 'off') {
      throw new ApiError(400, 'bad_request', 'repeat 必须是 all、one 或 off');
    }
    body.repeat = input.repeat;
  }
  if (input.playing !== undefined) {
    if (typeof input.playing !== 'boolean') {
      throw new ApiError(400, 'bad_request', 'playing 需要布尔值');
    }
    body.playing = input.playing;
  }
  if (input.positionSeconds !== undefined) {
    const pos = input.positionSeconds;
    if (
      typeof pos !== 'number' ||
      !Number.isFinite(pos) ||
      pos < 0 ||
      pos > MAX_QUEUE_POSITION_SECONDS
    ) {
      throw new ApiError(400, 'bad_request', 'positionSeconds 必须是 0 到 86400 之间的秒数');
    }
    body.positionSeconds = Math.round(pos * 1000) / 1000;
  }
  if (input.volume !== undefined) {
    const vol = input.volume;
    if (typeof vol !== 'number' || !Number.isInteger(vol) || vol < 0 || vol > 100) {
      throw new ApiError(400, 'bad_request', 'volume 必须是 0 到 100 的整数');
    }
    body.volume = vol;
  }
  if (input.muted !== undefined) {
    if (typeof input.muted !== 'boolean') {
      throw new ApiError(400, 'bad_request', 'muted 需要布尔值');
    }
    body.muted = input.muted;
  }

  const data = await request<Partial<ApiQueueDetail>>('/library/queue', jsonBody('PUT', body));
  return queueDetailOf(data);
}

export async function clearQueue(): Promise<{ cleared: boolean; removed: number }> {
  const data = await request<{ cleared?: boolean; removed?: number }>('/library/queue', {
    method: 'DELETE',
  });
  return {
    cleared: data?.cleared !== false,
    removed: posInt(data?.removed),
  };
}

/* ==========================================================================
   账户认证：/api/v1/auth/email-code、/auth/login（公开）与 /me（需要登录）
   --------------------------------------------------------------------------
   后端契约（handlers_auth.go）：
   - 发码成功 {`sent:true, expiresInSeconds}`；未启用 503；限流 429 + Retry-After；
   - 登录成功 {`token, expiresAt, user`}；坏码 401 `验证码不正确或已过期`；
   - /me 返回 {`user, favorites`}（favorites 是数字计数）；游客 401。
   这里只做信封归一化与基本形状校验，错误文案一律保留服务端口径。
   ========================================================================== */

export interface ApiUser {
  id: number;
  email: string;
  nickname: string;
  role: string;
  emailVerified: boolean;
  createdAt: string;
}

export interface EmailCodeResult {
  sent: boolean;
  expiresInSeconds: number;
}

export interface LoginResult {
  token: string;
  expiresAt: string;
  user: ApiUser;
}

export interface MeResult {
  user: ApiUser;
  favorites: number;
}

function userOf(raw: unknown): ApiUser {
  const u = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    id: posInt(u.id),
    email: str(u.email),
    nickname: str(u.nickname),
    role: str(u.role),
    emailVerified: u.emailVerified === true,
    createdAt: str(u.createdAt),
  };
}

function cleanEmail(email: unknown): string {
  return str(email).trim();
}

/** 发送 6 位邮箱验证码。响应刻意不暴露账号是否存在；限流/未启用由 ApiError 原样交给界面。 */
export async function requestEmailCode(email: string): Promise<EmailCodeResult> {
  const clean = cleanEmail(email);
  if (!clean) {
    throw new ApiError(400, 'bad_request', '需要邮箱地址');
  }
  const data = await request<{ sent?: unknown; expiresInSeconds?: unknown }>('/auth/email-code', {
    ...jsonBody('POST', { email: clean }),
    public: true,
  });
  return {
    sent: data?.sent !== false,
    expiresInSeconds: posInt(data?.expiresInSeconds) || 300,
  };
}

/** 邮箱验证码登录：首次登录由后端自动建号，成功后直接拿 token 进会话。 */
export async function loginWithEmailCode(email: string, code: string): Promise<LoginResult> {
  const clean = cleanEmail(email);
  const cleanCode = str(code).trim();
  if (!clean || !cleanCode) {
    throw new ApiError(400, 'bad_request', '需要 email 与 code');
  }
  const data = await request<{ token?: unknown; expiresAt?: unknown; user?: unknown }>('/auth/login', {
    ...jsonBody('POST', { email: clean, code: cleanCode }),
    public: true,
  });
  const token = str(data?.token);
  if (!token) {
    throw new ApiError(500, 'internal_error', '登录响应缺少令牌');
  }
  return {
    token,
    expiresAt: str(data?.expiresAt),
    user: userOf(data?.user),
  };
}

/** 读取当前登录用户与收藏计数（游客 401，由调用方决定是否清会话）。 */
export async function fetchMe(): Promise<MeResult> {
  const data = await request<{ user?: unknown; favorites?: unknown }>('/me');
  return {
    user: userOf(data?.user),
    favorites: posInt(data?.favorites),
  };
}
