import type { ComponentType } from 'react';

/** 路由记录上的 meta 元信息（Vue Router 风格，title 必须存在以便统一驱动页面标题） */
export interface RouteMeta {
  title: string;
  [key: string]: unknown;
}

/** 展开到 React Router `handle` 上的路由元信息，`useRouteMeta()` 会读取最深的 title */
export interface RouteHandle {
  name?: string;
  title?: string;
  [key: string]: unknown;
}

/** Vue Router 风格的路由记录：集中声明 path / name / component / meta / children / redirect */
export interface AppRouteRecord {
  path: string;
  name?: string;
  component?: ComponentType;
  redirect?: string;
  meta?: RouteMeta;
  children?: AppRouteRecord[];
}
