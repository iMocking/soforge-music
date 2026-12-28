import type { LyricLine, Track } from '../data/music';

export function mmss(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatTotalDuration(totalSeconds: number): string {
  const total = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/* 当前行取 t <= time 的最后一条 */
export function lyricIndexAt(lyrics: LyricLine[], time: number): number {
  let idx = 0;
  for (let k = 0; k < lyrics.length; k++) {
    if (lyrics[k].t <= time) idx = k;
    else break;
  }
  return idx;
}

export function fullLyricState(i: number, active: number): string {
  const delta = i - active;
  return { '-2': 'prev2', '-1': 'prev1', '0': 'active', '1': 'next1', '2': 'next2' }[String(delta)] ?? 'far';
}

export function previewLyricState(i: number, active: number): string {
  const delta = i - active;
  return { '-2': 'prev2', '-1': 'prev1', '0': 'active', '1': 'next1', '2': 'next2' }[String(delta)] ?? 'next2';
}

export function wordCountOf(text: string): number {
  let n = 0;
  for (const ch of text) if (ch !== ' ') n++;
  return n;
}

export function karaokeWordCut(track: Track, active: number, time: number): number {
  const line = track.lyrics[active];
  if (!line) return 0;
  const next = track.lyrics[active + 1];
  const t0 = line.t;
  const t1 = next ? next.t : track.dur;
  const p = t1 > t0 ? (time - t0) / (t1 - t0) : 1;
  return Math.floor(p * wordCountOf(line.text));
}

export const LYRIC_MODE_LABEL: Record<string, string> = {
  karaoke: '逐字卡拉OK',
  line: '逐行显示',
  static: '静态歌词',
};
