import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_BASE,
  ApiError,
  FAVORITES_PATH,
  addFavorite,
  addPlaylistTracks,
  clearQueue,
  clearToken,
  createPlaylist,
  deletePlaylist,
  describeApiError,
  fetchCatalogAlbums,
  fetchCatalogTracks,
  fetchLyrics,
  fetchTrending,
  getPlaylist,
  fetchMe,
  getQueue,
  getToken,
  isLyricsMiss,
  isUnreachable,
  listFavorites,
  listPlaylists,
  loginWithEmailCode,
  MAX_PLAYLIST_TRACKS,
  MAX_QUEUE_POSITION_SECONDS,
  MAX_QUEUE_TRACKS,
  musicTrackBody,
  parseRetryAfter,
  removeFavorite,
  removePlaylistTrack,
  replacePlaylistTracks,
  requestEmailCode,
  retryAfterFromHeaders,
  rowKey,
  rowToApiTrack,
  saveQueue,
  searchTracks,
  setToken,
  streamUrl,
  trackKey,
  updatePlaylist,
  type ApiTrack,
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

describe('曲库目录与歌单客户端', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const row = {
    id: 42,
    source: 'audius',
    externalId: '9OrQaKk',
    title: '夜航',
    artist: '山风团',
    album: '云海',
    duration: 182,
    previewOnly: false,
    bitrateKbps: 128,
    lossless: false,
    playCount: 3,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetchCatalogTracks 拼过滤/分页参数并解包，空响应收敛成空数组', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(200, { data: { tracks: [row], total: 1, limit: 10, offset: 5 } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const out = await fetchCatalogTracks({ q: ' 夜航 ', album: 'Midnight', artist: '山风团', limit: 10, offset: 5 });
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url.startsWith(`${API_BASE}/catalog/tracks?`)).toBe(true);
    const q = new URLSearchParams(url.split('?')[1]);
    expect(q.get('q')).toBe('夜航');
    expect(q.get('album')).toBe('Midnight');
    expect(q.get('artist')).toBe('山风团');
    expect(q.get('limit')).toBe('10');
    expect(q.get('offset')).toBe('5');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBeUndefined();
    /* 没带票时不加 Authorization：目录是游客端点 */
    expect((fetchMock.mock.calls[0]?.[1]?.headers as Headers).get('Authorization')).toBeNull();
    expect(out.tracks).toEqual([row]);
    expect(out).toMatchObject({ total: 1, limit: 10, offset: 5 });

    fetchMock.mockImplementationOnce(async () => json(200, { data: {} }));
    await expect(fetchCatalogTracks()).resolves.toEqual({ tracks: [], total: 0, limit: 0, offset: 0 });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(`${API_BASE}/catalog/tracks`);
  });

  it('fetchCatalogAlbums 解析专辑聚合', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(200, {
        data: {
          albums: [{ name: 'Midnight', artist: 'Vector Field', trackCount: 2, artworkUrl: 'https://cdn/a.jpg' }],
          total: 1,
          limit: 50,
          offset: 0,
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const out = await fetchCatalogAlbums({ artist: 'Vector Field' });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `${API_BASE}/catalog/albums?artist=Vector+Field`,
    );
    expect(out.albums).toHaveLength(1);
    expect(out.albums[0]).toMatchObject({ name: 'Midnight', trackCount: 2 });
    expect(out.total).toBe(1);
  });

  it('createPlaylist 校验空名并在 201 返回摘要', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(201, {
        data: { id: 7, name: '夜航', description: '', trackCount: 0, createdAt: '', updatedAt: '' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    setToken('tok-1');

    await expect(createPlaylist('   ')).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();

    const out = await createPlaylist('夜航', '通勤');
    expect(out.id).toBe(7);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${API_BASE}/library/playlists`);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ name: '夜航', description: '通勤' });
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer tok-1');
    expect((init?.headers as Headers).get('Content-Type')).toBe('application/json');
  });

  it('歌单读取/改名/删除/移出曲目走对应路径与方法', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const bodies = [
      { data: { playlists: [{ id: 1, name: 'A', description: '', trackCount: 0 }], total: 1, limit: 50 } },
      { data: { playlist: { id: 1, name: 'A', description: '', trackCount: 1 }, tracks: [row] } },
      { data: { id: 1, name: 'B', description: 'x', trackCount: 1 } },
      { data: { deleted: 1 } },
      { data: { removed: 42, playlistId: 1 } },
    ];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return json(200, bodies[calls.length - 1]);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(listPlaylists(20)).resolves.toMatchObject({ total: 1, limit: 50 });
    expect(calls[0]?.url).toBe(`${API_BASE}/library/playlists?limit=20`);

    const detail = await getPlaylist(1);
    expect(calls[1]?.url).toBe(`${API_BASE}/library/playlists/1`);
    expect(detail.tracks).toEqual([row]);

    const updated = await updatePlaylist(1, { name: 'B', description: 'x' });
    expect(calls[2]?.url).toBe(`${API_BASE}/library/playlists/1`);
    expect(calls[2]?.init?.method).toBe('PATCH');
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ name: 'B', description: 'x' });
    expect(updated.name).toBe('B');

    await expect(updatePlaylist(1, {})).rejects.toMatchObject({ status: 400 });
    await expect(deletePlaylist(1)).resolves.toBe(1);
    expect(calls[3]?.url).toBe(`${API_BASE}/library/playlists/1`);
    expect(calls[3]?.init?.method).toBe('DELETE');

    await expect(removePlaylistTrack(1, 42)).resolves.toEqual({ removed: 42, playlistId: 1 });
    expect(calls[4]?.url).toBe(`${API_BASE}/library/playlists/1/tracks/42`);
    expect(calls[4]?.init?.method).toBe('DELETE');
    await expect(removePlaylistTrack(1, 0)).rejects.toMatchObject({ status: 400 });
  });

  it('addPlaylistTracks 只发出现的字段，拒空入参并拦非法歌单 id', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(201, { data: { playlistId: 3, added: 1, total: 2 } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(addPlaylistTracks(3, { tracks: [track] })).resolves.toEqual({
      playlistId: 3,
      added: 1,
      total: 2,
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${API_BASE}/library/playlists/3/tracks`);
    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(Object.keys(sent)).toEqual(['tracks']);
    expect(sent.tracks[0]).toMatchObject({ source: 'audius', id: '9OrQaKk', title: '夜航' });

    await expect(addPlaylistTracks(3, { trackIds: [5, 0] })).resolves.toMatchObject({ added: 1 });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ trackIds: [5] });

    await expect(addPlaylistTracks(3, {})).rejects.toMatchObject({ status: 400 });
    await expect(addPlaylistTracks(0, { trackIds: [5] })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('replacePlaylistTracks PUT 整表替换，支持 trackIds/tracks 互斥与空数组清空', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return json(200, {
        data: {
          playlistId: 3,
          total: calls.length === 3 ? 0 : 2,
          playlist: {
            id: 3,
            name: '夜航',
            description: '通勤',
            trackCount: calls.length === 3 ? 0 : 2,
            createdAt: '2026-12-28T00:00:00Z',
            updatedAt: '2026-12-28T01:00:00Z',
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const byIds = await replacePlaylistTracks(3, { trackIds: [42, 7] });
    expect(calls[0]?.url).toBe(`${API_BASE}/library/playlists/3/tracks`);
    expect(calls[0]?.init?.method).toBe('PUT');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ trackIds: [42, 7] });
    expect(byIds).toEqual({
      playlistId: 3,
      total: 2,
      playlist: {
        id: 3,
        name: '夜航',
        description: '通勤',
        trackCount: 2,
        createdAt: '2026-12-28T00:00:00Z',
        updatedAt: '2026-12-28T01:00:00Z',
      },
    });

    await replacePlaylistTracks(3, { tracks: [track] });
    expect(calls[1]?.init?.method).toBe('PUT');
    const sent = JSON.parse(String(calls[1]?.init?.body));
    expect(Object.keys(sent)).toEqual(['tracks']);
    expect(sent.tracks[0]).toMatchObject({ source: 'audius', id: '9OrQaKk', title: '夜航' });

    /* 空数组是合法清空，必须照发而不是被当成“未给出字段”拒绝 */
    const cleared = await replacePlaylistTracks(3, { trackIds: [] });
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ trackIds: [] });
    expect(cleared.total).toBe(0);
    const clearedTracks = await replacePlaylistTracks(3, { tracks: [] });
    expect(JSON.parse(String(calls[3]?.init?.body))).toEqual({ tracks: [] });
    expect(clearedTracks.playlistId).toBe(3);

    /* 非法入参本地拦截，不再发请求 */
    const before = calls.length;
    await expect(replacePlaylistTracks(3, {})).rejects.toMatchObject({ status: 400 });
    await expect(replacePlaylistTracks(3, { trackIds: [], tracks: [] })).rejects.toMatchObject({
      status: 400,
    });
    await expect(replacePlaylistTracks(3, { trackIds: [0, 5] })).rejects.toMatchObject({ status: 400 });
    await expect(replacePlaylistTracks(3, { trackIds: [5, 5] })).rejects.toMatchObject({ status: 400 });
    await expect(
      replacePlaylistTracks(3, { tracks: [{ ...track, source: '  ' }] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(replacePlaylistTracks(3, { tracks: [track, { ...track }] })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      replacePlaylistTracks(3, {
        trackIds: Array.from({ length: MAX_PLAYLIST_TRACKS + 1 }, (_, i) => i + 1),
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(replacePlaylistTracks(0, { trackIds: [] })).rejects.toMatchObject({ status: 400 });
    expect(calls.length).toBe(before);
  });

  it('getQueue/saveQueue/clearQueue 走 /library/queue 并校验入参', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const bodies = [
      {
        data: {
          queue: { trackCount: 2, currentTrackId: 42, updatedAt: '2026-12-28T00:00:00Z' },
          tracks: [row],
        },
      },
      {
        data: {
          queue: { trackCount: 2, currentTrackId: 7, updatedAt: '2026-12-28T00:00:01Z' },
          tracks: [row],
        },
      },
      { data: { cleared: true, removed: 2 } },
      { data: { queue: { trackCount: 0, currentTrackId: null }, tracks: [] } },
    ];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return json(200, bodies[calls.length - 1]);
    });
    vi.stubGlobal('fetch', fetchMock);
    setToken('listener-token');

    const detail = await getQueue();
    expect(calls[0]?.url).toBe(`${API_BASE}/library/queue`);
    expect((calls[0]?.init?.headers as Headers).get('Authorization')).toBe('Bearer listener-token');
    expect(detail.queue).toEqual({
      trackCount: 2,
      currentTrackId: 42,
      updatedAt: '2026-12-28T00:00:00Z',
    });
    expect(detail.tracks).toEqual([row]);

    const saved = await saveQueue({ trackIds: [42, 7], currentTrackId: 7 });
    expect(calls[1]?.url).toBe(`${API_BASE}/library/queue`);
    expect(calls[1]?.init?.method).toBe('PUT');
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ trackIds: [42, 7], currentTrackId: 7 });
    expect(saved.queue).toEqual({
      trackCount: 2,
      currentTrackId: 7,
      updatedAt: '2026-12-28T00:00:01Z',
    });

    await expect(clearQueue()).resolves.toEqual({ cleared: true, removed: 2 });
    expect(calls[2]?.url).toBe(`${API_BASE}/library/queue`);
    expect(calls[2]?.init?.method).toBe('DELETE');

    /* 空队列合法；未给 currentTrackId 时请求体不带该字段 */
    await saveQueue({ trackIds: [] });
    expect(JSON.parse(String(calls[3]?.init?.body))).toEqual({ trackIds: [] });

    await expect(saveQueue({ trackIds: [42, 42] })).rejects.toMatchObject({ status: 400 });
    await expect(saveQueue({ trackIds: [0, 42] })).rejects.toMatchObject({ status: 400 });
    await expect(saveQueue({ trackIds: [42], currentTrackId: 7 })).rejects.toMatchObject({ status: 400 });
    await expect(saveQueue({ trackIds: [42], currentTrackId: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(saveQueue({ trackIds: null as unknown as number[] })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(4);
  });
});

describe('saveQueue · tracks/currentIndex 原始曲目路径', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('规范化曲目体并透传 currentIndex（含 null），本地先挡非法载荷', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return json(200, {
        data: {
          queue: { trackCount: 1, currentTrackId: 9, updatedAt: '2026-12-28T00:00:00Z' },
          tracks: [],
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    setToken('listener-token');

    const saved = await saveQueue({
      tracks: [{ ...track, album: '  夜航专辑  ', artwork: '  ' }],
      currentIndex: 0,
    });
    expect(saved.queue).toEqual({
      trackCount: 1,
      currentTrackId: 9,
      updatedAt: '2026-12-28T00:00:00Z',
    });
    expect(calls[0]?.url).toBe(`${API_BASE}/library/queue`);
    expect(calls[0]?.init?.method).toBe('PUT');
    expect((calls[0]?.init?.headers as Headers).get('Authorization')).toBe('Bearer listener-token');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      tracks: [
        {
          source: 'audius',
          id: '9OrQaKk',
          title: '夜航',
          artist: '山风团',
          duration: 187,
          previewOnly: true,
          lossless: false,
          album: '夜航专辑',
        },
      ],
      currentIndex: 0,
    });

    /* currentIndex 显式 null 原样上传（当前曲不在可同步子集里） */
    await saveQueue({ tracks: [track], currentIndex: null });
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      tracks: [musicTrackBody(track)],
      currentIndex: null,
    });

    const before = calls.length;
    await expect(saveQueue({})).rejects.toMatchObject({
      status: 400,
      message: 'trackIds 需要正整数数组',
    });
    await expect(
      saveQueue({ trackIds: [1], tracks: [track] } as unknown as Parameters<typeof saveQueue>[0]),
    ).rejects.toMatchObject({ status: 400, message: 'trackIds 与 tracks 只能传一种' });
    await expect(
      saveQueue({ tracks: [track], currentTrackId: 1, currentIndex: 0 }),
    ).rejects.toMatchObject({ status: 400, message: 'currentTrackId 与 currentIndex 只能传一种' });
    await expect(
      saveQueue({ tracks: null as unknown as ApiTrack[] }),
    ).rejects.toMatchObject({ status: 400, message: 'tracks 需要曲目数组' });
    await expect(saveQueue({ tracks: [] , currentIndex: 0 })).rejects.toMatchObject({
      status: 400,
      message: 'currentIndex 必须是队列内的位置',
    });
    await expect(saveQueue({ tracks: [track], currentIndex: 1 })).rejects.toMatchObject({
      status: 400,
      message: 'currentIndex 必须是队列内的位置',
    });
    await expect(saveQueue({ tracks: [track], currentIndex: -1 })).rejects.toMatchObject({
      status: 400,
      message: 'currentIndex 必须是队列内的位置',
    });
    await expect(saveQueue({ tracks: [track], currentIndex: 0.5 })).rejects.toMatchObject({
      status: 400,
      message: 'currentIndex 必须是队列内的位置',
    });
    await expect(
      saveQueue({ tracks: [{ ...track, source: '   ' }] }),
    ).rejects.toMatchObject({ status: 400, message: 'tracks 里每项都需要 source 与 id' });
    await expect(
      saveQueue({ tracks: [{ ...track, id: '' }] }),
    ).rejects.toMatchObject({ status: 400, message: 'tracks 里每项都需要 source 与 id' });
    await expect(saveQueue({ tracks: [track, { ...track }] })).rejects.toMatchObject({
      status: 400,
      message: 'tracks 不能包含重复曲目',
    });
    const tooMany = Array.from({ length: MAX_QUEUE_TRACKS + 1 }, (_, i) => ({
      ...track,
      id: `t${i}`,
    }));
    await expect(saveQueue({ tracks: tooMany, currentIndex: 0 })).rejects.toMatchObject({
      status: 400,
      message: `队列最多 ${MAX_QUEUE_TRACKS} 首`,
    });
    /* 全部本地校验失败都不该打网络 */
    expect(calls).toHaveLength(before);
  });
});

describe('队列播放状态字段（getQueue/saveQueue）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('getQueue 保留合法播放状态并取整进度；旧响应缺字段时不凭空补默认值', async () => {
    const bodies = [
      {
        data: {
          queue: {
            trackCount: 1,
            currentTrackId: 9,
            updatedAt: '2026-12-28T00:00:00Z',
            shuffle: true,
            repeat: 'one',
            playing: false,
            positionSeconds: 12.3456,
            volume: 30,
            muted: true,
          },
          tracks: [],
        },
      },
      {
        data: {
          queue: {
            trackCount: 1,
            currentTrackId: 9,
            updatedAt: '2026-12-28T00:00:00Z',
            shuffle: 'yes',
            repeat: 'loop',
            playing: 1,
            positionSeconds: -1,
            volume: 72.5,
            muted: null,
          },
          tracks: [],
        },
      },
      {
        data: {
          queue: { trackCount: 0, currentTrackId: null, updatedAt: null },
          tracks: [],
        },
      },
    ];
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => json(200, bodies[n++])),
    );
    setToken('listener-token');

    const full = await getQueue();
    expect(full.queue).toEqual({
      trackCount: 1,
      currentTrackId: 9,
      updatedAt: '2026-12-28T00:00:00Z',
      shuffle: true,
      repeat: 'one',
      playing: false,
      positionSeconds: 12.346,
      volume: 30,
      muted: true,
    });

    const invalid = await getQueue();
    expect(invalid.queue).toEqual({
      trackCount: 1,
      currentTrackId: 9,
      updatedAt: '2026-12-28T00:00:00Z',
    });
    expect(invalid.queue).not.toHaveProperty('shuffle');

    const legacy = await getQueue();
    expect(legacy.queue).toEqual({ trackCount: 0, currentTrackId: null, updatedAt: null });
  });

  it('saveQueue 透传并取整播放状态；非法值在本地 400 且不发请求', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        calls.push({ url: String(input), init });
        return json(200, {
          data: {
            queue: {
              trackCount: 0,
              currentTrackId: null,
              updatedAt: '2026-12-28T00:00:01Z',
              shuffle: true,
              repeat: 'off',
              playing: false,
              positionSeconds: 12.346,
              volume: 0,
              muted: true,
            },
            tracks: [],
          },
        });
      }),
    );
    setToken('listener-token');

    const saved = await saveQueue({
      tracks: [],
      currentIndex: null,
      shuffle: true,
      repeat: 'off',
      playing: false,
      positionSeconds: 12.3456,
      volume: 0,
      muted: false,
    });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      tracks: [],
      currentIndex: null,
      shuffle: true,
      repeat: 'off',
      playing: false,
      positionSeconds: 12.346,
      volume: 0,
      muted: false,
    });
    expect(saved.queue).toEqual({
      trackCount: 0,
      currentTrackId: null,
      updatedAt: '2026-12-28T00:00:01Z',
      shuffle: true,
      repeat: 'off',
      playing: false,
      positionSeconds: 12.346,
      volume: 0,
      muted: true,
    });

    const before = calls.length;
    await expect(
      saveQueue({ tracks: [], shuffle: 'yes' as unknown as boolean }),
    ).rejects.toMatchObject({ status: 400, message: 'shuffle 需要布尔值' });
    await expect(
      saveQueue({ tracks: [], repeat: 'loop' as unknown as 'all' }),
    ).rejects.toMatchObject({ status: 400, message: 'repeat 必须是 all、one 或 off' });
    await expect(
      saveQueue({ tracks: [], playing: 1 as unknown as boolean }),
    ).rejects.toMatchObject({ status: 400, message: 'playing 需要布尔值' });
    for (const bad of [-0.01, MAX_QUEUE_POSITION_SECONDS + 0.1, Number.NaN, Number.POSITIVE_INFINITY, '12']) {
      await expect(
        saveQueue({ tracks: [], positionSeconds: bad as unknown as number }),
      ).rejects.toMatchObject({ status: 400, message: 'positionSeconds 必须是 0 到 86400 之间的秒数' });
    }
    for (const bad of [72.5, -1, 101, '72']) {
      await expect(
        saveQueue({ tracks: [], volume: bad as unknown as number }),
      ).rejects.toMatchObject({ status: 400, message: 'volume 必须是 0 到 100 的整数' });
    }
    await expect(
      saveQueue({ tracks: [], muted: 'false' as unknown as boolean }),
    ).rejects.toMatchObject({ status: 400, message: 'muted 需要布尔值' });
    expect(calls).toHaveLength(before);
  });
});

describe('账户认证客户端', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requestEmailCode：POST /auth/email-code，trim 邮箱、归一化信封、保留限流/未启用错误', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const bodies = [
      json(200, { data: { sent: true, expiresInSeconds: 300 } }),
      json(200, { data: {} }),
      json(200, { data: { sent: false, expiresInSeconds: '120' } }),
      json(429, { error: '发送太频繁', code: 'rate_limited' }, { 'Retry-After': '25' }),
      json(503, { error: '邮箱服务未启用', code: 'service_unavailable' }),
    ];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return bodies[calls.length - 1] ?? json(500, { error: 'no more responses' });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(requestEmailCode('  fan@soforge.dev  ')).resolves.toEqual({
      sent: true,
      expiresInSeconds: 300,
    });
    expect(calls[0]?.url).toBe(`${API_BASE}/auth/email-code`);
    expect(calls[0]?.init?.method).toBe('POST');
    expect((calls[0]?.init?.headers as Headers).get('Authorization')).toBeNull();
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ email: 'fan@soforge.dev' });

    /* 缺 expiresInSeconds 落默认 300；sent:false 如实返回；字符串秒数归一成正整数 */
    await expect(requestEmailCode('fan@soforge.dev')).resolves.toEqual({
      sent: true,
      expiresInSeconds: 300,
    });
    await expect(requestEmailCode('fan@soforge.dev')).resolves.toEqual({
      sent: false,
      expiresInSeconds: 120,
    });

    const limited = await requestEmailCode('fan@soforge.dev').catch((e) => e);
    expect(limited).toBeInstanceOf(ApiError);
    expect(limited).toMatchObject({ status: 429, code: 'rate_limited', message: '发送太频繁' });
    expect((limited as ApiError).retryAfterMs).toBe(25_000);

    await expect(requestEmailCode('fan@soforge.dev')).rejects.toMatchObject({
      status: 503,
      code: 'service_unavailable',
      message: '邮箱服务未启用',
    });

    /* 空邮箱本地直接拒绝，不发网络 */
    await expect(requestEmailCode('   ')).rejects.toMatchObject({
      status: 400,
      code: 'bad_request',
      message: '需要邮箱地址',
    });
    expect(calls).toHaveLength(5);
  });

  it('loginWithEmailCode：POST /auth/login、归一化 user、缺令牌报 500、坏码保留 401 文案', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const bodies = [
      json(200, {
        data: {
          token: 'test-token-api-login',
          expiresAt: '2026-12-29T00:00:00Z',
          user: {
            id: '42',
            email: 'fan@soforge.dev',
            nickname: '乐迷阿岚',
            role: 'user',
            emailVerified: true,
            createdAt: '2026-12-28T00:00:00Z',
          },
        },
      }),
      json(200, { data: { token: '', user: { id: 42 } } }),
      json(401, { error: '验证码不正确或已过期', code: 'unauthenticated' }),
    ];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return bodies[calls.length - 1] ?? json(500, { error: 'no more responses' });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loginWithEmailCode('  fan@soforge.dev ', ' 123456 ')).resolves.toEqual({
      token: 'test-token-api-login',
      expiresAt: '2026-12-29T00:00:00Z',
      user: {
        id: 42,
        email: 'fan@soforge.dev',
        nickname: '乐迷阿岚',
        role: 'user',
        emailVerified: true,
        createdAt: '2026-12-28T00:00:00Z',
      },
    });
    expect(calls[0]?.url).toBe(`${API_BASE}/auth/login`);
    expect(calls[0]?.init?.method).toBe('POST');
    expect((calls[0]?.init?.headers as Headers).get('Authorization')).toBeNull();
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      email: 'fan@soforge.dev',
      code: '123456',
    });

    await expect(loginWithEmailCode('fan@soforge.dev', '123456')).rejects.toMatchObject({
      status: 500,
      code: 'internal_error',
      message: '登录响应缺少令牌',
    });
    await expect(loginWithEmailCode('fan@soforge.dev', '000000')).rejects.toMatchObject({
      status: 401,
      code: 'unauthenticated',
      message: '验证码不正确或已过期',
    });

    /* 空参本地拒绝，不发网络 */
    await expect(loginWithEmailCode('  ', '123456')).rejects.toMatchObject({
      status: 400,
      message: '需要 email 与 code',
    });
    await expect(loginWithEmailCode('fan@soforge.dev', '  ')).rejects.toMatchObject({
      status: 400,
      message: '需要 email 与 code',
    });
    expect(calls).toHaveLength(3);
  });

  it('fetchMe：带 Bearer 请求 /me，归一化 user 与 favorites；401 原样抛出', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const bodies = [
      json(200, {
        data: {
          user: {
            id: 42,
            email: 'fan@soforge.dev',
            nickname: '乐迷阿岚',
            role: 'user',
            emailVerified: true,
            createdAt: '2026-12-28T00:00:00Z',
          },
          favorites: 3,
        },
      }),
      json(200, { data: { user: {}, favorites: '7' } }),
      json(401, { error: '需要登录', code: 'unauthenticated' }),
    ];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return bodies[calls.length - 1] ?? json(500, { error: 'no more responses' });
    });
    vi.stubGlobal('fetch', fetchMock);
    setToken('me-token-1');

    await expect(fetchMe()).resolves.toEqual({
      user: {
        id: 42,
        email: 'fan@soforge.dev',
        nickname: '乐迷阿岚',
        role: 'user',
        emailVerified: true,
        createdAt: '2026-12-28T00:00:00Z',
      },
      favorites: 3,
    });
    expect(calls[0]?.url).toBe(`${API_BASE}/me`);
    expect(calls[0]?.init?.method ?? 'GET').toBe('GET');
    expect((calls[0]?.init?.headers as Headers).get('Authorization')).toBe('Bearer me-token-1');

    await expect(fetchMe()).resolves.toEqual({
      user: {
        id: 0,
        email: '',
        nickname: '',
        role: '',
        emailVerified: false,
        createdAt: '',
      },
      favorites: 7,
    });

    await expect(fetchMe()).rejects.toMatchObject({
      status: 401,
      code: 'unauthenticated',
      message: '需要登录',
    });
  });
});
