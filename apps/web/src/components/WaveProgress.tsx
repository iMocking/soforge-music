import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { playDurationOf, selectCurrentTrack, usePlayerStore } from '../store/playerStore';
import { subscribeLevels } from '../hooks/useAudioLevels';
import { clamp, mmss } from '../lib/format';
import {
  buildBars,
  buildWaveLinePath,
  smoothPath,
  waveBandVar,
  waveLinePoints,
  waveLineYAt,
  waveLineYAtPoints,
  WAVE_RIDGE,
  WAVE_RIDGE_BEAT_LIFT,
  waveSeed,
} from '../lib/wave';
import { SpectrumCanvas } from './SpectrumCanvas';

/**
 * 音浪那一行：只表达律动与「已播 / 未播」底色，不再兼做进度条。
 *
 * seek 的命中区、滑杆身份与它那份读数都在右栏那根进度线上
 * （`components/SeekLine.tsx`，填的是 `.np__right-foot` 原来那条 border-top 的位置）。
 * 这里剩下的三件事都还按进度着色：竖条的 `is-played` / `is-head`、SVG 已播层的裁剪宽度、
 * 播放头圆点的 x，以及 `--wave-h` 那一行的读数（`#tCur` / `#tRem`）。
 */
export function WaveProgress() {
  const track = usePlayerStore(selectCurrentTrack);
  const time = usePlayerStore((s) => s.time);
  const wave = usePlayerStore((s) => s.wave);
  /* 总长口径：拿到 <audio>.duration 就用它，否则回落 track.dur（realDur 由播放时钟写入） */
  const total = usePlayerStore(playDurationOf);

  const waveRef = useRef<HTMLDivElement>(null);
  const playPathRef = useRef<SVGPathElement>(null);
  const headRef = useRef<SVGCircleElement>(null);
  /* 逐帧写进 DOM 的那组脊线采样点：React 下一次重渲染要沿用同一组几何，
     否则「渲染写静态值 → rAF 写活值」来回打架，已播层与圆点每帧各抖一次。null = 还没跑过帧。 */
  const livePtsRef = useRef<Array<[number, number]> | null>(null);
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
  const bars = useMemo(
    () => (waveData ? buildBars(waveData, effectiveWidth, seed) : []),
    [waveData, effectiveWidth, seed],
  );
  /* 静态脊线（未播层与首帧之前的已播层）：x→时间 的那张地图，只在换曲/缩放时重算 */
  const linePath = useMemo(
    () => (waveData ? buildWaveLinePath(waveData, effectiveWidth, seed) : ''),
    [waveData, effectiveWidth, seed],
  );

  const ratio = total > 0 ? clamp(time / total, 0, 1) : 0;
  const lineX = Number((ratio * 1000).toFixed(1));
  ratioRef.current = ratio;
  /* 播放头贴线：沿「当前真正画出来的那条」贝塞尔取 y——活帧在就用活帧的采样点，
     于是 seek 之后、下一帧之前圆点也贴线（拖到某个位置的落点正是最需要它贴线的一刻）。 */
  const livePts = livePtsRef.current;
  const staticLineY = waveData ? waveLineYAt(waveData, ratio, effectiveWidth, seed) : WAVE_RIDGE.base;
  const lineY = Number((livePts ? waveLineYAtPoints(livePts, ratio) : staticLineY).toFixed(1));
  const lineD = livePts ? smoothPath(livePts) : linePath;
  const head = bars.length ? Math.min(bars.length - 1, Math.max(0, Math.floor(ratio * bars.length))) : 0;

  /* ---------- 波浪线的律动：逐帧重画已播层 ----------
     竖条那一路能靠 CSS 变量逐条缩放，线形不行：一条 `<path>` 是一个元素，per-x 的高度只能改 `d`。
     所以这里订阅全局那唯一一条 rAF（`hooks/useAudioLevels`），不另起循环、也不 setState——
     React 不参与每帧渲染。每帧做的事：按 12 档实时电平把采样点重算一遍（只改高度，横坐标仍是
     等距的 i/(n-1)，所以线上任一点对应的时间不变——已播层的裁剪边界与播放头才读得准），
     写进已播层，并让游标沿同一条曲线贴线。
     未播层刻意留在静态地图上：它是「还没播过去的那一段」的形状，跟着一起抖反而读不出结构。 */
  useEffect(() => {
    livePtsRef.current = null;
    if (wave !== 'line' || !waveData) return;
    return subscribeLevels((frame) => {
      const pts = waveLinePoints(waveData, effectiveWidth, seed, {
        bands: frame.bands,
        lift: frame.beat * WAVE_RIDGE_BEAT_LIFT,
      });
      if (pts.length < 2) return;
      const d = smoothPath(pts);
      const y = Number(waveLineYAtPoints(pts, ratioRef.current).toFixed(1));
      livePtsRef.current = pts;
      playPathRef.current?.setAttribute('d', d);
      headRef.current?.setAttribute('cy', String(y));
    });
  }, [wave, waveData, effectiveWidth, seed]);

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
                  height: `${b.heightPct}%`,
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
          <path id="wavePathIdle" className="wave__path wave__path--idle" d={linePath} />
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
