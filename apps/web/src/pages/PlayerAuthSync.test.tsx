import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp, resetPlayerStore } from '../test/utils';
import { API_BASE, setToken, type ApiPlaylistSummary, type ApiTrack, type ApiTrackRow } from '../lib/api';
import { toLocalTrack } from '../lib/trackBridge';
import { TRACKS } from '../test/fixtures';
import { usePlayerStore } from '../store/playerStore';
import { usePlaylistStore } from '../store/playlistStore';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { resetFailureNotices, shownFailureNotices } from '../hooks/failureNotice';
import { clearToasts } from '../hooks/useToasts';
import {
  AUTH_STORAGE_KEY,
  awaitAuthSideEffects,
  expireSession,
  resetAuthForTests,
  useAuthStore,
  writeAuthMeta,
} from '../store/authStore';
import { flushQueueSync, resetQueueSyncForTests, useQueueSyncStore } from '../store/queueSync';
import { flushPlaylistSync, keysSigOf, resetPlaylistSyncForTests } from '../store/playlistSync';

/**
 * 跨越「播放器页 + 登录门禁 + authStore + queueSync + QueueView」的接线测试：
 * 单模块测试各自已证明行为，这里只盯那些只有整棵 App 挂载后才成立的联动——
 *  - 模态打开时播放器全局快捷键让位，Esc 只关对话框；
 *  - 门禁登录成功 → App 启队列同步 → GET/PUT 带票 → QueueView 显示真实相位；
 *  - 失败相位（离线/限流/错误）与重试钮、一次性失败 toast 文案；
 *  - 会话过期只弹一次说明，游客撞 401 不误报；
 *  - 账户菜单「外观」打开既有设置抽屉、退出登录后同步停止而本机队列保留。
 */

const USER = {
  id: 42,
  email: 'fan@soforge.dev',
  nickname: '乐迷阿岚',
  role: 'user',
  emailVerified: true,
  createdAt: '2026-12-28T00:00:00Z',
};

const EXPIRED_COPY = '登录已过期 · 本机队列、收藏与歌单仍保留，重新登录后继续同步';

function json(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

interface ApiCall {
  url: string;
  path: string;
  route: string;
  method: string;
  body: unknown;
  headers: Headers;
}

type RouteHandler = (call: ApiCall) => Response | Promise<Response>;

let calls: ApiCall[] = [];

/** 默认桩：曲库/收藏/认证/空队列都成功；测试按 `METHOD /path` 覆盖个别路由 */
function stubApi(overrides: Record<string, RouteHandler> = {}): { calls: ApiCall[] } {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET').toUpperCase();
      const path = url.startsWith(API_BASE) ? url.slice(API_BASE.length) : url;
      const route = `${method} ${path.split('?')[0]}`;
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      let body: unknown;
      try {
        body = rawBody ? (JSON.parse(rawBody) as unknown) : undefined;
      } catch {
        body = rawBody;
      }
      const call: ApiCall = { url, path, route, method, body, headers: new Headers(init?.headers) };
      calls.push(call);
      const custom = overrides[route];
      if (custom) return custom(call);
      if (route === 'GET /trending') return json(200, { data: { tracks: [] } });
      if (route === 'GET /library/favorites') return json(200, { data: { tracks: [] } });
      if (route === 'GET /library/playlists') {
        return json(200, { data: { playlists: [], total: 0, limit: 200 } });
      }
      if (route === 'GET /library/queue') {
        return json(200, {
          data: { queue: { trackCount: 0, currentTrackId: null, updatedAt: null }, tracks: [] },
        });
      }
      if (route === 'PUT /library/queue') {
        return json(200, {
          data: { queue: { trackCount: 0, currentTrackId: null, updatedAt: null }, tracks: [] },
        });
      }
      if (route === 'POST /auth/email-code') {
        return json(200, { data: { sent: true, expiresInSeconds: 300 } });
      }
      if (route === 'POST /auth/login') {
        return json(200, {
          data: { token: 'test-token-auth-sync', expiresAt: '2026-12-29T00:00:00Z', user: USER },
        });
      }
      if (route === 'GET /me') return json(200, { data: { user: USER, favorites: 0 } });
      return json(404, { error: 'not found', code: 'not_found' });
    }),
  );
  return { calls };
}

async function flush(rounds = 12): Promise<void> {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
}

function accountButton(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('#btnAccount') as HTMLButtonElement;
}

function queueLabel(): string | null {
  return document.querySelector('.queue__sync-label')?.textContent ?? null;
}

function toastTexts(): string[] {
  return Array.from(document.querySelectorAll('.toast span')).map((el) => el.textContent ?? '');
}

function openGateAndFill(): void {
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  fireEvent.change(document.querySelector('#in-gate-email') as HTMLInputElement, {
    target: { value: USER.email },
  });
  for (let i = 0; i < 6; i += 1) {
    fireEvent.change(document.querySelector(`#gc${i + 1}`) as HTMLInputElement, {
      target: { value: String(i + 1) },
    });
  }
  fireEvent.click(document.querySelector('#in-gate-terms') as HTMLInputElement);
  fireEvent.click(document.querySelector('#btnGateEmail') as HTMLButtonElement);
}

/** 门禁填表并提交；用 act 内冲微任务让登录/收藏对齐落定，避免异步状态更新逃出 act */
async function signInViaGate(): Promise<void> {
  openGateAndFill();
  await flush(40);
  await act(async () => {
    await awaitAuthSideEffects();
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
  await flush(12);
}

function playlistSummary(id: number, name: string, trackCount = 0, updatedAt = '2026-12-28T00:00:00Z'): ApiPlaylistSummary {
  return {
    id,
    name,
    description: '',
    trackCount,
    createdAt: '2026-12-27T00:00:00Z',
    updatedAt,
  };
}

function playlistRow(): ApiTrackRow {
  return {
    id: 11,
    source: 'audius',
    externalId: 'r1',
    title: '远端曲 1',
    artist: '虚构艺人',
    album: '测试专辑',
    duration: 200,
    previewOnly: false,
    lossless: false,
  };
}

function playlistLabel(): string | null {
  return document.querySelector('.pl-sync-label')?.textContent ?? null;
}

function remoteApi(overrides: Partial<ApiTrack> = {}): ApiTrack {
  return {
    source: 'audius',
    id: 'r1',
    title: '远端曲 1',
    artist: '艺人 1',
    album: '远端专辑 1',
    duration: 210,
    previewOnly: false,
    lossless: false,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  usePlaylistStore.getState().resetLibrary();
  resetFavoritesBootstrap();
  resetAuthForTests({ clearStorage: true });
  resetQueueSyncForTests();
  resetPlaylistSyncForTests();
  resetFailureNotices();
  clearToasts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.documentElement.removeAttribute('style');
  document.documentElement.setAttribute('data-theme', 'obsidian');
  document.documentElement.setAttribute('data-accent', 'moonlight');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetQueueSyncForTests();
  resetPlaylistSyncForTests();
});

describe('播放器 + 登录 + 队列同步（集成）', () => {
  it('门禁打开时全局快捷键不穿透，Esc 只关门禁，关闭后快捷键恢复', async () => {
    stubApi();
    renderApp('/');
    await flush();

    const playingBefore = usePlayerStore.getState().playing;
    const themeBefore = usePlayerStore.getState().theme;
    expect(usePlayerStore.getState().view).toBe('now');

    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('#in-gate-email')));
    expect(screen.getByRole('dialog', { name: '登录后继续' })).toBeInTheDocument();

    const active = document.activeElement ?? document;
    fireEvent.keyDown(active, { key: ' ', code: 'Space' });
    fireEvent.keyDown(active, { key: 'q' });
    fireEvent.keyDown(active, { key: 't' });
    expect(usePlayerStore.getState().playing).toBe(playingBefore);
    expect(usePlayerStore.getState().view).toBe('now');
    expect(usePlayerStore.getState().theme).toBe(themeBefore);
    expect(document.querySelector('#view-queue')).toHaveAttribute('hidden');

    fireEvent.keyDown(active, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '登录后继续' })).toBeNull());
    expect(usePlayerStore.getState().view).toBe('now');
    expect(accountButton()).toHaveFocus();

    /* 对话框卸载后，播放器全局快捷键恢复 */
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    expect(usePlayerStore.getState().playing).toBe(!playingBefore);
    fireEvent.keyDown(document.body, { key: 'q' });
    expect(usePlayerStore.getState().view).toBe('queue');
  });

  it('门禁登录后 GET/PUT 带票同步队列，状态条已同步；菜单外观打开设置，退出后停同步但保留本机队列', async () => {
    stubApi();
    const api = remoteApi();
    const local = toLocalTrack(api);
    usePlayerStore.setState({ tracks: [local], order: [0], idx: 0, time: 0, realDur: 0 });

    const { unmount } = renderApp('/');
    await flush();
    await signInViaGate();

    expect(useAuthStore.getState().signedIn).toBe(true);
    await act(async () => {
      await flushQueueSync();
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    });
    expect(queueLabel()).toBe('队列已同步');

    const queueGets = calls.filter((c) => c.route === 'GET /library/queue');
    expect(queueGets.length).toBeGreaterThanOrEqual(1);
    expect(queueGets[0]?.headers.get('Authorization')).toBe('Bearer test-token-auth-sync');

    const queuePuts = calls.filter((c) => c.route === 'PUT /library/queue');
    expect(queuePuts).toHaveLength(1);
    expect(queuePuts[0]?.headers.get('Authorization')).toBe('Bearer test-token-auth-sync');
    expect(queuePuts[0]?.body).toEqual({
      tracks: [
        {
          source: 'audius',
          id: 'r1',
          title: '远端曲 1',
          artist: '艺人 1',
          duration: 210,
          previewOnly: false,
          lossless: false,
          album: '远端专辑 1',
        },
      ],
      currentIndex: 0,
      shuffle: false,
      repeat: 'all',
      playing: true,
      positionSeconds: 0,
      volume: 72,
      muted: false,
    });

    /* 切到队列视图：状态条可见且显示已同步，无重试钮 */
    fireEvent.click(screen.getByRole('tab', { name: '队列' }));
    expect(document.querySelector('#view-queue')).not.toHaveAttribute('hidden');
    expect(queueLabel()).toBe('队列已同步');
    expect(document.querySelector('.queue__sync-retry')).toBeNull();
    expect(document.querySelector('#queueCount')?.textContent).toContain('1 首');
    expect(document.querySelector('#queueList')?.textContent).toContain('远端曲 1');

    /* 已登录账户菜单：「外观」打开既有设置抽屉并归还焦点 */
    expect(accountButton()).toHaveAttribute('aria-label', '乐迷阿岚 的账户菜单');
    fireEvent.click(accountButton());
    fireEvent.click(screen.getByRole('menuitem', { name: '外观' }));
    expect(document.querySelector('#acctMenu')).toBeNull();
    const sheet = document.querySelector('#sheetSettings') as HTMLElement;
    expect(sheet).toHaveClass('is-open');
    expect(sheet).toHaveAttribute('aria-hidden', 'false');
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭设置' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));
    expect(sheet).toHaveAttribute('aria-hidden', 'true');

    /* 退出登录：二次确认 → 会话清理、队列同步停表、本机队列原样保留、不误报过期 */
    fireEvent.click(accountButton());
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }));
    expect(screen.getByRole('alertdialog', { name: '退出登录' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认退出' }));

    await flush(12);
    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(useQueueSyncStore.getState().phase).toBe('stopped');
    expect(useAuthStore.getState().lastEnded).toBe('logout');
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(usePlayerStore.getState().tracks).toHaveLength(1);
    expect(usePlayerStore.getState().tracks[0]?.id).toBe('audius:r1');
    expect(accountButton()).toHaveAttribute('aria-label', '登录');
    expect(toastTexts()).toContain('已退出登录');
    expect(toastTexts().some((t) => t.includes('登录已过期'))).toBe(false);
    /* 在 act 内卸载，让 App 清理里的 stopQueueSync 状态写入也被包进 act */
    await act(async () => {
      unmount();
    });
  });

  it('队列同步状态条随相位流转：拉取中→离线→重试→限流→重试→失败→重试→已同步，并弹一次性失败说明', async () => {
    let rejectFirst: ((err: unknown) => void) | null = null;
    const firstGet = new Promise<Response>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let getCount = 0;
    stubApi({
      'GET /library/queue': () => {
        getCount += 1;
        if (getCount === 1) return firstGet;
        if (getCount === 2) {
          return json(429, { error: '请求过于频繁', code: 'rate_limited' }, { 'Retry-After': '20' });
        }
        if (getCount === 3) {
          return json(503, { error: '数据库暂时不可用', code: 'service_unavailable' });
        }
        return json(200, {
          data: { queue: { trackCount: 0, currentTrackId: null, updatedAt: null }, tracks: [] },
        });
      },
    });

    const { unmount } = renderApp('/');
    await flush();
    await signInViaGate();
    expect(useAuthStore.getState().signedIn).toBe(true);

    fireEvent.click(screen.getByRole('tab', { name: '队列' }));
    expect(document.querySelector('#view-queue')).not.toHaveAttribute('hidden');
    await flush(6);
    expect(queueLabel()).toBe('正在同步队列…');

    /* 首拉网络失败（fetch reject → ApiError status 0 unreachable）→ 离线态 */
    await act(async () => {
      rejectFirst?.(new TypeError('Failed to fetch'));
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    });
    expect(queueLabel()).toBe('离线 · 队列保存在本机');
    expect(document.querySelector('.queue__sync')?.getAttribute('data-phase')).toBe('offline');
    expect(toastTexts()).toContain('播放队列同步失败 · 连不上音源服务 · 队列仍保存在本机');
    expect(document.querySelector('.queue__sync-retry')).not.toBeNull();

    /* 手动重试 → 429 + Retry-After 20 → 限流态 */
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await flush(12);
    expect(queueLabel()).toBe('同步被限流 · 稍后重试');
    expect(document.querySelector('.queue__sync')?.getAttribute('data-phase')).toBe('rate-limited');
    expect(toastTexts()).toContain('播放队列同步被限流 · 20 秒后可重试 · 队列仍保存在本机');
    expect(document.querySelector('.queue__sync-retry')).not.toBeNull();

    /* 再手动重试 → 503 业务失败 → 错误态保留真实原因 */
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await flush(12);
    expect(queueLabel()).toBe('同步失败 · 数据库暂时不可用');
    expect(document.querySelector('.queue__sync')?.getAttribute('data-phase')).toBe('error');
    expect(toastTexts()).toContain('播放队列同步失败 · 数据库暂时不可用 · 队列仍保存在本机');
    expect(document.querySelector('.queue__sync-retry')).not.toBeNull();

    /* 再重试 → 空队列 + 本地只有演示曲 → 标记已同步（不发 PUT） */
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await flush(12);
    expect(queueLabel()).toBe('队列已同步');
    expect(document.querySelector('.queue__sync')?.getAttribute('data-phase')).toBe('synced');
    expect(document.querySelector('.queue__sync-retry')).toBeNull();
    expect(calls.filter((c) => c.route === 'PUT /library/queue')).toHaveLength(0);
    expect(shownFailureNotices().filter((k) => k.startsWith('queue:'))).toEqual([
      'queue:offline',
      'queue:rate-limited',
      'queue:other',
    ]);
    await act(async () => {
      unmount();
    });
  });

  it('带票挂载 /me 401：清理会话并只弹一次过期提示，本机队列保留', async () => {
    setToken('test-token-expired-1');
    writeAuthMeta({
      signedIn: true,
      method: 'email',
      methodLabel: '邮箱验证码登录',
      account: 'f***@soforge.dev',
      ts: Date.now(),
    });
    stubApi({
      'GET /me': () => json(401, { error: '需要登录', code: 'unauthenticated' }),
      /* 队列拉取挂起：本用例只验证会话过期这一轴，避免并发的队列成功更新干扰时序 */
      'GET /library/queue': () => new Promise<Response>(() => {}),
      /* 歌单拉取同样挂起：与队列同一时序理由 */
      'GET /library/playlists': () => new Promise<Response>(() => {}),
    });

    const { unmount } = renderApp('/');
    await flush(30);
    await flush(10);

    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(useAuthStore.getState().lastEnded).toBe('expired');
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(usePlaylistStore.getState().auth).toBe('guest');
    expect(usePlayerStore.getState().tracks).toHaveLength(TRACKS.length);

    await flush(8);
    expect(toastTexts()).toContain(EXPIRED_COPY);
    expect(toastTexts().filter((t) => t === EXPIRED_COPY)).toHaveLength(1);
    expect(useQueueSyncStore.getState().phase).toBe('stopped');

    /* 再次清理（已是游客）不改变状态、不再弹过期说明 */
    await act(async () => {
      expireSession('expired');
      await Promise.resolve();
    });
    await flush();
    expect(toastTexts().filter((t) => t === EXPIRED_COPY)).toHaveLength(1);
    expect(useAuthStore.getState().lastEnded).toBe('expired');
    await act(async () => { unmount(); });
  });

  it('游客在登录门禁撞 401：只落登录失败，不写 lastEnded、不弹过期提示', async () => {
    stubApi({
      'POST /auth/login': () => json(401, { error: '验证码不正确或已过期', code: 'unauthenticated' }),
    });
    renderApp('/');
    await flush();
    const sessionBefore = useAuthStore.getState().sessionId;

    openGateAndFill();
    await flush(30);
    expect(document.querySelector('#e-gate-code')?.textContent).toBe('验证码不正确或已过期');

    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(useAuthStore.getState().lastEnded).toBeNull();
    expect(useAuthStore.getState().sessionId).toBe(sessionBefore);
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(toastTexts()).toContain('登录失败 · 验证码不正确或已过期');
    expect(toastTexts().some((t) => t.includes('登录已过期'))).toBe(false);
  });

  it('登录后歌单同步：带票拉取，首次拉取失败落离线并可重试，成功后导入远端歌单并显示已同步', async () => {
    let rejectFirst: ((err: unknown) => void) | null = null;
    const firstGet = new Promise<Response>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let listCount = 0;
    const s5 = playlistSummary(5, '云端歌单', 1);
    const row = playlistRow();
    stubApi({
      'GET /library/playlists': () => {
        listCount += 1;
        if (listCount === 1) return firstGet;
        return json(200, { data: { playlists: [s5], total: 1, limit: 200 } });
      },
      'GET /library/playlists/5': () => json(200, { data: { playlist: s5, tracks: [row] } }),
    });

    const { unmount } = renderApp('/');
    await flush();
    await signInViaGate();
    expect(useAuthStore.getState().signedIn).toBe(true);
    await waitFor(() => expect(document.querySelector('.pl-sync')?.getAttribute('data-phase')).toBe('pulling'));
    expect(playlistLabel()).toBe('正在同步歌单…');
    expect(document.querySelector('.pl-sync-retry')).toBeNull();

    /* 首拉网络失败 → 离线态 + 一次性失败说明 + 重试钮 */
    await act(async () => {
      rejectFirst?.(new TypeError('Failed to fetch'));
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    });
    await waitFor(() => expect(document.querySelector('.pl-sync')?.getAttribute('data-phase')).toBe('offline'));
    expect(playlistLabel()).toBe('离线 · 歌单保存在本机');
    expect(toastTexts()).toContain('歌单同步失败 · 连不上音源服务 · 歌单仍保存在本机');
    expect(document.querySelector('.pl-sync-retry')).not.toBeNull();

    /* 手动重试 → 带票拉取列表与详情 → 导入本机歌单并回到已同步 */
    fireEvent.click(document.querySelector('.pl-sync-retry') as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector('.pl-sync')?.getAttribute('data-phase')).toBe('synced'));
    expect(playlistLabel()).toBe('歌单已同步');
    expect(document.querySelector('.pl-sync-retry')).toBeNull();

    const imported = usePlaylistStore.getState().playlists.find((p) => p.remoteId === 5);
    expect(imported).toMatchObject({
      name: '云端歌单',
      keys: ['audius:r1'],
      remoteId: 5,
      remoteOwnerId: USER.id,
    });
    expect(document.querySelector('#plCards')?.textContent).toContain('云端歌单');

    const listGets = calls.filter((c) => c.route === 'GET /library/playlists');
    expect(listGets.length).toBeGreaterThanOrEqual(2);
    expect(listGets[0]?.headers.get('Authorization')).toBe('Bearer test-token-auth-sync');
    const detailGets = calls.filter((c) => c.route === 'GET /library/playlists/5');
    expect(detailGets.length).toBeGreaterThanOrEqual(1);
    expect(detailGets[0]?.headers.get('Authorization')).toBe('Bearer test-token-auth-sync');

    await act(async () => {
      unmount();
    });
  });

  it('登录后本地新建歌单推送：POST 建单 + PUT 曲目，落远端绑定并回到已同步', async () => {
    const local = toLocalTrack(remoteApi());
    usePlayerStore.setState({ tracks: [local], order: [0], idx: 0, time: 0, realDur: 0 });
    stubApi({
      'POST /library/playlists': () =>
        json(201, { data: playlistSummary(9, '本地新单', 0, '2026-12-28T00:00:05Z') }),
      'PUT /library/playlists/9/tracks': () =>
        json(200, {
          data: {
            playlistId: 9,
            total: 1,
            playlist: playlistSummary(9, '本地新单', 1, '2026-12-28T00:00:06Z'),
          },
        }),
    });

    const { unmount } = renderApp('/');
    await flush();
    await signInViaGate();
    await act(async () => {
      await flushPlaylistSync();
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    });
    await waitFor(() => expect(document.querySelector('.pl-sync')?.getAttribute('data-phase')).toBe('synced'));

    act(() => {
      usePlaylistStore.getState().createPlaylist('本地新单', { keys: ['audius:r1'] });
    });
    await act(async () => {
      await flushPlaylistSync();
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    });
    await waitFor(() => expect(document.querySelector('.pl-sync')?.getAttribute('data-phase')).toBe('synced'));
    expect(playlistLabel()).toBe('歌单已同步');

    const pl = usePlaylistStore.getState().playlists.find((p) => p.name === '本地新单');
    expect(pl).toMatchObject({
      keys: ['audius:r1'],
      remoteId: 9,
      remoteOwnerId: USER.id,
      remoteName: '本地新单',
      remoteKeysSig: keysSigOf(['audius:r1']),
    });
    const post = calls.find((c) => c.route === 'POST /library/playlists');
    expect(post?.headers.get('Authorization')).toBe('Bearer test-token-auth-sync');
    expect(post?.body).toEqual({ name: '本地新单', description: '' });
    const put = calls.find((c) => c.route === 'PUT /library/playlists/9/tracks');
    expect(put?.headers.get('Authorization')).toBe('Bearer test-token-auth-sync');
    expect(put?.body).toEqual({ tracks: [remoteApi()] });

    await act(async () => {
      unmount();
    });
  });
});
