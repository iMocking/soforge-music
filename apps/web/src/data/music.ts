import coverMist from '../assets/art/cover-mist.jpg';
import coverNeon from '../assets/art/cover-neon.png';
import coverInk from '../assets/art/cover-ink.png';
import coverAbyss from '../assets/art/cover-abyss.png';
import coverFolk from '../assets/art/cover-folk.png';

export interface LyricLine {
  t: number;
  text: string;
}

export interface TrackSpec {
  codec: string;
  bits: number;
  rate: string;
  extra: string;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  dur: number;
  liked: boolean;
  spec: TrackSpec;
  plays: string;
  lyrics: LyricLine[];
  wave: number[];
}

/** 设计稿封面素材（仅保留打包的 5 张封面图，不再附带 mock 曲目表） */
export const ART = {
  mist: coverMist,
  neon: coverNeon,
  ink: coverInk,
  abyss: coverAbyss,
  folk: coverFolk,
};
