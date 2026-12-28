/**
 * 远端曲目的取流补装（React 侧唯一入口，放在 store/ 是因为它只读真源、不画界面）。
 *
 * 背景：`hooks/usePlayerClock.ts` 的装载契约是 `audioEngine.loadTrack(track.id)`——不带 src，
 * 靠可选资产表 `audioSrcOf(id)` 查本地音源。远端曲目（`source:id`）在那张表里必然查不到，
 * 引擎于是被标成 `unsupported` 并把元素 src 留空：**队列里看着在播，实际一声不出**。
 * 本模块不重写那条链路，只在它跑完之后补上远端那一首的 src（非远端曲目一律直接返回，不抢方向）。
 *
 * 挂载顺序是契约的一部分：在 `usePlayerClock(...)` **之后**调用本 hook，
 * 同一次 `trackEpoch` 变更里 effect 按声明顺序执行 ⇒ 时钟先把引擎打成 unsupported，
 * 这里再把它扶回真实取流地址。反过来挂（先本 hook 后时钟）就会被 `loadTrack(id)` 的
 * 空 src 覆盖掉，正是这段代码要防的那件事。
 */

import { useEffect } from 'react';
import { audioEngine } from '../lib/audioEngine';
import { currentTrackOf, usePlayerStore } from './playerStore';
import { bindTrackAudio, streamSourceOf } from './audioBind';

/** 是否需要补装：远端曲目 + 引擎没指向它（含被时钟的空装载打回 unsupported 的情况） */
export function needsStreamBind(track: ReturnType<typeof currentTrackOf>): boolean {
  const source = streamSourceOf(track);
  if (!source) return false;
  if (audioEngine.getLoadedTrackId() !== source.id) return true;
  /* 同 id 但 src 是空的：时钟那趟空装载留下的，必须重新写地址 */
  return audioEngine.getState() === 'unsupported';
}

export interface UseCatalogAudioOptions {
  /** 补装后是否顺带起播（默认跟随 store.playing） */
  followPlaying?: boolean;
}

/**
 * 换曲 / 换列表后把远端曲目接进引擎。返回本次是否真的装载了远端音源，便于上层提示。
 */
export function useCatalogAudio(opts: UseCatalogAudioOptions = {}): boolean {
  const trackEpoch = usePlayerStore((s) => s.trackEpoch);
  const playing = usePlayerStore((s) => s.playing);
  const followPlaying = opts.followPlaying !== false;

  const remote = usePlayerStore((s) => streamSourceOf(currentTrackOf(s)) !== null);

  useEffect(() => {
    const state = usePlayerStore.getState();
    const track = currentTrackOf(state);
    if (!track || !needsStreamBind(track)) return;
    const result = bindTrackAudio(track);
    if (!result.bound) return;
    /* 时钟把引擎标成 unsupported 后 rAF 会改用兜底累加时钟：把已走过的秒数接上，
       否则进度条会从 0 重走一遍，听起来却是从中间继续的。 */
    if (state.time > 0) audioEngine.seek(state.time, true);
    if (followPlaying && state.playing) void audioEngine.play();
  }, [trackEpoch, playing, followPlaying, remote]);

  return remote;
}
