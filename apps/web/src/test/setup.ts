import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { clearToasts } from '../hooks/useToasts';

/* matchMedia：默认无偏好；具体测试可覆盖 window.matchMedia */
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  configurable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

/* ResizeObserver */
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(window, 'ResizeObserver', {
  writable: true,
  configurable: true,
  value: MockResizeObserver,
});
Object.defineProperty(globalThis, 'ResizeObserver', {
  writable: true,
  configurable: true,
  value: MockResizeObserver,
});

/* 指针捕获与 PointerEvent（jsdom 缺失） */
if (!('PointerEvent' in window)) {
  Object.defineProperty(window, 'PointerEvent', {
    writable: true,
    configurable: true,
    value: MouseEvent,
  });
}
if (!Element.prototype.setPointerCapture) {
  Object.defineProperty(Element.prototype, 'setPointerCapture', {
    writable: true,
    configurable: true,
    value: () => {},
  });
}
if (!Element.prototype.releasePointerCapture) {
  Object.defineProperty(Element.prototype, 'releasePointerCapture', {
    writable: true,
    configurable: true,
    value: () => {},
  });
}

/* Element.scrollTo / scrollIntoView */
Object.defineProperty(Element.prototype, 'scrollTo', {
  writable: true,
  configurable: true,
  value: vi.fn(),
});
if (!Element.prototype.scrollIntoView) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    writable: true,
    configurable: true,
    value: vi.fn(),
  });
}

/* 确定性 rAF：登记回调但不自动推进，避免测试中播放时钟自行走动 */
let rafSeq = 0;
const rafCallbacks = new Map<number, FrameRequestCallback>();
window.requestAnimationFrame = (cb: FrameRequestCallback) => {
  const id = ++rafSeq;
  rafCallbacks.set(id, cb);
  return id;
};
window.cancelAnimationFrame = (id: number) => {
  rafCallbacks.delete(id);
};

/* ==========================================================================
   Canvas 2D 桩：jsdom 不装 `canvas` 包时 getContext 拿不到上下文
   --------------------------------------------------------------------------
   频谱画布（components/SpectrumCanvas）每次挂载摸一次 2d 上下文，jsdom 会往 stderr
   落一条 not-implemented 栈（实测 PlayerPage.test 一次 27 条、全量 79 条），把真实
   报错埋掉。这里把它换成同一结果的静默 `null`——组件本就按「拿不到上下文」整块不启动、
   落回 CSS 静态柱，行为不变。要断言绘制本身（画法、次数、位图尺寸）的测试自己
   spyOn 替换（见 components/SpectrumCanvas.test.tsx 的 fakeContext）。
   同样刻意不用 vi.fn()，避免 restoreMocks 之后桩被摘掉。
   ========================================================================== */
Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
  writable: true,
  configurable: true,
  value: function getContext(): null {
    return null;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext,
});

/* ==========================================================================
   WAAPI 桩：jsdom 没有 Element.prototype.animate
   --------------------------------------------------------------------------
   唱片旋转（hooks/useDiscSpin.ts）用 element.animate() 驱动，测试这边必须给出
   可断言的替身：记录**被作用的元素**与**关键帧 / 时长 / iterations / easing**，
   并把 play / pause / cancel 变成可观测的计数与 playState 迁移。
   同样刻意不用 vi.fn()，避免 restoreMocks 之后桩被摘掉。
   ========================================================================== */

interface AnimStub {
  id: string;
  playState: 'running' | 'paused' | 'idle' | 'finished';
  currentTime: number;
  duration: number;
  iterations: number;
  easing: string;
  fill: string;
  composite: string;
  playCalls: number;
  pauseCalls: number;
  cancelCalls: number;
  play(): void;
  pause(): void;
  cancel(): void;
  finish(): void;
}

interface AnimateCall {
  target: Element;
  keyframes: unknown;
  options: Record<string, unknown>;
  anim: AnimStub;
}

const animateCalls: AnimateCall[] = [];

Object.defineProperty(Element.prototype, 'animate', {
  writable: true,
  configurable: true,
  value: function animate(this: Element, keyframes: unknown, options: unknown) {
    const opts =
      typeof options === 'number' ? { duration: options } : ((options ?? {}) as Record<string, unknown>);
    const anim: AnimStub = {
      id: `anim${animateCalls.length}`,
      playState: 'running', // 与真实 Animation 一致：animate() 之后即在播放
      currentTime: 0,
      duration: Number(opts.duration ?? 0),
      iterations: Number(opts.iterations ?? 1),
      easing: String(opts.easing ?? 'linear'),
      fill: String(opts.fill ?? 'none'),
      composite: String(opts.composite ?? 'replace'),
      playCalls: 0,
      pauseCalls: 0,
      cancelCalls: 0,
      play() {
        this.playCalls += 1;
        this.playState = 'running';
      },
      pause() {
        this.pauseCalls += 1;
        this.playState = 'paused';
      },
      cancel() {
        this.cancelCalls += 1;
        this.playState = 'idle';
      },
      finish() {
        this.playState = 'finished';
      },
    };
    animateCalls.push({ target: this, keyframes, options: opts, anim });
    return anim;
  } as unknown as typeof Element.prototype.animate,
});

interface AnimateStubApi {
  calls: AnimateCall[];
  /** 某个元素上发生过的全部 animate 调用（时序） */
  for(el: Element | null): AnimateCall[];
  /** 某个元素最近一次调用 */
  lastFor(el: Element | null): AnimateCall | undefined;
  reset(): void;
}

declare global {
  interface Window {
    /** 测试专用：WAAPI 调用日志 */
    __soAnimate: AnimateStubApi;
  }
}

Object.defineProperty(window, '__soAnimate', {
  writable: true,
  configurable: true,
  value: {
    calls: animateCalls,
    for: (el: Element | null) => (el ? animateCalls.filter((c) => c.target === el) : []),
    lastFor: (el: Element | null) => {
      const list = el ? animateCalls.filter((c) => c.target === el) : [];
      return list[list.length - 1];
    },
    reset() {
      animateCalls.length = 0;
    },
  } satisfies AnimateStubApi,
});

/* ==========================================================================
   媒体桩：jsdom 没有真正的音频后端
   --------------------------------------------------------------------------
   播放链路（usePlayerClock / audioEngine / useAudioLevels）现在以 <audio> 元素与
   AudioContext 为唯一真源，jsdom 这边必须给一套可读写、可断言的替身：
     - HTMLMediaElement 的 play/pause/load 与 currentTime/volume/muted/duration/readyState
     - 最小 AudioContext（createMediaElementSource / createGain / createAnalyser），
       并把每次 connect 记进 __audioGraphLog，供「图顺序」断言使用
   注意：这里刻意不用 vi.fn()，避免 restoreMocks 之后桩被摘掉。
   ========================================================================== */

interface MediaNode {
  __tag: string;
  connect?: (target: MediaNode) => void;
  disconnect?: () => void;
}

const graphLog: Array<[string, string]> = [];
/** createMediaElementSource 调用次数：幂等断言用 */
const mediaSourceCalls: string[] = [];

function tagOf(node: unknown): string {
  return (node as MediaNode | null)?.__tag ?? String(node);
}

function makeGain(tag: string) {
  const gain = { value: 1 };
  return {
    __tag: tag,
    gain,
    connect(target: MediaNode) {
      graphLog.push([tag, tagOf(target)]);
    },
    disconnect() {},
  };
}

function makeAnalyser(tag: string) {
  return {
    __tag: tag,
    fftSize: 2048,
    frequencyBinCount: 1024,
    smoothingTimeConstant: 0,
    minDecibels: -100,
    maxDecibels: 0,
    connect(target: MediaNode) {
      graphLog.push([tag, tagOf(target)]);
    },
    disconnect() {},
    /** 填一条假谱：低频最响、高频递减，时域填非零值让 RMS 不为 0 */
    getByteFrequencyData(out: Uint8Array) {
      for (let i = 0; i < out.length; i++) out[i] = Math.max(0, 220 - i);
    },
    getByteTimeDomainData(out: Uint8Array) {
      for (let i = 0; i < out.length; i++) out[i] = i % 2 === 0 ? 200 : 56;
    },
  };
}

let nodeSeq = 0;

/** 新建 AudioContext 的默认行为，测试可按需摆布（模拟挂起的上下文 / resume 被拒） */
const ctxBehaviour = { state: 'running' as 'running' | 'suspended' | 'closed', rejectResume: false };

class StubAudioContext {
  state: 'running' | 'suspended' | 'closed' = ctxBehaviour.state;
  sampleRate = 48000;
  destination: MediaNode = { __tag: 'destination' };
  /** 每次 createMediaElementSource 新建一个 source，便于断言「只调一次」 */
  createdSources = 0;

  resume(): Promise<void> {
    if (ctxBehaviour.rejectResume) return Promise.reject(new DOMException('blocked', 'NotAllowedError'));
    this.state = 'running';
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  createGain() {
    nodeSeq += 1;
    return makeGain(`gain${nodeSeq}`);
  }

  createAnalyser() {
    nodeSeq += 1;
    return makeAnalyser(`analyser${nodeSeq}`);
  }

  createMediaElementSource(element: HTMLMediaElement & { __tag?: string }) {
    this.createdSources += 1;
    const tag = `source:${element?.id || 'anon'}`;
    mediaSourceCalls.push(tag);
    return {
      __tag: tag,
      connect(target: MediaNode) {
        graphLog.push([tag, tagOf(target)]);
      },
      disconnect() {},
    };
  }
}

Object.defineProperty(window, 'AudioContext', {
  writable: true,
  configurable: true,
  value: StubAudioContext,
});
Object.defineProperty(globalThis, 'AudioContext', {
  writable: true,
  configurable: true,
  value: StubAudioContext,
});

/* <audio> / <video> 元素行为桩 */
interface MediaStubState {
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  readyState: number;
  paused: boolean;
}

const mediaProto = HTMLMediaElement.prototype as unknown as Record<string, unknown>;
const mediaStates = new WeakMap<HTMLMediaElement, MediaStubState>();

function stateOf(el: HTMLMediaElement): MediaStubState {
  let s = mediaStates.get(el);
  if (!s) {
    s = { currentTime: 0, duration: NaN, volume: 1, muted: false, readyState: 4, paused: true };
    mediaStates.set(el, s);
  }
  return s;
}

/** 数值型媒体属性：可读写，NaN / 非数值回落 fallback（volume 的 NaN 回落 1 是有意的） */
function defineNumberProp(name: 'currentTime' | 'duration' | 'volume' | 'readyState', fallback: number) {
  Object.defineProperty(mediaProto, name, {
    configurable: true,
    get(this: HTMLMediaElement) {
      return stateOf(this)[name];
    },
    set(this: HTMLMediaElement, value: number) {
      const s = stateOf(this);
      s[name] = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    },
  });
}

defineNumberProp('currentTime', 0);
defineNumberProp('duration', NaN);
defineNumberProp('volume', 1);
defineNumberProp('readyState', 4);

Object.defineProperty(mediaProto, 'muted', {
  configurable: true,
  get(this: HTMLMediaElement) {
    return stateOf(this).muted;
  },
  set(this: HTMLMediaElement, value: boolean) {
    stateOf(this).muted = Boolean(value);
  },
});

Object.defineProperty(mediaProto, 'paused', {
  configurable: true,
  get(this: HTMLMediaElement) {
    return stateOf(this).paused;
  },
});

Object.defineProperty(mediaProto, 'ended', {
  configurable: true,
  get(this: HTMLMediaElement) {
    const s = stateOf(this);
    return Number.isFinite(s.duration) && s.duration > 0 && s.currentTime >= s.duration;
  },
});

mediaProto.play = function play(this: HTMLMediaElement) {
  stateOf(this).paused = false;
  return Promise.resolve();
};
mediaProto.pause = function pause(this: HTMLMediaElement) {
  stateOf(this).paused = true;
};
mediaProto.load = function load(this: HTMLMediaElement) {
  const s = stateOf(this);
  s.currentTime = 0;
};

interface MediaStubApi {
  graphLog: Array<[string, string]>;
  mediaSourceCalls: string[];
  state: (el: HTMLMediaElement) => MediaStubState;
  reset(): void;
  blockPlay(el: HTMLMediaElement): void;
  emit(el: HTMLMediaElement, type: string): void;
  setCtxBehaviour(next: Partial<typeof ctxBehaviour>): void;
}

declare global {
  interface Window {
    /** 测试专用：音频图日志与媒体元素状态操控 */
    __soMedia: MediaStubApi;
  }
}

/** 测试可用它直接摆布某个媒体元素（例如给出有限 duration、或让 play 被 reject） */
Object.defineProperty(window, '__soMedia', {
  writable: true,
  configurable: true,
  value: {
    graphLog,
    mediaSourceCalls,
    state: stateOf,
    reset() {
      graphLog.length = 0;
      mediaSourceCalls.length = 0;
    },
    /** 让下一次 play() 被 reject，模拟浏览器自动播放策略 */
    blockPlay(el: HTMLMediaElement) {
      el.play = () => Promise.reject(new DOMException('not allowed', 'NotAllowedError'));
    },
    emit(el: HTMLMediaElement, type: string) {
      el.dispatchEvent(new Event(type));
    },
    setCtxBehaviour(next) {
      Object.assign(ctxBehaviour, next);
    },
  } satisfies MediaStubApi,
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  graphLog.length = 0;
  mediaSourceCalls.length = 0;
  animateCalls.length = 0;
  ctxBehaviour.state = 'running';
  ctxBehaviour.rejectResume = false;
  /* 提示条挂在模块 store 上（全站状态），不手动清就会带着上一条测试的 toast 进下一条 */
  clearToasts();
});
