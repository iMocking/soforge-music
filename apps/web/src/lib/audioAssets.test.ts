import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 本地音频资产模块（data/audio.ts 与 data/envelopes/）已移除。
 * 这组测试锁定「资产缺席」这一唯一交付形态的桥接契约：
 * 全部读接口安全回落为 undefined，装载与订阅不抛错，播放器走远端取流 / 模拟时钟。
 */
type Bridge = typeof import('./audioAssets');

async function bootBridge(): Promise<Bridge> {
  const mod = await import('./audioAssets');
  await mod.loadAudioAssets();
  return mod;
}

beforeEach(() => {
  vi.resetModules();
});

describe('audioAssets · 本地产物缺席时的回落契约', () => {
  it('没有本地音频资产：不抛错，全部读接口返回 undefined / false', async () => {
    const bridge = await bootBridge();
    expect(bridge.audioAssetsAvailable()).toBe(false);
    expect(bridge.audioSrcOf('t1')).toBeUndefined();
    expect(bridge.envelopeOf('t1')).toBeUndefined();
    expect(bridge.peaksOf('t1')).toBeUndefined();
  });

  it('装载幂等：重复与并发调用都解析为 undefined，不重复求值也不抛错', async () => {
    const bridge = await import('./audioAssets');
    await expect(Promise.all([bridge.loadAudioAssets(), bridge.loadAudioAssets()])).resolves.toEqual([
      undefined,
      undefined,
    ]);
    await expect(bridge.loadAudioAssets()).resolves.toBeUndefined();
    expect(bridge.audioAssetsAvailable()).toBe(false);
  });

  it('订阅者：已装载完立刻补一次，退订不再通知，订阅方抛错不打断桥', async () => {
    const bridge = await bootBridge();
    const cb = vi.fn();
    const off = bridge.subscribeAudioAssets(cb);
    /* 已装载完再订阅也要补一次，否则晚挂的 effect 永远等不到 */
    expect(cb).toHaveBeenCalledTimes(1);
    await bridge.loadAudioAssets();
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    expect(() =>
      bridge.subscribeAudioAssets(() => {
        throw new Error('订阅者抛错不该打断桥');
      }),
    ).not.toThrow();
    expect(bridge.audioSrcOf('t1')).toBeUndefined();
  });

  it('onTrackAudioReady 在资产缺席时不回调，退订安全', async () => {
    const bridge = await import('./audioAssets');
    const cb = vi.fn();
    const off = bridge.onTrackAudioReady('t1', cb);
    await bridge.loadAudioAssets();
    expect(cb).not.toHaveBeenCalled();
    expect(() => off()).not.toThrow();
    expect(cb).not.toHaveBeenCalled();
  });
});
