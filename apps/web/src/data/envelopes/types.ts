/**
 * 构建期预计算的振幅包络契约（数值由 scripts/gen-audio.mjs 从合成 PCM 里量出来）。
 * 改字段要同步改生成器；阶段 2 的 src/lib/audioAssets.ts 有一份结构等价的声明。
 */

export type SectionLabel = 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro';

export interface TrackEnvelopeSection {
  /** 段落起点（秒），对齐 data/music.ts 的歌词行时间戳 */
  t: number;
  label: SectionLabel;
  /** 该段 peaks 的平均值，0..1 */
  energy: number;
}

export interface TrackEnvelope {
  /** 曲目 id，如 't1' */
  id: string;
  /** 曲目秒数，与 data/music.ts 的 dur 一致 */
  dur: number;
  /** 包络采样率（Hz），固定 4 ⇒ 每 250ms 一个 peak */
  fps: number;
  /** length === Math.round(dur * fps)，0..1，整曲归一化到 max === 1 */
  peaks: number[];
  /** 每一拍的绝对秒数，严格升序，全部落在 [0, dur) */
  beats: number[];
  bpm: number;
  sections: TrackEnvelopeSection[];
}
