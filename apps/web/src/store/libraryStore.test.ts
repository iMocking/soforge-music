import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../data/music';
import type { ApiTrackRow } from '../lib/api';
import { toLocalTrack, type RemoteTrack } from '../lib/trackBridge';
import { mergeLibraryTracks, LIBRARY_PAGE_LIMIT, resetLibraryStore, useLibraryStore } from './libraryStore';

/* ==========================================================================
   入库目录装载（/catalog/tracks + /catalog/albums）与两半合并口径
   --------------------------------------------------------------------------
   锁的是数据层而不是界面：在飞去重、ready 复用、限流退避、两半区各自成败、
   失败不清空已有读数、专辑补取的缓存与在飞去重，以及 `mergeLibraryTracks`
   的远端键去重与顺序。取流地址必须由 `externalId` 拼出（落库行的数字主键打过去必 404）。
   ========================================================================== */

const store = () => useLibraryStore.getState();

/** 落库行：数字主键 + externalId，界面侧只应看见 `source:externalId` */
function row(i: number, over: Partial<ApiTrackRow> = {}): ApiTrackRow {
  return {
    id: i,
    source: 'itunes',
    externalId: `10${i}`,
    title: `入库曲 ${i}`,
    artist: '艺人甲',
    album: 'Discovery',
    duration: 300 + i,
    artworkUrl: `https://cdn.test/a${i}.jpg`,
    previewOnly: true,
    lossless: false,
    ...over,
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

function ok(data: unknown, headers?: Record<string, string>): Response {
  return json(200, { data }, headers);
}

/** 按 URL 分派的 fetch 桩，同时记下每条被打过的地址 */
function stubFetch(route: (url: string) => Response): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return route(url);
    }),
  );
  return calls;
}

const tracksOf = (calls: string[]) => calls.filter((c) => c.includes('/catalog/tracks'));
const albumsOf = (calls: string[]) => calls.filter((c) => c.includes('/catalog/albums'));

/** 两条半区都成功的默认桩 */
function happyRoutes(): (url: string) => Response {
  return (url) => {
    if (url.includes('/catalog/tracks')) {
      return ok({ tracks: [row(1), row(2)], total: 137, limit: LIBRARY_PAGE_LIMIT, offset: 0 });
    }
    if (url.includes('/catalog/albums')) {
      return ok({
        albums: [{ name: 'Discovery', artist: '艺人甲', trackCount: 2, artworkUrl: 'https://cdn.test/a1.jpg' }],
        total: 1,
        limit: LIBRARY_PAGE_LIMIT,
        offset: 0,
      });
    }
    return ok({});
  };
}

beforeEach(() => {
  resetLibraryStore();
  vi.unstubAllGlobals();
});

afterEach(() => {
  resetLibraryStore();
  vi.unstubAllGlobals();
});

describe('useLibraryStore.load', () => {
  it('两半都成功：行换算成界面曲目、专辑行原样留着，读数带上后端 total', async () => {
    const calls = stubFetch(happyRoutes());
    const res = await store().load();

    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.failure).toBeNull();
    expect(tracksOf(calls)).toHaveLength(1);
    expect(albumsOf(calls)).toHaveLength(1);
    /* limit 取满后端上限，不是默认的 50 */
    expect(tracksOf(calls)[0]).toContain(`limit=${LIBRARY_PAGE_LIMIT}`);

    const s = store();
    expect(s.tracks.map((t) => t.id)).toEqual(['itunes:101', 'itunes:102']);
    expect(s.tracks[0].album).toBe('Discovery');
    expect(s.tracksLeg).toEqual({ status: 'ready', error: null, retryAt: 0, total: 137 });
    expect(s.albumsLeg.status).toBe('ready');
    expect(s.albums.map((a) => a.name)).toEqual(['Discovery']);
    /* 取流地址必须由 externalId 拼：用落库行的数字 id 会 404 */
    expect((s.tracks[0] as RemoteTrack).remote.stream).toBe('/api/v1/tracks/101/stream?source=itunes');
  });

  it('同一帧两处调用只发一份请求；ready 之后再装载零请求；refresh 才重打', async () => {
    const calls = stubFetch(happyRoutes());
    const p1 = store().load();
    const p2 = store().load();
    expect(p1).toBe(p2);
    await Promise.all([p1, p2]);
    expect(calls).toHaveLength(2); // 两半各一条

    const reused = await store().load();
    expect(reused.reused).toBe(true);
    expect(reused.ok).toBe(true);
    expect(calls).toHaveLength(2);

    const forced = await store().refresh();
    expect(forced.reused).toBe(false);
    expect(calls).toHaveLength(4);
  });

  it('半区独立：曲目成功、专辑 500 时曲目读数照用，失败只落在专辑那条腿', async () => {
    const calls = stubFetch((url) => {
      if (url.includes('/catalog/albums')) return json(500, { error: 'boom', code: 'internal_error' });
      return happyRoutes()(url);
    });
    const res = await store().load();
    expect(res.ok).toBe(false);
    expect(res.failure?.kind).toBe('server');
    expect(res.tracks).toHaveLength(2);

    const s = store();
    expect(s.tracksLeg.status).toBe('ready');
    expect(s.albumsLeg.status).toBe('error');
    expect(s.albums).toEqual([]);

    /* 已成功的腿不再重打，只补失败那条 */
    const again = await store().load();
    expect(again.reused).toBe(false);
    expect(tracksOf(calls)).toHaveLength(1);
    expect(albumsOf(calls)).toHaveLength(2);
  });

  it('限流按后端 Retry-After 退避：窗口内不再打第二下，force 才突破', async () => {
    const calls = stubFetch((url) => {
      if (url.includes('/catalog/tracks')) {
        return json(429, { error: 'too many', code: 'rate_limited' }, { 'Retry-After': '30' });
      }
      return ok({ albums: [], total: 0, limit: LIBRARY_PAGE_LIMIT, offset: 0 });
    });
    const res = await store().load();
    expect(res.failure?.rateLimited).toBe(true);
    const s = store();
    expect(s.tracksLeg.status).toBe('error');
    expect(s.tracksLeg.retryAt).toBeGreaterThan(Date.now() + 25_000);
    expect(s.albumsLeg.status).toBe('ready');

    const skipped = await store().load();
    expect(skipped.reused).toBe(true);
    expect(tracksOf(calls)).toHaveLength(1);

    await store().refresh();
    expect(tracksOf(calls)).toHaveLength(2);
  });

  it('后端缺席（fetch 抛错）：说成 offline，已有读数一个都不掉', async () => {
    stubFetch(happyRoutes());
    await store().load();
    expect(store().tracks).toHaveLength(2);

    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')) as never);
    const res = await store().refresh();
    expect(res.ok).toBe(false);
    expect(res.failure?.kind).toBe('offline');
    expect(store().tracks).toHaveLength(2);
    expect(store().albums.map((a) => a.name)).toEqual(['Discovery']);
    /* 非限流失败不设闸门：下一次挂载（不带 force）就该能再试并恢复 */
    const retryCalls = stubFetch(happyRoutes());
    const retried = await store().load();
    expect(retried.ok).toBe(true);
    expect(tracksOf(retryCalls)).toHaveLength(1);
    expect(store().tracksLeg.status).toBe('ready');
  });

  it('脏响应收敛成空数组，不抛错也不冒充成功数据', async () => {
    stubFetch(() => ok({ tracks: null, total: -5, albums: 'nope' }));
    const res = await store().load();
    expect(res.ok).toBe(true);
    expect(store().tracks).toEqual([]);
    expect(store().albums).toEqual([]);
    expect(store().tracksLeg.total).toBe(0);
  });
});

describe('useLibraryStore.albumTracks', () => {
  it('按专辑名 + 歌手回后端补取整张专辑，成功结果同一轮只打一次接口', async () => {
    const calls = stubFetch((url) => {
      if (url.includes('/catalog/tracks')) {
        return ok({ tracks: [row(1), row(2)], total: 2, limit: LIBRARY_PAGE_LIMIT, offset: 0 });
      }
      return ok({ albums: [], total: 0 });
    });

    const res = await store().albumTracks('Discovery', '艺人甲');
    expect(res.failure).toBeNull();
    expect(res.tracks.map((t) => t.id)).toEqual(['itunes:101', 'itunes:102']);
    expect(tracksOf(calls)[0]).toContain('album=Discovery');
    expect(tracksOf(calls)[0]).toContain(encodeURIComponent('艺人甲'));

    const cached = await store().albumTracks('Discovery', '艺人甲');
    expect(cached.tracks).toBe(res.tracks);
    expect(tracksOf(calls)).toHaveLength(1);
  });

  it('歌手缺席时不带 artist 过滤；失败不写缓存，下次点击仍会重试', async () => {
    const calls = stubFetch((url) => {
      if (url.includes('/catalog/tracks')) return json(503, { error: '依赖不可用', code: 'dependency_unavailable' });
      return ok({});
    });
    const first = await store().albumTracks('Midnight', '');
    expect(first.tracks).toEqual([]);
    expect(first.failure?.kind).toBe('dependency');
    expect(tracksOf(calls)[0]).not.toContain('artist=');

    const second = await store().albumTracks('Midnight', '');
    expect(second.failure?.kind).toBe('dependency');
    expect(tracksOf(calls)).toHaveLength(2);
  });
});

describe('mergeLibraryTracks', () => {
  const live = (id: string, over: Partial<Parameters<typeof toLocalTrack>[0]> = {}): Track =>
    toLocalTrack({
      source: 'audius',
      id,
      title: `实时曲 ${id}`,
      artist: '艺人乙',
      duration: 100,
      previewOnly: false,
      lossless: false,
      ...over,
    });
  const stored = (i: number): Track =>
    toLocalTrack({
      source: 'itunes',
      id: `10${i}`,
      title: `入库曲 ${i}`,
      artist: '艺人甲',
      album: 'Discovery',
      duration: 300,
      previewOnly: true,
      lossless: false,
    });

  it('入库目录排在前面，实时批次只补没见过的键', () => {
    const merged = mergeLibraryTracks(
      [live('a1'), live('a2')],
      [stored(1), stored(2), live('a2', { album: 'Midnight' })],
    );
    expect(merged.map((t) => t.id)).toEqual(['itunes:101', 'itunes:102', 'audius:a2', 'audius:a1']);
    /* 撞键时保留先出现的那条（入库镜像），实时批次的另一套元数据不许把它换掉 */
    expect(merged[2].album).toBe('Midnight');
    /* 只在实时批次里的键仍进表，位置按批次顺序 */
    expect(merged[3].album).toBe('未知专辑');
  });

  it('本地夹具按裸 id 占位；脏条目与空输入被跳过', () => {
    const local = { id: 't1', title: '本地', artist: '本地', album: '万妖图录', dur: 1, liked: false } as Track;
    const merged = mergeLibraryTracks([local, null as never, { id: '' } as Track], [stored(1), undefined as never]);
    expect(merged.map((t) => t.id)).toEqual(['itunes:101', 't1']);
    expect(mergeLibraryTracks([], [])).toEqual([]);
    expect(mergeLibraryTracks(null as never, undefined as never)).toEqual([]);
  });
});
