import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 阶段 1 的自包含契约（src/data/audio.ts）：
 *   TrackAudio    = { src: string; envelope: TrackEnvelope | string }   // 内联对象或外部 id
 *   TrackEnvelope = { id, dur, fps, peaks, beats, bpm, sections }
 *   export const TRACK_AUDIO: Record<string, TrackAudio>  // t1..t8 各一条
 *   export function audioOf(id): TrackAudio | undefined
 *
 * 桥（lib/audioAssets.ts）对生成物是「懒 import + 全量回落」，这里用 vi.doMock 造出契约形状的
 * 模块，因此本机有没有跑过 npm run gen:audio 都不影响这组单测。
 */
type Bridge = typeof import('./audioAssets');

const fps = 4;
const dur = 20;
/* 契约口径：peaks 长度 === round(dur * fps)，整曲归一化到 max === 1 */
const peaks = Array.from({ length: Math.round(dur * fps) }, (_, i) =>
  Number((0.2 + 0.8 * Math.abs(Math.sin(i / 5))).toFixed(3)),
);
peaks[7] = 1;
const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);

const envelope = {
  id: 't1',
  dur,
  fps,
  peaks,
  beats,
  bpm: 120,
  sections: [
    { t: 0, label: 'intro' as const, energy: 0.35 },
    { t: 8, label: 'chorus' as const, energy: 0.9 },
  ],
};

/** 与生成物同形的模块：TRACK_AUDIO + audioOf 两个导出都在（阶段 1 一定给全） */
function inlineContract() {
  const TRACK_AUDIO: Record<string, { src: string; envelope: typeof envelope }> = {
    t1: { src: '/assets/audio/t1.mp3', envelope },
    t2: { src: '/assets/audio/t2.mp3', envelope: { ...envelope, id: 't2' } },
  };
  return { TRACK_AUDIO, audioOf: (id: string) => TRACK_AUDIO[id] };
}

async function bootBridge(): Promise<Bridge> {
  const mod = await import('./audioAssets');
  await mod.loadAudioAssets();
  return mod;
}

/**
 * 桥还会懒读可选的 `data/envelopes/index.ts`（外部 id 形态用）。
 * 断言「什么都没有」时先把它换成空表，否则本机跑没跑过 npm run gen:audio 会左右结果。
 */
function noEnvelopeSide(): void {
  vi.doMock('../data/envelopes/index.ts', () => ({ ENVELOPES: {} }));
}

beforeEach(() => {
  vi.resetModules();
  /* 默认「侧表为空」：本机有没有生成过包络文件不参与判定 */
  noEnvelopeSide();
});

describe('audioAssets · 自包含契约（TrackAudio.envelope）', () => {
  it('内联对象：src 与包络都从 audio.ts 读出，包络就是 TrackAudio.envelope 本体', async () => {
    vi.doMock('../data/audio.ts', () => inlineContract());
    const bridge = await bootBridge();

    expect(bridge.audioAssetsAvailable()).toBe(true);
    expect(bridge.audioSrcOf('t1')).toBe('/assets/audio/t1.mp3');
    expect(bridge.audioSrcOf('t9')).toBeUndefined();

    const env = bridge.envelopeOf('t1');
    expect(env?.peaks).toBe(peaks);
    expect(env?.beats).toBe(beats);
    expect(env?.fps).toBe(fps);
    expect(env?.dur).toBe(dur);
    expect(env?.sections?.[1]?.label).toBe('chorus');
    /* 走 audioOf 的另一条同样成立；未知 id 一律 undefined */
    expect(bridge.envelopeOf('t2')?.id).toBe('t2');
    expect(bridge.envelopeOf('t9')).toBeUndefined();
  });

  it('peaksOf 满足波形口径：长度 === round(dur*fps)、值域 0..1、max === 1', async () => {
    vi.doMock('../data/audio.ts', () => inlineContract());
    const bridge = await bootBridge();
    const got = bridge.peaksOf('t1') ?? [];
    expect(got).toHaveLength(Math.round(dur * fps));
    expect(got).toEqual(peaks);
    expect(Math.max(...got)).toBe(1);
    for (const v of got) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('外部 id 形态：查同模块的 ENVELOPES 表（对象与数组两种、以及 envelopeOf 解析函数）', async () => {
    const table = { 'env-t1': envelope, 'env-t2': { ...envelope, id: 'env-t2', peaks: peaks.slice(0, 16) } };
    const TRACK_AUDIO: Record<string, { src: string; envelope: string }> = {
      t1: { src: '/assets/audio/t1.mp3', envelope: 'env-t1' },
      t2: { src: '/assets/audio/t2.mp3', envelope: 'env-t2' },
      t3: { src: '/assets/audio/t3.mp3', envelope: 'missing-ref' },
    };
    vi.doMock('../data/audio.ts', () => ({
      TRACK_AUDIO,
      audioOf: (id: string) => TRACK_AUDIO[id],
      ENVELOPES: table,
    }));
    const bridge = await bootBridge();

    expect(bridge.envelopeOf('t1')?.peaks).toBe(peaks);
    expect(bridge.peaksOf('t2')).toHaveLength(16);
    /* id 查不到：音源仍然可用，只是没有包络 → 动画/波形各自回落 */
    expect(bridge.envelopeOf('t3')).toBeUndefined();
    expect(bridge.peaksOf('t3')).toBeUndefined();
    expect(bridge.audioSrcOf('t3')).toBe('/assets/audio/t3.mp3');

    /* 数组形态的表 + envelopeOf 解析函数 */
    vi.resetModules();
    vi.doMock('../data/audio.ts', () => ({
      TRACK_AUDIO: { t1: { src: '/a.mp3', envelope: 'e1' } },
      audioOf: (id: string) => (id === 't1' ? { src: '/a.mp3', envelope: 'e1' } : undefined),
      ENVELOPES: [{ ...envelope, id: 'e1' }],
    }));
    const alt = await bootBridge();
    expect(alt.envelopeOf('t1')?.id).toBe('e1');

    vi.resetModules();
    vi.doMock('../data/audio.ts', () => ({
      TRACK_AUDIO: { t1: { src: '/a.mp3', envelope: 'e9' } },
      audioOf: (id: string) => (id === 't1' ? { src: '/a.mp3', envelope: 'e9' } : undefined),
      envelopeOf: (key: string) => (key === 'e9' ? envelope : undefined),
    }));
    const fn = await bootBridge();
    expect(fn.envelopeOf('t1')?.peaks).toBe(peaks);
  });

  it('peaks 非法（过短 / 非数值 / 空）时视为不可用，交由调用方回落', async () => {
    const TRACK_AUDIO: Record<string, { src: string; envelope: unknown }> = {
      short: { src: '/a.mp3', envelope: { ...envelope, id: 'short', peaks: [0.2, 0.9, 1] } },
      junk: {
        src: '/b.mp3',
        envelope: {
          ...envelope,
          id: 'junk',
          peaks: Array.from({ length: 80 }, (_, i) => (i < 74 ? Number.NaN : 0.5)),
        },
      },
      empty: { src: '/c.mp3', envelope: { ...envelope, id: 'empty', peaks: [] } },
    };
    vi.doMock('../data/audio.ts', () => ({
      TRACK_AUDIO,
      audioOf: (id: string) => TRACK_AUDIO[id],
    }));
    const bridge = await bootBridge();

    expect(bridge.peaksOf('short')).toBeUndefined();
    expect(bridge.peaksOf('junk')).toBeUndefined();
    /* 空 peaks 连包络都不算可用 */
    expect(bridge.envelopeOf('empty')).toBeUndefined();
    /* 但 src 依然可用：包络坏了不该顺手丢掉音源 */
    expect(bridge.audioSrcOf('short')).toBe('/a.mp3');
    expect(bridge.audioSrcOf('empty')).toBe('/c.mp3');
  });

  it('契约补充：beats / bpm / sections 整体缺席也算可用包络', async () => {
    const bare = { id: 't1', dur, fps, peaks };
    const TRACK_AUDIO: Record<string, { src: string; envelope: typeof bare }> = {
      t1: { src: '/assets/audio/t1.mp3', envelope: bare },
    };
    vi.doMock('../data/audio.ts', () => ({ TRACK_AUDIO, audioOf: (id: string) => TRACK_AUDIO[id] }));
    const bridge = await bootBridge();
    expect(bridge.envelopeOf('t1')?.peaks).toBe(peaks);
    expect(bridge.peaksOf('t1')).toHaveLength(Math.round(dur * fps));
  });

  it('audio.ts 缺席或内部 mp3 没生成齐：不抛错，全部走回落', async () => {
    /* 复刻 vite 转换期那句 "Failed to resolve import ../assets/audio/t5.mp3" */
    vi.doMock('../data/audio.ts', () => {
      throw new Error('Failed to resolve import "../assets/audio/t5.mp3" from "src/data/audio.ts"');
    });
    const bridge = await import('./audioAssets');
    await expect(bridge.loadAudioAssets()).resolves.toBeUndefined();
    expect(bridge.audioAssetsAvailable()).toBe(false);
    expect(bridge.audioSrcOf('t1')).toBeUndefined();
    expect(bridge.envelopeOf('t1')).toBeUndefined();
    expect(bridge.peaksOf('t1')).toBeUndefined();
  });

  it('生成物只求值一次；订阅者拿到一次通知，退订后不再通知', async () => {
    let evaluations = 0;
    vi.doMock('../data/audio.ts', () => {
      evaluations += 1;
      return inlineContract();
    });
    const bridge = await import('./audioAssets');
    await Promise.all([bridge.loadAudioAssets(), bridge.loadAudioAssets()]);
    await bridge.loadAudioAssets();
    expect(evaluations).toBe(1);

    /* 已装载完再订阅也要补一次，否则晚挂的 effect 永远等不到 */
    const cb = vi.fn();
    const off = bridge.subscribeAudioAssets(cb);
    expect(cb).toHaveBeenCalledTimes(1);
    await bridge.loadAudioAssets();
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    bridge.subscribeAudioAssets(() => {
      throw new Error('订阅者抛错不该打断桥');
    });
    await expect(bridge.loadAudioAssets()).resolves.toBeUndefined();
    expect(bridge.audioSrcOf('t1')).toBe('/assets/audio/t1.mp3');
  });

  it('TRACKS[].wave 优先真包络且身份稳定，资产缺席时回落 makeWave(128)', async () => {
    vi.doMock('../data/audio.ts', () => inlineContract());
    await bootBridge();
    const { TRACKS } = await import('../data/music');
    const first = TRACKS[0];
    expect(first.id).toBe('t1');
    expect(first.wave).toEqual(peaks);
    /* 稳定身份：WaveProgress 的 useMemo 依赖它，每帧新数组会让竖条整列重建 */
    expect(first.wave).toBe(first.wave);

    vi.resetModules();
    vi.doMock('../data/audio.ts', () => {
      throw new Error('no assets');
    });
    const fallback = await import('../data/music');
    expect(fallback.TRACKS[0].wave).toHaveLength(128);
    expect(fallback.TRACKS[0].wave).toBe(fallback.TRACKS[0].wave);
  });
});

/** 时钟装载契约：onTrackAudioReady(id, cb(src, envelope)) */
function deferred() {
  let resolve: (v: void) => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('audioAssets · onTrackAudioReady 装载契约', () => {
  it('src 已在位：同步回调一次，带上 audio.ts 里的内联包络', async () => {
    vi.doMock('../data/audio.ts', () => inlineContract());
    const bridge = await bootBridge();
    const cb = vi.fn();
    const off = bridge.onTrackAudioReady('t1', cb);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0][0]).toBe('/assets/audio/t1.mp3');
    expect((cb.mock.calls[0][1] as { peaks: number[] }).peaks).toBe(peaks);
    /* 退订安全：已同步触发过，再调用也只是 no-op */
    expect(() => off()).not.toThrow();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('有 src 但包络缺席/非法：仍然回调，envelope 给 undefined，交由时钟回落', async () => {
    const TRACK_AUDIO: Record<string, { src: string; envelope?: unknown }> = {
      t3: { src: '/assets/audio/t3.mp3' },
      t4: { src: '/assets/audio/t4.mp3', envelope: { id: 't4', dur: 20, fps, peaks: [] } },
    };
    vi.doMock('../data/audio.ts', () => ({ TRACK_AUDIO, audioOf: (id: string) => TRACK_AUDIO[id] }));
    const bridge = await bootBridge();
    const cb = vi.fn();
    bridge.onTrackAudioReady('t3', cb);
    expect(cb).toHaveBeenCalledWith('/assets/audio/t3.mp3', undefined);
    const bare = vi.fn();
    bridge.onTrackAudioReady('t4', bare);
    /* 内联给了却不可用：不再回头查表（避免把别的曲目当成它的包络） */
    expect(bare).toHaveBeenCalledWith('/assets/audio/t4.mp3', undefined);
  });

  it('查不到的 id：不回调，退订不抛错（时钟继续用兜底时钟）', async () => {
    vi.doMock('../data/audio.ts', () => inlineContract());
    const bridge = await bootBridge();
    const cb = vi.fn();
    const off = bridge.onTrackAudioReady('t9', cb);
    expect(cb).not.toHaveBeenCalled();
    expect(() => off()).not.toThrow();
  });

  it('资产晚到：装载完成后恰好回调一次，退订后不再补发', async () => {
    const gate = deferred();
    vi.doMock('../data/audio.ts', async () => {
      await gate.promise;
      return inlineContract();
    });
    const bridge = await import('./audioAssets');
    const cb = vi.fn();
    const off = bridge.onTrackAudioReady('t1', cb);
    /* 还没解析完：既不该回调，也不该把界面标成「有资产」 */
    expect(cb).not.toHaveBeenCalled();
    expect(bridge.audioSrcOf('t1')).toBeUndefined();
    gate.resolve();
    await bridge.loadAudioAssets();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0][0]).toBe('/assets/audio/t1.mp3');
    off();
    await bridge.loadAudioAssets();
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
