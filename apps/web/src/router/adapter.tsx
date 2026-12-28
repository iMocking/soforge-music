import { createElement } from 'react';
import { Navigate, type RouteObject } from 'react-router-dom';
import type { AppRouteRecord, RouteHandle } from './types';

/* 把 Vue 风格的 name / meta 展开成 React Router 的 handle */
function toHandle(record: AppRouteRecord): RouteHandle | undefined {
  if (record.name === undefined && record.meta === undefined) return undefined;
  const handle: RouteHandle = {};
  if (record.name !== undefined) handle.name = record.name;
  if (record.meta !== undefined) Object.assign(handle, record.meta);
  return handle;
}

function toRouteObject(record: AppRouteRecord): RouteObject {
  const handle = toHandle(record);
  const handleProp = handle === undefined ? {} : { handle };
  const element = record.component === undefined ? undefined : createElement(record.component);
  const elementProp = element === undefined ? {} : { element };

  /* redirect：等价 Vue Router 的 redirect，用 <Navigate replace /> 实现 */
  if (record.redirect !== undefined) {
    return {
      path: record.path,
      element: <Navigate to={record.redirect} replace />,
      ...handleProp,
    };
  }

  /* 嵌套布局：递归生成 children，自身作为 <Outlet /> 容器 */
  if (record.children !== undefined && record.children.length > 0) {
    return {
      path: record.path,
      ...elementProp,
      children: toReactRouterRoutes(record.children),
      ...handleProp,
    };
  }

  /* 空路径叶子等价于 Vue Router 的 index 路由 */
  if (record.path === '') {
    return {
      index: true,
      ...elementProp,
      ...handleProp,
    };
  }

  return {
    path: record.path,
    ...elementProp,
    ...handleProp,
  };
}

/** 把 Vue Router 风格的集中式路由表递归适配为 React Router 的 RouteObject[] */
export function toReactRouterRoutes(records: AppRouteRecord[]): RouteObject[] {
  return records.map(toRouteObject);
}
