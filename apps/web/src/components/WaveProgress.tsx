import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { usePlayerStore, selectCurrentTrack, playDurationOf } from '../store/playerStore';
import { audioEngine } from '../lib/audioEngine';
import { clamp, mmss } from '../lib/format';
import { buildBars, buildWaveLinePath, waveLineYAt, waveSeed } from '../lib/wave';

interface TipState {
  q: number;
  left: number | null;
}

export function WaveProgress() {
  const track = usePlayerStore(selectCurrentTrack);
  const time = usePlayerStore((s) => s.time);
  const wave = usePlayerStore((s) => s.wave);
  const seek = usePlayerStore((s) => s.seek);
  /* 总长口径：拿到 <audio>.duration 就用它，否则回落 track.dur（realDur 由播放时钟写入） */
  const total = usePlayerStore(playDurationOf);

  const waveRef = useRef<HTMLDivElement>(null);
  const barsHostRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);
  const [width, setWidth] = useState(0);
  const [tip, setTip] = useState<TipState>({ q: 0, left: null });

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
  const seed = useMemo(() => waveSeed(track.id), [track.id]);
  const bars = useMemo(() => buildBars(track.wave, effectiveWidth, seed), [track.wave, effectiveWidth, seed]);
  const linePath = useMemo(
    () => buildWaveLinePath(track.wave, effectiveWidth, seed),
    [track.wave, effectiveWidth, seed],
  );

  const ratio = total > 0 ? clamp(time / total, 0, 1) : 0;
  const lineX = Number((ratio * 1000).toFixed(1));
  /* 播放头贴线：沿 buildWaveLinePath 画出的贝塞尔曲线插值取 y，而非最近的上下交替采样点 */
  const lineY = Number(waveLineYAt(track.wave, ratio, effectiveWidth, seed).toFixed(1));
  const head = bars.length ? Math.min(bars.length - 1, Math.max(0, Math.floor(ratio * bars.length))) : 0;

  const trackRect = () => {
    const target = wave === 'line' ? lineRef.current : barsHostRef.current;
    const rect = target?.getBoundingClientRect();
    if (rect && rect.width > 0) return { left: rect.left, width: rect.width };
    const host = waveRef.current;
    if (host) {
      const wr = host.getBoundingClientRect();
      const cs = window.getComputedStyle(host);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const contentWidth = wr.width - padL - padR;
      if (contentWidth > 0) return { left: wr.left + padL, width: contentWidth };
    }
    return { left: 0, width: 0 };
  };

  const updateFromClientX = (clientX: number, shouldSeek: boolean, immediate = false) => {
    const r = trackRect();
    const q = r.width > 0 ? clamp((clientX - r.left) / r.width, 0, 1) : 0;
    const waveEl = waveRef.current;
    const waveRect = waveEl?.getBoundingClientRect();
    const left = r.width > 0 && waveRect ? r.left - waveRect.left + q * r.width : null;
    setTip({ q, left });
    if (shouldSeek) {
      /* UI 侧（store.time → 游标/时间/aria）永远立即响应；只有元素 currentTime 的写入受节流 */
      seek(q * total);
      if (immediate) audioEngine.seek(usePlayerStore.getState().time, true);
    }
    return q;
  };

  const onPointerDown = (ev: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    updateFromClientX(ev.clientX, true, true);
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      /* 合成指针不可捕获时忽略 */
    }
  };

  const onPointerMove = (ev: PointerEvent<HTMLDivElement>) => {
    updateFromClientX(ev.clientX, draggingRef.current);
  };

  const endDrag = (ev: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    /* 抬手补一次精确定位，绕开拖动期间的节流窗口 */
    audioEngine.seek(usePlayerStore.getState().time, true);
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const step = ev.shiftKey ? 30 : 5;
    if (ev.key === 'ArrowLeft') {
      seek(time - step);
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'ArrowRight') {
      seek(time + step);
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'ArrowUp') {
      seek(time + 5);
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'ArrowDown') {
      seek(time - 5);
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'Home') {
      seek(0);
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'End') {
      seek(total - 1);
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  const tipStyle: CSSProperties = tip.left !== null ? { left: `${tip.left}px` } : { left: `${tip.q * 100}%` };

  return (
    <div
      ref={waveRef}
      className="wave"
      id="wave"
      role="slider"
      tabIndex={0}
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={Math.floor(time)}
      aria-valuetext={`${mmss(time)} / ${mmss(total)}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      <div className="wave__bars" id="waveBars" ref={barsHostRef} aria-hidden="true">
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
                } as CSSProperties
              }
            />
          );
        })}
      </div>
      <svg
        ref={lineRef}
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
            <path id="wavePathPlay" className="wave__path wave__path--play" d={linePath} />
          </g>
        </g>
        <line id="waveHeadBar" className="wave__headbar" x1={lineX} y1="8" x2={lineX} y2="92" />
        <circle id="waveHead" className="wave__head" cx={lineX} cy={lineY} r="3.6" />
      </svg>
      <div className="wave__hover-tip" id="waveTip" style={tipStyle}>
        {mmss(tip.q * total)}
      </div>
      <div className="wave__times">
        <span className="cur" id="tCur">
          {mmss(time)}
        </span>
        <span id="tRem">-{mmss(Math.max(0, total - time))}</span>
      </div>
    </div>
  );
}
