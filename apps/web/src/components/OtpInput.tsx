import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';

const LENGTH = 6;

export interface OtpInputHandle {
  focusFirst: () => void;
  focus: (index?: number) => void;
}

export interface OtpInputProps {
  /** 生成每格 id：`${idPrefix}1` … `${idPrefix}6`（设计稿 `oc1..oc6` / `gc1..gc6`） */
  idPrefix: string;
  /** 根容器 id（`otpSign` / `otpGate`） */
  id?: string;
  /** 受控值：仅 6 位数字的紧凑串（空位不保留空格，和设计稿 cells.join('') 同口径） */
  value: string;
  onChange: (code: string) => void;
  onComplete?: (code: string) => void;
  size?: 'md' | 'sm';
  disabled?: boolean;
  invalid?: boolean;
}

function normalize(value: string): string {
  return value.replace(/\D/g, '').slice(0, LENGTH);
}

function cellsOf(value: string): string[] {
  const digits = normalize(value);
  return Array.from({ length: LENGTH }, (_, i) => digits[i] ?? '');
}

/**
 * 6 位验证码分格输入，行为对齐 `design/scripts/forms.js` 的 `otp()`：
 * 单格输入自动前进、退格空格回到上一格、方向键移动、聚焦全选、整段粘贴/自动填充铺满；
 * 同时保留「空格位置」的视觉形态（`code` 仍是紧凑拼接，与设计稿 `cells.join('')` 一致）。
 */
export const OtpInput = forwardRef<OtpInputHandle, OtpInputProps>(function OtpInput(
  { idPrefix, id, value, onChange, onComplete, size = 'md', disabled = false, invalid = false },
  ref,
) {
  const initial = cellsOf(value);
  const [chars, setChars] = useState<string[]>(initial);
  const charsRef = useRef<string[]>(initial);
  const lastEmittedRef = useRef<string>(normalize(value));
  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const applyChars = useCallback((next: string[]) => {
    charsRef.current = next;
    setChars(next);
  }, []);

  const focusCell = useCallback((index: number) => {
    const clamped = Math.min(LENGTH - 1, Math.max(0, index));
    inputsRef.current[clamped]?.focus();
  }, []);

  const emit = useCallback((next: string[]) => {
    const compact = next.join('');
    const digits = normalize(compact);
    lastEmittedRef.current = digits;
    onChangeRef.current(digits);
    if (next.every((c) => c !== '') && digits.length === LENGTH) {
      onCompleteRef.current?.(digits);
    }
  }, []);

  /* 父层从外部改了值（如清空/回填）：重新铺格；自己 emit 回显的紧凑值不覆盖空格位置 */
  useEffect(() => {
    const digits = normalize(value);
    if (digits === lastEmittedRef.current) return;
    lastEmittedRef.current = digits;
    applyChars(cellsOf(digits));
  }, [applyChars, value]);

  useImperativeHandle(
    ref,
    () => ({
      focusFirst: () => focusCell(0),
      focus: (index = 0) => focusCell(index),
    }),
    [focusCell],
  );

  const handleChange = (index: number, raw: string) => {
    const current = charsRef.current;
    const digits = raw.replace(/\D/g, '');
    if (digits === '') {
      const next = [...current];
      next[index] = '';
      applyChars(next);
      emit(next);
      return;
    }
    const next = [...current];
    let incoming = digits;
    /* 某些输入法/移动端会把旧值拼在新值前面（如 "12"）：剥掉本格旧值，只认新增部分 */
    if (raw.length > 1 && current[index] && incoming.length > 1 && incoming[0] === current[index]) {
      incoming = incoming.slice(1);
    }
    let pos = index;
    for (const ch of incoming) {
      if (pos >= LENGTH) break;
      next[pos] = ch;
      pos += 1;
    }
    applyChars(next);
    emit(next);
    if (incoming.length > 1) {
      focusCell(Math.min(pos, LENGTH - 1));
    } else if (index < LENGTH - 1) {
      focusCell(index + 1);
    }
  };

  const handleKeyDown = (index: number, ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'Backspace') {
      ev.preventDefault();
      const current = charsRef.current;
      if (current[index]) {
        const next = [...current];
        next[index] = '';
        applyChars(next);
        emit(next);
        return;
      }
      if (index > 0) {
        const next = [...current];
        next[index - 1] = '';
        applyChars(next);
        emit(next);
        focusCell(index - 1);
      }
      return;
    }
    if (ev.key === 'Delete') {
      ev.preventDefault();
      if (charsRef.current[index]) {
        const next = [...charsRef.current];
        next[index] = '';
        applyChars(next);
        emit(next);
      }
      return;
    }
    if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      focusCell(index - 1);
      return;
    }
    if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      focusCell(index + 1);
    }
  };

  const handlePaste = (ev: ClipboardEvent<HTMLDivElement>) => {
    const text = ev.clipboardData?.getData('text') ?? '';
    if (!text) return;
    const digits = normalize(text);
    if (!digits) return;
    ev.preventDefault();
    const next = cellsOf(digits);
    applyChars(next);
    emit(next);
    focusCell(digits.length - 1);
  };

  return (
    <div
      className={size === 'sm' ? 'otp otp--sm' : 'otp'}
      id={id}
      role="group"
      aria-label="验证码"
      aria-invalid={invalid ? 'true' : undefined}
      onPaste={handlePaste}
    >
      {Array.from({ length: LENGTH }, (_, i) => (
        <input
          key={i}
          ref={(el) => {
            inputsRef.current[i] = el;
          }}
          className="otp__cell"
          id={`${idPrefix}${i + 1}`}
          type="text"
          inputMode="numeric"
          maxLength={1}
          placeholder="·"
          aria-label={`验证码第 ${i + 1} 位`}
          aria-invalid={invalid ? 'true' : undefined}
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          disabled={disabled}
          value={chars[i] ?? ''}
          onChange={(ev) => handleChange(i, ev.target.value)}
          onKeyDown={(ev) => handleKeyDown(i, ev)}
          onFocus={(ev) => ev.currentTarget.select()}
        />
      ))}
    </div>
  );
});
