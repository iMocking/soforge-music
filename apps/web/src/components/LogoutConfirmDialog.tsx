import { useRef, type RefObject } from 'react';
import { Icon } from './Icon';
import { useModalDialog } from '../hooks/useModalDialog';

export interface LogoutConfirmDialogProps {
  onClose: () => void;
  onConfirm: () => void;
  /** 菜单项随菜单关闭会卸载，关闭后把焦点还给顶栏账户按钮 */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/** 退出登录二次确认（design/index.html #dlgConfirm，role=alertdialog）；条件挂载，关闭即卸载。 */
export function LogoutConfirmDialog({ onClose, onConfirm, returnFocusRef }: LogoutConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalDialog(dialogRef, { onClose, initialFocusRef: cancelRef, returnFocusRef });

  return (
    <>
      <div className="backdrop is-open" id="confirmBackdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="dialog is-open"
        id="dlgConfirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="cfTitle"
        aria-describedby="cfBody"
        data-modal-layer="true"
        tabIndex={-1}
        ref={dialogRef}
      >
        <button
          className="icon-btn icon-btn--sm dialog__close"
          type="button"
          aria-label="关闭"
          onClick={onClose}
        >
          <Icon name="close" aria-hidden="true" />
        </button>
        <h2 className="dialog__title" id="cfTitle">
          退出登录
        </h2>
        <p className="dialog__body" id="cfBody">
          退出后本机队列、收藏与下载记录保留，账号停止同步，顶栏入口会变回登录。
        </p>
        <div className="dialog__foot">
          <button
            ref={cancelRef}
            className="btn btn--quiet"
            id="btnConfirmCancel"
            type="button"
            data-autofocus
            onClick={onClose}
          >
            取消
          </button>
          <button className="btn btn--danger" id="btnConfirmOk" type="button" onClick={onConfirm}>
            确认退出
          </button>
        </div>
      </div>
    </>
  );
}
