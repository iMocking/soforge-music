import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRACKS, seededPlayerState } from '../test/fixtures';
import { API_BASE, clearToken, setToken, type ApiTrack } from '../lib/api';
import { remoteOf, toLocalTrack, type RemoteTrack } from '../lib/trackBridge';
import {
  awaitPendingSync,
  bootstrapFavorites,
  resetFavoritesBootstrap,
  seedLegacyFavorites,
  toggleTrackFavorite,
} from '../lib/favoritesSeed';
import { favoritePhaseOf, usePlaylistStore } from './playlistStore';
import { audioEngine } from '../lib/audioEngine';
import {
  CATALOG_LIMIT_DEFAULT,
  CATALOG_LIMIT_MAX,
  PERSIST_VERSION,
  STORAGE_KEY,
  createInitialData,
  currentTrackOf,
  legacyLikedKeys,
  recoverPosition,
  usePlayerStore,
} from './playerStore';

/* ==========================================================================
   曲库真源的一等公民化：空曲库 ↔ 后端列表
   --------------------------------------------------------------------------
   断言的是「数据层」而不是界面：真源在 state 里（`tracks`）、装载有门控（在飞去重 /
   已成功不重拉 / 限流退避）、失败绝不清空、位置按身份恢复、收藏对游客诚实。
   生产初始曲库为空，不回落任何本地 mock 曲目；后端此刻是停的，所以全部走 mock `fetch`。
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
    bitrateKbps: 320,
    previewOnly: false,
    lossless: false,
    ...over,
  };
}

function many(count: number): ApiTrack[] {
  return Array.from({ length: count }, (_, i) => apiTrack(i + 1));
}

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

const calls: Array<{ url: string; method: string; body?: string }> = [];

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: String(init?.method ?? 'GET').toUpperCase(),
        body: init?.body == null ? undefined : String(init.body),
      });
      return handler(url, init);
    }),
  );
}

function resetStore() {
  usePlayerStore.setState({ ...createInitialData() });
}

const store = () => usePlayerStore.getState();

beforeEach(() => {
  localStorage.clear();
  clearToken();
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ==========================================================================
   1. 后端缺席 → 空曲库，不回落任何本地 mock 曲目
   ========================================================================== */

describe('后端缺席时的空曲库态', () => {
  it('连不上（fetch 抛错）：曲库保持为空，失败状态可区分且不伪造可播内容', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    const res = await store().loadCatalog();
    expect(res.ok).toBe(false);
    expect(res.tracks).toEqual([]);
    expect(res.reused).toBe(false);

    const s = store();
    expect(s.catalogKind).toBe('empty');
    expect(s.catalogStatus).toBe('error');
    expect(s.tracks).toEqual([]);
    expect(s.order).toEqual([]);
    expect(currentTrackOf(s)).toBeNull();
    /* 失败形态要能区分「后端没起」和「没结果」，文案直接指向启动后端 */
    expect(res.failure?.kind).toBe('offline');
    expect(s.catalogError?.copy).toContain('后端已启动');
    /* 只有 429 才进闸门：「后端没起」不该被换算成「要等一分钟」（见 backoffMsOf） */
    expect(s.catalogRetryAt).toBeLessThanOrEqual(Date.now());

    /* 空曲库下播放动作全部安全 no-op，不会出现「正在播放却没有曲目」 */
    s.togglePlay();
    expect(store().playing).toBe(false);
    s.setPlaying(true);
    expect(store().playing).toBe(false);
    store().next(false);
    expect(store().idx).toBe(0);
    store().prev();
    store().seek(30);
    expect(store().time).toBe(0);

    /* 后端起来之后，同一个入口下一次调用就能接上，不必手动清状态 */
    stubFetch(async () => response(200, { data: { tracks: many(2) } }));
    const retry = await store().loadCatalog();
    expect(retry.ok).toBe(true);
    expect(retry.tracks).toHaveLength(2);
    expect(store().catalogStatus).toBe('ready');
    expect(store().playing).toBe(true);
    expect(currentTrackOf(store())?.id).toBe('audius:a1');
  });

  it('装载失败不清空已经落地的远端曲目', async () => {
    stubFetch(async () => response(200, { data: { tracks: many(3) } }));
    await store().loadCatalog();
    const before = store();
    expect(before.tracks.map((t) => t.id)).toEqual(['audius:a1', 'audius:a2', 'audius:a3']);
    expect(currentTrackOf(before)?.id).toBe('audius:a1');

    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    const res = await store().reloadCatalog();
    expect(res.ok).toBe(false);
    expect(res.failure?.kind).toBe('offline');
    const s = store();
    expect(s.tracks.map((t) => t.id)).toEqual(['audius:a1', 'audius:a2', 'audius:a3']);
    expect(s.catalogStatus).toBe('error');
    expect(currentTrackOf(s)?.id).toBe('audius:a1');
    store().next(false);
    expect(currentTrackOf(store())?.id).toBe('audius:a3');
  });

  it('同源代理回空 body 500：同一条「后端没起」的结论，空曲库不被填上假数据', async () => {
    stubFetch(async () => response(500, undefined));
    const res = await store().loadCatalog();
    expect(res.failure?.kind).toBe('offline');
    expect(res.failure?.code).toBe('proxy_unreachable');
    expect(store().tracks).toEqual([]);
    expect(store().catalogKind).toBe('empty');
  });

  it('后端活着但一条都没给：真源保持为空，记下「这次拿的是远端结果」', async () => {
    stubFetch(async () => response(200, { data: { tracks: [] } }));
    const res = await store().loadCatalog();
    expect(res.ok).toBe(true);
    expect(res.tracks).toEqual([]);
    const s = store();
    expect(s.tracks).toEqual([]);
    expect(s.order).toEqual([]);
    expect(s.catalogKind).toBe('remote');
    expect(s.catalogStatus).toBe('ready');
    expect(currentTrackOf(s)).toBeNull();
    expect(s.playing).toBe(false);
    /* 初始就是空曲库，没有曲目身份变化可抖 */
    expect(s.trackEpoch).toBe(0);
  });

  it('resetCatalog 清空曲库并回到空态，不保留任何曲目或队列锁定', () => {
    usePlayerStore.setState({ ...seededPlayerState(), queueLocked: true });
    const beforeEpoch = store().trackEpoch;
    store().resetCatalog();
    const s = store();
    expect(s.tracks).toEqual([]);
    expect(s.catalogKind).toBe('empty');
    expect(s.catalogStatus).toBe('idle');
    expect(s.catalogError).toBeNull();
    expect(s.order).toEqual([]);
    expect(s.idx).toBe(0);
    expect(s.time).toBe(0);
    expect(s.playing).toBe(false);
    expect(s.queueLocked).toBe(false);
    expect(s.resumeId).toBe('');
    expect(s.trackEpoch).toBe(beforeEpoch + 1);
    expect(currentTrackOf(s)).toBeNull();
  });
});

/* ==========================================================================
   2. trending 成功 → 真源换成远端
   ========================================================================== */

describe('trending 落地后的真源', () => {
  it('换掉真源、截断长度、当前曲目指向远端项且带取流地址', async () => {
    /* 实测 /trending 一次回 100+ 条且未必理会 limit，列表侧必须自己截 */
    stubFetch(async () => response(200, { data: { tracks: many(120) } }));

    const res = await store().loadCatalog();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${API_BASE}/trending?limit=${CATALOG_LIMIT_DEFAULT}`);
    expect(res.ok).toBe(true);

    const s = store();
    expect(s.catalogKind).toBe('remote');
    expect(s.catalogStatus).toBe('ready');
    expect(s.catalogLoadedAt).toBeGreaterThan(0);
    expect(s.catalogError).toBeNull();
    expect(s.tracks).toHaveLength(CATALOG_LIMIT_DEFAULT);
    expect(s.order).toEqual(Array.from({ length: CATALOG_LIMIT_DEFAULT }, (_, i) => i));

    const cur = currentTrackOf(s)!;
    expect(cur.id).toBe('audius:a1');
    const meta = remoteOf(cur);
    expect(meta?.key).toBe('audius:a1');
    expect(meta?.stream).toBe(`${API_BASE}/tracks/a1/stream?source=audius`);
    /* 界面要的字段都桥过来了 */
    expect(cur.title).toBe('远端曲 1');
    expect(cur.artist).toBe('艺人 1');
    expect(cur.dur).toBe(101);
    /* 本地那一首不在新表里 ⇒ 诚实回到 0 并抖一次 epoch 让时钟重装载 */
    expect(s.idx).toBe(0);
    expect(s.trackEpoch).toBe(1);
  });

  it('远端项进队列后能选、能播、能摘，且 idx 永不越界', async () => {
    const list = [toLocalTrack(apiTrack(1)), toLocalTrack(apiTrack(2)), toLocalTrack(apiTrack(3))] as RemoteTrack[];
    store().setTracks(list, 'remote');
    expect(store().tracks).toHaveLength(3);

    store().playTrackById('audius:a3');
    expect(currentTrackOf(store())?.id).toBe('audius:a3');
    expect(store().idx).toBe(2);

    /* 摘掉正在播的那首：位置退到新的队尾，不能指到不存在的下标 */
    expect(store().removeFromQueue('audius:a3')).toBe('removed');
    const s = store();
    expect(s.order.some((oi) => s.tracks[oi]?.id === 'audius:a3')).toBe(false);
    expect(s.idx).toBeLessThan(s.order.length);
    expect(currentTrackOf(s)?.id).toBe('audius:a2');
  });

  it('limit / genre 决定签名：切页面不重拉，换参数才重拉，force 才无视门控', async () => {
    stubFetch(async () => response(200, { data: { tracks: many(5) } }));

    await store().loadCatalog({ limit: 5, genre: 'jazz' });
    expect(calls[0]?.url).toContain('limit=5');
    expect(calls[0]?.url).toContain('genre=jazz');

    /* 已成功：组件重挂载 / 来回切页面都不该再打一次 */
    const cached = await store().loadCatalog({ limit: 5, genre: 'jazz' });
    expect(calls).toHaveLength(1);
    expect(cached.reused).toBe(true);
    expect(cached.ok).toBe(true);

    await store().loadCatalog({ limit: 8, genre: 'jazz' });
    expect(calls).toHaveLength(2);

    await store().reloadCatalog({ limit: 8, genre: 'jazz' });
    expect(calls).toHaveLength(3);

    /* limit 夹进后端能承受的范围 */
    await store().loadCatalog({ limit: 9999 });
    expect(calls[3]?.url).toContain(`limit=${CATALOG_LIMIT_MAX}`);
    await store().loadCatalog({ limit: 0 });
    expect(calls[4]?.url).toContain(`limit=${CATALOG_LIMIT_DEFAULT}`);
  });

  it('并发两个入口只发一个请求（在飞的那一个 promise 被复用）', async () => {
    let release!: (res: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    stubFetch(() => gate);

    const first = store().loadCatalog();
    const second = store().loadCatalog();
    /* 判重用的是模块级在飞记录：set({status:'loading'}) 要等 React 提交才可见 */
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
    expect(store().catalogStatus).toBe('loading');

    release(response(200, { data: { tracks: many(3) } }));
    const [a, b] = await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
    expect(a.tracks).toHaveLength(3);
    expect(b).toBe(a);

    /* 不同签名并发 ⇒ 各打各的，去重不能把两种列表混成一个 */
    let n = 0;
    stubFetch(async () => {
      n += 1;
      return response(200, { data: { tracks: many(n) } });
    });
    await Promise.all([store().loadCatalog({ limit: 2 }), store().loadCatalog({ limit: 4 })]);
    expect(calls.filter((c) => c.url.includes('/trending'))).toHaveLength(2);
  });

  it('远端列表落地时把 #soAudio 切进匿名 CORS 模式（否则远端流只能输出静音）', async () => {
    const el = document.createElement('audio');
    el.id = 'soAudio';
    document.body.appendChild(el);
    try {
      expect(el.getAttribute('crossorigin')).toBeNull();
      stubFetch(async () => response(200, { data: { tracks: many(2) } }));
      await store().loadCatalog();
      expect(el.crossOrigin).toBe('anonymous');
    } finally {
      document.body.innerHTML = '';
      audioEngine.resetEngine();
    }
  });
});

/* ==========================================================================
   3. 429：拿到服务端口径的等待时间，并在窗口内不再打第二下
   ========================================================================== */

describe('限流与退避闸门', () => {
  it('Retry-After 进文案、进状态，并挡住窗口内的第二次装载', async () => {
    stubFetch(async () =>
      response(429, { error: 'trending 请求过于频繁，请 45 秒后再试', code: 'rate_limited' }, { 'Retry-After': '45' }),
    );

    const res = await store().loadCatalog();
    expect(res.ok).toBe(false);
    expect(res.failure?.rateLimited).toBe(true);
    expect(res.failure?.retryAfterMs).toBe(45_000);
    /* 上屏的那句话要带服务端给的秒数，而不是笼统的「稍后再试」 */
    expect(res.failure?.copy).toContain('请求太频繁');
    expect(res.failure?.copy).toContain('45 秒');

    const s = store();
    expect(s.catalogStatus).toBe('error');
    expect(s.catalogError?.copy).toContain('45 秒');
    expect(s.catalogRetryAt).toBeGreaterThan(Date.now());
    /* 失败不清空真源：初始空曲库仍为空 */
    expect(s.tracks).toEqual([]);

    const gated = await store().loadCatalog();
    expect(calls).toHaveLength(1);
    expect(gated.reused).toBe(true);
    expect(gated.ok).toBe(false);
    expect(gated.failure?.retryAfterMs).toBe(45_000);

    /* 窗口过后自动放行 */
    usePlayerStore.setState({ catalogRetryAt: Date.now() - 1 });
    stubFetch(async () => response(200, { data: { tracks: many(4) } }));
    await store().loadCatalog();
    expect(calls).toHaveLength(1);
    expect(store().tracks).toHaveLength(4);
  });

  it('429 没给 Retry-After 时按分钟窗退避，force 重放仍然无视闸门', async () => {
    stubFetch(async () => response(429, { error: '太频繁', code: 'rate_limited' }));
    const res = await store().loadCatalog();
    expect(res.failure?.retryAfterMs).toBeNull();
    const wait = store().catalogRetryAt - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThanOrEqual(60_000);

    await store().reloadCatalog();
    expect(calls).toHaveLength(2);
  });
});

/* ==========================================================================
   4. 收藏链路：播放器只出键，playlistStore 是唯一真源
   --------------------------------------------------------------------------
   本轮把 wave-1 留在 `playerStore` 里的那套 `liked` / `toggleFavorite` / `refreshFavorites`
   整个退休，改写口收拢到 `lib/favoritesSeed.ts`。这里的断言因此分两类：
   「旧成员确实没了」（防止还有代码在写第二份收藏表）+「播种与出队确实对」。
   ========================================================================== */

describe('收藏链路（播放器退休 + gateway 出队）', () => {
  const key = 'audius:a7';
  let track: RemoteTrack;

  beforeEach(() => {
    track = toLocalTrack(apiTrack(7)) as RemoteTrack;
    expect(track.remote.key).toBe(key);
    store().setTracks([track], 'remote');
    usePlaylistStore.getState().resetLibrary();
    resetFavoritesBootstrap();
  });

  it('播放器状态里已无收藏成员：第二份收藏表不存在', () => {
    const s = store() as unknown as Record<string, unknown>;
    for (const gone of ['liked', 'favoriteRowIds', 'toggleLike', 'toggleFavorite', 'refreshFavorites']) {
      expect(s[gone]).toBeUndefined();
    }
    /* 取而代之的是一次性播种槽（内存态，取走即空） */
    expect(store().legacyLiked).toEqual([]);
  });

  it('游客点收藏：本机立刻亮心，格子 local-only，一个请求都不发', async () => {
    stubFetch(async () => response(200, { data: { tracks: [] } }));
    const res = toggleTrackFavorite(track);
    expect(res).toMatchObject({ liked: true, phase: 'local-only', syncable: true, auth: 'guest', key });
    expect(res?.status).toContain('仅本机');
    expect(usePlaylistStore.getState().favorites[key]).toBeTruthy();
    await awaitPendingSync();
    expect(calls).toHaveLength(0);
  });

  it('登录后收藏：进 pending → POST 整条 JSON 带回行 id → 取消走 DELETE /favorites/:rowId', async () => {
    setToken('listener-token');
    stubFetch(async (_url, init) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      if (method === 'POST') return response(201, { data: { id: 42 } });
      return response(200, { data: { removed: 1 } });
    });

    const on = toggleTrackFavorite(track);
    expect(on).toMatchObject({ liked: true, phase: 'pending', auth: 'member' });
    await awaitPendingSync();

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe(`${API_BASE}/library/favorites`);
    /* 远端行只有 source+externalId，元数据得由登记簿补出来，否则后端会 400 */
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({
      source: 'audius',
      id: 'a7',
      title: '远端曲 7',
      artist: '艺人 7',
      duration: 107,
      artwork: 'https://cdn.example/7.jpg',
    });
    expect(favoritePhaseOf(usePlaylistStore.getState(), key)).toBe('synced');

    const off = toggleTrackFavorite(track);
    expect(off?.liked).toBe(false);
    await awaitPendingSync();
    /* 取消用的是数字行 id，不是 `source:id`（后端只认前者） */
    const del = calls.find((c) => c.method === 'DELETE');
    expect(del?.url).toBe(`${API_BASE}/library/favorites/42`);
    expect(usePlaylistStore.getState().favorites[key]).toBeUndefined();
  });

  it('非远端夹具曲目（裸 key）：收藏记本机，永不出队', async () => {
    setToken('listener-token');
    stubFetch(async () => response(200, { data: { tracks: [] } }));
    const res = toggleTrackFavorite(TRACKS[0]);
    expect(res).toMatchObject({ liked: true, phase: 'local-only', syncable: false });
    expect(usePlaylistStore.getState().favorites.t1).toBeTruthy();
    await awaitPendingSync();
    expect(calls.filter((c) => c.url.includes('/library/favorites'))).toHaveLength(0);
  });

  it('旧存档的 liked 被一次性播种进新收藏集，且不会复活已取消的', async () => {
    /* 这一段模拟 rehydrate 的结果：`merge` 已经把 raw.liked 翻译成键数组（键的判定见
       playerStore.test.ts 的 legacyLikedKeys 用例），本层负责把它搬进 playlistStore 并抹掉槽 */
    usePlayerStore.setState({ legacyLiked: [key, 'itunes:x9', 't1', 'ghost'] });
    stubFetch(async () => response(200, { data: { tracks: [] } }));

    /* 远端键一律收（云端那行可能还没进当前曲库）；裸键只认曲库里真有的，`ghost`/`t1` 这种
       当前真源里查无此曲的键不进收藏集——沿用 wave-1 `sanitizeLiked` 的口径 */
    const seeded = seedLegacyFavorites();
    expect(seeded).toEqual([key, 'itunes:x9']);
    expect(usePlaylistStore.getState().favorites[key]).toBeTruthy();
    expect(usePlaylistStore.getState().favorites.t1).toBeUndefined();
    expect(usePlaylistStore.getState().favorites.ghost).toBeUndefined();
    /* 槽取走即空：第二次播种什么都没做，用户之后取消的收藏不会被老存档拉回来 */
    expect(store().legacyLiked).toEqual([]);
    expect(seedLegacyFavorites()).toEqual([]);

    usePlaylistStore.getState().setFavorite(key, false);
    expect(usePlaylistStore.getState().favorites[key]).toBeUndefined();
    expect(seedLegacyFavorites()).toEqual([]);
  });

  it('播种后再探到票：local-only 被 promote 进队并上传', async () => {
    usePlayerStore.setState({ legacyLiked: [key] });
    seedLegacyFavorites();
    expect(favoritePhaseOf(usePlaylistStore.getState(), key)).toBe('local-only');

    setToken('listener-token');
    stubFetch(async () => response(201, { data: { id: 88 } }));
    const boot = await bootstrapFavorites();
    expect(boot.auth).toBe('member');
    await awaitPendingSync();
    expect(favoritePhaseOf(usePlaylistStore.getState(), key)).toBe('synced');
    expect(calls.some((c) => c.method === 'POST' && c.url === `${API_BASE}/library/favorites`)).toBe(true);
  });

  it('bootstrap 只在有票时对齐；游客态一个请求都不发', async () => {
    stubFetch(async () => response(200, { data: { tracks: [] } }));
    const boot = await bootstrapFavorites();
    expect(boot).toMatchObject({ auth: 'guest', reconciled: false });
    expect(calls).toHaveLength(0);
  });

  it('云端并集落地：只在服务端存在的那条收藏被补进本机，并记下行 id', async () => {
    setToken('listener-token');
    stubFetch(async () =>
      response(200, {
        data: {
          tracks: [
            { id: 9, source: 'itunes', externalId: 'x9', title: '云端收藏', artist: '某人', duration: 200 },
            { id: 0, source: 'itunes', externalId: 'bad', title: '脏行', artist: '', duration: 0 },
            { id: 10, source: 'itunes', externalId: '', title: '没 id', artist: '', duration: 0 },
          ],
        },
      }),
    );
    const boot = await bootstrapFavorites();
    expect(boot.reconciled).toBe(true);
    const lib = usePlaylistStore.getState();
    expect(lib.favorites['itunes:x9']).toBeTruthy();
    /* 行 id 不合法 / 键不合法的行被 gateway 挡在门外，不会污染收藏表 */
    expect(Object.keys(lib.favorites)).toEqual(['itunes:x9']);
    expect(favoritePhaseOf(lib, 'itunes:x9')).toBe('synced');
  });

  it('掉票（401）降级成 guest，本机已点的赞一条都不丢', async () => {
    /* 先在本机攒两条远端键（都没上传过，纯本机态） */
    seedLegacyFavorites({ keys: [key, 'itunes:x9'] });
    setToken('expired-token');
    stubFetch(async () => response(401, { error: '需要登录', code: 'unauthenticated' }));

    const boot = await bootstrapFavorites({ force: true });
    expect(boot.reconciled).toBe(true);
    const lib = usePlaylistStore.getState();
    /* 「拿不到云端列表」不等于「云端一条都没收藏」：这是 wave-1 那条断言的继承者 */
    expect(lib.auth).toBe('guest');
    expect(lib.favorites[key]).toBeTruthy();
    expect(lib.favorites['itunes:x9']).toBeTruthy();
  });

  it('后端完全没起（fetch 抛 TypeError）：播种与点赞照常，收藏不退化成错误', async () => {
    setToken('listener-token');
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    const boot = await bootstrapFavorites();
    expect(boot.auth).toBe('member');
    const res = toggleTrackFavorite(track);
    expect(res?.liked).toBe(true);
    await awaitPendingSync();
    const lib = usePlaylistStore.getState();
    expect(lib.favorites[key]).toBeTruthy();
    /* 连不上是 offline/server 侧的失败，格子进 failed 并带退避，不是 local-only 也不是 synced */
    expect(['failed', 'pending']).toContain(favoritePhaseOf(lib, key));
  });
});

/* ==========================================================================
   5. 位置恢复：按身份，而不是按下标
   ========================================================================== */

describe('播放位置恢复', () => {
  it('recoverPosition 的三种情形：命中、没命中（留给下一次装载）、纯下标夹紧', () => {
    const empty = createInitialData();
    expect(empty.tracks).toEqual([]);
    /* 生产初始空曲库：所有身份都只能留在 resumeId，下标诚实回零 */
    expect(recoverPosition({ currentId: 't6', idx: 0 }, empty)).toEqual({ idx: 0, resumeId: 't6' });
    expect(recoverPosition({ currentId: 'audius:a3', idx: 3 }, empty)).toEqual({ idx: 0, resumeId: 'audius:a3' });
    expect(recoverPosition({ idx: 9999 }, empty).idx).toBe(0);

    /* 已有曲目表时：命中按身份定位，纯下标夹紧到末位 */
    const seeded = seededPlayerState();
    expect(recoverPosition({ currentId: 't6', idx: 0 }, seeded)).toEqual({ idx: 5, resumeId: '' });
    expect(recoverPosition({ currentId: 'audius:a3', idx: 3 }, seeded)).toEqual({ idx: 0, resumeId: 'audius:a3' });
    expect(recoverPosition({ idx: 9999 }, seeded).idx).toBe(7);
    expect(recoverPosition({ idx: -9 }, seeded).idx).toBe(0);
    /* 坏 currentId 不该把位置搞成 NaN */
    expect(recoverPosition({ currentId: 42, idx: 2 }, seeded)).toEqual({ idx: 2, resumeId: '' });
    expect(recoverPosition({ currentId: '  ' }, seeded)).toEqual({ idx: 0, resumeId: '' });
  });

  it('播种槽保留远端键，也保留本地演示键（收藏集不再区分来源）', () => {
    const keys = legacyLikedKeys({
      'audius:a1': true,
      'itunes:x2': false,
      t3: false,
      ghost: true,
      'bad:': true,
      ':nope': true,
      '': true,
      ' t4 ': true,
    });
    /* true 的都要（远端与裸键同权，取消收藏时两边都走得通），脏键与 false 全丢 */
    expect(keys).toEqual(['audius:a1', 'ghost', 't4']);

    /* 旧存档被写坏成上万条时也要封顶，别把内存撑爆 */
    const flooded: Record<string, boolean> = {};
    for (let i = 0; i < 900; i++) flooded[`audius:f${i}`] = true;
    expect(legacyLikedKeys(flooded)).toHaveLength(512);
  });

  it('v2 老存档（只有 idx）不再映射到已删除的本地曲目表，空曲库下标回零并把信封升到 v3', async () => {
    vi.resetModules();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { idx: 3, theme: 'ember' }, version: 2 }));
    const mod = await import('./playerStore');
    const s = mod.usePlayerStore.getState();
    expect(s.idx).toBe(0);
    expect(s.tracks).toEqual([]);
    expect(s.catalogKind).toBe('empty');
    expect(mod.currentTrackOf(s)).toBeNull();
    expect(s.resumeId).toBe('');
    const envelope = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as {
      version: number;
      state: { currentId: string; idx: number };
    };
    expect(envelope.version).toBe(PERSIST_VERSION);
    expect(envelope.state.currentId).toBe('');
  });

  it('存档里的远端键在重水合时诚实回零，等 trending 落地再续上同一首', async () => {
    vi.resetModules();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { idx: 3, currentId: 'audius:a3' }, version: PERSIST_VERSION }),
    );
    const mod = await import('./playerStore');
    const hydrated = mod.usePlayerStore.getState();
    /* 此刻真源为空：没有当前曲目，身份留着等远端列表落地 */
    expect(hydrated.idx).toBe(0);
    expect(hydrated.tracks).toEqual([]);
    expect(mod.currentTrackOf(hydrated)).toBeNull();
    expect(hydrated.resumeId).toBe('audius:a3');

    stubFetch(async () => response(200, { data: { tracks: many(6) } }));
    await mod.usePlayerStore.getState().loadCatalog({ limit: 6 });
    const s = mod.usePlayerStore.getState();
    expect(s.idx).toBe(2);
    expect(mod.currentTrackOf(s)?.id).toBe('audius:a3');
    /* 兑现完就把键交还，之后的落盘反映真实在播的曲目 */
    expect(s.resumeId).toBe('');
    const envelope = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as {
      version: number;
      state: { currentId: string; idx: number };
    };
    expect(envelope.version).toBe(PERSIST_VERSION);
    expect(envelope.state.currentId).toBe('audius:a3');
    /* 待恢复身份是内存态：不该进信封 */
    expect('resumeId' in envelope.state).toBe(false);
  });

  it('装载失败后空曲库不会留下越界当前曲目；已有曲目表时坏 idx 兜回队首', async () => {
    stubFetch(async () => response(503, { error: '音源未启用', code: 'dependency_unavailable' }));
    await store().loadCatalog({ genre: 'ambient' });
    expect(store().catalogError?.kind).toBe('dependency');
    usePlayerStore.setState({ idx: 99 });
    /* 空曲库没有可指向的曲目 */
    expect(currentTrackOf(store())).toBeNull();
    expect(store().tracks).toEqual([]);

    usePlayerStore.setState({ ...seededPlayerState(), idx: 99 });
    expect(currentTrackOf(store())?.id).toBe('t1');
  });
});
