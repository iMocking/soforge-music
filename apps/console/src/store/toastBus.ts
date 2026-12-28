/* 提示条总线：对应 design/console/scripts/console.js:88-99 的 toast()。
   原稿直接往 #toasts 追加节点、400ms 后 remove；React 侧改成模块级队列 + 订阅，
   「先加 is-out 再移除」的节奏保留（isOut 由组件翻成 class）。 */

import { useSyncExternalStore } from 'react';

export type ToastKind = '' | 'bad' | 'warn';

export interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
  isOut: boolean;
}

let seq = 0;
let items: ToastItem[] = [];
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function replace(next: ToastItem[]) {
  items = next;
  emit();
}

export function toast(text: string, kind: ToastKind = '', ms?: number) {
  const id = ++seq;
  replace([...items, { id, text, kind, isOut: false }]);
  setTimeout(() => {
    replace(items.map((t) => (t.id === id ? { ...t, isOut: true } : t)));
    setTimeout(() => replace(items.filter((t) => t.id !== id)), 400);
  }, ms || 3800);
}

export function useToasts(): ToastItem[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
    () => items,
  );
}
