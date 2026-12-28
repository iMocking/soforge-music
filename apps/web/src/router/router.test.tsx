import { isValidElement } from 'react';
import { Navigate } from 'react-router-dom';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from '../App';
import { LoginPage } from '../pages/LoginPage';
import { PlayerPage } from '../pages/PlayerPage';
import { ShowcasePage } from '../pages/ShowcasePage';
import { renderApp, resetPlayerStore } from '../test/utils';
import { resetAuthForTests } from '../store/authStore';
import { resetQueueSyncForTests } from '../store/queueSync';
import { toReactRouterRoutes } from './adapter';
import { LOGIN_TITLE, PLAYER_TITLE, ROUTE_NAMES, ROUTE_PATHS, SHOWCASE_TITLE } from './constants';
import { appRoutes } from './routes';

describe('route table (Vue Router style)', () => {
  it('declares layout root with named children, meta titles and redirect', () => {
    expect(appRoutes).toHaveLength(1);
    const [layoutRoute] = appRoutes;
    expect(layoutRoute.path).toBe('/');
    expect(layoutRoute.name).toBe('layout');
    expect(layoutRoute.component).toBe(App);

    const children = layoutRoute.children ?? [];
    expect(children).toHaveLength(4);

    const [player, showcase, login, notFound] = children;
    expect(player.path).toBe('');
    expect(player.name).toBe(ROUTE_NAMES.player);
    expect(player.component).toBe(PlayerPage);
    expect(player.meta?.title).toBe(PLAYER_TITLE);

    expect(showcase.path).toBe('showcase');
    expect(showcase.name).toBe(ROUTE_NAMES.showcase);
    expect(showcase.component).toBe(ShowcasePage);
    expect(showcase.meta?.title).toBe(SHOWCASE_TITLE);

    expect(login.path).toBe('login');
    expect(login.name).toBe(ROUTE_NAMES.login);
    expect(login.component).toBe(LoginPage);
    expect(login.meta?.title).toBe(LOGIN_TITLE);

    expect(notFound.path).toBe('*');
    expect(notFound.name).toBe('not-found');
    expect(notFound.redirect).toBe(ROUTE_PATHS.player);
    expect(notFound.component).toBeUndefined();

    expect(ROUTE_PATHS).toEqual({ player: '/', showcase: '/showcase', login: '/login' });
    expect(ROUTE_NAMES).toEqual({ player: 'player', showcase: 'showcase', login: 'login' });
  });

  it('adapts records into React Router routes with handles, index route and Navigate redirect', () => {
    const [root] = toReactRouterRoutes(appRoutes);
    expect(root.path).toBe('/');
    expect(root.handle).toEqual({ name: 'layout' });
    expect(root.element).toBeTruthy();

    const children = root.children ?? [];
    expect(children).toHaveLength(4);
    const [player, showcase, login, fallback] = children;

    expect(player.index).toBe(true);
    expect(player.handle).toEqual({ name: ROUTE_NAMES.player, title: PLAYER_TITLE });
    expect(player.element).toBeTruthy();

    expect(showcase.path).toBe('showcase');
    expect(showcase.handle).toEqual({ name: ROUTE_NAMES.showcase, title: SHOWCASE_TITLE });
    expect(showcase.element).toBeTruthy();

    expect(login.path).toBe('login');
    expect(login.handle).toEqual({ name: ROUTE_NAMES.login, title: LOGIN_TITLE });
    expect(login.element).toBeTruthy();

    expect(fallback.path).toBe('*');
    expect(fallback.handle).toEqual({ name: 'not-found' });
    expect(isValidElement(fallback.element)).toBe(true);
    if (isValidElement<{ to?: string; replace?: boolean }>(fallback.element)) {
      expect(fallback.element.type).toBe(Navigate);
      expect(fallback.element.props.to).toBe(ROUTE_PATHS.player);
      expect(fallback.element.props.replace).toBe(true);
    }
  });

  it('spreads extra meta keys into handle and skips element for component-less records', () => {
    const [group] = toReactRouterRoutes([
      {
        path: '/group',
        meta: { title: 'Group', subtitle: 'extra' },
        children: [
          {
            path: '',
            name: ROUTE_NAMES.player,
            component: PlayerPage,
            meta: { title: PLAYER_TITLE },
          },
        ],
      },
    ]);
    expect(group.handle).toEqual({ title: 'Group', subtitle: 'extra' });
    expect(group.element).toBeUndefined();
    expect(group.children).toHaveLength(1);
    expect(group.children?.[0].index).toBe(true);
  });
});

describe('router rendering', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlayerStore();
    resetAuthForTests({ clearStorage: true });
    resetQueueSyncForTests();
    document.title = '';
  });

  it('renders the player at / and syncs document.title from meta', () => {
    renderApp('/');
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(document.title).toBe(PLAYER_TITLE);
  });

  it('renders the showcase at /showcase and syncs document.title from meta', () => {
    renderApp('/showcase');
    expect(screen.getByRole('heading', { name: /界面设计规范/ })).toBeInTheDocument();
    expect(document.title).toBe(SHOWCASE_TITLE);
  });

  it('renders the email-code login page at /login and syncs document.title from meta', () => {
    renderApp('/login');
    expect(screen.getByRole('heading', { name: '登录', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '登录并同步队列' })).toBeInTheDocument();
    expect(document.querySelector('#pane-email')).not.toBeNull();
    expect(document.title).toBe(LOGIN_TITLE);
  });

  it('redirects unknown routes to the player and applies the player title', () => {
    renderApp('/unknown/path');
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(screen.queryByRole('heading', { name: /界面设计规范/ })).toBeNull();
    expect(document.title).toBe(PLAYER_TITLE);
  });
});
