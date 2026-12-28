/**
 * 进度线：歌词预览下方、音浪行之上那根发丝线。
 *
 * 它填的是 `.np__right-foot` 原来那条 `border-top` 的位置——那条线此前没有任何功能。
 * 音浪行改成纯律动（只保留已播/未播底色）之后，seek 的命中区、`role="slider"` 读数
 * 与时间气泡一起搬到这里；形制复用 base.css 的 `.slider` 基元（`--p` 同时驱动填充与滑块），
 * 样式只在 `styles/player.css` 里把轨道压成 1px，不新增一套控件语言。
 *
 * 行为口径逐条沿用搬过来之前（`design/scripts/app.js` 的 `bindSeek` / `syncSeek`）：
 *  - 点击与拖拽按**轨道自身**的盒换算比例（进度线不带内边距，不像音浪行要扣容器内缩）；
 *  - store 侧永远立即响应，`<audio>.currentTime` 在按下与抬手各补一次精确写入，绕开节流窗口；
 *  - ←/→ 5 秒（按住 Shift 30 秒），↑/↓ 固定 5 秒，Home/End 到两端；
 *  - 气泡指着指针所在的位置，指针不在轨上（键盘步进）时读播放头。
 */

import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { playDurationOf, selectCurrentTrack, usePlayerStore } from '../store/playerStore';
import { audioEngine } from '../lib/audioEngine';
import { clamp, mmss } from '../lib/format';

export function SeekLine() {
  const track = usePlayerStore(selectCurrentTrack);
  const time = usePlayerStore((s) => s.time);
  /* 总长口径与音浪行一致：拿到 <audio>.duration 就用它，否则回落 track.dur */
  const total = usePlayerStore(playDurationOf);
  const seek = usePlayerStore((s) => s.seek);

  const railRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  /** 指针指着的那一档比例；null = 指针不在轨上，此时气泡改读播放头 */
  const [hoverQ, setHoverQ] = useState<number | null>(null);

  const ratio = total > 0 ? clamp(time / total, 0, 1) : 0;
  const tipQ = hoverQ ?? ratio;

  const ratioFrom = (clientX: number) => {
    const r = railRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    return clamp((clientX - r.left) / r.width, 0, 1);
  };

  const apply = (clientX: number, shouldSeek: boolean, immediate = false) => {
    if (!track) return;
    const q = ratioFrom(clientX);
    setHoverQ(q);
    if (!shouldSeek) return;
    seek(q * total);
    if (immediate) audioEngine.seek(usePlayerStore.getState().time, true);
  };

  const onPointerDown = (ev: PointerEvent<HTMLDivElement>) => {
    if (!track) return;
    draggingRef.current = true;
    apply(ev.clientX, true, true);
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      /* 合成指针不可捕获时忽略 */
    }
  };

  const onPointerMove = (ev: PointerEvent<HTMLDivElement>) => {
    apply(ev.clientX, draggingRef.current);
  };

  const endDrag = (ev: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (!track) return;
    /* 抬手补一次精确定位，绕开拖动期间的节流窗口 */
    audioEngine.seek(usePlayerStore.getState().time, true);
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (!track) return;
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

  return (
    <div
      className="slider slider--seek"
      id="seekLine"
      role="slider"
      tabIndex={0}
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={Math.floor(time)}
      aria-valuetext={`${mmss(time)} / ${mmss(total)}`}
      style={{ '--p': `${(ratio * 100).toFixed(2)}%` } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={() => setHoverQ(null)}
      onKeyDown={onKeyDown}
    >
      <div className="slider__rail" ref={railRef}>
        <div className="slider__fill" />
      </div>
      <div className="slider__knob" />
      <div className="slider__tip" id="seekTip" style={{ left: `${(tipQ * 100).toFixed(2)}%` }}>
        {mmss(tipQ * total)}
      </div>
    </div>
  );
}
