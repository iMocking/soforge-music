import { useEffect, useMemo, useState, type FormEvent, type MouseEvent } from 'react';
import { AddToPlaylistDialog } from './AddToPlaylistDialog';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { PlaylistManageDialog } from './PlaylistManageDialog';
import { Row } from './Row';
import { ART, type Track } from '../data/music';
import { buildAlbumCards, type AlbumCard } from '../lib/albumGroups';
import { toggleTrackFavorite } from '../lib/favoritesSeed';
import { PLAYLIST_SYNC_RETRYABLE, playlistSyncLabelOf } from '../lib/playlistSyncLabel';
import { qualityTagOf } from '../lib/trackBridge';
import { useAuthStore } from '../store/authStore';
import { mergeLibraryTracks, useLibraryStore, type LibraryLeg } from '../store/libraryStore';
import { selectCurrentTrack, usePlayerStore } from '../store/playerStore';
import {
  favoriteKeys,
  keysOfPlaylist,
  playlistCards,
  resolveTracks,
  usePlaylistStore,
  type PlaylistCard,
  type PlaylistDataState,
} from '../store/playlistStore';
import { retryPlaylistSync, usePlaylistSyncStore } from '../store/playlistSync';
import type { ToastFn } from '../hooks/useToasts';

/** 卡片占位封面：本层没有真封面时按索引轮播本地设计稿的几张，避免出现破图 */
const CARD_ARTS = [ART.mist, ART.neon, ART.ink, ART.abyss, ART.folk];

/** 专辑卡的曲目读数：本地解析到的条数优先，解析不到时说后端入库目录登记的条数 */
function albumCountOf(card: AlbumCard): number {
  return card.tracks.length || card.remoteCount || 0;
}

/**
 * 专辑卡的芯片：真解析到曲目才谈音质（`qualityTagOf` 是唯一诚实口径），
 * 纯入库卡只报入库数——替没读到的曲目编一个音质档位是不允许的。
 */
function albumChipOf(card: AlbumCard): string {
  const first = card.tracks[0];
  if (first) return qualityTagOf(first);
  const n = card.remoteCount ?? 0;
  return n > 0 ? `入库 ${n} 首` : '入库目录';
}

/**
 * 半区状态行（入库曲目 / 专辑聚合各一条）：只在装载中与装载失败时占位，成功不吭声。
 * 失败说清类别并给重试入口——这一路的数据是用户自己入库的，静默空墙会被当成「没有专辑」。
 */
function LegNotice({ leg, label, onRetry }: { leg: LibraryLeg; label: string; onRetry: () => void }) {
  if (leg.status === 'loading') {
    return (
      <p className="row__meta" role="status">
        {label}加载中…
      </p>
    );
  }
  if (leg.status === 'error') {
    return (
      <p className="row__meta" role="status">
        {label}装载失败 · {leg.error?.copy ?? '未知错误'}
        <button className="pl-sync-retry" type="button" onClick={onRetry}>
          重试
        </button>
      </p>
    );
  }
  return null;
}

export function LibraryView({ toast }: { toast: ToastFn }) {
  /* 播放真源（实时发现批次，未加载时为空）：收藏里的远端 key 只有在远端列表落地后才解析得出 */
  const catalog = usePlayerStore((s) => s.tracks);
  const current = usePlayerStore(selectCurrentTrack);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playTracks = usePlayerStore((s) => s.playTracks);
  const queueTrack = usePlayerStore((s) => s.queueTrack);

  /* 入库目录（后端 tracks 表镜像 + 专辑聚合）：与实时批次合并才是音乐库的完整读数 */
  const libraryTracks = useLibraryStore((s) => s.tracks);
  const libraryAlbums = useLibraryStore((s) => s.albums);
  const tracksLeg = useLibraryStore((s) => s.tracksLeg);
  const albumsLeg = useLibraryStore((s) => s.albumsLeg);
  const loadLibrary = useLibraryStore((s) => s.load);
  const refreshLibrary = useLibraryStore((s) => s.refresh);
  const fetchAlbumTracks = useLibraryStore((s) => s.albumTracks);

  /* 收藏与歌单的唯一真源。逐字段选（而不是选一个派生对象）：zustand 每次比较引用，
     派生出来的新数组会让组件在每个 store 版本都重渲染 */
  const favorites = usePlaylistStore((s) => s.favorites);
  const playlists = usePlaylistStore((s) => s.playlists);
  const playlistTombstones = usePlaylistStore((s) => s.playlistTombstones);
  const playStats = usePlaylistStore((s) => s.playStats);
  const playSession = usePlaylistStore((s) => s.playSession);
  const sync = usePlaylistStore((s) => s.sync);
  const auth = usePlaylistStore((s) => s.auth);
  const createPlaylist = usePlaylistStore((s) => s.createPlaylist);

  const lib: PlaylistDataState = {
    playlists,
    playlistTombstones,
    favorites,
    playStats,
    playSession,
    sync,
    auth,
  };

  /* 歌单同步状态条：仅登录后显示（与队列同步条同一口径，文案与相位表见 design/README） */
  const signedIn = useAuthStore((s) => s.signedIn);
  const syncPhase = usePlaylistSyncStore((s) => s.phase);
  const syncError = usePlaylistSyncStore((s) => s.error);
  const syncLabel = signedIn ? playlistSyncLabelOf(syncPhase, syncError) : '';

  /* 挂载即取入库目录（store 内在飞去重 + ready 复用 + 限流退避，重复挂载不会重复打接口） */
  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  /* 音乐库的曲目表 = 入库目录 ∪ 实时批次，按远端键 `source:id` 去重（入库目录在前）。
     收藏、歌单读数、专辑派生都以这张合并表为准：只在入库目录里的曲目同样是用户自己的东西。 */
  const songs = useMemo(() => mergeLibraryTracks(catalog, libraryTracks), [catalog, libraryTracks]);
  const songIndex = useMemo(() => {
    const map = new Map<string, Track>();
    for (const t of songs) if (!map.has(t.id)) map.set(t.id, t);
    return map;
  }, [songs]);

  const favKeys = favoriteKeys(favorites);
  const favs = resolveTracks(songs, favKeys);
  /* 云端收藏多出来的那些键（别的设备点的赞）在两半里都找不到——是常态，不是错误 */
  const missingFavs = favKeys.length - favs.length;
  const cards = playlistCards(lib, songs, {
    now: Date.now(),
    artFor: (_id, index) => CARD_ARTS[index % CARD_ARTS.length],
  });
  /* 专辑卡 = 后端专辑聚合在前 + 当前合并表里「有真专辑名」的派生组；空曲库时没有专辑 */
  const albums = useMemo(() => buildAlbumCards(libraryAlbums, songs), [libraryAlbums, songs]);
  const heroAlbum = albums[0];

  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const [manageId, setManageId] = useState<string | null>(null);
  const [addingTrack, setAddingTrack] = useState<Track | null>(null);
  const managed = manageId ? (playlists.find((p) => p.id === manageId) ?? null) : null;

  /** 整张专辑/歌单：替换播放队列为这个合集的所有曲目，并从第一首开始播（设计稿 playList） */
  const playCollection = (tracks: typeof catalog, label: string) => {
    if (!tracks.length) {
      toast('这里还没有可播放的曲目', 'heart');
      return;
    }
    playTracks(tracks, tracks[0].id);
    toast(`播放全部 · ${label}（${tracks.length} 首）`, 'play');
  };

  /**
   * 整张专辑：合并表里解析到曲目就直接播；解析不到（后端专辑聚合登记过、当前批次里没有）
   * 就按「专辑名 + 歌手」回 `/catalog/tracks` 把整张专辑取回来再播。
   * `playTracks` 会把真源里还没有的曲目并进去，所以入库目录的曲目点播放是有声的。
   */
  const playAlbum = async (card: AlbumCard) => {
    let list = card.tracks;
    if (!list.length) {
      const res = await fetchAlbumTracks(card.name, card.artist);
      list = res.tracks;
      if (!list.length) {
        toast(
          res.failure ? `《${card.name}》补取失败 · ${res.failure.copy}` : `《${card.name}》里还没有入库曲目`,
          'heart',
        );
        return;
      }
    }
    playCollection(list, card.name);
  };

  /** hero 主推音乐库的第一张专辑；没有专辑时不编造推荐 */
  const onPlayAlbum = () => {
    if (heroAlbum) {
      void playAlbum(heroAlbum);
      return;
    }
    toast('曲库还没有可播放的专辑', 'heart');
  };

  const onCancelCreate = () => {
    setCreating(false);
    setDraft('');
  };

  /** 真的建一张卡：名字过 `cleanPlaylistName`，空名/超长/满 200 张都会拿到 null */
  const onCreatePlaylist = (e: FormEvent) => {
    e.preventDefault();
    const name = draft.trim();
    if (!name) {
      setCreating(true);
      return;
    }
    const id = createPlaylist(name);
    if (!id) {
      toast('歌单名不合法（最长 40 字）或已达数量上限', 'list');
      return;
    }
    setDraft('');
    setCreating(false);
    toast(`已新建歌单 · ${name}`, 'list');
  };

  /** 卡片不再只是占位：按音乐库把这张单解析出来，整单替换队列从第一首开始播 */
  const onOpenCard = (card: PlaylistCard) => {
    const keys = keysOfPlaylist(lib, card.id, songs);
    const tracks = resolveTracks(songs, keys);
    if (!tracks.length) {
      toast(`《${card.name}》里还没有当前曲库能播的曲目`, 'list');
      return;
    }
    playCollection(tracks, card.name);
  };

  /**
   * 单曲播放：走 `playTrack`（不在真源里会先并进真源）而不是 `playTrackById`——
   * 后者只在真源里找，入库目录的曲目点了会静默无事发生。
   */
  const onPlaySong = (id: string) => {
    const track = songIndex.get(id);
    if (track) playTrack(track);
  };

  /** 单曲喜欢：与正在播放心形 / H 键同一入口（playlistStore 唯一真源 + 收藏同步） */
  const onToggleLike = (id: string) => {
    const track = songIndex.get(id);
    if (!track) return;
    const res = toggleTrackFavorite(track);
    if (!res) return;
    toast(res.liked ? `已收藏 ${track.title}` : '已取消收藏', 'heart');
  };

  /** 单曲加入队列末尾：已在队列里时不重复追加，告诉用户它当前在第几位 */
  const onQueue = (id: string) => {
    const track = songIndex.get(id);
    if (!track) return;
    if (queueTrack(track)) {
      toast(`已加入队列末尾 · ${track.title}`, 'queue');
      return;
    }
    const s = usePlayerStore.getState();
    const pos = s.order.findIndex((oi) => s.tracks[oi]?.id === id);
    if (pos >= 0) toast(`已在队列第 ${pos + 1} 位`, 'queue');
  };

  /** 单曲「加入歌单」入口：把曲目交给对话框，对话框自己列出自建歌单并写入 playlistStore */
  const onAddToPlaylist = (id: string) => {
    const track = songIndex.get(id);
    if (track) setAddingTrack(track);
  };

  const onCatalogJump = (e: MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById('sectCatalog');
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <div className="view__scroll library">
        <div className="library__inner">
          <section className="hero">
          <div className="hero__bg">
            {/* 入库目录带来的封面是第三方绝对 URL，一律走 Cover 的降级口（坏图不留破图占位）；
                没有专辑时仍回落到设计稿的本地产物，hero 不会空出一块黑 */}
            <Cover
              src={heroAlbum?.art ?? ART.mist}
              alt=""
              hue={heroAlbum?.hue}
              seed={heroAlbum?.id}
            />
          </div>
          <div className="hero__c">
            <p className="hero__kicker">曲库主推 · 当前专辑</p>
            <h2 className="hero__t">
              {heroAlbum
                ? `${heroAlbum.name}${heroAlbum.tracks[0] ? ` · ${qualityTagOf(heroAlbum.tracks[0])}` : ''}`
                : '曲库还没有专辑'}
            </h2>
            <p className="hero__d">
              {heroAlbum
                ? `${heroAlbum.artist} · 共 ${albumCountOf(heroAlbum)} 首曲目`
                : '曲库加载后，这里会展示当前可播放的专辑。'}
            </p>
          </div>
          <div className="hero__x">
            <button
              className="btn btn--primary"
              id="btnPlayAlbum"
              type="button"
              disabled={!heroAlbum}
              onClick={onPlayAlbum}
            >
              <Icon name="play" />
              <span>播放专辑</span>
            </button>
          </div>
        </section>

        <section className="sect">
          <div className="sect__head">
            <h3>最近播放</h3>
            <a href="#sectCatalog" className="more" onClick={onCatalogJump}>
              全部 ›
            </a>
          </div>
          <div className="cards" id="recentCards">
            {albums.map((group) => (
              <button
                key={group.id}
                className="card"
                type="button"
                data-album={group.id}
                onClick={() => {
                  void playAlbum(group);
                }}
              >
                <div className="card__art">
                  <Cover
                    src={group.art}
                    alt={`${group.name} 专辑封面`}
                    hue={group.hue}
                    seed={group.id}
                  />
                  <span className="card__fab">
                    <Icon name="play" />
                  </span>
                </div>
                <div className="card__title">{group.name}</div>
                <div className="card__sub">
                  {group.artist}
                  {group.year ? ` · ${group.year}` : ''}
                </div>
                <span className="chip" style={{ marginTop: 8 }}>
                  {albumChipOf(group)}
                </span>
              </button>
            ))}
          </div>
          <LegNotice
            leg={albumsLeg}
            label="入库专辑"
            onRetry={() => {
              void refreshLibrary();
            }}
          />
        </section>

        <section className="sect" id="sectCatalog">
          <div className="sect__head">
            <h3>全部曲目</h3>
            <span className="chip" id="catalogCount">
              {songs.length} 首
            </span>
          </div>
          <div id="catalogList">
            {songs.length ? (
              songs.map((t, i) => (
                <Row
                  key={t.id}
                  track={t}
                  position={i + 1}
                  playing={t.id === current?.id}
                  onPlay={onPlaySong}
                  liked={!!favorites[t.id]}
                  onToggleLike={onToggleLike}
                  onQueue={onQueue}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))
            ) : (
              <div className="empty">
                <Icon name="list" />
                <p>曲库还没有曲目</p>
              </div>
            )}
          </div>
          {/* 入库目录只取最近一页（后端 pageOf 上限 200）：读数超过当页时把差额说出来 */}
          {tracksLeg.status === 'ready' && tracksLeg.total > libraryTracks.length ? (
            <p className="row__meta" role="status">
              入库目录共 {tracksLeg.total} 首 · 当前列出最近 {libraryTracks.length} 首
            </p>
          ) : null}
          <LegNotice
            leg={tracksLeg}
            label="入库目录"
            onRetry={() => {
              void refreshLibrary();
            }}
          />
        </section>

        <section className="sect">
          <div className="sect__head">
            <h3>我的歌单</h3>
            {creating ? (
              <form
                className="sect__new"
                id="newPlaylistForm"
                onSubmit={onCreatePlaylist}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-2)' }}
              >
                <label className="visually-hidden" htmlFor="newPlaylistName">
                  新歌单名称
                </label>
                <input
                  id="newPlaylistName"
                  type="text"
                  maxLength={40}
                  autoFocus
                  placeholder="歌单名称"
                  aria-label="新歌单名称"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelCreate();
                    }
                  }}
                  style={{
                    height: 32, width: 148, padding: '0 12px', borderRadius: 'var(--r-full)',
                    background: 'var(--surface-1)', border: '1px solid var(--line-strong)',
                    color: 'var(--text)', fontSize: 'var(--fs-13)',
                  }}
                />
                <button
                  className="btn btn--primary"
                  id="btnCreatePlaylist"
                  type="submit"
                  style={{ height: 32, padding: '0 14px' }}
                >
                  <span>保存</span>
                </button>
                <button
                  className="btn btn--quiet"
                  id="btnCancelPlaylist"
                  type="button"
                  onClick={onCancelCreate}
                  style={{ height: 32, padding: '0 10px' }}
                >
                  <span>取消</span>
                </button>
              </form>
            ) : (
              <button className="more" id="btnNewPlaylist" type="button" onClick={() => setCreating(true)}>
                新建 ›
              </button>
            )}
          </div>
          {syncLabel && (
            <div className="pl-sync" role="status" aria-live="polite" data-phase={syncPhase}>
              <span className="pl-sync-dot" aria-hidden="true" />
              <span className="pl-sync-label">{syncLabel}</span>
              {PLAYLIST_SYNC_RETRYABLE.has(syncPhase) && (
                <button
                  className="pl-sync-retry"
                  type="button"
                  onClick={() => {
                    void retryPlaylistSync();
                  }}
                >
                  重试
                </button>
              )}
            </div>
          )}
          <div className="cards" id="plCards">
            {cards.map((card) => (
              <div className="pl-card" key={card.id}>
                <button
                  className="card"
                  type="button"
                  data-pl={card.id}
                  onClick={() => onOpenCard(card)}
                >
                  <div className="card__art">
                    <img src={card.art} alt="" />
                    <span className="card__fab">
                      <Icon name={card.kind === 'system' ? 'disc' : 'play'} />
                    </span>
                  </div>
                  <div className="card__title">{card.name}</div>
                  <div className="card__sub">{card.count} 首</div>
                  <div className="card__desc">{card.description}</div>
                </button>
                {card.kind === 'user' && (
                  <button
                    className="card__manage"
                    type="button"
                    aria-label="管理歌单"
                    title={`管理歌单 · ${card.name}`}
                    onClick={() => setManageId(card.id)}
                  >
                    <Icon name="list" aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="sect">
          <div className="sect__head">
            <h3>收藏曲目</h3>
            <span className="chip" id="favCount">
              {favs.length}
            </span>
          </div>
          <div id="favList">
            {favs.length ? (
              favs.map((t, i) => (
                <Row
                  key={t.id}
                  track={t}
                  position={i + 1}
                  playing={t.id === current?.id}
                  onPlay={onPlaySong}
                  liked
                  onToggleLike={onToggleLike}
                  onQueue={onQueue}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))
            ) : (
              <div className="empty">
                <Icon name="heart" />
                <p>还没有收藏，按 H 收藏当前曲目</p>
              </div>
            )}
            {missingFavs > 0 ? (
              <p className="row__meta" id="favMissing" role="status">
                另有 {missingFavs} 首收藏不在当前曲库 · 换一批曲目或登录同步后会补上
              </p>
            ) : null}
          </div>
        </section>
        </div>
      </div>
      {managed && (
        <PlaylistManageDialog
          playlistId={managed.id}
          catalog={songs}
          onClose={() => setManageId(null)}
          toast={toast}
        />
      )}
      {addingTrack && (
        <AddToPlaylistDialog track={addingTrack} onClose={() => setAddingTrack(null)} toast={toast} />
      )}
    </>
  );
}
