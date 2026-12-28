import { useEffect, useRef, type RefObject } from 'react';

export interface ModalDialogOptions {
  onClose: () => void;
  /** 初始聚焦控件；缺省依次找 `[data-autofocus]`、首个可聚焦控件、对话框本身 */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** 关闭后归还焦点的目标；缺省归还给打开对话框时的 activeElement */
  returnFocusRef?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
}

/* 与 design/scripts/forms.js 的 FOCUSABLE 同形；但不按布局尺寸过滤：
   jsdom 没有布局，offsetWidth/getClientRects 恒为 0，过滤会把全部控件判成不可见。 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function focusablesOf(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/**
 * 模态对话框的焦点陷阱：挂载即记录 opener、聚焦初始控件、捕获 Escape 与 Tab 首尾循环，
 * 卸载时把焦点还给 opener（或调用方指定的元素）。
 *
 * 只给「条件挂载」的模态使用：关闭 = 卸载组件。不能靠 CSS 隐藏：
 * vite 测试里 `css: false`，隐藏节点仍会被角色查询命中，也会污染 `getByRole('dialog')`。
 */
export function useModalDialog(
  dialogRef: RefObject<HTMLElement | null>,
  options: ModalDialogOptions,
): void {
  const optsRef = useRef(options);
  optsRef.current = options;
  const restore = options.restoreFocus !== false;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const initial =
      optsRef.current.initialFocusRef?.current ??
      dialog.querySelector<HTMLElement>('[data-autofocus]') ??
      focusablesOf(dialog)[0] ??
      dialog;
    initial.focus();

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        optsRef.current.onClose();
        return;
      }
      if (ev.key !== 'Tab') return;
      const list = focusablesOf(dialog);
      if (list.length === 0) {
        ev.preventDefault();
        dialog.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey && (active === first || !dialog.contains(active))) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && (active === last || !dialog.contains(active))) {
        ev.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (!restore) return;
      const back = optsRef.current.returnFocusRef?.current ?? opener;
      if (back && back.isConnected) back.focus();
    };
  }, [dialogRef, restore]);
}
