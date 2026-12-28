import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRACKS } from '../test/fixtures';
import { audioEngine } from '../lib/audioEngine';
import { toLocalTrack, type RemoteTrack } from '../lib/trackBridge';
import { API_BASE } from '../lib/api';
import { bindTrackAudio, playBoundTrack, primeStreamCORS, streamSourceOf } from './audioBind';
import { needsStreamBind } from './useCatalogAudio';

/* ==========================================================================
   曲库真源 → #soAudio 的取流绑定
   --------------------------------------------------------------------------
   这里守的是「远端曲目到底有没有声音」那一层：
     1. crossOrigin='anonymous' 必须早于 node.load()，也必须早于 createMediaElementSource，
        否则按规范这条跨域流只能输出纯静音（进度照走、电平恒零）。
     2. 本地演示曲目一律不碰（reason:'local'），不与既有的构建期资产装载抢方向。
   ========================================================================== */

const audiusApi = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  album: '云海',
  duration: 182,
  artwork: 'https://cdn.example/x.jpg',
  previewOnly: false,
  lossless: false,
};

function remoteTrack(): RemoteTrack {
  return toLocalTrack(audiusApi) as RemoteTrack;
}

/** 挂一个与 App.tsx 同款的 <audio id="soAudio">（关键：它没有 crossorigin 属性） */
function mountAudio(): HTMLAudioElement {
  const el = document.createElement('audio');
  el.id = 'soAudio';
  document.body.appendChild(el);
  audioEngine.attach(el);
  return el;
}

/** 记录 node.load() 与 createMediaElementSource 被调用那一刻元素上的 CORS 模式 */
function spyCorsOrder() {
  const atLoad: Array<string | null> = [];
  const atGraph: Array<string | null> = [];
  const loadSpy = vi
    .spyOn(HTMLMediaElement.prototype, 'load')
    .mockImplementation(function load(this: HTMLMediaElement) {
      atLoad.push(this.getAttribute('crossorigin'));
    });
  const graphSpy = vi
    .spyOn(window.AudioContext.prototype, 'createMediaElementSource')
    .mockImplementation(function source(this: AudioContext, element: HTMLMediaElement) {
      atGraph.push(element.getAttribute('crossorigin'));
      return {
        connect: () => {},
        disconnect: () => {},
      } as unknown as MediaElementAudioSourceNode;
    });
  return { atLoad, atGraph, loadSpy, graphSpy };
}

describe('streamSourceOf', () => {
  it('本地演示曲目没有取流地址（它走构建期 mp3，不归本模块管）', () => {
    for (const t of TRACKS) expect(streamSourceOf(t)).toBeNull();
    expect(streamSourceOf(undefined)).toBeNull();
    expect(streamSourceOf(null)).toBeNull();
  });

  it('远端曲目给出 key + 后端同源取流地址', () => {
    const src = streamSourceOf(remoteTrack());
    expect(src).toEqual({
      id: 'audius:9OrQaKk',
      src: `${API_BASE}/tracks/9OrQaKk/stream?source=audius`,
    });
  });

  it('脏响应拼不出地址时诚实回 null，而不是留下空 src 让元素去载当前页', () => {
    const broken = toLocalTrack({ ...audiusApi, source: '', id: '' }) as RemoteTrack;
    expect(broken.remote.stream).toBe('');
    expect(streamSourceOf(broken)).toBeNull();
  });
});

describe('primeStreamCORS', () => {
  afterEach(() => {
    audioEngine.resetEngine();
    document.body.innerHTML = '';
  });

  it('元素不在（SSR / 未挂载）时是 no-op', () => {
    audioEngine.resetEngine();
    expect(audioEngine.getElement()).toBeNull();
    expect(primeStreamCORS()).toBe(false);
  });

  it('补写 anonymous 且幂等（重复调用不翻转、不抛）', () => {
    const el = mountAudio();
    expect(el.getAttribute('crossorigin')).toBeNull();
    expect(primeStreamCORS()).toBe(true);
    expect(el.crossOrigin).toBe('anonymous');
    expect(primeStreamCORS()).toBe(true);
    expect(el.getAttribute('crossorigin')).toBe('anonymous');
  });
});

describe('bindTrackAudio', () => {
  afterEach(() => {
    audioEngine.resetEngine();
    document.body.innerHTML = '';
  });

  it('本地曲目原样放行：不写 src、不动 CORS、不改引擎已装载的曲目', () => {
    const el = mountAudio();
    const { atLoad, loadSpy } = spyCorsOrder();
    audioEngine.loadTrack('t1', '/assets/t1.mp3');
    const before = audioEngine.getLoadedTrackId();
    el.setAttribute('crossorigin', 'use-credentials');

    const result = bindTrackAudio(TRACKS[0]);
    expect(result).toMatchObject({ bound: false, reason: 'local', id: 't1', src: '' });
    /* 本地链路已经在用那个元素，本模块一次 load() 都不该触发 */
    expect(atLoad).toHaveLength(1); // 只有上面那次显式 loadTrack('t1', …)
    expect(audioEngine.getLoadedTrackId()).toBe(before);
    expect(el.crossOrigin).toBe('use-credentials');
    loadSpy.mockRestore();
  });

  it('远端曲目：load() 时 crossOrigin 已经是 anonymous（顺序即正确性）', () => {
    const el = mountAudio();
    expect(el.crossOrigin).toBeNull(); // 装载之前谁都没写过它（App.tsx 的 <audio> 没这个属性）
    const { atLoad, loadSpy } = spyCorsOrder();
    const track = remoteTrack();

    const result = bindTrackAudio(track);
    expect(result.bound).toBe(true);
    expect(result.reason).toBe('ok');
    expect(result.src).toBe(track.remote.stream);
    expect(atLoad).toEqual(['anonymous']);
    expect(el.getAttribute('src')).toBe(track.remote.stream);
    expect(el.crossOrigin).toBe('anonymous');
    expect(audioEngine.getLoadedTrackId()).toBe('audius:9OrQaKk');
    loadSpy.mockRestore();
  });

  it('找不到元素时回 no-element，地址仍然带回去（上层能提示而不是静默）', () => {
    audioEngine.resetEngine();
    const result = bindTrackAudio(remoteTrack());
    expect(result.bound).toBe(false);
    expect(result.reason).toBe('no-element');
    expect(result.src).toContain('/stream?source=audius');
    expect(audioEngine.getLoadedTrackId()).toBe('');
  });

  it('同一首重复绑定是 no-op（沿用引擎的同 id + 同 src 幂等）', () => {
    mountAudio();
    const { atLoad, loadSpy } = spyCorsOrder();
    const track = remoteTrack();
    bindTrackAudio(track);
    bindTrackAudio(track);
    expect(atLoad).toHaveLength(1);
    loadSpy.mockRestore();
  });
});

describe('playBoundTrack', () => {
  afterEach(() => {
    audioEngine.resetEngine();
    document.body.innerHTML = '';
  });

  it('接图那一刻元素已在 CORS 模式，否则电平与律动会一起变哑', async () => {
    const el = mountAudio();
    const { atGraph, graphSpy } = spyCorsOrder();
    const track = remoteTrack();

    const { result, state } = await playBoundTrack(track);
    expect(result.bound).toBe(true);
    expect(atGraph).toEqual(['anonymous']);
    /* 有声才该显示成「正在播放」：元素没在跑就不算 */
    expect(state).toBe('ready');
    expect(audioEngine.isAudible()).toBe(true);
    expect(el.paused).toBe(false);
    graphSpy.mockRestore();
  });

  it('起播被策略挡下时把 blocked/suspended 如实还给上层', async () => {
    const el = mountAudio();
    const { graphSpy } = spyCorsOrder();
    el.play = () => Promise.reject(new DOMException('not allowed', 'NotAllowedError'));

    const { result, state } = await playBoundTrack(remoteTrack());
    expect(result.bound).toBe(true);
    expect(state).toBe('blocked');
    expect(audioEngine.isAudible()).toBe(false);
    graphSpy.mockRestore();
  });

  it('本地曲目不由本模块起播（原因留在结果里，让上层继续走既有链路）', async () => {
    mountAudio();
    const { result } = await playBoundTrack(TRACKS[0]);
    expect(result.reason).toBe('local');
    expect(result.bound).toBe(false);
  });
});

describe('needsStreamBind（与时钟空装载的竞态）', () => {
  afterEach(() => {
    audioEngine.resetEngine();
    document.body.innerHTML = '';
  });

  it('本地曲目永远 false', () => {
    mountAudio();
    for (const t of TRACKS) expect(needsStreamBind(t)).toBe(false);
  });

  it('引擎还没指向这一首 ⇒ 需要补装', () => {
    mountAudio();
    expect(needsStreamBind(remoteTrack())).toBe(true);
  });

  it('被 usePlayerClock 的空装载打成 unsupported 后仍需补装（同 id、空 src）', () => {
    const el = mountAudio();
    const track = remoteTrack();
    /* 复刻 hooks/usePlayerClock.ts:150 的装载：只给 id，不给 src */
    audioEngine.loadTrack(track.id);
    expect(audioEngine.getLoadedTrackId()).toBe(track.remote.key);
    expect(audioEngine.getState()).toBe('unsupported');
    expect(el.getAttribute('src')).toBeNull();
    expect(needsStreamBind(track)).toBe(true);

    /* 补装之后同一首就不该再装第二次（effect 重跑、路由来回切都靠这个判定收口） */
    const { atLoad, loadSpy } = spyCorsOrder();
    bindTrackAudio(track);
    expect(atLoad).toEqual(['anonymous']);
    expect(needsStreamBind(track)).toBe(false);
    bindTrackAudio(track);
    expect(atLoad).toHaveLength(1);
    loadSpy.mockRestore();
  });
});
