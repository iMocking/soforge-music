import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_METHOD_LABEL,
  AUTH_STORAGE_KEY,
  awaitAuthSideEffects,
  expireSession,
  hydrateAuth,
  loginWithCode,
  logout,
  maskAccount,
  readAuthMeta,
  resetAuthForTests,
  useAuthStore,
  writeAuthMeta,
  type AuthSessionMeta,
} from './authStore';
import { API_BASE, ApiError, getQueue, getToken, setToken, type ApiUser } from '../lib/api';
import { resetPlayerStore } from '../test/utils';
import { usePlayerStore } from '../store/playerStore';
import { usePlaylistStore } from '../store/playlistStore';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { resetFailureNotices } from '../hooks/failureNotice';
import { clearToasts } from '../hooks/useToasts';
import { resetQueueSyncForTests } from '../store/queueSync';

const USER: ApiUser = {
  id: 7,
  email: 'fan@soforge.dev',
  nickname: '乐迷阿岚',
  role: 'listener',
  emailVerified: true,
  createdAt: '2026-12-01T00:00:00Z',
};

const META: AuthSessionMeta = {
  signedIn: true,
  method: 'email',
  methodLabel: AUTH_METHOD_LABEL,
  account: 'o***@old.dev',
  ts: 1767000000000,
};

function json(status: number, body: unknown, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

interface StubCall {
  url: string;
  method: string;
  body?: unknown;
  headers: Headers;
}

let calls: StubCall[] = [];

function stubApi(responder: (call: StubCall) => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: StubCall = {
        url: String(input),
        method: String(init?.method ?? 'GET').toUpperCase(),
        body: init?.body == null ? undefined : JSON.parse(String(init.body)),
        headers: new Headers(init?.headers),
      };
      calls.push(call);
      return responder(call);
    }),
  );
}

function seedStoredSession(meta: AuthSessionMeta = META, token = 'test-token-store-1') {
  localStorage.setItem('soforge.token', token);
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(meta));
}

function seedState(overrides: Partial<ReturnType<typeof useAuthStore.getState>> = {}) {
  useAuthStore.setState({
    hydrated: true,
    signedIn: true,
    status: 'ready',
    meta: META,
    user: USER,
    expiresAt: '2026-12-28T12:00:00Z',
    lastEnded: null,
    sessionId: 1,
    ...overrides,
  });
  localStorage.setItem('soforge.token', 'test-token-store-1');
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(META));
}

async function flushMicrotasks(times = 16) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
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
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('authStore · 摘要与脱敏', () => {
  it('maskAccount 只保留首字与域名，非法/空值如实退回中性称呼', () => {
    expect(maskAccount('fan@soforge.dev')).toBe('f***@soforge.dev');
    expect(maskAccount('  a@b.c  ')).toBe('a***@b.c');
    expect(maskAccount('not-an-email')).toBe('not-an-email');
    expect(maskAccount('@leading.dev')).toBe('@leading.dev');
    expect(maskAccount('')).toBe('已登录账号');
    expect(maskAccount('   ')).toBe('已登录账号');
    expect(maskAccount(null)).toBe('已登录账号');
    expect(maskAccount(123)).toBe('已登录账号');
  });

  it('readAuthMeta 拒绝损坏/形状不符的存储，合法值补齐默认口径', () => {
    expect(readAuthMeta()).toBeNull();

    localStorage.setItem(AUTH_STORAGE_KEY, '{broken');
    expect(readAuthMeta()).toBeNull();

    localStorage.setItem(AUTH_STORAGE_KEY, 'null');
    expect(readAuthMeta()).toBeNull();

    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ ...META, signedIn: false }));
    expect(readAuthMeta()).toBeNull();

    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ ...META, account: '   ' }));
    expect(readAuthMeta()).toBeNull();

    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ ...META, account: '  f***@soforge.dev  ' }));
    expect(readAuthMeta()).toEqual({ ...META, account: 'f***@soforge.dev' });

    /* 缺 methodLabel 回退固定文案；method 恒归一为 email；非法 ts 用当前时间 */
    const before = Date.now();
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ signedIn: true, account: 'x***@y.dev', ts: -5, methodLabel: '' }),
    );
    const parsed = readAuthMeta();
    expect(parsed).not.toBeNull();
    expect(parsed?.method).toBe('email');
    expect(parsed?.methodLabel).toBe(AUTH_METHOD_LABEL);
    expect(parsed?.account).toBe('x***@y.dev');
    expect(parsed?.ts).toBeGreaterThanOrEqual(before);
    expect(parsed?.ts).toBeLessThanOrEqual(Date.now());

    /* 数字字符串 ts 被规整为整数 */
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ signedIn: true, account: 'x***@y.dev', ts: '1767000000123.7', methodLabel: '邮箱登录' }),
    );
    expect(readAuthMeta()).toMatchObject({
      methodLabel: '邮箱登录',
      ts: 1767000000124,
    });
  });

  it('writeAuthMeta 写入/清除存储键', () => {
    writeAuthMeta(META);
    expect(JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? 'null')).toEqual(META);
    writeAuthMeta(null);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });
});

describe('authStore · hydrateAuth 恢复会话', () => {
  it('无 token 且无摘要：hydrated=true 游客态，不发请求', async () => {
    stubApi(() => {
      throw new Error('不应发起请求');
    });
    await hydrateAuth();
    expect(calls).toHaveLength(0);
    const s = useAuthStore.getState();
    expect(s.hydrated).toBe(true);
    expect(s.signedIn).toBe(false);
    expect(s.status).toBe('ready');
    expect(s.meta).toBeNull();
    expect(s.sessionId).toBe(0);
  });

  it('无 token 但有残留摘要：清掉摘要并降级为游客；若内存态还在登录则递增 sessionId', async () => {
    stubApi(() => json(500, { error: 'unexpected', code: 'internal_error' }));
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(META));
    useAuthStore.setState({ hydrated: false, signedIn: true, meta: META, sessionId: 3 });

    await hydrateAuth();
    const s = useAuthStore.getState();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(s.hydrated).toBe(true);
    expect(s.signedIn).toBe(false);
    expect(s.meta).toBeNull();
    expect(s.user).toBeNull();
    expect(s.expiresAt).toBe('');
    expect(s.sessionId).toBe(4);
    expect(calls).toHaveLength(0);
  });

  it('只有 token 没有摘要（旧会话）：按有票即登录，不额外调 /me', async () => {
    stubApi(() => {
      throw new Error('不应发起请求');
    });
    setToken('test-token-legacy');

    await hydrateAuth();
    const s = useAuthStore.getState();
    expect(calls).toHaveLength(0);
    expect(s.hydrated).toBe(true);
    expect(s.signedIn).toBe(true);
    expect(s.status).toBe('ready');
    expect(s.meta).toBeNull();
    expect(s.user).toBeNull();
    expect(getToken()).toBe('test-token-legacy');
  });

  it('有 token + 摘要：先乐观登录并标 checking，/me 成功后刷新资料与脱敏摘要', async () => {
    seedStoredSession();
    let release: (res: Response) => void = () => {};
    stubApi(() => new Promise<Response>((resolve) => (release = resolve)));

    const pending = hydrateAuth();
    /* 同步阶段已经进入乐观态 */
    let s = useAuthStore.getState();
    expect(s.hydrated).toBe(true);
    expect(s.signedIn).toBe(true);
    expect(s.status).toBe('checking');
    expect(s.meta).toEqual(META);
    expect(s.user).toBeNull();

    release(json(200, { data: { user: USER, favorites: 3 } }));
    await pending;
    await flushMicrotasks();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${API_BASE}/me`);
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer test-token-store-1');

    s = useAuthStore.getState();
    expect(s.status).toBe('ready');
    expect(s.user).toEqual(USER);
    expect(s.meta?.account).toBe('f***@soforge.dev');
    expect(s.meta?.methodLabel).toBe(AUTH_METHOD_LABEL);
    expect(s.meta?.ts).toBe(META.ts);
    expect(JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? 'null')).toEqual(s.meta);
    expect(JSON.stringify(s.meta)).not.toContain(USER.email);
  });

  it('/me 返回空邮箱时保留原摘要账号；并发 hydrateAuth 只发一次 /me', async () => {
    seedStoredSession();
    let release: (res: Response) => void = () => {};
    stubApi(() => new Promise<Response>((resolve) => (release = resolve)));

    const a = hydrateAuth();
    const b = hydrateAuth();
    expect(b).toBe(a);
    expect(calls).toHaveLength(1);

    release(json(200, { data: { user: { ...USER, email: '' }, favorites: 0 } }));
    await Promise.all([a, b]);

    const s = useAuthStore.getState();
    expect(calls).toHaveLength(1);
    expect(s.status).toBe('ready');
    expect(s.meta?.account).toBe(META.account);
    expect(s.user?.nickname).toBe(USER.nickname);
  });

  it('/me 401：清票清摘要并记 expired，并发触发的第二次清理不递增 sessionId、不抹掉 expired', async () => {
    seedStoredSession();
    usePlaylistStore.setState({ auth: 'member' });
    stubApi(() => json(401, { error: '登录状态已过期', code: 'unauthenticated' }));
    useAuthStore.setState({ hydrated: false, sessionId: 0 });

    await hydrateAuth();
    const s = useAuthStore.getState();
    expect(getToken()).toBe('');
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(s.signedIn).toBe(false);
    expect(s.status).toBe('ready');
    expect(s.lastEnded).toBe('expired');
    expect(s.sessionId).toBe(1);
    expect(s.user).toBeNull();
    expect(usePlaylistStore.getState().auth).toBe('guest');
  });

  it('/me 403：同样按过期结束会话', async () => {
    seedStoredSession();
    useAuthStore.setState({ hydrated: false, sessionId: 5 });
    stubApi(() => json(403, { error: '账号已被禁用', code: 'forbidden' }));

    await hydrateAuth();
    const s = useAuthStore.getState();
    expect(getToken()).toBe('');
    expect(s.signedIn).toBe(false);
    expect(s.lastEnded).toBe('expired');
    expect(s.sessionId).toBe(6);
  });

  it('/me 离线或 5xx：保留会话与票，只把 status 标成 offline', async () => {
    seedStoredSession();
    useAuthStore.setState({ hydrated: false, sessionId: 2 });
    stubApi(() => Promise.reject(new TypeError('Failed to fetch')));

    await hydrateAuth();
    let s = useAuthStore.getState();
    expect(s.signedIn).toBe(true);
    expect(s.status).toBe('offline');
    expect(s.meta).toEqual(META);
    expect(getToken()).toBe('test-token-store-1');
    expect(s.lastEnded).toBeNull();
    expect(s.sessionId).toBe(2);

    /* 5xx 走同一分支 */
    resetAuthForTests({ clearStorage: false });
    useAuthStore.setState({ hydrated: false });
    seedStoredSession();
    stubApi(() => json(500, { error: '服务暂时不可用', code: 'internal_error' }));
    await hydrateAuth();
    s = useAuthStore.getState();
    expect(s.signedIn).toBe(true);
    expect(s.status).toBe('offline');
    expect(getToken()).toBe('test-token-store-1');
  });

  it('hydrate 在飞期间用户退出登录：迟到的 /me 成功响应不得把会话重新写回', async () => {
    seedStoredSession();
    useAuthStore.setState({ hydrated: false, sessionId: 0 });
    let release: (res: Response) => void = () => {};
    stubApi(() => new Promise<Response>((resolve) => (release = resolve)));

    const pending = hydrateAuth();
    logout();
    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(useAuthStore.getState().lastEnded).toBe('logout');

    release(json(200, { data: { user: USER, favorites: 0 } }));
    await pending;
    await flushMicrotasks();

    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.user).toBeNull();
    expect(s.status).toBe('ready');
    expect(s.lastEnded).toBe('logout');
    expect(getToken()).toBe('');
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });
});

describe('authStore · loginWithCode', () => {
  it('成功：写 token + 脱敏摘要 + 用户态，递增 sessionId、清 lastEnded，并对齐收藏为 member', async () => {
    stubApi((call) => {
      if (call.url.endsWith('/auth/login')) {
        return json(200, {
          data: { token: 'test-token-login-1', expiresAt: '2026-12-28T12:00:00Z', user: USER },
        });
      }
      if (call.url.includes('/library/favorites')) {
        return json(200, { data: { tracks: [] } });
      }
      return json(404, { error: 'not found', code: 'not_found' });
    });
    useAuthStore.setState({ hydrated: true, sessionId: 4, lastEnded: 'expired' });

    const result = await loginWithCode(' fan@soforge.dev ', ' 123456 ');
    await awaitAuthSideEffects();

    const loginCall = calls.find((c) => c.url.endsWith('/auth/login'));
    expect(loginCall?.method).toBe('POST');
    expect(loginCall?.url).toBe(`${API_BASE}/auth/login`);
    expect(loginCall?.body).toEqual({ email: USER.email, code: '123456' });
    expect(loginCall?.headers.get('Authorization')).toBeNull();
    expect(result.token).toBe('test-token-login-1');

    expect(getToken()).toBe('test-token-login-1');
    const stored = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? 'null') as AuthSessionMeta;
    expect(stored).toMatchObject({
      signedIn: true,
      method: 'email',
      methodLabel: AUTH_METHOD_LABEL,
      account: 'f***@soforge.dev',
    });
    expect(typeof stored.ts).toBe('number');
    expect(JSON.stringify(stored)).not.toContain(USER.email);

    const s = useAuthStore.getState();
    expect(s.hydrated).toBe(true);
    expect(s.signedIn).toBe(true);
    expect(s.status).toBe('ready');
    expect(s.meta).toEqual(stored);
    expect(s.user).toEqual(USER);
    expect(s.expiresAt).toBe('2026-12-28T12:00:00Z');
    expect(s.lastEnded).toBeNull();
    expect(s.sessionId).toBe(5);

    /* 收藏对齐：同步切到 member，随后异步入队拉取云端收藏 */
    const favCall = calls.find((c) => c.url.includes('/library/favorites'));
    expect(favCall?.headers.get('Authorization')).toBe('Bearer test-token-login-1');
    expect(usePlaylistStore.getState().auth).toBe('member');
    expect(usePlayerStore.getState().tracks.length).toBeGreaterThan(0);
  });

  it('登录响应缺 token：按 500 失败处理，不写任何本地会话', async () => {
    stubApi(() => json(200, { data: { expiresAt: '2026-12-28T12:00:00Z', user: USER } }));

    await expect(loginWithCode(USER.email, '123456')).rejects.toMatchObject({
      name: 'ApiError',
      status: 500,
      code: 'internal_error',
      message: '登录响应缺少令牌',
    });
    expect(getToken()).toBe('');
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.meta).toBeNull();
    expect(s.sessionId).toBe(0);
    expect(usePlaylistStore.getState().auth).toBeNull();
  });

  it('坏码 401：错误原样上抛且不改动已有游客/会话状态', async () => {
    stubApi(() => json(401, { error: '验证码不正确或已过期', code: 'unauthenticated' }));
    useAuthStore.setState({ hydrated: true, sessionId: 2, lastEnded: null });

    await expect(loginWithCode(USER.email, '000000')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      message: '验证码不正确或已过期',
    });
    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.meta).toBeNull();
    expect(s.sessionId).toBe(2);
    expect(s.lastEnded).toBeNull();
    expect(getToken()).toBe('');
    expect(usePlaylistStore.getState().auth).toBeNull();
  });

  it('本地缺参不发请求（email/code 为空）', async () => {
    stubApi(() => {
      throw new Error('不应发起请求');
    });
    await expect(loginWithCode('', '123456')).rejects.toBeInstanceOf(ApiError);
    await expect(loginWithCode(USER.email, ' ')).rejects.toMatchObject({
      status: 400,
      code: 'bad_request',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('authStore · logout / expireSession', () => {
  it('已登录退出：清票清摘要、lastEnded=logout、sessionId+1、收藏降级 guest，本机数据保留', () => {
    seedState();
    usePlaylistStore.setState({
      auth: 'member',
      favorites: { 'track:1': { addedAt: 1 } },
    });
    const orderBefore = [...usePlayerStore.getState().order];

    logout();

    expect(getToken()).toBe('');
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.status).toBe('ready');
    expect(s.meta).toBeNull();
    expect(s.user).toBeNull();
    expect(s.expiresAt).toBe('');
    expect(s.lastEnded).toBe('logout');
    expect(s.sessionId).toBe(2);
    expect(usePlaylistStore.getState().auth).toBe('guest');
    expect(Object.keys(usePlaylistStore.getState().favorites)).toEqual(['track:1']);
    expect(usePlayerStore.getState().order).toEqual(orderBefore);
  });

  it('游客调用 logout/expireSession：不算结束会话，lastEnded 保持 null 且 sessionId 不变', () => {
    resetAuthForTests({ clearStorage: true });
    expect(expireSession('expired')).toBe(false);
    logout();
    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.lastEnded).toBeNull();
    expect(s.sessionId).toBe(0);
  });

  it('会话已过期后并发的第二次清理：返回 false、保留 expired、不重复递增 sessionId', () => {
    seedState();
    usePlaylistStore.setState({ auth: 'member' });

    expect(expireSession('expired')).toBe(true);
    expect(useAuthStore.getState().lastEnded).toBe('expired');
    expect(useAuthStore.getState().sessionId).toBe(2);
    expect(usePlaylistStore.getState().auth).toBe('guest');

    expect(expireSession('expired')).toBe(false);
    const s = useAuthStore.getState();
    expect(s.lastEnded).toBe('expired');
    expect(s.sessionId).toBe(2);
    expect(getToken()).toBe('');
  });

  it('只有 token 或摘要也算曾有会话：清掉并记 logout', () => {
    setToken('test-token-only');
    expect(expireSession('logout')).toBe(true);
    expect(getToken()).toBe('');
    expect(useAuthStore.getState().lastEnded).toBe('logout');
    expect(useAuthStore.getState().sessionId).toBe(1);

    resetAuthForTests({ clearStorage: true });
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(META));
    expect(expireSession('expired')).toBe(true);
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(useAuthStore.getState().lastEnded).toBe('expired');
  });
});

describe('authStore · onUnauthorized 联动', () => {
  it('带票受保护接口 401：自动结束会话并记 expired，调用方仍收到原 ApiError', async () => {
    seedState();
    usePlaylistStore.setState({ auth: 'member' });
    stubApi(() => json(401, { error: '登录状态已过期', code: 'unauthenticated' }));

    await expect(getQueue()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });

    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.lastEnded).toBe('expired');
    expect(s.sessionId).toBe(2);
    expect(getToken()).toBe('');
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(usePlaylistStore.getState().auth).toBe('guest');
  });

  it('游客撞 401：不写 lastEnded、不递增 sessionId、收藏仍为游客', async () => {
    resetAuthForTests({ clearStorage: true });
    stubApi(() => json(401, { error: '需要登录', code: 'unauthenticated' }));

    await expect(getQueue()).rejects.toMatchObject({ status: 401 });

    const s = useAuthStore.getState();
    expect(s.signedIn).toBe(false);
    expect(s.lastEnded).toBeNull();
    expect(s.sessionId).toBe(0);
    expect(usePlaylistStore.getState().auth).toBeNull();
  });

  it('会话刚过期后并发的第二个 401 不把 expired 抹成 null', async () => {
    seedState();
    stubApi(() => json(401, { error: '登录状态已过期', code: 'unauthenticated' }));

    const first = getQueue();
    const second = getQueue();
    await expect(first).rejects.toMatchObject({ status: 401 });
    await expect(second).rejects.toMatchObject({ status: 401 });

    const s = useAuthStore.getState();
    expect(s.lastEnded).toBe('expired');
    expect(s.sessionId).toBe(2);
  });
});
