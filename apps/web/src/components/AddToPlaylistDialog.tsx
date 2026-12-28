import { useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { useModalDialog } from '../hooks/useModalDialog';
import {
  cleanPlaylistName,
  MAX_KEYS_PER_PLAYLIST,
  MAX_PLAYLIST_NAME,
  usePlaylistStore,
} from '../store/playlistStore';
import type { Track } from '../data/music';
import type { ToastFn } from '../hooks/useToasts';

export interface AddToPlaylistDialogProps {
  track: Track;
  onClose: () => void;
  toast: ToastFn;
}

/**
 * 添加到歌单（design/index.html #dlgAddPl）。
 * - Portal 到 document.body：从音乐库列表打开，`.app` 自带层叠上下文，留在页面内会被外壳盖住。
 * - 自建歌单来自 playlistStore.playlists（系统三单是派生视图，不在列表里）；
 *   已在其中的项 aria-pressed=true，再点只提示已有，不重复添加。
 * - 新建歌单并加入走 `createPlaylist(name, { keys: [track.id] })`，校验口径与设计稿一致。
 */
export function AddToPlaylistDialog({ track, onClose, toast }: AddToPlaylistDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const playlists = usePlaylistStore((s) => s.playlists);
  const createPlaylist = usePlaylistStore((s) => s.createPlaylist);
  const addToPlaylist = usePlaylistStore((s) => s.addToPlaylist);

  const [draft, setDraft] = useState('');
  const [nameErr, setNameErr] = useState('');

  useModalDialog(dialogRef, { onClose });

  const onPick = (id: string) => {
    const pl = usePlaylistStore.getState().playlists.find((p) => p.id === id);
    if (!pl) return;
    if (pl.keys.includes(track.id)) {
      toast(`《${pl.name}》里已有这首`, 'info');
      return;
    }
    if (addToPlaylist(pl.id, track.id)) {
      toast(`已加入《${pl.name}》`, 'check');
      return;
    }
    toast(`《${pl.name}》已满 ${MAX_KEYS_PER_PLAYLIST} 首`, 'list');
  };

  const onCreate = (ev: FormEvent<HTMLFormElement>) => {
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
    const id = createPlaylist(title, { keys: [track.id] });
    if (!id) {
      toast('歌单名不合法（最长 40 字）或已达数量上限', 'list');
      return;
    }
    setDraft('');
    toast(`已新建歌单并加入 · ${title}`, 'check');
  };

  return createPortal(
    <>
      <div className="backdrop is-open" id="addPlBackdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="dialog pl-dlg is-open"
        id="dlgAddPl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="addPlTitle"
        aria-describedby="addPlSub"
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
        <h2 className="dialog__title" id="addPlTitle">
          添加到歌单
        </h2>
        <p className="dialog__body" id="addPlSub">
          选择一张自建歌单加入《<span id="addPlTrack">{track.title}</span>》；已在其中的曲目不会重复添加。
        </p>
        <div className="pl-pick" id="addPlList" role="group" aria-label="自建歌单">
          {playlists.length ? (
            playlists.map((pl) => {
              const has = pl.keys.includes(track.id);
              return (
                <button
                  key={pl.id}
                  className="pl-pick__item"
                  type="button"
                  data-addpl={pl.id}
                  aria-pressed={has ? 'true' : undefined}
                  onClick={() => onPick(pl.id)}
                >
                  <span className="pl-pick__name">{pl.name}</span>
                  <span className="pl-pick__meta">{has ? '已在歌单' : `${pl.keys.length} 首`}</span>
                  <Icon name={has ? 'check' : 'plus'} aria-hidden="true" />
                </button>
              );
            })
          ) : (
            <p className="pl-pick__empty">还没有自建歌单，可以在下面新建一张。</p>
          )}
        </div>
        <form className="pl-new" id="formAddPl" noValidate onSubmit={onCreate}>
          <div className={`field${nameErr ? ' is-invalid' : ''}`} id="f-addpl-name">
            <label className="field__label" htmlFor="in-addpl-name">
              新建歌单并加入
            </label>
            <div className="pl-new__row">
              <input
                ref={inputRef}
                className="field__input"
                id="in-addpl-name"
                type="text"
                maxLength={MAX_PLAYLIST_NAME}
                autoComplete="off"
                placeholder="歌单名称"
                aria-describedby="e-addpl-name"
                aria-invalid={nameErr ? 'true' : undefined}
                value={draft}
                onChange={(ev) => {
                  setDraft(ev.target.value);
                  if (nameErr) setNameErr('');
                }}
              />
              <button className="btn btn--primary btn--sm" id="btnAddPlNew" type="submit">
                新建并加入
              </button>
            </div>
            <p className="field__err" id="e-addpl-name">
              <Icon name="alert" aria-hidden="true" />
              <span>{nameErr}</span>
            </p>
          </div>
        </form>
        <div className="dialog__foot">
          <button
            className="btn btn--quiet"
            type="button"
            data-autofocus=""
            onClick={onClose}
          >
            完成
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
