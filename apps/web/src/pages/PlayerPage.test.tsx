import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPlayerStore, renderApp } from '../test/utils';
import { TRACKS } from '../test/fixtures';
import { DEFAULT_BLUR, STORAGE_KEY, usePlayerStore } from '../store/playerStore';
import { AMBIENT_BLUR_PX, POSTER_BLUR_MAX_PX } from '../hooks/usePlayerTheme';
import { favoritePhaseOf, usePlaylistStore } from '../store/playlistStore';
import { awaitPendingSync, bootstrapFavorites, resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { API_BASE, clearToken, setToken, type ApiTrack } from '../lib/api';
import { toLocalTrack, type RemoteTrack } from '../lib/trackBridge';

/* 收藏的接口桩：三条路径（列表 / 新增 / 删除）都回可预期的行 id，断言只看 calls 与状态格子 */
function apiResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

type StubCall = { url: string; method: string; body?: string };
let favCalls: StubCall[] = [];

function stubFavorites(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  favCalls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      favCalls.push({
        url,
        method: String(init?.method ?? 'GET').toUpperCase(),
        body: init?.body == null ? undefined : String(init.body),
      });
      return handler(url, init);
    }),
  );
}

/** 只数收藏接口那几条：挂载时 `loadCatalog` 也会走 fetch，别把曲库请求算进「零请求」 */
function favoritesFetches(): StubCall[] {
  return favCalls.filter((c) => c.url.includes('/library/favorites'));
}

function remoteTrack(i: number): RemoteTrack {
  const api: ApiTrack = {
    source: 'audius',
    id: `r${i}`,
    title: `远端曲 ${i}`,
    artist: `艺人 ${i}`,
    album: `远端专辑 ${i}`,
    duration: 200 + i,
    artwork: `https://cdn.example/r${i}.jpg`,
    bitrateKbps: 320,
    previewOnly: i % 2 === 0,
    lossless: false,
  };
  return toLocalTrack(api) as RemoteTrack;
}

/* 把渲染出的 d 属性还原成三次贝塞尔段，作为「线上真实位置」的独立裁判 */
interface Segment {
  start: [number, number];
  c1: [number, number];
  c2: [number, number];
  end: [number, number];
}

function pathSegments(d: string): Segment[] {
  const pts = d
    .replace(/[MC]/g, ' ')
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(',').map(Number);
      return [x, y] as [number, number];
    });
  const segs: Segment[] = [];
  for (let i = 0; i + 3 < pts.length; i += 3) {
    segs.push({ start: pts[i], c1: pts[i + 1], c2: pts[i + 2], end: pts[i + 3] });
  }
  return segs;
}

function cubicAt(a: number, b: number, c: number, dd: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t * t * t * dd;
}

function yOnPath(segs: Segment[], targetX: number): number {
  const seg = segs.find((s) => s.start[0] <= targetX && targetX <= s.end[0]) ?? segs[segs.length - 1];
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (cubicAt(seg.start[0], seg.c1[0], seg.c2[0], seg.end[0], mid) < targetX) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return cubicAt(seg.start[1], seg.c1[1], seg.c2[1], seg.end[1], t);
}

/* cx 在组件里保留 1 位小数，取 ±0.05 窗口内的纵向带作为「线上」判定域 */
function yBandOnPath(segs: Segment[], x: number): [number, number] {
  const ys = [-0.05, -0.025, 0, 0.025, 0.05].map((o) => yOnPath(segs, x + o));
  return [Math.min(...ys), Math.max(...ys)];
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('PlayerPage', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlayerStore();
    /* 收藏真源在 playlistStore：每个用例从空表 + 游客开始，bootstrap 也允许重跑 */
    usePlaylistStore.getState().resetLibrary();
    resetFavoritesBootstrap();
    clearToken();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
    document.documentElement.setAttribute('data-theme', 'obsidian');
    document.documentElement.setAttribute('data-accent', 'moonlight');
  });

  it('renders the now-playing view with design copy and play state', async () => {
    const user = userEvent.setup();
    renderApp();

    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(document.querySelector('#npIndex')?.textContent).toBe('01 / 08');
    expect(document.querySelector('#npHiRes')).not.toHaveAttribute('hidden');
    expect(document.querySelector('#specCodec')?.textContent).toBe('FLAC 24 bits');
    expect(document.querySelector('#specRate')?.textContent).toBe('96kHz');
    expect(document.querySelector('#npPlays')?.textContent).toBe('1,204万 次播放');
    expect(document.querySelector('#bitDepth')?.textContent).toBe('24bit / 96kHz');
    /* 收藏真源换到 playlistStore 之后，全新挂载不再自带「已收藏」：初始就是未点 */
    expect(screen.getByRole('button', { name: '收藏' })).toHaveAttribute('aria-pressed', 'false');

    const playBtn = screen.getByRole('button', { name: '暂停 (空格)' });
    expect(playBtn).toHaveClass('is-playing');
    expect(document.querySelector('#app')).not.toHaveClass('is-paused');
    expect(document.querySelector('#tonearm')).toHaveClass('is-on');
    expect(document.querySelector('#liveRegion')?.textContent).toBe('已播放 云海尽处');

    await user.click(playBtn);
    expect(screen.getByRole('button', { name: '播放 (空格)' })).toBeInTheDocument();
    expect(playBtn).not.toHaveClass('is-playing');
    expect(document.querySelector('#app')).toHaveClass('is-paused');
    expect(document.querySelector('#tonearm')).not.toHaveClass('is-on');
    expect(document.querySelector('#liveRegion')?.textContent).toBe('已暂停 云海尽处');

    await user.click(screen.getByRole('button', { name: '播放 (空格)' }));
    expect(document.querySelector('#liveRegion')?.textContent).toBe('已播放 云海尽处');
  });

  it('switches tracks with next/prev and announces', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole('button', { name: '下一首 (→)' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('长街灯雨');
    expect(document.querySelector('#npIndex')?.textContent).toBe('02 / 08');
    expect(document.querySelector('#liveRegion')?.textContent).toBe('正在播放 长街灯雨，演唱 姜月初');
    expect(document.querySelector('#npHiRes')).not.toHaveAttribute('hidden');

    await user.click(screen.getByRole('button', { name: '上一首 (←)' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(document.querySelector('#liveRegion')?.textContent).toBe('正在播放 云海尽处，演唱 姜月初');
  });

  it('keeps theme, accent, fx, motion, density, wave and blur synced to html', async () => {
    const user = userEvent.setup();
    renderApp();
    const root = document.documentElement;
    expect(root.getAttribute('data-theme')).toBe('obsidian');
    expect(root.getAttribute('data-accent')).toBe('moonlight');
    expect(root.getAttribute('data-fx')).toBe('on');
    expect(root.getAttribute('data-motion')).toBe('on');
    expect(root.getAttribute('data-density')).toBe('normal');
    expect(root.getAttribute('data-wave')).toBe('bars');
    expect(root.style.getPropertyValue('--art-blur')).toBe('8px');
    /* 默认 blur 落在海报区间：满版海报态 */
    expect(root.getAttribute('data-poster')).toBe('on');

    await user.click(screen.getByRole('button', { name: '打开外观设置' }));
    expect(screen.getByRole('button', { name: '关闭设置' })).toHaveFocus();
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-hidden', 'false');

    await user.click(screen.getByRole('radio', { name: /素白/ }));
    expect(root.getAttribute('data-theme')).toBe('linen');
    expect(screen.getByRole('radio', { name: /素白/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('主题已切换 · 素白')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: '强调色 翡翠' }));
    expect(root.getAttribute('data-accent')).toBe('jade');
    expect(screen.getByRole('radio', { name: '强调色 翡翠' })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('switch', { name: '开启氛围光效' }));
    expect(root.getAttribute('data-fx')).toBe('off');

    await user.click(screen.getByRole('switch', { name: '减少动画（无障碍）' }));
    expect(root.getAttribute('data-motion')).toBe('off');
    expect(screen.getByText('已减少动画')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '紧凑' }));
    expect(root.getAttribute('data-density')).toBe('compact');

    await user.click(screen.getByRole('button', { name: '波浪线' }));
    expect(root.getAttribute('data-wave')).toBe('line');
    expect(document.querySelector('#btnWaveToggle use')).toHaveAttribute('href', '#i-wave-line');
    expect(screen.getByText('音浪：波浪线')).toBeInTheDocument();

    const blur = screen.getByRole('slider', { name: '背景虚化强度' });
    expect(blur).toHaveAttribute('aria-valuenow', '8');
    blur.focus();
    await user.keyboard('{ArrowRight}');
    expect(blur).toHaveAttribute('aria-valuenow', '13');
    expect(root.style.getPropertyValue('--art-blur')).toBe('13px');
    expect(root.getAttribute('data-poster')).toBe('on');
    await user.keyboard('{End}');
    expect(blur).toHaveAttribute('aria-valuenow', '100');
    expect(document.querySelector('#blurVal')?.textContent).toBe('100px');
    expect(root.getAttribute('data-poster')).toBe('off');
    await user.keyboard('{Home}');
    expect(blur).toHaveAttribute('aria-valuenow', '0');
    expect(root.getAttribute('data-poster')).toBe('on');

    await user.click(screen.getByRole('button', { name: '逐行' }));
    expect(screen.getByRole('button', { name: '逐行' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('flips the poster axis at the blur threshold and keeps every stage layer mounted', () => {
    renderApp();
    const root = document.documentElement;
    /* 背景层顺序不变，海报压暗层只是新增的一层，氛围态由 CSS 保持 opacity 0 */
    expect(
      Array.from(document.querySelectorAll('.stage > div')).map((el) => el.className.split(' ')[0]),
    ).toEqual(['stage__art', 'stage__art2', 'stage__mesh', 'stage__scrim', 'stage__poster-scrim', 'stage__grain']);
    expect(root.getAttribute('data-poster')).toBe('on');

    const apply = (blur: number) =>
      act(() => {
        usePlayerStore.getState().setBlur(blur);
      });

    apply(24);
    expect(root.getAttribute('data-poster')).toBe('on');
    apply(25);
    expect(root.getAttribute('data-poster')).toBe('off');
    apply(60);
    expect(root.getAttribute('data-poster')).toBe('off');
    expect(root.style.getPropertyValue('--art-blur')).toBe('60px');
    apply(8);
    expect(root.getAttribute('data-poster')).toBe('on');
    expect(root.style.getPropertyValue('--art-blur')).toBe('8px');
  });

  it('syncs the view axis for the lyric band and re-applies every poster axis on return', () => {
    const root = document.documentElement;
    const set = (view: 'now' | 'lyrics' | 'queue') => act(() => usePlayerStore.getState().setView(view));

    /* 规范板把两轴复位成氛围态后回到播放器：layoutEffect 依赖需覆盖 poster 与 view */
    const showcase = renderApp('/showcase');
    expect(root.getAttribute('data-poster')).toBe('off');
    expect(root.style.getPropertyValue('--art-blur')).toBe(`${AMBIENT_BLUR_PX}px`);
    showcase.unmount();
    renderApp('/');
    expect(root.getAttribute('data-poster')).toBe('on');
    expect(root.getAttribute('data-view')).toBe('now');
    expect(root.style.getPropertyValue('--art-blur')).toBe(`${DEFAULT_BLUR}px`);
    expect(DEFAULT_BLUR).toBeLessThanOrEqual(POSTER_BLUR_MAX_PX);

    set('lyrics');
    expect(root.getAttribute('data-view')).toBe('lyrics');
    set('queue');
    expect(root.getAttribute('data-view')).toBe('queue');
    set('now');
    expect(root.getAttribute('data-view')).toBe('now');
  });

  it('manages settings drawer focus, Esc and backdrop close', async () => {
    const user = userEvent.setup();
    renderApp();
    const settingsBtn = screen.getByRole('button', { name: '打开外观设置' });
    const sheet = document.querySelector('#sheetSettings') as HTMLElement;
    expect(sheet).toHaveAttribute('aria-hidden', 'true');

    await user.click(settingsBtn);
    expect(sheet).toHaveClass('is-open');
    expect(sheet).toHaveAttribute('aria-hidden', 'false');
    expect(screen.getByRole('button', { name: '关闭设置' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(sheet).not.toHaveClass('is-open');
    expect(sheet).toHaveAttribute('aria-hidden', 'true');
    expect(settingsBtn).toHaveFocus();

    await user.click(settingsBtn);
    await user.click(document.querySelector('#backdrop') as HTMLElement);
    expect(sheet).not.toHaveClass('is-open');
    expect(settingsBtn).toHaveFocus();

    await user.click(settingsBtn);
    await user.click(screen.getByRole('button', { name: '关闭设置' }));
    expect(sheet).not.toHaveClass('is-open');
    expect(settingsBtn).toHaveFocus();
  });

  it('handles global shortcuts and keeps sliders/tabs/native buttons conflict-free', async () => {
    const user = userEvent.setup();
    renderApp();
    const store = usePlayerStore;
    const root = document.documentElement;

    /* 进度滑杆：箭头 seek，不切歌 */
    const wave = screen.getByRole('slider', { name: '播放进度' });
    wave.focus();
    await user.keyboard('{ArrowRight}');
    expect(store.getState().time).toBe(5);
    expect(store.getState().idx).toBe(0);
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(store.getState().time).toBe(35);
    expect(wave).toHaveAttribute('aria-valuenow', '35');
    await user.keyboard('{End}');
    expect(store.getState().time).toBe(251);
    await user.keyboard('{Home}');
    expect(store.getState().time).toBe(0);

    /* 歌词/进度滑杆上 Space 仍可播放暂停 */
    await user.keyboard(' ');
    expect(store.getState().playing).toBe(false);
    await user.keyboard(' ');
    expect(store.getState().playing).toBe(true);

    /* 音量滑杆：上下左右都归滑杆，不切歌不 seek */
    const volume = screen.getByRole('slider', { name: '音量' });
    volume.focus();
    await user.keyboard('{ArrowRight}');
    expect(store.getState().volume).toBe(77);
    expect(store.getState().idx).toBe(0);
    expect(store.getState().time).toBe(0);
    await user.keyboard('{ArrowUp}');
    expect(store.getState().volume).toBe(82);
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(store.getState().volume).toBe(57);
    await user.keyboard('{Home}');
    expect(store.getState().volume).toBe(0);
    expect(store.getState().muted).toBe(true);
    await user.keyboard('{End}');
    expect(store.getState().volume).toBe(100);
    expect(store.getState().muted).toBe(false);

    /* tab 上左右只切 tab，不切歌 */
    const tabNow = screen.getByRole('tab', { name: '正在播放' });
    tabNow.focus();
    await user.keyboard('{ArrowRight}');
    expect(store.getState().view).toBe('lyrics');
    expect(store.getState().idx).toBe(0);
    expect(screen.getByRole('tab', { name: '歌词' })).toHaveFocus();
    /* tab 上 Space 走原生激活，不切播放状态 */
    const playingBefore = store.getState().playing;
    await user.keyboard(' ');
    expect(store.getState().playing).toBe(playingBefore);
    expect(store.getState().view).toBe('lyrics');

    /* 原生 button 上 Space 执行原生 click，不被全局播放抢走 */
    await user.keyboard('1');
    expect(store.getState().view).toBe('now');
    const quickTheme = screen.getByRole('button', { name: '快速切换主题' });
    quickTheme.focus();
    await user.keyboard(' ');
    expect(root.getAttribute('data-theme')).toBe('abyss');
    expect(store.getState().playing).toBe(playingBefore);
    expect(screen.getByText('主题 · 深海')).toBeInTheDocument();

    /* 输入框与修饰键组合被忽略 */
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    const themeBefore = store.getState().theme;
    await user.keyboard('t');
    expect(store.getState().theme).toBe(themeBefore);
    fireEvent.keyDown(input, { key: 't', ctrlKey: true });
    expect(store.getState().theme).toBe(themeBefore);
    input.remove();

    /* 快捷键：T/H/S/R/W/Q/L/I/M/-/=/ */
    fireEvent.keyDown(document.body, { key: 't' });
    expect(store.getState().theme).toBe('ember');
    fireEvent.keyDown(document.body, { key: 't', metaKey: true });
    expect(store.getState().theme).toBe('ember');

    /* H 键走的是与心形按钮同一个入口：写 playlistStore 的收藏表，播放器不再持有 liked */
    stubFavorites(async () => apiResponse(200, { data: { tracks: [] } }));
    fireEvent.keyDown(document.body, { key: 'h' });
    expect(usePlaylistStore.getState().favorites.t1).toBeTruthy();
    expect((store.getState() as unknown as Record<string, unknown>).liked).toBeUndefined();
    expect(screen.getByRole('button', { name: '已收藏' })).toHaveAttribute('aria-pressed', 'true');
    /* 本地演示曲目没有音源身份：describePhase 按 key 形状说话 ⇒「该曲目无法同步」，而不是「未登录」 */
    expect(screen.getByText('已收藏 云海尽处 · 仅本机（该曲目无法同步）')).toBeInTheDocument();
    expect(favoritesFetches()).toHaveLength(0);
    fireEvent.keyDown(document.body, { key: 'h' });
    expect(usePlaylistStore.getState().favorites.t1).toBeUndefined();
    expect(screen.getByText('已取消收藏')).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 's' });
    expect(store.getState().shuffle).toBe(true);
    expect(screen.getByRole('button', { name: '随机播放' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(document.body, { key: 's' });
    expect(store.getState().shuffle).toBe(false);

    fireEvent.keyDown(document.body, { key: 'r' });
    expect(store.getState().repeat).toBe('one');
    expect(screen.getByRole('button', { name: '循环模式：单曲循环' })).toHaveClass('is-on');
    expect(document.querySelector('#btnRepeat use')).toHaveAttribute('href', '#i-repeat-one');
    fireEvent.keyDown(document.body, { key: 'r' });
    expect(store.getState().repeat).toBe('off');
    expect(screen.getByRole('button', { name: '循环模式：不循环' })).not.toHaveClass('is-on');
    expect(document.querySelector('#btnRepeat use')).toHaveAttribute('href', '#i-repeat');
    fireEvent.keyDown(document.body, { key: 'r' });
    expect(store.getState().repeat).toBe('all');

    fireEvent.keyDown(document.body, { key: 'w' });
    expect(store.getState().wave).toBe('line');
    expect(screen.getByText('音浪：波浪线')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'w' });
    expect(store.getState().wave).toBe('bars');

    fireEvent.keyDown(document.body, { key: 'i' });
    expect(store.getState().photo).toBe(false);
    expect(document.querySelector('.np')).toHaveClass('np--photo');
    fireEvent.keyDown(document.body, { key: 'i' });
    expect(store.getState().photo).toBe(true);

    fireEvent.keyDown(document.body, { key: 'm' });
    expect(store.getState().muted).toBe(true);
    fireEvent.keyDown(document.body, { key: 'm' });
    expect(store.getState().muted).toBe(false);

    const volBefore = 50;
    act(() => store.getState().setVolume(volBefore));
    fireEvent.keyDown(document.body, { key: '=' });
    expect(store.getState().volume).toBe(volBefore + 5);
    fireEvent.keyDown(document.body, { key: '-' });
    expect(store.getState().volume).toBe(volBefore);

    const timeBefore = store.getState().time;
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    expect(store.getState().time).toBeCloseTo(Math.min(251.8, timeBefore + 5), 5);
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(store.getState().time).toBeCloseTo(Math.max(0, timeBefore), 5);

    fireEvent.keyDown(document.body, { key: '/' });
    expect(screen.getByText('设计稿未包含搜索页 · 见规范板 Roadmap')).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'q' });
    expect(store.getState().view).toBe('queue');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(store.getState().view).toBe('now');
    fireEvent.keyDown(document.body, { key: 'l' });
    expect(store.getState().view).toBe('lyrics');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: '3' });
    expect(store.getState().view).toBe('queue');
    fireEvent.keyDown(document.body, { key: '4' });
    expect(store.getState().view).toBe('library');
    fireEvent.keyDown(document.body, { key: '2' });
    expect(store.getState().view).toBe('lyrics');
    fireEvent.keyDown(document.body, { key: '1' });
    expect(store.getState().view).toBe('now');
  });

  it('keeps mute, volume slider and icon consistent across remount', async () => {
    const user = userEvent.setup();
    const view = renderApp();
    const store = usePlayerStore;

    const volume = screen.getByRole('slider', { name: '音量' });
    expect(volume).toHaveAttribute('aria-valuenow', '72');
    const muteBtn = screen.getByRole('button', { name: '静音' });
    expect(muteBtn.querySelector('use')).toHaveAttribute('href', '#i-volume');

    await user.click(muteBtn);
    expect(volume).toHaveAttribute('aria-valuenow', '0');
    const unmuteBtn = screen.getByRole('button', { name: '取消静音' });
    expect(unmuteBtn.querySelector('use')).toHaveAttribute('href', '#i-mute');
    expect(store.getState().muted).toBe(true);
    await user.click(unmuteBtn);
    expect(volume).toHaveAttribute('aria-valuenow', '72');
    expect(store.getState().muted).toBe(false);

    act(() => store.getState().setVolume(50));
    await user.click(screen.getByRole('button', { name: '静音' }));
    expect(volume).toHaveAttribute('aria-valuenow', '0');
    await user.click(screen.getByRole('button', { name: '取消静音' }));
    expect(volume).toHaveAttribute('aria-valuenow', '50');

    /* 拖到 0（键盘 Home）视为静音；取消静音因先前为 0 恢复 72 */
    volume.focus();
    await user.keyboard('{Home}');
    expect(volume).toHaveAttribute('aria-valuenow', '0');
    expect(store.getState().muted).toBe(true);
    expect(screen.getByRole('button', { name: '取消静音' }).querySelector('use')).toHaveAttribute('href', '#i-mute');
    await user.click(screen.getByRole('button', { name: '取消静音' }));
    expect(store.getState().volume).toBe(72);
    expect(volume).toHaveAttribute('aria-valuenow', '72');

    /* 重载后静音图标与滑杆一致 */
    await user.click(screen.getByRole('button', { name: '静音' }));
    view.unmount();
    renderApp();
    expect(screen.getByRole('slider', { name: '音量' })).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByRole('button', { name: '取消静音' }).querySelector('use')).toHaveAttribute('href', '#i-mute');
  });

  it('renders lyric preview/full states, karaoke words, mode labels and scrolling', async () => {
    const user = userEvent.setup();
    renderApp();
    const store = usePlayerStore;

    /* 预览列：给元素设置可测量尺寸后，当前行变化应平移到中线 */
    const host = document.querySelector('#lyPreview') as HTMLElement;
    const inner = document.querySelector('#lyInner') as HTMLElement;
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 200 });
    Array.from(inner.children).forEach((child, i) => {
      Object.defineProperty(child, 'offsetTop', { configurable: true, value: i * 50 });
      Object.defineProperty(child, 'offsetHeight', { configurable: true, value: 40 });
    });
    act(() => store.setState({ time: 21 }));
    expect(document.querySelector('#lyPreview [data-i="2"]')).toHaveAttribute('data-state', 'active');
    expect(document.querySelector('#lyPreview [data-i="0"]')).toHaveAttribute('data-state', 'prev2');
    expect(document.querySelector('#lyPreview [data-i="1"]')).toHaveAttribute('data-state', 'prev1');
    expect(document.querySelector('#lyPreview [data-i="3"]')).toHaveAttribute('data-state', 'next1');
    expect(document.querySelector('#lyPreview [data-i="4"]')).toHaveAttribute('data-state', 'next2');
    expect(document.querySelector('#lyPreview [data-i="5"]')).toHaveAttribute('data-state', 'next2');
    expect(inner.style.transform).toBe('translateY(-20px)');

    /* 窗口尺寸变化后重新居中 */
    Object.defineProperty(inner.children[2], 'offsetTop', { configurable: true, value: 160 });
    fireEvent(window, new Event('resize'));
    expect(inner.style.transform).toBe('translateY(-80px)');
    Object.defineProperty(inner.children[2], 'offsetTop', { configurable: true, value: 100 });

    /* 进入歌词视图 */
    await user.click(screen.getByRole('tab', { name: '歌词' }));
    expect(store.getState().view).toBe('lyrics');
    expect(document.querySelector('#app')).not.toHaveClass('is-paused');
    expect(document.querySelector('#dock')).toHaveClass('dock--slim');
    expect(document.querySelector('#minibar')).not.toHaveClass('is-on');
    expect(document.querySelector('#lyTransLabel')?.textContent).toBe('逐字卡拉OK');
    expect(document.querySelector('#lyFull [data-i="2"]')).toHaveAttribute('data-state', 'active');
    expect(document.querySelector('#lyFull [data-i="0"]')).toHaveAttribute('data-state', 'prev2');
    expect(document.querySelector('#lyFull [data-i="4"]')).toHaveAttribute('data-state', 'next2');
    expect(document.querySelector('#lyFull [data-i="5"]')).toHaveAttribute('data-state', 'far');

    /* 逐字：t=21 起 8 个非空格字，t=25 走到一半点亮 4 个 */
    act(() => store.setState({ time: 25 }));
    const activeLine = document.querySelector('#lyFull [data-i="2"]') as HTMLElement;
    expect(activeLine.querySelectorAll('.word')).toHaveLength(8);
    expect(activeLine.querySelectorAll('.word.is-spun')).toHaveLength(4);
    expect(activeLine.textContent).toBe('风一吹 就散成山岗');

    /* 滚动：motion 开时 smooth，减少动画时 auto */
    const scrollTo = Element.prototype.scrollTo as ReturnType<typeof vi.fn>;
    scrollTo.mockClear();
    act(() => store.setState({ seekNonce: store.getState().seekNonce + 1 }));
    expect(scrollTo).toHaveBeenCalled();
    const lastCall = scrollTo.mock.calls[scrollTo.mock.calls.length - 1][0] as ScrollToOptions;
    expect(lastCall.behavior).toBe('smooth');

    act(() => store.getState().setMotion(true));
    scrollTo.mockClear();
    act(() => store.getState().seek(20.5));
    const lastCallReduced = scrollTo.mock.calls[scrollTo.mock.calls.length - 1][0] as ScrollToOptions;
    expect(lastCallReduced.behavior).toBe('auto');

    /* 逐行 / 静态 标签与 DOM */
    act(() => store.getState().setLymode('line'));
    expect(document.querySelector('#lyTransLabel')?.textContent).toBe('逐行显示');
    expect(document.querySelectorAll('#lyFull .word')).toHaveLength(0);
    act(() => store.getState().setLymode('static'));
    expect(document.querySelector('#lyTransLabel')?.textContent).toBe('静态歌词');

    /* 切歌重置歌词状态 */
    act(() => store.getState().setLymode('karaoke'));
    act(() => store.getState().next(false));
    expect(document.querySelector('#lyFull [data-i="0"]')).toHaveAttribute('data-state', 'active');
    expect(document.querySelector('#lyTitle')?.textContent).toBe('长街灯雨');
    expect(document.querySelector('#lyMeta')?.textContent).toBe('姜月初 · 万妖图录');
  });

  it('supports queue rows, real removal, clear and sort', async () => {
    const user = userEvent.setup();
    renderApp();
    const store = usePlayerStore;

    await user.click(screen.getByRole('tab', { name: '队列' }));
    expect(document.querySelector('#dock')).toHaveClass('dock--slim');
    expect(document.querySelector('#minibar')).toHaveClass('is-on');
    expect(document.querySelector('#queueCount')?.textContent).toBe('8 首 · 31:42');
    expect(screen.getAllByRole('button', { name: /^播放 / })).toHaveLength(8);

    /* 点击队列行播放并回 now */
    await user.click(screen.getByRole('button', { name: '播放 长街灯雨' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('长街灯雨');
    expect(store.getState().view).toBe('now');
    expect(document.querySelector('#liveRegion')?.textContent).toBe('正在播放 长街灯雨，演唱 姜月初');

    /* 移除当前之后的曲目：不切歌 */
    await user.click(screen.getByRole('tab', { name: '队列' }));
    await user.click(screen.getByRole('button', { name: '从队列移除 夜行高速' }));
    expect(store.getState().order).toHaveLength(7);
    expect(screen.getByText('已从队列移除')).toBeInTheDocument();
    expect(document.querySelector('#npTitle')?.textContent).toBe('长街灯雨');

    /* 移除当前曲目：切到同位置下一首并从头开始，保留播放状态 */
    act(() => store.setState({ time: 30 }));
    await user.click(screen.getByRole('button', { name: '从队列移除 长街灯雨' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('无人电台');
    expect(store.getState().time).toBe(0);
    expect(store.getState().playing).toBe(true);
    expect(screen.getByRole('button', { name: '播放 无人电台' })).toHaveClass('is-playing');

    /* 按音质排序：当前置顶 */
    await user.click(screen.getByRole('button', { name: '按音质排序' }));
    expect(screen.getByText('已按音质排序')).toBeInTheDocument();
    expect(document.querySelectorAll('#queueList .queue__row')[0]).toHaveAttribute('data-track', 't4');
    expect(document.querySelector('#npTitle')?.textContent).toBe('无人电台');

    /* 清空：保留当前唯一项，不中断播放 */
    act(() => store.setState({ time: 12.5 }));
    await user.click(screen.getByRole('button', { name: '清空' }));
    expect(screen.getByText('已清空队列 · 保留当前播放')).toBeInTheDocument();
    expect(store.getState().order).toHaveLength(1);
    expect(store.getState().idx).toBe(0);
    expect(store.getState().time).toBe(12.5);
    expect(store.getState().playing).toBe(true);
    expect(document.querySelector('#queueCount')?.textContent).toBe('1 首 · 3:18');

    /* 仅剩一首拒绝移除 */
    await user.click(screen.getByRole('button', { name: '从队列移除 无人电台' }));
    expect(screen.getByText('队列至少保留一首曲目')).toBeInTheDocument();
    expect(store.getState().order).toHaveLength(1);
  });

  it('queue rows mark current playing, drag reorder and ArrowUp/Down keyboard reorder', async () => {
    const user = userEvent.setup();
    renderApp();
    const store = usePlayerStore;

    await user.click(screen.getByRole('tab', { name: '队列' }));
    const orderIds = () => store.getState().order.map((i) => store.getState().tracks[i].id);
    expect(orderIds().slice(0, 3)).toEqual(['t1', 't2', 't3']);

    /* 当前播放标识：视觉态与 aria-current 同步落在当前行 */
    const currentRow = document.querySelector('#queueList [data-track="t1"]') as HTMLElement;
    expect(currentRow).toHaveClass('is-playing');
    expect(currentRow).toHaveAttribute('aria-current', 'true');
    expect(document.querySelector('#queueList [data-track="t2"]')).not.toHaveAttribute('aria-current');

    /* 拖动第 1 行到第 3 行：order 重排，当前曲身份、进度与播放态不动 */
    act(() => store.setState({ time: 17, playing: false }));
    const first = document.querySelector('#queueList [data-track="t1"]') as HTMLElement;
    const target = document.querySelector('#queueList [data-track="t3"]') as HTMLElement;
    fireEvent.dragStart(first);
    expect(first).toHaveClass('is-dragging');
    fireEvent.dragOver(target);
    expect(target).toHaveClass('is-drop-target');
    fireEvent.drop(target);

    expect(orderIds()).toEqual(['t2', 't3', 't1', 't4', 't5', 't6', 't7', 't8']);
    expect(store.getState().idx).toBe(2);
    expect(store.getState().time).toBe(17);
    expect(store.getState().playing).toBe(false);
    expect(store.getState().view).toBe('queue');
    expect(screen.getByText('已调整播放顺序 · 第 3 位')).toBeInTheDocument();
    const movedCurrent = document.querySelector('#queueList [data-track="t1"]') as HTMLElement;
    expect(movedCurrent).toHaveClass('is-playing');
    expect(movedCurrent).toHaveAttribute('aria-current', 'true');
    expect(document.querySelector('#queueList [data-track="t3"]')).not.toHaveClass('is-drop-target');

    /* 拖拽柄键盘兜底：↓ / ↑ 调位，不触发整行播放 */
    const gripOf = (id: string) =>
      document.querySelector(`#queueList [data-track="${id}"] .row__grip`) as HTMLElement;
    gripOf('t2').focus();
    await user.keyboard('{ArrowDown}');
    expect(orderIds().slice(0, 3)).toEqual(['t3', 't2', 't1']);
    expect(screen.getByText('已调整播放顺序 · 第 2 位')).toBeInTheDocument();
    expect(store.getState().view).toBe('queue');

    gripOf('t2').focus();
    await user.keyboard('{ArrowUp}');
    expect(orderIds().slice(0, 3)).toEqual(['t2', 't3', 't1']);
    expect(screen.getByText('已调整播放顺序 · 第 1 位')).toBeInTheDocument();
    expect(store.getState().view).toBe('queue');
  });

  it('supports library cards, hero, playlists, favorites rows and placeholders', async () => {
    const user = userEvent.setup();
    renderApp();
    const store = usePlayerStore;

    /* 收藏表不再由演示数据自带初始赞：这里显式点三条（走新链的 setFavorite，给了不同 now，
       favoriteKeys 按 addedAt 倒序 ⇒ 归途(t6) 排第一），断言才不靠插入顺序碰运气 */
    act(() => {
      const lib = usePlaylistStore.getState();
      lib.setFavorite('t1', true, { now: 1_700_000_000_000 });
      lib.setFavorite('t3', true, { now: 1_700_000_001_000 });
      lib.setFavorite('t6', true, { now: 1_700_000_002_000 });
    });

    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    expect(document.querySelector('#minibar')).toHaveClass('is-on');
    expect(document.querySelector('#favCount')?.textContent).toBe('3');
    const favList = document.querySelector('#favList') as HTMLElement;
    expect(within(favList).getAllByRole('button', { name: /^播放 / })).toHaveLength(3);
    expect(within(favList).queryByRole('button', { name: /从队列移除/ })).toBeNull();

    /* 收藏行点击播放并回 now */
    await user.click(within(favList).getByRole('button', { name: '播放 夜行高速' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('夜行高速');
    expect(store.getState().view).toBe('now');

    /* 收藏行键盘 Enter / Space */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    const favList2 = document.querySelector('#favList') as HTMLElement;
    const rowGui = within(favList2).getByRole('button', { name: '播放 归途' });
    rowGui.focus();
    await user.keyboard('{Enter}');
    expect(document.querySelector('#npTitle')?.textContent).toBe('归途');
    expect(store.getState().view).toBe('now');

    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    const favList3 = document.querySelector('#favList') as HTMLElement;
    const rowCloud = within(favList3).getByRole('button', { name: '播放 云海尽处' });
    rowCloud.focus();
    await user.keyboard(' ');
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(store.getState().view).toBe('now');

    /* 专辑卡：播放该专辑第一首并回 now */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(screen.getByRole('button', { name: /旷野信笺/ }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('风吹过的镇');
    expect(store.getState().view).toBe('now');

    /* 系统单卡片真的能播：收藏单的第一首 = 最近收藏的那条（favoriteKeys 按 addedAt 倒序） */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(document.querySelector('#plCards [data-pl="favorites"]') as HTMLElement);
    expect(document.querySelector('#npTitle')?.textContent).toBe('归途');
    expect(store.getState().view).toBe('now');

    /* hero 播放专辑 / 收藏专辑占位 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(screen.getByRole('button', { name: '播放专辑' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(store.getState().view).toBe('now');

    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(screen.getByRole('button', { name: '收藏专辑' }));
    expect(screen.getByText('专辑收藏为设计稿占位内容')).toBeInTheDocument();

    /* 「全部 ›」指向库内全部曲目区，不再只是占位 toast */
    const allLink = screen.getByRole('link', { name: '全部 ›' });
    expect(allLink).toHaveAttribute('href', '#sectCatalog');
    await user.click(allLink);
    expect(screen.queryByText('全部曲目页为设计稿占位内容')).toBeNull();
    expect(document.querySelector('#sectCatalog')).not.toBeNull();

    /* 歌单卡来自 playlistStore：新建一张空单，点开它应该老实说「还没曲目」而不是播占位数据 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(screen.getByRole('button', { name: '新建 ›' }));
    await user.type(screen.getByRole('textbox', { name: '新歌单名称' }), '深夜写码');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByText('已新建歌单 · 深夜写码')).toBeInTheDocument();
    expect(document.querySelector('#plCards [data-pl]')?.textContent).toContain('默认');
    const nightCard = screen.getByRole('button', { name: /深夜写码/ });
    expect(nightCard.textContent).toContain('0 首');
    await user.click(nightCard);
    expect(screen.getByText('《深夜写码》里还没有当前曲库能播的曲目')).toBeInTheDocument();
    expect(store.getState().view).toBe('library');
    /* 空名不建单：表单留在原地 */
    await user.click(screen.getByRole('button', { name: '新建 ›' }));
    await user.click(screen.getByRole('button', { name: '保存' }));
    const draftAgain = screen.getByRole('textbox', { name: '新歌单名称' });
    expect(draftAgain).toBeInTheDocument();
    expect(usePlaylistStore.getState().playlists).toHaveLength(1);
    /* Esc 关掉草稿 */
    await user.click(draftAgain);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: '新歌单名称' })).toBeNull();

    /* 取消收藏：写的是 playlistStore 的收藏表，播放器存档里不再出现 liked 字段 */
    await user.click(screen.getByRole('tab', { name: '正在播放' }));
    await user.click(screen.getByRole('button', { name: '已收藏' }));
    expect(usePlaylistStore.getState().favorites.t1).toBeUndefined();
    expect((store.getState() as unknown as Record<string, unknown>).liked).toBeUndefined();
    expect(screen.getByText('已取消收藏')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    expect(document.querySelector('#favCount')?.textContent).toBe('2');
    expect(within(document.querySelector('#favList') as HTMLElement).queryByRole('button', { name: '播放 云海尽处' })).toBeNull();
    const saved = JSON.parse(localStorage.getItem('soforge-music-design-v1') as string) as { state: Record<string, unknown> };
    expect(saved.state).not.toHaveProperty('liked');
    expect(saved.state).not.toHaveProperty('legacyLiked');
    /* 收藏落在自己的存档里：摘掉的那条真的写回去了，没有靠内存态糊过去 */
    const libSaved = JSON.parse(localStorage.getItem('soforge-music-playlists-v1') as string) as {
      state: { favorites: Record<string, unknown> };
    };
    expect(libSaved.state.favorites.t1).toBeUndefined();
    expect(Object.keys(libSaved.state.favorites)).toEqual(['t3', 't6']);
  });

  it('plays a whole album into the queue and supports catalog row play, like and queue actions', async () => {
    const user = userEvent.setup();
    renderApp();
    const store = usePlayerStore;

    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    const catalogSection = document.querySelector('#sectCatalog') as HTMLElement;
    expect(catalogSection).not.toBeNull();
    expect(document.querySelector('#catalogCount')?.textContent).toBe('8 首');
    const catalogList = document.querySelector('#catalogList') as HTMLElement;
    expect(within(catalogList).getAllByRole('button', { name: /^播放 / })).toHaveLength(8);

    /* 专辑卡：整张专辑所有曲目进入队列（不是只播单曲） */
    const recentCards = document.querySelector('#recentCards') as HTMLElement;
    expect(recentCards.querySelectorAll('[data-album]')).toHaveLength(4);
    await user.click(within(recentCards).getByRole('button', { name: /旷野信笺/ }));
    const orderIds = () => store.getState().order.map((oi) => store.getState().tracks[oi]?.id);
    expect(orderIds()).toEqual(['t5', 't6']);
    expect(store.getState().idx).toBe(0);
    expect(document.querySelector('#npTitle')?.textContent).toBe('风吹过的镇');
    expect(store.getState().view).toBe('now');
    expect(screen.getByText('播放全部 · 旷野信笺（2 首）')).toBeInTheDocument();

    /* hero 主推整张《万妖图录》 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(screen.getByRole('button', { name: '播放专辑' }));
    expect(orderIds()).toEqual(['t1', 't2']);
    expect(store.getState().idx).toBe(0);
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(screen.getByText('播放全部 · 万妖图录（2 首）')).toBeInTheDocument();

    /* 单曲：不在当前队列里的歌从目录点播会追加进队列并切过去 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    await user.click(within(document.querySelector('#catalogList') as HTMLElement).getByRole('button', { name: '播放 夜行高速' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('夜行高速');
    expect(orderIds()).toEqual(['t1', 't2', 't3']);
    expect(store.getState().idx).toBe(2);
    expect(store.getState().view).toBe('now');

    /* 单曲加入队列：首次追加到末尾，重复点击只报位置不重复入队 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    const queueFromCatalog = () =>
      within(document.querySelector('#catalogList') as HTMLElement).getByRole('button', { name: '加入队列 归途' });
    await user.click(queueFromCatalog());
    expect(orderIds()).toEqual(['t1', 't2', 't3', 't6']);
    expect(screen.getByText('已加入队列末尾 · 归途')).toBeInTheDocument();
    await user.click(queueFromCatalog());
    expect(orderIds()).toEqual(['t1', 't2', 't3', 't6']);
    expect(screen.getByText('已在队列第 4 位')).toBeInTheDocument();

    /* 单曲喜欢：目录行心形切换收藏真源、提示文案、收藏区同步，再点取消 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    const catalogNow = () => document.querySelector('#catalogList') as HTMLElement;
    await user.click(within(catalogNow()).getByRole('button', { name: '收藏 归途' }));
    expect(usePlaylistStore.getState().favorites.t6).toBeTruthy();
    expect(screen.getByText('已收藏 归途')).toBeInTheDocument();
    expect(document.querySelector('#favCount')?.textContent).toBe('1');
    expect(within(document.querySelector('#favList') as HTMLElement).getByRole('button', { name: '播放 归途' })).toBeInTheDocument();
    const unlikeBtn = within(catalogNow()).getByRole('button', { name: '取消收藏 归途' });
    expect(unlikeBtn).toHaveAttribute('aria-pressed', 'true');
    await user.click(unlikeBtn);
    expect(usePlaylistStore.getState().favorites.t6).toBeUndefined();
    expect(screen.getByText('已取消收藏')).toBeInTheDocument();
    expect(document.querySelector('#favCount')?.textContent).toBe('0');
  });

  it('seeks from the progress line while the wave row keeps only its played tint', () => {
    const store = usePlayerStore;
    renderApp();
    /* 进度线（歌词下方那根发丝线）是唯一的 seek 命中区 */
    const line = screen.getByRole('slider', { name: '播放进度' });
    expect(line).toHaveAttribute('id', 'seekLine');
    expect(line).toHaveAttribute('aria-valuemin', '0');
    expect(line).toHaveAttribute('aria-valuemax', '252');
    expect(line).toHaveAttribute('aria-valuenow', '0');
    expect(line).toHaveAttribute('aria-valuetext', '0:00 / 4:12');
    /* 音浪行不再兼做进度条：既不在可访问性树里，也不接指针 */
    const wave = document.querySelector('#wave') as HTMLElement;
    expect(wave.hasAttribute('role')).toBe(false);
    expect(wave.hasAttribute('tabindex')).toBe(false);
    expect(document.querySelector('#waveTip')).toBeNull();

    const rail = document.querySelector('.slider--seek .slider__rail') as HTMLElement;
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(rect(200, 120, 400, 1));

    /* 点轨道 25% 处 */
    fireEvent.pointerDown(line, { clientX: 300, pointerId: 1 });
    expect(store.getState().time).toBeCloseTo(63, 5);
    expect(line).toHaveAttribute('aria-valuenow', '63');
    expect(line).toHaveAttribute('aria-valuetext', '1:03 / 4:12');
    expect(document.querySelector('#seekTip')?.textContent).toBe('1:03');
    /* --p 一份数值同时喂填充宽度与滑块位置（base.css 的 .slider 基元） */
    expect(line.style.getPropertyValue('--p')).toBe('25.00%');

    /* 拖到 50% */
    fireEvent.pointerMove(line, { clientX: 400, pointerId: 1 });
    expect(store.getState().time).toBeCloseTo(126, 5);
    expect(document.querySelector('#seekTip')?.textContent).toBe('2:06');
    fireEvent.pointerUp(line, { pointerId: 1 });
    /* 抬手之后的移动只报气泡，不再 seek */
    fireEvent.pointerMove(line, { clientX: 450, pointerId: 1 });
    expect(store.getState().time).toBeCloseTo(126, 5);
    expect(document.querySelector('#seekTip')?.textContent).toBe('2:37');
    /* 指针离开轨道后气泡回到播放头（键盘步进时读的是「现在在哪」而不是上次指着哪） */
    fireEvent.pointerLeave(line);
    expect(document.querySelector('#seekTip')?.textContent).toBe('2:06');

    /* 音浪行只剩底色：已播段、头部游标与裁剪宽度仍跟着播放头走 */
    const played = document.querySelectorAll('.wave__bar.is-played').length;
    const totalBars = document.querySelectorAll('.wave__bar').length;
    expect(played).toBeGreaterThan(0);
    expect(played).toBeLessThan(totalBars);
    expect(document.querySelectorAll('.wave__bar.is-head')).toHaveLength(1);
    expect(document.querySelector('#waveClipRect')?.getAttribute('width')).toBe('500');
    expect(document.querySelector('#waveHead')?.getAttribute('cx')).toBe('500');
    /* 单线形态：播放头贴在线的采样点上，而不是钉在中轴 */
    const headCy = Number(document.querySelector('#waveHead')?.getAttribute('cy'));
    const idleD = document.querySelector('#wavePathIdle')?.getAttribute('d') ?? '';
    expect(Number.isFinite(headCy)).toBe(true);
    expect(headCy).not.toBe(50);
    expect(Math.abs(headCy - 50)).toBeLessThanOrEqual(48);
    expect(idleD.split('M').length - 1).toBe(1);
    expect(idleD).toBe(document.querySelector('#wavePathPlay')?.getAttribute('d'));

    /* 换形态不改 seek 归属：波浪线下这一行照样只是着色 */
    act(() => store.getState().setWave('line'));
    fireEvent.pointerDown(wave, { clientX: 300, pointerId: 2 });
    expect(store.getState().time).toBeCloseTo(126, 5);
    expect(store.getState().time).not.toBeCloseTo(63, 1);
    expect(document.querySelector('#waveClipRect')?.getAttribute('width')).toBe('500');

    /* 头部索引在末尾夹紧 */
    act(() => store.getState().seek(251.9));
    const headBars = document.querySelectorAll('.wave__bar.is-head');
    expect(headBars).toHaveLength(1);
    expect(document.querySelectorAll('.wave__bar')[totalBars - 1].classList.contains('is-head')).toBe(true);
  });

  it('keeps the playhead dot glued to the rendered wave-line path', () => {
    const store = usePlayerStore;
    renderApp();
    act(() => store.getState().setWave('line'));
    const d = document.querySelector('#wavePathIdle')?.getAttribute('d') ?? '';
    const segs = pathSegments(d);
    expect(segs.length).toBeGreaterThan(2);
    const samples = segs.map((s) => s.start).concat(segs[segs.length - 1].end);

    let worstShortcutError = 0;
    for (const time of [7, 33, 61, 98, 126, 173, 211, 247]) {
      act(() => store.getState().seek(time));
      const head = document.querySelector('#waveHead');
      const cx = Number(head?.getAttribute('cx'));
      const cy = Number(head?.getAttribute('cy'));
      expect(Number.isFinite(cx)).toBe(true);
      expect(Number.isFinite(cy)).toBe(true);
      const onLine = yOnPath(segs, cx);
      const [lo, hi] = yBandOnPath(segs, cx);
      /* cy 保留 1 位小数 + cx 的 0.05 容差，落在纵向带内即判定「贴线」 */
      expect(cy).toBeGreaterThanOrEqual(lo - 0.15);
      expect(cy).toBeLessThanOrEqual(hi + 0.15);
      expect(Math.abs(cy - onLine)).toBeLessThan(0.6);
      expect(Math.abs(cy - 50)).toBeLessThanOrEqual(48);
      /* 取最近采样点的旧算法本会产生的偏差：明显飘出 */
      const nearest = samples[Math.min(samples.length - 1, Math.round((cx / 1000) * (samples.length - 1)))][1];
      worstShortcutError = Math.max(worstShortcutError, Math.abs(nearest - onLine));
    }
    expect(worstShortcutError).toBeGreaterThan(1);
    /* 竖线仍独立贯穿上下，不随圆点移动 */
    const headBar = document.querySelector('#waveHeadBar');
    expect(headBar?.getAttribute('y1')).toBe('8');
    expect(headBar?.getAttribute('y2')).toBe('92');
  });

  it('toasts stack, animate out after 2s and are removed after 260ms', () => {
    vi.useFakeTimers();
    renderApp();
    const search = screen.getByRole('button', { name: '搜索曲目' });
    fireEvent.click(search);
    fireEvent.click(search);
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(document.querySelectorAll('.toast.is-out')).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelectorAll('.toast.is-out')).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(259);
    });
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelectorAll('.toast')).toHaveLength(0);
  });

  it('navigates between player and showcase via links and redirects unknown routes', async () => {
    const user = userEvent.setup();
    const view = renderApp('/unknown');
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(document.title).toBe('Soforge Music · 播放器界面设计稿');

    await user.click(screen.getByRole('button', { name: '打开外观设置' }));
    await user.click(screen.getByRole('link', { name: '打开设计规范总览板' }));
    expect(screen.getByRole('heading', { name: /界面设计规范/ })).toBeInTheDocument();
    expect(document.title).toBe('Soforge Music · 设计规范总览板');
    view.unmount();

    renderApp('/showcase');
    await user.click(screen.getByRole('link', { name: '打开可交互原型' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(document.title).toBe('Soforge Music · 播放器界面设计稿');
  });

  it('toggles photo and lyric visibility and renders empty favorites state', async () => {
    const user = userEvent.setup();
    renderApp();
    const np = document.querySelector('.np') as HTMLElement;

    const lyricToggle = screen.getByRole('button', { name: '切换歌词显示' });
    expect(lyricToggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(lyricToggle);
    expect(lyricToggle).toHaveAttribute('aria-pressed', 'false');
    expect(np).toHaveClass('np--nolyric');
    await user.click(lyricToggle);
    expect(np).not.toHaveClass('np--nolyric');

    const photoToggle = screen.getByRole('button', { name: '切换封面视觉' });
    expect(photoToggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(photoToggle);
    expect(photoToggle).toHaveAttribute('aria-pressed', 'false');
    expect(np).toHaveClass('np--photo');
    await user.click(photoToggle);
    expect(np).not.toHaveClass('np--photo');

    act(() => {
      /* 空收藏现在是真·空：播放器存档里已经没有 liked 可清了 */
      usePlaylistStore.getState().clearFavorites();
    });
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    expect(document.querySelector('#favCount')?.textContent).toBe('0');
    expect(screen.getByText('还没有收藏，按 H 收藏当前曲目')).toBeInTheDocument();
    expect(document.querySelector('#favList .empty')).toBeTruthy();
  });

  it('hidden now panel keeps DOM semantics and thin dock on non-now views', async () => {
    const user = userEvent.setup();
    renderApp();
    const viewNow = document.querySelector('#view-now') as HTMLElement;
    expect(viewNow).not.toHaveAttribute('hidden');
    expect(screen.getByRole('tab', { name: '正在播放' })).toHaveAttribute('aria-controls', 'view-now');
    expect(screen.getByRole('tab', { name: '正在播放' })).toHaveAttribute('aria-selected', 'true');
    expect(viewNow).toHaveAttribute('aria-labelledby', 'tab-now');
    expect(document.querySelector('#bitDepth')).toBeInTheDocument();
    expect(document.querySelector('#btnSearch')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '队列' }));
    expect(viewNow).toHaveAttribute('hidden');
    expect(screen.getByRole('tab', { name: '队列' })).toHaveAttribute('aria-selected', 'true');
    expect(document.querySelector('#dock')).toHaveClass('dock--slim');
    /* 队列 / 音乐库显示 minibar；点击 minibar 展开 now */
    await user.click(screen.getByRole('button', { name: '展开正在播放' }));
    expect(usePlayerStore.getState().view).toBe('now');
    expect(viewNow).not.toHaveAttribute('hidden');
    expect(document.querySelector('#minibar')).not.toHaveClass('is-on');

    /* minibar 键盘 Enter/Space */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    const minibar = screen.getByRole('button', { name: '展开正在播放' });
    minibar.focus();
    await user.keyboard('{Enter}');
    expect(usePlayerStore.getState().view).toBe('now');
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    minibar.focus();
    await user.keyboard(' ');
    expect(usePlayerStore.getState().view).toBe('now');
  });
});

/* ==========================================================================
   收藏接线：远端键、游客文案、旧存档播种
   ========================================================================== */

describe('PlayerPage · 收藏（playlistStore 唯一真源）', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlayerStore();
    usePlaylistStore.getState().resetLibrary();
    resetFavoritesBootstrap();
    clearToken();
    vi.unstubAllGlobals();
  });

  it('远端曲目被收藏后出现在音乐库的收藏列表', async () => {
    const user = userEvent.setup();
    stubFavorites(async (_url, init) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      if (method === 'POST') return apiResponse(201, { data: { id: 1234 } });
      return apiResponse(200, { data: { tracks: [] } });
    });
    setToken('listener-token');
    /* 后端真源换成远端列表：t 系列不在曲库里，收藏列表要显示的是远端那一首 */
    usePlayerStore.setState({ tracks: [remoteTrack(1), remoteTrack(2)], catalogKind: 'remote' });
    renderApp();

    await user.click(screen.getByRole('button', { name: '收藏' }));
    await act(async () => {
      await awaitPendingSync();
    });

    const key = remoteTrack(1).id;
    expect(usePlaylistStore.getState().favorites[key]).toBeTruthy();
    expect(favoritePhaseOf(usePlaylistStore.getState(), key)).toBe('synced');
    const post = favCalls.find((c) => c.method === 'POST');
    expect(post?.url).toBe(`${API_BASE}/library/favorites`);
    /* 远端行只有 source+externalId，整条 JSON 得由登记簿补出来 */
    expect(JSON.parse(String(post?.body))).toMatchObject({ source: 'audius', id: 'r1', title: '远端曲 1' });

    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    expect(document.querySelector('#favCount')?.textContent).toBe('1');
    expect(within(document.querySelector('#favList') as HTMLElement).getByRole('button', { name: '播放 远端曲 1' })).toBeInTheDocument();
  });

  it('云端收藏里当前曲库没有的那几首：说清楚「另有 N 首」而不是假装没发生', async () => {
    const user = userEvent.setup();
    stubFavorites(async () =>
      apiResponse(200, {
        data: { tracks: [{ id: 7, source: 'itunes', externalId: 'z1', title: '云端那首', artist: '某人', duration: 180 }] },
      }),
    );
    setToken('listener-token');
    renderApp();
    await act(async () => {
      await bootstrapFavorites({ force: true });
      await awaitPendingSync();
    });

    expect(usePlaylistStore.getState().favorites['itunes:z1']).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    /* 曲库里解析不出来 ⇒ 计数按能播的算，另起一行解释差额 */
    expect(document.querySelector('#favCount')?.textContent).toBe('0');
    expect(document.querySelector('#favMissing')?.textContent).toContain('另有 1 首收藏不在当前曲库');
  });

  it('游客点收藏：红心真的亮（btn--primary），文案说「仅本机」，一个请求都不发', async () => {
    const user = userEvent.setup();
    stubFavorites(async () => apiResponse(200, { data: { tracks: [] } }));
    renderApp();

    const btn = screen.getByRole('button', { name: '收藏' });
    await user.click(btn);

    expect(screen.getByRole('button', { name: '已收藏' })).toHaveClass('btn--primary');
    expect(screen.getByRole('button', { name: '已收藏' })).toHaveAttribute('aria-pressed', 'true');
    /* 本地演示曲目没有音源身份 ⇒ 文案按 key 形状说「该曲目无法同步」（不是「未登录」，那是另一格） */
    expect(document.querySelector('#favHint')?.textContent).toBe('仅本机（该曲目无法同步）');
    expect(screen.getByText('已收藏 云海尽处 · 仅本机（该曲目无法同步）')).toBeInTheDocument();
    expect(usePlaylistStore.getState().favorites.t1).toBeTruthy();
    expect(favoritesFetches()).toHaveLength(0);

    /* 再点一次取消：本机立刻摘掉，仍然不发请求 */
    await user.click(screen.getByRole('button', { name: '已收藏' }));
    expect(usePlaylistStore.getState().favorites.t1).toBeUndefined();
    expect(document.querySelector('#favHint')).toBeNull();
    expect(favoritesFetches()).toHaveLength(0);
  });

  it('游客收藏远端曲目：那一格才叫「仅本机（未登录）」，仍然零请求', async () => {
    const user = userEvent.setup();
    stubFavorites(async () => apiResponse(200, { data: { tracks: [] } }));
    usePlayerStore.setState({ tracks: [remoteTrack(4), remoteTrack(5)], catalogKind: 'remote' });
    renderApp();

    await user.click(screen.getByRole('button', { name: '收藏' }));
    const key = remoteTrack(4).id;
    expect(usePlaylistStore.getState().favorites[key]).toBeTruthy();
    expect(favoritePhaseOf(usePlaylistStore.getState(), key)).toBe('local-only');
    expect(document.querySelector('#favHint')?.textContent).toBe('仅本机（未登录）');
    await act(async () => {
      await awaitPendingSync();
    });
    expect(favoritesFetches()).toHaveLength(0);
  });

  it('旧存档的 liked 在首挂载被播种进新收藏集，且从播放器存档里抹掉', async () => {
    const user = userEvent.setup();
    stubFavorites(async () => apiResponse(200, { data: { tracks: [] } }));
    /* 模拟 wave-1 留下的存档：t3、t6 曾点赞，t1 已被取消 */
    usePlayerStore.setState({ legacyLiked: ['t3', 't6'] });

    renderApp();
    await act(async () => {
      await bootstrapFavorites({ force: true });
    });

    const lib = usePlaylistStore.getState();
    expect(Object.keys(lib.favorites).sort()).toEqual([TRACKS[2].id, TRACKS[5].id]);
    /* t1 明确取消过，不在播种名单里，也就不会被复活 */
    expect(lib.favorites.t1).toBeUndefined();
    expect(usePlayerStore.getState().legacyLiked).toEqual([]);

    /* 界面立刻吃到这份结果：心形是「已收藏」，音乐库计数变成 2 */
    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    expect(document.querySelector('#favCount')?.textContent).toBe('2');

    /* 落盘的存档里已经没有 liked 了 */
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as { state: Record<string, unknown> };
    expect(saved.state).not.toHaveProperty('liked');
    /* 再走一遍引导也不会二次播种 */
    expect(await bootstrapFavorites({ force: true })).toMatchObject({ seeded: [] });
  });

  it('有票时旧播种的远端键会被 promote 并补传，掉票后退回本机而不丢收藏', async () => {
    const user = userEvent.setup();
    const key = remoteTrack(3).id;
    usePlayerStore.setState({ tracks: [remoteTrack(3)], legacyLiked: [key] });
    setToken('listener-token');
    stubFavorites(async (_url, init) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      if (method === 'POST') return apiResponse(201, { data: { id: 55 } });
      return apiResponse(200, { data: { tracks: [] } });
    });

    renderApp();
    await act(async () => {
      await bootstrapFavorites({ force: true });
      await awaitPendingSync();
    });

    expect(favoritePhaseOf(usePlaylistStore.getState(), key)).toBe('synced');
    expect(favCalls.some((c) => c.method === 'POST')).toBe(true);

    /* 票被后端收回去：下一次对齐拿到 401，只降级，不清空 */
    stubFavorites(async () => apiResponse(401, { error: '需要登录', code: 'unauthenticated' }));
    await act(async () => {
      await bootstrapFavorites({ force: true });
    });
    expect(usePlaylistStore.getState().auth).toBe('guest');
    expect(usePlaylistStore.getState().favorites[key]).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: '音乐库' }));
    expect(document.querySelector('#favCount')?.textContent).toBe('1');
  });
});

describe('PlayerPage · 默认背景与空态版式', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlayerStore();
    usePlaylistStore.getState().resetLibrary();
    resetFavoritesBootstrap();
    clearToken();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
    /* 曲库请求一律回空表：断言的是「这一屏没内容时长什么样」，不给网络结果掺话 */
    stubFavorites(async () => apiResponse(200, { data: { tracks: [] } }));
  });

  const activeArt = (): string =>
    (document.querySelector('.stage__art.is-on, .stage__art2.is-on') as HTMLElement | null)?.style.backgroundImage ?? '';

  it('没有当前曲目：背景用默认那张氛围底，不是空场', () => {
    act(() => resetPlayerStore({ seed: false }));
    renderApp();
    expect(activeArt()).toContain('default-bg.png');
  });

  it('本地曲目没有封面：背景同样落回默认图', () => {
    renderApp();
    /* 夹具是本地曲目：albumFaceOf 对非远端一律不给 art（不许借别人的封面） */
    expect(usePlayerStore.getState().tracks.length).toBeGreaterThan(0);
    expect(activeArt()).toContain('default-bg.png');
  });

  it('远端曲目带封面：背景用那张封面，默认图只顶缺位', () => {
    act(() => {
      const remote = remoteTrack(0);
      const store = usePlayerStore.getState();
      store.setTracks([remote], 'remote');
      store.playTrack(remote);
    });
    renderApp();
    expect(activeArt()).toContain('https://cdn.example/r0.jpg');
    expect(activeArt()).not.toContain('default-bg.png');
  });

  it('空态保留完整版式：槽位一个不少，填的都是诚实文案', () => {
    act(() => resetPlayerStore({ seed: false }));
    renderApp();
    expect(document.querySelector('#npTitle')?.textContent).toBe('没有正在播放的曲目');
    expect(document.querySelector('#npIndex')?.textContent?.trim()).toBe('00 / 00');
    expect(document.querySelector('#specCodec')?.textContent).toBe('规格未加载');
    expect(document.querySelector('#specRate')?.textContent).toBe('—');
    expect(document.querySelector('#npTags')?.textContent).toBe('未加载');
    expect(document.querySelector('#npPlays')?.textContent).toBe('未选择曲目');
    /* 艺人 / 专辑那两枚链接不给：点了什么也没有，那是假入口 */
    expect(document.querySelector('#npArtist')).toBeNull();
    expect(document.querySelector('#npAlbum')).toBeNull();
    expect(document.querySelector('.np__artist')?.textContent).toBe('曲库加载后选择一首歌开始播放');
    expect(document.querySelector('#lyPreview')?.textContent).toContain('曲库加载后选择一首歌查看歌词');
    /* 动作按钮在场但禁用：版式不减，也不给一条会失败的承诺 */
    for (const id of ['btnLike', 'btnDownload', 'btnShare']) {
      expect(document.querySelector('#' + id)).not.toBeNull();
      expect(document.querySelector('#' + id)).toBeDisabled();
    }
    /* 音浪行也留着（等高平带，见 WaveProgress.test），不塌成空白 */
    expect(document.querySelectorAll('.wave__bar').length).toBeGreaterThan(0);
  });

  it('空态不再走另一套居中布局：`.np` 的两大块与进度线都在', () => {
    act(() => resetPlayerStore({ seed: false }));
    renderApp();
    expect(document.querySelector('.np .disc-wrap')).not.toBeNull();
    expect(document.querySelector('.np .lyric-preview')).not.toBeNull();
    expect(document.querySelector('#disc')).not.toBeNull();
    expect(document.querySelector('#seekLine, .np__seek')).not.toBeNull();
    expect(document.querySelector('.np--empty')).toBeNull();
  });
});
