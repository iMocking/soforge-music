/* 浮层行为件：design/scripts/forms.js:102-159 layer() 的 React 版。
   保留的原语：焦点环（Tab 循环）、Esc 关闭、开层记触发元素、关层只在触发元素仍可见时归还焦点
   （否则把焦点从即将 aria-hidden 的子树上摘掉，避免 ARIA 违规）、可选 backdrop 与外部点击收起。
   可见性交给 React（className is-open / aria-hidden），副作用只剩焦点与监听。 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface LayerOpts {
  /** 遮罩由组件按 isOpen 渲染，这里只负责点遮罩关闭以外的焦点语义 */
  backdrop?: boolean;
  /** 外部点击收起的判定根：包含触发按钮与浮层本身（菜单用 .cmore 外壳） */
  wrapRef?: RefObject<HTMLElement | null>;
  onClose?: () => void;
}

export interface LayerApi<T extends HTMLElement = HTMLElement> {
  ref: RefObject<T | null>;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
}

export function useLayer<T extends HTMLElement = HTMLElement>(opts: LayerOpts = {}): LayerApi<T> {
  const ref = useRef<T | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const wrapRef = opts.wrapRef;
  /* onClose 存进 ref：调用方多半写的是行内箭头（每次渲染都是新函数），
     直接进依赖表会让「关层归还焦点」那条 effect 每帧重跑。 */
  const onCloseOpt = useRef(opts.onClose);
  useEffect(() => {
    onCloseOpt.current = opts.onClose;
  }, [opts.onClose]);
  const fireClose = useCallback(() => onCloseOpt.current?.(), []);

  const open = useCallback(() => {
    setIsOpen((was) => {
      if (was) return was;
      opener.current = document.activeElement as HTMLElement | null;
      return true;
    });
  }, []);

  const close = useCallback(() => {
    setIsOpen((was) => (was ? false : was));
  }, []);

  const toggle = useCallback(() => {
    setIsOpen((was) => {
      if (was) return false;
      opener.current = document.activeElement as HTMLElement | null;
      return true;
    });
  }, []);

  /* 开层后聚焦：[data-autofocus] 优先，否则第一个可聚焦节点 */
  useEffect(() => {
    if (!isOpen) return;
    const el = ref.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>('[data-autofocus]') || Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE))[0];
    target?.focus();
  }, [isOpen]);

  /* Esc + Tab 焦点环 */
  useEffect(() => {
    if (!isOpen) return;
    const el = ref.current;
    function focusables() {
      if (!el) return [] as HTMLElement[];
      return Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetWidth || n.offsetHeight || n.getClientRects().length);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        return;
      }
      if (e.key !== 'Tab') return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        last.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === last) {
        first.focus();
        e.preventDefault();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, close]);

  /* 点浮层外收起（菜单） */
  useEffect(() => {
    if (!isOpen || !wrapRef) return;
    function onDocClick(e: MouseEvent) {
      const wrap = wrapRef?.current;
      const t = e.target as HTMLElement | null;
      if (!wrap || !t) return;
      if (!wrap.contains(t)) close();
    }
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [isOpen, close, wrapRef]);

  /* 关层归还焦点 */
  useEffect(() => {
    if (isOpen) return;
    const el = ref.current;
    const o = opener.current;
    const restored = !!(o && document.contains(o) && (o.offsetWidth || o.offsetHeight));
    if (restored) o?.focus();
    else if (el && el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (o) {
      opener.current = null;
      fireClose();
    }
  }, [isOpen, fireClose]);

  return { ref, isOpen, open, close, toggle };
}
