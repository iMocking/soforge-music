import { useMatches } from 'react-router-dom';
import type { RouteHandle } from './types';

function isRouteHandle(value: unknown): value is RouteHandle {
  return typeof value === 'object' && value !== null;
}

/** 基于 useMatches 从最深匹配向上找带 title 的 handle；供根布局统一同步 document.title */
export function useRouteMeta(): RouteHandle | undefined {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const handle = matches[i].handle;
    if (isRouteHandle(handle) && typeof handle.title === 'string') {
      return handle;
    }
  }
  return undefined;
}
