import { useRef, type CSSProperties } from 'react';
import { Icon } from './Icon';
import { useModalDialog } from '../hooks/useModalDialog';
import { AUTH_METHOD_LABEL } from '../store/authStore';

export interface AuthSuccessDialogProps {
  /** 脱敏账号（首字 + *** + @域名） */
  account: string;
  onClose: () => void;
  onEnter: () => void;
}

/**
 * 登录页成功对话框（design/auth.html #okDialog）。
 * 只在成功后条件挂载；关闭即卸载，保证 `getByRole('dialog')` 只有当前模态。
 */
export function AuthSuccessDialog({ account, onClose, onEnter }: AuthSuccessDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const goRef = useRef<HTMLButtonElement>(null);
  useModalDialog(dialogRef, { onClose, initialFocusRef: goRef });

  return (
    <>
      <div className="backdrop is-open" id="okBackdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="dialog is-open"
        id="okDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="okTitle"
        aria-describedby="okBody"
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
        <span
          className="avatar avatar--3"
          style={{ '--h': 158, marginBottom: 'var(--sp-4)' } as CSSProperties}
          aria-hidden="true"
        >
          <Icon name="check" style={{ width: '46%', height: '46%' }} aria-hidden="true" />
        </span>
        <h2 className="dialog__title" id="okTitle">
          登录成功
        </h2>
        <p className="dialog__body" id="okBody">
          登录令牌已写入本机。返回播放器后，收藏、歌单与播放队列会同步到这个账号。
        </p>
        <div className="spec-line" style={{ marginTop: 'var(--sp-3)' }}>
          <span id="okMethod">{AUTH_METHOD_LABEL}</span>
          <span className="sep">·</span>
          <span id="okAccount">{account}</span>
          <span className="sep">·</span>
          <span>令牌仅存在此浏览器</span>
        </div>
        <div className="dialog__foot">
          <button className="btn btn--quiet" id="okStay" type="button" onClick={onClose}>
            留在本页
          </button>
          <button
            ref={goRef}
            className="btn btn--primary"
            id="okGo"
            type="button"
            data-autofocus
            onClick={onEnter}
          >
            进入播放器
          </button>
        </div>
      </div>
    </>
  );
}
