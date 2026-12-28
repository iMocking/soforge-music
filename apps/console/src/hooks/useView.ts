/* hash 路由：对应 console.js:112-113 的初值解析、1240-1243 的 hashchange、983-989 的 go()。
   原稿自己维护 view 变量，React 侧订阅 location.hash；未知片段一律退回总览（与原稿同样的宽松度）。 */

import { useEffect, useState } from 'react';
import { patchLive, type ViewId } from '../store/console';
import { VIEW_IDS } from '../lib/views';

export function readView(): ViewId {
  const v = (location.hash || '#/overview').slice(2);
  return (VIEW_IDS as string[]).includes(v) ? (v as ViewId) : 'overview';
}

export function useHashView(): ViewId {
  const [view, setView] = useState<ViewId>(readView);
  useEffect(() => {
    const onHash = () => setView(readView());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return view;
}

/** 切视图：换 hash、清选择、回到第一页，并把主区滚到顶部（动效档位决定平滑与否）。 */
export function go(view: ViewId, motion: string) {
  if (view === readView()) return;
  patchLive({ selected: {}, page: 1 });
  location.hash = '#/' + view;
  const main = document.getElementById('cmain');
  main?.scrollIntoView({ block: 'start', behavior: motion === 'off' ? 'auto' : 'smooth' });
}

/** 缺口锚点：跳到「能力缺口」并清筛选，60ms 后把那条滚到中间并描一圈焦点环（原稿同一步）。 */
export function jumpToGap(gapId: string, motion: string) {
  patchLive({ gapFilter: 'all' });
  go('backlog', motion);
  setTimeout(() => {
    const n = document.getElementById('gap-' + gapId);
    if (!n) return;
    n.scrollIntoView({ block: 'center' });
    n.style.outline = 'var(--focus-ring)';
  }, 60);
}
