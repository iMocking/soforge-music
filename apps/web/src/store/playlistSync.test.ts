import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PLAYLIST_SYNC_DEBOUNCE_MS,
  PLAYLIST_SYNC_RETRY_MS,
  flushPlaylistSync,
  hasPendingPlaylistWork,
  isForeignPlaylist,
  keysSigOf,
  normalizeRemotePlaylistList,
  parseRemotePlaylistDetail,
  planPlaylistPull,
  playlistNeedsSync,
  resetPlaylistSyncForTests,
  retryPlaylistSync,
  startPlaylistSync,
  stopPlaylistSync,
  syncableKeysOf,
  tombstoneApplies,
  usePlaylistSyncStore,
  type RemotePlaylistSnapshot,
} from './playlistSync';
import {
  API_BASE,
  type ApiPlaylistDetail,
  type ApiPlaylistListResult,
  type ApiPlaylistSummary,
  type ApiTrack,
  type ApiTrackRow,
} from '../lib/api';
import { toLocalTrack } from '../lib/trackBridge';
import { usePlayerStore } from './playerStore';
import {
  AUTH_STORAGE_KEY,
  resetAuthForTests,
  useAuthStore,
  type AuthSessionMeta,
} from './authStore';
import {
  usePlaylistStore,
  type PlaylistTombstone,
  type UserPlaylist,
} from './playlistStore';
import { resetPlayerStore } from '../test/utils';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { resetFailureNotices, shownFailureNotices } from '../hooks/failureNotice';
import { clearToasts } from '../hooks/useToasts';

const BASE_MS = Date.parse('2026-12-28T00:00:00Z');

const USER_META: AuthSessionMeta = {
  signedIn: true,
  method: 'email',
  methodLabel: '邮箱验证码登录',
  account: 'f***@soforge.dev',
  ts: 1767000000000,
};

function json(status: number, body: unknown, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function apiTrack(source: string, id: string, title = `${source}-${id}`): ApiTrack {
  return {
    source,
    id,
    title,
    artist: '虚构艺人',
    album: '测试专辑',
    duration: 180,
    previewOnly: false,
    lossless: false,
  };
}

function apiRow(rowId: number, source: string, externalId: string, title = `${source}-${externalId}`): ApiTrackRow {
  return {
    id: rowId,
    source,
    externalId,
    title,
    artist: '虚构艺人',
    album: '测试专辑',
    duration: 200,
    previewOnly: false,
    lossless: false,
  };
}

function summary(
  id: number,
  name: string,
  trackCount = 0,
  updatedAt = '2026-12-28T00:00:00Z',
): ApiPlaylistSummary {
  return {
    id,
    name,
    description: '',
    trackCount,
    createdAt: '2026-12-27T00:00:00Z',
    updatedAt,
  };
}

function detailOf(playlist: ApiPlaylistSummary, rows: ApiTrackRow[]): ApiPlaylistDetail {
  return { playlist: { ...playlist, trackCount: rows.length }, tracks: rows };
}

function jsonList(playlists: ApiPlaylistSummary[]): Response {
  return json(200, { data: { playlists, total: playlists.length, limit: 200 } });
}

function jsonDetail(playlist: ApiPlaylistSummary, rows: ApiTrackRow[]): Response {
  return json(200, { data: detailOf(playlist, rows) });
}

function jsonSummary(playlist: ApiPlaylistSummary): Response {
  return json(200, { data: playlist });
}

function replaceOk(id: number, name: string, trackCount: number, updatedAt: string): Response {
  const pl = summary(id, name, trackCount, updatedAt);
  return json(200, { data: { playlistId: id, total: trackCount, playlist: pl } });
}

interface StubCall {
  url: string;
  path: string;
  method: string;
  route: string;
  body: Record<string, unknown> | undefined;
  headers: Headers;
}

type Handler = (call: StubCall, n: number) => Response | Promise<Response>;

function stubPlaylistApi(handlers: Record<string, Handler> = {}) {
  const calls: StubCall[] = [];
  const counts = new Map<string, number>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET').toUpperCase();
      const withoutBase = url.startsWith(API_BASE) ? url.slice(API_BASE.length) : url;
      const path = withoutBase.split('?')[0]!;
      const route = `${method} ${path}`;
      const raw = typeof init?.body === 'string' ? init.body : '';
      const call: StubCall = {
        url,
        path,
        method,
        route,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined,
        headers: new Headers(init?.headers),
      };
      calls.push(call);
      const n = (counts.get(route) ?? 0) + 1;
      counts.set(route, n);
      const handler = handlers[route];
      if (handler) return handler(call, n);
      if (method === 'GET' && path === '/library/playlists') return jsonList([]);
      return json(404, { error: 'not found', code: 'not_found' });
    }),
  );
  return {
    calls,
    byRoute(route: string) {
      return calls.filter((c) => c.route === route);
    },
  };
}

function seedSignedIn(uid = 42) {
  localStorage.setItem('soforge.token', 'test-token-playlist-1');
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(USER_META));
  useAuthStore.setState({
    hydrated: true,
    signedIn: true,
    status: 'ready',
    meta: USER_META,
    user: {
      id: uid,
      email: 'fan@soforge.dev',
      nickname: '乐迷阿岚',
      role: 'listener',
      emailVerified: true,
      createdAt: '2026-12-01T00:00:00Z',
    },
    expiresAt: '2026-12-28T12:00:00Z',
    lastEnded: null,
    sessionId: 1,
  });
  usePlaylistStore.getState().setAuth('member');
}

function seedCatalog(tracks: ApiTrack[]) {
  usePlayerStore.setState({ tracks: tracks.map((t) => toLocalTrack(t)) });
}

async function flushMicrotasks(times = 30) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function phase() {
  return usePlaylistSyncStore.getState().phase;
}

function localPlaylist(over: Partial<UserPlaylist> & { id: string; name: string }): UserPlaylist {
  return {
    keys: [],
    createdAt: BASE_MS,
    updatedAt: BASE_MS,
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  usePlaylistStore.getState().resetLibrary();
  resetFavoritesBootstrap();
  resetAuthForTests({ clearStorage: true });
  resetPlaylistSyncForTests();
  resetFailureNotices();
  clearToasts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterEach(() => {
  resetPlaylistSyncForTests();
  resetAuthForTests({ clearStorage: true });
  clearToasts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('playlistSync · 纯函数投影与签名', () => {
  it('syncableKeysOf 只保留 source:id，规范化去重保序并封顶 2000', () => {
    expect(syncableKeysOf([' t1 ', 'audius:r1', 'audius:r1', ' audius:r2 ', 'bad', ':x', 'x:', 'qq:a:b'])).toEqual([
      'audius:r1',
      'audius:r2',
      'qq:a:b',
    ]);
    expect(syncableKeysOf([])).toEqual([]);
    const many = Array.from({ length: 2010 }, (_, i) => `audius:${i}`);
    const capped = syncableKeysOf(many);
    expect(capped).toHaveLength(2000);
    expect(capped[0]).toBe('audius:0');
    expect(capped[1999]).toBe('audius:1999');
  });

  it('keysSigOf 对顺序与成员敏感，忽略本地演示 key 与重复项，形制满足存档净化', () => {
    const a = keysSigOf(['audius:r1', 'audius:r2']);
    expect(a).toBe(keysSigOf(['audius:r1', 'audius:r2', 't1']));
    expect(a).toBe(keysSigOf([' audius:r1 ', 'audius:r2', 'audius:r1']));
    expect(a).not.toBe(keysSigOf(['audius:r2', 'audius:r1']));
    expect(a).not.toBe(keysSigOf(['audius:r1']));
    expect(a).not.toBe(keysSigOf([]));
    expect(a).toMatch(/^[0-9a-z.]{1,64}$/);
    expect(a.startsWith('2.')).toBe(true);
    expect(keysSigOf([])).toMatch(/^0\.[0-9a-z]+\.[0-9a-z]+$/);
  });

  it('isForeignPlaylist / tombstoneApplies / playlistNeedsSync 的账号与基线判定', () => {
    expect(isForeignPlaylist({ remoteOwnerId: 7 }, 42)).toBe(true);
    expect(isForeignPlaylist({ remoteOwnerId: 42 }, 42)).toBe(false);
    expect(isForeignPlaylist({}, 42)).toBe(false);
    expect(isForeignPlaylist({ remoteOwnerId: 7 }, null)).toBe(false);

    expect(tombstoneApplies({ remoteId: 1, deletedAt: 0 }, 42)).toBe(true);
    expect(tombstoneApplies({ remoteId: 1, deletedAt: 0, ownerId: 42 }, 42)).toBe(true);
    expect(tombstoneApplies({ remoteId: 1, deletedAt: 0, ownerId: 7 }, 42)).toBe(false);
    expect(tombstoneApplies({ remoteId: 1, deletedAt: 0, ownerId: 7 }, null)).toBe(false);
    expect(tombstoneApplies({ remoteId: 1, deletedAt: 0 }, null)).toBe(true);

    const localOnly = localPlaylist({ id: 'pl-a', name: '本地' });
    expect(playlistNeedsSync(localOnly, 42)).toBe(true);
    expect(playlistNeedsSync({ ...localOnly, remoteId: 5, remoteOwnerId: 7 }, 42)).toBe(false);

    const synced = localPlaylist({
      id: 'pl-b',
      name: '对齐',
      keys: ['audius:r1', 't1'],
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '对齐',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    expect(playlistNeedsSync(synced, 42)).toBe(false);
    expect(playlistNeedsSync({ ...synced, name: '改过' }, 42)).toBe(true);
    expect(playlistNeedsSync({ ...synced, keys: ['audius:r2'] }, 42)).toBe(true);
    expect(playlistNeedsSync({ ...synced, remoteKeysSig: undefined }, 42)).toBe(true);
  });

  it('hasPendingPlaylistWork 统计待建/待改/墓碑，并忽略外账号与已绑定的墓碑', () => {
    const synced = localPlaylist({
      id: 'pl-a',
      name: '对齐',
      keys: ['audius:r1'],
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '对齐',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    const foreign = localPlaylist({ id: 'pl-f', name: '外账', remoteId: 9, remoteOwnerId: 7 });
    expect(hasPendingPlaylistWork({ playlists: [synced, foreign], playlistTombstones: [] }, 42)).toBe(false);
    expect(
      hasPendingPlaylistWork({ playlists: [synced], playlistTombstones: [{ remoteId: 6, deletedAt: 1, ownerId: 42 }] }, 42),
    ).toBe(true);
    expect(
      hasPendingPlaylistWork({ playlists: [synced], playlistTombstones: [{ remoteId: 6, deletedAt: 1, ownerId: 7 }] }, 42),
    ).toBe(false);
    expect(
      hasPendingPlaylistWork({ playlists: [synced], playlistTombstones: [{ remoteId: 5, deletedAt: 1, ownerId: 42 }] }, 42),
    ).toBe(false);
    expect(hasPendingPlaylistWork({ playlists: [localPlaylist({ id: 'pl-new', name: '新' })], playlistTombstones: [] }, 42)).toBe(true);
  });

  it('normalizeRemotePlaylistList 一次拿全校验，残缺/重复 id/trackCount 非法一律 null', () => {
    const s = summary(5, '云端');
    expect(normalizeRemotePlaylistList({ playlists: [s], total: 1, limit: 200 })).toEqual([s]);
    expect(normalizeRemotePlaylistList({ playlists: [], total: 0, limit: 200 })).toEqual([]);
    /* total > 条数：分页没拿全，不能当完整清单 */
    expect(normalizeRemotePlaylistList({ playlists: [s], total: 2, limit: 200 })).toBeNull();
    expect(normalizeRemotePlaylistList({ playlists: [], total: 1, limit: 200 })).toBeNull();
    expect(
      normalizeRemotePlaylistList({ playlists: 'nope', total: 0, limit: 200 } as unknown as ApiPlaylistListResult),
    ).toBeNull();
    expect(normalizeRemotePlaylistList({ playlists: [s, { ...s }], total: 2, limit: 200 })).toBeNull();
    expect(normalizeRemotePlaylistList({ playlists: [{ ...s, id: 0 }], total: 1, limit: 200 })).toBeNull();
    expect(normalizeRemotePlaylistList({ playlists: [{ ...s, name: '   ' }], total: 1, limit: 200 })).toBeNull();
    expect(normalizeRemotePlaylistList({ playlists: [{ ...s, trackCount: -1 }], total: 1, limit: 200 })).toBeNull();
  });

  it('parseRemotePlaylistDetail 校验信封并登记曲目元数据；残缺返回 null', () => {
    const s = summary(5, '云端', 2);
    const rows = [apiRow(11, 'audius', 'r1', '服务端一号'), apiRow(12, 'audius', 'r2', '服务端二号')];
    const parsed = parseRemotePlaylistDetail(s, detailOf(s, rows));
    expect(parsed).toEqual({
      remoteId: 5,
      name: '云端',
      keys: ['audius:r1', 'audius:r2'],
      keysSig: keysSigOf(['audius:r1', 'audius:r2']),
      updatedAt: s.updatedAt,
    });

    /* id 对不上 / 行数对不上 / 坏行 / 歌单名空 */
    expect(parseRemotePlaylistDetail(s, { playlist: { ...s, id: 6 }, tracks: rows })).toBeNull();
    expect(parseRemotePlaylistDetail(s, { playlist: { ...s, trackCount: 2 }, tracks: [rows[0]!] })).toBeNull();
    expect(parseRemotePlaylistDetail(s, { playlist: s, tracks: 'nope' as unknown as ApiTrackRow[] })).toBeNull();
    for (const bad of [
      [null],
      [{ ...rows[0], id: 0 }],
      [{ ...rows[0], source: '  ' }],
      [{ ...rows[0], externalId: '' }],
    ]) {
      expect(
        parseRemotePlaylistDetail(s, { playlist: { ...s, trackCount: 1 }, tracks: bad as ApiTrackRow[] }),
      ).toBeNull();
    }
    expect(parseRemotePlaylistDetail(s, { playlist: { ...s, name: '  ' }, tracks: rows })).toBeNull();

    /* 重复行去重但 trackCount 仍按行数核验 */
    const dup = parseRemotePlaylistDetail(s, detailOf(s, [rows[0]!, { ...rows[0]!, id: 99 }]));
    expect(dup?.keys).toEqual(['audius:r1']);
    expect(dup?.keysSig).toBe(keysSigOf(['audius:r1']));
  });
});

describe('playlistSync · 合并计划 planPlaylistPull', () => {
  const snap = (
    remoteId: number,
    name: string,
    keys: string[],
    updatedAt = '2026-12-28T00:00:00Z',
  ): RemotePlaylistSnapshot => ({
    remoteId,
    name,
    keys,
    keysSig: keysSigOf(keys),
    updatedAt,
  });

  it('远端为空：本地纯本地歌单保留并排队创建，墓碑若远端已无直接兑现', () => {
    const local = [localPlaylist({ id: 'pl-a', name: '本地', keys: ['audius:r1', 't1'] })];
    const tombstones: PlaylistTombstone[] = [{ remoteId: 5, deletedAt: 1, ownerId: 42 }];
    const plan = planPlaylistPull({ local, tombstones, remote: [], uid: 42, now: BASE_MS });
    expect(plan.playlists).toEqual(local);
    expect(plan.tombstones).toEqual([]);
    expect(plan.dirty).toEqual(['pl-a']);
    expect(plan.pendingDeletes).toEqual([]);
    expect(plan.created).toBe(0);
    expect(plan.adopted).toBe(0);
    expect(plan.removed).toBe(0);
  });

  it('远端有本地无：导入为确定性 id pl-r<remoteId>，保留基线；撞 id 时加后缀', () => {
    const local = [localPlaylist({ id: 'pl-r5', name: '本地占位' })];
    const remote = [snap(5, '云端五号', ['audius:r1', 'audius:r2'])];
    const plan = planPlaylistPull({ local, tombstones: [], remote, uid: 42, now: BASE_MS + 100 });
    expect(plan.created).toBe(1);
    expect(plan.playlists).toHaveLength(2);
    const imported = plan.playlists[1]!;
    expect(imported).toMatchObject({
      id: 'pl-r5-2',
      name: '云端五号',
      keys: ['audius:r1', 'audius:r2'],
      createdAt: BASE_MS + 100,
      updatedAt: Date.parse('2026-12-28T00:00:00Z'),
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '云端五号',
      remoteKeysSig: keysSigOf(['audius:r1', 'audius:r2']),
      remoteUpdatedAt: '2026-12-28T00:00:00Z',
    });
    /* 本地占位仍是纯本地歌单，待创建 */
    expect(plan.dirty).toEqual(['pl-r5']);
  });

  it('本地干净匹配远端：远端未变不落 dirty；远端改名/改曲目时采纳并保留本地演示 key', () => {
    const base = localPlaylist({
      id: 'pl-a',
      name: '旧名',
      keys: ['audius:r1', 't1'],
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '旧名',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    const unchanged = planPlaylistPull({
      local: [base],
      tombstones: [],
      remote: [snap(5, '旧名', ['audius:r1'])],
      uid: 42,
      now: BASE_MS,
    });
    expect(unchanged.adopted).toBe(0);
    expect(unchanged.dirty).toEqual([]);
    expect(unchanged.playlists[0]).toEqual({
      ...base,
      remoteUpdatedAt: '2026-12-28T00:00:00Z',
    });

    const changed = planPlaylistPull({
      local: [base],
      tombstones: [],
      remote: [snap(5, '新名', ['audius:r2', 'audius:r1'], '2026-12-28T01:02:03Z')],
      uid: 42,
      now: BASE_MS,
    });
    expect(changed.adopted).toBe(1);
    expect(changed.dirty).toEqual([]);
    expect(changed.playlists[0]).toMatchObject({
      id: 'pl-a',
      name: '新名',
      keys: ['audius:r2', 'audius:r1', 't1'],
      updatedAt: Date.parse('2026-12-28T01:02:03Z'),
      remoteName: '新名',
      remoteKeysSig: keysSigOf(['audius:r2', 'audius:r1']),
      remoteUpdatedAt: '2026-12-28T01:02:03Z',
    });
  });

  it('本地有未同步修改：本地优先保留内容，基线推进到远端当前值并排队推送', () => {
    const local = localPlaylist({
      id: 'pl-a',
      name: '我的改名',
      keys: ['audius:r9', 't1'],
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '旧名',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    const plan = planPlaylistPull({
      local: [local],
      tombstones: [],
      remote: [snap(5, '远端改名', ['audius:r2'])],
      uid: 42,
      now: BASE_MS,
    });
    expect(plan.dirty).toEqual(['pl-a']);
    expect(plan.playlists[0]).toMatchObject({
      name: '我的改名',
      keys: ['audius:r9', 't1'],
      remoteName: '远端改名',
      remoteKeysSig: keysSigOf(['audius:r2']),
    });
    expect(playlistNeedsSync(plan.playlists[0]!, 42)).toBe(true);
  });

  it('远端已删除：本地干净则移除；本地脏则清远端绑定保留本地待重建', () => {
    const clean = localPlaylist({
      id: 'pl-clean',
      name: '干净',
      keys: ['audius:r1'],
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '干净',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    const dirty = localPlaylist({
      id: 'pl-dirty',
      name: '改过',
      keys: ['audius:r1'],
      remoteId: 6,
      remoteOwnerId: 42,
      remoteName: '原名',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    const plan = planPlaylistPull({ local: [clean, dirty], tombstones: [], remote: [], uid: 42, now: BASE_MS });
    expect(plan.removed).toBe(1);
    expect(plan.playlists.map((p) => p.id)).toEqual(['pl-dirty']);
    expect(plan.playlists[0]?.remoteId).toBeUndefined();
    expect(plan.playlists[0]?.name).toBe('改过');
    expect(plan.dirty).toEqual(['pl-dirty']);
  });

  it('墓碑：远端仍在的保留并封住导入、标记 pendingDeletes；外账号墓碑原样保留且不兑现', () => {
    const tombstones: PlaylistTombstone[] = [
      { remoteId: 5, deletedAt: 10, ownerId: 42 },
      { remoteId: 6, deletedAt: 20, ownerId: 7 },
      { remoteId: 7, deletedAt: 30 },
      { remoteId: 8, deletedAt: 40, ownerId: 42 },
    ];
    const remote = [
      snap(5, '待删五号', []),
      snap(6, '外账号六号', []),
      snap(7, '待删七号', []),
      snap(9, '新歌单', []),
    ];
    const plan = planPlaylistPull({ local: [], tombstones, remote, uid: 42, now: BASE_MS });
    expect(plan.pendingDeletes).toEqual([5, 7]);
    expect(plan.tombstones).toEqual([
      { remoteId: 5, deletedAt: 10, ownerId: 42 },
      { remoteId: 6, deletedAt: 20, ownerId: 7 },
      { remoteId: 7, deletedAt: 30 },
    ]);
    /* 5/7 被墓碑封住不导入；6 属于外账号墓碑但 id 仍在远端清单里（异常情形）按远端导入；8 远端已无直接兑现 */
    expect(plan.playlists.map((p) => p.remoteId)).toEqual([6, 9]);
    expect(plan.created).toBe(2);
  });

  it('账号隔离：外账号歌单原样保留、不匹配远端也不推送', () => {
    const foreign = localPlaylist({
      id: 'pl-foreign',
      name: '甲的私有',
      keys: ['audius:a1'],
      remoteId: 5,
      remoteOwnerId: 7,
      remoteName: '甲的私有',
      remoteKeysSig: keysSigOf(['audius:a1']),
    });
    const plan = planPlaylistPull({
      local: [foreign],
      tombstones: [],
      remote: [],
      uid: 42,
      now: BASE_MS,
    });
    expect(plan.playlists).toEqual([foreign]);
    expect(plan.removed).toBe(0);
    expect(plan.dirty).toEqual([]);
  });

  it('远端导入封顶 MAX_PLAYLISTS（200）', () => {
    const local = Array.from({ length: 200 }, (_, i) =>
      localPlaylist({
        id: `pl-${i}`,
        name: `本地${i}`,
        remoteId: 1000 + i,
        remoteOwnerId: 42,
        remoteName: `本地${i}`,
        remoteKeysSig: keysSigOf([]),
      }),
    );
    const remote = [
      ...local.map((p) => snap(p.remoteId as number, p.name, [])),
      snap(5000, '第 201 张', []),
    ];
    const plan = planPlaylistPull({ local, tombstones: [], remote, uid: 42, now: BASE_MS });
    expect(plan.playlists).toHaveLength(200);
    expect(plan.created).toBe(0);
  });
});

describe('playlistSync · 启动拉取与推送', () => {
  it('本地歌单首次同步：拉空列表 → POST 创建 → PUT 整表上传（本地演示 key 不上传）', async () => {
    seedSignedIn(42);
    const localId = usePlaylistStore.getState().createPlaylist('通勤', { keys: ['audius:r1', 't1'], now: BASE_MS })!;
    /* 曲库里有完整远端元数据：PUT tracks 必须带上，不能覆盖成空壳 */
    const api = {
      ...apiTrack('audius', 'r1', '远端曲 1'),
      artist: '艺人 1',
      album: '远端专辑 1',
      duration: 210,
      artwork: 'https://cdn.example.com/a.jpg',
      license: 'CC-BY',
    };
    seedCatalog([api]);

    const stub = stubPlaylistApi({
      'POST /library/playlists': () => json(201, { data: summary(71, '通勤', 0, '2026-12-28T00:00:05Z') }),
      'PUT /library/playlists/71/tracks': (call) =>
        replaceOk(71, '通勤', ((call.body?.tracks as unknown[]) ?? []).length, '2026-12-28T00:00:06Z'),
    });

    startPlaylistSync();
    await flushPlaylistSync();

    expect(phase()).toBe('synced');
    const pl = usePlaylistStore.getState().playlists.find((p) => p.id === localId)!;
    expect(pl).toMatchObject({
      name: '通勤',
      keys: ['audius:r1', 't1'],
      remoteId: 71,
      remoteOwnerId: 42,
      remoteName: '通勤',
      remoteKeysSig: keysSigOf(['audius:r1']),
      remoteUpdatedAt: '2026-12-28T00:00:06Z',
    });
    expect(stub.byRoute('POST /library/playlists')).toHaveLength(1);
    expect(stub.byRoute('POST /library/playlists')[0]?.body).toEqual({ name: '通勤', description: '' });
    const puts = stub.byRoute('PUT /library/playlists/71/tracks');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.body).toEqual({
      tracks: [
        {
          source: 'audius',
          id: 'r1',
          title: '远端曲 1',
          artist: '艺人 1',
          album: '远端专辑 1',
          duration: 210,
          artwork: 'https://cdn.example.com/a.jpg',
          license: 'CC-BY',
          previewOnly: false,
          lossless: false,
        },
      ],
    });
    expect(stub.byRoute('GET /library/playlists')).toHaveLength(1);

    /* 再冲刷一次：没有待同步内容，不再发写请求 */
    await flushPlaylistSync();
    expect(stub.byRoute('POST /library/playlists')).toHaveLength(1);
    expect(stub.byRoute('PATCH /library/playlists/71')).toHaveLength(0);
    expect(stub.byRoute('PUT /library/playlists/71/tracks')).toHaveLength(1);
  });

  it('远端歌单导入本地：曲目元数据进登记簿，后续加曲目按顺序整表替换', async () => {
    seedSignedIn(42);
    const s5 = summary(5, '云端精选', 2, '2026-12-28T00:00:10Z');
    const rows = [apiRow(11, 'audius', 'r1', '远端曲 1'), apiRow(12, 'audius', 'r2', '远端曲 2')];
    const stub = stubPlaylistApi({
      'GET /library/playlists': () => jsonList([s5]),
      'GET /library/playlists/5': () => jsonDetail(s5, rows),
      'PUT /library/playlists/5/tracks': (call) =>
        replaceOk(5, '云端精选', ((call.body?.tracks as unknown[]) ?? []).length, '2026-12-28T00:01:00Z'),
    });

    startPlaylistSync();
    await flushPlaylistSync();

    expect(phase()).toBe('synced');
    const imported = usePlaylistStore.getState().playlists.find((p) => p.id === 'pl-r5')!;
    expect(imported).toMatchObject({
      name: '云端精选',
      keys: ['audius:r1', 'audius:r2'],
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '云端精选',
      remoteKeysSig: keysSigOf(['audius:r1', 'audius:r2']),
      updatedAt: Date.parse('2026-12-28T00:00:10Z'),
    });
    expect(stub.byRoute('PUT /library/playlists/5/tracks')).toHaveLength(0);

    /* 本地加一首（登记簿里没有元数据的 key 走兜底形状）并把新歌移到首位 */
    const st = usePlaylistStore.getState();
    st.addToPlaylist('pl-r5', 'audius:r3');
    st.movePlaylistKey('pl-r5', 2, 0);

    await flushPlaylistSync();
    const puts = stub.byRoute('PUT /library/playlists/5/tracks');
    expect(puts).toHaveLength(1);
    const sent = puts[0]?.body?.tracks as ApiTrack[];
    expect(sent.map((t) => `${t.source}:${t.id}`)).toEqual(['audius:r3', 'audius:r1', 'audius:r2']);
    expect(sent[0]).toEqual({
      source: 'audius',
      id: 'r3',
      title: 'r3',
      artist: '',
      duration: 0,
      previewOnly: false,
      lossless: false,
    });
    /* 从远端详情登记过的曲目保留完整元数据 */
    expect(sent[1]).toMatchObject({ title: '远端曲 1', artist: '虚构艺人', duration: 200, album: '测试专辑' });
    expect(usePlaylistStore.getState().playlists.find((p) => p.id === 'pl-r5')?.remoteKeysSig).toBe(
      keysSigOf(['audius:r3', 'audius:r1', 'audius:r2']),
    );
    expect(usePlaylistSyncStore.getState().lastSyncedAt).not.toBeNull();
  });

  it('采纳远端改名/改曲目：不发写请求；本地脏则推送 PATCH + PUT 覆盖远端', async () => {
    seedSignedIn(42);
    const local = usePlaylistStore.getState();
    const a = local.createPlaylist('旧名', { keys: ['audius:r1', 't1'], now: BASE_MS })!;
    const b = local.createPlaylist('我的改名', { keys: ['audius:r9'], now: BASE_MS + 1 })!;
    local.setPlaylistRemote(a, {
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '旧名',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    local.setPlaylistRemote(b, {
      remoteId: 6,
      remoteOwnerId: 42,
      remoteName: '原名',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });

    const s5 = summary(5, '新名', 2, '2026-12-28T02:00:00Z');
    const s6 = summary(6, '远端名', 1, '2026-12-28T02:00:00Z');
    const stub = stubPlaylistApi({
      'GET /library/playlists': () => jsonList([s5, s6]),
      'GET /library/playlists/5': () => jsonDetail(s5, [apiRow(11, 'audius', 'r2'), apiRow(12, 'audius', 'r1')]),
      'GET /library/playlists/6': () => jsonDetail(s6, [apiRow(21, 'audius', 'r1')]),
      'PATCH /library/playlists/6': () => jsonSummary(summary(6, '我的改名', 1, '2026-12-28T02:01:00Z')),
      'PUT /library/playlists/6/tracks': (call) =>
        replaceOk(6, '我的改名', ((call.body?.tracks as unknown[]) ?? []).length, '2026-12-28T02:02:00Z'),
    });

    startPlaylistSync();
    await flushPlaylistSync();

    expect(phase()).toBe('synced');
    const after = usePlaylistStore.getState().playlists;
    const pa = after.find((p) => p.id === a)!;
    expect(pa).toMatchObject({
      name: '新名',
      keys: ['audius:r2', 'audius:r1', 't1'],
      remoteName: '新名',
      remoteKeysSig: keysSigOf(['audius:r2', 'audius:r1']),
      remoteUpdatedAt: '2026-12-28T02:00:00Z',
    });
    const pb = after.find((p) => p.id === b)!;
    expect(pb).toMatchObject({
      name: '我的改名',
      keys: ['audius:r9'],
      remoteName: '我的改名',
      remoteKeysSig: keysSigOf(['audius:r9']),
      remoteUpdatedAt: '2026-12-28T02:02:00Z',
    });
    expect(stub.byRoute('PUT /library/playlists/5/tracks')).toHaveLength(0);
    expect(stub.byRoute('PATCH /library/playlists/5')).toHaveLength(0);
    const patch = stub.byRoute('PATCH /library/playlists/6');
    expect(patch).toHaveLength(1);
    expect(patch[0]?.body).toEqual({ name: '我的改名' });
    const puts = stub.byRoute('PUT /library/playlists/6/tracks');
    expect(puts).toHaveLength(1);
    expect((puts[0]?.body?.tracks as ApiTrack[]).map((t) => t.id)).toEqual(['r9']);
  });

  it('本地改歌单触发防抖推送：pending → 防抖窗口到点后 PUT，期间多次改动合并为一次', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    seedSignedIn(42);
    const s5 = summary(5, '云端', 1, '2026-12-28T00:00:00Z');
    const stub = stubPlaylistApi({
      'GET /library/playlists': () => jsonList([s5]),
      'GET /library/playlists/5': () => jsonDetail(s5, [apiRow(11, 'audius', 'r1')]),
      'PUT /library/playlists/5/tracks': (call) =>
        replaceOk(5, '云端', ((call.body?.tracks as unknown[]) ?? []).length, '2026-12-28T00:00:30Z'),
    });

    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('synced');

    usePlaylistStore.getState().addToPlaylist('pl-r5', 'audius:r2');
    usePlaylistStore.getState().addToPlaylist('pl-r5', 'audius:r3');
    expect(phase()).toBe('pending');
    expect(stub.byRoute('PUT /library/playlists/5/tracks')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(PLAYLIST_SYNC_DEBOUNCE_MS - 10);
    await flushMicrotasks();
    expect(stub.byRoute('PUT /library/playlists/5/tracks')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(20);
    await flushMicrotasks(60);
    expect(stub.byRoute('PUT /library/playlists/5/tracks')).toHaveLength(1);
    expect(phase()).toBe('synced');
  });

  it('远端删除传播：本地干净歌单被移除；本地删除登记墓碑并 DELETE 远端', async () => {
    seedSignedIn(42);
    const local = usePlaylistStore.getState();
    const gone = local.createPlaylist('远端删了', { keys: ['audius:r1'], now: BASE_MS })!;
    const dying = local.createPlaylist('我来删', { keys: ['audius:r2'], now: BASE_MS + 1 })!;
    local.setPlaylistRemote(gone, {
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '远端删了',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    local.setPlaylistRemote(dying, {
      remoteId: 6,
      remoteOwnerId: 42,
      remoteName: '我来删',
      remoteKeysSig: keysSigOf(['audius:r2']),
    });

    stubPlaylistApi({
      'GET /library/playlists': () => jsonList([]),
    });

    startPlaylistSync();
    await flushPlaylistSync();

    expect(phase()).toBe('synced');
    expect(usePlaylistStore.getState().playlists.map((p) => p.id)).toEqual([]);

    /* 本地删掉带远端绑定的歌单 → 墓碑 → 下一轮推送 DELETE 远端 */
    const stub2 = stubPlaylistApi({
      'DELETE /library/playlists/5': () => json(200, { data: { deleted: 5 } }),
    });
    const newId = usePlaylistStore.getState().createPlaylist('新单', { keys: [], now: BASE_MS + 2 })!;
    usePlaylistStore.getState().setPlaylistRemote(newId, {
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '别复活',
      remoteKeysSig: keysSigOf([]),
    });
    usePlaylistStore.getState().deletePlaylist(newId, { now: BASE_MS + 3 });
    expect(usePlaylistStore.getState().playlistTombstones).toEqual([
      { remoteId: 5, deletedAt: BASE_MS + 3, ownerId: 42 },
    ]);

    await flushPlaylistSync();
    expect(usePlaylistStore.getState().playlists).toEqual([]);
    expect(usePlaylistStore.getState().playlistTombstones).toEqual([]);
    expect(stub2.byRoute('DELETE /library/playlists/5')).toHaveLength(1);
    expect(stub2.byRoute('POST /library/playlists')).toHaveLength(0);
  });

  it('PUT 遇 404：清远端绑定并按新歌单重建（POST + PUT 到新 id）', async () => {
    seedSignedIn(42);
    const id = usePlaylistStore.getState().createPlaylist('重建我', { keys: ['audius:r1'], now: BASE_MS })!;
    usePlaylistStore.getState().setPlaylistRemote(id, {
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '重建我',
      remoteKeysSig: keysSigOf([]),
    });
    const s5 = summary(5, '重建我', 0);
    const stub = stubPlaylistApi({
      'GET /library/playlists': () => jsonList([s5]),
      'GET /library/playlists/5': () => jsonDetail(s5, []),
      'PUT /library/playlists/5/tracks': () => json(404, { error: '歌单不存在或不属于当前用户', code: 'not_found' }),
      'POST /library/playlists': () => json(201, { data: summary(99, '重建我', 0, '2026-12-28T04:00:00Z') }),
      'PUT /library/playlists/99/tracks': (call) =>
        replaceOk(99, '重建我', ((call.body?.tracks as unknown[]) ?? []).length, '2026-12-28T04:00:01Z'),
    });

    startPlaylistSync();
    await flushPlaylistSync();

    expect(phase()).toBe('synced');
    const pl = usePlaylistStore.getState().playlists.find((p) => p.id === id)!;
    expect(pl).toMatchObject({
      remoteId: 99,
      remoteOwnerId: 42,
      remoteName: '重建我',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    expect(stub.byRoute('PUT /library/playlists/5/tracks')).toHaveLength(1);
    expect(stub.byRoute('POST /library/playlists')).toHaveLength(1);
    expect(stub.byRoute('PUT /library/playlists/99/tracks')).toHaveLength(1);
  });

  it('账号隔离：外账号歌单不推送、不清理，远端清单也不重复导入', async () => {
    seedSignedIn(42);
    const foreign = usePlaylistStore.getState().createPlaylist('甲的私有', { keys: ['audius:a1'], now: BASE_MS })!;
    usePlaylistStore.getState().setPlaylistRemote(foreign, {
      remoteId: 5,
      remoteOwnerId: 7,
      remoteName: '甲的私有',
      remoteKeysSig: keysSigOf(['audius:a1']),
    });
    const stub = stubPlaylistApi({
      'GET /library/playlists': () => jsonList([]),
    });

    startPlaylistSync();
    await flushPlaylistSync();

    expect(phase()).toBe('synced');
    const after = usePlaylistStore.getState().playlists;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: foreign, name: '甲的私有', remoteId: 5, remoteOwnerId: 7 });
    expect(stub.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('删除墓碑遇远端 404 视为已删；拉取响应残缺归 error 且保留本地', async () => {
    seedSignedIn(42);
    const s5 = summary(5, '墓碑', 0);
    const id = usePlaylistStore.getState().createPlaylist('墓碑', { keys: [], now: BASE_MS })!;
    usePlaylistStore.getState().setPlaylistRemote(id, {
      remoteId: 5,
      remoteOwnerId: 42,
      remoteName: '墓碑',
      remoteKeysSig: keysSigOf([]),
    });
    const stub = stubPlaylistApi({
      'GET /library/playlists': () => jsonList([s5]),
      'GET /library/playlists/5': () => jsonDetail(s5, []),
      'DELETE /library/playlists/5': () => json(404, { error: '歌单不存在或不属于当前用户', code: 'not_found' }),
    });
    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('synced');

    usePlaylistStore.getState().deletePlaylist(id, { now: BASE_MS + 1 });
    expect(usePlaylistStore.getState().playlistTombstones).toEqual([
      { remoteId: 5, deletedAt: BASE_MS + 1, ownerId: 42 },
    ]);
    await flushPlaylistSync();
    expect(phase()).toBe('synced');
    expect(usePlaylistStore.getState().playlistTombstones).toEqual([]);
    expect(stub.byRoute('DELETE /library/playlists/5')).toHaveLength(1);

    stopPlaylistSync();
    resetPlaylistSyncForTests();

    /* 响应残缺：歌单 trackCount=2 但详情只回 1 行 → error（不是 offline），本地歌单原样保留 */
    seedSignedIn(42);
    usePlaylistStore.getState().resetLibrary();
    const keep = usePlaylistStore.getState().createPlaylist('本地留着', { keys: ['audius:r1'], now: BASE_MS })!;
    const bad = summary(5, '坏详情', 2);
    stubPlaylistApi({
      'GET /library/playlists': () => jsonList([bad]),
      'GET /library/playlists/5': () => json(200, { data: { playlist: bad, tracks: [apiRow(11, 'audius', 'r1')] } }),
    });
    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('error');
    expect(usePlaylistSyncStore.getState().error).toBe('歌单响应不完整');
    expect(usePlaylistStore.getState().playlists.map((p) => p.id)).toEqual([keep]);
    expect(shownFailureNotices()).toContain('playlist:other');
  });
});

describe('playlistSync · 失败分类与重试', () => {
  it('拉取离线：offline + 一次性提示，15s 自动重试成功', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    seedSignedIn(42);
    let n = 0;
    stubPlaylistApi({
      'GET /library/playlists': () => {
        n += 1;
        if (n === 1) throw new TypeError('Failed to fetch');
        return jsonList([]);
      },
    });
    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('offline');
    expect(usePlaylistSyncStore.getState().error).toContain('连不上音源服务');
    expect(usePlaylistSyncStore.getState().retryAt).toBe(BASE_MS + PLAYLIST_SYNC_RETRY_MS);
    expect(shownFailureNotices().filter((k) => k.startsWith('playlist:'))).toEqual(['playlist:offline']);

    await vi.advanceTimersByTimeAsync(PLAYLIST_SYNC_RETRY_MS);
    await flushMicrotasks(60);
    expect(phase()).toBe('synced');
    expect(n).toBe(2);
  });

  it('拉取 429 带 Retry-After：rate-limited 并按服务端秒数自动重拉', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    seedSignedIn(42);
    let n = 0;
    stubPlaylistApi({
      'GET /library/playlists': () => {
        n += 1;
        if (n === 1) {
          return json(429, { error: '请求过于频繁', code: 'rate_limited' }, { 'Retry-After': '7' });
        }
        return jsonList([]);
      },
    });
    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('rate-limited');
    expect(usePlaylistSyncStore.getState().error).toBe('请求过于频繁');
    expect(usePlaylistSyncStore.getState().retryAt).toBe(BASE_MS + 7000);
    expect(shownFailureNotices()).toContain('playlist:rate-limited');

    await vi.advanceTimersByTimeAsync(7000);
    await flushMicrotasks(60);
    expect(phase()).toBe('synced');
    expect(n).toBe(2);
  });

  it('推送 5xx：error 保留真实原因并按 15s 自动重推', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    seedSignedIn(42);
    usePlaylistStore.getState().createPlaylist('待上传', { keys: [], now: BASE_MS });
    let n = 0;
    stubPlaylistApi({
      'GET /library/playlists': () => jsonList([]),
      'POST /library/playlists': () => {
        n += 1;
        if (n === 1) return json(503, { error: '数据库暂时不可用', code: 'service_unavailable' });
        return json(201, { data: summary(71, '待上传', 0, '2026-12-28T00:00:05Z') });
      },
    });
    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('error');
    expect(usePlaylistSyncStore.getState().error).toBe('数据库暂时不可用');
    expect(shownFailureNotices()).toContain('playlist:other');
    expect(usePlaylistStore.getState().playlists[0]?.remoteId).toBeUndefined();

    await vi.advanceTimersByTimeAsync(PLAYLIST_SYNC_RETRY_MS);
    await flushMicrotasks(60);
    expect(phase()).toBe('synced');
    expect(usePlaylistStore.getState().playlists[0]?.remoteId).toBe(71);
    expect(n).toBe(2);
  });

  it('401 联动会话过期并停表；会话恢复后手动 retryPlaylistSync 可重拉并建单', async () => {
    seedSignedIn(42);
    const localId = usePlaylistStore.getState().createPlaylist('过期前已建', { keys: [], now: BASE_MS })!;
    let n = 0;
    stubPlaylistApi({
      'GET /library/playlists': () => {
        n += 1;
        if (n === 1) return json(401, { error: '登录状态已过期', code: 'unauthenticated' });
        return jsonList([]);
      },
      'POST /library/playlists': () => json(201, { data: summary(71, '过期前已建', 0, '2026-12-28T00:00:05Z') }),
    });
    startPlaylistSync();
    await flushPlaylistSync();
    expect(phase()).toBe('stopped');
    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(usePlaylistStore.getState().playlists.map((p) => p.id)).toEqual([localId]);

    /* 会话恢复后手动重试：本地歌单仍在，拉取空列表后创建到服务端 */
    seedSignedIn(42);
    await retryPlaylistSync();
    expect(phase()).toBe('synced');
    expect(n).toBe(2);
    expect(usePlaylistStore.getState().playlists[0]?.remoteId).toBe(71);
  });

  it('stop/reset 清状态', () => {
    stopPlaylistSync();
    expect(phase()).toBe('idle');
    resetPlaylistSyncForTests();
    expect(phase()).toBe('idle');
  });
});
