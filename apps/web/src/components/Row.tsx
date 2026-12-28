import type { DragEvent, KeyboardEvent, MouseEvent } from 'react';
import { Cover } from './Cover';
import { Icon } from './Icon';
import type { Track } from '../data/music';
import { albumFaceOf, isRemoteTrack, qualityTagOf, remoteOf } from '../lib/trackBridge';
import { mmss, pad2 } from '../lib/format';

interface RowProps {
  track: Track;
  position: number;
  playing: boolean;
  onPlay: (id: string) => void;
  onRemove?: (id: string) => void;
  /** 收藏真源（playlistStore.favorites）里的当前态；与 onToggleLike 成对给出 */
  liked?: boolean;
  onToggleLike?: (id: string) => void;
  /** 单曲「加入队列末尾」；不给就不渲染这枚按钮（如播放队列内） */
  onQueue?: (id: string) => void;
  /** 单曲「加入歌单」；不给就不渲染这枚按钮（如播放队列内） */
  onAddToPlaylist?: (id: string) => void;
  /** 队列内调位（↑ / ↓ 键盘兜底）；给出时才渲染拖拽柄，配合 drag 让整行可拖 */
  onReorder?: (id: string, direction: -1 | 1) => void;
  /** 拖动排序态与事件（仅播放队列传入） */
  drag?: {
    dragging: boolean;
    dropTarget: boolean;
    onDragStart: (ev: DragEvent<HTMLDivElement>) => void;
    onDragOver: (ev: DragEvent<HTMLDivElement>) => void;
    onDrop: (ev: DragEvent<HTMLDivElement>) => void;
    onDragEnd: () => void;
  };
}

/**
 * 列表行（队列 / 音乐库共用）。
 *
 * 专辑与音质一律走真源口径：专辑面孔由 `albumFaceOf()` 按曲目自身元数据派生，
 * 不再查固定专辑表；`qualityTagOf()` 只说确实知道的档位
 * （远端桥接层把 `spec.bits` 恒置 16，所以这里永远不会冒出 Hi-Res）。
 */
export function Row({
  track,
  position,
  playing,
  onPlay,
  onRemove,
  liked,
  onToggleLike,
  onQueue,
  onAddToPlaylist,
  onReorder,
  drag,
}: RowProps) {
  const album = albumFaceOf(track);
  const cls = `row${onRemove ? ' queue__row' : ''}${playing ? ' is-playing' : ''}` +
    `${drag?.dragging ? ' is-dragging' : ''}${drag?.dropTarget ? ' is-drop-target' : ''}`;
  /* 许可署名的低成本出口：行内不加可见文字（会撑破 row__meta 那一行），
     只在悬停时给全量 attribution。本地演示曲目没有 remote 元数据 ⇒ 属性根本不出现。 */
  const attribution = remoteOf(track)?.api.attribution?.trim() ?? '';

  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const target = ev.target as HTMLElement;
    if (target.closest('button')) return;
    ev.preventDefault();
    ev.stopPropagation();
    onPlay(track.id);
  };

  const onRemoveClick = (ev: MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    onRemove?.(track.id);
  };

  const onLikeClick = (ev: MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    onToggleLike?.(track.id);
  };

  const onQueueClick = (ev: MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    onQueue?.(track.id);
  };

  const onAddToPlaylistClick = (ev: MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    onAddToPlaylist?.(track.id);
  };

  const onGripClick = (ev: MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
  };

  const onGripKeyDown = (ev: KeyboardEvent<HTMLButtonElement>) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    ev.stopPropagation();
    onReorder?.(track.id, ev.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <div
      className={cls}
      data-track={track.id}
      data-source={isRemoteTrack(track) ? 'remote' : 'local'}
      tabIndex={0}
      role="button"
      aria-label={`播放 ${track.title}`}
      aria-current={playing ? 'true' : undefined}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragOver={drag?.onDragOver}
      onDrop={drag?.onDrop}
      onDragEnd={drag?.onDragEnd}
      onClick={() => onPlay(track.id)}
      onKeyDown={onKeyDown}
    >
      <div className="row__thumb">
        {/* 远端 artwork 既可能缺席、也可能指向一个已经宕机的内容节点：
            Cover 负责两种情况都退化成按 track.id 派生的色相占位，而不是留一枚破图图标 */}
        <Cover src={album.art} alt="" seed={track.id} />
        <span className="row__num">{pad2(position)}</span>
        <span className="eq row__eq" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <button className="row__play" tabIndex={-1} aria-hidden="true" type="button">
          <Icon name="play" />
        </button>
      </div>
      <div className="row__main">
        <div className="row__title">{track.title}</div>
        <div className="row__meta" title={attribution || undefined}>
          {track.artist} · {album.name} · {qualityTagOf(track)}
        </div>
      </div>
      <div className="row__side">
        {onReorder ? (
          <button
            className="icon-btn icon-btn--sm row__grip"
            type="button"
            aria-label={`调整 ${track.title} 的播放顺序`}
            title="拖动或按 ↑ / ↓ 调整顺序"
            onClick={onGripClick}
            onKeyDown={onGripKeyDown}
          >
            <i aria-hidden="true" />
            <i aria-hidden="true" />
            <i aria-hidden="true" />
          </button>
        ) : null}
        <span className="row__dur">{mmss(track.dur)}</span>
        {onToggleLike ? (
          <button
            className={`icon-btn icon-btn--sm row__act row__like${liked ? ' is-on' : ''}`}
            type="button"
            aria-pressed={!!liked}
            aria-label={`${liked ? '取消收藏' : '收藏'} ${track.title}`}
            title={liked ? '取消收藏' : '收藏'}
            onClick={onLikeClick}
          >
            <Icon name={liked ? 'heart-fill' : 'heart'} />
          </button>
        ) : null}
        {onQueue ? (
          <button
            className="icon-btn icon-btn--sm row__act row__queue"
            type="button"
            aria-label={`加入队列 ${track.title}`}
            title="加入队列末尾"
            onClick={onQueueClick}
          >
            <Icon name="queue" />
          </button>
        ) : null}
        {onAddToPlaylist ? (
          <button
            className="icon-btn icon-btn--sm row__act row__pl"
            type="button"
            aria-label={`加入歌单 ${track.title}`}
            title="加入歌单"
            onClick={onAddToPlaylistClick}
          >
            <Icon name="list" />
          </button>
        ) : null}
        {onRemove ? (
          <button
            className="icon-btn icon-btn--sm del"
            type="button"
            aria-label={`从队列移除 ${track.title}`}
            onClick={onRemoveClick}
          >
            <Icon name="trash" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
