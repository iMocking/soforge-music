import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { clamp } from '../lib/format';

export interface RangeSliderProps {
  id?: string;
  className?: string;
  value: number;
  max: number;
  min?: number;
  label: string;
  ariaValueText?: string;
  onChange: (value: number) => void;
}

/* 通用滑杆：拖拽 + 键盘 ←→↑↓ / Home / End，Shift 粗调（max/4），否则 max/20 */
export function RangeSlider({
  id,
  className,
  value,
  max,
  min = 0,
  label,
  ariaValueText,
  onChange,
}: RangeSliderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const range = Math.max(1, max - min);
  const pct = clamp(((value - min) / range) * 100, 0, 100);

  const fromEvent = (ev: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return value;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0)) return value;
    const x = (ev.clientX - r.left) / r.width;
    return min + clamp(x, 0, 1) * range;
  };

  const onPointerDown = (ev: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    onChange(fromEvent(ev));
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      /* 合成指针不可捕获时忽略 */
    }
  };

  const onPointerMove = (ev: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    onChange(fromEvent(ev));
    ev.preventDefault();
  };

  const endDrag = (ev: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const step = ev.shiftKey ? range / 4 : range / 20;
    const cur = value;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') {
      onChange(clamp(cur - step, min, max));
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') {
      onChange(clamp(cur + step, min, max));
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'Home') {
      onChange(min);
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key === 'End') {
      onChange(max);
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  return (
    <div
      ref={ref}
      id={id}
      className={`slider${className ? ` ${className}` : ''}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      aria-valuetext={ariaValueText}
      style={{ '--p': `${pct}%` } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      <div className="slider__rail">
        <div className="slider__fill" />
      </div>
      <div className="slider__knob" />
    </div>
  );
}
