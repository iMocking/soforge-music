import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp, resetPlayerStore } from './test/utils';
import { AUDIO_ELEMENT_ID, audioEngine } from './lib/audioEngine';
import { resetAudioLevels } from './hooks/useAudioLevels';
import { usePlayerClock } from './hooks/usePlayerClock';
import { usePlayerStore } from './store/playerStore';

/**
 * 根布局的声音契约：出口、时钟、提示条宿主都在 App 上，路由只换 <Outlet /> 里的内容。
 * 资产仍是本地生成物，单测不赌它是否存在 ⇒ 与 usePlayerClock.test 一样把契约 mock 掉。
 */
const stub = vi.hoisted(() => {
  const peaks = Array.from({ length: 80 }, (_, i) => 0.1 + ((i * 7) % 11) / 12);
  const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);
  const envelope = {
    id: 't1',
    dur: 20,
    fps: 4,
    peaks,
    beats,
    bpm: 120,
    sections: [{ t: 0, label: 'intro', energy: 0.4 }],
  };
  return {
    peaks,
    envelope,
    audioAssetsAvailable: () => true,
    audioSrcOf: (id: string) => `/audio/${id}.mp3`,
    envelopeOf: (id: string) => ({ ...envelope, id }),
    peaksOf: () => peaks,
    loadAudioAssets: () => Promise.resolve(),
    onTrackAudioReady: (id: string, cb: (src: string, env: unknown) => void) => {
      cb(`/audio/${id}.mp3`, { ...envelope, id });
      return () => {};
    },
  };
});

vi.mock('./lib/audioAssets', () => stub);

/**
 * rAF 替身按 handle 记账：`cancelAnimationFrame` 必须真的摘掉那一帧，
 * 否则「已被清理的循环」还会被 pump 唤醒，测不出时钟随组件卸载而停摆。
 */
const frames = new Map<number, FrameRequestCallback>();
let frameSeq = 0;

function pump(ts: number) {
  const batch = [...frames.values()];
  frames.clear();
  act(() => {
    for (const cb of batch) cb(ts);
  });
}

function audioEl(): HTMLAudioElement {
  const el = document.getElementById(AUDIO_ELEMENT_ID);
  if (!(el instanceof HTMLAudioElement)) throw new Error('#soAudio 未挂载');
  return el;
}

/** navigate 是异步的：不 await 就会把上一次跳转的尾巴拖进下一条用例（渲染半途被 unmount） */
async function navigate(router: ReturnType<typeof renderApp>['router'], to: string) {
  await act(async () => {
    await router.navigate(to);
  });
}

const root = document.documentElement;

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  audioEngine.resetEngine();
  resetAudioLevels();
  frames.clear();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const handle = ++frameSeq;
    frames.set(handle, cb);
    return handle;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((handle) => {
    frames.delete(handle);
  });
});

describe('App · 全局声音出口', () => {
  it('切到规范板不停播，时钟照旧跟着元素走', async () => {
    const { router } = renderApp('/');
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    expect(el.paused).toBe(false);
    const src = el.getAttribute('src');

    await navigate(router, '/showcase');

    /* 页面换了，元素却没被摘：既没暂停也没重新装载 */
    expect(screen.getByRole('heading', { name: /界面设计规范/ })).toBeInTheDocument();
    expect(el.paused).toBe(false);
    expect(el.getAttribute('src')).toBe(src);
    expect(usePlayerStore.getState().playing).toBe(true);

    /* rAF 还在跑：进度口径来自元素 currentTime，切页面不许断档 */
    window.__soMedia.state(el).currentTime = 33;
    pump(1000);
    expect(usePlayerStore.getState().time).toBeCloseTo(33, 5);

    await navigate(router, '/');
    expect(usePlayerStore.getState().time).toBeCloseTo(33, 5);
    expect(audioEngine.getState()).toBe('ready');
  });

  it('在规范板上听完一首照样换下一首（元素事件也归根布局）', async () => {
    const { router } = renderApp('/');
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    await navigate(router, '/showcase');
    act(() => {
      window.__soMedia.state(el).currentTime = 200;
      window.__soMedia.emit(el, 'ended');
    });

    expect(usePlayerStore.getState().idx).toBe(1);
    expect(el.getAttribute('src')).toBe('/audio/t2.mp3');
  });

  it('自动播放被拦：不在播放器页也提示得出来', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() =>
      Promise.reject(new DOMException('not allowed', 'NotAllowedError')),
    );

    renderApp('/showcase');

    await waitFor(() => expect(usePlayerStore.getState().playing).toBe(false));
    expect(root.dataset.audio).toBe('blocked');
    expect(screen.getByText('浏览器拦住了自动播放 · 点一下播放键即可出声')).toBeInTheDocument();
    /* 宿主只有一份：根布局渲染一遍，播放器页不再自带 </Toasts> */
    expect(document.querySelectorAll('#toastWrap')).toHaveLength(1);
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
  });

  it('时钟脱离根布局单独挂载/卸载也不掐全局声音', async () => {
    renderApp('/');
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    expect(el.paused).toBe(false);

    /* 再来一个时钟实例（未来的页面若误挂）：它卸载时只该摘自己的监听 */
    const extra = renderHook(() => usePlayerClock());
    act(() => window.__soMedia.emit(el, 'play'));
    extra.unmount();

    expect(el.paused).toBe(false);
    expect(usePlayerStore.getState().playing).toBe(true);
  });

  it('唯一的停播来源是 store.playing，与当前路由无关', async () => {
    const { router } = renderApp('/');
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    await navigate(router, '/showcase');
    act(() => usePlayerStore.getState().setPlaying(false));
    expect(el.paused).toBe(true);
    expect(usePlayerStore.getState().playing).toBe(false);

    /* 回到播放器页继续：停过之后照样能再起来，元素没被换掉 */
    act(() => usePlayerStore.getState().setPlaying(true));
    await waitFor(() => expect(el.paused).toBe(false));
    expect(el.getAttribute('src')).toBe('/audio/t1.mp3');
  });
});
