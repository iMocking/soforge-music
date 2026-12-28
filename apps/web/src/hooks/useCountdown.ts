import { useCallback, useEffect, useRef, useState } from 'react';

export interface Countdown {
  /** 剩余秒数；0 表示可重新触发 */
  left: number;
  start: (seconds: number) => void;
  stop: () => void;
}

/**
 * 秒级倒计时（验证码重发锁）：
 * start(N) 立即显示 N，之后每秒递减，归零时自动停表；重复 start 会重置并清掉旧 interval。
 */
export function useCountdown(): Countdown {
  const [left, setLeft] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    clearTimer();
    setLeft(0);
  }, [clearTimer]);

  const start = useCallback(
    (seconds: number) => {
      clearTimer();
      const total = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
      if (total <= 0) {
        setLeft(0);
        return;
      }
      setLeft(total);
      timerRef.current = setInterval(() => {
        setLeft((cur) => {
          const next = cur - 1;
          if (next <= 0) {
            if (timerRef.current !== null) {
              clearInterval(timerRef.current);
              timerRef.current = null;
            }
            return 0;
          }
          return next;
        });
      }, 1000);
    },
    [clearTimer],
  );

  useEffect(() => () => clearTimer(), [clearTimer]);

  return { left, start, stop };
}
