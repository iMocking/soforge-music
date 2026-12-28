import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_BASE,
  ApiError,
  FAVORITES_PATH,
  addFavorite,
  clearToken,
  describeApiError,
  fetchLyrics,
  fetchTrending,
  getToken,
  isLyricsMiss,
  isUnreachable,
  listFavorites,
  musicTrackBody,
  parseRetryAfter,
  removeFavorite,
  retryAfterFromHeaders,
  rowKey,
  rowToApiTrack,
  searchTracks,
  setToken,
  streamUrl,
  trackKey,
} from './api';
import { classifyFailure } from './trackBridge';

function json(status: number, body: unknown, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function html(status: number, body: string) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
}

const track = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  duration: 187,
  lossless: false,
  previewOnly: true,
};

describe('api 地址构造', () => {
  it('streamUrl 用 source + 外部 id，并对两段都做 URL 编码', () => {
    expect(streamUrl({ source: 'audius', id: '9OrQaKk' })).toBe(
      `${API_BASE}/tracks/9OrQaKk/stream?source=audius`,
    );
    /* 上游 id 里出现 / ? # 时不能改写路由形状 */
    expect(streamUrl({ source: 'a b', id: 'x/y?z#1' })).toBe(
      `${API_BASE}/tracks/x%2Fy%3Fz%231/stream?source=a%20b`,
    );
  });

  it('trackKey 用 source:id，和模拟曲库的裸 id 不撞车', () => {
    expect(trackKey({ source: 'meting', id: '123' })).toBe('meting:123');
    expect(trackKey({ source: 'meting', id: '123' })).not.toBe('123');
  });
});

describe('api 请求', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('解包 {data} 信封，带 Accept 与 Bearer', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, { data: { tracks: [track], genre: '' } }));
    vi.stubGlobal('fetch', fetchMock);
    setToken('tok-1');

    const list = await fetchTrending(10);

    expect(list).toEqual([track]);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${API_BASE}/trending?limit=10`);
    const headers = new Headers(init?.headers);
    expect(headers.get('Accept')).toBe('application/json');
    expect(headers.get('Authorization')).toBe('Bearer tok-1');
  });

  it('genre 为空时不出现在查询串里', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, { data: { tracks: [] } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchTrending(24, '')).resolves.toEqual([]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${API_BASE}/trending?limit=24`);

    await searchTracks('夜 航');
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(`${API_BASE}/search?q=%E5%A4%9C+%E8%88%AA&limit=20`);
  });

  it('代理指错时回 HTML，不会被当成成功响应', async () => {
    vi.stubGlobal('fetch', async () => html(200, '<!doctype html><title>Soforge</title>'));

    const err = await fetchTrending().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('bad_json');
    expect(describeApiError(err)).toContain('<!doctype html>');
  });

  it('非 2xx 用后端的 error/code', async () => {
    vi.stubGlobal('fetch', async () => json(429, { error: '请求太频繁', code: 'rate_limited' }));

    const err = await fetchTrending().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(429);
    expect((err as ApiError).code).toBe('rate_limited');
    expect(describeApiError(err)).toBe('请求太频繁');
  });

  it('手里有过期票时，公开端点清票后匿名重试一次（游客能播的关键）', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push(new Headers(init.headers).get('Authorization') ?? 'anonymous');
      return calls.length === 1 ? json(401, { error: 'token 无效或已过期', code: 'unauthenticated' }) : json(200, { data: { tracks: [track] } });
    });
    setToken('expired-token');

    const list = await fetchTrending();

    expect(calls).toEqual(['Bearer expired-token', 'anonymous']);
    expect(list).toEqual([track]);
    /* 废票留在本地只会继续挡住每一次公开请求，必须清掉 */
    expect(getToken()).toBe('');
  });

  it('没有票时直接匿名请求，不加 Authorization 头', async () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers).get('Authorization'));
      return json(200, { data: { tracks: [track] } });
    });

    await expect(fetchTrending()).resolves.toEqual([track]);
    expect(seen).toEqual([null]);
  });

  it('清票后仍 401 时把错误抛给调用方，不无限重试', async () => {
    let hits = 0;
    vi.stubGlobal('fetch', async () => {
      hits += 1;
      return json(401, { error: '请先登录', code: 'unauthenticated' });
    });
    setToken('expired-token');

    const err = await fetchTrending().catch((e) => e);
    /* 只重试一次：第二次仍 401 就收手，否则每首曲目都会打两遍 */
    expect(hits).toBe(2);
    expect((err as ApiError).code).toBe('unauthenticated');
  });

  it('服务没起时收敛成 unreachable', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });

    const err = await fetchTrending().catch((e) => e);
    expect(isUnreachable(err)).toBe(true);
    expect(describeApiError(err)).toContain('连不上音源服务');
  });

  it('dev 代理连不上后端时回的是空 body 500，要报成「后端没起」', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));

    const err = await fetchTrending().catch((e) => e);
    expect((err as ApiError).code).toBe('proxy_unreachable');
    expect(describeApiError(err)).toContain('确认后端已启动');
  });

  it('localStorage 抛异常也不该打断播放', async () => {
    const boom = () => {
      throw new Error('SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom);

    expect(getToken()).toBe('');
    expect(() => setToken('x')).not.toThrow();
    expect(() => clearToken()).not.toThrow();

    /* 私密模式下取不到票，等同于游客匿名请求，公开端点照样能播 */
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, { data: { tracks: [track] } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchTrending()).resolves.toEqual([track]);
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBeNull();
  });
});

/* ==========================================================================
   429 的 Retry-After：后端 helpers.go:76 写头，客户端必须把它透出来
   ========================================================================== */

describe('429 Retry-After 透出', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => localStorage.clear());

  it('限流响应头换算成 ApiError.retryAfterMs（delta-seconds）', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        json(429, { error: 'search 请求过于频繁，请 60 秒后再试', code: 'rate_limited' }, { 'Retry-After': '60' }),
    );

    const err = (await searchTracks('夜航').catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(60_000);
    /* 桥接层不用改：classifyFailure 读的就是这个字段，文案带上真实秒数 */
    const info = classifyFailure(err);
    expect(info.rateLimited).toBe(true);
    expect(info.retryAfterMs).toBe(60_000);
    expect(info.copy).toContain('60 秒');
  });

  it('HTTP-date 形态也认，且没有该头时保持 null（不是 0）', async () => {
    vi.stubGlobal('fetch', async () => json(429, { error: '太频繁', code: 'rate_limited' }));
    const bare = (await fetchTrending().catch((e) => e)) as ApiError;
    expect(bare.retryAfterMs).toBeNull();

    const at = new Date(Date.now() + 30_000).toUTCString();
    vi.stubGlobal('fetch', async () => json(429, { error: '太频繁', code: 'rate_limited' }, { 'Retry-After': at }));
    const dated = (await fetchTrending().catch((e) => e)) as ApiError;
    expect(dated.retryAfterMs).toBeGreaterThanOrEqual(28_000);
    expect(dated.retryAfterMs).toBeLessThanOrEqual(31_000);
  });

  it('非失败的响应不会凭空挂上 retry 信息；解析口单独可用', async () => {
    vi.stubGlobal('fetch', async () => json(200, { data: { tracks: [track] } }));
    await expect(fetchTrending()).resolves.toEqual([track]);
    expect(parseRetryAfter('15')).toBe(15_000);
    expect(parseRetryAfter('nope')).toBeNull();
    expect(retryAfterFromHeaders(new Headers({ 'retry-after': '3' }))).toBe(3_000);
    expect(new ApiError(429, 'rate_limited', 'x').retryAfterMs).toBeNull();
  });
});

/* ==========================================================================
   歌词：「这首没词」与「请求失败」必须是两种出口
   ========================================================================== */

describe('fetchLyrics', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => localStorage.clear());

  const ref = { source: 'audius', id: '9OrQaKk', title: '夜航', artist: '山风团', album: '云海', duration: 182 };

  it('按后端实际参数取数并解包 data', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(200, { data: { source: 'lrclib', track: '夜航', syncedLyrics: '[00:01.00]第一句' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const got = await fetchLyrics(ref);
    expect(got?.syncedLyrics).toBe('[00:01.00]第一句');
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url.startsWith(`${API_BASE}/tracks/9OrQaKk/lyrics?`)).toBe(true);
    expect(url).toContain('title=%E5%A4%9C%E8%88%AA');
    expect(url).toContain('artist=%E5%B1%B1%E9%A3%8E%E5%9B%A2');
    expect(url).toContain('album=%E4%BA%91%E6%B5%B7');
    expect(url).toContain('duration=182');
    /* 游客可用：lyrics 在 guest 白名单里（rbac.go:36-39），无票时不该带 Authorization */
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBeNull();
  });

  it('404 not_found 翻成 null（这首没词），不是抛错也不是空字符串', async () => {
    vi.stubGlobal('fetch', async () => json(404, { error: '没有匹配的歌词', code: 'not_found' }));
    await expect(fetchLyrics(ref)).resolves.toBeNull();
  });

  it('后端把「未启用歌词源」也回成 404，同样算没词', async () => {
    vi.stubGlobal('fetch', async () => json(404, { error: '未启用歌词源', code: 'not_found' }));
    const got = await fetchLyrics(ref);
    expect(got).toBeNull();
    expect(isLyricsMiss(new ApiError(404, 'not_found', '没有匹配的歌词'))).toBe(true);
    expect(isLyricsMiss(new ApiError(500, 'internal_error', 'boom'))).toBe(false);
  });

  it('缺 title 时不发请求（后端必然 400），失败形态可判定', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, { data: {} }));
    vi.stubGlobal('fetch', fetchMock);
    const err = (await fetchLyrics({ id: 'x9' }).catch((e) => e)) as ApiError;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(classifyFailure(err).kind).toBe('bad-request');
  });

  it('离线与限流继续抛，不会被误报成「这首没歌词」', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const offline = (await fetchLyrics(ref).catch((e) => e)) as ApiError;
    expect(isUnreachable(offline)).toBe(true);
    expect(classifyFailure(offline).offline).toBe(true);

    vi.stubGlobal('fetch', async () => json(500, { error: '上游炸了', code: 'internal_error' }));
    const boom = (await fetchLyrics(ref).catch((e) => e)) as ApiError;
    expect(boom.status).toBe(500);
    expect(classifyFailure(boom).kind).toBe('server');
  });
});

/* ==========================================================================
   收藏三接口：游客 401 必须如实暴露，取消要用服务端回的数字行 id
   ========================================================================== */

describe('收藏客户端', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => localStorage.clear());

  const row = {
    id: 42,
    source: 'audius',
    externalId: '9OrQaKk',
    title: '夜航',
    artist: '山风团',
    album: '云海',
    duration: 182,
    artworkUrl: 'https://cdn/x.jpg',
    sourceUrl: 'https://audius.co/9OrQaKk',
    previewOnly: false,
    bitrateKbps: 128,
    lossless: false,
    playCount: 3,
  };

  it('listFavorites 读 {data:{tracks}} 的落库行，并带上票', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, { data: { tracks: [row], total: 1, limit: 50 } }));
    vi.stubGlobal('fetch', fetchMock);
    setToken('listener-token');

    const rows = await listFavorites();
    expect(rows).toEqual([row]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${API_BASE}${FAVORITES_PATH}?limit=50`);
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer listener-token');
    /* 收藏不在 guest 白名单：这条请求不能标成 public，否则废票会被清掉再匿名打一遍 */
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('游客列收藏是 401，不是「空列表」这种静默成功', async () => {
    vi.stubGlobal('fetch', async () => json(401, { error: '需要登录', code: 'unauthenticated' }));
    const err = (await listFavorites().catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.code).toBe('unauthenticated');
    const info = classifyFailure(err);
    expect(info.kind).toBe('unauthorized');
    expect(info.copy).toContain('登录');
    /* 失败没被吞成 []：调用方要能把「没登录」和「云端确实没收藏」分开说 */
    expect(Array.isArray(err)).toBe(false);
  });

  it('addFavorite 发的是整条 music.Track JSON，拿回的是数字行 id', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(201, { data: row }));
    vi.stubGlobal('fetch', fetchMock);

    const saved = await addFavorite({
      source: 'audius',
      id: '9OrQaKk',
      title: '夜航',
      artist: '山风团',
      album: '云海',
      duration: 182,
      artwork: 'https://cdn/x.jpg',
      previewOnly: false,
      bitrateKbps: 128,
      lossless: false,
      /* 前端自己的字段：不该混进请求体 */
      detailUrl: 'https://audius.co/9OrQaKk',
      license: 'audius',
    });

    expect(saved.id).toBe(42);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${API_BASE}${FAVORITES_PATH}`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    /* 键集 = 后端 music.Track 的入参形状：落库字段名（externalId/artworkUrl）与前端私有字段都不许出现 */
    expect(Object.keys(body).sort()).toEqual(
      [
        'album',
        'artist',
        'artwork',
        'bitrateKbps',
        'detailUrl',
        'duration',
        'id',
        'license',
        'lossless',
        'previewOnly',
        'source',
        'title',
      ].sort(),
    );
    expect(body.source).toBe('audius');
    expect(body.id).toBe('9OrQaKk');
    expect(body.artwork).toBe('https://cdn/x.jpg');
    expect(body.externalId).toBeUndefined();
    expect(body.artworkUrl).toBeUndefined();
  });

  it('没有音源身份的曲目不发请求（后端 source/id 为空必 400）', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(201, { data: row }));
    vi.stubGlobal('fetch', fetchMock);
    const err = (await addFavorite({ source: '', id: '', title: 'x', artist: 'y', duration: 1, previewOnly: false, lossless: false }).catch((e) => e)) as ApiError;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(err.status).toBe(400);
    expect(classifyFailure(err).kind).toBe('bad-request');
  });

  it('removeFavorite 用数字行 id 打 DELETE，非数字一律拦下', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, { data: { removed: 42 } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(removeFavorite(42)).resolves.toBe(42);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${API_BASE}${FAVORITES_PATH}/42`);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('DELETE');

    await expect(removeFavorite(0)).rejects.toBeInstanceOf(ApiError);
    await expect(removeFavorite(Number.NaN)).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('游客取消收藏同样如实 401', async () => {
    vi.stubGlobal('fetch', async () => json(401, { error: '需要登录', code: 'unauthenticated' }));
    const err = (await removeFavorite(7).catch((e) => e)) as ApiError;
    expect(classifyFailure(err).kind).toBe('unauthorized');
  });

  it('落库行换算回 ApiTrack：externalId 回到 id，artworkUrl 回到 artwork', () => {
    const api = rowToApiTrack(row);
    expect(api).toMatchObject({
      source: 'audius',
      id: '9OrQaKk',
      title: '夜航',
      artwork: 'https://cdn/x.jpg',
      detailUrl: 'https://audius.co/9OrQaKk',
      bitrateKbps: 128,
      lossless: false,
      previewOnly: false,
    });
    expect((api as unknown as { externalId?: string }).externalId).toBeUndefined();
    expect(rowKey(row)).toBe('audius:9OrQaKk');
    expect(trackKey(api)).toBe('audius:9OrQaKk');
    expect(streamUrl(api)).toBe(`${API_BASE}/tracks/9OrQaKk/stream?source=audius`);
    /* 脏行（缺字段）不该拼出 undefined 键 */
    expect(rowKey({} as unknown as typeof row)).toBe(':');
    /* 缺席的可选字段不该被补成空串/0 发上去（后端会把空 album 当成有效检索条件） */
    const projected = musicTrackBody({
      source: 'audius',
      id: '9OrQaKk',
      title: '夜航',
      artist: '山风团',
      duration: 182,
      previewOnly: false,
      lossless: false,
      album: '',
      artwork: '',
      license: '',
      bitrateKbps: 0,
      detailUrl: '   ',
    });
    expect(Object.keys(projected).sort()).toEqual(
      ['artist', 'duration', 'id', 'lossless', 'previewOnly', 'source', 'title'].sort(),
    );
  });
});
