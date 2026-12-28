import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toReactRouterRoutes } from '../router/adapter';
import { appRoutes } from '../router/routes';
import { createInitialData, usePlayerStore } from '../store/playerStore';
import { seededPlayerState } from './fixtures';

/**
 * 重置播放器 store。
 * 默认注入 8 首测试夹具（`seed: true`），方便组件/交互用例有稳定曲目；
 * 需要验证「生产初始态为空曲库」时显式传 `{ seed: false }`。
 */
export function resetPlayerStore(opts: { seed?: boolean } = {}) {
  const data = opts.seed === false ? createInitialData() : seededPlayerState();
  usePlayerStore.setState({ ...data });
}

export function renderApp(initialPath = '/') {
  /* 每次渲染新建 memory router 与适配后的路由对象，保证测试隔离且不依赖浏览器 router 单例 */
  const router = createMemoryRouter(toReactRouterRoutes(appRoutes), {
    initialEntries: [initialPath],
  });
  /* 顺带交出 router：切路由做断言（如「换页面不停播」）不必先点开设置面板找链接 */
  return { ...render(<RouterProvider router={router} />), router };
}
