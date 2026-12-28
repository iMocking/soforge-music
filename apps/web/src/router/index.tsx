import { createBrowserRouter } from 'react-router-dom';
import { toReactRouterRoutes } from './adapter';
import { appRoutes } from './routes';

export const routes = toReactRouterRoutes(appRoutes);
export const router = createBrowserRouter(routes);

export type { RouteName } from './constants';
export type { AppRouteRecord, RouteHandle, RouteMeta } from './types';
