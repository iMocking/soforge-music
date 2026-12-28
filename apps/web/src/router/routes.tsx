import App from '../App';
import { LoginPage } from '../pages/LoginPage';
import { PlayerPage } from '../pages/PlayerPage';
import { ShowcasePage } from '../pages/ShowcasePage';
import { LOGIN_TITLE, PLAYER_TITLE, ROUTE_NAMES, ROUTE_PATHS, SHOWCASE_TITLE } from './constants';
import type { AppRouteRecord } from './types';

/**
 * 唯一路由表（Vue Router 风格）。
 * 新增页面：建页面组件 → 在根布局的 children 里追加一条带 name / component / meta.title 的记录。
 * 页面直接静态导入，保持首屏同步渲染（项目仅三页且测试依赖同步渲染）。
 */
export const appRoutes: AppRouteRecord[] = [
  {
    path: '/',
    name: 'layout',
    component: App,
    children: [
      {
        path: '',
        name: ROUTE_NAMES.player,
        component: PlayerPage,
        meta: { title: PLAYER_TITLE },
      },
      {
        path: 'showcase',
        name: ROUTE_NAMES.showcase,
        component: ShowcasePage,
        meta: { title: SHOWCASE_TITLE },
      },
      {
        path: 'login',
        name: ROUTE_NAMES.login,
        component: LoginPage,
        meta: { title: LOGIN_TITLE },
      },
      {
        /* 等价 Vue Router 的 /:pathMatch(.*)* redirect */
        path: '*',
        name: 'not-found',
        redirect: ROUTE_PATHS.player,
      },
    ],
  },
];
