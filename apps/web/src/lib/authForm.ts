/**
 * 邮箱验证码表单的共享校验规则与文案。
 * 文案与正则对齐 `design/scripts/forms.js` 的 rules 与 `design/scripts/auth.js` 的字段错误口径；
 * 登录页与播放器登录门禁共用，避免两处校验漂移。
 */

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const EMAIL_ERROR_COPY = '邮箱格式不完整，检查拼写与域名';
export const CODE_ERROR_COPY = '验证码是 6 位数字';
export const TERMS_ERROR_COPY = '请先阅读并同意协议';

/** 发送成功后的重发锁（秒）；真实后端限流时优先按 Retry-After 覆盖 */
export const CODE_RESEND_SECONDS = 60;

export function validateEmail(value: string): string {
  return EMAIL_PATTERN.test(value.trim()) ? '' : EMAIL_ERROR_COPY;
}

export function validateCode(value: string): string {
  return /^\d{6}$/.test(value) ? '' : CODE_ERROR_COPY;
}

export function validateTerms(checked: boolean): string {
  return checked ? '' : TERMS_ERROR_COPY;
}

/** 服务端返回的验证码 TTL（秒）换算成提示里的分钟数；缺省按 5 分钟口径 */
export function codeMinutesOf(expiresInSeconds: number): number {
  const secs =
    typeof expiresInSeconds === 'number' && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
      ? expiresInSeconds
      : 300;
  return Math.max(1, Math.ceil(secs / 60));
}
