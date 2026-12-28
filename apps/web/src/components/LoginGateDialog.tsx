import { useRef, type FormEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Icon } from './Icon';
import { OtpInput, type OtpInputHandle } from './OtpInput';
import { useEmailCodeForm } from '../hooks/useEmailCodeForm';
import { useModalDialog } from '../hooks/useModalDialog';
import { notifyPlaceholder } from '../lib/placeholderNotice';
import { ROUTE_PATHS } from '../router/constants';

export interface LoginGateDialogProps {
  onClose: () => void;
  onSignedIn: (info: { masked: string }) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * 播放器顶栏的登录门禁对话框（design/index.html #dlgLogin）。
 * - Portal 到 document.body：`.app` 自带 z-index:1 的层叠上下文，门禁若留在顶栏内会被外层的
 *   设置抽屉(z40)/遮罩(z35) 盖住；Portal 后与设计稿一样处于根层叠上下文的 z70。
 * - 复用 useEmailCodeForm：真实发送验证码 + 真实登录；成功后按设计稿只弹 toast（不开成功对话框）。
 * - 设计稿没有表单级错误条：401 只落验证码字段错误 + toast；这里仅对非 401 失败补一条 `#gate-err`。
 */
export function LoginGateDialog({ onClose, onSignedIn, returnFocusRef }: LoginGateDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const otpRef = useRef<OtpInputHandle>(null);
  const termsRef = useRef<HTMLInputElement>(null);

  useModalDialog(dialogRef, { onClose, initialFocusRef: emailRef, returnFocusRef });

  const form = useEmailCodeForm({
    focusEmail: () => emailRef.current?.focus(),
    focusCode: () => otpRef.current?.focusFirst(),
    focusTerms: () => termsRef.current?.focus(),
    toastOnSignIn: true,
    showRejectedBanner: false,
    onSignedIn: ({ masked }) => onSignedIn({ masked }),
  });

  const onSubmit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    void form.submit();
  };

  const onPlaceholderLink = (label: string) => (ev: MouseEvent<HTMLAnchorElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    notifyPlaceholder(label);
  };

  const codeHint = form.okSent
    ? `验证码已发送至 ${form.okSent.account}，${form.okSent.minutes} 分钟内有效。`
    : '验证码为 6 位数字，5 分钟内有效；错误或过期时需重新获取。';

  return createPortal(
    <>
      <div className="backdrop is-open" id="gateBackdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="dialog gate is-open"
        id="dlgLogin"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gateTitle"
        aria-describedby="gateSub"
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
        <h2 className="dialog__title" id="gateTitle">
          登录后继续
        </h2>
        <p className="dialog__body" id="gateSub">
          用邮箱验证码登录，登录后会同步收藏、歌单与播放队列；首次登录自动创建账号。
        </p>

        <form id="gp-email" noValidate onSubmit={onSubmit}>
          {form.formError && (
            <div className="banner banner--danger" id="gate-err" role="alert">
              <Icon name="alert" aria-hidden="true" />
              <span className="banner__body">
                <span className="banner__title">{form.formError.title}</span>
                <br />
                <span>{form.formError.body}</span>
              </span>
            </div>
          )}

          <div className={`field${form.emailErr ? ' is-invalid' : ''}${form.emailValid ? ' is-valid' : ''}`} id="f-gate-email">
            <div className="field__row">
              <label className="field__label" htmlFor="in-gate-email">
                邮箱
              </label>
              <button
                className="btn btn--quiet btn--sm"
                id="btnGateSend"
                type="button"
                disabled={form.sending || form.countdownLeft > 0 || form.submitting}
                aria-busy={form.sending ? 'true' : undefined}
                onClick={() => void form.sendCode()}
              >
                {form.sending ? (
                  <>
                    <i className="btn__spin" aria-hidden="true" />
                    <span>发送中…</span>
                  </>
                ) : form.countdownLeft > 0 ? (
                  `${form.countdownLeft}s 后重发`
                ) : (
                  '获取验证码'
                )}
              </button>
            </div>
            <div className="field-wrap field-wrap--ico">
              <Icon name="mail" className="field__ico" aria-hidden="true" />
              <input
                ref={emailRef}
                className="field__input"
                id="in-gate-email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                data-autofocus=""
                placeholder="you@soforge.dev"
                aria-describedby="h-gate-email e-gate-email"
                aria-invalid={form.emailErr ? 'true' : undefined}
                value={form.email}
                onChange={(ev) => form.setEmail(ev.target.value)}
                onBlur={form.onEmailBlur}
              />
            </div>
            <p className="field__err" id="e-gate-email">
              <Icon name="alert" aria-hidden="true" />
              <span>{form.emailErr}</span>
            </p>
            <p className="field__hint" id="h-gate-email">
              验证码发送后 60 秒内不可重发，5 分钟内有效。
            </p>
          </div>

          <div className={`field${form.codeErr ? ' is-invalid' : ''}`} id="f-gate-code">
            <label className="field__label" htmlFor="gc1">
              验证码
            </label>
            <OtpInput
              ref={otpRef}
              id="otpGate"
              idPrefix="gc"
              size="sm"
              value={form.code}
              onChange={form.setCode}
              invalid={Boolean(form.codeErr)}
            />
            <p className="field__hint" id="gateCodeHint">
              {codeHint}
            </p>
            <p className="field__err" id="e-gate-code">
              <Icon name="alert" aria-hidden="true" />
              <span>{form.codeErr}</span>
            </p>
          </div>

          <div className={`field${form.termsErr ? ' is-invalid' : ''}`} id="f-gate-terms">
            <label className="check check--hit">
              <input
                ref={termsRef}
                type="checkbox"
                id="in-gate-terms"
                checked={form.terms}
                aria-invalid={form.termsErr ? 'true' : undefined}
                onChange={(ev) => form.setTerms(ev.target.checked)}
              />
              <span>
                我已阅读并同意
                <a
                  className="link"
                  href="#"
                  onClick={onPlaceholderLink('《服务条款》')}
                >
                  《服务条款》
                </a>
                与
                <a
                  className="link"
                  href="#"
                  onClick={onPlaceholderLink('《隐私政策》')}
                >
                  《隐私政策》
                </a>
                ，同意同步播放队列、收藏与歌单。
              </span>
            </label>
            <p className="field__err" id="e-gate-terms">
              <Icon name="alert" aria-hidden="true" />
              <span>{form.termsErr}</span>
            </p>
          </div>

          <button
            className="btn btn--primary btn--block"
            id="btnGateEmail"
            type="submit"
            disabled={form.submitting}
            aria-busy={form.submitting ? 'true' : undefined}
          >
            {form.submitting ? (
              <>
                <i className="btn__spin" aria-hidden="true" />
                <span>正在登录…</span>
              </>
            ) : (
              '登录并同步队列'
            )}
          </button>
        </form>

        <p className="gate__foot">
          想逐条查看校验、倒计时与拒绝态？
          <Link className="gate__link" to={ROUTE_PATHS.login} onClick={onClose}>
            前往完整登录页
          </Link>
        </p>
      </div>
    </>,
    document.body,
  );
}
