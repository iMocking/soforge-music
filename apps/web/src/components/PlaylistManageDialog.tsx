import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { useModalDialog } from '../hooks/useModalDialog';
import {
  cleanPlaylistName,
  MAX_PLAYLIST_NAME,
  usePlaylistStore,
} from '../store/playlistStore';
import { usePlayerStore } from '../store/playerStore';
import { albumFaceOf } from '../lib/trackBridge';
import { mmss } from '../lib/format';
import type { Track } from '../data/music';
import type { ToastFn } from '../hooks/useToasts';

export interface PlaylistManageDialogProps {
  playlistId: string;
  /** 当前曲库：解析曲目行与「播放全部」；解析不到的 key 保留为「不在当前曲库」行 */
  catalog: Track[];
  onClose: () => void;
  toast: ToastFn;
}

type ConfirmAction = 'clear' | 'delete';

/**
 * 自建歌单管理（design/index.html #dlgPlManage）。
 * - Portal 到 document.body，与门禁/确认对话框同处根层叠上下文。
 * - 清空/删除在同一对话框内切到二次确认面板，不叠第二层弹窗。
 * - 播放前先关闭对话框：播放会把视图切到「正在播放」，让对话框跟着视图走会留下遮罩。
 */
export function PlaylistManageDialog({ playlistId, catalog, onClose, toast }: PlaylistManageDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const pl = usePlaylistStore((s) => s.playlists.find((p) => p.id === playlistId));
  const renamePlaylist = usePlaylistStore((s) => s.renamePlaylist);
  const deletePlaylist = usePlaylistStore((s) => s.deletePlaylist);
  const removeFromPlaylist = usePlaylistStore((s) => s.removeFromPlaylist);
  const movePlaylistKey = usePlaylistStore((s) => s.movePlaylistKey);
  const clearPlaylistKeys = usePlaylistStore((s) => s.clearPlaylistKeys);
  const playTrackById = usePlayerStore((s) => s.playTrackById);
  const playTracks = usePlayerStore((s) => s.playTracks);

  const [draft, setDraft] = useState(() => pl?.name ?? '');
  const [nameErr, setNameErr] = useState('');
  const [confirming, setConfirming] = useState<ConfirmAction | null>(null);

  useModalDialog(dialogRef, { onClose });

  const prevConfirming = useRef<ConfirmAction | null>(null);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
    else if (prevConfirming.current) inputRef.current?.focus();
    prevConfirming.current = confirming;
  }, [confirming]);

  if (!pl) return null;

  const keys = pl.keys;
  const index = new Map<string, Track>();
  for (const t of catalog) if (!index.has(t.id)) index.set(t.id, t);
  const resolved = keys.map((k) => index.get(k)).filter((t): t is Track => !!t);

  const onRename = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const raw = draft.trim();
    if (!raw) {
      setNameErr('歌单名称不能为空');
      inputRef.current?.focus();
      return;
    }
    if (Array.from(raw).length > MAX_PLAYLIST_NAME) {
      setNameErr('歌单名称最长 40 字');
      return;
    }
    const title = cleanPlaylistName(raw);
    if (!title) {
      setNameErr('歌单名称不能为空');
      inputRef.current?.focus();
      return;
    }
    setNameErr('');
    if (title === pl.name) return;
    if (!renamePlaylist(pl.id, title)) return;
    setDraft(title);
    toast(`已重命名歌单 · ${title}`, 'edit');
  };

  const onPlayRow = (track: Track) => {
    onClose();
    playTrackById(track.id);
  };

  const onPlayAll = () => {
    if (!resolved.length) {
      toast('这里还没有可播放的曲目', 'alert');
      return;
    }
    const name = pl.name;
    onClose();
    playTracks(resolved, resolved[0].id);
    toast(`播放全部 · ${name}（${resolved.length} 首）`, 'play');
  };

  const onMove = (key: string, delta: -1 | 1) => {
    const from = keys.indexOf(key);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= keys.length) return;
    if (!movePlaylistKey(pl.id, from, to)) return;
    toast(`已调整歌单顺序 · 第 ${to + 1} 位`, 'list');
  };

  const onRemove = (key: string, label: string) => {
    if (!removeFromPlaylist(pl.id, key)) return;
    toast(`已从歌单移除 · ${label}`, 'trash');
  };

  const onCancelConfirm = () => {
    setConfirming(null);
    setNameErr('');
    setDraft(pl.name);
  };

  const onApplyConfirm = () => {
    if (confirming === 'delete') {
      const name = pl.name;
      setConfirming(null);
      deletePlaylist(pl.id);
      onClose();
      toast(`已删除歌单 · ${name}`, 'trash');
      return;
    }
    if (confirming === 'clear') {
      clearPlaylistKeys(pl.id);
      setConfirming(null);
      toast(`已清空歌单 · ${pl.name}`, 'trash');
    }
  };

  const confirmingDelete = confirming === 'delete';
  const title = confirming ? (confirmingDelete ? '删除歌单' : '清空曲目') : pl.name;
  const summary = confirming
    ? confirmingDelete
      ? `删除《${pl.name}》？本机与服务端上的这份歌单都会删除，曲目本身不受影响。`
      : `清空《${pl.name}》里的全部曲目？歌单本身会保留。`
    : `自建歌单 · 共 ${keys.length} 首`;

  return createPortal(
    <>
      <div className="backdrop is-open" id="plmBackdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="dialog pl-dlg pl-dlg--manage is-open"
        id="dlgPlManage"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plmTitle"
        aria-describedby="plmSummary"
        data-modal-layer="true"
        tabIndex={-1}
        ref={dialogRef}
      >
        <button
          className="icon-btn icon-btn--sm dialog__close"
          type="button"
          aria-label="关闭"
          onClick={onClose}
        >
          <Icon name="close" aria-hidden="true" />
        </button>
        <h2 className="dialog__title" id="plmTitle">
          {title}
        </h2>
        <p className="dialog__body" id="plmSummary">
          {summary}
        </p>

        {confirming ? (
          <div id="plmConfirm">
            <div className="dialog__foot">
              <button
                ref={cancelRef}
                className="btn btn--quiet"
                id="btnPlmCancel"
                type="button"
                data-autofocus=""
                onClick={onCancelConfirm}
              >
                取消
              </button>
              <button className="btn btn--danger" id="btnPlmOk" type="button" onClick={onApplyConfirm}>
                {confirmingDelete ? '确认删除' : '确认清空'}
              </button>
            </div>
          </div>
        ) : (
          <div id="plmMain">
            <form className="pl-rename" id="formPlRename" noValidate onSubmit={onRename}>
              <div className={`field${nameErr ? ' is-invalid' : ''}`} id="f-plm-name">
                <label className="field__label" htmlFor="in-plm-name">
                  歌单名称
                </label>
                <div className="pl-new__row">
                  <input
                    ref={inputRef}
                    className="field__input"
                    id="in-plm-name"
                    type="text"
                    maxLength={MAX_PLAYLIST_NAME}
                    autoComplete="off"
                    aria-describedby="e-plm-name"
                    aria-invalid={nameErr ? 'true' : undefined}
                    value={draft}
                    onChange={(ev) => {
                      setDraft(ev.target.value);
                      if (nameErr) setNameErr('');
                    }}
                  />
                  <button className="btn btn--primary btn--sm" id="btnPlRename" type="submit">
                    保存
                  </button>
                </div>
                <p className="field__err" id="e-plm-name">
                  <Icon name="alert" aria-hidden="true" />
                  <span>{nameErr}</span>
                </p>
              </div>
            </form>
            <div className="plm-acts">
              <button
                className="btn btn--primary btn--sm"
                id="btnPlPlay"
                type="button"
                disabled={!keys.length}
                onClick={onPlayAll}
              >
                <Icon name="play" aria-hidden="true" />
                <span>播放全部</span>
              </button>
              <button
                className="btn btn--quiet btn--sm"
                id="btnPlClear"
                type="button"
                disabled={!keys.length}
                onClick={() => setConfirming('clear')}
              >
                清空曲目
              </button>
              <button
                className="btn btn--danger-quiet btn--sm"
                id="btnPlDelete"
                type="button"
                onClick={() => setConfirming('delete')}
              >
                删除歌单
              </button>
            </div>
            <div className="pl-tracks" id="plmTracks" role="list" aria-label="歌单曲目">
              {keys.length ? (
                keys.map((key, i) => {
                  const track = index.get(key);
                  const label = track ? track.title : key;
                  return (
                    <div className="pl-row" role="listitem" data-key={key} key={key}>
                      {track ? (
                        <button
                          className="pl-row__main"
                          type="button"
                          aria-label={`播放 ${label}`}
                          onClick={() => onPlayRow(track)}
                        >
                          <span className="pl-row__title">{label}</span>
                          <span className="pl-row__meta">
                            {track.artist} · {albumFaceOf(track).name}
                          </span>
                        </button>
                      ) : (
                        <div className="pl-row__main pl-row__main--missing">
                          <span className="pl-row__title">不在当前曲库</span>
                          <span className="pl-row__meta">{key} · 同步时仍会保留</span>
                        </div>
                      )}
                      <span className="pl-row__dur">{track ? mmss(track.dur) : '—'}</span>
                      <button
                        className="icon-btn icon-btn--sm"
                        type="button"
                        disabled={i === 0}
                        aria-label={`上移 ${label}`}
                        title="上移"
                        onClick={() => onMove(key, -1)}
                      >
                        <Icon name="chevron-down" className="is-up" aria-hidden="true" />
                      </button>
                      <button
                        className="icon-btn icon-btn--sm"
                        type="button"
                        disabled={i === keys.length - 1}
                        aria-label={`下移 ${label}`}
                        title="下移"
                        onClick={() => onMove(key, 1)}
                      >
                        <Icon name="chevron-down" aria-hidden="true" />
                      </button>
                      <button
                        className="icon-btn icon-btn--sm del"
                        type="button"
                        aria-label={`从歌单移除 ${label}`}
                        title="移出歌单"
                        onClick={() => onRemove(key, label)}
                      >
                        <Icon name="trash" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="empty pl-empty">
                  <Icon name="list" aria-hidden="true" />
                  <p>这张歌单还没有曲目</p>
                  <p className="badge-note">从曲库或收藏曲目里把歌加进来</p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>,
    document.body,
  );
}
