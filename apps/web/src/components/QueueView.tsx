import { useState, type DragEvent } from 'react';
import { Icon } from './Icon';
import { Row } from './Row';
import { formatTotalDuration } from '../lib/format';
import { selectCurrentTrack, trackListOf, usePlayerStore } from '../store/playerStore';
import { retryQueueSync, useQueueSyncStore } from '../store/queueSync';
import { useAuthStore } from '../store/authStore';
import { QUEUE_SYNC_RETRYABLE, queueSyncLabelOf } from '../lib/queueSyncLabel';
import type { ToastFn } from '../hooks/useToasts';

/**
 * 播放队列视图。
 *
 * 行数据一律来自**真源** `store.tracks`（`order` 是它的下标数组），不读任何固定曲目常量表；
 * 空队列时如实给出空状态。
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
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const signedIn = useAuthStore((s) => s.signedIn);
  const syncPhase = useQueueSyncStore((s) => s.phase);
  const syncError = useQueueSyncStore((s) => s.error);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const total = order.reduce((sum, oi) => sum + (tracks[oi]?.dur ?? 0), 0);
  const syncLabel = signedIn ? queueSyncLabelOf(syncPhase, syncError) : '';

  const posOfId = (id: string) => {
    const s = usePlayerStore.getState();
    return s.order.findIndex((oi) => s.tracks[oi]?.id === id);
  };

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

  /** 键盘兜底（拖拽柄上的 ↑ / ↓）：与拖动走同一个 store 动作，提示当前所在位次 */
  const onMove = (id: string, direction: -1 | 1) => {
    const from = posOfId(id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= usePlayerStore.getState().order.length) return;
    if (reorderQueue(from, to)) toast(`已调整播放顺序 · 第 ${to + 1} 位`, 'list');
  };

  const onDragStart = (ev: DragEvent<HTMLDivElement>, id: string) => {
    setDragId(id);
    setOverId(id);
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', id);
    }
  };

  const onDragOver = (ev: DragEvent<HTMLDivElement>, id: string) => {
    if (!dragId) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    if (overId !== id) setOverId(id);
  };

  const onDrop = (ev: DragEvent<HTMLDivElement>, id: string) => {
    ev.preventDefault();
    if (!dragId) return;
    const from = posOfId(dragId);
    const to = posOfId(id);
    setDragId(null);
    setOverId(null);
    if (from < 0 || to < 0 || from === to) return;
    if (reorderQueue(from, to)) toast(`已调整播放顺序 · 第 ${to + 1} 位`, 'list');
  };

  const onDragEnd = () => {
    setDragId(null);
    setOverId(null);
  };

  return (
    <div className="queue">
      <div className="queue__head">
        <h3>播放队列</h3>
        <span id="queueCount">
          {order.length} 首 · {formatTotalDuration(total)}
        </span>
        <div className="topbar__spacer" />
        {syncLabel && (
          <div className="queue__sync" role="status" aria-live="polite" data-phase={syncPhase}>
            <span className="queue__sync-dot" aria-hidden="true" />
            <span className="queue__sync-label">{syncLabel}</span>
            {QUEUE_SYNC_RETRYABLE.has(syncPhase) && (
              <button
                className="queue__sync-retry"
                type="button"
                onClick={() => {
                  void retryQueueSync();
                }}
              >
                重试
              </button>
            )}
          </div>
        )}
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
        {order.length === 0 ? (
          <div className="empty">
            <Icon name="list" />
            <p>播放队列还是空的 · 从曲库选择曲目开始播放</p>
          </div>
        ) : null}
        {order.map((oi, pos) => {
          const t = tracks[oi];
          if (!t) return null;
          return (
            <Row
              key={t.id}
              track={t}
              position={pos + 1}
              playing={t.id === current?.id}
              onPlay={playTrackById}
              onRemove={onRemove}
              onReorder={onMove}
              drag={{
                dragging: dragId === t.id,
                dropTarget: dragId !== null && dragId !== t.id && overId === t.id,
                onDragStart: (ev) => onDragStart(ev, t.id),
                onDragOver: (ev) => onDragOver(ev, t.id),
                onDrop: (ev) => onDrop(ev, t.id),
                onDragEnd,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
