/**
 * 阶段 2 的接入缝：真实音频 + 构建期预计算的振幅包络。
 *
 * mp3 由 `npm run gen:audio`（`scripts/gen-audio.mjs`）在本地合成，包络来自同一次合成的
 * PCM，因此两者天然对齐。这里只做静态注册，不做运行期逻辑——运行时请走
 * `src/lib/audioAssets.ts`（阶段 2 侧唯一入口）。
 *
 * 新增/删除曲目时要同步这里的 import。
 */
import t1mp3 from '../assets/audio/t1.mp3';
import t2mp3 from '../assets/audio/t2.mp3';
import t3mp3 from '../assets/audio/t3.mp3';
import t4mp3 from '../assets/audio/t4.mp3';
import t5mp3 from '../assets/audio/t5.mp3';
import t6mp3 from '../assets/audio/t6.mp3';
import t7mp3 from '../assets/audio/t7.mp3';
import t8mp3 from '../assets/audio/t8.mp3';
import { ENVELOPES, type TrackEnvelope } from './envelopes';

export interface TrackAudio {
  /** Vite 处理后的 mp3 URL */
  src: string;
  /** 与 src 同一次合成得到的包络 */
  envelope: TrackEnvelope;
}

const SRC: Record<string, string> = {
  t1: t1mp3,
  t2: t2mp3,
  t3: t3mp3,
  t4: t4mp3,
  t5: t5mp3,
  t6: t6mp3,
  t7: t7mp3,
  t8: t8mp3,
};

/** id → 音频资产；包络缺席（还没跑 gen:audio）的曲目不进表 */
export const TRACK_AUDIO: Record<string, TrackAudio> = {};
for (const [id, src] of Object.entries(SRC)) {
  const envelope = ENVELOPES[id];
  if (envelope) TRACK_AUDIO[id] = { src, envelope };
}

export function audioOf(id: string): TrackAudio | undefined {
  return TRACK_AUDIO[id];
}
