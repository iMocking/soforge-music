import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountControl } from './AccountControl';
import { Toasts } from './Toasts';
import { clearToasts, useToasts } from '../hooks/useToasts';
import { API_BASE, type ApiUser } from '../lib/api';
import { resetFailureNotices } from '../hooks/failureNotice';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { resetPlayerStore } from '../test/utils';
import {
  AUTH_STORAGE_KEY,
  awaitAuthSideEffects,
  resetAuthForTests,
  useAuthStore,
  type AuthSessionMeta,
} from '../store/authStore';
import { usePlayerStore } from '../store/playerStore';
import { usePlaylistStore } from '../store/playlistStore';
import { resetQueueSyncForTests } from '../store/queueSync';

const USER: ApiUser = {
  id: 42,
  email: 'fan@soforge.dev',
  nickname: '乐迷阿岚',
  role: 'listener',
  emailVerified: true,
  createdAt: '2026-12-01T00:00:00Z',
};

const META: AuthSessionMeta = {
  signedIn: true,
  method: 'email',
  methodLabel: '邮箱验证码登录',
  account: 'f***@soforge.dev',
  ts: 1767000000000,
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

function defaultResponder(call: StubCall): Response | Promise<Response> {
  if (call.url.endsWith('/library/favorites') && call.method === 'GET') {
    return json(200, { data: { tracks: [] } });
  }
  if (call.url.endsWith('/auth/email-code') && call.method === 'POST') {
    return json(200, { data: { sent: true, expiresInSeconds: 300 } });
  }
  if (call.url.endsWith('/auth/login') && call.method === 'POST') {
    return json(200, {
      data: { token: 'test-token-account-1', expiresAt: '2026-12-28T12:00:00Z', user: USER },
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

function renderAccount(onOpenSettings = vi.fn()) {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <>
            <AccountControl onOpenSettings={onOpenSettings} />
            <ToastHost />
          </>
        ),
      },
      { path: '/login', element: <div data-testid="route-login">login page marker</div> },
    ],
    { initialEntries: ['/'] },
  );
  return {
    onOpenSettings,
    router,
    ...render(<RouterProvider router={router} />),
  };
}

function seedSignedIn() {
  localStorage.setItem('soforge.token', 'test-token-account-1');
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(META));
  useAuthStore.setState({
    hydrated: true,
    signedIn: true,
    status: 'ready',
    meta: META,
    user: USER,
    expiresAt: '2026-12-28T12:00:00Z',
    lastEnded: null,
    sessionId: 1,
  });
  usePlaylistStore.setState({
    favorites: { 'k1': { addedAt: 1 }, 'k2': { addedAt: 2 } },
  });
}

function accountButton() {
  return document.querySelector<HTMLButtonElement>('#btnAccount') as HTMLButtonElement;
}

function openGate() {
  fireEvent.click(accountButton());
  return screen.getByRole('dialog', { name: '登录后继续' });
}

function typeGateEmail(value: string) {
  fireEvent.change(document.querySelector('#in-gate-email') as HTMLInputElement, {
    target: { value },
  });
}

function fillGateOtp(code: string) {
  for (let i = 0; i < code.length; i += 1) {
    fireEvent.change(document.querySelector(`#gc${i + 1}`) as HTMLInputElement, {
      target: { value: code[i] },
    });
  }
}

function fillGateForm() {
  typeGateEmail(USER.email);
  fillGateOtp('123456');
  fireEvent.click(document.querySelector('#in-gate-terms') as HTMLInputElement);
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
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AccountControl · 未登录与登录门禁', () => {
  it('未登录顶栏入口可访问名为「登录」，门禁 Portal 到 body 并初始聚焦邮箱', () => {
    stubApi(defaultResponder);
    renderAccount();
    const btn = accountButton();
    expect(btn).toHaveAttribute('aria-label', '登录');
    expect(btn).toHaveAttribute('aria-haspopup', 'menu');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('#acctWrap')).toHaveAttribute('data-signed', 'false');
    expect(btn.querySelector('svg use')?.getAttribute('href')).toBe('#i-user');

    const dialog = openGate();
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-modal-layer', 'true');
    expect(dialog.parentElement).toBe(document.body);
    expect(document.querySelector('#acctWrap #dlgLogin')).toBeNull();
    expect(document.querySelector('#gateBackdrop')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '登录后继续', level: 2 })).toBeInTheDocument();
    expect(
      screen.getByText('用邮箱验证码登录，登录后会同步收藏、歌单与播放队列；首次登录自动创建账号。'),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#in-gate-email'));
    expect(document.querySelector('#otpGate')).toHaveClass('otp--sm');
    expect(document.querySelector('#gc1')).toHaveAttribute('autocomplete', 'one-time-code');
  });

  it('关闭按钮、Esc、遮罩都能关门禁并把焦点还给顶栏按钮', () => {
    stubApi(defaultResponder);
    renderAccount();
    const btn = accountButton();

    /* 关闭按钮 */
    fireEvent.click(within(openGate()).getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog', { name: '登录后继续' })).toBeNull();
    expect(document.activeElement).toBe(btn);

    /* Esc */
    openGate();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '登录后继续' })).toBeNull();
    expect(document.activeElement).toBe(btn);

    /* 遮罩 */
    openGate();
    fireEvent.click(document.querySelector('#gateBackdrop') as HTMLElement);
    expect(screen.queryByRole('dialog', { name: '登录后继续' })).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('门禁 Tab 首尾循环：末项 Tab 回关闭按钮，首项 Shift+Tab 到末项', () => {
    stubApi(defaultResponder);
    renderAccount();
    openGate();
    const dialog = screen.getByRole('dialog', { name: '登录后继续' });
    const focusable = dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    expect(first).toHaveAttribute('aria-label', '关闭');
    expect(last).toHaveTextContent('前往完整登录页');

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('门禁复用真实发码链路：脱敏横幅、倒计时禁用、聚焦首格与 toast', async () => {
    stubApi(defaultResponder);
    renderAccount();
    openGate();

    typeGateEmail(USER.email);
    fireEvent.click(document.querySelector('#btnGateSend') as HTMLButtonElement);
    await settle();

    const codeCalls = calls.filter((c) => c.url.endsWith('/auth/email-code'));
    expect(codeCalls).toHaveLength(1);
    expect(codeCalls[0]?.url).toBe(`${API_BASE}/auth/email-code`);
    expect(codeCalls[0]?.body).toEqual({ email: USER.email });
    expect(document.querySelector('#gateCodeHint')?.textContent).toBe(
      '验证码已发送至 f***@soforge.dev，5 分钟内有效。',
    );
    const sendBtn = document.querySelector<HTMLButtonElement>('#btnGateSend');
    expect(sendBtn).toBeDisabled();
    expect(sendBtn?.textContent).toBe('60s 后重发');
    expect(document.activeElement).toBe(document.querySelector('#gc1'));
    expect(screen.getByText('验证码已发送 · 60 秒后可重发')).toBeInTheDocument();
  });

  it('门禁空提交落三处字段错误与 toast，并聚焦邮箱', () => {
    stubApi(defaultResponder);
    renderAccount();
    openGate();

    fireEvent.click(document.querySelector('#btnGateEmail') as HTMLButtonElement);
    expect(document.querySelector('#e-gate-email')?.textContent).toBe('邮箱格式不完整，检查拼写与域名');
    expect(document.querySelector('#e-gate-code')?.textContent).toBe('验证码是 6 位数字');
    expect(document.querySelector('#e-gate-terms')?.textContent).toBe('请先阅读并同意协议');
    expect(screen.getByText('还有 3 项需要处理')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#in-gate-email'));
    expect(calls).toHaveLength(0);
  });

  it('门禁登录成功：只弹 toast、无成功对话框，门禁自动关闭并切到已登录头部', async () => {
    stubApi(defaultResponder);
    renderAccount();
    openGate();
    fillGateForm();
    fireEvent.click(document.querySelector('#btnGateEmail') as HTMLButtonElement);
    await settle();
    await act(async () => {
      await awaitAuthSideEffects();
    });

    const loginCalls = calls.filter((c) => c.url.endsWith('/auth/login'));
    expect(loginCalls).toHaveLength(1);
    expect(loginCalls[0]?.body).toEqual({ email: USER.email, code: '123456' });
    expect(screen.queryByRole('dialog', { name: '登录后继续' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: '登录成功' })).toBeNull();
    expect(document.querySelector('#okDialog')).toBeNull();
    expect(screen.getByText('邮箱验证码登录成功 · f***@soforge.dev')).toBeInTheDocument();
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(localStorage.getItem('soforge.token')).toBe('test-token-account-1');
    expect(useAuthStore.getState().signedIn).toBe(true);
    expect(usePlaylistStore.getState().auth).toBe('member');
    expect(accountButton()).toHaveAttribute('aria-label', '乐迷阿岚 的账户菜单');
    expect(document.activeElement).toBe(accountButton());
  });

  it('门禁 401：设计稿口径不显示表单 banner，只落验证码字段错误 + toast + 聚焦首格', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/login')
        ? json(401, { error: '验证码不正确或已过期', code: 'unauthenticated' })
        : defaultResponder(call),
    );
    renderAccount();
    openGate();
    fillGateForm();
    fireEvent.click(document.querySelector('#btnGateEmail') as HTMLButtonElement);
    await settle();

    expect(document.querySelector('#gate-err')).toBeNull();
    expect(document.querySelector('#e-gate-code')?.textContent).toBe('验证码不正确或已过期');
    expect(document.querySelector('#otpGate')).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('#gc1')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('登录失败 · 验证码不正确或已过期')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#gc1'));
    expect(screen.getByRole('dialog', { name: '登录后继续' })).toBeInTheDocument();
    expect(useAuthStore.getState().signedIn).toBe(false);
    expect(localStorage.getItem('soforge.token')).toBeNull();
  });

  it('门禁非 401 失败补一条 #gate-err banner，并保留 toast', async () => {
    stubApi((call) =>
      call.url.endsWith('/auth/login')
        ? json(500, { error: '登录处理失败', code: 'internal_error' })
        : defaultResponder(call),
    );
    renderAccount();
    openGate();
    fillGateForm();
    fireEvent.click(document.querySelector('#btnGateEmail') as HTMLButtonElement);
    await settle();

    const banner = document.querySelector('#gate-err');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner?.textContent).toContain('登录未成功');
    expect(banner?.textContent).toContain('登录处理失败');
    expect(screen.getByText('登录失败 · 登录处理失败')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '登录后继续' })).toBeInTheDocument();
  });

  it('门禁条款占位链接只给 toast 且不误勾复选框', () => {
    stubApi(defaultResponder);
    renderAccount();
    openGate();

    const terms = document.querySelector('#f-gate-terms') as HTMLElement;
    fireEvent.click(within(terms).getByRole('link', { name: '《服务条款》' }));
    expect(screen.getByText('设计稿占位：《服务条款》正文不在本稿范围')).toBeInTheDocument();
    expect(document.querySelector('#in-gate-terms')).not.toBeChecked();
    fireEvent.click(within(terms).getByRole('link', { name: '《隐私政策》' }));
    expect(screen.getByText('设计稿占位：《隐私政策》正文不在本稿范围')).toBeInTheDocument();
    expect(document.querySelector('#in-gate-terms')).not.toBeChecked();
  });

  it('「前往完整登录页」关闭门禁并导航到 /login', () => {
    stubApi(defaultResponder);
    const { router } = renderAccount();
    openGate();

    fireEvent.click(screen.getByRole('link', { name: '前往完整登录页' }));
    expect(screen.queryByRole('dialog', { name: '登录后继续' })).toBeNull();
    expect(screen.getByTestId('route-login')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });
});

describe('AccountControl · 已登录账户菜单', () => {
  it('打开菜单：真实昵称/脱敏账号/ID/收藏计数，下载与会员诚实占位，初始聚焦首项', () => {
    stubApi(defaultResponder);
    seedSignedIn();
    renderAccount();

    const btn = accountButton();
    expect(btn).toHaveAttribute('aria-label', '乐迷阿岚 的账户菜单');
    expect(document.querySelector('#acctWrap')).toHaveAttribute('data-signed', 'true');
    expect(document.querySelector('#acctAvatar')?.textContent).toBe('乐');
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByRole('menu', { name: '账户菜单' });
    expect(menu).toHaveAttribute('id', 'acctMenu');
    expect(document.querySelector('#menuName')?.textContent).toBe('乐迷阿岚');
    expect(document.querySelector('#menuHandle')?.textContent).toBe('f***@soforge.dev');
    expect(document.querySelector('#menuUid')?.textContent).toBe('ID 42');
    expect(document.querySelector('#menuPlan')?.textContent).toContain('未开通');
    expect(document.querySelector('#menuLiked')?.textContent).toBe('2');
    expect(document.querySelector('#menuDl')?.textContent).toBe('—');
    expect(document.querySelector('#menuPlanName')?.textContent).toBe('—');
    expect(document.querySelector('#menuDev')?.textContent).toBe('—');

    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((el) => el.textContent?.trim())).toEqual([
      '个人中心',
      '我的收藏2',
      '下载管理—',
      '会员—',
      '设备—',
      '外观',
      '退出登录',
    ]);
    expect(document.activeElement).toBe(items[0]);
  });

  it('未实现菜单项各弹占位 toast、收起菜单并把焦点还给入口', () => {
    stubApi(defaultResponder);
    seedSignedIn();
    renderAccount();
    const btn = accountButton();

    const cases: Array<[string, string]> = [
      ['个人中心', '个人中心页'],
      ['我的收藏', '我的收藏页'],
      ['下载管理', '下载管理页'],
      ['会员', '会员页'],
      ['设备', '设备页'],
    ];
    for (const [label, key] of cases) {
      fireEvent.click(btn);
      const menu = screen.getByRole('menu', { name: '账户菜单' });
      const item = within(menu)
        .getAllByRole('menuitem')
        .find((el) => el.textContent?.includes(label));
      if (!item) throw new Error(`菜单项 ${label} 不存在`);
      fireEvent.click(item);
      expect(screen.getByText(`设计稿占位：${key}正文不在本稿范围`)).toBeInTheDocument();
      expect(screen.queryByRole('menu', { name: '账户菜单' })).toBeNull();
      expect(document.activeElement).toBe(btn);
    }
    expect(btn).toHaveAttribute('aria-expanded', 'false');
  });

  it('「外观」回调播放器设置并收起菜单；Esc 与点外部收起菜单', () => {
    stubApi(defaultResponder);
    seedSignedIn();
    const { onOpenSettings } = renderAccount();
    const btn = accountButton();

    fireEvent.click(btn);
    let menu = screen.getByRole('menu', { name: '账户菜单' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /外观/ }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '账户菜单' })).toBeNull();
    expect(document.activeElement).toBe(btn);

    /* Esc：关闭并把焦点还给入口 */
    fireEvent.click(btn);
    menu = screen.getByRole('menu', { name: '账户菜单' });
    const first = within(menu).getAllByRole('menuitem')[0];
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: '账户菜单' })).toBeNull();
    expect(document.activeElement).toBe(btn);

    /* 点菜单内部不关、点外部关闭 */
    fireEvent.click(btn);
    menu = screen.getByRole('menu', { name: '账户菜单' });
    fireEvent.mouseDown(menu);
    expect(screen.getByRole('menu', { name: '账户菜单' })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu', { name: '账户菜单' })).toBeNull();
  });

  it('菜单 Tab 首尾循环：末项 Tab 到首项、首项 Shift+Tab 到末项', () => {
    stubApi(defaultResponder);
    seedSignedIn();
    renderAccount();
    fireEvent.click(accountButton());
    const menu = screen.getByRole('menu', { name: '账户菜单' });
    const items = within(menu).getAllByRole('menuitem');
    const first = items[0];
    const last = items[items.length - 1];
    expect(last.textContent?.trim()).toBe('退出登录');

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('登录态结束（signedIn=false）时菜单与确认框自动收起', () => {
    stubApi(defaultResponder);
    seedSignedIn();
    renderAccount();
    fireEvent.click(accountButton());
    expect(screen.getByRole('menu', { name: '账户菜单' })).toBeInTheDocument();

    act(() => {
      useAuthStore.setState({ signedIn: false });
    });
    expect(screen.queryByRole('menu', { name: '账户菜单' })).toBeNull();
    expect(accountButton()).toHaveAttribute('aria-label', '登录');
    expect(document.querySelector('#acctWrap')).toHaveAttribute('data-signed', 'false');

    act(() => {
      useAuthStore.setState({
        signedIn: true,
        user: USER,
        meta: META,
      });
    });
    fireEvent.click(accountButton());
    const menu = screen.getByRole('menu', { name: '账户菜单' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /退出登录/ }));
    expect(screen.getByRole('alertdialog', { name: '退出登录' })).toBeInTheDocument();
    act(() => {
      useAuthStore.setState({ signedIn: false });
    });
    expect(screen.queryByRole('alertdialog', { name: '退出登录' })).toBeNull();
  });
});

describe('AccountControl · 退出登录确认', () => {
  function openLogoutConfirm() {
    seedSignedIn();
    const rendered = renderAccount();
    fireEvent.click(accountButton());
    const menu = screen.getByRole('menu', { name: '账户菜单' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /退出登录/ }));
    return rendered;
  }

  it('打开 alertdialog：Portal 到 body、初始聚焦取消；取消/Esc/遮罩只关闭不清会话', () => {
    stubApi(defaultResponder);
    openLogoutConfirm();
    const btn = accountButton();
    const dialog = screen.getByRole('alertdialog', { name: '退出登录' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-modal-layer', 'true');
    expect(dialog.parentElement).toBe(document.body);
    expect(document.querySelector('#confirmBackdrop')).not.toBeNull();
    expect(screen.getByText(/退出后本机队列、收藏与下载记录保留/)).toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('#btnConfirmCancel'));
    expect(screen.queryByRole('menu', { name: '账户菜单' })).toBeNull();

    /* 取消 */
    fireEvent.click(document.querySelector('#btnConfirmCancel') as HTMLButtonElement);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(useAuthStore.getState().signedIn).toBe(true);
    expect(localStorage.getItem('soforge.token')).toBe('test-token-account-1');
    expect(document.activeElement).toBe(btn);

    /* Esc */
    fireEvent.click(accountButton());
    fireEvent.click(
      within(screen.getByRole('menu', { name: '账户菜单' })).getByRole('menuitem', {
        name: /退出登录/,
      }),
    );
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(useAuthStore.getState().signedIn).toBe(true);
    expect(document.activeElement).toBe(btn);

    /* 遮罩 */
    fireEvent.click(accountButton());
    fireEvent.click(
      within(screen.getByRole('menu', { name: '账户菜单' })).getByRole('menuitem', {
        name: /退出登录/,
      }),
    );
    fireEvent.click(document.querySelector('#confirmBackdrop') as HTMLElement);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(useAuthStore.getState().signedIn).toBe(true);
    expect(localStorage.getItem('soforge.token')).toBe('test-token-account-1');
  });

  it('确认退出：清本机会话与摘要、保留队列与收藏、弹「已退出登录」toast、头部回登录态', () => {
    stubApi(defaultResponder);
    openLogoutConfirm();
    const beforeOrder = [...usePlayerStore.getState().order];
    expect(beforeOrder).toHaveLength(8);
    expect(Object.keys(usePlaylistStore.getState().favorites)).toHaveLength(2);
    const sessionBefore = useAuthStore.getState().sessionId;

    fireEvent.click(document.querySelector('#btnConfirmOk') as HTMLButtonElement);

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(localStorage.getItem('soforge.token')).toBeNull();
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    const auth = useAuthStore.getState();
    expect(auth.signedIn).toBe(false);
    expect(auth.lastEnded).toBe('logout');
    expect(auth.user).toBeNull();
    expect(auth.meta).toBeNull();
    expect(auth.expiresAt).toBe('');
    expect(auth.sessionId).toBe(sessionBefore + 1);
    expect(usePlaylistStore.getState().auth).toBe('guest');

    /* 本机队列与收藏原样保留 */
    expect(usePlayerStore.getState().order).toEqual(beforeOrder);
    expect(Object.keys(usePlaylistStore.getState().favorites)).toHaveLength(2);

    /* toast 与顶栏入口 */
    const toast = document.querySelector('.toast');
    expect(toast?.textContent).toBe('已退出登录');
    expect(toast?.querySelector('use')?.getAttribute('href')).toBe('#i-logout');
    const btn = accountButton();
    expect(btn).toHaveAttribute('aria-label', '登录');
    expect(document.querySelector('#acctWrap')).toHaveAttribute('data-signed', 'false');
    expect(document.querySelector('#acctAvatar')?.textContent).toBe('');
    expect(document.querySelector('#acctAvatar svg use')?.getAttribute('href')).toBe('#i-user');
  });
});
