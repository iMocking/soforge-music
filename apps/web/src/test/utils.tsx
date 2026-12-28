import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toReactRouterRoutes } from '../router/adapter';
import { appRoutes } from '../router/routes';
import { createInitialData, usePlayerStore } from '../store/playerStore';

export function resetPlayerStore() {
  const data = createInitialData();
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
