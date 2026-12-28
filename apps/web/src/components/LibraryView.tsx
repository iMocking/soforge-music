import { useState, type FormEvent, type MouseEvent } from 'react';
import { Icon } from './Icon';
import { Row } from './Row';
import { ALBUMS, ALBUM_ORDER, ART, firstTrackOfAlbum } from '../data/music';
import { qualityTagOf } from '../lib/trackBridge';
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
import type { ToastFn } from '../hooks/useToasts';

/** 卡片占位封面：本层没有真封面时按索引轮播本地设计稿的几张，避免出现破图 */
const CARD_ARTS = [ART.mist, ART.neon, ART.ink, ART.abyss, ART.folk];

export function LibraryView({ toast }: { toast: ToastFn }) {
  /* 曲库真源（后端缺席时就是本地演示集）：收藏里的远端 key 只有在远端列表落地后才解析得出 */
  const catalog = usePlayerStore((s) => s.tracks);
  const current = usePlayerStore(selectCurrentTrack);
  const playTrackById = usePlayerStore((s) => s.playTrackById);

  /* 收藏与歌单的唯一真源。逐字段选（而不是选一个派生对象）：zustand 每次比较引用，
     派生出来的新数组会让组件在每个 store 版本都重渲染 */
  const favorites = usePlaylistStore((s) => s.favorites);
  const playlists = usePlaylistStore((s) => s.playlists);
  const playStats = usePlaylistStore((s) => s.playStats);
  const playSession = usePlaylistStore((s) => s.playSession);
  const sync = usePlaylistStore((s) => s.sync);
  const auth = usePlaylistStore((s) => s.auth);
  const createPlaylist = usePlaylistStore((s) => s.createPlaylist);

  const lib: PlaylistDataState = { playlists, favorites, playStats, playSession, sync, auth };

  const favKeys = favoriteKeys(favorites);
  const favs = resolveTracks(catalog, favKeys);
  /* 云端收藏多出来的那些键（别的设备点的赞）在当前那 24 条里找不到——是常态，不是错误 */
  const missingFavs = favKeys.length - favs.length;
  const cards = playlistCards(lib, catalog, {
    now: Date.now(),
    artFor: (_id, index) => CARD_ARTS[index % CARD_ARTS.length],
  });

  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');

  const placeholder = (e: MouseEvent<HTMLAnchorElement>, msg: string) => {
    e.preventDefault();
    toast(msg);
  };

  /**
   * 专辑段的曲目写死在本地设计稿曲表里，曲库切到在线真源后那些 id 未必还在可播列表里——
   * `playTrackById` 对不在真源的 id 是**直接 return**（宁可不播也不伪造播放位置），
   * 于是主按钮会变成按了没反应。这里显式回落到当前真源的第一首，并把原因说出来。
   */
  const playAlbumFallback = (albumId: string, label: string) => {
    const first = firstTrackOfAlbum(albumId);
    if (first && catalog.some((t) => t.id === first.id)) {
      playTrackById(first.id);
      return;
    }
    const head = catalog[0];
    if (!head) {
      toast('曲库还没加载出来，稍后再试', 'heart');
      return;
    }
    playTrackById(head.id);
    toast(`${label}不在这次的在线曲库里，已从当前曲库第一首开始播`, 'play');
  };

  const onPlayAlbum = () => {
    playAlbumFallback('wan', '《万妖图录》');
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

  /** 卡片不再只是占位：按当前曲库把这张单解析出来，从第一首开始播 */
  const onOpenCard = (card: PlaylistCard) => {
    const keys = keysOfPlaylist(lib, card.id, catalog);
    const first = resolveTracks(catalog, keys)[0];
    if (!first) {
      toast(`《${card.name}》里还没有当前曲库能播的曲目`, 'list');
      return;
    }
    playTrackById(first.id);
  };

  return (
    <div className="view__scroll library">
      <div className="library__inner">
        <section className="hero">
          <div className="hero__bg">
            <img src={ART.mist} alt="" />
          </div>
          <div className="hero__c">
            <p className="hero__kicker">今日主推 · 每日推荐</p>
            <h2 className="hero__t">万妖图录 · 原音重制</h2>
            <p className="hero__d">
              古琴、二胡与电子低音的混合编制，全专辑 24bit / 96kHz 无损收录。建议佩戴头戴式耳机聆听。
            </p>
          </div>
          <div className="hero__x">
            <button className="btn btn--primary" id="btnPlayAlbum" type="button" onClick={onPlayAlbum}>
              <Icon name="play" />
              <span>播放专辑</span>
            </button>
            {/* 专辑收藏是另一回事：后端只有单曲收藏，别把它接到曲目收藏上骗用户 */}
            <button
              className="icon-btn icon-btn--ghost"
              type="button"
              aria-label="收藏专辑"
              onClick={() => toast('专辑收藏为设计稿占位内容', 'heart')}
            >
              <Icon name="heart" />
            </button>
          </div>
        </section>

        <section className="sect">
          <div className="sect__head">
            <h3>最近播放</h3>
            <a href="#" className="more" onClick={(e) => placeholder(e, '全部曲目页为设计稿占位内容')}>
              全部 ›
            </a>
          </div>
          <div className="cards" id="recentCards">
            {ALBUM_ORDER.map((albumId) => {
              const al = ALBUMS[albumId];
              const first = firstTrackOfAlbum(albumId);
              if (!al) return null;
              return (
                <button
                  key={al.id}
                  className="card"
                  type="button"
                  data-album={al.id}
                  onClick={() => {
                    playAlbumFallback(albumId, `《${al.name}》`);
                  }}
                >
                  <div className="card__art">
                    <img src={al.art} alt={`${al.name} 专辑封面`} />
                    <span className="card__fab">
                      <Icon name="play" />
                    </span>
                  </div>
                  <div className="card__title">{al.name}</div>
                  <div className="card__sub">
                    {al.artist} · {al.year}
                  </div>
                  <span className="chip" style={{ marginTop: 8 }}>
                    {first ? qualityTagOf(first) : '无损'}
                  </span>
                </button>
              );
            })}
          </div>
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
          <div className="cards" id="plCards">
            {cards.map((card) => (
              <button
                key={card.id}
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
                  playing={t.id === current.id}
                  onPlay={playTrackById}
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
  );
}
