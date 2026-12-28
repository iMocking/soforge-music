/**
 * 曲库真源 → `#soAudio` 的取流绑定（store 侧唯一出口）。
 *
 * 为什么单独一个文件：装载动作本身归 `hooks/usePlayerClock.ts`（全站唯一时钟，
 * 见它 121-160 行的装载契约），这里只回答两个问题——
 *  1. **这一首的音源地址是什么**：本地演示曲目用构建期 mp3（`audioSrcOf`，由时钟自己走），
 *     远端曲目用后端同源取流地址 `remote.stream`（`/api/v1/tracks/:id/stream?source=`），
 *     浏览器按 `X-Stream-Mode` 自己跟随 302 或吃 200 转发，前端不需要区分三种出口。
 *  2. **`crossOrigin` 有没有在装载之前写好**：`createMediaElementSource` 一旦接上 WebAudio 图谱，
 *     未在 CORS 模式下取到的跨域音频按规范只能输出**纯静音**——进度照走、电平恒零，
 *     刚验收过的音浪/唱片律动会一起废掉。而 `crossOrigin` 事后改属性不生效，必须在
 *     `node.load()` 之前。`App.tsx` 里的 `<audio id="soAudio">` 没有写这个属性，
 *     所以远端装载前由这里补一次（幂等）。
 *
 * 只对远端曲目动手：本地曲目一律直接返回 `reason:'local'`，绝不与既有的资产装载抢方向。
 */

import { remoteOf, type RemoteTrack } from '../lib/trackBridge';
import { audioEngine, type EngineState } from '../lib/audioEngine';
import type { Track } from '../data/music';

/** 绑定结果：`bound` 为真时 `src` 就是已经写进元素的地址 */
export interface BindResult {
  bound: boolean;
  reason: 'ok' | 'local' | 'no-stream' | 'no-element';
  id: string;
  src: string;
  /** 引擎终态；只有 'ready' 是真的在出声（'suspended' 是有进度没声音） */
  state?: EngineState;
}

/**
 * 把元素切进匿名 CORS 模式。**必须在任何 loadTrack / node.load() 之前**调用，
 * 且必须在同一个元素上（`audioEngine.attach` 换元素后属性跟着新元素，这里读的是当前那个）。
 * 没有元素（SSR / 还没挂载）就是 no-op。
 */
export function primeStreamCORS(): boolean {
  const node = audioEngine.getElement();
  if (!node) return false;
  if (node.crossOrigin !== 'anonymous') node.crossOrigin = 'anonymous';
  return true;
}

/** 这条曲目的取流地址与引擎键；本地演示曲目回 null（它走构建期 mp3，不归这里管） */
export function streamSourceOf(track: Track | undefined | null): { id: string; src: string } | null {
  if (!track) return null;
  const meta = remoteOf(track) as RemoteTrack['remote'] | undefined;
  if (!meta) return null;
  if (!meta.stream) return null;
  /* 键用 remote.key（`source:id`）：引擎靠它做「同曲重复装载 no-op」判定 */
  return { id: meta.key || track.id, src: meta.stream };
}

/**
 * 装载一条远端曲目：先开 CORS，再给引擎显式 src。不负责起播（起播见 `playBoundTrack`，
 * 它要把引擎终态还给调用方判 'blocked' / 'suspended'）。
 * 返回 `reason:'local'` 表示这首该由既有的资产装载负责，这里什么都没做。
 */
export function bindTrackAudio(track: Track): BindResult {
  const source = streamSourceOf(track);
  if (!source) return { bound: false, reason: 'local', id: track?.id ?? '', src: '' };
  const node = audioEngine.getElement();
  if (!node) return { bound: false, reason: 'no-element', id: source.id, src: source.src };
  /* 顺序是硬要求：crossOrigin 写晚一拍，load() 已经按非 CORS 发起了请求 */
  primeStreamCORS();
  audioEngine.loadTrack(source.id, source.src);
  const bound = audioEngine.getLoadedTrackId() === source.id;
  return { bound, reason: bound ? 'ok' : 'no-element', id: source.id, src: source.src };
}

/**
 * 装载并起播（`state` 是引擎终态）。
 * 口径：拿不到 'ready' 就不该显示成「正在播放」——`suspended` 是「有进度没声音」，
 * `blocked` 是等用户手势，两者都要在界面上说得不一样（原 `useRealCatalog` 孤岛已退役）。
 */
export async function playBoundTrack(track: Track): Promise<{ result: BindResult; state: EngineState }> {
  const result = bindTrackAudio(track);
  if (!result.bound) return { result, state: audioEngine.getState() };
  const state = await audioEngine.play();
  return { result: { ...result, state }, state };
}
