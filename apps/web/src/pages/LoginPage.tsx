import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AuthSuccessDialog } from '../components/AuthSuccessDialog';
import { Cover } from '../components/Cover';
import { Icon } from '../components/Icon';
import { OtpInput, type OtpInputHandle } from '../components/OtpInput';
import { Stage } from '../components/Stage';
import {
  ACCENTS,
  THEMES,
  themeName,
  type AccentId,
  type ThemeId,
} from '../data/themes';
import { useEmailCodeForm } from '../hooks/useEmailCodeForm';
import { usePlayerTheme } from '../hooks/usePlayerTheme';
import { useToasts } from '../hooks/useToasts';
import { notifyPlaceholder } from '../lib/placeholderNotice';
import { albumFaceOf } from '../lib/trackBridge';
import { ROUTE_PATHS } from '../router/constants';
import { selectCurrentTrack, trackListOf, usePlayerStore } from '../store/playerStore';

/**
 * 邮箱验证码登录页（design/auth.html）。
 *
 * - 外观轴复用 `playerStore`（theme/accent 与播放器共用同一份持久化），弹层结构、键盘单选
 *   （方向键换值 + 漫游 tabindex）、Esc / 点外部关闭与焦点归还都对齐设计稿的 F.layer。
 * - 表单控制器 `useEmailCodeForm` 走真实 `POST /auth/email-code` 与 `POST /auth/login`；
 *   成功对话框条件挂载在 `.auth` 之外（`.auth` 自带 z-index:1 层叠上下文且可滚动，
 *   留在里面会被 toast 层压住，也偏离设计稿把模态放在根层的结构）。
 * - 与设计稿的偏离：不移植 `.demo-bar` 走查条与 `000000` 样本；页脚改为真实口径；
 *   左侧「曲库读数」用真实列表长度而非静态 8,240；服务条款/隐私政策是占位链接（toast 说明）。
 */
export function LoginPage() {
  const navigate = useNavigate();
  const { toast } = useToasts();
  usePlayerTheme();

  const theme = usePlayerStore((s) => s.theme);
  const accent = usePlayerStore((s) => s.accent);
  const setTheme = usePlayerStore((s) => s.setTheme);
  const setAccent = usePlayerStore((s) => s.setAccent);
  const tracks = usePlayerStore(trackListOf);
  const current = usePlayerStore(selectCurrentTrack);
  const album = current ? albumFaceOf(current) : null;

  const [success, setSuccess] = useState<{ account: string } | null>(null);
  const [lookOpen, setLookOpen] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const otpRef = useRef<OtpInputHandle>(null);
  const termsRef = useRef<HTMLInputElement>(null);
  const lookRef = useRef<HTMLDivElement>(null);
  const lookBtnRef = useRef<HTMLButtonElement>(null);
  const lookMenuRef = useRef<HTMLDivElement>(null);

  const form = useEmailCodeForm({
    focusEmail: () => emailRef.current?.focus(),
    focusCode: () => otpRef.current?.focusFirst(),
    focusTerms: () => termsRef.current?.focus(),
    onSignedIn: ({ masked }) => setSuccess({ account: masked }),
  });

  /* 外观弹层：打开聚焦当前选中项；Esc 关闭并归还焦点；Tab 圈在弹层内；点外部关闭 */
  useEffect(() => {
    if (!lookOpen) return;
    const menu = lookMenuRef.current;
    if (!menu) return;

    const checked = menu.querySelector<HTMLElement>('.look__opt[aria-checked="true"]');
    const firstOpt = menu.querySelector<HTMLElement>('.look__opt');
    (checked ?? firstOpt)?.focus();

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setLookOpen(false);
        lookBtnRef.current?.focus();
        return;
      }
      if (ev.key !== 'Tab') return;
      const list = Array.from(
        menu.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"])'),
      );
      if (list.length === 0) {
        ev.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey && (active === first || !menu.contains(active))) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && (active === last || !menu.contains(active))) {
        ev.preventDefault();
        first.focus();
      }
    };

    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target instanceof Node ? ev.target : null;
      if (target && lookRef.current?.contains(target)) return;
      setLookOpen(false);
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onDocDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onDocDown);
    };
  }, [lookOpen]);

  const pickTheme = (id: ThemeId) => {
    setTheme(id);
    toast(`主题已切换 · ${themeName(id)}`);
  };

  const pickAccent = (id: AccentId) => {
    setAccent(id);
  };

  /* 两组都用 radio 的漫游 tabindex：Tab 每组只停一次，方向键换值并移动焦点 */
  const onRadioKeyDown = (ev: ReactKeyboardEvent<HTMLDivElement>, group: 'theme' | 'accent') => {
    const idx = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].indexOf(ev.key);
    if (idx < 0) return;
    const opts = Array.from(ev.currentTarget.querySelectorAll<HTMLButtonElement>('.look__opt'));
    if (opts.length === 0) return;
    let at = opts.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) at = 0;
    const step = idx === 0 || idx === 1 ? -1 : 1;
    const next = opts[(at + step + opts.length) % opts.length];
    if (!next) return;
    ev.preventDefault();
    if (group === 'theme') {
      const id = next.dataset.themeId as ThemeId | undefined;
      if (id) pickTheme(id);
    } else {
      const id = next.dataset.accentId as AccentId | undefined;
      if (id) pickAccent(id);
    }
    next.focus();
  };

  const onSubmit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    void form.submit();
  };

  const placeholderLink = (label: string) => (ev: ReactMouseEvent<HTMLAnchorElement>) => {
    ev.preventDefault();
    notifyPlaceholder(label);
  };

  const termsPlaceholder = (label: string) => (ev: ReactMouseEvent<HTMLAnchorElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    notifyPlaceholder(label);
  };

  return (
    <>
      <a className="skip-link" href="#pane-email">
        跳到登录表单
      </a>
      <Stage art={album?.art ?? ''} />

      <div className="auth">
        <header className="auth__top">
          <div className="brand">
            <span className="brand__mark" aria-hidden="true">
              <Icon name="waveform" />
            </span>
            <span>
              <span className="brand__name">Soforge Music</span>
              <br />
              <span className="brand__sub">Sign in</span>
            </span>
          </div>
          <div className="spacer" />

          <div className="look" ref={lookRef}>
            <button
              ref={lookBtnRef}
              className="btn btn--quiet look__btn"
              id="btnLook"
              type="button"
              aria-label="外观设置"
              aria-haspopup="dialog"
              aria-expanded={lookOpen}
              aria-controls="lookMenu"
              onClick={() => setLookOpen((open) => !open)}
            >
              <Icon name="palette" aria-hidden="true" />
              <span>外观</span>
            </button>
            {lookOpen && (
              <div
                className="menu is-open look__menu"
                id="lookMenu"
                role="dialog"
                aria-label="外观设置"
                ref={lookMenuRef}
              >
                <p className="menu__head">Theme · 主题</p>
                <div
                  className="look__col"
                  id="swThemes"
                  role="radiogroup"
                  aria-label="主题"
                  onKeyDown={(ev) => onRadioKeyDown(ev, 'theme')}
                >
                  {THEMES.map((t) => (
                    <button
                      key={t.id}
                      className="look__opt"
                      type="button"
                      role="radio"
                      data-theme-id={t.id}
                      aria-checked={theme === t.id}
                      tabIndex={theme === t.id ? 0 : -1}
                      onClick={() => pickTheme(t.id)}
                    >
                      <span className="look__sw" aria-hidden="true">
                        {t.sw.map((c, i) => (
                          <i key={i} style={{ '--c': c } as CSSProperties} />
                        ))}
                      </span>
                      <span className="look__n">{t.name}</span>
                      <span className="look__e">{t.en}</span>
                    </button>
                  ))}
                </div>
                <p className="menu__head">Accent · 强调色</p>
                <div
                  className="look__col look__col--acc"
                  id="swAccents"
                  role="radiogroup"
                  aria-label="强调色"
                  onKeyDown={(ev) => onRadioKeyDown(ev, 'accent')}
                >
                  {ACCENTS.map((a) => (
                    <button
                      key={a.id}
                      className="look__opt"
                      type="button"
                      role="radio"
                      data-accent-id={a.id}
                      aria-checked={accent === a.id}
                      tabIndex={accent === a.id ? 0 : -1}
                      onClick={() => pickAccent(a.id)}
                    >
                      <span
                        className="look__dot"
                        style={{ '--dot': a.hsl } as CSSProperties}
                        aria-hidden="true"
                      />
                      <span className="look__n">{a.name}</span>
                    </button>
                  ))}
                </div>
                <p className="field__hint look__note">偏好只存在这台浏览器，进入播放器后继续生效。</p>
              </div>
            )}
          </div>

          <Link className="btn btn--ghost" to={ROUTE_PATHS.player} aria-label="返回播放器">
            <Icon name="chevron-left" aria-hidden="true" />
            <span>返回播放器</span>
          </Link>
        </header>

        <div className="auth__inner">
          <div className="auth__grid">
            <section className="auth__aside" aria-labelledby="authH1">
              <p className="auth__kick">Email Code Sign-in</p>
              <h1 className="auth__h1" id="authH1">
                把播放队列
                <br />
                留在<em>你的账号里</em>
              </h1>
              <p className="lede">
                使用邮箱验证码登录。登录后收藏、歌单与播放队列会同步到账号，换一台设备也能接着听；未登录时也能试听，队列与偏好只保存在这台浏览器。
              </p>

              <ul className="feat">
                <li>
                  <span className="feat__ico" aria-hidden="true">
                    <Icon name="list" />
                  </span>
                  <span>
                    <b>队列同步</b>
                    <span>顺序、成员与当前曲目上传账号，换设备继续播放</span>
                  </span>
                </li>
                <li>
                  <span className="feat__ico" aria-hidden="true">
                    <Icon name="heart" />
                  </span>
                  <span>
                    <b>收藏与歌单</b>
                    <span>喜欢的曲目与自建歌单跟随同一个账号</span>
                  </span>
                </li>
                <li>
                  <span className="feat__ico" aria-hidden="true">
                    <Icon name="mail" />
                  </span>
                  <span>
                    <b>邮箱验证码</b>
                    <span>6 位验证码 5 分钟内有效，首次登录自动创建账号</span>
                  </span>
                </li>
              </ul>

              <div className="nowcard">
                <span className="nowcard__art">
                  <Cover
                    src={album?.art}
                    alt={album ? `${album.name} 封面` : ''}
                    hue={album?.hue}
                    seed={current?.id ?? ''}
                  />
                </span>
                <span>
                  <span className="nowcard__t" id="nowTitle">
                    {current ? current.title : '暂无播放曲目'}
                  </span>
                  <span className="nowcard__a" id="nowArtist">
                    {current && album
                      ? `${current.artist} · ${album.name}`
                      : '曲库加载后在这里显示当前曲目'}
                  </span>
                </span>
                <span className="eq" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>

              <div className="spec-line" style={{ marginTop: 'var(--sp-4)' }}>
                <span>曲库 {tracks.length} 首</span>
                <span className="sep">·</span>
                <span>队列上限 2,000 首</span>
                <span className="sep">·</span>
                <span>偏好与队列本机保留</span>
              </div>
            </section>

            <section className="panel" id="authPanel" aria-label="邮箱验证码登录">
              <div className="panel__head">
                <h2 className="panel__title">登录</h2>
                <p className="panel__sub">输入邮箱获取 6 位验证码；首次登录会自动创建账号。</p>
              </div>

              <form className="form-stack" id="pane-email" noValidate onSubmit={onSubmit}>
                {form.okSent && (
                  <div className="banner banner--ok" id="ok-code" role="status">
                    <Icon name="check" aria-hidden="true" />
                    <span className="banner__body" id="okCodeBody">
                      验证码已发送至 {form.okSent.account}，{form.okSent.minutes} 分钟内有效。
                    </span>
                  </div>
                )}
                {form.formError && (
                  <div className="banner banner--danger" id="err-form" role="alert">
                    <Icon name="alert" aria-hidden="true" />
                    <span className="banner__body">
                      <span className="banner__title" id="errFormTitle">
                        {form.formError.title}
                      </span>
                      <br />
                      <span id="errFormBody">{form.formError.body}</span>
                    </span>
                  </div>
                )}

                <div
                  className={`field${form.emailErr ? ' is-invalid' : ''}${form.emailValid ? ' is-valid' : ''}`}
                  id="f-email"
                >
                  <div className="field__row">
                    <label className="field__label" htmlFor="in-email">
                      邮箱
                      <span className="field__req" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <button
                      className="field__tool field__tool--inline"
                      type="button"
                      id="btnSendCode"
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
                      id="in-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="you@soforge.dev"
                      aria-describedby="h-email e-email"
                      aria-invalid={form.emailErr ? 'true' : undefined}
                      value={form.email}
                      onChange={(ev) => form.setEmail(ev.target.value)}
                      onBlur={form.onEmailBlur}
                    />
                  </div>
                  <p className="field__err" id="e-email">
                    <Icon name="alert" aria-hidden="true" />
                    <span>{form.emailErr}</span>
                  </p>
                  <p className="field__hint" id="h-email">
                    验证码只用于本次登录；发送后 60 秒内不可重复获取，同一邮箱每日有次数上限。
                  </p>
                </div>

                <div className={`field${form.codeErr ? ' is-invalid' : ''}`} id="f-code">
                  <label className="field__label" htmlFor="oc1">
                    验证码
                    <span className="field__req" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <OtpInput
                    ref={otpRef}
                    id="otpSign"
                    idPrefix="oc"
                    value={form.code}
                    onChange={form.setCode}
                    invalid={Boolean(form.codeErr)}
                  />
                  <p className="field__err" id="e-code">
                    <Icon name="alert" aria-hidden="true" />
                    <span>{form.codeErr}</span>
                  </p>
                  <p className="field__hint" id="h-code">
                    验证码为 6 位数字，5 分钟内有效；错误或过期时需重新获取。
                  </p>
                </div>

                <div className={`terms field${form.termsErr ? ' is-invalid' : ''}`} id="f-terms">
                  <label className="check check--hit">
                    <input
                      ref={termsRef}
                      type="checkbox"
                      id="in-terms"
                      checked={form.terms}
                      aria-invalid={form.termsErr ? 'true' : undefined}
                      onChange={(ev) => form.setTerms(ev.target.checked)}
                    />
                    <span>
                      我已阅读并同意
                      <a
                        className="link"
                        href="#"
                        onClick={termsPlaceholder('《服务条款》')}
                      >
                        《服务条款》
                      </a>
                      与
                      <a
                        className="link"
                        href="#"
                        onClick={termsPlaceholder('《隐私政策》')}
                      >
                        《隐私政策》
                      </a>
                      ，同意将播放队列、收藏与歌单同步到我的账号。
                    </span>
                  </label>
                  <p className="field__err" id="e-terms">
                    <Icon name="alert" aria-hidden="true" />
                    <span>{form.termsErr}</span>
                  </p>
                </div>

                <button
                  className="btn btn--primary btn--lg btn--block"
                  type="submit"
                  id="btnSignin"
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

              <div className="panel__foot">
                <span>首次登录会自动创建账号，无需单独注册。</span>
                <Link to={ROUTE_PATHS.player}>先逛逛播放器</Link>
              </div>
            </section>
          </div>
        </div>

        <footer className="auth__foot">
          <span>Soforge Music · 邮箱验证码登录 · 不保存密码，仅在本机保存登录令牌</span>
          <nav aria-label="页脚链接">
            <a href="#" onClick={placeholderLink('服务条款')}>
              服务条款
            </a>
            <a href="#" onClick={placeholderLink('隐私政策')}>
              隐私政策
            </a>
            <Link to={ROUTE_PATHS.showcase}>设计规范</Link>
          </nav>
        </footer>
      </div>

      {success && (
        <AuthSuccessDialog
          account={success.account}
          onClose={() => setSuccess(null)}
          onEnter={() => navigate(ROUTE_PATHS.player)}
        />
      )}
    </>
  );
}
