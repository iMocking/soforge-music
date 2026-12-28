/**
 * 频谱画布宿主：把 `lib/spectrumViz` 接到播放器的音浪那一行。
 *
 * 组件只做宿主该做的四件事——**量尺寸、喂状态、推帧、写 `html[data-viz-live]`**，
 * 数值与画法都在内核里（可脱开 DOM 单测）。算法出处见 `lib/spectrumViz.ts` 的头注释。
 *
 * 逐帧驱动**不新建 rAF**：`hooks/useAudioLevels` 是全应用唯一一条动画循环，并已为
 * 「每帧要拿数值本身」的消费侧开了 `subscribeLevels` 接缝（波浪线脊线的逐点重画用的就是它），
 * 画布是这条循环上的又一个消费者。冻结态那条循环只通知一帧，所以另挂一条 store 订阅补
 * seek / 换曲 / 关炫彩这些「没有新帧也得重画」的唤醒；两者共用同一个 `tick()`。
 *
 * 为什么量的是父级 `.wave` 而不是画布自己：画布在「频谱还没接管这一行」时是
 * `display:none`（见 viz.css 的 `html[data-viz-live]` 那一闸），此时它自己的
 * `getBoundingClientRect()` 恒为 0——用它定尺寸就永远起不来（量不到 ⇒ 不接管 ⇒ 还是量不到）。
 * 父级 `.wave` 一直在布局里，`width − 左右内边距` 就是 `.wave__bars` 的宽度（那条是
 * `width: 100%`），行高则直接读 `--wave-h`：46px / 窄档 34px / `.dock--slim` 26px 三档
 * 都由这一根轴级联下来，不必在样式表里再抄一份高度。
 *
 * 与 CSS 那排静态柱的关系是**互斥接管**，不是叠加：内核读不到真谱（无音频图、
 * AudioContext 被策略拦住、帧耗时降到停画）时把 `data-viz-live` 落回 0，静态柱回来顶着，
 * 这一行始终看得见已播底色（seek 不在这里，在右栏那根进度线 `components/SeekLine.tsx`；
 * 画布自己是 `aria-hidden` 的孩子，不参与可访问性树）。
 */

import { useEffect, useRef } from 'react';
import { levelsFrozen, subscribeLevels, useAudioLevels } from '../hooks/useAudioLevels';
import { audioEngine } from '../lib/audioEngine';
import { clamp } from '../lib/format';
import { buildPalette, createSpectrumEngine, playedHeadIndex, skinKey, type SpectrumPalette } from '../lib/spectrumViz';
import { currentTrackOf, playDurationOf, usePlayerStore } from '../store/playerStore';

/** 时间基准复位值（0 = 下一帧按首帧算 dt；冻结后恢复、跨后台周期都用它） */
const NO_TS = 0;
/** 拿不到时间基准时的名义帧长（60fps） */
const FIRST_DT = 16;

export function SpectrumCanvas() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /* 挂在电平循环上就要保证那条循环在跑；引用计数，与页面其它消费者叠加为零成本 */
  useAudioLevels();

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const row = host?.parentElement;
    if (!host || !canvas || !row) return;

    /* 拿不到 2d 上下文（老浏览器、jsdom 无 canvas 包）就整个不启动：
       这一行留在 CSS 静态柱上，行为与落码前一致，不订阅也不报错。 */
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const g = ctx;

    const engine = createSpectrumEngine({ read: (out) => audioEngine.readSpectrum(out) });
    let last = NO_TS;
    let needMeasure = true;
    /* 调色板解析一次，换肤（data-theme / data-accent）才重解析——探针每帧跑就本末倒置了 */
    let palette: SpectrumPalette | null = null;
    let paletteKey = '';
    /* 冻结态只画一张静帧：换肤、换尺寸、换曲、挪播放头才重画（与 viz.js 的 stillKey 同思路，
       只是这里多了包络与进度两个轴——静止帧的内容确实会随它们变） */
    let stillKey = '';
    let trackId = '';

    const paletteOf = (): SpectrumPalette => {
      const key = skinKey();
      if (!palette || key !== paletteKey) {
        paletteKey = key;
        palette = buildPalette();
      }
      return palette;
    };

    /**
     * 频谱有没有接管这一行。写的是**字符串**而不是「变化才写」：这样首帧就把 `0` 落上，
     * 调试时能在 `<html>` 上直接读到「现在是静态柱」，别的脚本擦掉也会补回来
     * （设计稿 viz.js:584 只在值不同的时候写，未接管前该轴是缺省的——对 CSS 两形制等价，
     * 落码这里取「永远显式」，与 README 里登记的其它 `<html>` 状态轴一致）。
     * CSS 靠它决定还画不画那排静态柱，所以画布没起来时必须交还；卸载也要交还，
     * 否则留一个 1 在 `<html>` 上，静态柱被隐藏而画布已经没了，那一行就空了。
     */
    const setLive = (on: boolean): void => {
      const want = on ? '1' : '0';
      if (document.documentElement.dataset.vizLive !== want) document.documentElement.dataset.vizLive = want;
    };

    const sizeTo = (): boolean => {
      const rect = row.getBoundingClientRect();
      const cs = window.getComputedStyle(row);
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      let w = rect.width - pad;
      if (!(w > 0)) w = row.clientWidth - pad;
      const h = parseFloat(cs.getPropertyValue('--wave-h')) || 0;
      if (!engine.setViewport(w, h, window.devicePixelRatio || 1)) return false;
      /* 只在真的变了才写回位图尺寸：赋 canvas.width 会清屏并重置上下文状态 */
      if (canvas.width !== engine.bitmapWidth || canvas.height !== engine.bitmapHeight) {
        canvas.width = engine.bitmapWidth;
        canvas.height = engine.bitmapHeight;
      }
      needMeasure = false;
      stillKey = '';
      return true;
    };

    const paintStill = (key: string): void => {
      if (key === stillKey) return;
      stillKey = key;
      engine.poseStill();
      /* 变换由内核按 dpr 自己设，这里不预置 */
      engine.paint(g, paletteOf());
    };

    /** 一帧（或一次唤醒）该做的事：判闸门 → 量尺寸 → 喂进度与包络 → 推时间或摆静帧 */
    const tick = (): void => {
      const st = usePlayerStore.getState();
      /* 波浪线形态那一行交给 SVG 包络（既有规则 html[data-wave="line"] .wave__bars{display:none}），
         画布整块撤下，也别在一块不可见的画布上每帧读一遍谱 */
      if (st.wave === 'line') {
        setLive(false);
        return;
      }
      /* 关掉炫彩时 viz.css 把画布整块 display:none。这一刻**必须**交还静态柱：接管标志还留在 1
         会把 `.wave__bars` 一起隐藏，那一行就既没画布也没柱子（空白一条）。
         注意这里不能用 levelsFrozen() 代替——它还包含「减弱动效」，而减弱动效下静帧仍然是
         画布在表达，不交还（与设计稿 frame() 里那句 setLive(fx !== 'off') 同一口径）。 */
      if (!st.fx) {
        setLive(false);
        return;
      }
      if (needMeasure && !sizeTo()) {
        setLive(false);
        return;
      }
      const track = currentTrackOf(st);
      /* 换曲（含换源后重建音频图）清零 AGC 与平滑态：上一首的均值会把新 spectrum 压平好几秒 */
      const id = track?.id ?? '';
      if (id !== trackId) {
        trackId = id;
        engine.reset();
        stillKey = '';
      }
      const total = playDurationOf(st);
      /* total 拿不到时传 -1 = 不按进度分色（整排按已播着色），而不是假装在 0 秒 */
      const ratio = track && total > 0 ? clamp(st.time / total, 0, 1) : -1;
      engine.setProgress(ratio);
      /* 静止包络就是 CSS 静态柱的柱高真源（track.wave，逐条 0..1）——暂停/冻结时回落给它，
         这一行才不会从「波形」变成「一条平地」 */
      engine.setEnvelope(track?.wave?.length ? track.wave : null);

      if (levelsFrozen()) {
        /* 减弱动效（store.motion 轴 / 系统 prefers-reduced-motion）：不推时间，只摆一张静帧。
           有静止包络可摆才接管，否则交还静态柱——平地不是「这首歌的波形」。
           去重键里带上播放头那一档：这一行的底色就是进度反馈，冻结态下 seek 也得看得见 */
        last = NO_TS;
        if (!engine.ok || !track?.wave?.length) {
          setLive(false);
          return;
        }
        setLive(true);
        /* 键里用 skinKey() 现读而不是缓存的 paletteKey：首帧解析调色板**之前** paletteKey 还是空串，
           拿它拼键会让第二帧误判成「皮肤变了」而白重画一次 */
        paintStill(`${skinKey()}|${engine.width}x${engine.height}|${id}|${playedHeadIndex(engine.n, ratio)}`);
        return;
      }
      stillKey = '';
      const audible = st.playing && !!track && audioEngine.getState() !== 'blocked';
      const now = performance.now();
      const dt = last === NO_TS ? FIRST_DT : now - last;
      last = now;
      /* 读不到真谱（没接音频图 / 已降到停画）就交还静态柱：本仓不给一条与音频无关的节奏 */
      if (!engine.advance(dt, audible)) {
        setLive(false);
        return;
      }
      setLive(true);
      engine.paint(g, paletteOf());
    };

    /* 观察父级而不是画布：画布没接管时是 display:none，观察它永远不会触发 */
    const onResize = (): void => {
      needMeasure = true;
      /* 动画态下一帧自然会重新量；冻结态没有下一帧，得当场补一张 */
      if (levelsFrozen()) tick();
    };
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(row);
    }
    window.addEventListener('resize', onResize);
    /* store 订阅只补冻结态：动画态的帧由电平循环送来，这里再 tick 一遍就是每帧两下读数 */
    const unsubStore = usePlayerStore.subscribe(() => {
      if (levelsFrozen()) tick();
    });
    const unsubLevels = subscribeLevels(tick);

    return () => {
      unsubLevels();
      unsubStore();
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
      setLive(false);
    };
  }, []);

  return (
    <div className="viz viz--now" ref={hostRef} aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
