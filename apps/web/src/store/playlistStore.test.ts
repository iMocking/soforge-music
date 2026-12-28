import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FREQUENT_HALF_LIFE_MS,
  FREQUENT_LIMIT,
  MAX_FAVORITES,
  MAX_KEYS_PER_PLAYLIST,
  MAX_PLAYLISTS,
  MAX_PLAYLIST_NAME,
  MAX_PLAYLIST_TOMBSTONES,
  PLAYLIST_PERSIST_VERSION,
  PLAYLIST_STORAGE_KEY,
  RECENT_CAP,
  SYSTEM_DEFAULT_ID,
  SYSTEM_FAVORITES_ID,
  SYSTEM_FREQUENT_ID,
  USER_PLAYLIST_PREFIX,
  cardOf,
  cleanPlaylistName,
  createInitialPlaylistData,
  createPlaylistStore,
  decidePlay,
  defaultKeys,
  favoriteKeys,
  favoritePhaseOf,
  favoriteStatusText,
  frequentKeys,
  frequentRows,
  frequentScoreOf,
  isReservedPlaylist,
  isUserPlaylistId,
  keysOfPlaylist,
  migratePlaylistState,
  playlistCards,
  resolvePlaylist,
  resolveTracks,
  sanitizeFavorites,
  sanitizePlaylistState,
  sanitizePlaylistTombstones,
  sanitizePlaylists,
  sanitizePlayStats,
  spinThresholdMs,
  syncSummary,
  usePlaylistStore,
  type PlaylistDataState,
  type PlaylistState,
} from './playlistStore';
import type { FavoriteRemoteRow, FavoriteSeed, FavoritesGateway } from '../lib/favoritesSync';

const T0 = 1_700_000_000_000;
const DAY = FREQUENT_HALF_LIFE_MS / 14; // 一天

/** 只依赖 `{ id }`：本层不该关心 Track 的形状 */
const CATALOG = [{ id: 't1' }, { id: 't2' }, { id: 'netmusic:900' }, { id: 'netmusic:901' }, { id: 'qq:77' }];
const CATALOG_KEYS = CATALOG.map((t) => t.id);

function seedOf(key: string): FavoriteSeed {
  const at = key.indexOf(':');
  return { source: key.slice(0, at), id: key.slice(at + 1), title: '雾中列车', duration: 213 };
}

function memoryStorage(): StateStorageLike {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (name: string) => map.get(name) ?? null,
    setItem: (name: string, value: string) => {
      map.set(name, value);
    },
    removeItem: (name: string) => {
      map.delete(name);
    },
  };
}

interface StateStorageLike {
  map: Map<string, string>;
  getItem: (n: string) => string | null;
  setItem: (n: string, v: string) => void;
  removeItem: (n: string) => void;
}

function fresh(name = 'playlist-test') {
  const storage = memoryStorage();
  const store = createPlaylistStore({ storage: storage as never });
  store.getState().resetLibrary();
  return { store, storage, name };
}

const stateOf = (s: PlaylistState | PlaylistDataState): PlaylistDataState => s as PlaylistDataState;

describe('基线与保留字', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
  });

  it('初始是空库：系统三单恒在，自建为零', () => {
    const s = usePlaylistStore.getState();
    expect(s.playlists).toEqual([]);
    expect(s.favorites).toEqual({});
    expect(s.playStats).toEqual({});
    expect(s.playSession).toBeNull();
    expect(s.auth).toBeNull();
    expect(s.sync.entries).toEqual({});
    const cards = playlistCards(stateOf(s), CATALOG, { now: T0 });
    expect(cards.map((c) => c.id)).toEqual([SYSTEM_DEFAULT_ID, SYSTEM_FAVORITES_ID, SYSTEM_FREQUENT_ID]);
    expect(cards.map((c) => c.name)).toEqual(['默认', '收藏', '常听']);
    expect(cards.map((c) => c.deletable)).toEqual([false, false, false]);
  });

  it('存档键与 playerStore 各自独立，版本从 1 起步', () => {
    expect(PLAYLIST_STORAGE_KEY).toBe('soforge-music-playlists-v1');
    /* playerStore 用的是 soforge-music-design-v1 / v3，这里既不共用键也不共用版本号 */
    expect(PLAYLIST_STORAGE_KEY).not.toBe('soforge-music-design-v1');
    expect(PLAYLIST_PERSIST_VERSION).toBe(1);
  });

  it('保留 id 不可创建、不可删；自建 id 一律带 pl- 前缀', () => {
    for (const id of ['default', 'favorites', 'frequent', 'pl-default']) {
      expect(isReservedPlaylist(id) || isUserPlaylistId(id)).toBe(true);
    }
    expect(isReservedPlaylist('favorites')).toBe(true);
    expect(isUserPlaylistId('favorites')).toBe(false);
    expect(isUserPlaylistId('pl-abc')).toBe(true);
    expect(isUserPlaylistId('')).toBe(false);
    expect(isUserPlaylistId('pl-')).toBe(true);
  });
});

describe('歌单派生（四类各走一条）', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
  });

  it('默认歌单 = 当前曲库顺序，不复制数据、长度跟着曲库走', () => {
    expect(defaultKeys(CATALOG)).toEqual(CATALOG_KEYS);
    expect(defaultKeys([])).toEqual([]);
    /* 曲库换了（少一首 + 一首脏 id）也不需要动存档 */
    expect(defaultKeys([{ id: 'x' }, { id: '' }, CATALOG[0], { id: 'x' }] as never)).toEqual(['x', 't1']);
    const s = usePlaylistStore.getState();
    const r = resolvePlaylist(stateOf(s), SYSTEM_DEFAULT_ID, CATALOG, T0);
    expect(r.found).toBe(true);
    expect(r.tracks).toEqual(CATALOG);
    expect(cardOf(stateOf(s), SYSTEM_DEFAULT_ID, CATALOG)?.count).toBe(CATALOG.length);
  });

  it('收藏按加入时间倒序，且解析当前曲库时如实报告缺失数', () => {
    const st = usePlaylistStore.getState();
    st.setFavorite('qq:77', true, { now: T0, seed: seedOf('qq:77') });
    st.setFavorite('t2', true, { now: T0 + 1000 });
    st.setFavorite('netmusic:900', true, { now: T0 + 500 });
    const s = stateOf(usePlaylistStore.getState());
    expect(favoriteKeys(s.favorites)).toEqual(['t2', 'netmusic:900', 'qq:77']);
    const r = resolvePlaylist(s, SYSTEM_FAVORITES_ID, CATALOG, T0);
    expect(r.tracks).toEqual([{ id: 't2' }, { id: 'netmusic:900' }, { id: 'qq:77' }]);
    /* 云端收藏在本地曲库之外时不报错，只报告缺口 */
    const partial = resolvePlaylist(s, SYSTEM_FAVORITES_ID, [{ id: 't2' }], T0);
    expect(partial.tracks).toEqual([{ id: 't2' }]);
    expect(partial.missing).toBe(2);
    expect(cardOf(s, SYSTEM_FAVORITES_ID, CATALOG)?.count).toBe(3);
    expect(resolvePlaylist(s, 'pl-nope', CATALOG, T0).found).toBe(false);
  });

  it('常听榜按播放计数派生，未播过时是空的', () => {
    const s = stateOf(usePlaylistStore.getState());
    expect(frequentKeys(s.playStats, T0)).toEqual([]);
    expect(cardOf(s, SYSTEM_FREQUENT_ID, CATALOG, { now: T0 })?.description).toBe('听得还不够多');
    usePlaylistStore.getState().registerPlay('t1', T0);
    const after = stateOf(usePlaylistStore.getState());
    expect(frequentKeys(after.playStats, T0)).toEqual(['t1']);
  });

  it('自建歌单的 key 原样保留（含库里没有的 key，收藏来自别的设备是常态）', () => {
    const st = usePlaylistStore.getState();
    const id = st.createPlaylist('通勤')!;
    st.addToPlaylist(id, 't1');
    st.addToPlaylist(id, 'ghost:9');
    const s = stateOf(usePlaylistStore.getState());
    expect(keysOfPlaylist(s, id, CATALOG, T0)).toEqual(['t1', 'ghost:9']);
    const r = resolvePlaylist(s, id, CATALOG, T0);
    expect(r.kind).toBe('user');
    expect(r.tracks).toEqual([{ id: 't1' }]);
    expect(r.missing).toBe(1);
  });

  it('resolveTracks 保持给定顺序、跳过找不到的、不去重调用方已保证的唯一性', () => {
    expect(resolveTracks(CATALOG, ['qq:77', 't1', 'nope'])).toEqual([{ id: 'qq:77' }, { id: 't1' }]);
    expect(resolveTracks([], ['t1'])).toEqual([]);
  });
});

describe('自建歌单的增删改', () => {
  let id = '';
  /** 动作之后必须重新取快照：`getState()` 拿到的旧对象不会跟着 `set` 变 */
  const current = () => usePlaylistStore.getState().playlists;
  const table = () => stateOf(usePlaylistStore.getState());

  beforeEach(() => {
    localStorage.clear();
    const st = usePlaylistStore.getState();
    st.resetLibrary();
    id = st.createPlaylist('通勤 · 夜色')!;
  });

  it('建单：名字净化 + 非法名拒绝 + id 唯一且带前缀', () => {
    expect(id.startsWith(USER_PLAYLIST_PREFIX)).toBe(true);
    expect(id.length).toBeGreaterThan(USER_PLAYLIST_PREFIX.length);
    const st = usePlaylistStore.getState();
    expect(st.createPlaylist('   ')).toBeNull();
    expect(st.createPlaylist('')).toBeNull();
    expect(st.createPlaylist(null as never)).toBeNull();
    const long = st.createPlaylist('名'.repeat(200))!;
    expect(long).toBeTruthy();
    /* 注意：动作之后必须重新取快照，`st` 是调用前的那一份，它的 playlists 永远不会变 */
    expect(current().find((p) => p.id === long)?.name).toHaveLength(MAX_PLAYLIST_NAME);
    const second = st.createPlaylist('第二个')!;
    expect(second).not.toBe(id);
    const many = Array.from({ length: MAX_PLAYLISTS + 5 }, (_, i) => st.createPlaylist(`歌单${i}`)).filter(Boolean);
    expect(current().length).toBe(MAX_PLAYLISTS);
    expect(many.length).toBeLessThan(MAX_PLAYLISTS + 5);
  });

  it('改名：保留 keys 与 createdAt，空名不改', () => {
    const st = usePlaylistStore.getState();
    st.addToPlaylist(id, 't1');
    /* beforeEach 的建单用的是真实墙钟，所以这里比「改前改后」而不是比假时钟 */
    const created = current().find((p) => p.id === id)!.createdAt;
    expect(st.renamePlaylist(id, '  夜间通勤  ', { now: T0 + 10 })).toBe(true);
    const pl = current().find((p) => p.id === id)!;
    expect(pl.name).toBe('夜间通勤');
    expect(pl.keys).toEqual(['t1']);
    expect(pl.createdAt).toBe(created);
    expect(pl.updatedAt).toBe(T0 + 10);
    expect(st.renamePlaylist(id, '  ')).toBe(false);
    expect(st.renamePlaylist(SYSTEM_FAVORITES_ID, '我的收藏')).toBe(false);
    expect(st.renamePlaylist('pl-nope', 'x')).toBe(false);
    /* 系统单的名字是派生的，改不动 */
    expect(usePlaylistStore.getState().favorites['t1']).toBeUndefined();
  });

  it('加歌：去重、拒脏 key、拒系统单、封顶', () => {
    const st = usePlaylistStore.getState();
    expect(st.addToPlaylist(id, 't2')).toBe(true);
    expect(st.addToPlaylist(id, 't2')).toBe(false);
    expect(st.addToPlaylist(id, '  ')).toBe(false);
    expect(st.addToPlaylist(id, 'a'.repeat(300))).toBe(false);
    expect(st.addToPlaylist(SYSTEM_FAVORITES_ID, 't2')).toBe(false);
    expect(st.addToPlaylist('pl-nope', 't2')).toBe(false);
    const big = Array.from({ length: MAX_KEYS_PER_PLAYLIST + 50 }, (_, i) => `k:${i}`);
    expect(st.addManyToPlaylist(id, big)).toBe(MAX_KEYS_PER_PLAYLIST - 1);
    expect(usePlaylistStore.getState().playlists.find((p) => p.id === id)!.keys.length).toBe(MAX_KEYS_PER_PLAYLIST);
  });

  it('移歌、整表替换、清空、批量加入多个歌单', () => {
    const st = usePlaylistStore.getState();
    const second = st.createPlaylist('第二张')!;
    st.addManyToPlaylist(id, ['t1', 't2', 't3']);
    expect(st.removeFromPlaylist(id, 't2')).toBe(true);
    expect(st.removeFromPlaylist(id, 't2')).toBe(false);
    expect(keysOfPlaylist(table(), id, CATALOG)).toEqual(['t1', 't3']);
    expect(st.setPlaylistKeys(id, ['t3', 't1'])).toBe(true);
    expect(current().find((p) => p.id === id)!.keys).toEqual(['t3', 't1']);
    expect(st.movePlaylistKey(id, 0, 1)).toBe(true);
    expect(current().find((p) => p.id === id)!.keys).toEqual(['t1', 't3']);
    expect(st.movePlaylistKey(id, 0, 9)).toBe(false);
    expect(st.movePlaylistKey(id, -1, 1)).toBe(false);
    expect(st.togglePlaylistKey(id, 't1')).toBe(false);
    expect(current().find((p) => p.id === id)!.keys).toEqual(['t3']);
    expect(st.togglePlaylistKey(id, 't9')).toBe(true);
    expect(st.addKeyToPlaylists([id, second, 'pl-nope'], 'shared:1')).toBe(2);
    expect(st.clearPlaylistKeys(id)).toBe(true);
    expect(current().find((p) => p.id === id)!.keys).toEqual([]);
    expect(st.clearPlaylistKeys(SYSTEM_DEFAULT_ID)).toBe(false);
  });

  it('删除自建歌单不会误伤收藏，也不会误伤别的歌单', () => {
    const st = usePlaylistStore.getState();
    const other = st.createPlaylist('另一张')!;
    st.setFavorite('t1', true, { now: T0, seed: undefined });
    st.addToPlaylist(id, 't1');
    st.addToPlaylist(other, 't1');
    st.registerPlay('t1', T0);

    expect(st.deletePlaylist(id)).toBe(true);
    const after = usePlaylistStore.getState();
    expect(after.playlists.map((p) => p.id)).toEqual([other]);
    expect(Object.keys(after.favorites)).toEqual(['t1']);
    expect(after.playStats['t1'].count).toBe(1);
    expect(after.playlists.find((p) => p.id === other)!.keys).toEqual(['t1']);
  });

  it('删收藏不会把歌单里的歌带走（两张表本来就分开）', () => {
    const st = usePlaylistStore.getState();
    st.addToPlaylist(id, 't1');
    st.setFavorite('t1', true, { now: T0 });
    st.setFavorite('t1', false, { now: T0 + 1 });
    const after = stateOf(usePlaylistStore.getState());
    expect(after.favorites['t1']).toBeUndefined();
    expect(keysOfPlaylist(after, id, CATALOG)).toEqual(['t1']);
  });

  it('删系统单（含收藏单/常听单）一律拒绝', () => {
    const st = usePlaylistStore.getState();
    st.setFavorite('t1', true, { now: T0 });
    st.registerPlay('t1', T0);
    for (const sys of [SYSTEM_DEFAULT_ID, SYSTEM_FAVORITES_ID, SYSTEM_FREQUENT_ID]) {
      expect(st.deletePlaylist(sys)).toBe(false);
    }
    expect(Object.keys(usePlaylistStore.getState().favorites)).toEqual(['t1']);
    expect(usePlaylistStore.getState().playStats['t1']).toBeDefined();
  });
});

describe('播放计数去重', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
  });

  const DUR = 200_000;
  const SPIN = spinThresholdMs(DUR);

  it('整圈门槛：有时长按 0.9 圈（有下界），没时长用兜底窗', () => {
    expect(SPIN).toBe(DUR * 0.9);
    expect(spinThresholdMs(2_000)).toBe(5_000);
    expect(spinThresholdMs(undefined)).toBe(120_000);
    expect(spinThresholdMs(-5)).toBe(120_000);
    expect(spinThresholdMs(NaN)).toBe(120_000);
  });

  it('换一首 / 下一首 ⇒ 各计一次', () => {
    const st = usePlaylistStore.getState();
    expect(st.registerPlay('t1', T0).counted).toBe(true);
    expect(st.registerPlay('t2', T0 + 500, { reason: 'next', durationMs: DUR }).counted).toBe(true);
    const s = usePlaylistStore.getState();
    expect(s.playStats['t1'].count).toBe(1);
    expect(s.playStats['t2'].count).toBe(1);
    expect(s.playSession?.key).toBe('t2');
  });

  it('暂停恢复不计：播放头不在 0，是同一次收听的延续', () => {
    const st = usePlaylistStore.getState();
    st.registerPlay('t1', T0, { durationMs: DUR });
    for (const at of [T0 + 6_000, T0 + 30_000, T0 + 100_000]) {
      expect(st.registerPlay('t1', at, { reason: 'resume', durationMs: DUR })).toMatchObject({ counted: false });
    }
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(1);
    /* 连 resume 拖到整圈之后也不该变成第二次——它不是「又听了一遍」 */
    expect(st.registerPlay('t1', T0 + 190_000, { reason: 'resume', durationMs: DUR }).counted).toBe(false);
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(1);
  });

  it('seek 回退/快进不计（最容易被重复计数的场景）', () => {
    const st = usePlaylistStore.getState();
    st.registerPlay('t1', T0, { durationMs: DUR });
    expect(st.registerPlay('t1', T0 + 8_000, { reason: 'seek', durationMs: DUR }).counted).toBe(false);
    /* 拖回开头，哪怕时间戳晚于整圈，也不算新的收听 */
    expect(st.registerPlay('t1', T0 + 200_000, { reason: 'seek', durationMs: DUR }).counted).toBe(false);
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(1);
    expect(st.registerPlay('t1', T0 + 210_000, { reason: 'tick', durationMs: DUR }).counted).toBe(false);
  });

  it('单曲循环整圈重播要计一次（但不是每圈之外的每个回调都计）', () => {
    const st = usePlaylistStore.getState();
    st.registerPlay('t1', T0, { durationMs: DUR });
    /* 一圈结束，播放器以 loop 重发 */
    expect(st.registerPlay('t1', T0 + SPIN, { reason: 'loop', durationMs: DUR })).toMatchObject({ counted: true });
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(2);
    /* 同一个 loop 因为 effect 重跑被连发：硬闸挡掉 */
    expect(st.registerPlay('t1', T0 + SPIN + 200, { reason: 'loop', durationMs: DUR }).counted).toBe(false);
    /* 半圈就重发（比如 loop 事件被当成进度回调）：整圈判定挡掉 */
    expect(st.registerPlay('t1', T0 + SPIN + 60_000, { reason: 'loop', durationMs: DUR }).counted).toBe(false);
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(2);
    /* 第二圈结束：又计一次 */
    expect(st.registerPlay('t1', T0 + SPIN + DUR, { reason: 'loop', durationMs: DUR }).counted).toBe(true);
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(3);
  });

  it('省略 reason 时也要挡住连点：短间隔连发一次都不多计', () => {
    const st = usePlaylistStore.getState();
    st.registerPlay('t1', T0);
    for (let i = 1; i <= 5; i += 1) expect(st.registerPlay('t1', T0 + i * 400).counted).toBe(false);
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(1);
    /* 没给 duration 时，同一首要隔到兜底窗才算又听完一圈 */
    expect(st.registerPlay('t1', T0 + 10_000).counted).toBe(false);
    expect(st.registerPlay('t1', T0 + 130_000).counted).toBe(true);
  });

  it('closePlaySession 之后同key重新算一次收听（手动重播的语义）', () => {
    const st = usePlaylistStore.getState();
    st.registerPlay('t1', T0, { durationMs: DUR });
    st.closePlaySession();
    expect(usePlaylistStore.getState().playSession).toBeNull();
    expect(st.registerPlay('t1', T0 + 1_000, { durationMs: DUR })).toMatchObject({ counted: true });
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(2);
  });

  it('脏输入不计数也不崩：非字符串 key、NaN 时刻、时间倒流', () => {
    const st = usePlaylistStore.getState();
    expect(st.registerPlay('', T0)).toEqual({ counted: false, reason: 'start', count: 0 });
    expect(st.registerPlay(undefined as never, T0).counted).toBe(false);
    expect(st.registerPlay('a'.repeat(300), T0).counted).toBe(false);
    st.registerPlay('t1', T0);
    /* 时间倒流（系统时钟被调）：距上次计入是负数，落在硬闸里 ⇒ 不计 */
    expect(st.registerPlay('t1', T0 - 999_999).counted).toBe(false);
    expect(usePlaylistStore.getState().playStats['t1'].count).toBe(1);
    /* 非法时刻回落到 Date.now()，不该产生 NaN */
    st.registerPlay('t5', NaN);
    const stat = usePlaylistStore.getState().playStats['t5'];
    expect(stat.count).toBe(1);
    expect(Number.isFinite(stat.lastAt)).toBe(true);
  });

  it('decidePlay 是可独立测试的纯函数（store 只是它的调用方）', () => {
    const session = { key: 't1', startedAt: T0, lastCountedAt: T0, lastSeenAt: T0 };
    expect(decidePlay(null, 't1', T0).why).toBe('new-track');
    expect(decidePlay(session, 't2', T0 + 100).why).toBe('new-track');
    expect(decidePlay(session, 't1', T0 + 1_000, { reason: 'resume' }).why).toBe('position-change');
    /* 5s 硬护栏在「整圈门槛」之前，所以 4s 的重发直接被护栏挡下 */
    expect(decidePlay(session, 't1', T0 + 4_000).why).toBe('same-key-guard');
    /* 没有时长可用时退到 120s 兜底窗：9s 远不够一圈，落点是 partial-spin 而不是计数 */
    expect(decidePlay(session, 't1', T0 + 9_000).why).toBe('partial-spin');
    expect(decidePlay(session, 't1', T0 + 9_000, { reason: 'start', durationMs: 60_000 }).why).toBe('partial-spin');
    const full = decidePlay(session, 't1', T0 + 60_000, { reason: 'loop', durationMs: 60_000 });
    expect(full).toMatchObject({ counted: true, why: 'full-spin' });
    expect(full.session.startedAt).toBe(T0 + 60_000);
  });

  it('clearPlayStats 支持单条与全清', () => {
    const st = usePlaylistStore.getState();
    st.registerPlay('t1', T0);
    st.registerPlay('t2', T0 + 10_000);
    st.clearPlayStats('t1');
    expect(usePlaylistStore.getState().playStats['t1']).toBeUndefined();
    expect(usePlaylistStore.getState().playStats['t2']).toBeDefined();
    st.clearPlayStats();
    expect(usePlaylistStore.getState().playStats).toEqual({});
    expect(usePlaylistStore.getState().playSession).toBeNull();
  });
});

describe('常听榜排序', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
  });

  function play(st: PlaylistState, key: string, at: number) {
    st.closePlaySession();
    st.registerPlay(key, at, { durationMs: 60_000 });
  }

  it('近期少播胜过久远多播——纯计数会排错的那一例', () => {
    const st = usePlaylistStore.getState();
    /* 老歌：5 次播放，都在 60 天前 */
    for (let i = 0; i < 5; i += 1) play(st, 'old:1', T0 - 60 * DAY + i * 1_000);
    /* 新歌：2 次播放，就在昨天 */
    play(st, 'new:1', T0 - DAY);
    play(st, 'new:1', T0 - DAY + 5_000);
    const s = stateOf(usePlaylistStore.getState());
    expect(s.playStats['old:1'].count).toBe(5);
    expect(s.playStats['new:1'].count).toBe(2);
    expect(frequentKeys(s.playStats, T0)).toEqual(['new:1', 'old:1']);
    const rows = frequentRows(s.playStats, T0);
    expect(rows[0].score).toBeGreaterThan(rows[1].score);
    /* 时间往后挪半年，老歌权重衰减到接近 0，新歌也一样：榜单会自己 forgetting */
    expect(frequentScoreOf(s.playStats['old:1'], T0 + 400 * DAY)).toBeLessThan(0.01);
  });

  it('同分按最近播放时间倒序，再按 key 字典序（保证渲染稳定）', () => {
    const st = usePlaylistStore.getState();
    play(st, 'b:1', T0 - 2 * DAY);
    play(st, 'a:1', T0 - DAY);
    play(st, 'c:1', T0 - DAY);
    const s = stateOf(usePlaylistStore.getState());
    expect(frequentKeys(s.playStats, T0)).toEqual(['a:1', 'c:1', 'b:1']);
    /* a:1 与 c:1 同刻同分，靠 key 字典序定胜负，不会每次渲染换顺序 */
    expect(frequentKeys(s.playStats, T0)).toEqual(frequentKeys(s.playStats, T0));
  });

  it('每首只留最近 RECENT_CAP 次；榜单长度封顶 FREQUENT_LIMIT', () => {
    const st = usePlaylistStore.getState();
    for (let i = 0; i < RECENT_CAP + 8; i += 1) {
      st.closePlaySession();
      st.registerPlay('hot:1', T0 + i * (200_000 + 1), { durationMs: 60_000 });
    }
    const s = stateOf(usePlaylistStore.getState());
    expect(s.playStats['hot:1'].count).toBe(RECENT_CAP + 8);
    expect(s.playStats['hot:1'].recent).toHaveLength(RECENT_CAP);
    /* 留下的必须是最晚的 25 个时刻 */
    expect(s.playStats['hot:1'].recent.at(-1)).toBe(T0 + (RECENT_CAP + 7) * 200_001);

    for (let i = 0; i < FREQUENT_LIMIT + 20; i += 1) play(st, `k:${i}`, T0);
    const many = stateOf(usePlaylistStore.getState());
    expect(frequentKeys(many.playStats, T0).length).toBe(FREQUENT_LIMIT);
    expect(frequentKeys(many.playStats, T0, 3).length).toBe(3);
  });

  it('衰减函数：刚刚播过的权重接近 1，一个半衰期后正好一半', () => {
    const stat = { count: 1, firstAt: T0, lastAt: T0, recent: [T0] };
    expect(frequentScoreOf(stat, T0)).toBeCloseTo(1, 6);
    expect(frequentScoreOf(stat, T0 + FREQUENT_HALF_LIFE_MS)).toBeCloseTo(0.5, 6);
    expect(frequentScoreOf(stat, T0 - 10_000)).toBeCloseTo(1, 6);
    expect(frequentScoreOf(undefined, T0)).toBe(0);
    expect(frequentScoreOf({ count: 0, firstAt: 0, lastAt: 0, recent: [] }, T0)).toBe(0);
    /* 脏时间戳不参与求和 */
    expect(frequentScoreOf({ count: 3, firstAt: 0, lastAt: 0, recent: [T0, NaN, 'x' as never, undefined as never] }, T0)).toBeCloseTo(1, 6);
  });
});

describe('收藏的本地优先与同步叠加', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
  });

  it('未登录：本地立即生效，状态永远是 local-only，syncFavorites 直接说明没票', async () => {
    const st = usePlaylistStore.getState();
    const res = st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    expect(res.liked).toBe(true);
    expect(res.phase).toBe('local-only');
    expect(usePlaylistStore.getState().favorites['netmusic:900']).toBeDefined();

    const out = await usePlaylistStore.getState().syncFavorites({ gateway: gatewayStub().gateway });
    expect(out).toMatchObject({ ok: false, reason: 'no-ticket', synced: [] });
    /* 本地收藏还在——刷新前不该有任何东西被「等登录」吞掉 */
    expect(Object.keys(usePlaylistStore.getState().favorites)).toEqual(['netmusic:900']);
  });

  it('本地演示曲目（t1..t8）的收藏永久 local-only，不是错误态', () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    const res = st.setFavorite('t3', true, { now: T0 });
    expect(res).toMatchObject({ liked: true, phase: 'local-only', syncable: false });
    expect(favoriteStatusText(stateOf(usePlaylistStore.getState()), 't3')).toBe('仅本机（该曲目无法同步）');
    expect(usePlaylistStore.getState().sync.entries['t3'].phase).toBe('local-only');
  });

  it('拿到票之后攒着的收藏自动进队，然后一行接上 gateway 就同步完成', async () => {
    const st = usePlaylistStore.getState();
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    expect(favoritePhaseOf(stateOf(usePlaylistStore.getState()), 'netmusic:900')).toBe('local-only');

    /* promote 时用调用方的时钟盖 nextAt，否则假时钟下这一条永远「没到期」 */
    st.setAuth('member', { now: T0 });
    expect(favoritePhaseOf(stateOf(usePlaylistStore.getState()), 'netmusic:900')).toBe('pending');
    expect(syncSummary(usePlaylistStore.getState()).pending).toBe(1);

    const gw = gatewayStub({ add: async () => 4321 });
    const r = await usePlaylistStore.getState().syncFavorites({ gateway: gw.gateway, now: T0 + 10 });
    expect(r).toMatchObject({ ok: true, synced: ['netmusic:900'], remaining: 0 });
    expect(gw.calls.add).toEqual([seedOf('netmusic:900')]);
    expect(rowIdOfStore('netmusic:900')).toBe(4321);

    /* 取消收藏要用那个数字行 id，不是 source:id */
    const unfav = usePlaylistStore.getState().setFavorite('netmusic:900', false, { now: T0 + 20 });
    expect(unfav).toMatchObject({ liked: false, phase: 'pending' });
    expect(usePlaylistStore.getState().favorites['netmusic:900']).toBeUndefined();
    const r2 = await usePlaylistStore.getState().syncFavorites({ gateway: gw.gateway, now: T0 + 21 });
    expect(gw.calls.remove).toEqual([4321]);
    expect(r2.synced).toEqual(['netmusic:900']);
  });

  it('限流落到 store：rate-limited + 下次时间，retrySyncNow 能人工唤醒', async () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    const gw = gatewayStub({ add: async () => { throw Object.assign(new Error('429'), { status: 429, code: 'rate_limited', retryAfterMs: 9_000 }); } });
    const r = await st.syncFavorites({ gateway: gw.gateway, now: T0 + 1 });
    expect(r.rateLimited).toEqual(['netmusic:900']);
    const entry = usePlaylistStore.getState().sync.entries['netmusic:900'];
    expect(entry).toMatchObject({ phase: 'rate-limited', nextAt: T0 + 1 + 9_000 });
    const later = await usePlaylistStore.getState().syncFavorites({ gateway: gatewayStub().gateway, now: T0 + 2 });
    expect(later.synced).toEqual([]);
    expect(usePlaylistStore.getState().retrySyncNow('netmusic:900', { now: T0 + 3 })).toBe(1);
    expect(usePlaylistStore.getState().sync.entries['netmusic:900'].phase).toBe('pending');
  });

  it('掉票（401）把票清成 guest 并把排队项退回 local-only', async () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    const gw = gatewayStub({ add: async () => { throw Object.assign(new Error('401'), { status: 401, code: 'unauthenticated' }); } });
    const r = await st.syncFavorites({ gateway: gw.gateway, now: T0 + 1 });
    expect(r.authRevoked).toBe(true);
    expect(r.ok).toBe(false);
    expect(usePlaylistStore.getState().sync.entries['netmusic:900'].phase).toBe('local-only');
    /* 票被判死 ⇒ auth 跟着降级，不会继续拿一个废票反复打后端 */
    expect(usePlaylistStore.getState().auth).toBe('guest');
    /* 重新拿到票：动作还在，重放即可 */
    usePlaylistStore.getState().setAuth('member');
    expect(usePlaylistStore.getState().sync.entries['netmusic:900'].phase).toBe('pending');
    /* 收藏本身没动 */
    expect(usePlaylistStore.getState().favorites['netmusic:900']).toBeDefined();
  });

  it('没接 gateway 时不猜、不发：no-gateway，本地状态保持 pending', async () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    const r = await st.syncFavorites({ now: T0 + 1 });
    expect(r.reason).toBe('no-gateway');
    expect(favoritePhaseOf(stateOf(usePlaylistStore.getState()), 'netmusic:900')).toBe('pending');
  });

  it('reconcileFavorites：并集进本地 + 墓碑不复活 + 本地多出来的排队上传', async () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    /* 本地 3 条（其中 netmusic:900 已同步过、t2 是本地演示曲目、qq:77 是刚点的） */
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    st.setFavorite('t2', true, { now: T0 + 1 });
    st.setFavorite('qq:77', true, { now: T0 + 2, seed: seedOf('qq:77') });
    /* 远端 2 条：一条与本地重合，一条是别的设备点的 */
    const remote: FavoriteRemoteRow[] = [{ id: 11, key: 'netmusic:900' }, { id: 12, key: 'netease:5' }];
    const gw = gatewayStub({ add: async (s) => 900 + s.id.length });
    const r = await usePlaylistStore.getState().reconcileFavorites({
      gateway: gw.gateway,
      now: T0 + 100,
      remote,
      seedFor: (key) => (key.includes(':') && key !== 'netease:5' ? seedOf(key) : undefined),
    });
    expect(r.added).toEqual(['netease:5']);
    expect(usePlaylistStore.getState().favorites['netease:5']).toEqual({ addedAt: T0 + 100 });
    expect(rowIdOfStore('netmusic:900')).toBe(11);
    /* 别的设备点的收藏在本地曲库里还没有 ⇒ 计数算进收藏，解析时报告缺失而不是丢弃 */
    const s = stateOf(usePlaylistStore.getState());
    expect(favoriteKeys(s.favorites).length).toBe(4);
    expect(resolvePlaylist(s, SYSTEM_FAVORITES_ID, CATALOG, T0).missing).toBe(1);
    /* t2 没有音源身份 ⇒ 并集不会把它塞进上传队列 */
    expect(s.sync.entries['t2'].phase).toBe('local-only');
    expect(r.remoteCount).toBe(2);
    expect(r.ok).toBe(true);
  });

  it('reconcileFavorites 的 list 掉票会把 auth 降级，不硬撑', async () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    const gw = gatewayStub({ list: async () => { throw Object.assign(new Error('401'), { status: 401, code: 'unauthenticated' }); } });
    const r = await st.reconcileFavorites({ gateway: gw.gateway, now: T0 });
    expect(r.reason).toBe('failed');
    expect(r.error?.kind).toBe('unauthorized');
    expect(usePlaylistStore.getState().auth).toBe('guest');
  });

  it('没票时 reconcile 与 sync 都不动远端也不动本地', async () => {
    const st = usePlaylistStore.getState();
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    const r = await st.reconcileFavorites({ gateway: gatewayStub().gateway, now: T0 + 1, remote: [{ id: 1, key: 'x:1' }] });
    expect(r.reason).toBe('no-ticket');
    expect(usePlaylistStore.getState().favorites).not.toHaveProperty('x:1');
    expect(usePlaylistStore.getState().auth).toBeNull();
  });

  it('clearFavorites 逐条留墓碑排队删除，收藏表清空但队列记得欠了哪些', () => {
    const st = usePlaylistStore.getState();
    st.setAuth('member');
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    st.setFavorite('qq:77', true, { now: T0 + 1, seed: seedOf('qq:77') });
    usePlaylistStore.getState().clearFavorites({ now: T0 + 5 });
    const s = stateOf(usePlaylistStore.getState());
    expect(s.favorites).toEqual({});
    expect(Object.keys(s.sync.tombstones).sort()).toEqual(['netmusic:900', 'qq:77']);
    expect(s.sync.entries['qq:77'].want).toBe('absent');
  });

  it('收藏数量封顶，超出后拒绝新增而不是无限涨存档', () => {
    const st = usePlaylistStore.getState();
    for (let i = 0; i < MAX_FAVORITES + 10; i += 1) st.setFavorite(`k:${i}`, true, { now: T0 + i });
    expect(Object.keys(usePlaylistStore.getState().favorites).length).toBe(MAX_FAVORITES);
    expect(st.setFavorite('overflow:1', true, { now: T0 }).liked).toBe(false);
  });

  it('toggleFavorite 幂等往返，脏 key 不当成收藏', () => {
    const st = usePlaylistStore.getState();
    expect(st.toggleFavorite('netmusic:900', { now: T0, seed: seedOf('netmusic:900') })).toMatchObject({ liked: true });
    expect(st.toggleFavorite('netmusic:900', { now: T0 + 1 })).toMatchObject({ liked: false });
    expect(usePlaylistStore.getState().favorites['netmusic:900']).toBeUndefined();
    expect(st.toggleFavorite('  ', { now: T0 })).toMatchObject({ liked: false, phase: 'local-only', syncable: false });
  });
});

describe('持久化', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
  });

  it('写入只落在自己的 storage key 上，不去碰播放器的存档', () => {
    const st = usePlaylistStore.getState();
    st.createPlaylist('通勤');
    st.setFavorite('netmusic:900', true, { now: T0, seed: seedOf('netmusic:900') });
    st.registerPlay('t1', T0);
    const raw = localStorage.getItem(PLAYLIST_STORAGE_KEY);
    expect(raw).toBeTruthy();
    expect(localStorage.getItem('soforge-music-design-v1')).toBeNull();
    const wrapper = JSON.parse(raw as string) as { state: Record<string, unknown>; version: number };
    expect(wrapper.version).toBe(PLAYLIST_PERSIST_VERSION);
    expect(Object.keys(wrapper.state).sort()).toEqual(['auth', 'favorites', 'playSession', 'playStats', 'playlistTombstones', 'playlists', 'sync']);
    /* 函数不会被序列化进去 */
    expect(wrapper.state.createPlaylist).toBeUndefined();
  });

  it('round-trip：歌单/收藏/计数/队列/会话都能原样回来', async () => {
    const st = usePlaylistStore.getState();
    const id = st.createPlaylist('深夜码字', { keys: ['t1', 't2'], art: 'ink.png', now: T0 })!;
    st.setFavorite('netmusic:900', true, { now: T0 + 1, seed: seedOf('netmusic:900') });
    st.registerPlay('t1', T0 + 2, { durationMs: 60_000 });
    st.setAuth('member');
    const before = stateOf(usePlaylistStore.getState());

    vi.resetModules();
    const mod = await import('./playlistStore');
    const after = stateOf(mod.usePlaylistStore.getState());
    expect(after.playlists).toEqual(before.playlists);
    expect(after.favorites).toEqual(before.favorites);
    expect(after.playStats).toEqual(before.playStats);
    expect(after.sync).toEqual(before.sync);
    expect(after.auth).toBe('member');
    expect(after.playSession).toEqual(before.playSession);
    /* 派生结果也一致：常听榜不因为刷新而洗牌 */
    expect(mod.frequentKeys(after.playStats, T0)).toEqual(mod.frequentKeys(before.playStats, T0));
    expect(mod.keysOfPlaylist(after, id, CATALOG)).toEqual(['t1', 't2']);
  });

  it('刷新后 pending 能重放，本地收藏一条不少（离线点的赞不会因为上线被吃掉）', async () => {
    const st = usePlaylistStore.getState();
    for (const key of ['netmusic:1', 'netmusic:2', 'netmusic:3']) st.setFavorite(key, true, { now: T0, seed: seedOf(key) });
    st.setAuth('guest');
    expect(syncSummary(usePlaylistStore.getState()).pending).toBe(0);

    vi.resetModules();
    const mod = await import('./playlistStore');
    const hydrated = mod.usePlaylistStore.getState();
    expect(Object.keys(hydrated.favorites).sort()).toEqual(['netmusic:1', 'netmusic:2', 'netmusic:3']);
    expect(mod.syncSummary(hydrated).pending).toBe(0);
    hydrated.setAuth('member', { now: T0 + 9 });
    const queued = mod.usePlaylistStore.getState();
    expect(mod.syncSummary(queued).pending).toBe(3);
    const gw = gatewayStub({ add: async () => 7 });
    const r = await queued.syncFavorites({ gateway: gw.gateway, now: T0 + 10 });
    expect(r.synced.length).toBe(3);
    expect(gw.calls.add.length).toBe(3);
  });

  it('脏存档一律丢弃而不是让 store 崩', async () => {    const dirty = {
      version: PLAYLIST_PERSIST_VERSION,
      state: {
        playlists: [
          { id: 'pl-ok', name: '能留下', keys: ['t1', 't1', 42, '', 'x'.repeat(400)] },
          { id: 'favorites', name: '冒名顶替', keys: ['t2'] },
          { id: 'no-prefix', name: '没有前缀', keys: [] },
          { id: 'pl-noname', name: '   ', keys: [] },
          null,
          'x',
          { id: 'pl-emptykeys', name: '空表', keys: 'not-an-array' },
        ],
        favorites: { t1: { addedAt: 5 }, t2: true, t3: { addedAt: 'nope' }, '': { addedAt: 1 }, t5: null },
        playStats: {
          t1: { count: 3, firstAt: 1, lastAt: 2, recent: [1, 2, NaN, 'x', 9e99] },
          bad: { count: 'x' },
          t9: 'nope',
        },
        playSession: { key: 't1', startedAt: 'nope', lastSeenAt: 3 },
        sync: { entries: { 'a:1': { want: 'weird', phase: 'weird', rowId: '7' } }, tombstones: { z: 'now' }, lastReconciledAt: [] },
        auth: 'root',
      },
    };
    localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(dirty));
    vi.resetModules();
    const mod = await import('./playlistStore');
    const s = mod.usePlaylistStore.getState();
    expect(s.playlists.map((p) => p.id)).toEqual(['pl-ok', 'pl-emptykeys']);
    expect(s.playlists[0].keys).toEqual(['t1']);
    expect(s.playlists[1].keys).toEqual([]);
    expect(s.favorites).toEqual({ t1: { addedAt: 5 }, t2: { addedAt: 0 }, t3: { addedAt: 0 } });
    expect(s.playStats.t1.recent).toEqual([1, 2]);
    expect(s.playStats.t1.count).toBeGreaterThanOrEqual(2);
    expect(s.playStats.bad).toBeUndefined();
    expect(s.playStats.t9).toBeUndefined();
    /* phase 认不出来时保守回落 local-only（不是 pending）：坏记录不去打后端，等下次 reconcile 自愈 */
    expect(s.sync.entries['a:1']).toMatchObject({ want: 'present', phase: 'local-only' });
    expect(s.sync.tombstones).toEqual({});
    expect(s.auth).toBeNull();
    /* 会话里非法的 startedAt 回落到 0，但 key 合法所以会话还在 */
    expect(s.playSession?.key).toBe('t1');
    /* store 依然可用 */
    expect(() => s.registerPlay('t1', T0)).not.toThrow();
    expect(s.createPlaylist('刷新后还能建')).toMatch(/^pl-/);
  });

  it('完全不是对象的存档（null / 字符串 / 数组）回落初值', () => {
    for (const raw of [null, undefined, 'hello', 42, [1, 2, 3], {}]) {
      expect(sanitizePlaylistState(raw)).toEqual(createInitialPlaylistData());
    }
  });

  it('损坏的信封不会让重新导入抛错', async () => {
    localStorage.setItem(PLAYLIST_STORAGE_KEY, '{{{not json');
    vi.resetModules();
    const mod = await import('./playlistStore');
    expect(mod.usePlaylistStore.getState().playlists).toEqual([]);
    expect(mod.usePlaylistStore.getState().favorites).toEqual({});
  });

  it('老形状 Record<key, boolean> 的收藏读回来还认（不静默清空用户收藏）', () => {
    expect(sanitizeFavorites({ t1: true, t2: false, t3: { addedAt: 7 }, t4: 'x' })).toEqual({ t1: { addedAt: 0 }, t3: { addedAt: 7 } });
  });

  it('migrate 钩子只翻译形状，坏形状交给 sanitize', () => {
    expect(migratePlaylistState(null, 0)).toBeNull();
    expect(migratePlaylistState('x', 0)).toBeNull();
    expect(migratePlaylistState({ favorites: { t1: true } }, 0)).toEqual({ favorites: { t1: true } });
    expect(migratePlaylistState({ favorites: { t1: true } }, PLAYLIST_PERSIST_VERSION)).toEqual({ favorites: { t1: true } });
  });

  it('sanitize 的各切片函数各自封顶：非字符串 key、超长 key、超量条目都丢', () => {
    const many: Record<string, { addedAt: number }> = {};
    for (let i = 0; i < MAX_FAVORITES + 40; i += 1) many[`k:${i}`] = { addedAt: i };
    expect(Object.keys(sanitizeFavorites(many)).length).toBe(MAX_FAVORITES);
    const stats: Record<string, { count: number; firstAt: number; lastAt: number; recent: number[] }> = {};
    for (let i = 0; i < 60; i += 1) stats[`p${i}`] = { count: i, firstAt: 0, lastAt: i, recent: Array.from({ length: 40 }, (_, j) => j) };
    const clean = sanitizePlayStats(stats);
    expect(Object.keys(clean).length).toBeLessThanOrEqual(5000);
    expect(clean.p1.recent.length).toBe(RECENT_CAP);
    expect(clean.p1.count).toBeGreaterThanOrEqual(RECENT_CAP);
    expect(sanitizePlayStats('nope')).toEqual({});
    expect(sanitizePlaylists({})).toEqual([]);
    expect(sanitizePlaylists([1, 2, 3])).toEqual([]);
    /* 存档不能凭一个 id 顶替收藏单 */
    expect(sanitizePlaylists([{ id: 'favorites', name: '我的收藏', keys: ['t1'] }])).toEqual([]);
  });
});

describe('多实例互不污染', () => {
  it('两个 store 各写各的存档，互不覆盖也不共享内存态', () => {
    const a = fresh();
    const b = fresh();
    const idA = a.store.getState().createPlaylist('A 的歌单')!;
    a.store.getState().setFavorite('x:1', true, { now: T0, seed: seedOf('x:1') });
    a.store.getState().registerPlay('x:1', T0);

    expect(b.store.getState().playlists).toEqual([]);
    expect(b.store.getState().favorites).toEqual({});
    expect(b.store.getState().playStats).toEqual({});

    const idB = b.store.getState().createPlaylist('B 的歌单')!;
    expect(idB).not.toBe(idA);
    b.store.getState().setFavorite('y:2', true, { now: T0 });

    expect(a.store.getState().playlists.map((p) => p.name)).toEqual(['A 的歌单']);
    expect(Object.keys(a.store.getState().favorites)).toEqual(['x:1']);
    expect(Object.keys(b.store.getState().favorites)).toEqual(['y:2']);
    /* 各自的 storage 里也只有自己的数据 */
    const rawA = JSON.parse([...a.storage.map.values()][0] as string) as { state: { playlists: { name: string }[] } };
    const rawB = JSON.parse([...b.storage.map.values()][0] as string) as { state: { playlists: { name: string }[] } };
    expect(rawA.state.playlists.map((p) => p.name)).toEqual(['A 的歌单']);
    expect(rawB.state.playlists.map((p) => p.name)).toEqual(['B 的歌单']);
    /* 模块级单例没被牵连 */
    expect(usePlaylistStore.getState().playlists.map((p) => p.name)).toEqual([]);
  });

  it('storage: null 是「不落盘」而不是「回落到 localStorage」；抛错的 storage 也不打断动作', () => {
    const store = createPlaylistStore({ storage: null });
    expect(store.getState().createPlaylist('无盘模式')).toMatch(/^pl-/);
    expect(store.getState().playlists.length).toBe(1);
    /* 关键：它没有把数据写进真存档，也就污染不到别的实例 */
    expect(localStorage.getItem(PLAYLIST_STORAGE_KEY)).toBeNull();

    const boom = {
      getItem: () => { throw new Error('quota'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('quota'); },
    };
    const risky = createPlaylistStore({ storage: boom as never });
    risky.getState().resetLibrary();
    expect(() => risky.getState().registerPlay('t1', T0)).not.toThrow();
    expect(risky.getState().playStats.t1.count).toBe(1);
  });
});

describe('名字与 key 的清洗边界', () => {
  it('cleanPlaylistName：控制字符换空格、折叠空白、限长', () => {
    expect(cleanPlaylistName('  你好 \n 世界  ')).toBe('你好 世界');
    expect(cleanPlaylistName('a\tb')).toBe('a b');
    expect(cleanPlaylistName('\u0000\u001f')).toBe('');
    expect(cleanPlaylistName('x'.repeat(80))).toHaveLength(MAX_PLAYLIST_NAME);
    expect(cleanPlaylistName(undefined)).toBe('');
    expect(cleanPlaylistName('🎧 深夜')).toBe('🎧 深夜');
  });

  it('歌单里的 key 也走同一把尺子（换行、空串、超长都不要）', () => {
    const { store } = fresh();
    const id = store.getState().createPlaylist('清洗')!;
    expect(store.getState().addToPlaylist(id, ' t1 ')).toBe(true);
    /* `'t1\n'` 清洗后与已有 key 相同 ⇒ 判为重复，不会在同一张单里塞两个 t1 */
    expect(store.getState().addToPlaylist(id, 't1\n')).toBe(false);
    expect(store.getState().addManyToPlaylist(id, ['', '  ', 'x'.repeat(300), 'a\u0007b'])).toBe(0);
    expect(store.getState().playlists.find((p) => p.id === id)!.keys).toEqual(['t1']);
  });
});

/* ---- 断言助手 ---- */

function rowIdOfStore(key: string): number {
  const entry = usePlaylistStore.getState().sync.entries[key];
  return entry?.rowId ?? 0;
}

function gatewayStub(overrides: Partial<FavoritesGateway> = {}) {
  const calls = { list: 0, add: [] as FavoriteSeed[], remove: [] as number[] };
  /*
   * 覆盖项要「包」在记录器外面，不能直接顶掉默认实现——否则 `add: async () => 4321`
   * 这种桩会把调用次数抹平，测出「同步成功但一次没发」的假象。抛错的覆盖同样记账：
   * 失败重试的用例关心的正是「发过几次」。
   */
  const gateway: FavoritesGateway = {
    list: async () => {
      calls.list += 1;
      return overrides.list ? overrides.list() : [];
    },
    add: async (seed) => {
      calls.add.push(seed);
      return overrides.add ? overrides.add(seed) : 1;
    },
    remove: async (id) => {
      calls.remove.push(id);
      if (overrides.remove) await overrides.remove(id);
    },
  };
  return { calls, gateway };
}

describe('云端绑定元信息与删除墓碑', () => {
  it('setPlaylistRemote 写入/清空远端字段，并把同名 remoteId 的旧绑定清掉', () => {
    const { store } = fresh();
    const a = store.getState().createPlaylist('甲', { now: T0 })!;
    const b = store.getState().createPlaylist('乙', { now: T0 + 1 })!;
    expect(store.getState().setPlaylistRemote(a, { remoteId: 11, remoteOwnerId: 42, remoteName: '甲', remoteKeysSig: '0.0.0', remoteUpdatedAt: '2026-12-28T00:00:00Z' })).toBe(true);
    expect(store.getState().setPlaylistRemote(a, { remoteId: 0 })).toBe(false);
    const pa = store.getState().playlists.find((p) => p.id === a)!;
    expect(pa).toMatchObject({ remoteId: 11, remoteOwnerId: 42, remoteName: '甲', remoteKeysSig: '0.0.0', remoteUpdatedAt: '2026-12-28T00:00:00Z' });
    /* 同一远端 id 绑到另一张本地单：旧绑定被清掉，内容保留 */
    expect(store.getState().setPlaylistRemote(b, { remoteId: 11, remoteOwnerId: 42 })).toBe(true);
    const after = store.getState().playlists;
    expect(after.find((p) => p.id === a)?.remoteId).toBeUndefined();
    expect(after.find((p) => p.id === a)?.name).toBe('甲');
    expect(after.find((p) => p.id === b)?.remoteId).toBe(11);
    /* null 清掉全部远端字段，本地内容原样 */
    expect(store.getState().setPlaylistRemote(b, null)).toBe(true);
    const pb = store.getState().playlists.find((p) => p.id === b)!;
    expect(pb.remoteId).toBeUndefined();
    expect(pb.remoteOwnerId).toBeUndefined();
    expect(pb.name).toBe('乙');
  });

  it('markPlaylistSynced 只更新基线，不碰内容；无远端绑定时返回 false', () => {
    const { store } = fresh();
    const id = store.getState().createPlaylist('基线', { keys: ['a:1'], now: T0 })!;
    expect(store.getState().markPlaylistSynced(id, { name: '基线', keysSig: '1.aa.bb' })).toBe(false);
    store.getState().setPlaylistRemote(id, { remoteId: 7, remoteOwnerId: 42 });
    expect(store.getState().markPlaylistSynced(id, { name: '基线', keysSig: '1.aa.bb', updatedAt: '2026-12-28T00:00:00Z' })).toBe(true);
    const pl = store.getState().playlists.find((p) => p.id === id)!;
    expect(pl).toMatchObject({ name: '基线', keys: ['a:1'], remoteId: 7, remoteName: '基线', remoteKeysSig: '1.aa.bb', remoteUpdatedAt: '2026-12-28T00:00:00Z' });
    expect(store.getState().markPlaylistSynced(id, { name: '   ', keysSig: '1.aa.bb' })).toBe(false);
    expect(store.getState().markPlaylistSynced(id, { name: '新名', keysSig: 'bad sig!' })).toBe(false);
  });

  it('deletePlaylist 给带 remoteId 的歌单登记墓碑，纯本地歌单不留墓碑', () => {
    const { store } = fresh();
    const local = store.getState().createPlaylist('本地', { now: T0 })!;
    const remote = store.getState().createPlaylist('云端', { now: T0 + 1 })!;
    store.getState().setPlaylistRemote(remote, { remoteId: 88, remoteOwnerId: 42 });
    expect(store.getState().deletePlaylist(local, { now: T0 + 2 })).toBe(true);
    expect(store.getState().playlistTombstones).toEqual([]);
    expect(store.getState().deletePlaylist(remote, { now: T0 + 3 })).toBe(true);
    expect(store.getState().playlists).toEqual([]);
    expect(store.getState().playlistTombstones).toEqual([{ remoteId: 88, deletedAt: T0 + 3, ownerId: 42 }]);
    expect(store.getState().deletePlaylist(remote)).toBe(false);
    expect(store.getState().deletePlaylist(SYSTEM_FAVORITES_ID)).toBe(false);
  });

  it('墓碑按 remoteId 去重并封顶；removePlaylistTombstone 按 owner 精确匹配', () => {
    const { store } = fresh();
    const id = store.getState().createPlaylist('云端', { now: T0 })!;
    store.getState().setPlaylistRemote(id, { remoteId: 9, remoteOwnerId: 42 });
    store.getState().deletePlaylist(id, { now: T0 + 1 });
    for (let i = 0; i < MAX_PLAYLIST_TOMBSTONES + 5; i += 1) {
      const pid = store.getState().createPlaylist(`批量${i}`, { now: T0 + i + 2 })!;
      store.getState().setPlaylistRemote(pid, { remoteId: 1000 + i });
      store.getState().deletePlaylist(pid, { now: T0 + i + 3 });
    }
    const t = store.getState().playlistTombstones;
    expect(t.length).toBe(MAX_PLAYLIST_TOMBSTONES);
    expect(t.some((x) => x.remoteId === 9)).toBe(false);
    expect(new Set(t.map((x) => x.remoteId)).size).toBe(t.length);
    const victim = t[0].remoteId;
    expect(store.getState().removePlaylistTombstone(victim, 999)).toBe(false);
    expect(store.getState().removePlaylistTombstone(victim)).toBe(true);
    expect(store.getState().playlistTombstones.some((x) => x.remoteId === victim)).toBe(false);
  });

  it('applyPlaylistPull 整表落盘（重新净化），并随存档往返', async () => {
    localStorage.clear();
    usePlaylistStore.getState().resetLibrary();
    usePlaylistStore
      .getState()
      .applyPlaylistPull(
        [
          { id: 'pl-r5', name: '从云端拉来', keys: ['audius:r1'], createdAt: T0, updatedAt: T0 + 10, remoteId: 5, remoteOwnerId: 42, remoteName: '从云端拉来', remoteKeysSig: '1.abc.def', remoteUpdatedAt: '2026-12-28T00:00:00Z' },
          { id: 'evil', name: '没有前缀', keys: [] } as never,
        ],
        [{ remoteId: 6, deletedAt: T0 + 20, ownerId: 42 }],
      );
    const s = stateOf(usePlaylistStore.getState());
    expect(s.playlists).toHaveLength(1);
    expect(s.playlists[0]).toMatchObject({ id: 'pl-r5', remoteId: 5, remoteOwnerId: 42, remoteKeysSig: '1.abc.def' });
    expect(s.playlistTombstones).toEqual([{ remoteId: 6, deletedAt: T0 + 20, ownerId: 42 }]);

    vi.resetModules();
    const mod = await import('./playlistStore');
    const after = mod.usePlaylistStore.getState();
    expect(after.playlists).toEqual(s.playlists);
    expect(after.playlistTombstones).toEqual(s.playlistTombstones);
  });

  it('净化：重复 remoteId 只认第一张，脏远端字段丢弃，墓碑坏条目丢弃', () => {
    expect(
      sanitizePlaylists([
        { id: 'pl-a', name: '甲', keys: ['a:1'], remoteId: 3, remoteOwnerId: -1, remoteName: '甲 ', remoteKeysSig: 'bad sig!', remoteUpdatedAt: 'x\u0000y' },
        { id: 'pl-b', name: '乙', keys: [], remoteId: 3, remoteOwnerId: 42 },
        { id: 'pl-c', name: '丙', keys: [], remoteId: '7' },
      ]),
    ).toEqual([
      { id: 'pl-a', name: '甲', keys: ['a:1'], createdAt: 0, updatedAt: 0, remoteId: 3, remoteName: '甲' },
      { id: 'pl-b', name: '乙', keys: [], createdAt: 0, updatedAt: 0 },
      { id: 'pl-c', name: '丙', keys: [], createdAt: 0, updatedAt: 0 },
    ]);
    expect(
      sanitizePlaylistTombstones([
        { remoteId: 2, deletedAt: 10 },
        { remoteId: 2, deletedAt: 20, ownerId: 42 },
        { remoteId: 0, deletedAt: 30 },
        { remoteId: 5, deletedAt: 'x', ownerId: '42' },
        null,
      ]),
    ).toEqual([
      { remoteId: 2, deletedAt: 20, ownerId: 42 },
      { remoteId: 5, deletedAt: 0 },
    ]);
  });

  it('歌单名按码点截断：emoji 不会被劈成半个代理对', () => {
    const name = cleanPlaylistName('🎧'.repeat(MAX_PLAYLIST_NAME + 3));
    expect(Array.from(name)).toHaveLength(MAX_PLAYLIST_NAME);
    expect(name).toBe('🎧'.repeat(MAX_PLAYLIST_NAME));
  });
});
