import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage } from './LoginPage';
import { Toasts } from '../components/Toasts';
import { TRACKS } from '../test/fixtures';
import { clearToasts, useToasts } from '../hooks/useToasts';
import {
  API_BASE,
  type ApiUser,
} from '../lib/api';
import {
  CODE_ERROR_COPY,
  EMAIL_ERROR_COPY,
  TERMS_ERROR_COPY,
} from '../lib/authForm';
import { resetFailureNotices } from '../hooks/failureNotice';
import { resetPlayerStore } from '../test/utils';
import { AUTH_STORAGE_KEY, awaitAuthSideEffects, resetAuthForTests, useAuthStore } from '../store/authStore';
import { usePlayerStore } from '../store/playerStore';
import { usePlaylistStore } from '../store/playlistStore';
import { resetQueueSyncForTests } from '../store/queueSync';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';

const USER: ApiUser = {
  id: 7,
  email: 'fan@soforge.dev',
  nickname: '乐迷阿岚',
  role: 'listener',
  emailVerified: true,
  createdAt: '2026-12-01T00:00:00Z',
};

function json(status: number, body: unknown, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

interface StubCall {
  url: string;
  method: string;
  body?: Record<string, unknown>;
  headers: Headers;
}

let calls: StubCall[] = [];

function stubApi(responder: (call: StubCall) => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: StubCall = {
        url: String(input),
        method: String(init?.method ?? 'GET').toUpperCase(),
        body: init?.body == null ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>),
        headers: new Headers(init?.headers),
      };
      calls.push(call);
      return responder(call);
    }),
  );
}

/** 默认桩：登录成功、发码成功、收藏列表空；个别用例用路径覆盖 */
function defaultResponder(call: StubCall): Response | Promise<Response> {
  if (call.url.endsWith('/library/favorites') && call.method === 'GET') {
    return json(200, { data: { tracks: [] } });
  }
  if (call.url.endsWith('/auth/email-code') && call.method === 'POST') {
    return json(200, { data: { sent: true, expiresInSeconds: 300 } });
  }
  if (call.url.endsWith('/auth/login') && call.method === 'POST') {
    return json(200, {
      data: { token: 'test-token-login-1', expiresAt: '2026-12-28T12:00:00Z', user: USER },
    });
  }
  return json(404, { error: 'not found', code: 'not_found' });
}

async function flushMicrotasks(times = 12) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function settle() {
  await act(async () => {
    await flushMicrotasks();
  });
}

function ToastHost() {
  const { toasts } = useToasts();
  return <Toasts toasts={toasts} />;
}

function renderLogin() {
  const router = createMemoryRouter(
    [
      { path: '/', element: <div data-testid="route-player">player</div> },
      {
        path: '/login',
        element: (
          <>
            <LoginPage />
            <ToastHost />
          </>
        ),
      },
      { path: '/showcase', element: <div data-testid="route-showcase">showcase</div> },
    ],
    { initialEntries: ['/login'] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

function typeEmail(value: string) {
  const input = document.querySelector<HTMLInputElement>('#in-email');
  if (!input) throw new Error('#in-email 未挂载');
  fireEvent.change(input, { target: { value } });
}

function fillOtp(code: string) {
  for (let i = 0; i < code.length; i += 1) {
    const cell = document.querySelector<HTMLInputElement>(`#oc${i + 1}`);
    if (!cell) throw new Error(`#oc${i + 1} 未挂载`);
    fireEvent.change(cell, { target: { value: code[i] } });
  }
}

function checkTerms() {
  fireEvent.click(document.querySelector('#in-terms') as HTMLInputElement);
}

function fillValidForm() {
  typeEmail(USER.email);
  fillOtp('123456');
  checkTerms();
}

function loginCalls() {
  return calls.filter((c) => c.url.endsWith('/auth/login'));
}

function emailCodeCalls() {
  return calls.filter((c) => c.url.endsWith('/auth/email-code'));
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  usePlaylistStore.getState().resetLibrary();
  resetFavoritesBootstrap();
  resetAuthForTests({ clearStorage: true });
  resetQueueSyncForTests();
  resetFailureNotices();
  clearToasts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.documentElement.removeAttribute('style');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('LoginPage · 页面结构与设计口径', () => {
  it('渲染登录页结构、动态曲库读数与真实页脚，不移植走查条与样本验证码', () => {
    stubApi(defaultResponder);
    renderLogin();

    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent).toContain('把播放队列');
    expect(h1.textContent).toContain('留在你的账号里');
    expect(screen.getByRole('heading', { name: '登录', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('输入邮箱获取 6 位验证码；首次登录会自动创建账号。')).toBeInTheDocument();
    expect(screen.getByText('Email Code Sign-in')).toBeInTheDocument();

    /* 表单与可访问名 */
    const emailInput = screen.getByLabelText(/^邮箱/, { selector: 'input' });
    expect(emailInput).toHaveAttribute('id', 'in-email');
    expect(emailInput).toHaveAttribute('type', 'email');
    expect(emailInput).toHaveAttribute('placeholder', 'you@soforge.dev');
    expect(screen.getByRole('button', { name: '获取验证码' })).toBeInTheDocument();
    const otpGroup = screen.getByRole('group', { name: '验证码' });
    expect(within(otpGroup).getAllByRole('textbox')).toHaveLength(6);
    expect(document.querySelector('#oc1')).toHaveAttribute('autocomplete', 'one-time-code');
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '登录并同步队列' })).toBeInTheDocument();
    expect(screen.getByText('首次登录会自动创建账号，无需单独注册。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '先逛逛播放器' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: '返回播放器' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: '跳到登录表单' })).toHaveAttribute('href', '#pane-email');

    /* 曲库读数取真实 store 长度，不是设计稿的静态 8,240 */
    expect(screen.getByText('曲库 8 首')).toBeInTheDocument();
    expect(screen.queryByText(/8,240/)).toBeNull();
    expect(document.querySelector('.demo-bar')).toBeNull();
    expect(document.body.textContent).not.toContain('000000');

    /* 当前曲目卡 */
    expect(document.querySelector('#nowTitle')?.textContent).toBe(TRACKS[0].title);
    expect(document.querySelector('#nowArtist')?.textContent).toBe(
      `${TRACKS[0].artist} · 万妖图录`,
    );

    /* 真实页脚口径与链接 */
    expect(
      screen.getByText('Soforge Music · 邮箱验证码登录 · 不保存密码，仅在本机保存登录令牌'),
    ).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: '页脚链接' });
    expect(within(nav).getByRole('link', { name: '服务条款' })).toHaveAttribute('href', '#');
    expect(within(nav).getByRole('link', { name: '隐私政策' })).toHaveAttribute('href', '#');
    expect(within(nav).getByRole('link', { name: '设计规范' })).toHaveAttribute('href', '/showcase');
  });

  it('左侧曲库读数随真源列表长度变化', () => {
    stubApi(defaultResponder);
    act(() => {
      usePlayerStore.setState({
        tracks: [TRACKS[0], TRACKS[1], TRACKS[2]],
        order: [0, 1, 2],
        idx: 0,
        time: 0,
        realDur: 0,
      });
    });
    renderLogin();

    expect(screen.getByText('曲库 3 首')).toBeInTheDocument();
    expect(screen.queryByText('曲库 8 首')).toBeNull();
    expect(document.querySelector('#npTitle')).toBeNull();
  });
});

describe('LoginPage · 表单校验', () => {
  it('空提交逐项报错、聚焦首个无效控件，并在输入时实时复验', () => {
    stubApi(defaultResponder);
    renderLogin();

    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    expect(document.querySelector('#e-email')?.textContent).toBe(EMAIL_ERROR_COPY);
    expect(document.querySelector('#e-code')?.textContent).toBe(CODE_ERROR_COPY);
    expect(document.querySelector('#e-terms')?.textContent).toBe(TERMS_ERROR_COPY);
    expect(document.querySelector('#f-email')).toHaveClass('is-invalid');
    expect(document.querySelector('#f-code')).toHaveClass('is-invalid');
    expect(document.querySelector('#f-terms')).toHaveClass('is-invalid');
    expect(document.querySelector('#in-email')).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('#otpSign')).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('#in-terms')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('还有 3 项需要处理')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#in-email'));
    expect(calls).toHaveLength(0);

    /* 邮箱：失焦非空才报格式错；修改时在已报错态实时复验并清错 */
    typeEmail('bad-email');
    fireEvent.blur(document.querySelector('#in-email') as HTMLInputElement);
    expect(document.querySelector('#e-email')?.textContent).toBe(EMAIL_ERROR_COPY);
    typeEmail('fan@soforge.dev');
    expect(document.querySelector('#e-email')?.textContent).toBe('');
    expect(document.querySelector('#f-email')).toHaveClass('is-valid');
    expect(document.querySelector('#in-email')).not.toHaveAttribute('aria-invalid');

    /* 验证码 3 位：报 6 位数字错，聚焦首格 */
    fillOtp('123');
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    expect(document.querySelector('#e-code')?.textContent).toBe(CODE_ERROR_COPY);
    expect(document.querySelector('#e-terms')?.textContent).toBe(TERMS_ERROR_COPY);
    expect(screen.getByText('还有 2 项需要处理')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#oc1'));

    /* 补齐 6 位后只剩协议项，聚焦复选框 */
    fireEvent.change(document.querySelector('#oc4') as HTMLInputElement, { target: { value: '4' } });
    fireEvent.change(document.querySelector('#oc5') as HTMLInputElement, { target: { value: '5' } });
    fireEvent.change(document.querySelector('#oc6') as HTMLInputElement, { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    expect(document.querySelector('#e-email')?.textContent).toBe('');
    expect(document.querySelector('#e-code')?.textContent).toBe('');
    expect(document.querySelector('#e-terms')?.textContent).toBe(TERMS_ERROR_COPY);
    expect(screen.getByText('还有 1 项需要处理')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#in-terms'));

    /* 勾选协议清错，不发任何登录请求（尚未提交） */
    fireEvent.click(document.querySelector('#in-terms') as HTMLInputElement);
    expect(document.querySelector('#e-terms')?.textContent).toBe('');
    expect(document.querySelector('#f-terms')).not.toHaveClass('is-invalid');
    expect(loginCalls()).toHaveLength(0);
  });
});

describe('LoginPage · 发送验证码', () => {
  it('真实请求发码：成功横幅脱敏、倒计时禁用重发、聚焦首格并弹 toast', async () => {
    vi.useFakeTimers();
    stubApi(defaultResponder);
    renderLogin();

    typeEmail(USER.email);
    const sendBtn = document.querySelector<HTMLButtonElement>('#btnSendCode');
    if (!sendBtn) throw new Error('#btnSendCode 未挂载');
    fireEvent.click(sendBtn);
    await settle();

    expect(emailCodeCalls()).toHaveLength(1);
    expect(emailCodeCalls()[0]?.url).toBe(`${API_BASE}/auth/email-code`);
    expect(emailCodeCalls()[0]?.body).toEqual({ email: USER.email });
    expect(emailCodeCalls()[0]?.headers.get('Authorization')).toBeNull();

    const ok = document.querySelector('#ok-code');
    expect(ok).toHaveAttribute('role', 'status');
    expect(ok?.textContent).toContain('验证码已发送至 f***@soforge.dev，5 分钟内有效。');
    expect(document.querySelector('#f-email')).toHaveClass('is-valid');
    expect(screen.getByText('验证码已发送 · 60 秒后可重发')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#oc1'));
    expect(sendBtn).toBeDisabled();
    expect(sendBtn.textContent).toBe('60s 后重发');

    /* 改邮箱收起已发送横幅，但不解除倒计时 */
    typeEmail('second@soforge.dev');
    expect(document.querySelector('#ok-code')).toBeNull();
    expect(sendBtn.textContent).toBe('60s 后重发');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(sendBtn.textContent).toBe('59s 后重发');
    expect(sendBtn).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(sendBtn.textContent).toBe('获取验证码');
    expect(sendBtn).not.toBeDisabled();

    /* 倒计时结束后可再次发送 */
    fireEvent.click(sendBtn);
    await settle();
    expect(emailCodeCalls()).toHaveLength(2);
  });

  it('发送中禁用按钮并防重复点击，成功后再恢复', async () => {
    let release: (res: Response) => void = () => {};
    stubApi((call) => {
      if (call.url.endsWith('/auth/email-code')) {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return defaultResponder(call);
    });
    renderLogin();

    typeEmail(USER.email);
    const sendBtn = document.querySelector<HTMLButtonElement>('#btnSendCode');
    if (!sendBtn) throw new Error('#btnSendCode 未挂载');
    fireEvent.click(sendBtn);
    expect(sendBtn).toBeDisabled();
    expect(sendBtn).toHaveAttribute('aria-busy', 'true');
    expect(sendBtn.textContent).toBe('发送中…');
    fireEvent.click(sendBtn);
    fireEvent.click(sendBtn);
    expect(emailCodeCalls()).toHaveLength(1);

    release(json(200, { data: { sent: true, expiresInSeconds: 300 } }));
    await settle();
    expect(emailCodeCalls()).toHaveLength(1);
    expect(sendBtn).not.toHaveAttribute('aria-busy');
    expect(sendBtn.textContent).toBe('60s 后重发');
    expect(document.querySelector('#ok-code')).not.toBeNull();
  });

  it('邮箱为空或格式不对时不发请求，落邮箱字段错误并聚焦', async () => {
    stubApi(defaultResponder);
    renderLogin();

    const sendBtn = document.querySelector<HTMLButtonElement>('#btnSendCode');
    if (!sendBtn) throw new Error('#btnSendCode 未挂载');
    fireEvent.click(sendBtn);
    await settle();
    expect(document.querySelector('#e-email')?.textContent).toBe(EMAIL_ERROR_COPY);
    expect(document.activeElement).toBe(document.querySelector('#in-email'));
    expect(emailCodeCalls()).toHaveLength(0);

    typeEmail('not-an-email');
    fireEvent.click(sendBtn);
    await settle();
    expect(document.querySelector('#e-email')?.textContent).toBe(EMAIL_ERROR_COPY);
    expect(document.querySelector('#in-email')).toHaveAttribute('aria-invalid', 'true');
    expect(emailCodeCalls()).toHaveLength(0);
  });

  it('发码失败（503）落邮箱错误与 toast，按钮不进入倒计时', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/email-code')
        ? json(503, { error: '邮件登录未启用（SMTP 或 Redis 不可用）', code: 'unavailable' })
        : defaultResponder(call),
    );
    renderLogin();

    typeEmail(USER.email);
    const sendBtn = document.querySelector<HTMLButtonElement>('#btnSendCode');
    if (!sendBtn) throw new Error('#btnSendCode 未挂载');
    fireEvent.click(sendBtn);
    await settle();

    expect(document.querySelector('#e-email')?.textContent).toBe(
      '邮件登录未启用（SMTP 或 Redis 不可用）',
    );
    expect(document.querySelector('#f-email')).toHaveClass('is-invalid');
    expect(document.querySelector('#ok-code')).toBeNull();
    expect(screen.getByText('验证码发送失败 · 邮件登录未启用（SMTP 或 Redis 不可用）')).toBeInTheDocument();
    expect(sendBtn.textContent).toBe('获取验证码');
    expect(sendBtn).not.toBeDisabled();
  });

  it('发码 429 带 Retry-After：按服务端秒数启动重发倒计时', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/email-code')
        ? json(
            429,
            { error: '验证码发送过于频繁，请稍后再试', code: 'rate_limited' },
            { 'Retry-After': '25' },
          )
        : defaultResponder(call),
    );
    renderLogin();

    typeEmail(USER.email);
    const sendBtn = document.querySelector<HTMLButtonElement>('#btnSendCode');
    if (!sendBtn) throw new Error('#btnSendCode 未挂载');
    fireEvent.click(sendBtn);
    await settle();

    expect(document.querySelector('#e-email')?.textContent).toBe('验证码发送过于频繁，请稍后再试');
    expect(screen.getByText('验证码发送失败 · 验证码发送过于频繁，请稍后再试')).toBeInTheDocument();
    expect(sendBtn.textContent).toBe('25s 后重发');
    expect(sendBtn).toBeDisabled();
  });
});

describe('LoginPage · 登录', () => {
  it('登录成功写入 token 与摘要，弹出成功对话框，进入播放器后跳转', async () => {
    stubApi(defaultResponder);
    const { router } = renderLogin();

    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();
    await act(async () => {
      await awaitAuthSideEffects();
    });

    expect(loginCalls()).toHaveLength(1);
    expect(loginCalls()[0]?.url).toBe(`${API_BASE}/auth/login`);
    expect(loginCalls()[0]?.body).toEqual({ email: USER.email, code: '123456' });
    expect(loginCalls()[0]?.headers.get('Authorization')).toBeNull();

    /* 本地会话落盘：token 与脱敏摘要，完整邮箱不落盘 */
    expect(localStorage.getItem('soforge.token')).toBe('test-token-login-1');
    const meta = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? 'null') as Record<string, unknown>;
    expect(meta).toMatchObject({
      signedIn: true,
      method: 'email',
      methodLabel: '邮箱验证码登录',
      account: 'f***@soforge.dev',
    });
    expect(JSON.stringify(meta)).not.toContain(USER.email);
    const auth = useAuthStore.getState();
    expect(auth.signedIn).toBe(true);
    expect(auth.user?.nickname).toBe(USER.nickname);
    expect(auth.expiresAt).toBe('2026-12-28T12:00:00Z');
    expect(auth.lastEnded).toBeNull();
    expect(usePlaylistStore.getState().auth).toBe('member');

    /* 成功对话框挂在 .auth 之外，保证与根层模态一致 */
    const dialog = screen.getByRole('dialog', { name: '登录成功' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-modal-layer', 'true');
    expect(document.querySelector('.auth #okDialog')).toBeNull();
    expect(document.querySelector('#okBackdrop')).not.toBeNull();
    expect(document.querySelector('#okMethod')?.textContent).toBe('邮箱验证码登录');
    expect(document.querySelector('#okAccount')?.textContent).toBe('f***@soforge.dev');
    expect(
      screen.getByText('登录令牌已写入本机。返回播放器后，收藏、歌单与播放队列会同步到这个账号。'),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#okGo'));
    /* 登录页走成功对话框，不按门禁口径再弹一条成功 toast */
    expect(screen.queryByText(/邮箱验证码登录成功/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '进入播放器' }));
    expect(screen.getByTestId('route-player')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('成功对话框「留在本页」只关对话框，保留会话与登录页', async () => {
    stubApi(defaultResponder);
    const { router } = renderLogin();

    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();
    await act(async () => {
      await awaitAuthSideEffects();
    });
    expect(screen.getByRole('dialog', { name: '登录成功' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '留在本页' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.getByRole('heading', { name: '登录', level: 2 })).toBeInTheDocument();
    expect(useAuthStore.getState().signedIn).toBe(true);
    expect(localStorage.getItem('soforge.token')).toBe('test-token-login-1');
  });

  it('成功对话框支持 Esc 与遮罩关闭', async () => {
    stubApi(defaultResponder);
    renderLogin();

    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();
    await act(async () => {
      await awaitAuthSideEffects();
    });
    expect(screen.getByRole('dialog', { name: '登录成功' })).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    /* 再打开一次（页面仍在本地登录态，重新提交可成功；这里用遮罩关闭路径） */
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();
    expect(screen.getByRole('dialog', { name: '登录成功' })).toBeInTheDocument();
    fireEvent.click(document.querySelector('#okBackdrop') as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('提交中显示忙碌并防重复提交，完成后恢复', async () => {
    let release: (res: Response) => void = () => {};
    stubApi((call) => {
      if (call.url.endsWith('/auth/login')) {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return defaultResponder(call);
    });
    renderLogin();

    fillValidForm();
    const submitBtn = document.querySelector<HTMLButtonElement>('#btnSignin');
    if (!submitBtn) throw new Error('#btnSignin 未挂载');
    fireEvent.click(submitBtn);
    expect(submitBtn).toBeDisabled();
    expect(submitBtn).toHaveAttribute('aria-busy', 'true');
    expect(submitBtn.textContent).toBe('正在登录…');
    expect(document.querySelector('#btnSendCode')).toBeDisabled();
    fireEvent.click(submitBtn);
    fireEvent.submit(document.querySelector('#pane-email') as HTMLFormElement);
    expect(loginCalls()).toHaveLength(1);

    release(
      json(200, {
        data: { token: 'test-token-login-1', expiresAt: '2026-12-28T12:00:00Z', user: USER },
      }),
    );
    await settle();
    await act(async () => {
      await awaitAuthSideEffects();
    });
    expect(screen.getByRole('dialog', { name: '登录成功' })).toBeInTheDocument();
    expect(submitBtn).not.toBeDisabled();
    expect(submitBtn.textContent).toBe('登录并同步队列');
  });

  it('401 坏码/过期映射为设计稿拒绝态：banner + 字段错误 + toast + 聚焦首格', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/login')
        ? json(401, { error: '验证码不正确或已过期', code: 'unauthenticated' })
        : defaultResponder(call),
    );
    renderLogin();

    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();

    const banner = document.querySelector('#err-form');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(document.querySelector('#errFormTitle')?.textContent).toBe('验证码不正确或已过期');
    expect(document.querySelector('#errFormBody')?.textContent).toBe(
      '请检查邮箱里的 6 位验证码，或重新获取后再试。',
    );
    expect(document.querySelector('#e-code')?.textContent).toBe('验证码不正确或已过期');
    expect(document.querySelector('#otpSign')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('登录失败 · 验证码不正确或已过期')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#oc1'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(useAuthStore.getState().signedIn).toBe(false);
    const submitBtn = document.querySelector<HTMLButtonElement>('#btnSignin');
    expect(submitBtn?.textContent).toBe('登录并同步队列');
    expect(submitBtn).not.toBeDisabled();
  });

  it('429 登录按 Retry-After 文案提示请求过于频繁（不落字段错误）', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/login')
        ? json(
            429,
            { error: '登录过于频繁，请稍后再试', code: 'rate_limited' },
            { 'Retry-After': '45' },
          )
        : defaultResponder(call),
    );
    renderLogin();

    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();

    expect(document.querySelector('#errFormTitle')?.textContent).toBe('请求过于频繁');
    expect(document.querySelector('#errFormBody')?.textContent).toBe('请 45 秒后重试，或更换邮箱登录。');
    expect(document.querySelector('#e-code')?.textContent).toBe('');
    expect(screen.getByText('登录失败 · 登录过于频繁，请稍后再试')).toBeInTheDocument();
  });

  it('其他登录失败（500）落通用 banner 并保留原因', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/login')
        ? json(500, { error: '登录处理失败', code: 'internal_error' })
        : defaultResponder(call),
    );
    renderLogin();

    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: '登录并同步队列' }));
    await settle();

    expect(document.querySelector('#errFormTitle')?.textContent).toBe('登录未成功');
    expect(document.querySelector('#errFormBody')?.textContent).toBe('登录处理失败');
    expect(screen.getByText('登录失败 · 登录处理失败')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('LoginPage · 外观弹层', () => {
  it('打开：当前选中项聚焦、aria 状态与漫游 tabindex；切换主题/强调色实时生效', () => {
    stubApi(defaultResponder);
    renderLogin();
    const root = document.documentElement;
    expect(root.getAttribute('data-theme')).toBe('obsidian');
    expect(root.getAttribute('data-accent')).toBe('moonlight');

    const lookBtn = screen.getByRole('button', { name: '外观设置' });
    expect(lookBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(lookBtn);

    const menu = screen.getByRole('dialog', { name: '外观设置' });
    expect(lookBtn).toHaveAttribute('aria-expanded', 'true');
    const themeGroup = within(menu).getByRole('radiogroup', { name: '主题' });
    const accentGroup = within(menu).getByRole('radiogroup', { name: '强调色' });
    const themeRadios = within(themeGroup).getAllByRole('radio');
    const accentRadios = within(accentGroup).getAllByRole('radio');
    expect(themeRadios).toHaveLength(6);
    expect(accentRadios).toHaveLength(6);

    /* 打开聚焦当前选中主题；只有选中项可 Tab 到 */
    const obsidian = within(themeGroup).getByRole('radio', { name: /墨夜/ });
    expect(document.activeElement).toBe(obsidian);
    expect(obsidian).toHaveAttribute('aria-checked', 'true');
    expect(obsidian).toHaveAttribute('tabindex', '0');
    expect(within(themeGroup).getByRole('radio', { name: /素白/ })).toHaveAttribute('tabindex', '-1');
    expect(within(accentGroup).getByRole('radio', { name: '月白' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    /* 切换主题：store 与 html 同步，toast 一条 */
    fireEvent.click(within(themeGroup).getByRole('radio', { name: /素白/ }));
    expect(usePlayerStore.getState().theme).toBe('linen');
    expect(root.getAttribute('data-theme')).toBe('linen');
    expect(within(themeGroup).getByRole('radio', { name: /素白/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(themeGroup).getByRole('radio', { name: /素白/ })).toHaveAttribute('tabindex', '0');
    expect(obsidian).toHaveAttribute('aria-checked', 'false');
    expect(obsidian).toHaveAttribute('tabindex', '-1');
    expect(screen.getByText('主题已切换 · 素白')).toBeInTheDocument();

    /* 切换强调色：不加 toast */
    fireEvent.click(within(accentGroup).getByRole('radio', { name: '翡翠' }));
    expect(usePlayerStore.getState().accent).toBe('jade');
    expect(root.getAttribute('data-accent')).toBe('jade');
    expect(within(accentGroup).getByRole('radio', { name: '翡翠' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    /* 强调色切换不弹 toast：toast 区仍只有主题那一条 */
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(document.querySelector('.toast span')?.textContent).toBe('主题已切换 · 素白');

    expect(menu.textContent).toContain('偏好只存在这台浏览器，进入播放器后继续生效。');
  });

  it('方向键在 radiogroup 内循环换值并移动焦点（主题有 toast、强调色无）', () => {
    stubApi(defaultResponder);
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: '外观设置' }));
    const menu = screen.getByRole('dialog', { name: '外观设置' });
    const themeGroup = within(menu).getByRole('radiogroup', { name: '主题' });
    const accentGroup = within(menu).getByRole('radiogroup', { name: '强调色' });

    const obsidian = within(themeGroup).getByRole('radio', { name: /墨夜/ });
    obsidian.focus();
    fireEvent.keyDown(obsidian, { key: 'ArrowUp' });
    /* 从第一项向上循环到末项 素白 */
    expect(usePlayerStore.getState().theme).toBe('linen');
    const linen = within(themeGroup).getByRole('radio', { name: /素白/ });
    expect(document.activeElement).toBe(linen);
    expect(linen).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('主题已切换 · 素白')).toBeInTheDocument();

    fireEvent.keyDown(linen, { key: 'ArrowDown' });
    expect(usePlayerStore.getState().theme).toBe('obsidian');
    expect(document.activeElement).toBe(obsidian);

    const moonlight = within(accentGroup).getByRole('radio', { name: '月白' });
    moonlight.focus();
    fireEvent.keyDown(moonlight, { key: 'ArrowRight' });
    expect(usePlayerStore.getState().accent).toBe('jade');
    const jade = within(accentGroup).getByRole('radio', { name: '翡翠' });
    expect(document.activeElement).toBe(jade);
    expect(jade).toHaveAttribute('aria-checked', 'true');
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
  });

  it('Tab 圈在弹层内、Esc 关闭归还焦点、点外部关闭且点内部不关', () => {
    stubApi(defaultResponder);
    renderLogin();
    const lookBtn = screen.getByRole('button', { name: '外观设置' });
    fireEvent.click(lookBtn);
    const menu = screen.getByRole('dialog', { name: '外观设置' });
    const themeGroup = within(menu).getByRole('radiogroup', { name: '主题' });
    const accentGroup = within(menu).getByRole('radiogroup', { name: '强调色' });
    const firstFocusable = within(themeGroup).getByRole('radio', { name: /墨夜/ });
    const lastFocusable = within(accentGroup).getByRole('radio', { name: '月白' });

    lastFocusable.focus();
    fireEvent.keyDown(lastFocusable, { key: 'Tab' });
    expect(document.activeElement).toBe(firstFocusable);
    fireEvent.keyDown(firstFocusable, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastFocusable);

    /* 点击弹层内部不关 */
    fireEvent.mouseDown(firstFocusable);
    expect(screen.getByRole('dialog', { name: '外观设置' })).toBeInTheDocument();

    /* Esc：关闭并焦点还给 #btnLook */
    fireEvent.keyDown(lastFocusable, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '外观设置' })).toBeNull();
    expect(lookBtn).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(lookBtn);

    /* 点外部关闭 */
    fireEvent.click(lookBtn);
    expect(screen.getByRole('dialog', { name: '外观设置' })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: '外观设置' })).toBeNull();
  });
});

describe('LoginPage · 占位链接与导航', () => {
  it('条款/隐私占位链接给 toast 且不误勾协议', () => {
    stubApi(defaultResponder);
    const { router } = renderLogin();

    const termsBlock = document.querySelector('#f-terms') as HTMLElement;
    const termsLink = within(termsBlock).getByRole('link', { name: '《服务条款》' });
    fireEvent.click(termsLink);
    expect(screen.getByText('设计稿占位：《服务条款》正文不在本稿范围')).toBeInTheDocument();
    expect(document.querySelector('#in-terms')).not.toBeChecked();

    fireEvent.click(within(termsBlock).getByRole('link', { name: '《隐私政策》' }));
    expect(screen.getByText('设计稿占位：《隐私政策》正文不在本稿范围')).toBeInTheDocument();
    expect(document.querySelector('#in-terms')).not.toBeChecked();

    /* 页脚占位链接 */
    const nav = screen.getByRole('navigation', { name: '页脚链接' });
    fireEvent.click(within(nav).getByRole('link', { name: '服务条款' }));
    expect(screen.getByText('设计稿占位：服务条款正文不在本稿范围')).toBeInTheDocument();
    fireEvent.click(within(nav).getByRole('link', { name: '隐私政策' }));
    expect(screen.getByText('设计稿占位：隐私政策正文不在本稿范围')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('返回播放器 / 先逛逛播放器 / 设计规范都走真实路由', async () => {
    stubApi(defaultResponder);
    const { router } = renderLogin();

    fireEvent.click(screen.getByRole('link', { name: '返回播放器' }));
    expect(screen.getByTestId('route-player')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');

    await act(async () => {
      await router.navigate('/login');
    });
    fireEvent.click(screen.getByRole('link', { name: '先逛逛播放器' }));
    expect(screen.getByTestId('route-player')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');

    await act(async () => {
      await router.navigate('/login');
    });
    fireEvent.click(screen.getByRole('link', { name: '设计规范' }));
    expect(screen.getByTestId('route-showcase')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/showcase');
  });
});
