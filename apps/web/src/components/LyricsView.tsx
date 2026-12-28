import { Fragment, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Cover } from './Cover';
import { Icon } from './Icon';
import type { LyricLine, Track } from '../data/music';
import type { LyricMode } from '../data/themes';
import { LYRIC_MODE_LABEL, fullLyricState, karaokeWordCut, lyricIndexAt } from '../lib/format';
import { albumFaceOf, isRemoteTrack } from '../lib/trackBridge';
import { useLyrics } from '../hooks/useLyrics';
import { selectCurrentTrack, usePlayerStore } from '../store/playerStore';

function LyricText({ text, lymode, spun = 0 }: { text: string; lymode: LyricMode; spun?: number }) {
  if (lymode !== 'karaoke') return <>{text}</>;
  let wordIndex = 0;
  return (
    <>
      {Array.from(text).map((ch, i) => {
        if (ch === ' ') {
          return <Fragment key={i}>{' '}</Fragment>;
        }
        const idx = wordIndex++;
        return (
          <span key={i} className={`word${idx < spun ? ' is-spun' : ''}`}>
            {ch}
          </span>
        );
      })}
    </>
  );
}

/**
 * 只订阅 time 的活动行：整页歌词每 20ms 一次进度写入，全列表重渲染太贵。
 * 逐字切词吃的是**本页解析出来的行**（远端曲目的词不在 `track.lyrics` 里），
 * 所以靠 `face` 把歌词喂给 `lib/format` 那几个仍以 Track 为入参的纯函数。
 */
function ActiveLyricLine({
  face,
  lines,
  lineIndex,
}: {
  face: Track;
  lines: LyricLine[];
  lineIndex: number;
}) {
  const time = usePlayerStore((s) => s.time);
  const lymode = usePlayerStore((s) => s.lymode);
  const line = lines[lineIndex];
  if (!line) return null;
  const spun = lymode === 'karaoke' ? karaokeWordCut(face, lineIndex, time) : 0;
  return (
    <p className="ly-line--full" data-i={lineIndex} data-state="active">
      <LyricText text={line.text} lymode={lymode} spun={spun} />
    </p>
  );
}

/** 取数中 / 确实没词 / 请求失败——三态各有各的说法，绝不把失败写成「这首没歌词」 */
function LyricsState({
  status,
  copy,
  retryable,
  onRetry,
}: {
  status: string;
  copy: string;
  retryable: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="lyrics__state" id="lyricsState" data-status={status}>
      <p className="lyrics__state-copy">{copy}</p>
      {retryable ? (
        <button className="btn btn--quiet" id="lyricsRetry" type="button" onClick={onRetry}>
          <Icon name="repeat" />
          <span>重试</span>
        </button>
      ) : null}
    </div>
  );
}

export function LyricsView() {
  const track = usePlayerStore(selectCurrentTrack);
  /* 真源口径：专辑面孔走 albumFaceOf，无当前曲目时渲染空状态 */
  const album = track ? albumFaceOf(track) : null;
  const remote = isRemoteTrack(track);
  const lymode = usePlayerStore((s) => s.lymode);
  const motion = usePlayerStore((s) => s.motion);
  const view = usePlayerStore((s) => s.view);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const { status, lines, blocks, failure, retryAt, retry } = useLyrics(track);
  /* 当前行按**解析出来的**歌词判定：喂 track.lyrics 会让远端命中永远停在第 0 行 */
  const activeLine = usePlayerStore((s) => lyricIndexAt(lines, s.time));
  const face = useMemo<Track | null>(() => (track ? { ...track, lyrics: lines } : null), [track, lines]);

  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (view !== 'lyrics') return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const el = scroller.querySelector<HTMLElement>(`.ly-line--full[data-i="${activeLine}"]`);
    if (!el) return;
    const top = el.offsetTop - (scroller.clientHeight - el.offsetHeight) / 2;
    /* 页面不可见时 smooth 会被挂起，退回瞬时滚动，避免歌词停在原位 */
    const smooth = !motion && document.visibilityState === 'visible';
    try {
      scroller.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    } catch {
      scroller.scrollTop = top;
    }
  }, [view, activeLine, track?.id, lymode, motion, seekNonce]);

  const hasLines = lines.length > 0;
  const staticOnly = !hasLines && blocks.length > 0;

  let stateNode: ReactElement | null = null;
  if (status === 'loading') {
    stateNode = <LyricsState status="loading" copy="歌词获取中…" retryable={false} onRetry={retry} />;
  } else if (status === 'error') {
    stateNode = (
      <LyricsState
        status="error"
        copy={`${failure?.copy ?? '歌词请求失败'} · 这不是「这首没歌词」`}
        retryable={retryAt === 0}
        onRetry={retry}
      />
    );
  } else if (status === 'miss') {
    stateNode = (
      <LyricsState
        status="miss"
        copy={remote ? '这首歌确实没有歌词 · 来自音源服务' : '暂无歌词'}
        retryable
        onRetry={retry}
      />
    );
  } else if (status === 'idle') {
    stateNode = <LyricsState status="idle" copy="没有正在播放的曲目" retryable={false} onRetry={retry} />;
  }

  if (!track || !album || !face) {
    return (
      <div className="lyrics">
        <div className="lyrics__head">
          <div className="lyrics__title">
            <div className="lyrics__cover">
              <Cover id="lyArt" src={undefined} alt="" hue={undefined} seed="" />
            </div>
            <div className="lyrics__id">
              <h3 id="lyTitle">没有正在播放的曲目</h3>
              <p id="lyMeta">曲库加载后选择一首歌查看歌词</p>
            </div>
          </div>
          <span className="chip lyrics__mode" id="lyTransLabel">
            {LYRIC_MODE_LABEL[lymode]}
          </span>
        </div>
        <div className="lyrics__scroller" id="lyScroll" ref={scrollerRef}>
          {stateNode}
          <div className="lyrics__inner" id="lyFull" data-empty="true" />
        </div>
        <p className="lyrics__credit">曲库加载后选择一首歌查看歌词</p>
      </div>
    );
  }

  return (
    <div className="lyrics">
      <div className="lyrics__head">
        <div className="lyrics__title">
          <div className="lyrics__cover">
            {/* 同 Dock：歌词页顶部的封面也可能是「有 URL 但节点宕了」，降级成色相占位而非破图 */}
            <Cover id="lyArt" src={album.art} alt="" hue={album.hue} seed={track.id} />
          </div>
          <div className="lyrics__id">
            <h3 id="lyTitle">{track.title}</h3>
            <p id="lyMeta">
              {track.artist} · {album.name}
            </p>
          </div>
        </div>
        <span className="chip lyrics__mode" id="lyTransLabel">
          {LYRIC_MODE_LABEL[lymode]}
        </span>
      </div>
      <div className="lyrics__scroller" id="lyScroll" ref={scrollerRef}>
        {stateNode}
        <div className="lyrics__inner" id="lyFull" data-empty={hasLines || staticOnly ? 'false' : 'true'}>
          {hasLines
            ? lines.map((line, i) =>
                i === activeLine ? (
                  <ActiveLyricLine key={`${track.id}-${i}`} face={face} lines={lines} lineIndex={i} />
                ) : (
                  <p
                    key={`${track.id}-${i}`}
                    className="ly-line--full"
                    data-i={i}
                    data-state={fullLyricState(i, activeLine)}
                  >
                    <LyricText text={line.text} lymode={lymode} />
                  </p>
                ),
              )
            : /* 纯文本歌词：静态渲染，不喂 lyricIndexAt（全 t=0 会把当前行判到最后一行） */
              blocks.map((text, i) => (
                <p key={`${track.id}-b-${i}`} className="ly-line--full" data-state="static">
                  {text}
                </p>
              ))}
        </div>
      </div>
      <p className="lyrics__credit">
        {remote
          ? staticOnly
            ? '歌词来自音源服务 · 该来源只有纯文本，无法逐行同步'
            : '歌词来自音源服务 · 滚动跟随播放进度'
          : '歌词来自当前曲目 · 滚动跟随播放进度'}
      </p>
    </div>
  );
}
