import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, describeApiError, requestEmailCode } from '../lib/api';
import {
  CODE_RESEND_SECONDS,
  codeMinutesOf,
  validateCode,
  validateEmail,
  validateTerms,
} from '../lib/authForm';
import { loginWithCode, maskAccount } from '../store/authStore';
import { useCountdown } from './useCountdown';
import { toast } from './useToasts';

export interface EmailCodeFormError {
  title: string;
  body: string;
}

export interface EmailCodeSentInfo {
  /** 脱敏后的账号（首字 + *** + @域名） */
  account: string;
  minutes: number;
}

export interface SignedInInfo {
  /** 用户输入的原始邮箱（仅内存，用于后续调用） */
  account: string;
  /** 脱敏账号（界面只显示这一形态） */
  masked: string;
}

export interface EmailCodeFormOptions {
  focusEmail: () => void;
  focusCode: () => void;
  focusTerms: () => void;
  /** 登录成功（token/摘要已写入 authStore）后的回调：登录页开成功对话框，门禁关对话框 */
  onSignedIn?: (info: SignedInInfo) => void;
  /** 门禁按设计稿成功只弹 toast；登录页成功只开对话框（默认 false） */
  toastOnSignIn?: boolean;
  /** 401 拒绝态是否显示表单级 banner；登录页显示，门禁按设计稿只给字段错误 + toast */
  showRejectedBanner?: boolean;
}

export interface EmailCodeForm {
  email: string;
  setEmail: (value: string) => void;
  onEmailBlur: () => void;
  emailErr: string;
  emailValid: boolean;
  code: string;
  setCode: (value: string) => void;
  codeErr: string;
  terms: boolean;
  setTerms: (checked: boolean) => void;
  termsErr: string;
  sending: boolean;
  submitting: boolean;
  okSent: EmailCodeSentInfo | null;
  formError: EmailCodeFormError | null;
  countdownLeft: number;
  sendCode: () => Promise<void>;
  submit: () => Promise<boolean>;
}

/**
 * 邮箱验证码表单的共享控制器（登录页 `/login` 与播放器登录门禁共用）。
 *
 * 行为对齐 `design/scripts/auth.js` + `design/scripts/app.js` 的门禁片段：
 * - 邮箱输入在已报错时随输入实时复验，失焦且非空时复验；输入内容变化时收起「已发送」横幅。
 * - 发送验证码先本地校验邮箱，再走真实 `POST /api/v1/auth/email-code`；成功后 60 秒重发倒计时、
 *   聚焦验证码首格、弹 toast；429 带 `Retry-After` 时按服务端秒数启动倒计时（对设计稿本地模拟的有意修正）。
 * - 提交校验 邮箱 / 6 位数字验证码 / 协议勾选，逐项写字段错误、聚焦首个无效控件并提示待处理项数；
 *   通过后走真实 `loginWithCode`（写 token + 摘要 + authStore），401 映射为设计稿拒绝态
 *   （banner 标题 = 服务端口径 + 验证码字段错误 + toast）。
 */
export function useEmailCodeForm(options: EmailCodeFormOptions): EmailCodeForm {
  const optsRef = useRef(options);
  optsRef.current = options;

  const [email, setEmailState] = useState('');
  const [emailErr, setEmailErrState] = useState('');
  const [emailValid, setEmailValidState] = useState(false);
  const [code, setCodeState] = useState('');
  const [codeErr, setCodeErrState] = useState('');
  const [terms, setTermsState] = useState(false);
  const [termsErr, setTermsErrState] = useState('');
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [okSent, setOkSent] = useState<EmailCodeSentInfo | null>(null);
  const [formError, setFormError] = useState<EmailCodeFormError | null>(null);

  const countdown = useCountdown();
  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  const sendingRef = useRef(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const setEmail = useCallback(
    (value: string) => {
      setEmailState(value);
      setOkSent(null);
      if (emailErr) {
        const next = validateEmail(value);
        setEmailErrState(next);
        setEmailValidState(next === '');
      }
    },
    [emailErr],
  );

  const onEmailBlur = useCallback(() => {
    if (!email.trim()) return;
    const next = validateEmail(email);
    setEmailErrState(next);
    setEmailValidState(next === '');
  }, [email]);

  const setCode = useCallback(
    (value: string) => {
      setCodeState(value);
      if (codeErr) {
        setCodeErrState(validateCode(value));
      }
    },
    [codeErr],
  );

  const setTerms = useCallback((checked: boolean) => {
    setTermsState(checked);
    if (checked) setTermsErrState('');
  }, []);

  const sendCode = useCallback(async () => {
    if (sendingRef.current || submittingRef.current || countdown.left > 0) return;
    setOkSent(null);
    setFormError(null);
    const trimmed = email.trim();
    const emailMsg = validateEmail(trimmed);
    setEmailErrState(emailMsg);
    setEmailValidState(emailMsg === '');
    if (emailMsg) {
      optsRef.current.focusEmail();
      return;
    }

    sendingRef.current = true;
    setSending(true);
    const seq = seqRef.current;
    try {
      const result = await requestEmailCode(trimmed);
      if (!aliveRef.current || seq !== seqRef.current) return;
      const account = maskAccount(trimmed);
      const minutes = codeMinutesOf(result.expiresInSeconds);
      setOkSent({ account, minutes });
      countdown.start(CODE_RESEND_SECONDS);
      optsRef.current.focusCode();
      toast('验证码已发送 · 60 秒后可重发', 'mail');
    } catch (err) {
      if (!aliveRef.current || seq !== seqRef.current) return;
      const msg = describeApiError(err) || '验证码发送失败';
      setEmailErrState(msg);
      setEmailValidState(false);
      toast(`验证码发送失败 · ${msg}`, 'alert');
      if (err instanceof ApiError && err.status === 429 && err.retryAfterMs && err.retryAfterMs > 0) {
        countdown.start(Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
      }
    } finally {
      sendingRef.current = false;
      if (aliveRef.current && seq === seqRef.current) setSending(false);
    }
  }, [countdown, email]);

  const submit = useCallback(async (): Promise<boolean> => {
    if (submittingRef.current) return false;
    setFormError(null);
    setOkSent(null);

    const trimmed = email.trim();
    const emailMsg = validateEmail(trimmed);
    const codeMsg = validateCode(code);
    const termsMsg = validateTerms(terms);
    setEmailErrState(emailMsg);
    setEmailValidState(emailMsg === '');
    setCodeErrState(codeMsg);
    setTermsErrState(termsMsg);
    if (emailMsg || codeMsg || termsMsg) {
      if (emailMsg) optsRef.current.focusEmail();
      else if (codeMsg) optsRef.current.focusCode();
      else optsRef.current.focusTerms();
      const bad = (emailMsg ? 1 : 0) + (codeMsg ? 1 : 0) + (termsMsg ? 1 : 0);
      toast(`还有 ${bad} 项需要处理`, 'alert');
      return false;
    }

    submittingRef.current = true;
    setSubmitting(true);
    const seq = seqRef.current;
    try {
      const result = await loginWithCode(trimmed, code);
      if (!aliveRef.current || seq !== seqRef.current) return false;
      countdown.stop();
      const masked = maskAccount(result.user.email || trimmed);
      if (optsRef.current.toastOnSignIn) {
        toast(`邮箱验证码登录成功 · ${masked}`, 'mail');
      }
      optsRef.current.onSignedIn?.({ account: trimmed, masked });
      return true;
    } catch (err) {
      if (!aliveRef.current || seq !== seqRef.current) return false;
      const msg = describeApiError(err) || '登录失败';
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr && apiErr.status === 401) {
        if (optsRef.current.showRejectedBanner !== false) {
          setFormError({
            title: msg,
            body: '请检查邮箱里的 6 位验证码，或重新获取后再试。',
          });
        }
        setCodeErrState(msg);
        optsRef.current.focusCode();
      } else if (apiErr && apiErr.status === 429) {
        const secs =
          apiErr.retryAfterMs && apiErr.retryAfterMs > 0
            ? Math.max(1, Math.ceil(apiErr.retryAfterMs / 1000))
            : null;
        setFormError({
          title: '请求过于频繁',
          body: secs ? `请 ${secs} 秒后重试，或更换邮箱登录。` : '请稍后重试，或更换邮箱登录。',
        });
      } else {
        setFormError({ title: '登录未成功', body: msg || '请检查邮箱与验证码后重试。' });
      }
      toast(`登录失败 · ${msg}`, 'alert');
      return false;
    } finally {
      submittingRef.current = false;
      if (aliveRef.current && seq === seqRef.current) setSubmitting(false);
    }
  }, [code, countdown, email, terms]);

  return {
    email,
    setEmail,
    onEmailBlur,
    emailErr,
    emailValid,
    code,
    setCode,
    codeErr,
    terms,
    setTerms,
    termsErr,
    sending,
    submitting,
    okSent,
    formError,
    countdownLeft: countdown.left,
    sendCode,
    submit,
  };
}
