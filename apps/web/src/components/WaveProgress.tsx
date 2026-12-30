import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { playDurationOf, selectCurrentTrack, usePlayerStore } from '../store/playerStore';
import { levelsFrozen, subscribeLevels, type LevelFrame } from '../hooks/useAudioLevels';
import { clamp, mmss } from '../lib/format';
import {
  buildBars,
  buildWaveLinePath,
  flatRidgePath,
  flatRidgePoints,
  restBars,
  smoothPath,
  waveBandVar,
  waveLinePoints,
  waveLineYAt,
  waveLineYAtPoints,
  WAVE_REST_BAR_PCT,
  WAVE_RIDGE,
  WAVE_RIDGE_BEAT_LIFT,
  WAVE_RIDGE_REST_AMP,
  waveSeed,
} from '../lib/wave';
import { SpectrumCanvas } from './SpectrumCanvas';

/**
 * 静止因子每帧的逼近比例：0.18 ⇒ τ≈90ms（60fps 下约 12 帧走完九成）。
 * 用缓动而不是硬切，是为了让「按下暂停」到「线躺平」之间看得见一个动作——
 * 硬切会读成整排跳一下，缓动读成「落回静止」。
 */
const REST_EASE = 0.18;
/** 逼近到离目标不足这个数就当成到位，免得每帧都在写只差 1e-4 的同一串 `d` */
const REST_EPS = 0.002;

/**
 * 音浪那一行：只表达律动与「已播 / 未播」底色，不再兼做进度条。
 *
 * seek 的命中区、滑杆身份与它那份读数都在右栏那根进度线上
 * （`components/SeekLine.tsx`，填的是 `.np__right-foot` 原来那条 border-top 的位置）。
 * 这里剩下的三件事都还按进度着色：竖条的 `is-played` / `is-head`、SVG 已播层的裁剪宽度、
 * 播放头圆点的 x，以及 `--wave-h` 那一行的读数（`#tCur` / `#tRem`）。
 *
 * **静止口径**：没有在播（暂停 / 停止）或没有曲目时，这一行是**平直**的——竖条整排同一档
 * 高度、波浪线整条贴回基线；只有真在出声才起峰并律动。两形制共用同一个 `rest` 谓词，
 * 于是不会出现「线平了柱还鼓着」。频谱画布那一路的同口径在 `lib/spectrumViz.ts`。
 */
export function WaveProgress() {
  const track = usePlayerStore(selectCurrentTrack);
  const playing = usePlayerStore((s) => s.playing);
  const time = usePlayerStore((s) => s.time);
  const wave = usePlayerStore((s) => s.wave);
  /* 总长口径：拿到 <audio>.duration 就用它，否则回落 track.dur（realDur 由播放时钟写入） */
  const total = usePlayerStore(playDurationOf);

  const waveRef = useRef<HTMLDivElement>(null);
  const idlePathRef = useRef<SVGPathElement>(null);
  const playPathRef = useRef<SVGPathElement>(null);
  const headRef = useRef<SVGCircleElement>(null);
  /* 逐帧写进 DOM 的那组脊线采样点：React 下一次重渲染要沿用同一组几何，
     否则「渲染写静态值 → rAF 写活值」来回打架，已播层与圆点每帧各抖一次。null = 还没跑过帧。 */
  const livePtsRef = useRef<Array<[number, number]> | null>(null);
  /* 静止 = 没在播，或压根没有曲目。注意这里只看 store 的 `playing` 轴，不看电平读数：
     电平还要经过 `computeWaveBands` 的按帧衰减，拿它当判据会让「平直」晚十几帧才落地。 */
  const rest = !playing || !track;
  /* 静止因子（1 = 按包络起峰，0 = 贴回基线）：rAF 每帧缓动它，渲染期读它，两边同一组几何 */
  const restRef = useRef(rest ? WAVE_RIDGE_REST_AMP : 1);
  const amp = restRef.current;

  const ratioRef = useRef(0);
  const [width, setWidth] = useState(0);

  const measure = useCallback(() => {
    const host = waveRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const cs = window.getComputedStyle(host);
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    let w = rect.width - pad;
    if (!(w > 0)) w = host.clientWidth - pad;
    if (!(w > 0)) w = window.innerWidth - 40;
    if (w > 0) setWidth(Math.round(w));
  }, []);

  useEffect(() => {
    measure();
    const host = waveRef.current;
    if (!host) return;
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure());
      ro.observe(host);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  const effectiveWidth = width > 0 ? width : 800;
  const trackId = track?.id ?? '';
  const waveData = track?.wave;
  const seed = useMemo(() => waveSeed(trackId), [trackId]);
  /* 竖条的列数与分带永远按这一行的实际宽度铺满；没有包络可读（曲库为空 / 还没选曲）时
     用 restBars 顶一份同列数的底形，静止那一档高度由下面的 `rest` 统一压平 */
  const bars = useMemo(
    () => (waveData ? buildBars(waveData, effectiveWidth, seed) : restBars(effectiveWidth)),
    [waveData, effectiveWidth, seed],
  );
  /* 静态脊线（未播层与首帧之前的已播层）：x→时间 的那张地图。
     `amp` 进依赖表是因为渲染期与逐帧回路共用同一组几何——静止因子缓动到哪儿，
     React 补写的 `d` 就跟到哪儿，否则中途一次重渲染会把线打回端点值、看着像跳一下 */
  const linePath = useMemo(
    () =>
      waveData
        ? buildWaveLinePath(waveData, effectiveWidth, seed, { amp })
        : flatRidgePath(effectiveWidth),
    [waveData, effectiveWidth, seed, amp],
  );

  const ratio = total > 0 ? clamp(time / total, 0, 1) : 0;
  const lineX = Number((ratio * 1000).toFixed(1));
  ratioRef.current = ratio;
  /* 播放头贴线：沿「当前真正画出来的那条」贝塞尔取 y——活帧在就用活帧的采样点，
     于是 seek 之后、下一帧之前圆点也贴线（拖到某个位置的落点正是最需要它贴线的一刻）。 */
  const livePts = livePtsRef.current;
  const staticLineY = waveData
    ? waveLineYAt(waveData, ratio, effectiveWidth, seed, { amp })
    : WAVE_RIDGE.base;
  const lineY = Number((livePts ? waveLineYAtPoints(livePts, ratio) : staticLineY).toFixed(1));
  const lineD = livePts ? smoothPath(livePts) : linePath;
  const head = bars.length ? Math.min(bars.length - 1, Math.max(0, Math.floor(ratio * bars.length))) : 0;

  /**
   * 把「静止因子 = ampNext」的这一帧写进 DOM。波浪线只能改 `d`（一条 `<path>` 是一个元素，
   * per-x 的高度没有 CSS 变量可用），所以逐帧回路与「冻结态补画」共用这一个出口，公式只有一份。
   *
   * `frame` 为 null = 没有实时电平可喂（冻结态补的那一帧），已播层退回静态地图。
   * 未播层只跟静止因子走、不吃电平——它是「还没播过去的那一段」的形状，跟着一起抖反而读不出
   * 时间位置；于是只在静止因子真的动了的那几帧重写它，稳态不白算第二遍。
   */
  const paintPaths = useCallback(
    (ampNext: number, frame: LevelFrame | null, ampMoved: boolean) => {
      const pts = waveData
        ? waveLinePoints(waveData, effectiveWidth, seed, {
            bands: frame?.bands,
            lift: (frame?.beat ?? 0) * WAVE_RIDGE_BEAT_LIFT,
            amp: ampNext,
          })
        : flatRidgePoints(effectiveWidth);
      if (pts.length < 2) return;
      const d = smoothPath(pts);
      const y = Number(waveLineYAtPoints(pts, ratioRef.current).toFixed(1));
      livePtsRef.current = pts;
      playPathRef.current?.setAttribute('d', d);
      headRef.current?.setAttribute('cy', String(y));
      if (ampMoved) {
        const idle = waveData
          ? waveLinePoints(waveData, effectiveWidth, seed, { amp: ampNext })
          : flatRidgePoints(effectiveWidth);
        idlePathRef.current?.setAttribute('d', smoothPath(idle));
      }
    },
    [waveData, effectiveWidth, seed],
  );

  /* 冻结态（关动效 / 系统减弱动效）那条循环只通知一帧，缓动根本落不了地：
     静止轴一翻就把因子摆到位并就地补画一次，否则这一行会停在半平不平的那一帧。
     非冻结态不在这里插手——那是逐帧回路的活，硬写会让缓动跳帧。 */
  useEffect(() => {
    if (!levelsFrozen()) return;
    const goal = rest ? WAVE_RIDGE_REST_AMP : 1;
    if (restRef.current === goal) return;
    restRef.current = goal;
    paintPaths(goal, null, true);
  }, [rest, paintPaths]);

  /* ---------- 波浪线的律动与静止：逐帧重画已播层 ----------
     竖条那一路能靠 CSS 变量逐条缩放，线形不行：一条 `<path>` 是一个元素，per-x 的高度只能改 `d`。
     所以这里订阅全局那唯一一条 rAF（`hooks/useAudioLevels`），不另起循环、也不 setState——
     React 不参与每帧渲染。每帧做的事：先把静止因子朝目标逼一档（0 = 平线，1 = 按包络起峰），
     再按 12 档实时电平把采样点重算一遍（只改高度，横坐标仍是等距的 i/(n-1)，所以线上任一点
     对应的时间不变——已播层的裁剪边界与播放头才读得准），写进已播层，并让游标沿同一条曲线贴线。
     没有包络可画（没选曲）也照订这一条循环：静止态就是 `flatRidgePoints` 那条平线，
     形制与「选了曲但暂停」一致，不留一个空盒。 */
  useEffect(() => {
    livePtsRef.current = null;
    if (wave !== 'line') return;
    return subscribeLevels((frame) => {
      const cur = restRef.current;
      const goal = rest ? WAVE_RIDGE_REST_AMP : 1;
      const delta = goal - cur;
      const next = Math.abs(delta) < REST_EPS ? goal : cur + delta * REST_EASE;
      const moved = next !== cur;
      restRef.current = next;
      /* 已经躺平就别每帧重写同一条平线了：目标与现值都是 0，形状不会变 */
      if (!moved && goal === WAVE_RIDGE_REST_AMP) return;
      paintPaths(next, frame, moved);
    });
  }, [wave, rest, paintPaths]);

  return (
    <div ref={waveRef} className="wave" id="wave">
      {/* 频谱画布与静态柱是同一行的两种表达（互斥显示，见 styles/viz.css 的 data-viz-live 闸）；
          放在 .wave__bars 之前，于是它的左边缘就是那排柱子的左边缘 */}
      <SpectrumCanvas />
      <div className="wave__bars" id="waveBars" aria-hidden="true">
        {bars.map((b, i) => {
          const played = i <= head;
          const cls = `wave__bar${played ? ' is-played' : ''}${i === head ? ' is-head' : ''}`;
          return (
            <span
              key={i}
              className={cls}
              style={
                {
                  height: `${rest ? WAVE_REST_BAR_PCT : b.heightPct}%`,
                  '--wd': `${b.wd}ms`,
                  '--wdl': `${b.wdl}ms`,
                  /* 律动绑定：这一条吃第 b.band 档的实时频谱，--lv-amp 是它自己的静态增益 */
                  '--lv': `var(${waveBandVar(b.band)})`,
                  '--lv-amp': b.amp.toFixed(3),
                } as CSSProperties
              }
            />
          );
        })}
      </div>
      <svg
        className="wave__line"
        id="waveLine"
        viewBox="0 0 1000 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <clipPath id="waveClip">
            <rect id="waveClipRect" x="0" y="0" width={lineX} height="100" />
          </clipPath>
        </defs>
        <g className="wave__breath">
          <path ref={idlePathRef} id="wavePathIdle" className="wave__path wave__path--idle" d={linePath} />
          <g clipPath="url(#waveClip)">
            {/* 已播层由上面的逐帧回路直接写 `d`；渲染取的是同一组活采样点，所以重不会把它打回静态地图，
                首帧之前（livePtsRef 还是 null）才退回未播层那张地图 */}
            <path
              ref={playPathRef}
              id="wavePathPlay"
              className="wave__path wave__path--play"
              d={lineD}
            />
          </g>
        </g>
        <line id="waveHeadBar" className="wave__headbar" x1={lineX} y1="8" x2={lineX} y2="92" />
        <circle ref={headRef} id="waveHead" className="wave__head" cx={lineX} cy={lineY} r="3.6" />
      </svg>
      <div className="wave__times">
        <span className="cur" id="tCur">
          {mmss(time)}
        </span>
        <span id="tRem">-{mmss(Math.max(0, total - time))}</span>
      </div>
    </div>
  );
}
