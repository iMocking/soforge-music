/**
 * 预览音泳道的资源声明：只覆盖 .wav。
 * 阶段 1 的 .mp3 声明在 types/assets.d.ts，这里重复声明会让 TS 报「Duplicate identifier」。
 */
declare module '*.wav' {
  const src: string;
  export default src;
}
