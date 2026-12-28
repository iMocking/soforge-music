import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp, resetPlayerStore } from '../test/utils';
import { TRACKS } from '../test/fixtures';
import { AUDIO_ELEMENT_ID, audioEngine } from '../lib/audioEngine';
import { toLocalTrack } from '../lib/trackBridge';
import { resetAudioLevels } from './useAudioLevels';
import { PLAY_TICK_MS, playKeyOf } from './usePlayerClock';
import { usePlaylistStore } from '../store/playlistStore';
import { usePlayerStore } from '../store/playerStore';

/**
 * 阶段 1 的资产是本地生成物，单测不能依赖它是否已生成 ⇒ 直接把契约 mock 掉：
 * audioSrcOf / envelopeOf / peaksOf / onTrackAudioReady 的形状与 docs 一致
 * （peaks 长 = round(dur*fps)，envelope 可能是内联对象）。
 */
const stub = vi.hoisted(() => {
  const peaks = Array.from({ length: 80 }, (_, i) => 0.1 + ((i * 7) % 11) / 12);
  const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);
  const api = {
    withAssets: true,
    peaks,
    beats,
    envelope: {
      id: 't1',
      dur: 20,
      fps: 4,
      peaks,
      beats,
      bpm: 120,
      sections: [{ t: 0, label: 'intro', energy: 0.4 }],
    },
    audioAssetsAvailable: () => api.withAssets,
    /* late=true 模拟懒加载的 data/audio.ts 还没解析完：表里什么都查不到 */
    late: false,
    waiters: [] as Array<{ id: string; cb: (src: string, env: unknown) => void }>,
    audioSrcOf: (id: string) => (api.withAssets && !api.late ? `/audio/${id}.mp3` : undefined),
    envelopeOf: (id: string) =>
      api.withAssets && !api.late ? { ...api.envelope, id } : undefined,
    /* 与真实契约同形：peaksOf 就是包络里的 peaks */
    peaksOf: (id: string) => api.envelopeOf(id)?.peaks,
    loadAudioAssets: () => Promise.resolve(),
    /** src 已在表里 → 同步回调；还在懒加载 → 挂起等 flushLate */
    onTrackAudioReady: (id: string, cb: (src: string, env: unknown) => void) => {
      const src = api.audioSrcOf(id);
      if (src) {
        cb(src, api.envelopeOf(id));
        return () => {};
      }
      if (!api.withAssets) return () => {};
      const waiter = { id, cb };
      api.waiters.push(waiter);
      return () => {
        const i = api.waiters.indexOf(waiter);
        if (i >= 0) api.waiters.splice(i, 1);
      };
    },
    /** 资产解析完成：所有挂起的装载请求各回调一次 */
    flushLate: () => {
      api.late = false;
      const list = api.waiters.splice(0, api.waiters.length);
      for (const w of list) {
        const src = api.audioSrcOf(w.id);
        if (src) w.cb(src, api.envelopeOf(w.id));
      }
    },
  };
  return api;
});

vi.mock('../lib/audioAssets', () => stub);

let frames: FrameRequestCallback[] = [];

function installRaf() {
  frames = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
}

/** setup.ts 的 rAF 桩只登记不推进：这里手动跑一帧 */
function pump(ts: number) {
  const batch = frames.splice(0, frames.length);
  act(() => {
    for (const cb of batch) cb(ts);
  });
}

function audioEl(): HTMLAudioElement {
  const el = document.getElementById(AUDIO_ELEMENT_ID);
  if (!(el instanceof HTMLAudioElement)) throw new Error('#soAudio 未挂载');
  return el;
}

const root = document.documentElement;

/**
 * 与 `lib/audioEngine.ts` 里同名的私有常量保持一致：seek 写入元素 currentTime 的最小间隔。
 * 产品侧没导出它（也不该为测试导出），所以这里镜像一份，并在节流用例里当「窗口宽度」用。
 */
const SEEK_WINDOW_MS = 100;

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  audioEngine.resetEngine();
  resetAudioLevels();
  stub.withAssets = true;
  stub.late = false;
  stub.waiters.length = 0;
  installRaf();
});

afterEach(() => {
  audioEngine.resetEngine();
  root.style.removeProperty('--lvl-rms');
  root.style.removeProperty('--lvl-beat');
});

describe('usePlayerClock · 音频驱动', () => {
  it('#soAudio 挂在根布局上，preload/aria 齐全', () => {
    renderApp();
    const el = audioEl();
    expect(el.getAttribute('preload')).toBe('auto');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.tabIndex).toBe(-1);
    /*
     * CORS 必须在第一次 load() 之前定下来：远端取流若不在 CORS 模式下取，
     * createMediaElementSource 出来的就是静音流（进度照走、电平全 0）。
     * 声明在 JSX 上，元素一存在就带着它。
     */
    expect(el.getAttribute('crossorigin')).toBe('anonymous');
  });

  it('装载音源并接上图：currentTime 直接写进 store，而不是累加 dt', async () => {
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    expect(el.getAttribute('src')).toBe('/audio/t1.mp3');
    /* 真实播放链路必须把声音接到 destination */
    expect(window.__soMedia.graphLog.some(([, to]) => to === 'destination')).toBe(true);
    expect(window.__soMedia.mediaSourceCalls).toEqual([`source:${AUDIO_ELEMENT_ID}`]);

    window.__soMedia.state(el).currentTime = 7.5;
    window.__soMedia.state(el).duration = 214.5;
    pump(1000);

    expect(usePlayerStore.getState().time).toBeCloseTo(7.5, 5);

    /* 元素没走，store 就不该自己走：证明不是 rAF 累加 */
    pump(1100);
    pump(1200);
    expect(usePlayerStore.getState().time).toBeCloseTo(7.5, 5);

    window.__soMedia.state(el).currentTime = 9;
    pump(1300);
    expect(usePlayerStore.getState().time).toBeCloseTo(9, 5);
  });

  it('realDur 接管进度口径：aria-valuemax、剩余时间都用真实时长', async () => {
    renderApp();
    const el = audioEl();
    window.__soMedia.state(el).duration = 214.5;
    act(() => window.__soMedia.emit(el, 'durationchange'));
    await waitFor(() => expect(usePlayerStore.getState().realDur).toBe(214.5));

    const wave = screen.getByRole('slider', { name: '播放进度' });
    expect(wave).toHaveAttribute('aria-valuemax', '214.5');
    expect(wave).toHaveAttribute('aria-valuetext', '0:00 / 3:34');
    expect(document.querySelector('#tRem')?.textContent).toBe('-3:34');

    /* 未知时长回落 track.dur（252） */
    act(() => {
      window.__soMedia.state(el).duration = NaN;
      usePlayerStore.getState().setRealDur(0);
    });
    expect(screen.getByRole('slider', { name: '播放进度' })).toHaveAttribute('aria-valuemax', '252');
  });

  it('ended → next(true)：列表循环走下一首，单曲循环原地重来', async () => {
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    act(() => {
      window.__soMedia.state(el).currentTime = 120;
      usePlayerStore.getState().setTime(120);
      window.__soMedia.emit(el, 'ended');
    });

    expect(usePlayerStore.getState().idx).toBe(1);
    expect(usePlayerStore.getState().time).toBe(0);
    expect(usePlayerStore.getState().playing).toBe(true);
    /* 换曲：新 src 装载，上一首的 214.5 不残留，新曲时长先由包络 dur 顶上（metadata 到了再覆盖） */
    expect(el.getAttribute('src')).toBe('/audio/t2.mp3');
    expect(usePlayerStore.getState().realDur).toBe(20);

    /* 单曲循环：ended 不换曲 */
    act(() => {
      for (let i = 0; i < 3 && usePlayerStore.getState().repeat !== 'one'; i++) {
        usePlayerStore.getState().cycleRepeat();
      }
    });
    expect(usePlayerStore.getState().repeat).toBe('one');
    act(() => {
      window.__soMedia.state(el).currentTime = 200;
      usePlayerStore.getState().setTime(200);
      window.__soMedia.emit(el, 'ended');
    });
    expect(usePlayerStore.getState().idx).toBe(1);
    expect(usePlayerStore.getState().time).toBe(0);
    expect(usePlayerStore.getState().playing).toBe(true);
  });

  /**
   * 真实 Chrome 的曲尾序列是：`paused=true` + `ended=true`，先发 `pause` 再发 `ended`。
   * 这里把元素摆成那个样子，才能复现「界面显示在播、元素却停在 paused」的空窗。
   */
  function parkAtTrackEnd(el: HTMLAudioElement, dur: number) {
    const st = window.__soMedia.state(el);
    st.duration = dur;
    st.currentTime = dur;
    st.paused = true;
    usePlayerStore.getState().setTime(dur);
    usePlayerStore.getState().setRealDur(dur);
    window.__soMedia.emit(el, 'pause');
  }

  /** 元素 play() 计数（保持桩语义：真的把 paused 翻回 false） */
  function spyPlay() {
    return vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function play(
      this: HTMLMediaElement,
    ) {
      window.__soMedia.state(this).paused = false;
      return Promise.resolve();
    });
  }

  it('单曲循环到曲尾：原地从头继续播，不会停在「界面在播却没声音」', async () => {
    const playSpy = spyPlay();
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    act(() => usePlayerStore.setState({ repeat: 'one' }));
    const idxBefore = usePlayerStore.getState().idx;
    const epochBefore = usePlayerStore.getState().trackEpoch;
    const srcBefore = el.getAttribute('src');
    const playsBefore = playSpy.mock.calls.length;

    act(() => {
      parkAtTrackEnd(el, 200);
      window.__soMedia.emit(el, 'ended');
    });

    /* 界面口径：同一首、0:00、仍在播 */
    expect(usePlayerStore.getState().idx).toBe(idxBefore);
    expect(usePlayerStore.getState().time).toBe(0);
    expect(usePlayerStore.getState().playing).toBe(true);
    /* 原地重来不是重新装载：epoch 不动、src 不动、真实时长不塌回包络值（封面/波形/歌词不重刷） */
    expect(usePlayerStore.getState().trackEpoch).toBe(epochBefore);
    expect(el.getAttribute('src')).toBe(srcBefore);
    expect(usePlayerStore.getState().realDur).toBe(200);
    /* 关键：被 ended 暂停的元素必须被重新推起来，进度从 0 走 */
    await waitFor(() => expect(el.paused).toBe(false));
    expect(playSpy.mock.calls.length).toBeGreaterThan(playsBefore);
    expect(el.currentTime).toBe(0);
  });

  it('列表循环到队尾回第一首：换曲后照样续播', async () => {
    const playSpy = spyPlay();
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    act(() => usePlayerStore.getState().playTrackById(TRACKS[7].id));
    await waitFor(() => expect(el.getAttribute('src')).toBe(`/audio/${TRACKS[7].id}.mp3`));
    act(() => usePlayerStore.setState({ repeat: 'all' }));
    const playsBefore = playSpy.mock.calls.length;

    act(() => {
      parkAtTrackEnd(el, 240);
      window.__soMedia.emit(el, 'ended');
    });

    expect(usePlayerStore.getState().idx).toBe(0);
    expect(usePlayerStore.getState().playing).toBe(true);
    expect(el.getAttribute('src')).toBe('/audio/t1.mp3');
    await waitFor(() => expect(el.paused).toBe(false));
    expect(playSpy.mock.calls.length).toBeGreaterThan(playsBefore);
  });

  it('不循环到队尾：真的停下，不擅自重新起播', async () => {
    const playSpy = spyPlay();
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    /* 站在队列尾部，才谈得上「到队尾该停」 */
    act(() => usePlayerStore.getState().playTrackById(TRACKS[7].id));
    await waitFor(() => expect(el.getAttribute('src')).toBe(`/audio/${TRACKS[7].id}.mp3`));
    act(() => usePlayerStore.setState({ repeat: 'off' }));
    const playsBefore = playSpy.mock.calls.length;

    act(() => {
      parkAtTrackEnd(el, 240);
      window.__soMedia.emit(el, 'ended');
    });

    expect(usePlayerStore.getState().idx).toBe(7);
    expect(usePlayerStore.getState().playing).toBe(false);
    /* 归零待命，但元素保持暂停：下一次按播放键从头播 */
    await waitFor(() => expect(el.currentTime).toBe(0));
    expect(el.paused).toBe(true);
    expect(playSpy.mock.calls.length).toBe(playsBefore);
  });

  it('trackEpoch 变化 → 装载新 src；seekNonce 变化 → 写入 currentTime', async () => {
    renderApp();
    const el = audioEl();
    /*
     * App 挂载自己打过一次 loadCatalog()：它在一个不受 act 管的 promise 上结算，那帧渲染会把上一帧
     * 排队的被动 effect（装载 = node.load()，桩里等于把 currentTime 归零）挤到断言中途落地。先把它
     * 放干，让下面的按键独占元素写入——实测：不放干时元素会在 await 之后被迟到地写成 0。
     */
    await act(async () => {
      await usePlayerStore.getState().loadCatalog();
    });
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    act(() => usePlayerStore.getState().next(false));
    expect(el.getAttribute('src')).toBe('/audio/t2.mp3');

    const wave = screen.getByRole('slider', { name: '播放进度' });
    fireEvent.keyDown(wave, { key: 'ArrowRight' });
    expect(usePlayerStore.getState().time).toBeCloseTo(5, 5);
    /* 元素写入是节流的（≤10 次/秒），但窗口末尾一定补写最后一次目标值 */
    await waitFor(() => expect(el.currentTime).toBeCloseTo(5, 5));

    /*
     * 「这次按键不该写元素」用墙钟证不出来：上面那个 await 真正 resolve 的时刻可能比那次写入晚
     * 100ms 以上（CPU 打满时 waitFor 只是刚好轮询到），于是第二次按键落进 audioEngine.seek 的
     * 「elapsed ≥ SEEK_MIN_INTERVAL_MS → 立即写」分支，断言就成了概率事件。
     * 这里只冻结 Date（计时调度仍走真实实现），两个前提就都成了算术事实、与主机负载无关：
     *   now 拨到窗外 ⇒ 本块第一次 seek 必然「出窗 → 立即写」；
     *   两次按键之间假时钟一步没走 ⇒ 第二次相对上次的 elapsed 恒为 0 ⇒ 节流是唯一路径。
     */
    vi.useFakeTimers({ now: Date.now() + SEEK_WINDOW_MS * 2, toFake: ['Date'] });

    fireEvent.keyDown(wave, { key: 'ArrowRight' });
    expect(usePlayerStore.getState().time).toBeCloseTo(10, 5);

    /* 同一瞬间再来一下：UI 立刻跟到 15s，元素却没跟——被压掉的正是「写入元素」这一步 */
    fireEvent.keyDown(wave, { key: 'ArrowRight' });
    expect(usePlayerStore.getState().time).toBeCloseTo(15, 5);
    expect(el.currentTime).not.toBeCloseTo(15, 5);
    /* 刻意不把元素钉在 10：滞后的装载 effect 有权把它归零，钉死等于再换一个墙钟假设 */

    vi.useRealTimers();
    /* trailing 补写是节流的可观测承诺：窗口到点，落的是**最后一次**目标值，而不是被压掉的 10 */
    await waitFor(() => expect(el.currentTime).toBeCloseTo(15, 5));
  });

  it('音量与静音以 audioEl 为唯一真源', async () => {
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    expect(el.volume).toBeCloseTo(0.72, 5);
    expect(el.muted).toBe(false);

    act(() => usePlayerStore.getState().setVolume(40));
    expect(el.volume).toBeCloseTo(0.4, 5);

    act(() => usePlayerStore.getState().toggleMute());
    expect(el.muted).toBe(true);

    act(() => usePlayerStore.getState().setVolume(0));
    expect(el.volume).toBe(0);
    expect(el.muted).toBe(true);
  });

  it('play() 被自动播放策略拦截 → playing 诚实回到 false、dataset.audio=blocked、给一次提示', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() =>
      Promise.reject(new DOMException('not allowed', 'NotAllowedError')),
    );

    renderApp();
    await waitFor(() => expect(usePlayerStore.getState().playing).toBe(false));

    expect(audioEngine.getState()).toBe('blocked');
    expect(root.dataset.audio).toBe('blocked');
    expect(screen.getByText('浏览器拦住了自动播放 · 点一下播放键即可出声')).toBeInTheDocument();
    /* 界面不能显示「正在播放」 */
    expect(document.querySelector('#btnPlay')?.className).not.toContain('is-playing');
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
  });

  it('暂停时不再请求播放，元素回到 paused', async () => {
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    expect(el.paused).toBe(false);

    act(() => usePlayerStore.getState().setPlaying(false));
    expect(el.paused).toBe(true);
  });

  it('没有音源资产时回落到 advance 模拟时钟，界面照常可评审', async () => {
    stub.withAssets = false;
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('unsupported'));
    expect(el.getAttribute('src')).toBeNull();
    /* 没音源就别去建图、也别把界面标成被拦截 */
    expect(window.__soMedia.mediaSourceCalls).toHaveLength(0);
    expect(usePlayerStore.getState().playing).toBe(true);

    pump(1000);
    pump(1016);
    pump(1032);
    expect(usePlayerStore.getState().time).toBeGreaterThan(0);
    expect(usePlayerStore.getState().time).toBeCloseTo(0.032, 3);
  });

  it('音源晚到（audio.ts 还在懒加载）：兜底时钟先走，src 到位后接上真时钟继续播', async () => {
    stub.late = true;
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('unsupported'));
    /* 没有音源 → 界面走的是 advance(dt)，元素上一个 src 都没有 */
    pump(1000);
    pump(1100);
    const walked = usePlayerStore.getState().time;
    expect(walked).toBeGreaterThan(0);
    expect(el.getAttribute('src')).toBeNull();

    act(() => stub.flushLate());
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    expect(el.getAttribute('src')).toBe('/audio/t1.mp3');
    /* 补装时把已走过的进度接上，进度条不许倒回 0 */
    expect(el.currentTime).toBeCloseTo(walked, 4);
    expect(usePlayerStore.getState().time).toBeGreaterThanOrEqual(walked);

    /* 之后每帧跟元素走，不再累加 dt */
    window.__soMedia.state(el).currentTime = 42;
    pump(2000);
    expect(usePlayerStore.getState().time).toBeCloseTo(42, 5);
  });

  it('电平每帧写成 --lvl-* CSS 变量，不做 setState', async () => {
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    window.__soMedia.state(el).currentTime = 3;

    pump(1000);
    const rms = root.style.getPropertyValue('--lvl-rms');
    const beat = root.style.getPropertyValue('--lvl-beat');
    expect(rms).not.toBe('');
    expect(Number(rms)).toBeGreaterThanOrEqual(0);
    expect(Number(rms)).toBeLessThanOrEqual(1);
    expect(Number(beat)).toBeGreaterThanOrEqual(0);
    expect(Number(beat)).toBeLessThanOrEqual(1);
  });
});

/* ==========================================================================
   播放计数接线（常听榜的唯一来源）
   —— reason 写错的代价是「退化成 5s 硬闸」或「整圈永远判不满」，所以每条落点都断言，
      并且用「按秒传 durationMs 就一定会失败」的年龄去卡门槛，单位错不了。
   ========================================================================== */

interface PlayCall {
  key: string;
  atMs: number;
  reason: string;
  durationMs?: number;
}

describe('usePlayerClock · 播放计数', () => {
  /** 包一层 registerPlay：既记录真实调用序列，又保留 store 的判定 */
  let calls: PlayCall[] = [];
  let restore: (() => void) | null = null;

  function instrumentPlays() {
    calls = [];
    const original = usePlaylistStore.getState().registerPlay;
    usePlaylistStore.setState({
      registerPlay: (key, atMs, opts) => {
        calls.push({
          key,
          atMs: atMs ?? Date.now(),
          reason: opts?.reason ?? 'start',
          durationMs: opts?.durationMs,
        });
        return original(key, atMs, opts);
      },
    });
    restore = () => usePlaylistStore.setState({ registerPlay: original });
    return calls;
  }

  /** 把会话摆成「ageMs 之前开的听」：硬闸 5s、整圈门槛 0.9×时长，两个闸口都能用它定点测试 */
  function seedSession(key: string, ageMs: number) {
    const at = Date.now() - ageMs;
    /* 每个调用方都已 renderApp：LibraryView 订阅着 playlistStore，裸 setState 走的是
       「非 act 的 store 更新」路径，React 每跳一次就骂一句 not wrapped in act */
    act(() => {
      usePlaylistStore.setState({
        playSession: { key, startedAt: at, lastCountedAt: at, lastSeenAt: at },
      });
    });
  }

  function countOf(key: string) {
    return usePlaylistStore.getState().playStats[key]?.count ?? 0;
  }

  const lastCall = () => calls[calls.length - 1];
  /**
   * 同一次提交里装载/重播 effect 与 seek effect 会先后各发一次（`next()`/`playTrackById()` 都顺手
   * bump 了 seekNonce），所以断言「这一步发了什么 reason」要看动作之后的那一段，不能只看最后一发。
   */
  function sinceMark(mark: number, reason: string): PlayCall[] {
    return calls.slice(mark).filter((c) => c.reason === reason);
  }

  beforeEach(() => {
    restore = null;
    calls = [];
    /* 榜单存档独立于播放器存档：不一起清，跨用例的 count 会把断言变成瞎猜 */
    usePlaylistStore.getState().resetLibrary();
  });

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('计费键：本地演示曲目用裸 id，远端曲目用 source:id', () => {
    const local = TRACKS[0];
    expect(local.id).toBe('t1');
    expect(playKeyOf(local)).toBe('t1');
    const remote = toLocalTrack({
      source: 'audius',
      id: '9OrQaKk',
      title: '夜航',
      artist: '山风团',
      album: '夜色航线',
      duration: 187,
      previewOnly: false,
      lossless: false,
    });
    expect(playKeyOf(remote)).toBe('audius:9OrQaKk');
    expect(playKeyOf(undefined)).toBe('');
  });

  it('装载即记 start（毫秒时长），换曲给下一首开新会话', () => {
    const list = instrumentPlays();
    renderApp();

    const starts = list.filter((c) => c.reason === 'start');
    expect(starts.length).toBeGreaterThan(0);
    expect(starts[0].key).toBe('t1');
    /* 单位断言：playDurationOf 回的是秒，进 store 前必须乘 1000 */
    expect(starts[0].durationMs).toBe(Math.round(TRACKS[0].dur * 1000));
    /* 本地 8 首一样上榜：常听榜的键就是裸 id */
    expect(countOf('t1')).toBe(1);
    expect(usePlaylistStore.getState().playSession?.key).toBe('t1');

    /* 同一首在 5s 硬闸内的重复 start（StrictMode 重挂载、重复渲染）不该再计一次 */
    act(() => usePlayerStore.getState().playTrackById('t1'));
    expect(countOf('t1')).toBe(1);

    const beforeNext = calls.length;
    act(() => usePlayerStore.getState().next(false));
    expect(sinceMark(beforeNext, 'start')).toHaveLength(1);
    expect(sinceMark(beforeNext, 'start')[0].key).toBe('t2');
    expect(countOf('t2')).toBe(1);
    /* 换 key 即新会话：上一首的会话不会被续写 */
    expect(usePlaylistStore.getState().playSession?.key).toBe('t2');
  });

  it('同一首从头重开：整圈没听满不计，听满了才计（durationMs 单位错就两半都翻车）', () => {
    instrumentPlays();
    renderApp();
    const t1 = TRACKS[0];
    const base = countOf(t1.id);

    /* 30s：早已越过 5s 硬闸，但离 0.9×252s=226.8s 的整圈门槛还远 ⇒ 不该计。
       若 durationMs 被按秒传进去，门槛会塌成 5s 下限，这一条立刻变红。 */
    seedSession(t1.id, 30_000);
    const mark30 = calls.length;
    act(() => usePlayerStore.getState().playTrackById(t1.id));
    expect(sinceMark(mark30, 'start')).toHaveLength(1);
    expect(countOf(t1.id)).toBe(base);

    /* 240s：真的又听完一圈 ⇒ 计一次 */
    seedSession(t1.id, 240_000);
    act(() => usePlayerStore.getState().playTrackById(t1.id));
    expect(countOf(t1.id)).toBe(base + 1);
  });

  it('单曲循环整圈重播记 loop：要计数，且连续两次 ended 不会重复上榜', async () => {
    instrumentPlays();
    renderApp();
    const el = audioEl();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    act(() => usePlayerStore.setState({ repeat: 'one' }));
    const t1 = TRACKS[0];
    seedSession(t1.id, 300_000);
    const base = countOf(t1.id);

    const markEnded = calls.length;
    act(() => {
      /* 曲尾：时长口径 200s ⇒ 整圈门槛 180s，300s 的会话已听满 */
      usePlayerStore.getState().setRealDur(200);
      usePlayerStore.getState().setTime(200);
      window.__soMedia.emit(el, 'ended');
    });

    expect(sinceMark(markEnded, 'loop')).toHaveLength(1);
    expect(countOf(t1.id)).toBe(base + 1);

    /* 立刻再 ended 一次（同一秒内的原地重来）：硬闸必须挡住，否则常听榜会自己吹起来 */
    const markAgain = calls.length;
    act(() => {
      usePlayerStore.getState().setTime(200);
      window.__soMedia.emit(el, 'ended');
    });
    expect(sinceMark(markAgain, 'loop')).toHaveLength(1);
    expect(countOf(t1.id)).toBe(base + 1);
  });

  it('兜底时钟（无音源）下的整圈重播照样计 loop', async () => {
    instrumentPlays();
    stub.withAssets = false;
    renderApp();
    await waitFor(() => expect(audioEngine.getState()).toBe('unsupported'));

    const t1 = TRACKS[0];
    act(() => usePlayerStore.setState({ repeat: 'one' }));
    seedSession(t1.id, 300_000);
    const base = countOf(t1.id);

    const markNext = calls.length;
    act(() => {
      usePlayerStore.getState().setTime(t1.dur);
      usePlayerStore.getState().next(true);
    });
    expect(sinceMark(markNext, 'loop')).toHaveLength(1);
    expect(countOf(t1.id)).toBe(base + 1);
  });

  it('心跳按 rAF 时间戳节流：一帧一发会变成存档洪水', () => {
    const list = instrumentPlays();
    renderApp();

    pump(1000);
    pump(1100);
    pump(1200);
    pump(1300);
    /* 首帧只建立基线，之后 300ms 内的帧一发出都不该有 */
    expect(list.filter((c) => c.reason === 'tick')).toHaveLength(0);

    pump(1000 + PLAY_TICK_MS);
    expect(list.filter((c) => c.reason === 'tick')).toHaveLength(1);
    /* 差 1ms：还没到窗，不该发 */
    pump(1000 + PLAY_TICK_MS * 2 - 1);
    expect(list.filter((c) => c.reason === 'tick')).toHaveLength(1);
    /* 到点：第二发，且发的就是当前这一首 */
    pump(1000 + PLAY_TICK_MS * 2);
    const ticks = list.filter((c) => c.reason === 'tick');
    expect(ticks).toHaveLength(2);
    expect(ticks[1].key).toBe('t1');
  });

  it('seek / resume / tick 只推进会话，绝不计数', async () => {
    const list = instrumentPlays();
    renderApp();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    const t1 = TRACKS[0];
    /* 会话已经很老：reason 一旦写错，这些动静立刻被算成新的收听 */
    seedSession(t1.id, 300_000);
    const base = countOf(t1.id);

    /* 心跳（跨过节流窗）*/
    pump(1000);
    pump(1000 + PLAY_TICK_MS);
    expect(list.some((c) => c.reason === 'tick')).toBe(true);
    expect(countOf(t1.id)).toBe(base);

    /* 拖拽进度条 */
    fireEvent.keyDown(screen.getByRole('slider', { name: '播放进度' }), { key: 'ArrowRight' });
    expect(lastCall().reason).toBe('seek');
    expect(countOf(t1.id)).toBe(base);

    /* 暂停 → 恢复（播放头已离开开头）*/
    act(() => usePlayerStore.getState().setPlaying(false));
    act(() => usePlayerStore.getState().setPlaying(true));
    expect(lastCall().reason).toBe('resume');
    expect(countOf(t1.id)).toBe(base);

    /* 会话没被丢弃，只是「还在这首上」被续写 */
    const session = usePlaylistStore.getState().playSession;
    expect(session?.key).toBe(t1.id);
    expect(session!.lastSeenAt).toBeGreaterThan(session!.startedAt);
    expect(session!.lastCountedAt).toBe(session!.startedAt);
  });

  it('从 0 起播按 start 记账（听完一遍再按播放键 = 又一次收听）', async () => {
    instrumentPlays();
    renderApp();
    const t1 = TRACKS[0];
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));

    seedSession(t1.id, 300_000);
    const base = countOf(t1.id);
    act(() => usePlayerStore.getState().setPlaying(false));
    /* 播放头回到开头：这一次按播放键是「从头再听」，不是同一次收听的延续 */
    act(() => usePlayerStore.getState().setTime(0));
    act(() => usePlayerStore.getState().setPlaying(true));
    expect(lastCall().reason).toBe('start');
    expect(countOf(t1.id)).toBe(base + 1);
  });

  it('计数是旁路：registerPlay 抛错也不能把播放器带崩', async () => {
    instrumentPlays();
    usePlaylistStore.setState({
      registerPlay: () => {
        throw new Error('存档炸了');
      },
    });

    expect(() => renderApp()).not.toThrow();
    await waitFor(() => expect(audioEngine.getState()).toBe('ready'));
    pump(1000);
    pump(1000 + PLAY_TICK_MS);
    expect(usePlayerStore.getState().time).toBeGreaterThanOrEqual(0);
    expect(document.getElementById(AUDIO_ELEMENT_ID)).not.toBeNull();
  });
});
