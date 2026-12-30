import { useCallback, useEffect, useRef, useState } from 'react';
import { Dock } from '../components/Dock';
import { LibraryView } from '../components/LibraryView';
import { LyricsView } from '../components/LyricsView';
import { NowView } from '../components/NowView';
import { QueueView } from '../components/QueueView';
import { SettingsSheet } from '../components/SettingsSheet';
import { Stage } from '../components/Stage';
import { TopBar } from '../components/TopBar';
import { themeName, type RepeatMode, type ViewId } from '../data/themes';
import { bootstrapFavorites, toggleTrackFavorite } from '../lib/favoritesSeed';
import { registerFavoriteTracks } from '../lib/favoritesGateway';
import { albumFaceOf } from '../lib/trackBridge';
import { waveIconName } from '../lib/wave';
import { usePlayerTheme } from '../hooks/usePlayerTheme';
import { useToasts } from '../hooks/useToasts';
import { currentTrackOf, selectCurrentTrack, usePlayerStore } from '../store/playerStore';
/* 默认背景图：设计稿那张氛围底（design/assets/defaut_bg.png 的入库副本，不引 design/ 相对路径）。
   ESM import 而不是 public/ 硬编码 URL：构建后带 hash，且 `vite build` 会把它一并打进 assets */
import defaultBgArt from '../assets/art/default-bg.png';

const REPEAT_LABEL: Record<RepeatMode, string> = {
  all: '列表循环',
  one: '单曲循环',
  off: '不循环',
};

const VIEW_KEYS: Record<string, ViewId> = {
  '1': 'now',
  '2': 'lyrics',
  '3': 'queue',
  '4': 'library',
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
  );
}

export function PlayerPage() {
  /* 提示条宿主与播放时钟都在根布局（App）：本页只借 toast 往下传，切页面不影响出声 */
  const { toast } = useToasts();
  usePlayerTheme();

  const view = usePlayerStore((s) => s.view);
  const playing = usePlayerStore((s) => s.playing);
  const track = usePlayerStore(selectCurrentTrack);
  /* 专辑面孔一律走 albumFaceOf（远端用 source:id 推导，非远端用专辑名+歌手推导中性面孔）；
     它只管封面与色相，「没封面时背景用什么」在下面的 art 那一行 */
  const album = track ? albumFaceOf(track) : null;
  const trackEpoch = usePlayerStore((s) => s.trackEpoch);
  /* 远端行落地后把整条 ApiTrack 记进收藏元数据登记簿，之后上传收藏才带得出 artwork/音质字段 */
  const catalog = usePlayerStore((s) => s.tracks);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    settingsButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (settingsOpen) closeButtonRef.current?.focus();
  }, [settingsOpen]);

  /* 双层背景封面交叉淡入。没有当前曲目、或曲目没有 artworkUrl ⇒ album.art 取不到，
     这时用默认背景图顶上（产品口径：播放器常驻一张满版背景，不留纯色空场）。
     它走的是与专辑封面完全同一条管线（`.stage__art` 那层 inline 背景），
     于是虚化滑杆、饱和度与压暗、海报压暗层对它同样生效，不是另一套常驻清晰图层 */
  const art = album?.art || defaultBgArt;
  const [stage, setStage] = useState<{ a: string; b: string; active: 'a' | 'b' }>(() => ({
    a: art,
    b: '',
    active: 'a',
  }));
  useEffect(() => {
    setStage((prev) => {
      const cur = prev.active === 'a' ? prev.a : prev.b;
      if (cur === art) return prev;
      return prev.active === 'a' ? { a: prev.a, b: art, active: 'b' } : { a: art, b: prev.b, active: 'a' };
    });
  }, [art]);

  /* 收藏接线（每页面加载一次）：播种旧 liked → 探票 → 有票才对齐云端。
     bootstrapFavorites 内部全程吞异常，绝不因为网络/后端缺席影响出声与播放 */
  useEffect(() => {
    void bootstrapFavorites();
  }, []);
  useEffect(() => {
    registerFavoriteTracks(catalog);
  }, [catalog]);

  /* 状态播报 */
  const [live, setLive] = useState('');
  const prevEpochRef = useRef(trackEpoch);
  useEffect(() => {
    if (trackEpoch === prevEpochRef.current) return;
    prevEpochRef.current = trackEpoch;
    const cur = currentTrackOf(usePlayerStore.getState());
    setLive(cur ? `正在播放 ${cur.title}，演唱 ${cur.artist}` : '没有正在播放的曲目');
  }, [trackEpoch]);

  const prevPlayingRef = useRef<boolean | null>(null);
  const liveTitle = track?.title ?? '未在播放曲目';
  useEffect(() => {
    const prev = prevPlayingRef.current;
    prevPlayingRef.current = playing;
    if (prev === null) {
      setLive(`${playing ? '已播放' : '已暂停'} ${liveTitle}`);
      return;
    }
    if (prev !== playing) {
      setLive(`${playing ? '已播放' : '已暂停'} ${liveTitle}`);
    }
  }, [playing, liveTitle]);

  /* 全局快捷键 */
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      /* 模态对话框（登录门禁 / 退出确认）打开时，快捷键一律让位：
         Esc 由对话框自己的捕获监听处理并阻止冒泡；其余键不该穿透去切歌、切视图或调音量 */
      if (document.querySelector('[data-modal-layer="true"]')) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (isEditableTarget(ev.target)) return;
      const target = ev.target instanceof Element ? ev.target : null;
      const store = usePlayerStore.getState();

      if (ev.key === 'Escape') {
        if (settingsOpen) {
          ev.preventDefault();
          closeSettings();
          return;
        }
        if (store.view !== 'now') {
          ev.preventDefault();
          store.setView('now');
        }
        return;
      }

      const inSlider = Boolean(target?.closest('[role="slider"]'));
      const inTab = Boolean(target?.closest('[role="tab"]'));
      const interactive = Boolean(
        target?.closest('button, a, [role="button"], [role="tab"], [role="switch"], [role="radio"]'),
      );

      if (ev.code === 'Space' || ev.key === ' ') {
        /* 原生 button/a/自定义控件自己处理激活；歌词/进度/音量等滑杆上仍可播放暂停 */
        if (interactive && !inSlider) return;
        ev.preventDefault();
        store.togglePlay();
        return;
      }

      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        if (inSlider || inTab) return;
        ev.preventDefault();
        if (ev.key === 'ArrowRight') store.next(false);
        else store.prev();
        return;
      }
      if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        if (inSlider) return;
        ev.preventDefault();
        store.seek(store.time + (ev.key === 'ArrowUp' ? 5 : -5));
        return;
      }
      if (ev.key === 'Home' || ev.key === 'End') {
        if (inSlider) return;
        return;
      }
      if (ev.key === 'Enter') return;

      const k = ev.key.toLowerCase();
      if (VIEW_KEYS[k]) {
        store.setView(VIEW_KEYS[k]);
        return;
      }
      switch (k) {
        case 't': {
          const id = store.cycleTheme(1);
          toast(`主题 · ${themeName(id)}`);
          break;
        }
        case 'h': {
          const cur = currentTrackOf(store);
          if (!cur) break;
          /* 与 NowView 的心形按钮共用同一个入口（探票 + 落收藏 + 按需出队），不在此重复实现 */
          const res = toggleTrackFavorite(cur);
          if (!res) break;
          toast(res.liked ? `已收藏 ${cur.title} · ${res.status}` : '已取消收藏', 'heart');
          break;
        }
        case 's': {
          const on = store.toggleShuffle();
          toast(on ? '随机播放 开' : '随机播放 关', 'shuffle');
          break;
        }
        case 'r': {
          const mode = store.cycleRepeat();
          toast(REPEAT_LABEL[mode], 'repeat');
          break;
        }
        case 'q':
          store.setView('queue');
          break;
        case 'l':
          store.setView('lyrics');
          break;
        case 'i':
          store.togglePhoto();
          break;
        case 'm':
          store.toggleMute();
          break;
        case 'w': {
          const mode = store.toggleWave();
          toast(mode === 'line' ? '音浪：波浪线' : '音浪：竖条', waveIconName(mode));
          break;
        }
        case '/':
          ev.preventDefault();
          toast('设计稿未包含搜索页 · 见规范板 Roadmap', 'search');
          break;
        case '=':
        case '+':
          store.adjustVolume(5);
          break;
        case '-':
          store.adjustVolume(-5);
          break;
        default:
          break;
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, closeSettings, toast]);

  return (
    <>
      <a className="skip-link" href="#view-now">
        跳到播放器主区域
      </a>
      <Stage art={stage.a} art2={stage.b} active={stage.active} showSecond />
      <div className={`app${playing ? '' : ' is-paused'}`} id="app">
        <TopBar toast={toast} onOpenSettings={openSettings} settingsButtonRef={settingsButtonRef} />
        <main id="main">
          <section className="view" id="view-now" role="tabpanel" aria-labelledby="tab-now" hidden={view !== 'now'}>
            <NowView toast={toast} />
          </section>
          <section
            className="view"
            id="view-lyrics"
            role="tabpanel"
            aria-labelledby="tab-lyrics"
            hidden={view !== 'lyrics'}
          >
            <LyricsView />
          </section>
          <section
            className="view"
            id="view-queue"
            role="tabpanel"
            aria-labelledby="tab-queue"
            hidden={view !== 'queue'}
          >
            <QueueView toast={toast} />
          </section>
          <section
            className="view"
            id="view-library"
            role="tabpanel"
            aria-labelledby="tab-library"
            hidden={view !== 'library'}
          >
            <LibraryView toast={toast} />
          </section>
        </main>
        <Dock toast={toast} />
      </div>
      <SettingsSheet
        open={settingsOpen}
        onClose={closeSettings}
        closeButtonRef={closeButtonRef}
        toast={toast}
      />
      <div className={`backdrop${settingsOpen ? ' is-open' : ''}`} id="backdrop" onClick={closeSettings} />
      <div className="visually-hidden" id="liveRegion" role="status" aria-live="polite">
        {live}
      </div>
    </>
  );
}
