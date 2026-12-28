import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRACKS } from '../test/fixtures';
import { API_BASE, FAVORITES_PATH, clearToken, setToken, type ApiTrack, type ApiTrackRow } from './api';
import { classifySyncError } from './favoritesSync';
import {
  FAVORITES_LIST_LIMIT,
  authStateOf,
  favoriteApiOf,
  favoriteSeedOf,
  favoritesGateway,
  registerFavoriteTracks,
  resetFavoriteMeta,
  seedForCatalog,
} from './favoritesGateway';
import { toLocalTrack, type RemoteTrack } from './trackBridge';

/* ==========================================================================
   收藏接线层（api.ts ↔ favoritesSync 状态机）
   --------------------------------------------------------------------------
   后端是停的（127.0.0.1:9000 拒绝连接），所以三条路径全部用 stub fetch 演：
   游客 401 必须是「掉票」而不是「云端没收藏」，add 必须发得出字段够全的整条 JSON，
   裸 key（本地演示曲目 t1..t8）永远换不出 seed——它不该排进同步队列。
   ========================================================================== */

function apiTrack(i: number, over: Partial<ApiTrack> = {}): ApiTrack {
  return {
    source: 'audius',
    id: `a${i}`,
    title: `远端曲 ${i}`,
    artist: `艺人 ${i}`,
    album: `专辑 ${i}`,
    duration: 100 + i,
    artwork: `https://cdn.example/${i}.jpg`,
    license: 'CC-BY',
    bitrateKbps: 320,
    previewOnly: i % 3 === 0,
    lossless: i % 2 === 0,
    ...over,
  };
}

/** 落库行：字段名与 ApiTrack 不同形（externalId / artworkUrl），这正是 gateway 存在的理由 */
function row(id: number, source: string, externalId: string, over: Partial<ApiTrackRow> = {}): ApiTrackRow {
  return {
    id,
    source,
    externalId,
    title: `云端收藏 ${externalId}`,
    artist: '云端艺人',
    album: '云端专辑',
    duration: 210,
    artworkUrl: `https://cdn.example/${externalId}.jpg`,
    previewOnly: false,
    lossless: true,
    bitrateKbps: 128,
    ...over,
  };
}

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

const calls: Array<{ url: string; method: string; body: string }> = [];

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: String(init?.method ?? 'GET').toUpperCase(), body: String(init?.body ?? '') });
      return handler(url, init);
    }),
  );
}

const gateway = () => favoritesGateway();
const favoritesUrl = `${API_BASE}${FAVORITES_PATH}`;

beforeEach(() => {
  localStorage.clear();
  clearToken();
  resetFavoriteMeta();
});

afterEach(() => {
  vi.unstubAllGlobals();
  calls.length = 0;
});

describe('favoritesGateway.list', () => {
  it('落库行换算成 {id,key}，并按身份丢脏行', async () => {
    setToken('ticket-1');
    stubFetch(() =>
      response(200, {
        data: {
          tracks: [
            row(7, 'audius', 'a1'),
            /* 没有数字行 id ⇒ 取消收藏发不出去，丢掉 */
            { ...row(0, 'audius', 'a2') },
            /* 裸 externalId（source 空）⇒ 拼出来的 key 没有远端身份，丢掉 */
            row(9, '', 'a3'),
            /* 同 key 重复行（upsert 竞态）⇒ 只留第一条 */
            row(10, 'audius', 'a1'),
            row(11, 'netmusic', 'n9'),
          ],
        },
      }),
    );

    const rows = await gateway().list();
    expect(rows).toEqual([
      { id: 7, key: 'audius:a1' },
      { id: 11, key: 'netmusic:n9' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe(`${favoritesUrl}?limit=${FAVORITES_LIST_LIMIT}`);
  });

  it('游客 401 原样抛 ApiError：上层要认成「掉票」而不是「云端没收藏」', async () => {
    stubFetch(() => response(401, { error: '请先登录', code: 'unauthenticated' }));

    await expect(gateway().list()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
  });

  it('403 与 429 也原样透传，分类交给 classifySyncError', async () => {
    stubFetch(() => response(403, { error: '无权访问', code: 'forbidden' }));
    const denied = await gateway()
      .list()
      .then(() => null)
      .catch((err) => classifySyncError(err));
    expect(denied).toMatchObject({ kind: 'forbidden', status: 403 });

    stubFetch(() => response(429, { error: '慢一点', code: 'rate_limited' }, { 'Retry-After': '3' }));
    const limited = await gateway()
      .list()
      .then(() => null)
      .catch((err) => classifySyncError(err));
    expect(limited).toMatchObject({ kind: 'rate-limited', status: 429, retryAfterMs: 3000 });
  });

  it('后端没起（fetch 抛 TypeError）收敛成 offline，不会冒泡成未处理拒绝', async () => {
    stubFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const info = await gateway()
      .list()
      .then(() => null)
      .catch((err) => classifySyncError(err));
    expect(info).toMatchObject({ kind: 'offline' });
  });
});

describe('favoritesGateway.add', () => {
  const seedOf = (api: ApiTrack) => favoriteSeedOf(toLocalTrack(api));

  it('登记过的曲目：发整条 musicTrackBody（含 artwork / 音质 / previewOnly），回服务端行 id', async () => {
    setToken('ticket-1');
    const api = apiTrack(2);
    const seed = seedOf(api);
    expect(seed).toEqual({ source: 'audius', id: 'a2', title: '远端曲 2', artist: '艺人 2', album: '专辑 2', duration: 102 });

    stubFetch(() => response(201, { data: row(42, 'audius', 'a2') }));
    await expect(gateway().add(seed!)).resolves.toBe(42);

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(favoritesUrl);
    const body = JSON.parse(calls[0].body) as ApiTrack;
    /* 远端行只有 source + externalId 时字段不全 ⇒ 靠登记簿把整条补回来 */
    expect(body).toMatchObject({
      source: 'audius',
      id: 'a2',
      title: '远端曲 2',
      artist: '艺人 2',
      album: '专辑 2',
      duration: 102,
      artwork: 'https://cdn.example/2.jpg',
      license: 'CC-BY',
      bitrateKbps: 320,
      previewOnly: false,
      lossless: true,
    });
    /* 前端自己的字段不许漏进后端契约 */
    expect(body).not.toHaveProperty('remote');
    expect(body).not.toHaveProperty('wave');
    expect(body).not.toHaveProperty('detailUrl');
  });

  it('没登记过的 seed：按 seed 现拼一份最小合法体，而不是空手撞 400', async () => {
    setToken('ticket-1');
    stubFetch(() => response(201, { data: { id: 5 } }));
    await expect(gateway().add({ source: 'netmusic', id: 'n7' })).resolves.toBe(5);
    const body = JSON.parse(calls[0].body) as ApiTrack;
    expect(body).toMatchObject({
      source: 'netmusic',
      id: 'n7',
      title: 'netmusic:n7',
      artist: '',
      duration: 0,
      previewOnly: false,
      lossless: false,
    });
  });

  it('裸 key 在本地就被挡下（0 请求），抛的形状与 api.ts 一致', async () => {
    setToken('ticket-1');
    stubFetch(() => response(201, { data: row(1, 'x', 'y') }));
    const err = await gateway()
      .add({ source: '', id: 't1' })
      .then(() => null)
      .catch((e) => e);
    expect(err).toMatchObject({ status: 400, code: 'bad_request' });
    expect(classifySyncError(err).kind).toBe('bad-request');
    expect(calls).toHaveLength(0);
  });

  it('服务端没回行 id ⇒ 记 0（删除时走 list 回填），不是失败', async () => {
    setToken('ticket-1');
    stubFetch(() => response(201, { data: { source: 'audius', externalId: 'a1' } }));
    await expect(gateway().add({ source: 'audius', id: 'a1' })).resolves.toBe(0);
  });

  it('落库行的字段会覆盖登记簿，下次 add 直接带云端那份', async () => {
    setToken('ticket-1');
    stubFetch(() => response(201, { data: row(42, 'audius', 'a1', { title: '改名后的曲', artworkUrl: 'https://cdn.example/new.jpg' }) }));
    await gateway().add({ source: 'audius', id: 'a1', title: '旧名' });
    expect(favoriteApiOf('audius:a1')?.title).toBe('改名后的曲');
    expect(favoriteApiOf('audius:a1')?.artwork).toBe('https://cdn.example/new.jpg');
  });
});

describe('favoritesGateway.remove', () => {
  it('只认数字行 id，路径带上它', async () => {
    setToken('ticket-1');
    stubFetch(() => response(200, { data: { removed: 42 } }));
    await expect(gateway().remove(42)).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ url: `${favoritesUrl}/42`, method: 'DELETE' });
  });

  it('404 原样抛出：状态机把它当幂等成功，不需要这里翻译', async () => {
    setToken('ticket-1');
    stubFetch(() => response(404, { error: '没有这条收藏', code: 'not_found' }));
    const info = await gateway()
      .remove(99)
      .then(() => null)
      .catch((err) => classifySyncError(err));
    expect(info).toMatchObject({ kind: 'not-found', status: 404 });
  });
});

describe('favoriteSeedOf', () => {
  it('本地演示曲目（裸 key）给不出 seed —— 裸 key 永不出队', () => {
    for (const t of TRACKS) expect(favoriteSeedOf(t)).toBeUndefined();
    expect(favoriteSeedOf({ ...TRACKS[0], id: '' })).toBeUndefined();
    expect(favoriteSeedOf(null)).toBeUndefined();
    expect(favoriteSeedOf(undefined)).toBeUndefined();
  });

  it('远端曲目给出带文案的 seed，并把整条 JSON 记进登记簿', () => {
    const track = toLocalTrack(apiTrack(1)) as RemoteTrack;
    const seed = favoriteSeedOf(track);
    expect(seed).toEqual({
      source: 'audius',
      id: 'a1',
      title: '远端曲 1',
      artist: '艺人 1',
      album: '专辑 1',
      duration: 101,
    });
    expect(favoriteApiOf('audius:a1')).toMatchObject({ artwork: 'https://cdn.example/1.jpg', previewOnly: false, lossless: false });
  });

  it('id 带冒号但没有 remote 元数据时，从 key 反解出身份（单测与二次映射的形态）', () => {
    const loose = { ...TRACKS[0], id: 'netmusic:777', title: '手拼曲', artist: '', album: '', dur: 0 };
    const seed = favoriteSeedOf(loose);
    expect(seed).toEqual({ source: 'netmusic', id: '777', title: '手拼曲' });
  });

  it('坏 key（首尾冒号 / 空段）一律给不出 seed', () => {
    for (const id of [':a1', 'audius:', '  ', 'nocolon']) {
      expect(favoriteSeedOf({ ...TRACKS[0], id })).toBeUndefined();
    }
  });
});

describe('seedForCatalog / registerFavoriteTracks / authStateOf', () => {
  it('按 key 查表：命中给 seed，云端多出来的键查不到就留本机', () => {
    const catalog = [toLocalTrack(apiTrack(1)), TRACKS[0]];
    registerFavoriteTracks(catalog);
    const seedFor = seedForCatalog(catalog);
    expect(seedFor('audius:a1')).toMatchObject({ source: 'audius', id: 'a1' });
    /* 本地演示曲目在表里，但它没有远端身份 */
    expect(seedFor('t1')).toBeUndefined();
    /* 别的设备点的赞，当前 24 条里没有 ⇒ 先不排队，不编造身份 */
    expect(seedFor('netmusic:zzz')).toBeUndefined();
  });

  it('登记簿里的整条 JSON 能兜住「不在当前曲库」的 key', () => {
    registerFavoriteTracks([toLocalTrack(apiTrack(3))]);
    const seedFor = seedForCatalog([]);
    expect(seedFor('audius:a3')).toMatchObject({ source: 'audius', id: 'a3', title: '远端曲 3', duration: 103 });
  });

  it('有票算 member、没票算 guest；unknown 只留给「还没探过」', () => {
    expect(authStateOf()).toBe('guest');
    setToken('ticket-9');
    expect(authStateOf()).toBe('member');
    clearToken();
    expect(authStateOf()).toBe('guest');
  });

  it('登记簿有容量上限，按插入序淘汰（坏输入不进表）', () => {
    const big = Array.from({ length: 500 }, (_, i) => toLocalTrack(apiTrack(i + 1, { id: `cap${i}` })));
    registerFavoriteTracks(big);
    expect(favoriteApiOf('audius:cap0')).toBeUndefined();
    expect(favoriteApiOf('audius:cap499')).toMatchObject({ id: 'cap499' });
    /* 本地演示曲目没有 source，不该占位 */
    registerFavoriteTracks(TRACKS);
    expect(favoriteApiOf('t1')).toBeUndefined();
  });
});
