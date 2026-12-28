import { create } from 'zustand';

export interface ToastItem {
  id: number;
  message: string;
  icon: string;
  out: boolean;
}

export type ToastFn = (message: string, icon?: string) => void;

/** 出现 2s 后开始淡出，淡出动画走完再把节点摘掉（与 .toast / .toast.is-out 的时长对齐） */
const OUT_AFTER_MS = 2000;
const DROP_AFTER_MS = 2260;

let nextId = 0;

interface ToastState {
  items: ToastItem[];
  push: (message: string, icon: string) => void;
  clear: () => void;
}

/**
 * 提示条是全站状态，不是某个页面的私有 state：播放时钟挂在根布局上，
 * 「浏览器拦住了自动播放」这类提示必须在任何界面都弹得出来。
 */
const useToastStore = create<ToastState>((set) => ({
  items: [],
  push: (message, icon) => {
    const id = ++nextId;
    set((s) => ({ items: [...s.items, { id, message, icon, out: false }] }));
    /* id 单调递增，永不复用：即便列表已被 clear，迟到的定时器也只是空跑一次 */
    window.setTimeout(() => {
      set((s) => ({ items: s.items.map((it) => (it.id === id ? { ...it, out: true } : it)) }));
    }, OUT_AFTER_MS);
    window.setTimeout(() => {
      set((s) => ({ items: s.items.filter((it) => it.id !== id) }));
    }, DROP_AFTER_MS);
  },
  clear: () => set({ items: [] }),
}));

/** 模块级函数：时钟、快捷键、任何非组件位置都能直接提示用户。 */
export const toast: ToastFn = (message, icon = 'sparkle') => {
  useToastStore.getState().push(message, icon);
};

/** 仅供测试复位，界面代码不该清别人的提示。 */
export function clearToasts(): void {
  useToastStore.getState().clear();
}

export function useToasts() {
  const toasts = useToastStore((s) => s.items);
  return { toasts, toast };
}
