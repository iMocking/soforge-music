import { useLayoutEffect } from 'react';
import { usePlayerStore } from '../store/playerStore';

/* 海报 / 氛围双态阈值：虚化 ≤ 24px 视为「满版海报」（封面基本清晰、局部压暗），
   > 24px 视为「氛围虚化」（设计稿最初的糊化成氛围色的观感）。
   24 是实测分界：再大就开始丢失人物与伞面的细节，再小则噪点与压缩痕迹变明显。 */
export const POSTER_BLUR_MAX_PX = 24;

/* 氛围态档位：规范板演示的是设计稿最初的「满版虚化封面背景」（design/README.md），
   故进入规范板时显式写死一个 >24px 的虚化，而不是只删掉内联值——
   删掉内联会落回出厂 --art-blur: 8px，规范板就会带上海报观感。 */
export const AMBIENT_BLUR_PX = 64;

/* 把播放器偏好轴同步到 html[data-*] 与 --art-blur；切回播放器时重新应用 */
export function usePlayerTheme() {
  const theme = usePlayerStore((s) => s.theme);
  const accent = usePlayerStore((s) => s.accent);
  const fx = usePlayerStore((s) => s.fx);
  const motion = usePlayerStore((s) => s.motion);
  const density = usePlayerStore((s) => s.density);
  const wave = usePlayerStore((s) => s.wave);
  const blur = usePlayerStore((s) => s.blur);
  const view = usePlayerStore((s) => s.view);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-accent', accent);
    root.setAttribute('data-fx', fx ? 'on' : 'off');
    root.setAttribute('data-motion', motion ? 'off' : 'on');
    root.setAttribute('data-density', density);
    root.setAttribute('data-wave', wave);
    /* poster 决定压暗层是否参与绘制，view 决定歌词中带：两轴都必须随 store 重放，
       否则从规范板返回播放器时会残留 off 态 */
    root.dataset.poster = blur <= POSTER_BLUR_MAX_PX ? 'on' : 'off';
    root.dataset.view = view;
    root.style.setProperty('--art-blur', `${blur}px`);
  }, [theme, accent, fx, motion, density, wave, blur, view]);
}
