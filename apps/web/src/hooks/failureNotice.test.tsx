import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toasts } from '../components/Toasts';
import { clearToasts, useToasts } from './useToasts';
import {
  catalogNoticeCopy,
  catalogNoticeKind,
  notifyCatalogFailure,
  notifyPlaylistSyncFailure,
  notifyQueueSyncFailure,
  notifyStreamError,
  playlistSyncNoticeCopy,
  queueSyncNoticeCopy,
  resetFailureNotices,
  shownFailureNotices,
  streamNoticeCopy,
} from './failureNotice';
import { AUDIO_ELEMENT_ID } from '../lib/audioEngine';
import { classifyFailure } from '../lib/trackBridge';
import { ApiError } from '../lib/api';
import { renderApp, resetPlayerStore } from '../test/utils';
import { usePlayerStore } from '../store/playerStore';
import { usePlaylistStore } from '../store/playlistStore';

/**
 * 两条静默失败路径的可见口径（缺陷 3）。
 *
 *  1. 曲库取不到：以前整页没有任何「当前是演示集」的说法。现在由 App 在 `loadCatalog()`
 *     落败后调 `notifyCatalogFailure`，文案分限流（带后端 `Retry-After` 秒数）／未连通／其他。
 *  2. 取流失败：`#soAudio` 报 error 后只剩一个停在 0:00 的界面。现在 `onError` 会把
 *     MediaError.code 交给宿主提示——**没有 HTTP 头，所以绝不编秒数**。
 *
 * 去重都在 `failureNotice` 的模块级 Set 里：同一会话同一类别只弹一次。
 */

/** 只挂提示条宿主（全站那份 <Toasts>），让纯单元用例也能数到真实 DOM 里的提示 */
function ToastHost() {
  const { toasts } = useToasts();
  return <Toasts toasts={toasts} />;
}

/** 与 classifyFailure 同源的形态构造：走真实判定链，而不是手搓对象 */
function failureOf(err: unknown) {
  return classifyFailure(err);
}

function toastTexts(): string[] {
  return [...document.querySelectorAll('.toast')].map((el) => el.textContent ?? '');
}

/** React 19 的 act() 回的是 thenable，返回值只能从闭包里取 */
function push(fn: () => boolean): boolean {
  let out = false;
  act(() => {
    out = fn();
  });
  return out;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function stubFetch(handler: (input: string, init?: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(handler));
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  resetFailureNotices();
  clearToasts();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('failureNotice · 曲库失败文案（三类各说各的）', () => {
  it('限流带上 Retry-After 秒数，拿不到头就不写秒数', () => {
    const limited = failureOf(new ApiError(429, 'rate_limited', 'too many', 7_200));
    expect(catalogNoticeKind(limited)).toBe('rate-limited');
    expect(catalogNoticeCopy(limited)).toBe('曲库被限流 · 当前是本地演示集 · 8 秒后可重试');

    const blind = failureOf(new ApiError(429, 'rate_limited', 'too many', null));
    expect(catalogNoticeCopy(blind)).toBe('曲库被限流 · 当前是本地演示集 · 稍后可重试');
  });

  it('后端未连通指向服务本身，其他失败带上后端那句人话', () => {
    const offline = failureOf(new ApiError(0, 'unreachable', '连不上音源服务：Failed to fetch'));
    expect(catalogNoticeKind(offline)).toBe('offline');
    expect(catalogNoticeCopy(offline)).toBe('连不上音源服务 · 当前是本地演示集');

    const server = failureOf(new ApiError(500, 'internal_error', 'boom'));
    expect(catalogNoticeKind(server)).toBe('other');
    expect(catalogNoticeCopy(server)).toBe('曲库装载失败 · 当前是本地演示集 · 后端处理失败');
    /* 没有失败详情时也要有话说（reused 早退可能带回 null） */
    expect(catalogNoticeCopy(null)).toBe('曲库装载失败 · 当前是本地演示集');
  });
});

describe('failureNotice · 一次性去重', () => {
  it('同一类别只弹一次，换类别才再说一遍', () => {
    /* 只挂提示条宿主，别把整棵 App 拉进来（loadCatalog 会自己弹一条，数不清） */
    render(<ToastHost />);
    const offline = failureOf(new ApiError(0, 'unreachable', '连不上音源服务'));
    expect(push(() => notifyCatalogFailure(offline))).toBe(true);
    expect(push(() => notifyCatalogFailure(offline))).toBe(false);
    /* 重试还是限流：同一个键，不刷屏 */
    expect(push(() => notifyCatalogFailure(failureOf(new ApiError(429, 'rate_limited', 'x', 3_000))))).toBe(
      true,
    );
    expect(push(() => notifyCatalogFailure(failureOf(new ApiError(429, 'rate_limited', 'x', 9_000))))).toBe(
      false,
    );
    expect(shownFailureNotices()).toEqual(['catalog:offline', 'catalog:rate-limited']);
    /* 两条不同类别的提示都在屏上，同类别的重复被吞掉 */
    expect(toastTexts()).toEqual([
      '连不上音源服务 · 当前是本地演示集',
      '曲库被限流 · 当前是本地演示集 · 3 秒后可重试',
    ]);
  });

  it('曲库成功路径一条提示都不给', () => {
    stubFetch(() =>
      jsonResponse(200, {
        data: {
          tracks: [
            { source: 'audius', id: 'x1', title: '曲一', artist: '甲', duration: 120, previewOnly: false, lossless: false },
          ],
        },
      }),
    );
    renderApp();
    return waitFor(() => expect(usePlayerStore.getState().catalogStatus).toBe('ready')).then(() => {
      expect(toastTexts()).toEqual([]);
      expect(shownFailureNotices()).toEqual([]);
    });
  });
});

describe('failureNotice · 接进根布局（App 挂载那一次 loadCatalog）', () => {
  it('后端缺席：装载落败后给一条「演示集」口径，且只有一条', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    const first = renderApp();

    await waitFor(() => expect(usePlayerStore.getState().catalogStatus).toBe('error'));
    await waitFor(() => expect(toastTexts()).toHaveLength(1));
    expect(toastTexts()[0]).toBe('连不上音源服务 · 当前是本地演示集');
    /* 列表仍是本地演示 8 首：提示不改变降级行为，只是把它说出来 */
    expect(usePlayerStore.getState().tracks).toHaveLength(8);
    expect(usePlayerStore.getState().catalogKind).toBe('local');

    /* 再挂一次（切页面 / StrictMode 重挂载）：同一类别不得重复弹。
       先摘掉上一棵树——两棵 App 会各画一份提示条，长度就不是「弹了几次」的口径了。 */
    first.unmount();
    renderApp();
    await waitFor(() => expect(usePlayerStore.getState().catalogStatus).toBe('error'));
    expect(toastTexts()).toHaveLength(1);
  });

  it('限流：秒数来自 Retry-After 响应头', async () => {
    stubFetch(() => jsonResponse(429, { error: 'slow down', code: 'rate_limited' }, { 'Retry-After': '12' }));
    renderApp();

    await waitFor(() => expect(toastTexts()).toHaveLength(1));
    expect(toastTexts()[0]).toBe('曲库被限流 · 当前是本地演示集 · 12 秒后可重试');
    expect(usePlayerStore.getState().catalogError?.rateLimited).toBe(true);
  });
});

describe('failureNotice · 取流失败（音频元素报错）', () => {
  it('onError 弹一条说明，重复报错不再刷；没有响应头就不写秒数', async () => {
    /* 曲库这条路径走成功（空列表不改真源），免得两条提示混在一起数 */
    stubFetch(() => jsonResponse(200, { data: { tracks: [] } }));
    const { unmount } = renderApp();
    const el = document.getElementById(AUDIO_ELEMENT_ID) as HTMLAudioElement;
    Object.defineProperty(el, 'error', { configurable: true, value: { code: 4 } });

    const before = usePlaylistStore.getState().playStats.t1?.count ?? 0;
    fireEvent.error(el);
    await waitFor(() => expect(toastTexts()).toHaveLength(1));
    expect(toastTexts()[0]).toBe('取流失败 · 远端音源不可达或被限流 · 稍后重试或换一首');
    /* 关键诚实性：MediaError 里没有 Retry-After，界面就不该冒出「N 秒后」 */
    expect(toastTexts()[0]).not.toMatch(/\d+ 秒/);

    fireEvent.error(el);
    fireEvent.error(el);
    expect(toastTexts()).toHaveLength(1);
    /* 记账没被碰坏：报错不是收听理由，五类 reason 各自守在自己的 effect 里 */
    expect(usePlaylistStore.getState().playStats.t1?.count ?? 0).toBe(before);

    /* 换另一首（计费键变了）才允许再说一次 */
    unmount();
    clearToasts();
    renderApp();
    const el2 = document.getElementById(AUDIO_ELEMENT_ID) as HTMLAudioElement;
    usePlayerStore.getState().next(false);
    await waitFor(() => expect(usePlayerStore.getState().idx).toBe(1));
    Object.defineProperty(el2, 'error', { configurable: true, value: { code: 2 } });
    fireEvent.error(el2);
    await waitFor(() => expect(toastTexts()).toHaveLength(1));
    expect(toastTexts()[0]).toBe('取流网络异常 · 远端音源不可达或被限流 · 稍后重试或换一首');
  });

  it('文案：拿到真实 Retry-After 才写秒数（未来由 fetch 侧注入）', () => {
    expect(streamNoticeCopy(4)).toContain('远端音源不可达或被限流');
    expect(streamNoticeCopy(4, 9_000)).toBe('取流失败 · 音源被限流 · 9 秒后可重试');
    expect(streamNoticeCopy(3, null)).toContain('音频解码失败');
    expect(notifyStreamError({ key: 'audius:1', mediaErrCode: 4, retryAfterMs: 5_000 })).toBe(true);
    expect(notifyStreamError({ key: 'audius:1', mediaErrCode: 4 })).toBe(false);
    /* 同一首、不同错误类型还能再说一遍 */
    expect(notifyStreamError({ key: 'audius:1', mediaErrCode: 3 })).toBe(true);
  });
});

describe('failureNotice · 队列同步失败（拉取/上传共用一套去重）', () => {
  it('三类文案：限流带真实秒数、离线固定口径、其他带后端原因且有空原因兜底', () => {
    expect(queueSyncNoticeCopy({ kind: 'rate-limited', retryAfterMs: 7_200 })).toBe(
      '播放队列同步被限流 · 8 秒后可重试 · 队列仍保存在本机',
    );
    expect(queueSyncNoticeCopy({ kind: 'rate-limited', retryAfterMs: null })).toBe(
      '播放队列同步被限流 · 稍后可重试 · 队列仍保存在本机',
    );
    expect(queueSyncNoticeCopy({ kind: 'rate-limited', retryAfterMs: 200 })).toBe(
      '播放队列同步被限流 · 1 秒后可重试 · 队列仍保存在本机',
    );
    expect(queueSyncNoticeCopy({ kind: 'offline' })).toBe(
      '播放队列同步失败 · 连不上音源服务 · 队列仍保存在本机',
    );
    expect(queueSyncNoticeCopy({ kind: 'other', message: '数据库暂时不可用' })).toBe(
      '播放队列同步失败 · 数据库暂时不可用 · 队列仍保存在本机',
    );
    expect(queueSyncNoticeCopy({ kind: 'other', message: '   ' })).toBe(
      '播放队列同步失败 · 队列仍保存在本机',
    );
  });

  it('同类去重、换类才再说，且与曲库失败的键互不干扰', () => {
    render(<ToastHost />);
    expect(push(() => notifyQueueSyncFailure({ kind: 'offline' }))).toBe(true);
    expect(push(() => notifyQueueSyncFailure({ kind: 'offline' }))).toBe(false);
    expect(push(() => notifyQueueSyncFailure({ kind: 'rate-limited', retryAfterMs: 30_000 }))).toBe(true);
    expect(push(() => notifyQueueSyncFailure({ kind: 'rate-limited', retryAfterMs: 9_000 }))).toBe(false);
    expect(push(() => notifyQueueSyncFailure({ kind: 'other', message: '响应不完整' }))).toBe(true);
    expect(push(() => notifyQueueSyncFailure({ kind: 'other', message: '另一个原因' }))).toBe(false);
    expect(push(() => notifyCatalogFailure(failureOf(new ApiError(0, 'unreachable', '连不上音源服务'))))).toBe(
      true,
    );
    expect(shownFailureNotices()).toEqual([
      'queue:offline',
      'queue:rate-limited',
      'queue:other',
      'catalog:offline',
    ]);
    expect(toastTexts()).toEqual([
      '播放队列同步失败 · 连不上音源服务 · 队列仍保存在本机',
      '播放队列同步被限流 · 30 秒后可重试 · 队列仍保存在本机',
      '播放队列同步失败 · 响应不完整 · 队列仍保存在本机',
      '连不上音源服务 · 当前是本地演示集',
    ]);
  });
});

describe('failureNotice · 歌单同步失败（与队列/曲库各用各的键）', () => {
  it('三类文案：限流带真实秒数、离线固定口径、其他带后端原因且有空原因兜底', () => {
    expect(playlistSyncNoticeCopy({ kind: 'rate-limited', retryAfterMs: 7_200 })).toBe(
      '歌单同步被限流 · 8 秒后可重试 · 歌单仍保存在本机',
    );
    expect(playlistSyncNoticeCopy({ kind: 'rate-limited', retryAfterMs: null })).toBe(
      '歌单同步被限流 · 稍后可重试 · 歌单仍保存在本机',
    );
    expect(playlistSyncNoticeCopy({ kind: 'rate-limited', retryAfterMs: 200 })).toBe(
      '歌单同步被限流 · 1 秒后可重试 · 歌单仍保存在本机',
    );
    expect(playlistSyncNoticeCopy({ kind: 'offline' })).toBe(
      '歌单同步失败 · 连不上音源服务 · 歌单仍保存在本机',
    );
    expect(playlistSyncNoticeCopy({ kind: 'other', message: '歌单响应不完整' })).toBe(
      '歌单同步失败 · 歌单响应不完整 · 歌单仍保存在本机',
    );
    expect(playlistSyncNoticeCopy({ kind: 'other', message: '   ' })).toBe(
      '歌单同步失败 · 歌单仍保存在本机',
    );
  });

  it('同类去重、换类才再说，且与队列/曲库键互不干扰', () => {
    render(<ToastHost />);
    expect(push(() => notifyQueueSyncFailure({ kind: 'offline' }))).toBe(true);
    expect(push(() => notifyPlaylistSyncFailure({ kind: 'offline' }))).toBe(true);
    expect(push(() => notifyPlaylistSyncFailure({ kind: 'offline' }))).toBe(false);
    expect(push(() => notifyPlaylistSyncFailure({ kind: 'rate-limited', retryAfterMs: 30_000 }))).toBe(true);
    expect(push(() => notifyPlaylistSyncFailure({ kind: 'rate-limited', retryAfterMs: 9_000 }))).toBe(false);
    expect(push(() => notifyPlaylistSyncFailure({ kind: 'other', message: '歌单响应不完整' }))).toBe(true);
    expect(push(() => notifyPlaylistSyncFailure({ kind: 'other', message: '另一个原因' }))).toBe(false);
    expect(shownFailureNotices()).toEqual([
      'queue:offline',
      'playlist:offline',
      'playlist:rate-limited',
      'playlist:other',
    ]);
    expect(toastTexts()).toEqual([
      '播放队列同步失败 · 连不上音源服务 · 队列仍保存在本机',
      '歌单同步失败 · 连不上音源服务 · 歌单仍保存在本机',
      '歌单同步被限流 · 30 秒后可重试 · 歌单仍保存在本机',
      '歌单同步失败 · 歌单响应不完整 · 歌单仍保存在本机',
    ]);
  });
});
