import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_QUEUE_PLAYBACK,
  QUEUE_POSITION_MIN_DELTA_SECONDS,
  QUEUE_POSITION_SYNC_MS,
  QUEUE_SYNC_DEBOUNCE_MS,
  QUEUE_SYNC_RETRY_MS,
  flushQueueSync,
  parseRemoteQueue,
  playbackSyncSignatureOf,
  queueSyncSignatureOf,
  resetQueueSyncForTests,
  retryQueueSync,
  sessionSyncSignatureOf,
  startQueueSync,
  stopQueueSync,
  syncablePlaybackOf,
  syncableQueueOf,
  useQueueSyncStore,
} from './queueSync';
import {
  API_BASE,
  getQueue,
  rowToApiTrack,
  type ApiQueueDetail,
  type ApiTrack,
  type ApiTrackRow,
} from '../lib/api';
import { remoteOf, toLocalTrack, type RemoteTrack } from '../lib/trackBridge';
import type { Track } from '../data/music';
import { currentTrackOf, usePlayerStore } from './playerStore';
import { usePlaylistStore } from './playlistStore';
import {
  AUTH_STORAGE_KEY,
  resetAuthForTests,
  useAuthStore,
  type AuthSessionMeta,
} from './authStore';
import { resetPlayerStore } from '../test/utils';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { resetFailureNotices, shownFailureNotices } from '../hooks/failureNotice';
import { clearToasts } from '../hooks/useToasts';

const BASE_MS = Date.parse('2026-12-28T00:00:00Z');
const DEFAULT_PLAYBACK_BODY = {
  shuffle: false,
  repeat: 'all',
  playing: true,
  positionSeconds: 0,
  volume: 72,
  muted: false,
};
const QUEUE_URL = `${API_BASE}/library/queue`;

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

function remoteTrack(source: string, id: string, title?: string): Track {
  return toLocalTrack(apiTrack(source, id, title));
}

function apiRow(
  rowId: number,
  source: string,
  externalId: string,
  title = `${source}-${externalId}`,
): ApiTrackRow {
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

function emptyQueueResponse() {
  return json(200, {
    data: {
      queue: { trackCount: 0, currentTrackId: null, updatedAt: null },
      tracks: [],
    },
  });
}

function queueDetailResponse(
  rows: ApiTrackRow[],
  currentTrackId: number | null = null,
  playback?: Record<string, unknown>,
) {
  return json(200, {
    data: {
      queue: {
        trackCount: rows.length,
        currentTrackId,
        updatedAt: '2026-12-28T00:00:00Z',
        ...(playback ?? {}),
      },
      tracks: rows,
    },
  });
}

function emptySnapshotResponse(playback: Record<string, unknown>) {
  return json(200, {
    data: {
      queue: {
        trackCount: 0,
        currentTrackId: null,
        updatedAt: '2026-12-28T00:00:00Z',
        ...playback,
      },
      tracks: [],
    },
  });
}

function putOkResponse() {
  return json(200, {
    data: { queue: { trackCount: 0, currentTrackId: null, updatedAt: null }, tracks: [] },
  });
}

interface StubCall {
  url: string;
  method: string;
  body?: Record<string, unknown>;
  headers: Headers;
}

interface QueueStub {
  calls: StubCall[];
  getCalls: StubCall[];
  putCalls: StubCall[];
}

function stubQueueApi(handlers: {
  get?: (call: StubCall, n: number) => Response | Promise<Response>;
  put?: (call: StubCall, n: number) => Response | Promise<Response>;
} = {}): QueueStub {
  const calls: StubCall[] = [];
  let getN = 0;
  let putN = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: StubCall = {
        url: String(input),
        method: String(init?.method ?? 'GET').toUpperCase(),
        body: init?.body == null ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>),
        headers: new Headers(init?.headers),
      };
      calls.push(call);
      if (call.url === QUEUE_URL && call.method === 'GET') {
        getN += 1;
        return handlers.get ? handlers.get(call, getN) : emptyQueueResponse();
      }
      if (call.url === QUEUE_URL && call.method === 'PUT') {
        putN += 1;
        return handlers.put ? handlers.put(call, putN) : putOkResponse();
      }
      return json(404, { error: 'not found', code: 'not_found' });
    }),
  );
  return {
    calls,
    get getCalls() {
      return calls.filter((c) => c.url === QUEUE_URL && c.method === 'GET');
    },
    get putCalls() {
      return calls.filter((c) => c.url === QUEUE_URL && c.method === 'PUT');
    },
  };
}

function seedQueue(list: Track[], idx = 0) {
  usePlayerStore.setState({
    tracks: list,
    order: list.map((_, i) => i),
    idx,
    time: 0,
    realDur: 0,
    queueLocked: false,
  });
}

function seedSignedIn() {
  localStorage.setItem('soforge.token', 'test-token-queue-1');
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(USER_META));
  useAuthStore.setState({
    hydrated: true,
    signedIn: true,
    status: 'ready',
    meta: USER_META,
    user: {
      id: 7,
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
  usePlaylistStore.setState({ auth: 'member' });
}

async function flushMicrotasks(times = 30) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function settle() {
  await flushMicrotasks();
}

async function tick(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushMicrotasks();
}

function useFakeClock() {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_MS);
}

function phase() {
  return useQueueSyncStore.getState().phase;
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  usePlaylistStore.getState().resetLibrary();
  resetFavoritesBootstrap();
  resetAuthForTests({ clearStorage: true });
  resetQueueSyncForTests();
  resetFailureNotices();
  clearToasts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterEach(() => {
  resetQueueSyncForTests();
  resetAuthForTests({ clearStorage: true });
  clearToasts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('queueSync · 纯函数投影', () => {
  it('syncableQueueOf 只保留带远端身份曲目，按队列顺序去重；当前曲目按远端键定位', () => {
    const local = usePlayerStore.getState().tracks[0];
    const r1 = remoteTrack('audius', '1');
    const r2 = remoteTrack('audius', '2');
    const r1Dup = remoteTrack('audius', '1');
    const tracks = [local, r1, r2, r1Dup];

    /* 当前是本地曲目（idx 指向 local） */
    const localCurrent = syncableQueueOf({ tracks, order: [0, 1, 2, 3], idx: 0 });
    expect(localCurrent.items.map((it) => it.key)).toEqual(['audius:1', 'audius:2']);
    expect(localCurrent.items[0]?.api).toEqual(apiTrack('audius', '1'));
    expect(localCurrent.currentIndex).toBeNull();

    /* 当前是远端曲目 r2（order[2] = 2），重复行被跳过 */
    const remoteCurrent = syncableQueueOf({ tracks, order: [0, 1, 2, 3], idx: 2 });
    expect(remoteCurrent.items.map((it) => it.key)).toEqual(['audius:1', 'audius:2']);
    expect(remoteCurrent.currentIndex).toBe(1);

    /* order 里重复引用同一曲目也只出现一次；越界/空曲目被跳过，当前是本地曲目 */
    const weird = syncableQueueOf({ tracks, order: [1, 1, 99, 0, 2], idx: 3 });
    expect(weird.items.map((it) => it.key)).toEqual(['audius:1', 'audius:2']);
    expect(weird.currentIndex).toBeNull();

    /* 脏 source/id 的远端元数据不参与上传 */
    const r1Remote = remoteOf(r1)!;
    const dirty: RemoteTrack = {
      ...r1,
      remote: { ...r1Remote, api: { ...r1Remote.api, source: '  ', id: ' ' } },
    };
    const dirtyState = syncableQueueOf({
      tracks: [dirty],
      order: [0],
      idx: 0,
    });
    expect(dirtyState).toEqual({ items: [], currentIndex: null });
  });

  it('syncableQueueOf 封顶 2000 首；当前曲目被截掉时 currentIndex 为 null', () => {
    const tracks: Track[] = [];
    for (let i = 0; i <= 2000; i += 1) tracks.push(remoteTrack('audius', String(i)));
    const state = {
      tracks,
      order: tracks.map((_, i) => i),
      idx: 2000,
    };
    const sync = syncableQueueOf(state);
    expect(sync.items).toHaveLength(2000);
    expect(sync.items[0]?.key).toBe('audius:0');
    expect(sync.items[1999]?.key).toBe('audius:1999');
    expect(sync.currentIndex).toBeNull();
  });

  it('queueSyncSignatureOf 只看可同步成员顺序与当前下标，本地曲目变化不影响', () => {
    const locals = usePlayerStore.getState().tracks;
    const r1 = remoteTrack('audius', '1');
    const r2 = remoteTrack('audius', '2');

    const a = queueSyncSignatureOf({ tracks: [r1, r2], order: [0, 1], idx: 0 });
    const same = queueSyncSignatureOf({ tracks: [r1, r2], order: [0, 1], idx: 0 });
    expect(same).toBe(a);
    expect(a).toBe('audius:1\u0001audius:2#0');

    /* 顺序变化 */
    expect(queueSyncSignatureOf({ tracks: [r1, r2], order: [1, 0], idx: 1 })).not.toBe(a);
    /* 当前曲目变化 */
    expect(queueSyncSignatureOf({ tracks: [r1, r2], order: [0, 1], idx: 1 })).toBe(
      'audius:1\u0001audius:2#1',
    );

    /* 两个本地曲目间切换/换序：可同步投影仍是同一份 */
    const s1 = { tracks: [locals[0], locals[1], r1], order: [0, 1, 2], idx: 0 };
    const s2 = { tracks: [locals[0], locals[1], r1], order: [1, 0, 2], idx: 0 };
    expect(queueSyncSignatureOf(s1)).toBe('audius:1#none');
    expect(queueSyncSignatureOf(s2)).toBe('audius:1#none');

    /* 当前是本地曲目 → #none */
    expect(
      queueSyncSignatureOf({ tracks: [locals[0], r1], order: [0, 1], idx: 0 }),
    ).toBe('audius:1#none');
  });

  it('parseRemoteQueue 接受完整信封并映射当前曲目；重复身份去重后保留首个', () => {
    const parsed = parseRemoteQueue({
      queue: { trackCount: 2, currentTrackId: 102 },
      tracks: [apiRow(101, 'audius', 'r1', '服务端一号'), apiRow(102, 'audius', 'r2', '服务端二号')],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.trackCount).toBe(2);
    expect(parsed?.tracks.map((t) => t.id)).toEqual(['audius:r1', 'audius:r2']);
    expect(parsed?.tracks.map((t) => t.title)).toEqual(['服务端一号', '服务端二号']);
    expect(parsed?.currentKey).toBe('audius:r2');
    expect(remoteOf(parsed!.tracks[0])?.api.id).toBe('r1');

    /* 无当前曲目 */
    expect(parseRemoteQueue({ queue: { trackCount: 1, currentTrackId: null }, tracks: [apiRow(1, 'audius', 'x')] })?.currentKey).toBeNull();
    expect(
      parseRemoteQueue({
        queue: { trackCount: 1 },
        tracks: [apiRow(1, 'audius', 'x')],
      } as unknown as ApiQueueDetail)?.currentKey,
    ).toBeNull();

    /* 当前行 id 不存在于列表：currentKey 为 null，不影响曲目还原 */
    expect(
      parseRemoteQueue({
        queue: { trackCount: 1, currentTrackId: 999 },
        tracks: [apiRow(1, 'audius', 'x')],
      })?.currentKey,
    ).toBeNull();

    /* 两行同身份：trackCount 仍按行数核验，本地曲目去重，当前行指向任一 id 都映射到同一身份 */
    const dup = parseRemoteQueue({
      queue: { trackCount: 2, currentTrackId: 202 },
      tracks: [apiRow(201, 'audius', 'dup'), apiRow(202, 'audius', 'dup')],
    });
    expect(dup?.tracks).toHaveLength(1);
    expect(dup?.currentKey).toBe('audius:dup');
    expect(dup?.trackCount).toBe(2);
  });

  it('parseRemoteQueue 拒绝残缺信封/坏行/非法当前 id，宁可返回 null', () => {
    const goodRow = apiRow(1, 'audius', 'x');
    const detail = (over: Partial<ApiQueueDetail> | Record<string, unknown>) =>
      over as ApiQueueDetail;

    expect(parseRemoteQueue(detail({}))).toBeNull();
    expect(parseRemoteQueue(detail({ queue: { trackCount: 0 }, tracks: 'nope' }))).toBeNull();
    expect(
      parseRemoteQueue(detail({ queue: { trackCount: 2, currentTrackId: null }, tracks: [goodRow] })),
    ).toBeNull();
    expect(
      parseRemoteQueue(detail({ queue: { trackCount: '1', currentTrackId: null }, tracks: [goodRow] })),
    ).toBeNull();
    expect(
      parseRemoteQueue(detail({ queue: { trackCount: Number.NaN, currentTrackId: null }, tracks: [goodRow] })),
    ).toBeNull();
    /* 空队列却带当前曲目 id：身份映射不到行，currentKey 归 null 而不是误指 */
    expect(
      parseRemoteQueue(detail({ queue: { trackCount: 0, currentTrackId: 1 }, tracks: [] })),
    ).toEqual({
        tracks: [],
        currentKey: null,
        trackCount: 0,
        playback: null,
        hasSnapshot: false,
      });

    /* 坏行：缺身份/数字 id 非法/非对象 */
    const badRows = [
      [null],
      [{ ...goodRow, externalId: '  ' }],
      [{ ...goodRow, source: '' }],
      [{ ...goodRow, id: 0 }],
      [{ ...goodRow, id: -3 }],
      [{ ...goodRow, id: 'abc' }],
    ];
    for (const rows of badRows) {
      expect(
        parseRemoteQueue(detail({ queue: { trackCount: 1, currentTrackId: null }, tracks: rows })),
      ).toBeNull();
    }

    /* 非法 currentTrackId */
    for (const current of ['abc', 0, -1]) {
      expect(
        parseRemoteQueue(
          detail({ queue: { trackCount: 1, currentTrackId: current as unknown as number }, tracks: [goodRow] }),
        ),
      ).toBeNull();
    }
  });

  it('syncablePlaybackOf 归一化播放状态；当前曲目不可同步时进度记 0', () => {
    const local = usePlayerStore.getState().tracks[0];
    const r1 = remoteTrack('audius', '1');
    const base = {
      tracks: [local, r1],
      order: [0, 1],
      idx: 1,
      time: 42.1236,
      shuffle: true,
      repeat: 'one' as const,
      playing: false,
      volume: 33.6,
      muted: false,
    };
    expect(syncablePlaybackOf(base)).toEqual({
      shuffle: true,
      repeat: 'one',
      playing: false,
      positionSeconds: 42.124,
      volume: 34,
      muted: false,
    });

    /* 当前是本地演示曲目：不把本地进度错配到服务端当前曲目 */
    expect(syncablePlaybackOf({ ...base, idx: 0 })).toEqual({
      ...DEFAULT_QUEUE_PLAYBACK,
      shuffle: true,
      repeat: 'one',
      playing: false,
      volume: 34,
    });

    /* 音量 0 强制静音；越界/非法值归一化 */
    const zeroVol = syncablePlaybackOf({ ...base, volume: 0, muted: false });
    expect(zeroVol.volume).toBe(0);
    expect(zeroVol.muted).toBe(true);
    expect(syncablePlaybackOf({ ...base, volume: 180 }).volume).toBe(100);
    expect(syncablePlaybackOf({ ...base, repeat: 'weird' as unknown as 'all' }).repeat).toBe('all');
    expect(syncablePlaybackOf({ ...base, time: 90_000 }).positionSeconds).toBe(86_400);
  });

  it('playbackSyncSignatureOf 只看离散播放状态，进度变化不改变签名', () => {
    const a = playbackSyncSignatureOf(DEFAULT_QUEUE_PLAYBACK);
    expect(a).toBe('0|all|1|72|0');
    expect(playbackSyncSignatureOf({ ...DEFAULT_QUEUE_PLAYBACK, positionSeconds: 123.4 })).toBe(a);
    expect(playbackSyncSignatureOf({ ...DEFAULT_QUEUE_PLAYBACK, shuffle: true })).not.toBe(a);
    expect(playbackSyncSignatureOf({ ...DEFAULT_QUEUE_PLAYBACK, repeat: 'one' })).not.toBe(a);
    expect(playbackSyncSignatureOf({ ...DEFAULT_QUEUE_PLAYBACK, playing: false })).not.toBe(a);
    expect(playbackSyncSignatureOf({ ...DEFAULT_QUEUE_PLAYBACK, volume: 71 })).not.toBe(a);
    expect(playbackSyncSignatureOf({ ...DEFAULT_QUEUE_PLAYBACK, muted: true })).not.toBe(a);
  });

  it('sessionSyncSignatureOf 合并队列签名与播放离散签名；time 变化不改变签名', () => {
    const r1 = remoteTrack('audius', '1');
    const state = {
      tracks: [r1],
      order: [0],
      idx: 0,
      time: 12,
      shuffle: true,
      repeat: 'one' as const,
      playing: true,
      volume: 50,
      muted: false,
    };
    const sig = sessionSyncSignatureOf(state);
    expect(sig).toBe(
      `${queueSyncSignatureOf(state)}|${playbackSyncSignatureOf(syncablePlaybackOf(state))}`,
    );
    expect(sessionSyncSignatureOf({ ...state, time: 99 })).toBe(sig);
    expect(sessionSyncSignatureOf({ ...state, volume: 49 })).not.toBe(sig);
    expect(sessionSyncSignatureOf({ ...state, shuffle: false })).not.toBe(sig);
  });

  it('parseRemoteQueue 解析快照播放状态；缺快照/旧字段/非法字段时不覆盖本机', () => {
    const row = apiRow(1, 'audius', 'x');
    const withSnapshot = parseRemoteQueue({
      queue: {
        trackCount: 1,
        currentTrackId: 1,
        updatedAt: '2026-12-28T00:00:00Z',
        shuffle: true,
        repeat: 'one',
        playing: false,
        positionSeconds: 12.3456,
        volume: 0,
        muted: false,
      },
      tracks: [row],
    });
    expect(withSnapshot?.hasSnapshot).toBe(true);
    expect(withSnapshot?.playback).toEqual({
      shuffle: true,
      repeat: 'one',
      playing: false,
      positionSeconds: 12.346,
      volume: 0,
      muted: true,
    });

    /* updatedAt 非空但旧服务端没给播放状态字段：保留本机播放状态 */
    const legacy = parseRemoteQueue({
      queue: { trackCount: 1, currentTrackId: 1, updatedAt: '2026-12-28T00:00:00Z' },
      tracks: [row],
    });
    expect(legacy?.hasSnapshot).toBe(true);
    expect(legacy?.playback).toBeNull();

    /* updatedAt 为空：即使字段形制合法也只是默认值，不该覆盖本机 */
    const noSnapshot = parseRemoteQueue({
      queue: {
        trackCount: 0,
        currentTrackId: null,
        updatedAt: null,
        ...DEFAULT_QUEUE_PLAYBACK,
      },
      tracks: [],
    });
    expect(noSnapshot?.hasSnapshot).toBe(false);
    expect(noSnapshot?.playback).toBeNull();

    /* 任一字段非法：整体不采信，回落到本机状态 */
    const bads = [
      { shuffle: 'yes' },
      { repeat: 'loop' },
      { playing: 1 },
      { positionSeconds: -1 },
      { positionSeconds: 86_401 },
      { positionSeconds: '12' },
      { volume: 72.5 },
      { volume: 101 },
      { muted: null },
    ];
    for (const bad of bads) {
      const parsed = parseRemoteQueue({
        queue: {
          trackCount: 1,
          currentTrackId: 1,
          updatedAt: '2026-12-28T00:00:00Z',
          ...DEFAULT_QUEUE_PLAYBACK,
          ...bad,
        } as unknown as ApiQueueDetail['queue'],
        tracks: [row],
      });
      expect(parsed?.playback).toBeNull();
    }
  });
});

describe('queueSync · 启动拉取', () => {
  it('服务端非空：服务端优先还原队列与当前曲目，不 PUT 且完成订阅', async () => {
    localStorage.setItem('soforge.token', 'test-token-queue-1');
    seedQueue([remoteTrack('audius', 'old-1'), remoteTrack('audius', 'old-2')], 1);
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse(
          [apiRow(101, 'audius', 'srv-1', '服务端一号'), apiRow(102, 'audius', 'srv-2', '服务端二号')],
          102,
        ),
    });

    startQueueSync();
    expect(phase()).toBe('pulling');
    await settle();

    expect(stub.getCalls).toHaveLength(1);
    expect(stub.getCalls[0]?.headers.get('Authorization')).toBe('Bearer test-token-queue-1');
    expect(stub.putCalls).toHaveLength(0);

    const s = usePlayerStore.getState();
    expect(s.queueLocked).toBe(true);
    expect(s.order).toHaveLength(2);
    expect(s.idx).toBe(1);
    expect(currentTrackOf(s)?.id).toBe('audius:srv-2');
    expect(currentTrackOf(s)?.title).toBe('服务端二号');

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('synced');
    expect(q.error).toBe('');
    expect(q.retryAt).toBeNull();
    expect(q.lastSyncedAt).toEqual(expect.any(Number));
  });

  it('服务端为空 + 本地有远端曲目：钉住队列并按 tracks + currentIndex 首次上传', async () => {
    localStorage.setItem('soforge.token', 'test-token-queue-1');
    const r1 = remoteTrack('audius', 'local-1');
    const r2 = remoteTrack('audius', 'local-2');
    seedQueue([r1, r2], 1);
    const stub = stubQueueApi();

    startQueueSync();
    await settle();

    expect(stub.getCalls).toHaveLength(1);
    expect(stub.putCalls).toHaveLength(1);
    const put = stub.putCalls[0]!;
    expect(put.headers.get('Authorization')).toBe('Bearer test-token-queue-1');
    expect(put.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-1'), apiTrack('audius', 'local-2')],
      currentIndex: 1,
    });
    expect(put.body).not.toHaveProperty('trackIds');
    expect(put.body).not.toHaveProperty('currentTrackId');

    const s = usePlayerStore.getState();
    expect(s.queueLocked).toBe(true);
    expect(s.order).toHaveLength(2);
    expect(currentTrackOf(s)?.id).toBe('audius:local-2');

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('synced');
    expect(q.error).toBe('');
    expect(q.retryAt).toBeNull();
    expect(q.lastSyncedAt).toEqual(expect.any(Number));
  });

  it('服务端与本地都无远端曲目：不 PUT，演示队列原样保留并标记已同步', async () => {
    const local = usePlayerStore.getState();
    const beforeOrder = [...local.order];
    const stub = stubQueueApi();

    startQueueSync();
    await settle();

    expect(stub.getCalls).toHaveLength(1);
    expect(stub.putCalls).toHaveLength(0);
    const s = usePlayerStore.getState();
    expect(s.order).toEqual(beforeOrder);
    expect(s.order).toHaveLength(8);
    expect(s.queueLocked).toBe(false);
    expect(useQueueSyncStore.getState().phase).toBe('synced');
    expect(useQueueSyncStore.getState().lastSyncedAt).toEqual(expect.any(Number));
  });

  it('拉取离线：保留本机队列、记 offline 与可重试时间，15s 后自动重拉成功', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      get: (_call, n) => {
        if (n === 1) return Promise.reject(new TypeError('Failed to fetch'));
        return queueDetailResponse([apiRow(1, 'audius', 'srv-1', '重连后的服务端曲目')], null);
      },
    });

    startQueueSync();
    await settle();

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('offline');
    expect(q.error).toContain('连不上音源服务');
    expect(q.retryAt).toBe(BASE_MS + QUEUE_SYNC_RETRY_MS);
    expect(q.lastSyncedAt).toBeNull();
    expect(shownFailureNotices()).toContain('queue:offline');
    expect(stub.getCalls).toHaveLength(1);
    expect(stub.putCalls).toHaveLength(0);
    /* 离线时本机队列原样保留 */
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');

    await tick(QUEUE_SYNC_RETRY_MS - 1);
    expect(stub.getCalls).toHaveLength(1);
    expect(phase()).toBe('offline');

    await tick(1);
    expect(stub.getCalls).toHaveLength(2);
    expect(phase()).toBe('synced');
    expect(useQueueSyncStore.getState().retryAt).toBeNull();
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:srv-1');
    expect(currentTrackOf(usePlayerStore.getState())?.title).toBe('重连后的服务端曲目');
  });

  it('响应残缺归 error 而非 offline，保留真实原因并可手动重试', async () => {
    useFakeClock();
    const local = remoteTrack('audius', 'local-1');
    seedQueue([local], 0);
    const stub = stubQueueApi({
      get: (_call, n) => {
        if (n === 1) {
          /* summary 说 2 首但 rows 只有 1 条：残缺信封 */
          return json(200, {
            data: {
              queue: { trackCount: 2, currentTrackId: null, updatedAt: null },
              tracks: [apiRow(1, 'audius', 'srv-1')],
            },
          });
        }
        return queueDetailResponse([apiRow(2, 'audius', 'srv-2', '重试后的曲目')], null);
      },
    });

    startQueueSync();
    await settle();

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('error');
    expect(q.error).toBe('播放队列响应不完整');
    expect(q.retryAt).toBe(BASE_MS + QUEUE_SYNC_RETRY_MS);
    expect(shownFailureNotices()).toContain('queue:other');
    expect(shownFailureNotices()).not.toContain('queue:offline');
    expect(stub.putCalls).toHaveLength(0);
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');

    await retryQueueSync();
    await settle();
    expect(stub.getCalls).toHaveLength(2);
    expect(phase()).toBe('synced');
    expect(useQueueSyncStore.getState().error).toBe('');
    expect(useQueueSyncStore.getState().retryAt).toBeNull();
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:srv-2');
  });

  it('拉取 429 带 Retry-After：进入 rate-limited，按服务端秒数自动重拉', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      get: (_call, n) => {
        if (n === 1) {
          return json(
            429,
            { error: '请求过于频繁，请稍后再试', code: 'rate_limited' },
            { 'Retry-After': '30' },
          );
        }
        return queueDetailResponse([apiRow(1, 'audius', 'srv-1')], null);
      },
    });

    startQueueSync();
    await settle();

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('rate-limited');
    expect(q.error).toBe('请求过于频繁，请稍后再试');
    expect(q.retryAt).toBe(BASE_MS + 30_000);
    expect(shownFailureNotices()).toContain('queue:rate-limited');
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');

    await tick(29_999);
    expect(stub.getCalls).toHaveLength(1);
    expect(phase()).toBe('rate-limited');

    await tick(1);
    expect(stub.getCalls).toHaveLength(2);
    expect(phase()).toBe('synced');
    expect(useQueueSyncStore.getState().retryAt).toBeNull();
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:srv-1');
  });

  it('拉取 429 没有 Retry-After：退避按 60s 兜底', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: (_call, n) =>
        n === 1
          ? json(429, { error: '请求过于频繁', code: 'rate_limited' })
          : emptyQueueResponse(),
    });

    startQueueSync();
    await settle();

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('rate-limited');
    expect(q.retryAt).toBe(BASE_MS + 60_000);
    await tick(59_999);
    expect(stub.getCalls).toHaveLength(1);
    await tick(1);
    expect(stub.getCalls).toHaveLength(2);
    expect(phase()).toBe('synced');
  });

  it('拉取 401：api 层联动清票过期，本层停同步 stopped', async () => {
    seedSignedIn();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      get: () => json(401, { error: '登录状态已过期', code: 'unauthenticated' }),
    });

    startQueueSync();
    await settle();

    expect(stub.getCalls).toHaveLength(1);
    expect(stub.putCalls).toHaveLength(0);
    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('stopped');
    expect(q.error).toBe('');
    expect(q.retryAt).toBeNull();
    const auth = useAuthStore.getState();
    expect(auth.signedIn).toBe(false);
    expect(auth.lastEnded).toBe('expired');
    expect(auth.sessionId).toBe(2);
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(usePlaylistStore.getState().auth).toBe('guest');
    /* 本机队列保留 */
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');
  });

  it('拉取 403：本层补 expireSession 并停同步', async () => {
    seedSignedIn();
    const stub = stubQueueApi({
      get: () => json(403, { error: '需要登录', code: 'forbidden' }),
    });

    startQueueSync();
    await settle();

    expect(stub.getCalls).toHaveLength(1);
    expect(phase()).toBe('stopped');
    const auth = useAuthStore.getState();
    expect(auth.signedIn).toBe(false);
    expect(auth.lastEnded).toBe('expired');
    expect(auth.sessionId).toBe(2);
    expect(localStorage.getItem('soforge.token')).toBeNull();
  });

  it('拉取成功后本地又变化，自动按「先拉后推」规则上传并同步', async () => {
    useFakeClock();
    const r1 = remoteTrack('audius', 'local-1');
    const r2 = remoteTrack('audius', 'local-2');
    seedQueue([r1, r2], 0);
    const stub = stubQueueApi();
    startQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);

    usePlayerStore.getState().playTrackById('audius:local-2');
    expect(phase()).toBe('pending');
    await tick(QUEUE_SYNC_DEBOUNCE_MS);
    await settle();

    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-1'), apiTrack('audius', 'local-2')],
      currentIndex: 1,
    });
    expect(phase()).toBe('synced');
  });
});

describe('queueSync · 本地变更上传与退避', () => {
  it('防抖 350ms 合并连续换序：只发最后一份队列', async () => {
    useFakeClock();
    const r1 = remoteTrack('audius', 'local-1');
    const r2 = remoteTrack('audius', 'local-2');
    const r3 = remoteTrack('audius', 'local-3');
    seedQueue([r1, r2, r3], 0);
    const stub = stubQueueApi();
    startQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-1'), apiTrack('audius', 'local-2'), apiTrack('audius', 'local-3')],
      currentIndex: 0,
    });

    /* 第一次换序：当前播放仍是 local-1，顺序变为 2,3,1 */
    usePlayerStore.getState().reorderQueue(0, 2);
    expect(phase()).toBe('pending');
    expect(stub.putCalls).toHaveLength(1);

    await tick(200);
    expect(stub.putCalls).toHaveLength(1);

    /* 200ms 后再换一次（当前 local-1 移到中间前）→ 防抖重排 */
    usePlayerStore.getState().reorderQueue(2, 1);
    expect(phase()).toBe('pending');
    await tick(QUEUE_SYNC_DEBOUNCE_MS - 1);
    expect(stub.putCalls).toHaveLength(1);

    await tick(1);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    const body = stub.putCalls[1]?.body;
    expect(body).toEqual({
      tracks: [apiTrack('audius', 'local-2'), apiTrack('audius', 'local-1'), apiTrack('audius', 'local-3')],
      currentIndex: 1,
      ...DEFAULT_PLAYBACK_BODY,
    });
    expect(phase()).toBe('synced');
    expect(useQueueSyncStore.getState().lastSyncedAt).toBe(BASE_MS + 200 + QUEUE_SYNC_DEBOUNCE_MS);
  });

  it('改回与基线一致（拖出又拖回）：取消待发上传，相位回到 synced 且不 PUT', async () => {
    useFakeClock();
    const r1 = remoteTrack('audius', 'local-1');
    const r2 = remoteTrack('audius', 'local-2');
    seedQueue([r1, r2], 0);
    const stub = stubQueueApi();
    startQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);

    usePlayerStore.getState().reorderQueue(0, 1);
    expect(phase()).toBe('pending');

    await tick(100);
    usePlayerStore.getState().reorderQueue(1, 0);
    expect(phase()).toBe('synced');

    await tick(QUEUE_SYNC_DEBOUNCE_MS + 100);
    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('synced');
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');
  });

  it('本地演示曲目换序/切换不改变可同步签名：不触发上传', async () => {
    useFakeClock();
    const locals = usePlayerStore.getState().tracks;
    const r1 = remoteTrack('audius', 'local-1');
    seedQueue([locals[0], locals[1], r1], 0);
    const stub = stubQueueApi();
    startQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-1')],
      currentIndex: null,
    });

    usePlayerStore.getState().reorderQueue(0, 1);
    expect(phase()).toBe('synced');
    await tick(QUEUE_SYNC_DEBOUNCE_MS + 50);
    expect(stub.putCalls).toHaveLength(1);
  });

  it('上传途中本地又变化：先记 pendingPush，首个 PUT 完成后再排第二轮上传', async () => {
    useFakeClock();
    const r1 = remoteTrack('audius', 'local-1');
    const r2 = remoteTrack('audius', 'local-2');
    seedQueue([r1, r2], 0);
    let releaseFirstPut: (res: Response) => void = () => {};
    const stub = stubQueueApi({
      put: (_call, n) => {
        if (n === 1) {
          return new Promise<Response>((resolve) => {
            releaseFirstPut = resolve;
          });
        }
        return putOkResponse();
      },
    });
    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('pushing');

    /* 上传在飞时换序：只记标记，不并发第二个 PUT */
    usePlayerStore.getState().reorderQueue(0, 1);
    expect(phase()).toBe('pushing');
    expect(stub.putCalls).toHaveLength(1);

    releaseFirstPut(putOkResponse());
    await settle();
    expect(phase()).toBe('pending');
    expect(stub.putCalls).toHaveLength(1);

    await tick(QUEUE_SYNC_DEBOUNCE_MS);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-2'), apiTrack('audius', 'local-1')],
      currentIndex: 1,
    });
    expect(phase()).toBe('synced');
  });

  it('上传失败 500：保留本机队列记 error，自动/手动重试成功恢复 synced', async () => {
    useFakeClock();
    const r1 = remoteTrack('audius', 'local-1');
    const r2 = remoteTrack('audius', 'local-2');
    seedQueue([r1, r2], 0);
    const stub = stubQueueApi({
      put: (_call, n) => {
        if (n === 1) return json(500, { error: '保存队列失败', code: 'internal_error' });
        return putOkResponse();
      },
    });

    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(1);
    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('error');
    expect(q.error).toBe('保存队列失败');
    expect(q.retryAt).toBe(BASE_MS + QUEUE_SYNC_RETRY_MS);
    expect(shownFailureNotices()).toContain('queue:other');
    expect(usePlayerStore.getState().order).toHaveLength(2);
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');

    await retryQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-1'), apiTrack('audius', 'local-2')],
      currentIndex: 0,
    });
    const q2 = useQueueSyncStore.getState();
    expect(q2.phase).toBe('synced');
    expect(q2.error).toBe('');
    expect(q2.retryAt).toBeNull();
    expect(q2.lastSyncedAt).toEqual(expect.any(Number));
  });

  it('上传失败后 15s 自动重试也会重新上传（不因基线相同被跳过）', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      put: (_call, n) => {
        if (n === 1) return json(502, { error: '上游保存失败', code: 'internal_error' });
        return putOkResponse();
      },
    });

    startQueueSync();
    await settle();
    expect(phase()).toBe('error');
    expect(stub.putCalls).toHaveLength(1);

    await tick(QUEUE_SYNC_RETRY_MS - 1);
    expect(stub.putCalls).toHaveLength(1);
    await tick(1);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(phase()).toBe('synced');
    expect(stub.putCalls[1]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-1')],
      currentIndex: 0,
    });
  });

  it('上传 429 带 Retry-After：rate-limited 并在窗口内不重发', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      put: (_call, n) => {
        if (n === 1) {
          return json(
            429,
            { error: '请求过于频繁', code: 'rate_limited' },
            { 'Retry-After': '10' },
          );
        }
        return putOkResponse();
      },
    });

    startQueueSync();
    await settle();

    const q = useQueueSyncStore.getState();
    expect(q.phase).toBe('rate-limited');
    expect(q.retryAt).toBe(BASE_MS + 10_000);
    expect(shownFailureNotices()).toContain('queue:rate-limited');
    await tick(9_999);
    expect(stub.putCalls).toHaveLength(1);
    await tick(1);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(phase()).toBe('synced');
  });

  it('上传 401：api 层联动过期并停表', async () => {
    useFakeClock();
    seedSignedIn();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      put: () => json(401, { error: '登录状态已过期', code: 'unauthenticated' }),
    });

    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('stopped');
    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(useAuthStore.getState().lastEnded).toBe('expired');
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');
  });

  it('限流窗口内再次本地变更：防抖至少等到 Retry-After 到期才上传', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1'), remoteTrack('audius', 'local-2')], 0);
    const stub = stubQueueApi({
      put: (_call, n) => {
        if (n === 1) {
          return json(
            429,
            { error: '请求过于频繁', code: 'rate_limited' },
            { 'Retry-After': '5' },
          );
        }
        return putOkResponse();
      },
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('rate-limited');
    expect(stub.putCalls).toHaveLength(1);

    /* 200ms 后换序：防抖 350ms 虽先到，但必须等 5s 限流窗结束 */
    await tick(200);
    usePlayerStore.getState().reorderQueue(0, 1);
    expect(phase()).toBe('pending');
    await tick(4_000);
    expect(stub.putCalls).toHaveLength(1);
    await tick(800);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-2'), apiTrack('audius', 'local-1')],
      currentIndex: 1,
    });
    expect(phase()).toBe('synced');
  });
});

describe('queueSync · 停止与确定性冲刷', () => {
  it('stopQueueSync：停表、退订并丢弃迟到的拉取响应', async () => {
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    let releaseGet: (res: Response) => void = () => {};
    const stub = stubQueueApi({
      get: () => new Promise<Response>((resolve) => (releaseGet = resolve)),
    });

    startQueueSync();
    expect(phase()).toBe('pulling');
    stopQueueSync();
    expect(phase()).toBe('stopped');
    expect(useQueueSyncStore.getState().error).toBe('');
    expect(useQueueSyncStore.getState().retryAt).toBeNull();

    /* 迟到的服务端队列：不得覆盖本机队列，也不得再发 PUT */
    releaseGet(queueDetailResponse([apiRow(1, 'audius', 'srv-1')], null));
    await settle();
    expect(stub.putCalls).toHaveLength(0);
    expect(phase()).toBe('stopped');
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:local-1');

    /* 已退订：停止后的本地变更不再触发待发状态/定时器 */
    usePlayerStore.getState().reorderQueue(0, 0);
    usePlayerStore.setState((s) => ({ order: [...s.order, s.order[0]] }));
    expect(phase()).toBe('stopped');
    expect(stub.putCalls).toHaveLength(0);
  });

  it('stopQueueSync 未启动时保持 idle；retryQueueSync 未启动时 no-op', async () => {
    const stub = stubQueueApi();
    stopQueueSync();
    expect(phase()).toBe('idle');
    await retryQueueSync();
    expect(stub.calls).toHaveLength(0);
    expect(phase()).toBe('idle');
  });

  it('flushQueueSync 立即完成拉取与待发上传，不等防抖/限流计时器', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    seedQueue([remoteTrack('audius', 'local-1'), remoteTrack('audius', 'local-2')], 0);
    const stub = stubQueueApi();

    startQueueSync();
    await flushQueueSync();
    await settle();
    expect(stub.getCalls).toHaveLength(1);
    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('synced');

    usePlayerStore.getState().reorderQueue(0, 1);
    expect(phase()).toBe('pending');
    await flushQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body).toEqual({
      ...DEFAULT_PLAYBACK_BODY,
      tracks: [apiTrack('audius', 'local-2'), apiTrack('audius', 'local-1')],
      currentIndex: 1,
    });
    expect(phase()).toBe('synced');

    /* flush 已清掉防抖定时器：再等一个窗口不会重复上传 */
    await tick(QUEUE_SYNC_DEBOUNCE_MS + 100);
    expect(stub.putCalls).toHaveLength(2);
  });

  it('flushQueueSync 在限流错误恢复后、本地无差异时不重复 PUT', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    const stub = stubQueueApi({
      get: (_call, n) =>
        n === 1 ? emptyQueueResponse() : queueDetailResponse([apiRow(1, 'audius', 'srv-1')], null),
    });
    startQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('synced');

    await flushQueueSync();
    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('synced');
  });

  it('鉴权接口 getQueue 在无票时仍按 api 层行为抛 401（控制器停表不自作主张重试）', async () => {
    useFakeClock();
    seedSignedIn();
    seedQueue([remoteTrack('audius', 'local-1')], 0);
    stubQueueApi({
      get: () => json(401, { error: '登录状态已过期', code: 'unauthenticated' }),
    });
    /* 先走一次非控制器的直接调用，验证 api 信封与列表读取一致 */
    await expect(getQueue()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
    expect(useAuthStore.getState().lastEnded).toBe('expired');

    startQueueSync();
    await settle();
    expect(phase()).toBe('stopped');
    await tick(QUEUE_SYNC_RETRY_MS * 2);
    expect(phase()).toBe('stopped');
  });
});

describe('queueSync · 播放状态同步', () => {
  it('服务端非空快照：启动同时还原队列与播放状态（含进度），不 PUT', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'old-1')], 0);
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse(
          [apiRow(101, 'audius', 'srv-1', '服务端一号'), apiRow(102, 'audius', 'srv-2', '服务端二号')],
          102,
          {
            shuffle: true,
            repeat: 'one',
            playing: false,
            positionSeconds: 42.5,
            volume: 35,
            muted: true,
          },
        ),
    });

    startQueueSync();
    await settle();

    expect(stub.getCalls).toHaveLength(1);
    expect(stub.putCalls).toHaveLength(0);
    const s = usePlayerStore.getState();
    expect(currentTrackOf(s)?.id).toBe('audius:srv-2');
    expect(s.queueLocked).toBe(true);
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('one');
    expect(s.playing).toBe(false);
    expect(s.time).toBe(42.5);
    expect(s.volume).toBe(35);
    expect(s.muted).toBe(true);
    expect(phase()).toBe('synced');
  });

  it('服务端进度超过曲目时长：夹紧到曲目尾部以内，不会把越界进度写进播放器', async () => {
    useFakeClock();
    stubQueueApi({
      get: () =>
        queueDetailResponse([apiRow(1, 'audius', 'srv-1')], 1, {
          ...DEFAULT_PLAYBACK_BODY,
          playing: false,
          positionSeconds: 9999,
        }),
    });

    startQueueSync();
    await settle();

    const s = usePlayerStore.getState();
    expect(currentTrackOf(s)?.id).toBe('audius:srv-1');
    expect(s.time).toBeCloseTo(199.8, 5);
    expect(s.playing).toBe(false);
    expect(phase()).toBe('synced');
  });

  it('旧服务端快照缺播放字段：只还原队列，不拿默认值覆盖本机播放状态', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'old-1')], 0);
    usePlayerStore.setState({
      shuffle: true,
      repeat: 'off',
      playing: false,
      volume: 20,
      muted: false,
      time: 15,
    });
    const stub = stubQueueApi({
      get: () => queueDetailResponse([apiRow(1, 'audius', 'srv-1')], 1),
    });

    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(0);
    const s = usePlayerStore.getState();
    expect(currentTrackOf(s)?.id).toBe('audius:srv-1');
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('off');
    expect(s.playing).toBe(false);
    expect(s.volume).toBe(20);
    expect(s.muted).toBe(false);
    expect(phase()).toBe('synced');
  });

  it('服务端空队列已有快照：应用偏好与暂停，不覆盖本机演示曲目进度', async () => {
    useFakeClock();
    usePlayerStore.setState({
      time: 50,
      playing: true,
      shuffle: false,
      repeat: 'all',
      volume: 72,
      muted: false,
    });
    const seekBefore = usePlayerStore.getState().seekNonce;
    const stub = stubQueueApi({
      get: () =>
        emptySnapshotResponse({
          shuffle: true,
          repeat: 'off',
          playing: false,
          positionSeconds: 0,
          volume: 18,
          muted: false,
        }),
    });

    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(0);
    const s = usePlayerStore.getState();
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('off');
    expect(s.playing).toBe(false);
    expect(s.volume).toBe(18);
    expect(s.muted).toBe(false);
    expect(s.time).toBe(50);
    expect(s.seekNonce).toBe(seekBefore);
    expect(phase()).toBe('synced');

    await tick(QUEUE_POSITION_SYNC_MS * 2);
    expect(stub.putCalls).toHaveLength(0);
  });

  it('服务端空队列快照 + 本地远端曲目：应用服务端偏好后上传本地队列并保留本机进度', async () => {
    useFakeClock();
    seedQueue([remoteTrack('audius', 'local-1'), remoteTrack('audius', 'local-2')], 0);
    usePlayerStore.setState({ time: 30 });
    const stub = stubQueueApi({
      get: () =>
        emptySnapshotResponse({
          shuffle: true,
          repeat: 'off',
          playing: true,
          positionSeconds: 12,
          volume: 18,
          muted: false,
        }),
    });

    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      tracks: [apiTrack('audius', 'local-1'), apiTrack('audius', 'local-2')],
      currentIndex: 0,
      shuffle: true,
      repeat: 'off',
      playing: true,
      positionSeconds: 30,
      volume: 18,
      muted: false,
    });
    const s = usePlayerStore.getState();
    expect(s.time).toBe(30);
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('off');
    expect(s.volume).toBe(18);
    expect(phase()).toBe('synced');
  });

  it('服务端无快照不覆盖本机偏好：本地非默认播放状态在无远端队列时上传空快照保存偏好', async () => {
    useFakeClock();
    usePlayerStore.setState({
      shuffle: true,
      repeat: 'one',
      playing: false,
      volume: 30,
      muted: true,
      time: 12,
    });
    const stub = stubQueueApi();

    startQueueSync();
    await settle();

    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      tracks: [],
      currentIndex: null,
      shuffle: true,
      repeat: 'one',
      playing: false,
      positionSeconds: 0,
      volume: 30,
      muted: true,
    });
    const s = usePlayerStore.getState();
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('one');
    expect(s.volume).toBe(30);
    expect(s.time).toBe(12);
    expect(phase()).toBe('synced');
  });

  it('随机/循环/暂停/音量/静音变化在防抖窗口内合并成一次 PUT', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse(
          [apiRow(1, 'audius', 'srv-1'), apiRow(2, 'audius', 'srv-2')],
          2,
          DEFAULT_PLAYBACK_BODY,
        ),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');

    usePlayerStore.getState().toggleShuffle();
    usePlayerStore.getState().cycleRepeat();
    usePlayerStore.getState().setPlaying(false);
    usePlayerStore.getState().setVolume(45);
    usePlayerStore.getState().setMuted(true);
    expect(phase()).toBe('pending');

    await tick(QUEUE_SYNC_DEBOUNCE_MS - 1);
    expect(stub.putCalls).toHaveLength(0);
    await tick(1);
    await settle();

    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      tracks: [
        rowToApiTrack(apiRow(1, 'audius', 'srv-1')),
        rowToApiTrack(apiRow(2, 'audius', 'srv-2')),
      ],
      currentIndex: 1,
      shuffle: true,
      repeat: 'one',
      playing: false,
      positionSeconds: 0,
      volume: 45,
      muted: true,
    });
    expect(phase()).toBe('synced');
  });

  it('显式 seek 防抖同步进度；小于阈值的进度抖动与纯时间推进不触发上传', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse(
          [apiRow(1, 'audius', 'srv-1'), apiRow(2, 'audius', 'srv-2')],
          1,
          DEFAULT_PLAYBACK_BODY,
        ),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');

    /* 微小 seek 差异不触发 */
    usePlayerStore.getState().seek(0.02);
    expect(phase()).toBe('synced');
    await tick(QUEUE_SYNC_DEBOUNCE_MS + 50);
    expect(stub.putCalls).toHaveLength(0);

    /* 显式 seek 触发防抖 PUT，带新进度 */
    usePlayerStore.getState().seek(30);
    expect(phase()).toBe('pending');
    await tick(QUEUE_SYNC_DEBOUNCE_MS);
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      tracks: [
        rowToApiTrack(apiRow(1, 'audius', 'srv-1')),
        rowToApiTrack(apiRow(2, 'audius', 'srv-2')),
      ],
      currentIndex: 0,
      ...DEFAULT_PLAYBACK_BODY,
      positionSeconds: 30,
    });
    expect(phase()).toBe('synced');

    /* 相对最新基线只差 0.02s 的 seek 仍不触发 */
    usePlayerStore.getState().seek(30.02);
    expect(phase()).toBe('synced');
    await tick(QUEUE_SYNC_DEBOUNCE_MS);
    expect(stub.putCalls).toHaveLength(1);

    /* 只有 time 推进（无 seekNonce）也不会走防抖 PUT */
    usePlayerStore.setState({ time: 31 });
    await tick(QUEUE_SYNC_DEBOUNCE_MS);
    expect(stub.putCalls).toHaveLength(1);
  });

  it('持续播放每 5 秒静默补传一次进度，相位保持 synced；不足 1 秒不补传', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse(
          [apiRow(1, 'audius', 'srv-1'), apiRow(2, 'audius', 'srv-2')],
          0,
          DEFAULT_PLAYBACK_BODY,
        ),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');
    expect(useQueueSyncStore.getState().lastSyncedAt).toBe(BASE_MS);

    /* 第一次定时唤醒：只推进了 0.4s，低于最小补传差异，不发请求 */
    usePlayerStore.setState({ time: 0.4 });
    await tick(QUEUE_POSITION_SYNC_MS - 1);
    expect(stub.putCalls).toHaveLength(0);
    await tick(1);
    expect(stub.putCalls).toHaveLength(0);
    expect(phase()).toBe('synced');

    /* 第二次定时唤醒：进度差 4.2s ≥ 1s，静默补传 */
    usePlayerStore.setState({ time: 4.2 });
    await tick(QUEUE_POSITION_SYNC_MS - 1);
    expect(stub.putCalls).toHaveLength(0);
    await tick(1);
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body).toEqual({
      tracks: [
        rowToApiTrack(apiRow(1, 'audius', 'srv-1')),
        rowToApiTrack(apiRow(2, 'audius', 'srv-2')),
      ],
      currentIndex: 0,
      ...DEFAULT_PLAYBACK_BODY,
      positionSeconds: 4.2,
    });
    expect(phase()).toBe('synced');
    expect(useQueueSyncStore.getState().lastSyncedAt).toBe(
      BASE_MS + QUEUE_POSITION_SYNC_MS * 2,
    );

    /* 成功后再定期限继续按新基线推进 */
    usePlayerStore.setState({ time: 9.5 });
    await tick(QUEUE_POSITION_SYNC_MS);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body?.positionSeconds).toBe(9.5);
    expect(phase()).toBe('synced');
  });

  it('暂停时不补传进度', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse([apiRow(1, 'audius', 'srv-1')], 1, {
          ...DEFAULT_PLAYBACK_BODY,
          playing: false,
        }),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');

    usePlayerStore.setState({ time: 12 });
    await tick(QUEUE_POSITION_SYNC_MS * 2);
    expect(stub.putCalls).toHaveLength(0);
  });

  it('当前曲目为本地演示曲且未上传队列：播放计时不触发 PUT', async () => {
    useFakeClock();
    const stub = stubQueueApi();
    startQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(0);
    expect(phase()).toBe('synced');

    usePlayerStore.setState({ time: 20 });
    await tick(QUEUE_POSITION_SYNC_MS * 2);
    expect(stub.putCalls).toHaveLength(0);
    expect(phase()).toBe('synced');
  });

  it('进度静默补传失败走统一失败流程：保留队列、弹失败说明，退避后自动重传恢复 synced', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse([apiRow(1, 'audius', 'srv-1')], 1, DEFAULT_PLAYBACK_BODY),
      put: (_call, n) =>
        n === 1 ? json(500, { error: '服务器开小差了', code: 'internal_error' }) : putOkResponse(),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');

    usePlayerStore.setState({ time: 4.2 });
    await tick(QUEUE_POSITION_SYNC_MS);
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(phase()).toBe('error');
    expect(shownFailureNotices()).toContain('queue:other');
    expect(useQueueSyncStore.getState().retryAt).toBe(
      BASE_MS + QUEUE_POSITION_SYNC_MS + QUEUE_SYNC_RETRY_MS,
    );
    expect(currentTrackOf(usePlayerStore.getState())?.id).toBe('audius:srv-1');

    await tick(QUEUE_SYNC_RETRY_MS - 1);
    expect(stub.putCalls).toHaveLength(1);
    await tick(1);
    await settle();
    expect(stub.putCalls).toHaveLength(2);
    expect(stub.putCalls[1]?.body?.positionSeconds).toBe(4.2);
    expect(phase()).toBe('synced');
  });

  it('stopQueueSync 清掉进度定时器：停止后播放时间推进不再补传', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse([apiRow(1, 'audius', 'srv-1')], 1, DEFAULT_PLAYBACK_BODY),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');

    stopQueueSync();
    usePlayerStore.setState({ time: 20 });
    await tick(QUEUE_POSITION_SYNC_MS * 2);
    expect(stub.putCalls).toHaveLength(0);
    expect(phase()).toBe('stopped');
  });

  it('flushQueueSync 在进度差达到阈值时立即补传，未达阈值不重复 PUT', async () => {
    useFakeClock();
    const stub = stubQueueApi({
      get: () =>
        queueDetailResponse([apiRow(1, 'audius', 'srv-1')], 1, DEFAULT_PLAYBACK_BODY),
    });
    startQueueSync();
    await settle();
    expect(phase()).toBe('synced');

    usePlayerStore.setState({ time: QUEUE_POSITION_MIN_DELTA_SECONDS });
    await flushQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);
    expect(stub.putCalls[0]?.body?.positionSeconds).toBe(QUEUE_POSITION_MIN_DELTA_SECONDS);
    expect(phase()).toBe('synced');

    usePlayerStore.setState({ time: QUEUE_POSITION_MIN_DELTA_SECONDS + 0.4 });
    await flushQueueSync();
    await settle();
    expect(stub.putCalls).toHaveLength(1);
  });
});
