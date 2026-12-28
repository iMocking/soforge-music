/**
 * 唱片旋转：**Web Animations API 驱动的合成层动画**（替代原先 `.disc` 上的 CSS `animation: spin`）。
 *
 * 为什么换：被旋转的 `.disc` 自己带 `overflow:hidden + border-radius:50%` 的圆形裁剪，
 * 里面还叠着 `repeating-radial-gradient` 纹路和 `mix-blend-mode: overlay`，Chrome 很难把它提成
 * 纯合成层，于是每帧回主线程重绘；而本项目每帧都会往 `documentElement` 写 `--lvl-*`
 * （见 useAudioLevels.writeLevelVars），波形约 190 根 `.wave__bar` 各自 `calc()` 消费这些变量，
 * 主线程样式失效 + 重绘一挤，旋转就掉帧；页面被遮挡 / 冻结时主线程再被节流，回到前台表现为
 * 角度突变与顿挫。现在旋转发生在**只含封面纹理的内层 `.disc__spin`** 上：
 * 裁剪与圆角留在不动画的外层 `.disc`，纹路跟着内层一起转（它是同心圆，旋转在视觉上等价），
 * 于是内层是一张干净的、被 `will-change: transform` 提升的纹理，rotate 由合成器自己的时间线推进，
 * 主线程再忙也拖不住它。
 *
 * 属性边界：WAAPI 只写 `transform: rotate()`，且作用元素上**没有任何其它 transform**，
 * 所以用默认的 `composite: 'replace'` 即可；拍点脉冲在祖先 `.disc-halo` 上（`scale(--lvl-beat)`），
 * 两层是不同元素，天然不互相覆盖。
 */

import { useEffect, useRef, type RefObject } from 'react';
import { usePlayerStore } from '../store/playerStore';
import { levelsFrozen } from './useAudioLevels';

/**
 * 每圈毫秒数。与 tokens.css 的 `--d-spin`（CSS 兜底动画的周期）同值，
 * 由 useDiscSpin.test.tsx 的同步用例守着，改一边就会红。
 */
export const DISC_SPIN_MS = 24_000;

/** 旋转层的选择器（hook 与组件共用，避免拼写漂移） */
export const DISC_SPIN_SELECTOR = '.disc__spin';

/**
 * JS 写在旋转层上的接管标记，两个取值都会让 CSS 关掉同属性的兜底动画（两套动画不叠加）：
 *  - `waapi`：WAAPI 正在驱动旋转；
 *  - `off`：JS 判定应当定格（动效开关 / 写真模式）。必须显式写出来，因为 CSS 的
 *    `html[data-motion="off"]` 这类总开关依赖 `usePlayerTheme` 往 `<html>` 写属性，
 *    而规范板页面会在自己的 layout effect 里硬写 `data-motion="on"`——只靠属性移除，
 *    CSS 兜底会在冻结后接棒继续转。
 */
export const SPIN_TAKEOVER_ATTR = 'data-spin';
export const SPIN_TAKEOVER_VALUE = 'waapi';
export const SPIN_OFF_VALUE = 'off';

/** 关键帧：只动 transform，起点终点等价（360deg ≡ 0deg），无限次线性循环 */
export const DISC_SPIN_KEYFRAMES: readonly Keyframe[] = [
  { transform: 'rotate(0deg)' },
  { transform: 'rotate(360deg)' },
];

export interface DiscSpinState {
  /** 该不该转（动效开关、写真模式）——false 时撤销动画并释放合成层 */
  enabled: boolean;
  /** 转的话是不是正在播——false 时 pause()，保留相位 */
  running: boolean;
}

export interface DiscSpinHandle {
  /** 幂等地把状态机推进到目标态；不重建动画，因此暂停 / 恢复不会把唱片掰回起点 */
  sync(state: DiscSpinState): void;
  destroy(): void;
  readonly animation: Animation | null;
}

/** 环境是否支持 WAAPI（jsdom 需桩、老浏览器为 false → 走 CSS 兜底） */
export function supportsWebAnimations(el?: Element | null): boolean {
  const host = el ?? (typeof Element !== 'undefined' ? Element.prototype : null);
  return typeof (host as Element | null)?.animate === 'function';
}

/**
 * 该不该转：
 *  - `levelsFrozen()` 统一口径（store 的 `motion === true` 即「关闭动效」、`fx === false`、
 *    系统 `prefers-reduced-motion: reduce`）——只冻视觉，音频不受影响；
 *  - 写真 / 海报模式（`.np--photo` 祖先）不转：与 CSS 用**同一个选择器**判定，不会出现两边语义漂移。
 */
export function discSpinEnabled(el: Element | null): boolean {
  if (!el) return false;
  if (levelsFrozen()) return false;
  if (el.closest('.np--photo')) return false;
  return true;
}

/**
 * 在旋转层上建一个状态机。调用方负责在卸载时 `destroy()`。
 * 降级链：WAAPI 不可用 → 什么都不建，`.disc__spin` 的 CSS `animation: spin` 继续兜底
 * （含 `.is-paused` 的 `animation-play-state: paused` 语义）。
 */
export function createDiscSpin(el: HTMLElement, opts: { durationMs?: number } = {}): DiscSpinHandle {
  const duration = typeof opts.durationMs === 'number' && opts.durationMs > 0 ? opts.durationMs : DISC_SPIN_MS;
  let anim: Animation | null = null;
  let destroyed = false;

  function ensure(): Animation | null {
    if (anim) return anim;
    if (!supportsWebAnimations(el)) return null;
    anim = el.animate(DISC_SPIN_KEYFRAMES as Keyframe[], {
      duration,
      iterations: Infinity,
      easing: 'linear',
    });
    /* 1) 关掉 CSS 兜底动画（同属性两套动画是浪费，语义也含混）
       2) 内联再写一次 will-change：样式表迟到或测试环境里 CSS 不参与计算时，
          合成层提示也必须在这一刻就位 */
    el.setAttribute(SPIN_TAKEOVER_ATTR, SPIN_TAKEOVER_VALUE);
    el.style.willChange = 'transform';
    return anim;
  }

  function release(): void {
    el.removeAttribute(SPIN_TAKEOVER_ATTR);
    el.style.willChange = '';
  }

  function sync(state: DiscSpinState): void {
    if (destroyed) return;
    if (!state.enabled) {
      if (anim) {
        anim.cancel();
        anim = null;
      }
      el.style.willChange = '';
      /* 定格：撤掉合成层提示，同时用 off 值把 CSS 兜底一起按住，避免它接棒转起来 */
      el.setAttribute(SPIN_TAKEOVER_ATTR, SPIN_OFF_VALUE);
      return;
    }
    const a = ensure();
    if (!a) return; // 无 WAAPI：CSS 兜底，无需（也无法）由 JS 控制
    if (state.running) {
      if (a.playState !== 'running') a.play();
    } else if (a.playState !== 'paused') {
      a.pause();
    }
  }

  return {
    sync,
    destroy() {
      destroyed = true;
      if (anim) {
        anim.cancel();
        anim = null;
      }
      release();
    },
    get animation() {
      return anim;
    },
  };
}

/**
 * 把旋转层挂到 store 的播放 / 动效轴上。
 *
 * `followPlaying`：播放器为 true（暂停即定格）；规范板的演示盘是纯设计稿元素、不在 `.app.is-paused`
 * 子树里，历史上就是一直转的，故传 false 保持原观感。
 *
 * 失焦 / 遮挡策略（验收标准 4）——**选「让合成层继续跑」而不是 hidden 时 pause()**：
 *  1. `visibilitychange → hidden` 期间浏览器根本不出帧，running 的合成动画不耗电，
 *     而 pause() + play() 反而把相位与真实时间脱钩；
 *  2. 回到 visible 时**刻意不把 `currentTime` 对齐到音频时钟**：唱片没有基准朝向，
 *     对齐本身就会制造一次可见的角度跳变，保持引擎算出的绝对相位才是「不回弹、不突然加速」；
 *  3. 真正的兜底是「重挂」：某些引擎（含 CDP 把 lifecycleState 打成 frozen 的路径）会在休眠时
 *     把动画留在 paused / idle 而不自愈，所以 visible 回来时补一次 sync；
 *  4. Page Lifecycle 的 `freeze` 是另一回事——它会停掉文档时间线，这里显式 pause() 锁住相位，
 *     `resume` 时再 play()，从离开的那一刻接着转。
 */
export function useDiscSpin(
  spinRef: RefObject<HTMLElement | null>,
  opts: { followPlaying?: boolean } = {},
): void {
  const followPlaying = opts.followPlaying ?? true;
  /* 只订阅标量轴：time 每 tick 都变，绝不能进依赖 */
  const playing = usePlayerStore((s) => s.playing);
  const photo = usePlayerStore((s) => s.photo);
  const motion = usePlayerStore((s) => s.motion);
  const fx = usePlayerStore((s) => s.fx);
  const refreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = spinRef.current;
    if (!el) return;
    const spin = createDiscSpin(el);
    const apply = (): void =>
      spin.sync({
        enabled: discSpinEnabled(el),
        running: followPlaying ? usePlayerStore.getState().playing : true,
      });
    refreshRef.current = apply;
    apply();

    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') return; // 继续跑，见上方策略注释
      apply(); // 回到前台：只为「被引擎留在 paused/idle」兜底
    };
    const onFrozen = (): void => spin.sync({ enabled: discSpinEnabled(el), running: false });
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('freeze', onFrozen);
    document.addEventListener('resume', apply);
    window.addEventListener('pageshow', apply);

    let mq: MediaQueryList | null = null;
    const onMotionPref = (): void => apply();
    try {
      mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      mq.addEventListener?.('change', onMotionPref);
    } catch {
      mq = null;
    }

    return () => {
      refreshRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('freeze', onFrozen);
      document.removeEventListener('resume', apply);
      window.removeEventListener('pageshow', apply);
      mq?.removeEventListener?.('change', onMotionPref);
      spin.destroy();
    };
  }, [spinRef, followPlaying]);

  /* 状态轴变化只 sync、不重建：重建会把 currentTime 归零，暂停一下就跳回起点 */
  useEffect(() => {
    refreshRef.current?.();
  }, [playing, photo, motion, fx]);
}
