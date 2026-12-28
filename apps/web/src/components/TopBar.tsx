import type { KeyboardEvent, RefObject } from 'react';
import { AccountControl } from './AccountControl';
import { Icon } from './Icon';
import { usePlayerStore } from '../store/playerStore';
import { themeName, type ViewId } from '../data/themes';
import type { ToastFn } from '../hooks/useToasts';

const VIEWS: Array<{ id: ViewId; label: string; icon: string }> = [
  { id: 'now', label: '正在播放', icon: 'disc' },
  { id: 'lyrics', label: '歌词', icon: 'lyrics' },
  { id: 'queue', label: '队列', icon: 'queue' },
  { id: 'library', label: '音乐库', icon: 'library' },
];

interface TopBarProps {
  toast: ToastFn;
  onOpenSettings: () => void;
  settingsButtonRef: RefObject<HTMLButtonElement | null>;
}

export function TopBar({ toast, onOpenSettings, settingsButtonRef }: TopBarProps) {
  const view = usePlayerStore((s) => s.view);
  const setView = usePlayerStore((s) => s.setView);
  const cycleTheme = usePlayerStore((s) => s.cycleTheme);

  const onTabKeyDown = (ev: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
    ev.preventDefault();
    ev.stopPropagation();
    const parent = ev.currentTarget.parentElement;
    const tabs = parent ? Array.from(parent.querySelectorAll<HTMLButtonElement>('[role="tab"]')) : [];
    if (!tabs.length) return;
    const nextIndex = (index + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    const next = tabs[nextIndex];
    const nextView = VIEWS[nextIndex]?.id;
    if (nextView) setView(nextView);
    next?.focus();
  };

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand__mark" aria-hidden="true">
          <Icon name="waveform" />
        </span>
        <span>
          <span className="brand__name">Soforge Music</span>
          <br />
          <span className="brand__sub">Hi-Res Player</span>
        </span>
      </div>

      <div className="topbar__spacer" />

      <nav className="segmented" role="tablist" aria-label="视图切换">
        {VIEWS.map((v, i) => (
          <button
            key={v.id}
            className="segmented__btn"
            role="tab"
            aria-selected={view === v.id}
            aria-controls={`view-${v.id}`}
            id={`tab-${v.id}`}
            type="button"
            /* ≤720 断点会隐藏文字 span，此时 tab 只能靠 aria-label 保有可访问名 */
            aria-label={v.label}
            onClick={() => setView(v.id)}
            onKeyDown={(ev) => onTabKeyDown(ev, i)}
          >
            <Icon name={v.icon} />
            <span>{v.label}</span>
          </button>
        ))}
      </nav>

      <div className="topbar__spacer" />

      <button
        className="icon-btn"
        id="btnSearch"
        aria-label="搜索曲目"
        title="搜索 (/)"
        onClick={() => toast('设计稿未包含搜索页 · 见规范板 Roadmap', 'search')}
      >
        <Icon name="search" />
      </button>
      <button
        className="icon-btn"
        id="btnThemeQuick"
        aria-label="快速切换主题"
        title="主题 (T)"
        onClick={() => {
          const id = cycleTheme(1);
          toast(`主题 · ${themeName(id)}`);
        }}
      >
        <Icon name="palette" />
      </button>
      <button
        ref={settingsButtonRef}
        className="icon-btn"
        id="btnSettings"
        aria-label="打开外观设置"
        title="外观设置"
        onClick={onOpenSettings}
      >
        <Icon name="more" />
      </button>
      <AccountControl onOpenSettings={onOpenSettings} />
    </header>
  );
}
