import type { KeyboardEvent, MouseEvent } from 'react';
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
}

/**
 * 列表行（队列 / 音乐库共用）。
 *
 * 专辑与音质一律走真源口径：`albumOf()` 只认本地四张专辑表，远端曲目会被它悄悄折算成
 * 《万妖图录》的专辑名 + 本地图；`qualityTagOf()` 则只说确实知道的档位
 * （远端桥接层把 `spec.bits` 恒置 16，所以这里永远不会冒出 Hi-Res）。
 */
export function Row({ track, position, playing, onPlay, onRemove }: RowProps) {
  const album = albumFaceOf(track);
  const cls = `row${onRemove ? ' queue__row' : ''}${playing ? ' is-playing' : ''}`;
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

  return (
    <div
      className={cls}
      data-track={track.id}
      data-source={isRemoteTrack(track) ? 'remote' : 'local'}
      tabIndex={0}
      role="button"
      aria-label={`播放 ${track.title}`}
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
        <span className="row__dur">{mmss(track.dur)}</span>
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
