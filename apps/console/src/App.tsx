/* 外壳：index.html:22-91 的骨架 + console.js:726-735（render）+ 1245-1256（boot）+ 1199-1206（键盘）。
   浮层（详情抽屉与三个对话框）渲染在 .cwrap 之外，切视图不重建这一层，焦点陷阱才守得住——与稿子同一结构。
   外观轴写进 <html> 的 data-*，与播放器页共用同一批属性名；侧栏折叠态挂在 .cwrap 的 data-rail。 */

import { useEffect } from 'react';
import { KeysDialog, RoleDialog, YamlDialog } from './components/Dialogs';
import { IconSprite } from './components/ui';
import { Rail } from './components/Rail';
import { Toasts } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { TrackSheet } from './components/TrackSheet';
import { LibraryView } from './components/TrackTable';
import { refreshReadings } from './lib/api';
import { go, useHashView } from './hooks/useView';
import { BacklogView } from './views/Backlog';
import { DiagView } from './views/Diag';
import { IngestView } from './views/Ingest';
import { OverviewView } from './views/Overview';
import { SettingsView } from './views/Settings';
import { SourcesView } from './views/Sources';
import { UsersView } from './views/Users';
import { appearance, clearToken, getState, patchLive, patchPref, useConsole, type State, type ViewId } from './store/console';

function View({ view, state }: { view: ViewId; state: State }) {
  switch (view) {
    case 'ingest':
      return <IngestView state={state} />;
    case 'library':
      return <LibraryView state={state} />;
    case 'sources':
      return <SourcesView state={state} />;
    case 'users':
      return <UsersView state={state} />;
    case 'diag':
      return <DiagView state={state} />;
    case 'backlog':
      return <BacklogView state={state} />;
    case 'settings':
      return <SettingsView state={state} />;
    default:
      return <OverviewView state={state} />;
  }
}

export default function App() {
  const state = useConsole();
  const view = useHashView();
  const { pref, live } = state;
  /* 生效值：后台没显式选过的轴沿用播放器页 / HTML 初值，见 store/console.ts 的 appearance() */
  const ap = appearance(pref);
  const layerOpen = live.sheetId != null || live.roleDlg != null || live.yamlDlg != null || live.keysDlg;

  useEffect(() => {
    const d = document.documentElement.dataset;
    d.theme = ap.theme;
    d.accent = ap.accent;
    d.density = ap.density;
    d.motion = ap.motion;
    /* fx 只有播放器页存过才接管，否则保留 index.html 上的初值 */
    if (ap.fx) d.fx = ap.fx;
  }, [ap.theme, ap.accent, ap.density, ap.motion, ap.fx]);

  /* 全局键位（console.js:1199-1206）：/ 聚焦筛选框，? 开键位表，[ ] 翻页。
     监听器只装一次，页码从 getState() 现读，避免闭包里揣着旧 live。 */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      const typing = !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
      if (e.key === '/' && !typing) {
        e.preventDefault();
        const q = document.getElementById('c-q');
        if (q) (q as HTMLInputElement).focus();
        else go('library', appearance(getState().pref).motion);
        return;
      }
      if (e.key === '?' && !typing) {
        e.preventDefault();
        patchLive({ keysDlg: true });
        return;
      }
      if (typing) return;
      /* 翻页走真实按钮：禁用态（首页的「上一页」）由 Paginator 算，这里不重算边界 */
      const step = (delta: number) => {
        const n = getState().live.page + delta;
        const b = document.querySelector<HTMLButtonElement>('[data-act="page"][data-n="' + n + '"]');
        if (b && !b.disabled) b.click();
      };
      if (e.key === '[') step(-1);
      if (e.key === ']') step(1);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const closeLayers = () => patchLive({ sheetId: null, roleDlg: null, yamlDlg: null, keysDlg: false });

  return (
    <>
      <IconSprite />

      <a className="skip-link" href="#cmain">跳到主内容</a>

      <div className="cwrap" id="cwrap" data-rail={pref.rail === 'min' ? 'min' : 'full'}>
        <aside className="crail" id="crail" aria-label="后台主导航">
          <Rail
            view={view}
            state={state}
            onKeys={() => patchLive({ keysDlg: true })}
            onRailToggle={() => patchPref({ rail: pref.rail === 'min' ? 'full' : 'min' })}
          />
        </aside>
        <div className="cmain">
          <header className="chead" id="chead" role="banner">
            <TopBar
              state={state}
              view={view}
              onRefresh={() => refreshReadings(pref)}
              onGoto={(v) => go(v, ap.motion)}
              onClearToken={clearToken}
            />
          </header>
          <main className="cbody" id="cmain" tabIndex={-1}>
            <View view={view} state={state} />
          </main>
        </div>
      </div>

      {/* 稿子里这层带 data-close 却没人监听（forms.js 的 [data-close] 挂在浮层内部），点遮罩没反应；
          这里按标记的意图补上「点遮罩收起当前浮层」，见 apps/console/README.md 的有意修正 */}
      <div className={'backdrop' + (layerOpen ? ' is-open' : '')} data-close onClick={closeLayers} />

      <TrackSheet state={state} />
      <RoleDialog state={state} />
      <YamlDialog state={state} />
      <KeysDialog state={state} />
      <Toasts />
    </>
  );
}
