/**
 * 阶段 1 音频资产模块声明。
 *
 * `tsconfig.app.json` 的 `types` 只列了 `vite/client`，而 `src/data/audio.ts` 要裸
 * `import url from '../assets/audio/t1.mp3'`；这里显式给出 `*.mp3` 的默认导出类型，
 * 让 `npm run typecheck` 不依赖 vite/client 的具体版本也能过。
 *
 * 注意：`.wav` 由 `types/preview-assets.d.ts` 声明，不要在这里重复 declare ——
 * 同名成员在合并的 ambient module 里会触发「Duplicate identifier」。
 */
declare module '*.mp3' {
  const src: string;
  export default src;
}
