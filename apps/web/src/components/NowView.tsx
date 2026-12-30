import { useEffect, useRef, type MouseEvent } from 'react';
import { Icon } from './Icon';
import { SeekLine } from './SeekLine';
import { VinylDisc } from './VinylDisc';
import { lyricIndexAt, pad2, previewLyricState } from '../lib/format';
import { PLAYS_PLACEHOLDER, albumFaceOf, qualityTagOf, remoteOf } from '../lib/trackBridge';
import { toggleTrackFavorite } from '../lib/favoritesSeed';
import { selectCurrentTrack, usePlayerStore } from '../store/playerStore';
import { favoriteStatusText, usePlaylistStore } from '../store/playlistStore';
import type { ToastFn } from '../hooks/useToasts';

/**
 * 只放行 http(s) 回链：`detailUrl` 来自上游音源，脏值（`javascript:`、空串、相对碎片）
 * 不该变成一枚可点的假链接。取不到就退回纯文本署名，宁可不链。
 */
function httpUrlOf(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return /^https?:\/\//i.test(value) ? value : '';
}

/** `via Audius`：后端 source 是小写枚举，首字母大写纯粹是排版口径 */
function viaOf(source: string): string {
  if (!source) return '音源署名';
  return `via ${source.charAt(0).toUpperCase()}${source.slice(1)}`;
}

/**
 * 没有当前曲目时唱片占位盘用的种子串。固定字面量（不是时间、不是随机）⇒ 刷新前后、
 * 暂停与播放之间盘面色相一致；它也不与任何真实曲目键撞车，读不出「某首歌的专辑色」。
 */
const REST_SEED = 'soforge:rest';

export function NowView({ toast }: { toast: ToastFn }) {
  const track = usePlayerStore(selectCurrentTrack);
  /* 专辑面孔一律走 albumFaceOf：远端用 source:id 推导，非远端用专辑名+歌手推导中性面孔，
     不再回落到任何固定专辑或固定封面 */
  const album = track ? albumFaceOf(track) : null;
  const trackId = track?.id ?? '';
  const idx = usePlayerStore((s) => s.idx);
  const orderLen = usePlayerStore((s) => s.order.length);
  const playing = usePlayerStore((s) => s.playing);
  const photo = usePlayerStore((s) => s.photo);
  const showLyric = usePlayerStore((s) => s.showLyric);
  /* 收藏的唯一真源是 playlistStore 的 favorites 表（key === track.id：非远端是本地 id，远端是 source:id） */
  const liked = usePlaylistStore((s) => !!trackId && !!s.favorites[trackId]);
  const favStatus = usePlaylistStore((s) => (trackId ? favoriteStatusText(s, trackId) : ''));
  const setView = usePlayerStore((s) => s.setView);
  const activeLine = usePlayerStore((s) => lyricIndexAt(selectCurrentTrack(s)?.lyrics ?? [], s.time));

  const hostRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const center = () => {
      const host = hostRef.current;
      const inner = innerRef.current;
      if (!host || !inner) return;
      const el = inner.children[activeLine] as HTMLElement | undefined;
      if (!el) return;
      const delta = el.offsetTop + el.offsetHeight / 2 - host.clientHeight / 2;
      inner.style.transform = `translateY(${-delta}px)`;
    };
    center();
    window.addEventListener('resize', center);
    return () => window.removeEventListener('resize', center);
  }, [activeLine, showLyric, trackId]);

  /* 游客也能点：本地立刻落收藏（红心 + 「仅本机」文案），出队由 favoritesSeed 的入口决定发不发请求 */
  const onLike = () => {
    if (!track) return;
    const res = toggleTrackFavorite(track);
    if (!res) return;
    toast(res.liked ? `已收藏 ${track.title} · ${res.status}` : '已取消收藏', 'heart');
  };

  const placeholder = (e: MouseEvent<HTMLAnchorElement>, msg: string) => {
    e.preventDefault();
    toast(msg);
  };

  /* ---------- 没有当前曲目时各槽位填什么 ----------
     口径：**版式一套不减，只换字**。空态不再另画一块居中标题（那等于交付两套布局），
     而是让完整版式在没内容时也能站住——eyebrow / 标题 / 艺人行 / 动作 / 规格 / 标签 /
     唱片 / 歌词预览 / 进度线 / 页脚一个都不少，读出来是「这一屏还没内容」而不是「这一屏坏了」。
     每个槽位给的都是诚实文案：不编造曲名、码率、年份或播放数（AGENTS.md「宁可如实为空」）。 */
  const hiRes = track ? track.spec.bits >= 24 : false;
  const quality = track ? qualityTagOf(track) : '未加载';
  /* 试听片段：后端只给 30s 左右，下载出去的是残条，文案必须说实话 */
  const previewOnly = remoteOf(track)?.api.previewOnly === true;
  const remote = remoteOf(track);
  /* 许可署名（Open Music License 要求「署名 + 回链」，后端已把 attribution/detailUrl 送到桥接层，
     界面不画出来等于在我们这一侧把授权链断掉）。非远端曲目没有 remote 元数据 ⇒ 这枚芯片不出现。
     detailUrl 只认 http(s)：脏响应里的 javascript: 之类一律降级为纯文本，不渲染坏链接。 */
  const attribution = (remote?.api.attribution ?? '').trim();
  const detailUrl = httpUrlOf(remote?.api.detailUrl);
  const sourceLabel = (remote?.api.source ?? '').trim();
  const playsText = track
    ? track.plays && track.plays !== PLAYS_PLACEHOLDER
      ? `${track.plays} 次播放`
      : remote
        ? `来自 ${remote.api.source}`
        : `${track.plays} 次播放`
    : '未选择曲目';
  const npClass = `np${photo ? '' : ' np--photo'}${showLyric ? '' : ' np--nolyric'}`;

  return (
    <div className={npClass}>
      <div className="disc-wrap">
        <div className="disc-halo">
          {/* 旋转交给 .disc__spin 上的 WAAPI（VinylDisc 内部挂载），
              拍点脉冲仍由祖先 .disc-halo 的 scale(--lvl-beat) 负责：两层不同元素，互不覆盖 */}
          <VinylDisc
            id="disc"
            imgId="discArt"
            /* 封面缺席 / 取不到都交给 Cover：画按 album.hue（远端即 hueOf(key)）派生的占位盘。
               早先这里是「挑一张本地专辑封面顶上」，等于给远端曲目戴别人的图，已撤；
               没有当前曲目时 album 为 null，占位盘按固定串派生，同样不借用任何真实封面 */
            art={album?.art}
            hue={album?.hue}
            seed={track?.id ?? REST_SEED}
            alt={track ? `《${track.title}》专辑封面` : '暂无正在播放的曲目'}
          />
          <div className={`tonearm${playing ? ' is-on' : ''}`} id="tonearm" aria-hidden="true">
            <span className="tonearm__pivot" />
            <span className="tonearm__tube" />
            <span className="tonearm__head" />
          </div>
        </div>
        <div className="disc-shadow" aria-hidden="true" />

        <div className="np__specs">
          <div className="spec-line" id="specLine">
            <span>AudioTrack</span>
            <span className="sep">·</span>
            <span id="specCodec">
              {track ? `${track.spec.codec} ${track.spec.bits} bits` : '规格未加载'}
            </span>
            <span className="sep">·</span>
            <span id="specRate">{track ? track.spec.rate : '—'}</span>
          </div>
          <div className="np__tags" id="npTags">
            {track ? (
              <>
                <span className="chip chip--lossless">{track.spec.codec}</span>
                <span className="chip">{track.spec.bits} BIT</span>
                <span className="chip">{track.spec.rate}</span>
                {track.spec.extra ? <span className="chip">{track.spec.extra}</span> : null}
                {/* 后端没有年份字段：null 就整块不渲染，别在封面上印出「null」 */}
                {album && album.year !== null && album.year > 0 ? <span className="chip">{album.year}</span> : null}
                {/* 署名 + 回链：文本短到不撑破标签行，完整 attribution 挂在 title / aria-label 上。
                    没有 detailUrl 时退化成 span，绝不渲染空 href 或 `undefined` 的坏链接。 */}
                {attribution ? (
                  detailUrl ? (
                    <a
                      className="chip"
                      id="npSource"
                      href={detailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={attribution}
                      aria-label={`${viaOf(sourceLabel)} · ${attribution}`}
                    >
                      {viaOf(sourceLabel)}
                    </a>
                  ) : (
                    <span className="chip" id="npSource" title={attribution}>
                      {viaOf(sourceLabel)}
                    </span>
                  )
                ) : null}
              </>
            ) : (
              /* 中性档：不给 chip--lossless 那身绿，免得读成「这歌是无损」 */
              <span className="chip">未加载</span>
            )}
          </div>
        </div>
      </div>

      <div className="lyric-preview">
        <div className="np__title-block">
          <div className="np__eyebrow">
            {/* 没选曲就是 00 / N：不写 01 / N，那会把「队列第一首」冒充成「正在播放第一首」 */}
            <span id="npIndex">
              {track ? pad2(idx + 1) : '00'} / {pad2(orderLen)}
            </span>
            <span className="chip chip--lossless chip--dot" id="npHiRes" hidden={!hiRes}>
              Hi-Res
            </span>
          </div>
          <h1 className="np__title" id="npTitle">
            {track ? track.title : '没有正在播放的曲目'}
          </h1>
          {track ? (
            <p className="np__artist">
              <a href="#" id="npArtist" onClick={(e) => placeholder(e, '歌手页为设计稿占位内容')}>
                {track.artist}
              </a>
              <span style={{ color: 'var(--text-3)' }}>·</span>
              <a
                href="#"
                style={{ color: 'var(--text-3)', fontSize: 'var(--fs-14)' }}
                id="npAlbum"
                onClick={(e) => placeholder(e, '专辑页为设计稿占位内容')}
              >
                {album?.name}
              </a>
            </p>
          ) : (
            /* 空态这一行不给歌手 / 专辑两个链接：点了什么也没有，那是假入口 */
            <p className="np__artist">曲库加载后选择一首歌开始播放</p>
          )}
          <div className="np__actions">
            <button
              className={`btn ${liked ? 'btn--primary' : 'btn--ghost'}`}
              id="btnLike"
              type="button"
              disabled={!track}
              aria-pressed={liked}
              title={
                !track
                  ? '收藏（先选一首歌）'
                  : liked
                    ? `收藏同步状态 · ${favStatus}`
                    : '加入收藏（游客仅保存在本机）'
              }
              style={{ color: liked ? undefined : 'var(--text-2)' }}
              onClick={onLike}
            >
              <Icon name={liked ? 'heart-fill' : 'heart'} />
              <span id="btnLikeText">{liked ? '已收藏' : '收藏'}</span>
            </button>
            <button
              className="btn btn--ghost"
              id="btnDownload"
              type="button"
              disabled={!track}
              title={track ? undefined : '先选一首歌'}
              onClick={() => {
                if (!track) return;
                if (previewOnly) toast('试听曲目不支持下载 · 仅片段可在线播放', 'download');
                else toast(`已开始下载 · ${track.spec.codec} ${quality}`, 'download');
              }}
            >
              <Icon name="download" />
              <span>{track ? (previewOnly ? '试听不支持下载' : `${quality}下载`) : '下载'}</span>
            </button>
            <button
              className="icon-btn icon-btn--ghost"
              id="btnShare"
              type="button"
              disabled={!track}
              aria-label="分享当前曲目"
              onClick={() => {
                if (!track) return;
                toast('链接已复制到剪贴板', 'share');
              }}
            >
              <Icon name="share" />
            </button>
          </div>
          {/* 收藏落在哪一格要说得出来：游客/本地曲目是「仅本机」，有票排队是「等待同步」 */}
          {liked ? (
            <div className="spec-line" id="favHint" role="status">
              {favStatus}
            </div>
          ) : null}
        </div>

        <div className="lyric-preview__list" id="lyPreview" aria-label="歌词预览" ref={hostRef}>
          <div className="lyric-preview__inner" id="lyInner" ref={innerRef}>
            {track ? (
              track.lyrics.map((line, i) => (
                <p key={i} className="ly-line" data-i={i} data-state={previewLyricState(i, activeLine)}>
                  {line.text}
                </p>
              ))
            ) : (
              /* 没有曲目就没有歌词行可铺：留一行同形制的说明，歌词区不至于塌成空白 */
              <p className="ly-line">曲库加载后选择一首歌查看歌词</p>
            )}
          </div>
        </div>

        {/* 进度线：这里原本是 .np__right-foot 的一条 border-top（纯装饰）。音浪行不再兼做
            进度条之后，seek 的命中区搬上来——见 components/SeekLine.tsx */}
        <SeekLine />

        <div className="np__right-foot">
          <button className="link-btn" type="button" data-goto="lyrics" onClick={() => setView('lyrics')}>
            <Icon name="lyrics" />
            <span>全屏歌词</span>
          </button>
          <div className="spec-line">
            <span id="npPlays">{playsText}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
