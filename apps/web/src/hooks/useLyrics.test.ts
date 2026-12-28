import { renderHook, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../data/music';
import { TRACKS } from '../test/fixtures';
import type { ApiTrack } from '../lib/api';
import { toLocalTrack } from '../lib/trackBridge';
import {
  clearLyricsCache,
  isAbortError,
  lyricsRefOf,
  lyricsRetryDelayMs,
  useLyrics,
} from './useLyrics';

/**
 * 歌词取数的桩：后端没在跑，一切 fetch 都由这里编排。
 * `json()` 与 lib/api.test.ts 同款——`request()` 只认 `{data}` 信封与状态码。
 */
function json(status: number, body: unknown, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

const AUDIUS: ApiTrack = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  album: '夜色航线',
  duration: 187,
  previewOnly: false,
  lossless: false,
};

const LRC = ['[00:12.00]风把缆绳吹软', '[00:18.50]我把夜色解开', '[00:25.00]夜航，夜航'].join('\n');

function remoteTrack(api: ApiTrack = AUDIUS): Track {
  return toLocalTrack(api);
}

/** 最近一次被调用的 URL 与 init */
function lastCall(fetchMock: ReturnType<typeof vi.fn>) {
  const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
  const [url, init] = calls[calls.length - 1] ?? [];
  return { url: String(url), init };
}

function stubFetch(handler: (input: string, init?: RequestInit) => Promise<Response> | Response) {
  const fetchMock = vi.fn(handler) as unknown as ReturnType<typeof vi.fn>;
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  localStorage.clear();
  clearLyricsCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useLyrics · 真源判定', () => {
  it('本地演示曲目（裸 id）不发任何请求，直接吃 track.lyrics', () => {
    const fetchMock = stubFetch(() => json(200, { data: {} }));
    const { result } = renderHook(() => useLyrics(TRACKS[0]));

    expect(result.current.status).toBe('local');
    expect(result.current.lines).toBe(TRACKS[0].lyrics);
    expect(result.current.synced).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.key).toBe('t1');
  });

  it('lyricsRefOf 只为远端身份造引用，并把占位专辑名挡在查询串外', () => {
    expect(lyricsRefOf(TRACKS[0])).toBeNull();
    const ref = lyricsRefOf(remoteTrack());
    expect(ref).toMatchObject({ source: 'audius', id: '9OrQaKk', title: '夜航', duration: 187 });
    /* 后端没给 album 时桥接层填「未知专辑」——拿它去匹配只会得到错误命中 */
    const noAlbum = lyricsRefOf(toLocalTrack({ ...AUDIUS, album: '' }));
    expect(noAlbum?.album).toBeUndefined();
    /* 没有 remote 元数据、但 id 形状是 source:id 的（上层手搓的 Track）也认 */
    const shaped = { ...TRACKS[0], id: 'meting:42' };
    expect(lyricsRefOf(shaped)).toMatchObject({ source: 'meting', id: '42' });
  });

  it('标题缺失/占位时不发请求，直接给可判定的 bad_request 形态', () => {
    const fetchMock = stubFetch(() => json(200, { data: {} }));
    const { result } = renderHook(() => useLyrics(remoteTrack({ ...AUDIUS, title: '   ' })));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.status).toBe('error');
    expect(result.current.failure?.kind).toBe('bad-request');
    /* 「参数不全」绝不能被写成「这首没歌词」 */
    expect(result.current.failure?.copy).not.toMatch(/没歌词|没有歌词/);
  });
});

describe('useLyrics · 命中与三态', () => {
  it('syncedLyrics 带时间戳 → ready，并按后端契约拼查询串（含 signal）', async () => {
    const fetchMock = stubFetch(() => json(200, { data: { syncedLyrics: LRC } }));
    const { result } = renderHook(() => useLyrics(remoteTrack()));

    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));

    const { url, init } = lastCall(fetchMock);
    expect(url).toContain('/api/v1/tracks/9OrQaKk/lyrics?');
    expect(url).toContain('title=%E5%A4%9C%E8%88%AA');
    expect(url).toContain('artist=%E5%B1%B1%E9%A3%8E%E5%9B%A2');
    expect(url).toContain('album=%E5%A4%9C%E8%89%B2%E8%88%AA%E7%BA%BF');
    expect(url).toContain('duration=187');
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    expect(result.current.synced).toBe(true);
    expect(result.current.lines.map((l) => l.t)).toEqual([12, 18.5, 25]);
    expect(result.current.blocks).toEqual([]);
  });

  it('只有纯文本 plainLyrics → 走 blocks 出口，绝不造 t=0 的同步行', async () => {
    stubFetch(() => json(200, { data: { plainLyrics: '第一段\n第二段\n\n第三段' } }));
    const { result } = renderHook(() => useLyrics(remoteTrack()));

    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.lines).toEqual([]);
    expect(result.current.blocks).toEqual(['第一段', '第二段', '第三段']);
    expect(result.current.synced).toBe(false);
    /* 全 t=0 会让 lyricIndexAt 把当前行判到最后一行——所以这里绝不能造同步行 */
    expect(result.current.lines.some((l) => l.t === 0)).toBe(false);
    expect(result.current.blocks).toHaveLength(3);
  });

  it('带时间戳的文本被塞进 plainLyrics 时照 LRC 解析', async () => {
    stubFetch(() => json(200, { data: { plainLyrics: '[00:03.00]迟到的时间戳' } }));
    const { result } = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(result.current.synced).toBe(true));
    expect(result.current.lines).toEqual([{ t: 3, text: '迟到的时间戳' }]);
  });

  it('404 not_found → miss（后端明确说这首没词），不是 error', async () => {
    const fetchMock = stubFetch(() => json(404, { error: 'no lyrics', code: 'not_found' }));
    const { result } = renderHook(() => useLyrics(remoteTrack()));

    await waitFor(() => expect(result.current.status).toBe('miss'));
    expect(result.current.failure).toBeNull();
    expect(result.current.lines).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('200 但两个字段都空 → 同样算 miss，且只敲一次门（缓存住了）', async () => {
    const fetchMock = stubFetch(() => json(200, { data: { syncedLyrics: '', plainLyrics: '' } }));
    const first = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(first.result.current.status).toBe('miss'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(second.result.current.status).toBe('miss'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('后端没起（连不上）→ error 且文案指向服务，而不是「没歌词」', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    const { result } = renderHook(() => useLyrics(remoteTrack()));

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.failure?.kind).toBe('offline');
    expect(result.current.failure?.copy).toContain('后端');
    expect(result.current.failure?.copy).not.toMatch(/没歌词|没有歌词/);
    expect(result.current.attempts).toBe(1);
    /* 离线会安排自动重试，但最多 3 次 */
    expect(result.current.retryAt).toBeGreaterThan(0);
  });

  it('5xx → server 形态；限流按服务端 Retry-After 退避', async () => {
    stubFetch(() => json(500, { error: 'boom', code: 'internal_error' }));
    const server = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(server.result.current.status).toBe('error'));
    expect(server.result.current.failure?.kind).toBe('server');
    expect(lyricsRetryDelayMs(server.result.current.failure!)).toBe(10_000);

    clearLyricsCache();
    stubFetch(() => json(429, { error: 'too many', code: 'rate_limited' }, { 'Retry-After': '7' }));
    const limited = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(limited.result.current.status).toBe('error'));
    expect(limited.result.current.failure?.retryAfterMs).toBe(7_000);
    expect(lyricsRetryDelayMs(limited.result.current.failure!)).toBe(7_000);
    expect(limited.result.current.retryAt - Date.now()).toBeLessThanOrEqual(7_000);
  });

  it('401 需要登录：不做无谓的自动重试', async () => {
    stubFetch(() => json(401, { error: 'login please', code: 'unauthenticated' }));
    const { result } = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.failure?.kind).toBe('unauthorized');
    expect(result.current.retryAt).toBe(0);
    expect(lyricsRetryDelayMs(result.current.failure!)).toBeNull();
  });
});

describe('useLyrics · 生命周期', () => {
  it('切歌会 abort 上一发，迟到的响应不再写进新曲目的状态', async () => {
    let release: ((res: Response) => void) | null = null;
    const signals: AbortSignal[] = [];
    stubFetch((_input: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });

    const { result, rerender } = renderHook(({ track }: { track: Track }) => useLyrics(track), {
      initialProps: { track: remoteTrack() },
    });
    await waitFor(() => expect(signals).toHaveLength(1));

    const other = remoteTrack({ ...AUDIUS, id: 'other1', title: '另一首' });
    rerender({ track: other });

    /* 换曲当场将上一发标记为 aborted，且新曲目自己也发了一发 */
    expect(signals[0].aborted).toBe(true);
    await waitFor(() => expect(signals).toHaveLength(2));

    act(() => {
      release?.(json(200, { data: { syncedLyrics: LRC } }));
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    /* 迟到的第一发即便落地，也只能是第二首的词：不串台 */
    expect(result.current.key).toBe(other.id);
  });

  it('卸载后不泄漏：abort 上一发，且不再 setState（不报 act 警告）', async () => {
    const signals: AbortSignal[] = [];
    stubFetch((_input: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    });

    const { unmount } = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(signals).toHaveLength(1));
    unmount();
    expect(signals[0].aborted).toBe(true);
  });

  it('上层每帧现造 Track 也不会连环重发：effect 认指纹，不认对象身份', async () => {
    const fetchMock = stubFetch(() => json(200, { data: { syncedLyrics: LRC } }));
    const { result, rerender } = renderHook(({ t }: { t: Track }) => useLyrics(t), {
      initialProps: { t: remoteTrack() },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    /* 内容一致、对象全新地重渲染 20 次：一个请求都不该多发 */
    for (let i = 0; i < 20; i += 1) rerender({ t: remoteTrack() });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('同一首重复挂载命中缓存，不再打第二次接口', async () => {
    const fetchMock = stubFetch(() => json(200, { data: { syncedLyrics: LRC } }));
    const a = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(a.result.current.status).toBe('ready'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const b = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(b.result.current.status).toBe('ready'));
    expect(b.result.current.lines).toEqual(a.result.current.lines);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retry() 绕开缓存再发一次，并给出 loading 态', async () => {
    const fetchMock = stubFetch(() => json(404, { error: 'nope', code: 'not_found' }));
    const { result } = renderHook(() => useLyrics(remoteTrack()));
    await waitFor(() => expect(result.current.status).toBe('miss'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => result.current.retry());
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('miss'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('abort 的拒绝不会被当成「请求失败」', () => {
    expect(isAbortError(new DOMException('signal is aborted without reason', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('This operation was aborted'))).toBe(true);
    expect(isAbortError(new Error('boom'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});
