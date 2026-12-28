import { describe, expect, it, vi } from 'vitest';
import {
  RATE_LIMIT_BACKOFF_MS,
  RETRY_AFTER_MAX_MS,
  RETRY_NEVER,
  SYNC_BACKOFF_BASE_MS,
  SYNC_BACKOFF_MAX_MS,
  SYNC_ENTRY_CAP,
  SYNC_MAX_ATTEMPTS,
  TOMBSTONE_TTL_MS,
  backoffDelayMs,
  canSync,
  classifySyncError,
  countEntries,
  createSyncState,
  createUnavailableGateway,
  demoteSession,
  describePhase,
  dueEntries,
  forgetKey,
  isSyncableKey,
  isTombstoned,
  phaseOf,
  pendingCount,
  planReconcile,
  promoteSession,
  pruneTombstones,
  retryNow,
  rowIdOf,
  sanitizeSyncState,
  splitKey,
  wantAbsent,
  wantPresent,
  drainSyncQueue,
  type FavoriteRemoteRow,
  type FavoriteSeed,
  type FavoritesGateway,
} from './favoritesSync';

const T0 = 1_700_000_000_000;
const REMOTE = 'netmusic:728394';
const DEMO = 't3';

function seed(key = REMOTE): FavoriteSeed {
  const [source, ...rest] = key.split(':');
  return { source, id: rest.join(':'), title: '雾中列车', artist: '何声', duration: 213 };
}

/** 记账用假网关：每次调用都留下痕迹，返回值/抛错由用例指定 */
function fakeGateway(
  overrides: Partial<{
    list: () => Promise<FavoriteRemoteRow[]>;
    add: (s: FavoriteSeed) => Promise<number>;
    remove: (id: number) => Promise<void>;
  }> = {},
) {
  const calls = { list: 0, add: [] as FavoriteSeed[], remove: [] as number[] };
  const gateway: FavoritesGateway = {
    list: overrides.list ?? (async () => []),
    add: overrides.add ?? (async () => 1),
    remove: overrides.remove ?? (async () => undefined),
  };
  return {
    calls,
    gateway: {
      list: async () => {
        calls.list += 1;
        return gateway.list();
      },
      add: async (s: FavoriteSeed) => {
        calls.add.push(s);
        return gateway.add(s);
      },
      remove: async (id: number) => {
        calls.remove.push(id);
        return gateway.remove(id);
      },
    } satisfies FavoritesGateway,
  };
}

function apiError(status: number, code: string, message = 'boom', retryAfterMs: number | null = null) {
  return Object.assign(new Error(message), { status, code, retryAfterMs });
}

describe('key 身份', () => {
  it('认得 source:id，拒绝没有音源身份的本地演示 key', () => {
    expect(splitKey(REMOTE)).toEqual({ source: 'netmusic', id: '728394' });
    expect(splitKey('a:b:c')).toEqual({ source: 'a', id: 'b:c' });
    for (const bad of [DEMO, '', ':1', 'a:', '  :1', 'a: ', null, undefined, 42, {}, []]) {
      expect(splitKey(bad)).toBeNull();
      expect(isSyncableKey(bad)).toBe(false);
    }
    expect(isSyncableKey(REMOTE)).toBe(true);
  });

  it('可同步需要「有票」与「有身份」同时成立', () => {
    expect(canSync('member', REMOTE)).toBe(true);
    expect(canSync('member', DEMO)).toBe(false);
    expect(canSync('guest', REMOTE)).toBe(false);
    expect(canSync('unknown', REMOTE)).toBe(false);
  });
});

describe('classifySyncError', () => {
  it('按状态码与后端 code 收敛形态', () => {
    expect(classifySyncError(apiError(429, 'rate_limited', 'too fast', 5_000))).toMatchObject({ kind: 'rate-limited', status: 429, retryAfterMs: 5_000 });
    expect(classifySyncError(apiError(401, 'unauthenticated')).kind).toBe('unauthorized');
    expect(classifySyncError(apiError(403, 'forbidden')).kind).toBe('forbidden');
    expect(classifySyncError(apiError(404, 'not_found')).kind).toBe('not-found');
    expect(classifySyncError(apiError(400, 'bad_request')).kind).toBe('bad-request');
    expect(classifySyncError(apiError(503, 'dependency_unavailable')).kind).toBe('server');
    expect(classifySyncError(apiError(0, 'unreachable')).kind).toBe('offline');
    expect(classifySyncError(apiError(500, 'internal_error')).kind).toBe('server');
  });

  it('没有形状的错误也不会炸：fetch 的 TypeError 算 offline，字符串与 undefined 兜底 unknown', () => {
    expect(classifySyncError(new TypeError('Failed to fetch')).kind).toBe('offline');
    expect(classifySyncError(Object.assign(new Error('加载失败'), { name: 'NetworkError' })).kind).toBe('offline');
    expect(classifySyncError('plain string').kind).toBe('unknown');
    expect(classifySyncError(undefined).kind).toBe('unknown');
    expect(classifySyncError(undefined).message).toBe('未知错误');
  });

  it('Retry-After 有上限，负数与缺失都当没有', () => {
    expect(classifySyncError(apiError(429, 'rate_limited', 'x', 3_600_000)).retryAfterMs).toBe(RETRY_AFTER_MAX_MS);
    expect(classifySyncError(apiError(429, 'rate_limited', 'x', -5)).retryAfterMs).toBeNull();
    expect(classifySyncError(apiError(429, 'rate_limited', 'x', null)).retryAfterMs).toBeNull();
  });

  it('退避是指数增长并封顶在 5 分钟', () => {
    expect(backoffDelayMs(0)).toBe(SYNC_BACKOFF_BASE_MS);
    expect(backoffDelayMs(1)).toBe(SYNC_BACKOFF_BASE_MS);
    expect(backoffDelayMs(2)).toBe(SYNC_BACKOFF_BASE_MS * 2);
    expect(backoffDelayMs(3)).toBe(SYNC_BACKOFF_BASE_MS * 4);
    expect(backoffDelayMs(30)).toBe(SYNC_BACKOFF_MAX_MS);
  });
});

describe('本地写入 → 队列登记', () => {
  it('没票时永远是 local-only，一个请求都不排', () => {
    for (const auth of ['unknown', 'guest'] as const) {
      const s = wantPresent(createSyncState(), REMOTE, { now: T0, auth, seed: seed() });
      expect(phaseOf(s, REMOTE)).toBe('local-only');
      expect(dueEntries(s, { now: T0, auth })).toEqual([]);
      expect(pendingCount(s)).toBe(0);
    }
  });

  it('有票但拿不到整条曲目 JSON 也停在 local-only（后端收的是曲目对象，空手必 400）', () => {
    const s = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member' });
    expect(phaseOf(s, REMOTE)).toBe('local-only');
    expect(pendingCount(s)).toBe(0);
  });

  it('有票有 seed 才进 pending；本地演示曲目即便有票也只到 local-only', () => {
    expect(phaseOf(wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() }), REMOTE)).toBe('pending');
    expect(phaseOf(wantPresent(createSyncState(), DEMO, { now: T0, auth: 'member', seed: seed(DEMO) }), DEMO)).toBe('local-only');
  });

  it('重复收藏同一首是幂等的：已 synced 不会被打回 pending', () => {
    let s = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    s = { ...s, entries: { ...s.entries, [REMOTE]: { ...s.entries[REMOTE], phase: 'synced', rowId: 42 } } };
    const again = wantPresent(s, REMOTE, { now: T0 + 1000, auth: 'member', seed: seed() });
    expect(again.entries[REMOTE].phase).toBe('synced');
    expect(again.entries[REMOTE].rowId).toBe(42);
    expect(pendingCount(again)).toBe(0);
  });

  it('取消收藏留下墓碑，并且不因为缺 rowId 就不排队', () => {
    const s = wantAbsent(createSyncState(), REMOTE, { now: T0, auth: 'member' });
    expect(s.tombstones[REMOTE]).toBe(T0);
    expect(s.entries[REMOTE].want).toBe('absent');
    expect(s.entries[REMOTE].phase).toBe('pending');
    expect(rowIdOf(s, REMOTE)).toBe(0);
    expect(isTombstoned(s, REMOTE, T0 + 1000)).toBe(true);
  });

  it('重新收藏会压掉自己的墓碑，否则「取消→再收藏」被永久压制', () => {
    let s = wantAbsent(createSyncState(), REMOTE, { now: T0, auth: 'member' });
    expect(s.tombstones[REMOTE]).toBe(T0);
    s = wantPresent(s, REMOTE, { now: T0 + 1, auth: 'member', seed: seed() });
    expect(s.tombstones[REMOTE]).toBeUndefined();
    expect(s.entries[REMOTE].want).toBe('present');
  });

  it('脏 key 进不来', () => {
    const s0 = createSyncState();
    expect(wantPresent(s0, '', { now: T0, auth: 'member' })).toBe(s0);
    expect(wantAbsent(s0, undefined as unknown as string, { now: T0 })).toBe(s0);
  });
});

describe('票的来去', () => {
  it('登录后把攒着的 local-only 升回 pending，登出再退回来且不清空意图', () => {
    let s = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'guest', seed: seed() });
    expect(phaseOf(s, REMOTE)).toBe('local-only');
    s = promoteSession(s, { now: T0 + 10 });
    expect(phaseOf(s, REMOTE)).toBe('pending');
    expect(pendingCount(s)).toBe(1);

    s = { ...s, entries: { ...s.entries, [REMOTE]: { ...s.entries[REMOTE], phase: 'synced', rowId: 7 } } };
    const out = wantAbsent(s, REMOTE, { now: T0 + 20, auth: 'member' });
    expect(out.entries[REMOTE]).toMatchObject({ want: 'absent', phase: 'pending', rowId: 7 });
    const guest = demoteSession(out, T0 + 30);
    expect(guest.entries[REMOTE]).toMatchObject({ phase: 'local-only', rowId: 7, want: 'absent' });
    /* 再登录：删除意图还在 */
    expect(promoteSession(guest, { now: T0 + 40 }).entries[REMOTE]).toMatchObject({ phase: 'pending', want: 'absent', rowId: 7 });
  });

  it('promote 不会把没有音源身份的演示曲目骗进队列', () => {
    const s = wantPresent(createSyncState(), DEMO, { now: T0, auth: 'guest' });
    expect(phaseOf(promoteSession(s, { now: T0 + 5 }), DEMO)).toBe('local-only');
  });

  it('retryNow 唤醒放弃重试的条目', () => {
    let s = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    s = { ...s, entries: { ...s.entries, [REMOTE]: { ...s.entries[REMOTE], phase: 'failed', nextAt: RETRY_NEVER, attempts: SYNC_MAX_ATTEMPTS } } };
    expect(dueEntries(s, { now: T0 + 10_000, auth: 'member' })).toEqual([]);
    const woke = retryNow(s, REMOTE, { now: T0 + 10_000 });
    expect(woke.entries[REMOTE]).toMatchObject({ phase: 'pending', attempts: 0, nextAt: T0 + 10_000 });
    expect(dueEntries(woke, { now: T0 + 10_000, auth: 'member' }).length).toBe(1);
  });

  it('forgetKey 只清同步格，不动墓碑', () => {
    let s = wantAbsent(createSyncState(), REMOTE, { now: T0, auth: 'member' });
    s = forgetKey(s, REMOTE);
    expect(s.entries[REMOTE]).toBeUndefined();
    expect(s.tombstones[REMOTE]).toBe(T0);
  });
});

describe('dueEntries 出队口径', () => {
  it('没票直接空表；有票也要等到 nextAt；排序按 nextAt→key 保证可重复', () => {
    let s = createSyncState();
    for (const [i, key] of ['b:2', 'a:1', 'c:3'].entries()) {
      s = wantPresent(s, key, { now: T0 + i, auth: 'member', seed: seed(key) });
    }
    expect(dueEntries(s, { now: T0 + 100, auth: 'guest' })).toEqual([]);
    const due = dueEntries(s, { now: T0 + 100, auth: 'member' });
    expect(due.map((e) => e.key)).toEqual(['b:2', 'a:1', 'c:3']);
    /* limit 生效且不会截出负数 */
    expect(dueEntries(s, { now: T0 + 100, auth: 'member' }, 2).length).toBe(2);
    expect(dueEntries(s, { now: T0 + 100, auth: 'member' }, -5)).toEqual([]);
    /* 未到 nextAt 的不出来 */
    expect(dueEntries(s, { now: T0 - 10, auth: 'member' })).toEqual([]);
  });

  it('synced 与 local-only 永远不出队', () => {
    let s = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    s = wantPresent(s, DEMO, { now: T0, auth: 'member', seed: seed(DEMO) });
    s = { ...s, entries: { ...s.entries, [REMOTE]: { ...s.entries[REMOTE], phase: 'synced' } } };
    expect(dueEntries(s, { now: T0 + 10, auth: 'member' })).toEqual([]);
  });
});

describe('drainSyncQueue：上传', () => {
  it('add 成功后落 synced 并把数字行 id 缓存下来', async () => {
    const { gateway, calls } = fakeGateway({ add: async () => 99 });
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    const r = await drainSyncQueue(s0, gateway, { now: T0, auth: 'member' });
    expect(calls.add.length).toBe(1);
    expect(calls.add[0]).toMatchObject({ source: 'netmusic', id: '728394' });
    expect(r.synced).toEqual([REMOTE]);
    expect(r.state.entries[REMOTE]).toMatchObject({ phase: 'synced', rowId: 99, attempts: 0 });
    expect(rowIdOf(r.state, REMOTE)).toBe(99);
    expect(r.authRevoked).toBe(false);
  });

  it('seed 与 key 身份不自洽时不发请求，直接判不可重试（防止写到别的曲子上）', async () => {
    const { gateway, calls } = fakeGateway();
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: { source: 'other', id: '1' } });
    const r = await drainSyncQueue(s0, gateway, { now: T0, auth: 'member' });
    expect(calls.add).toEqual([]);
    expect(r.failed).toEqual([REMOTE]);
    expect(r.state.entries[REMOTE]).toMatchObject({ phase: 'failed', nextAt: RETRY_NEVER });
    expect(r.state.entries[REMOTE]?.error?.kind).toBe('unsupported');
  });

  it('没票时一个请求都不发（local-only 的运行态）', async () => {
    const { gateway, calls } = fakeGateway();
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    const r = await drainSyncQueue(s0, gateway, { now: T0, auth: 'guest' });
    expect(calls).toEqual({ list: 0, add: [], remove: [] });
    expect(r.state.entries[REMOTE].phase).toBe('pending');
    expect(r.synced).toEqual([]);
  });

  it('429 带 Retry-After：落 rate-limited，nextAt = now + 头部值，期间不出队', async () => {
    const { gateway } = fakeGateway({ add: async () => { throw apiError(429, 'rate_limited', 'slow down', 12_000); } });
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    const r = await drainSyncQueue(s0, gateway, { now: T0, auth: 'member' });
    expect(r.rateLimited).toEqual([REMOTE]);
    expect(r.state.entries[REMOTE]).toMatchObject({ phase: 'rate-limited', nextAt: T0 + 12_000, attempts: 1 });
    expect(dueEntries(r.state, { now: T0 + 11_999, auth: 'member' })).toEqual([]);
    expect(dueEntries(r.state, { now: T0 + 12_000, auth: 'member' }).length).toBe(1);
  });

  it('429 没带头就按一分钟窗退避', async () => {
    const { gateway } = fakeGateway({ add: async () => { throw apiError(429, 'rate_limited'); } });
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    const r = await drainSyncQueue(s0, gateway, { now: T0, auth: 'member' });
    expect(r.state.entries[REMOTE].nextAt).toBe(T0 + RATE_LIMIT_BACKOFF_MS);
  });

  it('断网是可重试的失败：退避逐步变长，到上限后停止自动重试', async () => {
    const { gateway, calls } = fakeGateway({ add: async () => { throw new TypeError('Failed to fetch'); } });
    let s = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    for (let i = 1; i <= SYNC_MAX_ATTEMPTS; i += 1) {
      /* 每次都推到期，模拟调用方按 nextAt 定时重跑 */
      const now = T0 + (i - 1) * SYNC_BACKOFF_MAX_MS;
      const r = await drainSyncQueue(s, gateway, { now, auth: 'member' });
      s = r.state;
      const e = s.entries[REMOTE];
      expect(e.attempts).toBe(i);
      expect(e.phase).toBe('failed');
      expect(e.error?.kind).toBe('offline');
      expect(e.nextAt).toBe(i >= SYNC_MAX_ATTEMPTS ? RETRY_NEVER : now + backoffDelayMs(i));
      expect(calls.add.length).toBe(i);
      if (i > 1 && i < SYNC_MAX_ATTEMPTS) {
        expect(backoffDelayMs(i)).toBeGreaterThanOrEqual(backoffDelayMs(i - 1));
      }
    }
    expect(dueEntries(s, { now: T0 + 1e12, auth: 'member' })).toEqual([]);
    /* 人工唤醒后又能发一次 */
    expect(dueEntries(retryNow(s, REMOTE, { now: T0 + 1e12 }), { now: T0 + 1e12, auth: 'member' }).length).toBe(1);
  });

  it('掉票（401）：立刻停手，把排队项退回 local-only 并告诉上层清票', async () => {
    const { gateway, calls } = fakeGateway({ add: async () => { throw apiError(401, 'unauthenticated'); } });
    let s = createSyncState();
    for (const key of ['a:1', 'b:2', 'c:3']) s = wantPresent(s, key, { now: T0, auth: 'member', seed: seed(key) });
    const r = await drainSyncQueue(s, gateway, { now: T0, auth: 'member' });
    expect(r.authRevoked).toBe(true);
    expect(calls.add.length).toBe(1);
    expect(pendingCount(r.state)).toBe(0);
    expect(r.parked.sort()).toEqual(['a:1', 'b:2', 'c:3']);
    /* 意图还在：拿到票就能重放 */
    expect(promoteSession(r.state, { now: T0 + 1 }).entries['a:1'].phase).toBe('pending');
  });

  it('默认「未接线」gateway：全部失败但绝不抛出，本地状态仍然完好', async () => {
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    const r = await drainSyncQueue(s0, createUnavailableGateway(), { now: T0, auth: 'member' });
    expect(r.synced).toEqual([]);
    expect(r.state.entries[REMOTE].phase).toBe('failed');
    expect(r.state.entries[REMOTE].nextAt).toBe(RETRY_NEVER);
  });
});

describe('drainSyncQueue：取消收藏（数字 id 的账）', () => {
  /** 一条「要取消、且已经知道数字行 id」的记录——正常路径 */
  function withRowId() {
    return {
      entries: { [REMOTE]: { key: REMOTE, want: 'absent' as const, phase: 'pending' as const, rowId: 55, attempts: 0, nextAt: T0, updatedAt: T0 } },
      tombstones: { [REMOTE]: T0 },
      lastReconciledAt: 0,
    };
  }
  /** 同样要取消，但 rowId 丢了（老存档 / add 时没拿到 id）——回填路径 */
  function withoutRowId(extra = {}) {
    return {
      entries: { [REMOTE]: { key: REMOTE, want: 'absent' as const, phase: 'pending' as const, rowId: 0, attempts: 0, nextAt: T0, updatedAt: T0 }, ...extra },
      tombstones: { [REMOTE]: T0 },
      lastReconciledAt: 0,
    };
  }

  it('已知 rowId 就直接 DELETE 那个数字行，成功后清条目但保留墓碑', async () => {
    const { gateway, calls } = fakeGateway({ remove: async () => undefined });
    const r = await drainSyncQueue(withRowId(), gateway, { now: T0, auth: 'member' });
    expect(calls.remove).toEqual([55]);
    expect(calls.list).toBe(0);
    expect(r.state.entries[REMOTE]).toBeUndefined();
    expect(r.state.tombstones[REMOTE]).toBe(T0);
    expect(r.synced).toEqual([REMOTE]);
  });

  it('rowId 缺失时先 list 回填，再删除；顺手把整张表的行 id 都补上', async () => {
    const { gateway, calls } = fakeGateway({
      list: async () => [
        { id: 77, key: REMOTE },
        { id: 78, key: 'other:9' },
      ],
    });
    const s = withoutRowId({
      'other:9': { key: 'other:9', want: 'absent' as const, phase: 'pending' as const, rowId: 0, attempts: 0, nextAt: T0, updatedAt: T0 },
    });
    const r = await drainSyncQueue(s, gateway, { now: T0, auth: 'member', limit: 1 });
    expect(calls.list).toBe(1);
    expect(calls.remove).toEqual([77]);
    expect(r.state.entries[REMOTE]).toBeUndefined();
    /* 回填是全局收益：另一条还没轮到删除的也拿到了行 id */
    expect(r.state.entries['other:9'].rowId).toBe(78);
  });

  it('回填后远端根本没有这条 ⇒ 删除视为幂等成功，不发 DELETE', async () => {
    const { gateway, calls } = fakeGateway({ list: async () => [{ id: 1, key: 'else:where' }] });
    const r = await drainSyncQueue(withoutRowId(), gateway, { now: T0, auth: 'member' });
    expect(calls.remove).toEqual([]);
    expect(r.synced).toEqual([REMOTE]);
    expect(r.state.entries[REMOTE]).toBeUndefined();
    expect(r.state.tombstones[REMOTE]).toBe(T0);
  });

  it('远端 404 幂等消化：重复取消、别端已删都不算失败', async () => {
    const { gateway } = fakeGateway({ remove: async () => { throw apiError(404, 'not_found', 'no such row'); } });
    const r = await drainSyncQueue(withRowId(), gateway, { now: T0, auth: 'member' });
    expect(r.synced).toEqual([REMOTE]);
    expect(r.failed).toEqual([]);
    expect(r.state.entries[REMOTE]).toBeUndefined();
    expect(r.state.tombstones[REMOTE]).toBe(T0);
  });

  it('回填请求本身掉票也算 revoke，不硬试', async () => {
    const { gateway, calls } = fakeGateway({ list: async () => { throw apiError(401, 'unauthenticated'); } });
    const r = await drainSyncQueue(withoutRowId(), gateway, { now: T0, auth: 'member' });
    expect(r.authRevoked).toBe(true);
    expect(calls.remove).toEqual([]);
    expect(r.state.entries[REMOTE].phase).toBe('local-only');
    expect(r.state.entries[REMOTE].want).toBe('absent');
  });
});

describe('planReconcile：并集 + 墓碑', () => {
  const local = [REMOTE, 'a:1', 'a:2', DEMO];
  const remote: FavoriteRemoteRow[] = [
    { id: 11, key: REMOTE },
    { id: 12, key: 'r:90' },
    { id: 13, key: 'r:91' },
  ];
  const seedFor = (key: string) => (isSyncableKey(key) ? seed(key) : undefined);

  it('本地 4 条 + 远端 3 条 ⇒ 远端多出来的并进本地，本地多出来的排队上传，交集只记行 id', () => {
    const s0 = wantPresent(createSyncState(), REMOTE, { now: T0, auth: 'member', seed: seed() });
    const plan = planReconcile(s0, { remote, localKeys: local, auth: 'member', now: T0, seedFor });
    expect(plan.addLocal).toEqual(['r:90', 'r:91']);
    expect(plan.queued).toEqual(['a:1', 'a:2']);
    expect(plan.state.entries[REMOTE]).toMatchObject({ phase: 'synced', rowId: 11, want: 'present' });
    expect(plan.state.entries['a:1'].phase).toBe('pending');
    /* 演示曲目没有音源身份：永远 local-only，不进队列 */
    expect(plan.state.entries[DEMO].phase).toBe('local-only');
    expect(plan.state.lastReconciledAt).toBe(T0);
  });

  it('没票时对齐只补行 id，不产生任何待发送任务', () => {
    const plan = planReconcile(createSyncState(), { remote, localKeys: local, auth: 'guest', now: T0, seedFor });
    expect(plan.addLocal).toEqual(['r:90', 'r:91']);
    expect(plan.queued).toEqual([]);
    expect(pendingCount(plan.state)).toBe(0);
    expect(phaseOf(plan.state, 'a:1')).toBe('local-only');
    expect(rowIdOf(plan.state, REMOTE)).toBe(11);
  });

  it('墓碑压住远端行：不复活收藏，改用远端行 id 补上缺失的 rowId 并排队删除', () => {
    const s = wantAbsent(createSyncState(), 'r:90', { now: T0 - 1000, auth: 'guest' });
    expect(rowIdOf(s, 'r:90')).toBe(0);
    const plan = planReconcile(s, { remote, localKeys: local, auth: 'member', now: T0, seedFor });
    expect(plan.addLocal).toEqual(['r:91']);
    expect(plan.tombstoned).toEqual(['r:90']);
    expect(plan.state.entries['r:90']).toMatchObject({ want: 'absent', phase: 'pending', rowId: 12 });
    /* 墓碑在 TTL 内 */
    expect(isTombstoned(plan.state, 'r:90', T0)).toBe(true);
  });

  it('墓碑过期就退化成并集规则（陈旧记录不该永久压制云端）', () => {
    const s = wantAbsent(createSyncState(), 'r:90', { now: T0 - TOMBSTONE_TTL_MS - 1, auth: 'member' });
    const plan = planReconcile(s, { remote, localKeys: local, auth: 'member', now: T0, seedFor });
    expect(plan.addLocal).toContain('r:90');
    expect(plan.tombstoned).toEqual([]);
    expect(plan.state.entries['r:90']).toMatchObject({ want: 'present', phase: 'synced', rowId: 12 });
    expect(plan.state.tombstones['r:90']).toBeUndefined();
  });

  it('既不在远端也不在本地、又没欠删除的条目会被清掉，防表无界增长', () => {
    let s = wantPresent(createSyncState(), 'ghost:1', { now: T0, auth: 'member', seed: seed('ghost:1') });
    s = wantPresent(s, 'ghost:2', { now: T0, auth: 'member', seed: seed('ghost:2') });
    s = { ...s, entries: { ...s.entries, 'ghost:2': { ...s.entries['ghost:2'], want: 'absent' } }, tombstones: { 'ghost:2': T0 } };
    const plan = planReconcile(s, { remote, localKeys: local, auth: 'member', now: T0, seedFor });
    expect(plan.state.entries['ghost:1']).toBeUndefined();
    expect(plan.state.entries['ghost:2']).toMatchObject({ want: 'absent', phase: 'pending' });
  });

  it('坏输入（非数组、空行、重复行）不会让对齐崩', () => {
    const plan = planReconcile(createSyncState(), {
      remote: [null as unknown as FavoriteRemoteRow, { id: 0, key: '' }, { id: 5, key: 'r:90' }, { id: 6, key: 'r:90' }],
      localKeys: ['', 42 as unknown as string, REMOTE],
      auth: 'member',
      now: T0,
    });
    expect(plan.addLocal).toEqual(['r:90']);
    expect(plan.queued).toEqual([]);
    expect(Object.keys(plan.state.entries).sort()).toEqual([REMOTE, 'r:90'].sort());
  });
});

describe('墓碑老化', () => {
  it('pruneTombstones 丢掉 30 天以上的，保留新的', () => {
    let s = wantAbsent(createSyncState(), 'a:1', { now: T0, auth: 'member' });
    s = wantAbsent(s, 'a:2', { now: T0 - TOMBSTONE_TTL_MS - 1, auth: 'member' });
    const pruned = pruneTombstones(s, T0);
    expect(Object.keys(pruned.tombstones)).toEqual(['a:1']);
    expect(pruneTombstones(pruned, T0)).toBe(pruned);
  });
});

describe('sanitizeSyncState（存档净化）', () => {
  it('坏形状整格丢弃，绝不抛', () => {
    for (const bad of [null, undefined, 'x', 42, [], {}]) {
      const s = sanitizeSyncState(bad);
      expect(s.entries).toEqual({});
      expect(s.tombstones).toEqual({});
      expect(s.lastReconciledAt).toBe(0);
    }
  });

  it('保留合法条目并补齐缺失字段', () => {
    const s = sanitizeSyncState({
      entries: {
        [REMOTE]: { want: 'absent', phase: 'rate-limited', rowId: 9, attempts: 2, nextAt: T0 + 1000, updatedAt: T0, seed: { source: 'netmusic', id: '728394', title: '雾' }, error: { kind: 'rate-limited', status: 429, retryAfterMs: 1000, message: 'x' } },
        'bad:1': { want: 'nope', phase: 'nope', rowId: -3, attempts: 'x', nextAt: null, updatedAt: NaN },
      },
      tombstones: { [REMOTE]: T0, 'bad:1': 'nope' },
      lastReconciledAt: T0,
    });
    expect(s.entries[REMOTE]).toMatchObject({ want: 'absent', phase: 'rate-limited', rowId: 9, attempts: 2, seed: { source: 'netmusic' }, error: { kind: 'rate-limited', retryAfterMs: 1000 } });
    /* 无音源身份的 key 不许停在 pending：那是等一个永远发不出的请求 */
    expect(s.entries['bad:1']).toMatchObject({ want: 'present', phase: 'local-only', rowId: 0, attempts: 0, nextAt: 0 });
    expect(s.tombstones).toEqual({ [REMOTE]: T0 });
    expect(s.lastReconciledAt).toBe(T0);
  });

  it('非字符串 key 与非数字时间戳一律丢', () => {
    const s = sanitizeSyncState({ entries: { x: 'nope', y: 5 }, tombstones: { a: 'now', b: -1, c: T0 } });
    expect(s.entries).toEqual({});
    expect(s.tombstones).toEqual({ c: T0 });
  });

  it('条目数量封顶，留下的按 updatedAt 是最新的', () => {
    let s = createSyncState();
    for (let i = 0; i < SYNC_ENTRY_CAP + 120; i += 1) s = wantPresent(s, `src:${i}`, { now: T0 + i, auth: 'member', seed: seed(`src:${i}`) });
    expect(countEntries(s)).toBe(SYNC_ENTRY_CAP + 120);
    const clean = sanitizeSyncState(s);
    expect(countEntries(clean)).toBe(SYNC_ENTRY_CAP);
    /* 最新的 512 条留下，最旧的 120 条被丢 */
    expect(clean.entries[`src:${SYNC_ENTRY_CAP + 119}`]).toBeDefined();
    expect(clean.entries['src:0']).toBeUndefined();
  });

  it('RETRY_NEVER 能穿过 JSON 往返（用 Infinity 会在下一轮读成 NaN）', () => {
    const s = { entries: { [REMOTE]: { key: REMOTE, want: 'present' as const, phase: 'failed' as const, rowId: 0, attempts: 8, nextAt: RETRY_NEVER, updatedAt: T0 } }, tombstones: {}, lastReconciledAt: T0 };
    const round = sanitizeSyncState(JSON.parse(JSON.stringify(s)));
    expect(round.entries[REMOTE].nextAt).toBe(RETRY_NEVER);
    expect(Number.isFinite(round.entries[REMOTE].nextAt)).toBe(true);
  });

  it('净化结果可以直接喂给状态机（丢掉的格不会变成幽灵任务）', () => {
    const clean = sanitizeSyncState({ entries: { [DEMO]: { want: 'present', phase: 'pending' } }, tombstones: {}, lastReconciledAt: 0 });
    expect(clean.entries[DEMO].phase).toBe('local-only');
    expect(dueEntries(clean, { now: T0 + 1, auth: 'member' })).toEqual([]);
  });
});

describe('describePhase', () => {
  it('给 UI 的话术区分「未登录」与「无法同步」', () => {
    expect(describePhase('local-only', REMOTE)).toBe('仅本机（未登录）');
    expect(describePhase('local-only', DEMO)).toBe('仅本机（该曲目无法同步）');
    expect(describePhase('pending', REMOTE)).toBe('等待同步');
    expect(describePhase('synced', REMOTE)).toBe('已同步');
    expect(describePhase('rate-limited', REMOTE)).toBe('限流，稍后重试');
    expect(describePhase('failed', REMOTE)).toBe('同步失败，可重试');
    expect(describePhase(null, REMOTE)).toBe('未同步');
  });
});

describe('常量口径', () => {
  it('被测试断言依赖的几个值没有漂移', () => {
    expect(SYNC_ENTRY_CAP).toBe(512);
    expect(SYNC_MAX_ATTEMPTS).toBe(8);
    expect(TOMBSTONE_TTL_MS).toBe(30 * 24 * 3_600_000);
    expect(vi.isFakeTimers()).toBe(false);
  });
});
