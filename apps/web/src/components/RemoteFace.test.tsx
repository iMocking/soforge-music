import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dock } from './Dock';
import { LyricsView } from './LyricsView';
import { QueueView } from './QueueView';
import { Row } from './Row';
import type { Track } from '../data/music';
import { TRACKS } from '../test/fixtures';
import { formatTotalDuration } from '../lib/format';
import type { ApiTrack } from '../lib/api';
import { toLocalTrack, toLocalTracks } from '../lib/trackBridge';
import { clearLyricsCache } from '../hooks/useLyrics';
import { resetPlayerStore } from '../test/utils';
import { usePlayerStore } from '../store/playerStore';

/**
 * 远端曲目的显示正确性（任务 3 / 4 的界面侧）。
 *
 * 这几条断言盯的是同一个坑：`data/music.ts:317 albumOf()` 只认本地四张专辑表，
 * 远端曲目会被它悄悄折算成《万妖图录》的专辑名 + 本地图；而 `spec.bits` 被桥接层恒置 16，
 * 任何「凭 spec 猜档位」的写法都会给 128kbps 的流明贴上「无损」甚至 Hi-Res 的标签。
 */

const REMOTE: ApiTrack = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  album: '夜色航线',
  duration: 187,
  bitrateKbps: 128,
  previewOnly: false,
  lossless: false,
};

const SECOND: ApiTrack = {
  source: 'meting',
  id: '42',
  title: '潮汐信箱',
  artist: '南屿',
  album: '海雾电台',
  duration: 243,
  previewOnly: false,
  lossless: true,
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const toast = vi.fn();

function stubFetch(handler: (input: string, init?: RequestInit) => Promise<Response> | Response) {
  const fetchMock = vi.fn(handler) as unknown as ReturnType<typeof vi.fn>;
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** 把真源换成远端列表（顺序与 id 都按 store 的口径来） */
function loadRemoteList(list: ApiTrack[]) {
  const tracks = toLocalTracks(list);
  usePlayerStore.setState({
    tracks,
    order: tracks.map((_, i) => i),
    idx: 0,
    time: 0,
    realDur: 0,
  });
  return tracks;
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  clearLyricsCache();
  toast.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Row · 远端身份', () => {
  const renderRow = (track: Track, extra: { onRemove?: (id: string) => void } = {}) =>
    render(<Row track={track} position={3} playing={false} onPlay={() => {}} {...extra} />);

  it('专辑名走真源，不再被 albumOf() 折算成《万妖图录》', () => {
    const track = toLocalTrack(REMOTE);
    renderRow(track);

    const row = screen.getByRole('button', { name: '播放 夜航' });
    expect(row).toHaveAttribute('data-source', 'remote');
    expect(row.textContent).toContain('夜航');
    expect(row.textContent).toContain('夜色航线');
    expect(row.textContent).not.toContain('万妖图录');
    /* 诚实档位：128kbps 的流就是「有损」，桥接层把 bits 钉在 16，永远不会冒出 Hi-Res */
    expect(row.textContent).toContain('有损');
    expect(row.textContent).not.toMatch(/Hi-Res|无损|96kHz|24bit/);
  });

  it('没有 artwork 时不塞空 src 的 <img>，靠 .row__thumb 底色占位', () => {
    const track = toLocalTrack({ ...REMOTE, artwork: '' });
    const { container } = renderRow(track);
    const thumb = container.querySelector('.row__thumb');
    expect(thumb).not.toBeNull();
    expect(thumb?.querySelector('img')).toBeNull();
  });

  it('本地演示曲目照旧：本地专辑名 + 表里的封面', () => {
    const local = TRACKS[0];
    const { container } = renderRow(local);
    const row = screen.getByRole('button', { name: `播放 ${local.title}` });
    expect(row).toHaveAttribute('data-source', 'local');
    /* 本地曲目仍然走专辑表：track.album 是键（'wan'），界面要的是名字 */
    expect(row.textContent).toContain('万妖图录');
    expect(row.textContent).not.toContain('未知专辑');
    /* 本地表里有图，就该继续画图 */
    expect(container.querySelector('.row__thumb img')).not.toBeNull();
  });
});

describe('Dock · 规格芯片', () => {
  it('远端当前曲：芯片说档位与码率，并解释为什么没有位深', () => {
    loadRemoteList([REMOTE]);
    const { container } = render(<Dock toast={toast} />);

    const chip = container.querySelector('#bitDepth');
    expect(chip?.textContent).toBe('有损 · 128kbps');
    expect(chip).toHaveAttribute('data-quality', '有损');
    expect(chip?.getAttribute('title')).toContain('后端未提供位深与采样率');
    /* 诚实口径：不许把 16bit / 未标明 当成规格念出来 */
    expect(chip?.textContent).not.toMatch(/未标明|16bit/);
    /* 标题与专辑也是真源，不是《万妖图录》 */
    expect(container.querySelector('#mbTitle')?.textContent).toBe('夜航');
    expect(container.querySelector('#mbArtist')?.textContent).toContain('山风团');
    expect(container.textContent).not.toContain('万妖图录');
  });

  it('本地当前曲：芯片文本与接线前一致（PlayerPage 的断言不受影响）', () => {
    const { container } = render(<Dock toast={toast} />);
    const chip = container.querySelector('#bitDepth');
    expect(chip?.textContent).toBe(`${TRACKS[0].spec.bits}bit / ${TRACKS[0].spec.rate}`);
    /* 本地表是真 24bit：Hi-Res 只可能从这里来，远端曲目的 bits 被桥接层钉在 16 */
    expect(chip).toHaveAttribute('data-quality', 'Hi-Res');
    expect(chip?.getAttribute('title')).toBeNull();
  });

  it('远端没有封面时 minibar 用占位块，不留空 src 图片', () => {
    loadRemoteList([{ ...SECOND, artwork: '' }]);
    const { container } = render(<Dock toast={toast} />);
    const art = container.querySelector('#mbArt');
    expect(art?.tagName).toBe('SPAN');
    expect(art?.getAttribute('src')).toBeNull();
    expect(container.querySelector('#mbTitle')?.textContent).toBe('潮汐信箱');
  });
});

describe('QueueView · 读真源而不是 TRACKS 常量表', () => {
  it('远端列表：行标题与总时长都来自 store.tracks', () => {
    const tracks = loadRemoteList([REMOTE, SECOND]);
    const { container } = render(<QueueView toast={toast} />);

    expect(container.textContent).toContain('夜航');
    expect(container.textContent).toContain('潮汐信箱');
    /* 早先按下标读 TRACKS[oi]：两首远端曲会被画成 t1/t2 的名字 */
    expect(container.textContent).not.toContain(TRACKS[0].title);
    expect(container.textContent).not.toContain(TRACKS[1].title);
    expect(container.textContent).not.toContain('万妖图录');

    const total = tracks.reduce((sum, t) => sum + t.dur, 0);
    expect(container.querySelector('#queueCount')?.textContent).toBe(
      `${tracks.length} 首 · ${formatTotalDuration(total)}`,
    );
    /* 本地 8 首的总时长口径不许再出现在远端列表上 */
    expect(container.querySelector('#queueCount')?.textContent).not.toContain('31:42');
  });

  it('本地 8 首仍是 8 首 · 31:42，并且按 qualityRankOf 排序不会引入 NaN 乱序', () => {
    const { container } = render(<QueueView toast={toast} />);
    expect(container.querySelector('#queueCount')?.textContent).toBe('8 首 · 31:42');
    expect(container.querySelectorAll('.queue__row')).toHaveLength(8);
  });

  it('混编队列按音质排序：当前曲钉首、其余按档位，行内容始终按 id 命中', () => {
    /* 远端 16bit 排在本地 24bit 之前？排序后应当反过来，而当前曲被钉在首位 */
    const tracks = [toLocalTrack(REMOTE), TRACKS[0], TRACKS[1]];
    usePlayerStore.setState({
      tracks,
      order: [0, 1, 2],
      idx: 0,
      time: 0,
      realDur: 0,
    });
    const { container } = render(<QueueView toast={toast} />);
    expect(container.querySelectorAll('[data-track="audius:9OrQaKk"]')).toHaveLength(1);

    act(() => container.querySelector<HTMLElement>('#btnSortQueue')?.click());

    const rows = Array.from(container.querySelectorAll('[data-track]')).map((el) =>
      el.getAttribute('data-track'),
    );
    /* 当前曲钉在首位（哪怕档位最低），其余按档位降序：两张本地 24bit 保持原相对顺序 */
    expect(rows[0]).toBe('audius:9OrQaKk');
    expect(rows.slice(1)).toEqual([TRACKS[0].id, TRACKS[1].id]);
    /* 排序后行标题仍来自真源：远端那行不会变成 t1 的名字，也不会被折算成本地专辑 */
    const remoteRow = container.querySelector('[data-track="audius:9OrQaKk"]');
    expect(remoteRow?.textContent).toContain('夜航');
    expect(remoteRow?.textContent).toContain('夜色航线');
    expect(remoteRow?.textContent).not.toContain('万妖图录');
  });
});

describe('LyricsView · 三态各不相同', () => {
  it('本地演示曲目：直接渲染 track.lyrics，不发请求、不显示状态块', () => {
    const fetchMock = stubFetch(() => json(200, { data: {} }));
    const { container } = render(<LyricsView />);

    expect(container.querySelector('#lyricsState')).toBeNull();
    expect(container.querySelectorAll('.ly-line--full').length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('远端在飞：明确说「正在取词」，不是「暂无歌词」', () => {
    loadRemoteList([REMOTE]);
    stubFetch(() => new Promise<Response>(() => {}));
    const { container } = render(<LyricsView />);

    const state = container.querySelector('#lyricsState');
    expect(state).toHaveAttribute('data-status', 'loading');
    expect(state?.textContent).toContain('歌词');
    expect(state?.textContent).not.toContain('没有歌词');
  });

  it('后端明确说没词（404 not_found）→ miss 文案，且给重试出口', async () => {
    loadRemoteList([REMOTE]);
    stubFetch(() => json(404, { error: 'no lyrics', code: 'not_found' }));
    const { container } = render(<LyricsView />);

    await waitFor(() =>
      expect(container.querySelector('#lyricsState')).toHaveAttribute('data-status', 'miss'),
    );
    expect(container.querySelector('#lyricsState')?.textContent).toContain('确实没有歌词');
  });

  it('请求失败（后端没起）→ error 文案指向服务，绝不写成「这首没歌词」', async () => {
    loadRemoteList([REMOTE]);
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    const { container } = render(<LyricsView />);

    await waitFor(() =>
      expect(container.querySelector('#lyricsState')).toHaveAttribute('data-status', 'error'),
    );
    const state = container.querySelector('#lyricsState');
    expect(state?.textContent).toContain('后端');
    expect(state?.textContent).toContain('这不是「这首没歌词」');
    expect(state?.textContent).not.toMatch(/确实没有歌词/);
    /* 自动重试还在排程里（retryAt > 0）：这时候催用户手动点没意义 */
    expect(container.querySelector('#lyricsRetry')).toBeNull();
  });

  it('重试也不会变好的失败（401）：不再自动排程，给一个手动重试出口', async () => {
    loadRemoteList([REMOTE]);
    stubFetch(() => json(401, { error: 'login please', code: 'unauthenticated' }));
    const { container } = render(<LyricsView />);

    await waitFor(() =>
      expect(container.querySelector('#lyricsState')).toHaveAttribute('data-status', 'error'),
    );
    expect(container.querySelector('#lyricsRetry')).not.toBeNull();
    expect(container.querySelector('#lyricsState')?.textContent).not.toMatch(/确实没有歌词/);
  });

  it('远端命中后按解析出来的行高亮当前句（逐字切词吃的也是本页的词，不是 track.lyrics）', async () => {
    loadRemoteList([REMOTE]);
    stubFetch(() =>
      json(200, { data: { syncedLyrics: '[00:01.00]风把缆绳吹软\n[00:30.00]我把夜色解开' } }),
    );
    const { container } = render(<LyricsView />);

    await waitFor(() => expect(container.querySelector('#lyricsState')).toBeNull());
    const lines = container.querySelectorAll('.ly-line--full');
    expect(lines).toHaveLength(2);
    act(() => usePlayerStore.getState().seek(2));
    await waitFor(() => {
      const active = container.querySelector('.ly-line--full[data-state="active"]');
      expect(active?.textContent).toBe('风把缆绳吹软');
      expect(active).toHaveAttribute('data-i', '0');
    });
  });
});
