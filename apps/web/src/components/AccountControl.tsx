import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { LoginGateDialog } from './LoginGateDialog';
import { LogoutConfirmDialog } from './LogoutConfirmDialog';
import { notifyPlaceholder } from '../lib/placeholderNotice';
import { hueOf } from '../lib/trackBridge';
import { maskAccount, logout, useAuthStore } from '../store/authStore';
import { usePlaylistStore } from '../store/playlistStore';
import { toast } from '../hooks/useToasts';

export interface AccountControlProps {
  /** 账户菜单「外观」→ 打开播放器现有的外观设置抽屉（design/index.html data-act="look"） */
  onOpenSettings: () => void;
}

/**
 * 播放器顶栏账户入口（design/index.html #acctWrap + app.js updateAccountUI / bindAccount）。
 *
 * - 未登录：点击打开登录门禁对话框（真实邮箱验证码链路，Portal 到 body）。
 * - 已登录：点击展开账户菜单；菜单自带焦点管理（打开聚焦首项、Esc 关闭归还焦点、Tab 首尾循环、
 *   点外部关闭），与设计稿 F.layer 一致；点击外部时不抢走用户点击目标的焦点。
 * - 「我的收藏」计数来自收藏真源 `playlistStore.favorites`；下载/设备/会员没有后端真源，
 *   按诚实占位显示 `—` / `未开通`，不伪造数字；点开这些条目与个人中心都给出占位提示 toast。
 * - 「外观」交给播放器既有 SettingsSheet；「退出登录」弹二次确认（Portal alertdialog），
 *   确认后调 authStore.logout() 清本机会话（后端无注销端点），本机队列/收藏/偏好保留。
 */
export function AccountControl({ onOpenSettings }: AccountControlProps) {
  const signedIn = useAuthStore((s) => s.signedIn);
  const user = useAuthStore((s) => s.user);
  const meta = useAuthStore((s) => s.meta);
  const favoriteCount = usePlaylistStore((s) => Object.keys(s.favorites).length);

  const [menuOpen, setMenuOpen] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const acctRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const email = user?.email?.trim() ?? '';
  const maskedAccount = meta?.account || (email ? maskAccount(email) : '已登录账号');
  const displayName = user?.nickname?.trim() || maskedAccount;
  const monogram = Array.from(displayName)[0]?.toUpperCase() ?? 'S';
  const avatarHue = hueOf(email || meta?.account || 'soforge');
  const uidLabel = user && user.id > 0 ? `ID ${user.id}` : '—';

  /* 登录态结束（退出/过期）时收起菜单与确认框；门禁本身由 auth 状态自然关闭 */
  useEffect(() => {
    if (signedIn) return;
    setMenuOpen(false);
    setConfirmOpen(false);
  }, [signedIn]);

  /* 菜单打开：聚焦首项、Esc 关闭归还焦点、Tab 首尾循环、点外部关闭 */
  useEffect(() => {
    if (!signedIn || !menuOpen) return;
    const menu = menuRef.current;
    if (!menu) return;

    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    items[0]?.focus();

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setMenuOpen(false);
        btnRef.current?.focus();
        return;
      }
      if (ev.key !== 'Tab') return;
      const list = Array.from(menu.querySelectorAll<HTMLElement>('button:not([disabled])'));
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
      if (target && acctRef.current?.contains(target)) return;
      setMenuOpen(false);
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onDocDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onDocDown);
    };
  }, [menuOpen, signedIn]);

  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) btnRef.current?.focus();
  };

  const onAccountClick = () => {
    if (signedIn) setMenuOpen((open) => !open);
    else setGateOpen(true);
  };

  const openPlaceholder = (label: string) => {
    closeMenu(true);
    notifyPlaceholder(label);
  };

  const openLook = () => {
    closeMenu(true);
    onOpenSettings();
  };

  const openSignOut = () => {
    closeMenu(false);
    setConfirmOpen(true);
  };

  const onConfirmSignOut = () => {
    logout();
    setConfirmOpen(false);
    toast('已退出登录', 'logout');
  };

  return (
    <div className="acct" id="acctWrap" data-signed={signedIn ? 'true' : 'false'} ref={acctRef}>
      <button
        ref={btnRef}
        className="icon-btn acct__btn"
        id="btnAccount"
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls="acctMenu"
        aria-label={signedIn ? `${displayName} 的账户菜单` : '登录'}
        title={signedIn ? '账户菜单' : '登录'}
        onClick={onAccountClick}
      >
        <span
          className="avatar avatar--1"
          id="acctAvatar"
          aria-hidden="true"
          style={signedIn ? ({ '--h': avatarHue } as CSSProperties) : undefined}
        >
          {signedIn ? monogram : <Icon name="user" aria-hidden="true" />}
        </span>
      </button>

      {signedIn && menuOpen && (
        <div className="menu is-open acct__menu" id="acctMenu" role="menu" aria-label="账户菜单" ref={menuRef}>
          <div className="acct__id">
            <span
              className="avatar avatar--3"
              id="menuAvatar"
              aria-hidden="true"
              style={{ '--h': avatarHue } as CSSProperties}
            >
              {monogram}
            </span>
            <span className="acct__who">
              <b className="acct__name" id="menuName">
                {displayName}
              </b>
              <span className="spec-line">
                <span id="menuHandle">{maskedAccount}</span>
                <span className="sep">·</span>
                <span id="menuUid">{uidLabel}</span>
              </span>
              <span className="acct__meta">
                <span className="badge badge--accent" id="menuPlan">
                  <Icon name="crown" aria-hidden="true" />
                  <span>未开通</span>
                </span>
              </span>
            </span>
          </div>
          <div className="menu__sep" />
          <button
            className="menu__item"
            type="button"
            role="menuitem"
            data-me="profile"
            onClick={() => openPlaceholder('个人中心页')}
          >
            <Icon name="user" aria-hidden="true" />
            <span>个人中心</span>
          </button>
          <button
            className="menu__item"
            type="button"
            role="menuitem"
            data-me="liked"
            onClick={() => openPlaceholder('我的收藏页')}
          >
            <Icon name="heart" aria-hidden="true" />
            <span>我的收藏</span>
            <span className="menu__val" id="menuLiked">
              {favoriteCount}
            </span>
          </button>
          <button
            className="menu__item"
            type="button"
            role="menuitem"
            data-me="downloads"
            onClick={() => openPlaceholder('下载管理页')}
          >
            <Icon name="download" aria-hidden="true" />
            <span>下载管理</span>
            <span className="menu__val" id="menuDl">
              —
            </span>
          </button>
          <button
            className="menu__item"
            type="button"
            role="menuitem"
            data-me="plans"
            onClick={() => openPlaceholder('会员页')}
          >
            <Icon name="crown" aria-hidden="true" />
            <span>会员</span>
            <span className="menu__val" id="menuPlanName">
              —
            </span>
          </button>
          <button
            className="menu__item"
            type="button"
            role="menuitem"
            data-me="devices"
            onClick={() => openPlaceholder('设备页')}
          >
            <Icon name="monitor" aria-hidden="true" />
            <span>设备</span>
            <span className="menu__val" id="menuDev">
              —
            </span>
          </button>
          <button
            className="menu__item"
            type="button"
            role="menuitem"
            data-act="look"
            onClick={openLook}
          >
            <Icon name="palette" aria-hidden="true" />
            <span>外观</span>
          </button>
          <div className="menu__sep" />
          <button
            className="menu__item menu__item--danger"
            type="button"
            role="menuitem"
            data-act="signout"
            onClick={openSignOut}
          >
            <Icon name="logout" aria-hidden="true" />
            <span>退出登录</span>
          </button>
        </div>
      )}

      {gateOpen &&
        createPortal(
          <LoginGateDialog
            returnFocusRef={btnRef}
            onClose={() => setGateOpen(false)}
            onSignedIn={() => setGateOpen(false)}
          />,
          document.body,
        )}

      {confirmOpen &&
        createPortal(
          <LogoutConfirmDialog
            returnFocusRef={btnRef}
            onClose={() => setConfirmOpen(false)}
            onConfirm={onConfirmSignOut}
          />,
          document.body,
        )}
    </div>
  );
}
