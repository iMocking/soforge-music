/** 纯常量，不依赖页面或 React 组件，避免循环引用 */

export const PLAYER_TITLE = 'Soforge Music · 播放器界面设计稿';
export const SHOWCASE_TITLE = 'Soforge Music · 设计规范总览板';
export const LOGIN_TITLE = '登录 · Soforge Music 界面设计稿';

export const ROUTE_PATHS = {
  player: '/',
  showcase: '/showcase',
  login: '/login',
} as const;

export const ROUTE_NAMES = {
  player: 'player',
  showcase: 'showcase',
  login: 'login',
} as const;

export type RouteName = (typeof ROUTE_NAMES)[keyof typeof ROUTE_NAMES];
