import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import './styles/tokens.css';
import './styles/base.css';
import './styles/player.css';
/* 频谱画布的挂载层：紧跟 player.css（它接管的是 .wave 那一行），
   且必须在其之后——同一批 .wave__bars 显隐规则要按后写优先收敛 */
import './styles/viz.css';
import './styles/showcase.css';
import './styles/auth.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
