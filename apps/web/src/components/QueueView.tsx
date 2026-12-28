import { Icon } from './Icon';
import { Row } from './Row';
import { formatTotalDuration } from '../lib/format';
import { selectCurrentTrack, trackListOf, usePlayerStore } from '../store/playerStore';
import type { ToastFn } from '../hooks/useToasts';

/**
 * 播放队列视图。
 *
 * 行数据一律来自**真源** `store.tracks`（`order` 是它的下标数组）：早先这里直接吃模块级
 * `TRACKS[oi]`，曲库换成远端之后就会「列表里看着在播远端曲，界面却显示本地曲名」——
 * 后端列表长度也不定长，按下标读 8 元素的常量表更是会整排错位。
 */
export function QueueView({ toast }: { toast: ToastFn }) {
  const order = usePlayerStore((s) => s.order);
  const tracks = usePlayerStore(trackListOf);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const current = usePlayerStore(selectCurrentTrack);
  const playTrackById = usePlayerStore((s) => s.playTrackById);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const sortQueueByQuality = usePlayerStore((s) => s.sortQueueByQuality);

  const total = order.reduce((sum, oi) => sum + (tracks[oi]?.dur ?? 0), 0);

  const onRemove = (id: string) => {
    const res = removeFromQueue(id);
    if (res === 'last') toast('队列至少保留一首曲目', 'trash');
    else if (res === 'removed') toast('已从队列移除', 'trash');
  };

  const onClear = () => {
    clearQueue();
    toast('已清空队列 · 保留当前播放', 'trash');
  };

  const onSort = () => {
    sortQueueByQuality();
    toast('已按音质排序', 'list');
  };

  return (
    <div className="queue">
      <div className="queue__head">
        <h3>播放队列</h3>
        <span id="queueCount">
          {order.length} 首 · {formatTotalDuration(total)}
        </span>
        <div className="topbar__spacer" />
        <button className="btn btn--quiet" id="btnClearQueue" type="button" onClick={onClear}>
          <Icon name="trash" />
          <span>清空</span>
        </button>
        <button className="btn btn--ghost" id="btnSortQueue" type="button" onClick={onSort}>
          <Icon name="list" />
          <span>按音质排序</span>
        </button>
      </div>
      <div className="queue__list" id="queueList">
        <p className="queue__section">当前播放队列 · {shuffle ? '随机' : '顺序'}</p>
        {order.map((oi, pos) => {
          const t = tracks[oi];
          if (!t) return null;
          return (
            <Row
              key={`${t.id}-${pos}`}
              track={t}
              position={pos + 1}
              playing={t.id === current.id}
              onPlay={playTrackById}
              onRemove={onRemove}
            />
          );
        })}
      </div>
    </div>
  );
}
