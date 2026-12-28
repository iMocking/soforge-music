import { useRef, type KeyboardEvent } from 'react';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { RangeSlider } from './RangeSlider';
import { WaveProgress } from './WaveProgress';
import type { RepeatMode, WaveMode } from '../data/themes';
import { clamp } from '../lib/format';
import { albumFaceOf, isRemoteTrack, qualityTagOf } from '../lib/trackBridge';
import { waveIconName } from '../lib/wave';
import { selectCurrentTrack, usePlayerStore, playDurationOf } from '../store/playerStore';
import type { ToastFn } from '../hooks/useToasts';

const REPEAT_LABEL: Record<RepeatMode, string> = {
  all: '列表循环',
  one: '单曲循环',
  off: '不循环',
};

function waveToastMessage(mode: WaveMode): string {
  return mode === 'line' ? '音浪：波浪线' : '音浪：竖条';
}

export function Dock({ toast }: { toast: ToastFn }) {
  const view = usePlayerStore((s) => s.view);
  const setView = usePlayerStore((s) => s.setView);
  const track = usePlayerStore(selectCurrentTrack);
  /* 真源口径：远端与非远端都走 albumFaceOf，不回落任何固定专辑名或固定图 */
  const album = track ? albumFaceOf(track) : null;
  const remote = isRemoteTrack(track);
  const quality = track ? qualityTagOf(track) : null;
  const playing = usePlayerStore((s) => s.playing);
  const time = usePlayerStore((s) => s.time);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const wave = usePlayerStore((s) => s.wave);
  const photo = usePlayerStore((s) => s.photo);
  const showLyric = usePlayerStore((s) => s.showLyric);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleWave = usePlayerStore((s) => s.toggleWave);
  const togglePhoto = usePlayerStore((s) => s.togglePhoto);
  const toggleShowLyric = usePlayerStore((s) => s.toggleShowLyric);

  const minibarRef = useRef<HTMLDivElement>(null);

  /**
   * 音质芯片的两种口径：
   *  - 非远端曲目报 track.spec 里的位深 / 采样率；
   *  - 远端曲目的 `spec.bits` 是桥接层钉的保守常量（16）、`rate` 恒为「未标明」，
   *    把它们当规格念出来等于编数据，所以只报 `qualityTagOf()` 的三档结论 + 后端确实给过的注记
   *    （`仅试听片段 · 320kbps`）。远端永远不会亮 Hi-Res：契约里没有位深字段。
   *  - 没有当前曲目时保持占位文案，不读任何字段。
   */
  const specChip = !track
    ? '暂无曲目'
    : remote
      ? `${quality}${track.spec.extra ? ` · ${track.spec.extra}` : ''}`
      : `${track.spec.bits}bit / ${track.spec.rate}`;

  /* 迷你条进度同样吃真实时长（realDur 未就绪时回落 track.dur） */
  const total = usePlayerStore(playDurationOf);
  const ratio = total > 0 ? clamp(time / total, 0, 1) : 0;
  const effectiveVolume = muted ? 0 : volume;
  const waveName = wave === 'line' ? '波浪线' : '竖条';
  const showMinibar = view === 'queue' || view === 'library';

  const onShuffle = () => {
    const on = toggleShuffle();
    toast(on ? '随机播放 开' : '随机播放 关', 'shuffle');
  };

  const onRepeat = () => {
    const mode = cycleRepeat();
    toast(REPEAT_LABEL[mode], 'repeat');
  };

  const onWaveToggle = () => {
    const mode = toggleWave();
    toast(waveToastMessage(mode), waveIconName(mode));
  };

  const onMinibarKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      setView('now');
    }
  };

  return (
    <footer className={`dock${view !== 'now' ? ' dock--slim' : ''}`} id="dock">
      <WaveProgress />

      <div className="controls">
        <div className="controls__left">
          <button
            className={`icon-btn${shuffle ? ' is-on' : ''}`}
            id="btnShuffle"
            type="button"
            aria-pressed={shuffle}
            aria-label="随机播放"
            title="随机播放 (S)"
            onClick={onShuffle}
          >
            <Icon name="shuffle" />
          </button>
          <button
            className={`icon-btn hide-sm${repeat !== 'off' ? ' is-on' : ''}`}
            id="btnRepeat"
            type="button"
            aria-label={`循环模式：${REPEAT_LABEL[repeat]}`}
            title="循环模式 (R)"
            onClick={onRepeat}
          >
            <Icon name={repeat === 'one' ? 'repeat-one' : 'repeat'} />
          </button>
          <button
            className="icon-btn hide-sm"
            id="btnQueue"
            type="button"
            aria-label="查看播放队列"
            title="队列 (Q)"
            onClick={() => setView('queue')}
          >
            <Icon name="queue" />
          </button>
          <span
            className="chip hide-sm"
            id="bitDepth"
            data-quality={quality ?? undefined}
            title={remote && track ? `来自 ${track.spec.codec}·后端未提供位深与采样率` : undefined}
          >
            {specChip}
          </span>
        </div>

        <div className="controls__center">
          <button className="icon-btn skip-btn" id="btnPrev" type="button" aria-label="上一首 (←)" onClick={prev}>
            <Icon name="prev" />
          </button>
          <button
            className={`play-btn${playing ? ' is-playing' : ''}`}
            id="btnPlay"
            type="button"
            aria-label={playing ? '暂停 (空格)' : '播放 (空格)'}
            title="播放 / 暂停 (空格)"
            onClick={togglePlay}
          >
            <Icon name="play" className="ico-play" />
            <Icon name="pause" className="ico-pause" />
          </button>
          <button
            className="icon-btn skip-btn"
            id="btnNext"
            type="button"
            aria-label="下一首 (→)"
            onClick={() => next(false)}
          >
            <Icon name="next" />
          </button>
        </div>

        <div className="controls__right">
          <div className="volume">
            <button
              className="icon-btn icon-btn--sm"
              id="btnMute"
              type="button"
              aria-label={muted ? '取消静音' : '静音'}
              title="静音 (M)"
              aria-pressed={muted}
              onClick={toggleMute}
            >
              <Icon name={muted ? 'mute' : 'volume'} />
            </button>
            <RangeSlider
              id="volSlider"
              label="音量"
              value={effectiveVolume}
              max={100}
              ariaValueText={`${Math.round(effectiveVolume)}%`}
              onChange={setVolume}
            />
          </div>
          <button
            className="icon-btn hide-sm"
            id="btnWaveToggle"
            type="button"
            aria-label={`音浪形态：${waveName}，点击切换`}
            title="音浪形态 (W)"
            onClick={onWaveToggle}
          >
            <Icon name={waveIconName(wave)} />
          </button>
          <button
            className={`icon-btn${photo ? ' is-on' : ''}`}
            id="btnArtToggle"
            type="button"
            aria-pressed={photo}
            aria-label="切换封面视觉"
            title="写真 / 封面 (I)"
            onClick={togglePhoto}
          >
            <Icon name="image" />
          </button>
          <button
            className={`icon-btn${showLyric ? ' is-on' : ''}`}
            id="btnLyricToggle"
            type="button"
            aria-pressed={showLyric}
            aria-label="切换歌词显示"
            title="歌词 (L)"
            onClick={toggleShowLyric}
          >
            <Icon name="lyrics" />
          </button>
        </div>
      </div>

      <div
        ref={minibarRef}
        className={`minibar${showMinibar ? ' is-on' : ''}`}
        id="minibar"
        role="button"
        tabIndex={0}
        aria-label="展开正在播放"
        onClick={() => setView('now')}
        onKeyDown={onMinibarKeyDown}
      >
        <div className="minibar__art">
          {/* #mbArt 跟着降级走：图在时是 <img>，图没给 / 取不到时是占位 <span>，
              选择器契约（RemoteFace.test.tsx 那条「不留空 src 图片」）不因此改一次页面就断 */}
          <Cover id="mbArt" src={album?.art} alt="" hue={album?.hue} seed={track?.id ?? ''} />
        </div>
        <div className="minibar__id">
          <div className="minibar__t" id="mbTitle">
            {track?.title ?? '未在播放'}
          </div>
          <div className="minibar__a" id="mbArtist">
            {track && album ? `${track.artist} · ${album.name}` : '等待曲库'}
          </div>
        </div>
        <span className="eq" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="icon-btn icon-btn--sm" aria-hidden="true">
          <Icon name="chevron-down" />
        </span>
        <div className="minibar__prog" id="mbProg" style={{ width: `${ratio * 100}%` }} />
      </div>
    </footer>
  );
}
