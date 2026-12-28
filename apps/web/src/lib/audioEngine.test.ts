import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_ELEMENT_ID } from '../lib/audioEngine';

/**
 * 引擎是模块级单例，跨用例必须隔离 ⇒ 每个用例重导模块拿一份干净的闭包状态。
 * 音频图连接、幂等、自动播放降级这些「有没有声音」的关键点全部在这里锁住。
 */
async function freshEngine() {
  vi.resetModules();
  return import('../lib/audioEngine');
}

function mountAudio(): HTMLAudioElement {
  document.body.innerHTML = '';
  const el = document.createElement('audio');
  el.id = AUDIO_ELEMENT_ID;
  el.className = 'so-audio';
  document.body.appendChild(el);
  return el;
}

/** 找到某个节点的全部出边 */
function edgesFrom(tag: string): string[] {
  return window.__soMedia.graphLog.filter(([from]) => from === tag).map(([, to]) => to);
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.audio;
  delete document.documentElement.dataset.ctxState;
});

describe('audioEngine · 音频图', () => {
  it('source→gain→destination 且 gain→analyser，analyser 不再连 destination', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');

    await expect(engine.ensureStarted()).resolves.toBe(true);

    const sourceTag = `source:${AUDIO_ELEMENT_ID}`;
    expect(window.__soMedia.mediaSourceCalls).toEqual([sourceTag]);
    /* source 只连到唯一那个 gain */
    const targets = edgesFrom(sourceTag);
    expect(targets).toHaveLength(1);
    const gain = targets[0];
    expect(gain).toMatch(/^gain\d+$/);

    /* 声音出口：漏接 destination 就是全场静音 */
    const gainEdges = edgesFrom(gain);
    expect(gainEdges).toContain('destination');
    /* 旁路分析：同一根 gain 再分一路给 analyser */
    const analyser = gainEdges.find((tag) => tag.startsWith('analyser'));
    expect(analyser).toBeDefined();
    /* analyser 到此为止，不再回总线 */
    expect(edgesFrom(analyser ?? '')).toEqual([]);
    expect(engine.hasAnalyser()).toBe(true);
    expect(engine.getState()).toBe('ready');
    expect(engine.getGainNode()).not.toBeNull();
    expect(engine.getAnalyserNode()).not.toBeNull();
  });

  it('ensureStarted 重复调用不会二次 createMediaElementSource（幂等）', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');

    await engine.ensureStarted();
    await engine.ensureStarted();
    await engine.play();
    await engine.ensureStarted();

    expect(window.__soMedia.mediaSourceCalls).toHaveLength(1);
    expect(edgesFrom(`source:${AUDIO_ELEMENT_ID}`)).toHaveLength(1);
  });

  it('建图抛错时退化为元素直接出声：不抛出、元素仍可播、只是没有电平', async () => {
    const el = mountAudio();
    const Ctor = (window as unknown as { AudioContext: { prototype: { createMediaElementSource: () => never } } })
      .AudioContext;
    const original = Ctor.prototype.createMediaElementSource;
    Ctor.prototype.createMediaElementSource = () => {
      throw new DOMException('already bound', 'InvalidStateError');
    };
    try {
      const engine = await freshEngine();
      engine.attach(el);
      engine.loadTrack('t2', '/audio/t2.mp3');

      await expect(engine.ensureStarted()).resolves.toBe(true);
      expect(engine.isGraphDegraded()).toBe(true);
      expect(engine.hasAnalyser()).toBe(false);
      expect(engine.readLevels()).toEqual({ rms: 0, low: 0, mid: 0, high: 0 });
      await expect(engine.play()).resolves.toBe('ready');
      expect(el.paused).toBe(false);
    } finally {
      Ctor.prototype.createMediaElementSource = original;
    }
  });

  it('没有 AudioContext 时不抛错：元素直连出声，电平读数为 0 交给包络回落', async () => {
    const el = mountAudio();
    const saved = window.AudioContext;
    Object.defineProperty(window, 'AudioContext', { writable: true, configurable: true, value: undefined });
    try {
      const engine = await freshEngine();
      engine.attach(el);
      engine.loadTrack('t1', '/audio/t1.mp3');
      await expect(engine.ensureStarted()).resolves.toBe(false);
      expect(engine.isWebAudioAvailable()).toBe(false);
      expect(engine.hasAnalyser()).toBe(false);
      await expect(engine.play()).resolves.toBe('ready');
      expect(el.paused).toBe(false);
      expect(engine.readLevels()).toEqual({ rms: 0, low: 0, mid: 0, high: 0 });
      expect(document.documentElement.dataset.audio).toBe('ready');
      expect(document.documentElement.dataset.ctxState).toBe('none');
    } finally {
      Object.defineProperty(window, 'AudioContext', { writable: true, configurable: true, value: saved });
    }
  });
});

describe('audioEngine · 自动播放与真实状态', () => {
  it('play() 被策略 reject ⇒ 状态 blocked、元素不动、dataset.audio 留给用户自查', async () => {
    const el = mountAudio();
    vi.spyOn(el, 'play').mockImplementation(() =>
      Promise.reject(new DOMException('not allowed to play', 'NotAllowedError')),
    );
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');

    await expect(engine.play()).resolves.toBe('blocked');
    expect(engine.getState()).toBe('blocked');
    expect(document.documentElement.dataset.audio).toBe('blocked');
    expect(engine.isAudible()).toBe(false);
    /* 暂停不该抹掉策略信号 */
    engine.pause();
    expect(engine.getState()).toBe('blocked');
  });

  it('ctx 被挂起时不会接图：避免「有进度没声音」，元素仍由自己出声', async () => {
    const el = mountAudio();
    /* 上下文起不来、且 resume 被策略拒绝 */
    window.__soMedia.setCtxBehaviour({ state: 'suspended', rejectResume: true });
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');

    await expect(engine.ensureStarted()).resolves.toBe(false);
    expect(engine.getState()).toBe('suspended');
    expect(document.documentElement.dataset.ctxState).toBe('suspended');
    /* 没接图：建图只在 ctx 真的 running 之后发生，否则元素照样走但一声不出 */
    expect(window.__soMedia.mediaSourceCalls).toHaveLength(0);
    expect(engine.hasAnalyser()).toBe(false);

    await expect(engine.play()).resolves.toBe('suspended');
    expect(el.paused).toBe(false);
  });

  it('首次手势（pointerdown）会尝试唤醒上下文', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');
    await engine.ensureStarted();
    const ctx = engine.getContext();
    expect(ctx?.state).toBe('running');
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await Promise.resolve();
    expect(engine.getState()).not.toBe('unsupported');
  });
});

describe('audioEngine · 传输与音量', () => {
  it('loadTrack 装载 src 并幂等；缺资产时标 unsupported 让时钟回落模拟', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    const load = vi.spyOn(el, 'load');

    engine.loadTrack('t1', '/audio/t1.mp3');
    expect(el.getAttribute('src')).toBe('/audio/t1.mp3');
    expect(load).toHaveBeenCalledTimes(1);
    expect(engine.getLoadedTrackId()).toBe('t1');

    engine.loadTrack('t1', '/audio/t1.mp3');
    expect(load).toHaveBeenCalledTimes(1);

    engine.loadTrack('t3', '/audio/t3.mp3');
    expect(el.getAttribute('src')).toBe('/audio/t3.mp3');
    expect(load).toHaveBeenCalledTimes(2);

    engine.loadTrack('t9', undefined);
    expect(engine.getState()).toBe('unsupported');
  });

  it('seek 写入 currentTime；拖拽节流，immediate 精确落位', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');
    window.__soMedia.state(el).readyState = 4;

    engine.seek(12);
    expect(el.currentTime).toBe(12);

    /* 100ms 窗口内的连续拖动：中间值不落到元素上，只保留最后一次 */
    engine.seek(20);
    engine.seek(24);
    expect(el.currentTime).toBe(12);
    engine.seek(30, true);
    expect(el.currentTime).toBe(30);
  });

  it('元数据未到（readyState<1）时 seek 排队，flushSeek 后落位', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');
    window.__soMedia.state(el).readyState = 0;

    engine.seek(42);
    expect(el.currentTime).toBe(0);
    engine.flushSeek();
    expect(el.currentTime).toBe(42);
  });

  it('时长与音量/静音都以元素为唯一真源', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');

    expect(engine.getDuration()).toBe(0);
    window.__soMedia.state(el).duration = 214.5;
    expect(engine.getDuration()).toBe(214.5);

    engine.setVolume(0.4);
    expect(el.volume).toBeCloseTo(0.4, 5);
    engine.setVolume(3);
    expect(el.volume).toBe(1);
    engine.setVolume(-1);
    expect(el.volume).toBe(0);

    engine.setMuted(true);
    expect(el.muted).toBe(true);
    engine.setMuted(false);
    expect(el.muted).toBe(false);
  });

  it('readLevels 把 FFT 分成 low/mid/high，低频段最响', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');
    await engine.ensureStarted();

    const levels = engine.readLevels();
    expect(levels.rms).toBeGreaterThan(0);
    expect(levels.low).toBeGreaterThan(levels.high);
    expect(levels.mid).toBeGreaterThan(0);
    for (const v of Object.values(levels)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('window.__soforgeAudio 调试句柄在生产里也可见', async () => {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');
    await engine.ensureStarted();

    expect(window.__soforgeAudio).toBeDefined();
    expect(window.__soforgeAudio?.el).toBe(el);
    expect(window.__soforgeAudio?.state).toBe('ready');
    expect(window.__soforgeAudio?.analyser).not.toBeNull();
    expect(window.__soforgeAudio?.ctx).toBe(engine.getContext());
  });
});

describe('audioEngine · 分带频谱（readSpectrum）', () => {
  /** 建好图并交出 analyser 桩，便于按帧改写谱形 */
  async function started() {
    const el = mountAudio();
    const engine = await freshEngine();
    engine.attach(el);
    engine.loadTrack('t1', '/audio/t1.mp3');
    await engine.ensureStarted();
    const analyser = engine.getAnalyserNode() as unknown as {
      getByteFrequencyData: (out: Uint8Array) => void;
    };
    return { engine, analyser };
  }

  it('没有 analyser 时返回 false 且不写缓冲区（交给上层回落）', async () => {
    const engine = await freshEngine();
    const out = new Float32Array(12).fill(0.7);
    expect(engine.readSpectrum(out)).toBe(false);
    expect(out[0]).toBeCloseTo(0.7, 5);
  });

  it('桩谱「低频最响」：逐档拿到互不相等的读数，最低档远高于最高档', async () => {
    const { engine } = await started();
    const out = new Float32Array(12);
    expect(engine.readSpectrum(out)).toBe(true);
    for (const v of Array.from(out)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    /* 桩谱在 bin 307 之后就是 0（≈7.2kHz 以上没内容），高频档自然塌到 0 */
    expect(out[0]).toBeGreaterThan(0);
    expect(out[0]).toBeGreaterThan(out[11]);
    /* 12 档不能读成同一个值——那等于又退回「整排齐动」 */
    expect(new Set(Array.from(out).map((v) => v.toFixed(3))).size).toBeGreaterThan(1);
  });

  it('平坦谱经斜率补偿后高频档更响——分带不是简单取均值', async () => {
    const { engine, analyser } = await started();
    analyser.getByteFrequencyData = (buf: Uint8Array) => buf.fill(128);
    const out = new Float32Array(12);
    expect(engine.readSpectrum(out)).toBe(true);
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThan(out[i - 1]);
    /* 空缓冲区不抛，返回 false */
    expect(engine.readSpectrum(new Float32Array(0))).toBe(false);
  });

  it('换一帧谱就换一档读数：律动拿得到真实变化而非静止常数', async () => {
    const { engine, analyser } = await started();
    const out = new Float32Array(12);
    analyser.getByteFrequencyData = (buf: Uint8Array) => buf.fill(20);
    engine.readSpectrum(out);
    const quiet = Float32Array.from(out);
    analyser.getByteFrequencyData = (buf: Uint8Array) => buf.fill(200);
    engine.readSpectrum(out);
    expect(out[0]).toBeGreaterThan(quiet[0]);
  });
});
