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

