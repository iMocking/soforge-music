import { useCallback, useEffect, useRef } from 'react';
import type { Track } from '../data/music';
import { onTrackAudioReady, type TrackEnvelope } from '../lib/audioAssets';
import { AUDIO_ELEMENT_ID, audioEngine } from '../lib/audioEngine';
import { remoteOf } from '../lib/trackBridge';
import { currentTrackOf, playDurationOf, usePlayerStore } from '../store/playerStore';
import { usePlaylistStore, type PlayReason } from '../store/playlistStore';

/**
 * 播放时钟：由真实 <audio> 元素驱动。
 *
 * 挂载点是根布局 App.tsx，全站唯一：它把元素事件、装载契约和 rAF 都接在 #soAudio 上，
 * 放在页面组件里就等于「离开这个页面 = 停止声音」。播放器页现在只读 store 画界面。
 *
 * 数据流（每帧一次，全程不 setState 累加）：
 *   audioEngine.getCurrentTime() → store.setTime()  → 进度/歌词/时间文本
 *   audioEngine.getDuration()    → store.setRealDur() → 进度比例 / -剩余 / aria-valuemax
 *   element 'ended'              → store.next(true)  → 复用 computeNext 的循环与随机语义
 *   element 'error'              → onStreamError(code, key) → 一次性说明「取流失败」，不参与记账
 *   onTrackAudioReady(id)        → loadTrack(id, src, envelope) → 换曲装载（资产晚到则补装）
 *   store.seekNonce              → engine.seek()      → 拖拽节流写入 currentTime
 *   store.replayNonce            → engine.seek(0)+play() → 单曲循环原地重播（同一首不重载）
 *
 * `advance(dt)` 只在引擎报 `unsupported`（音源资产没到位，例如 jsdom）时启用，作为兜底时钟——
 * 此时界面仍会走；真音源一到就切回 `currentTime`。没有当前曲目时时钟如实停住，不记账不起播。
 *
 * ## 播放计数（常听榜的唯一来源）
 * 本 hook 是「这一首到底算听了几次」的**唯一记账点**：只有它同时看得见装载、曲尾、原地重播、
 * 拖拽与暂停恢复。落点与 `store/playlistStore.ts` 的判定表一一对应：
 *
 * | 这里发生了什么            | reason   | 该不该计数 | 落点 |
 * |---------------------------|----------|------------|------|
 * | 装载 / 换曲（epoch 变化） | `start`  | 计         | 装载 effect |
 * | 单曲循环整圈重播          | `loop`   | **计**     | replayNonce effect |
 * | 暂停后恢复（有播放头）    | `resume` | 不计       | 播放 effect |
 * | 从 0 起播（听完再来一遍） | `start`  | 计（闸门说了算） | 播放 effect |
 * | 拖拽 / 上一首回到开头     | `seek`   | 不计       | seekNonce effect |
 * | rAF 心跳                  | `tick`   | 不计       | rAF 循环（≥PLAY_TICK_MS 才发） |
 *
 * 传错 reason 的代价是「退化成 5s 硬闸兜底」：常听榜会把「暂停一晚又继续」算成一次，
 * 或者把整圈重播吞掉。所以 reason 一律显式写，不依赖 playlistStore 的默认值。
 *
 * `durationMs` 的**单位是毫秒**，而 `playDurationOf()` 回的是**秒**——写错就等于门槛被放大 1000 倍，
 * 整圈判定永远不成立，`loop` 与「同一首从头重开」全被判成 partial-spin，常听榜直接躺平。
 */

/** 心跳节流：与 playlistStore 的去重硬闸同量级。每帧 registerPlay 只会白白写存档 */
export const PLAY_TICK_MS = 5_000;
/** 播放头小于这个值就按「从头起播」记账（听完一遍再按播放键 = 新的收听），否则算恢复 */
export const RESUME_AS_FRESH_BELOW_SEC = 1;

/** 计费用的曲目键：远端用 `source:id`，非远端曲目用裸 id（无冒号 key 照样记收听，只是收藏不出队） */
export function playKeyOf(track: Track | undefined | null): string {
  if (!track) return '';
  return remoteOf(track)?.key ?? track.id;
}

/** 当前曲目的计费键与总时长（毫秒）——无曲目时返回空键，notePlay 直接跳过 */
function playTargetOf(): { key: string; durationMs: number } {
  const state = usePlayerStore.getState();
  const track = currentTrackOf(state);
  const seconds = playDurationOf(state);
  const durationMs = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;
  return { key: playKeyOf(track), durationMs };
}

/** 播放计数的唯一出口：任何失败（存档被隐私模式挡掉等）都不该影响出声 */
function notePlay(reason: PlayReason) {
  try {
    const { key, durationMs } = playTargetOf();
    if (!key) return;
    usePlaylistStore.getState().registerPlay(key, Date.now(), { reason, durationMs });
  } catch {
    /* 计数是旁路：它崩了也不能把播放器带崩 */
  }
}

export interface PlayerClockOptions {
  /** 浏览器拦截自动播放时的一次性提示 */
  onAutoplayBlocked?: () => void;
  /**
   * 音频元素报错（取流失败）时的一次性说明：`mediaErrCode` 是 `MediaError.code`（0 表示元素没给出）。
   * **这里拿不到 HTTP 头**：`<audio>` 的 error 事件只有 MediaError，没有状态码也没有 `Retry-After`，
   * 所以文案只说失败，不许编秒数（真被 429 挡下时用户看到的就是「取流失败」）。
   * `trackKey` 是计费口径那把 `source:id`，宿主用它做「同一首同一类错误只说一次」。
   */
  onStreamError?: (mediaErrCode: number, trackKey: string) => void;
}

export function usePlayerClock(options: PlayerClockOptions = {}) {
  const playing = usePlayerStore((s) => s.playing);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const trackEpoch = usePlayerStore((s) => s.trackEpoch);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const replayNonce = usePlayerStore((s) => s.replayNonce);

  const onBlockedRef = useRef(options.onAutoplayBlocked);
  const onStreamErrorRef = useRef(options.onStreamError);
  const notifiedRef = useRef(false);

  /* 只更新引用，避免回调身份变化把传输 effect 重跑 */
  useEffect(() => {
    onBlockedRef.current = options.onAutoplayBlocked;
    onStreamErrorRef.current = options.onStreamError;
  }, [options.onAutoplayBlocked, options.onStreamError]);

  /** 播不出去（autoplay 策略）→ 诚实回到暂停 + 一次性提示，绝不显示「正在播放」却无声 */
  const reportBlocked = useCallback(() => {
    const store = usePlayerStore.getState();
    if (store.playing) store.setPlaying(false);
    if (!notifiedRef.current) {
      notifiedRef.current = true;
      onBlockedRef.current?.();
    }
  }, []);

  const attemptPlay = useCallback(() => {
    void audioEngine.play().then((state) => {
      if (state === 'blocked' || state === 'suspended') {
        audioEngine.pause();
        reportBlocked();
      }
    });
  }, [reportBlocked]);

  /* ---------- 元素绑定与媒体事件 ---------- */
  useEffect(() => {
    const node = document.getElementById(AUDIO_ELEMENT_ID) as HTMLAudioElement | null;
    audioEngine.attach(node);

    const syncDuration = () => {
      const d = audioEngine.getDuration();
      usePlayerStore.getState().setRealDur(d);
    };

    const onEnded = () => {
      /* 换曲由 trackEpoch 的装载 effect 起播（记 `start`）；同一首原地重来由 store.replayNonce
         交回，那里记 `loop`——两条路径各自只记账一次，不在这里重复调用。 */
      usePlayerStore.getState().next(true);
    };
    const onLoadedMetadata = () => {
      syncDuration();
      audioEngine.flushSeek();
    };
    const onDurationChange = () => syncDuration();
    const onError = () => {
      /* 音源加载失败：时长口径回落 track.dur，动画继续，不抛错 */
      usePlayerStore.getState().setRealDur(0);
      /* 但「不抛错」不等于「不吭声」：取流 429 之后元素只停在 0:00，得给用户一句解释。
         这里只读 MediaError——`<audio>` 的 error 事件里没有状态码也没有 Retry-After，
         秒数（Retry-After）这条路径根本拿不到，所以文案也不带秒数。
         报错不是收听理由：记账链路一律不参与，
         start/loop/resume/seek/tick 五类理由各自守在自己的 effect 里，多记一次播放数就翻车。 */
      const code = node?.error?.code ?? 0;
      onStreamErrorRef.current?.(code, playKeyOf(currentTrackOf(usePlayerStore.getState())));
    };
    const onPause = () => {
      const store = usePlayerStore.getState();
      if (store.playing && !node?.ended) store.setPlaying(false);
    };
    const onPlay = () => {
      if (!usePlayerStore.getState().playing) usePlayerStore.getState().setPlaying(true);
    };

    if (node) {
      node.addEventListener('ended', onEnded);
      node.addEventListener('loadedmetadata', onLoadedMetadata);
      node.addEventListener('durationchange', onDurationChange);
      node.addEventListener('error', onError);
      node.addEventListener('pause', onPause);
      node.addEventListener('play', onPlay);
      syncDuration();
    }

    return () => {
      if (node) {
        node.removeEventListener('ended', onEnded);
        node.removeEventListener('loadedmetadata', onLoadedMetadata);
        node.removeEventListener('durationchange', onDurationChange);
        node.removeEventListener('error', onError);
        node.removeEventListener('pause', onPause);
        node.removeEventListener('play', onPlay);
      }
      /*
       * 卸载只摘监听，绝不停播，也**绝不关闭播放会话**：StrictMode 下挂载 → 卸载 → 再挂载
       * 是常态，这里一关会话，同一首的第二次 `start` 就会被判成 new-track 而重复计数。
       * 会话的收口交给「换 key 即新会话」这条自然规律。
       */
    };
  }, []);

  /* ---------- 装载契约：loadTrack(id, src, envelope) / primeTrack(id, durationSec) ---------- */

  /**
   * 时长口径先落地：元素还报不出时长（元数据未到 / jsdom）时用包络的 dur 顶住进度比例与
   * 「-剩余」；`loadedmetadata` 一到，`syncDuration()` 就用元素报出的真时长覆盖它。
   */
  const primeTrack = useCallback((id: string, durationSec: number) => {
    const store = usePlayerStore.getState();
    if (currentTrackOf(store)?.id !== id) return;
    const d = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    if (d <= 0) return;
    if (audioEngine.getDuration() > 0) return;
    store.setRealDur(d);
  }, []);

  /** 装载一条曲目：引擎拿 src，store 拿 envelope 的时长口径 */
  const loadTrack = useCallback(
    (id: string, src: string, envelope?: TrackEnvelope) => {
      audioEngine.loadTrack(id, src);
      primeTrack(id, envelope?.dur ?? 0);
    },
    [primeTrack],
  );

  /* ---------- 换曲：trackEpoch 变化即装载新 src 并从头播 ---------- */
  useEffect(() => {
    const track = currentTrackOf(usePlayerStore.getState());
    usePlayerStore.getState().setRealDur(0);
    if (!track) {
      audioEngine.pause();
      return;
    }
    /* 新的收听意图在此刻诞生：装载即记账（时长此刻只有 track.dur，够用——它决定的是整圈门槛） */
    notePlay('start');
    /* 先按「可能没有音源」装载：音源缺席时引擎报 unsupported，rAF 继续用 advance(dt) 兜底 */
    audioEngine.loadTrack(track.id);
    /* 引擎刚被标成 unsupported，说明兜底时钟正在跑，稍后补装时要接上已走过的时间 */
    const needsHandoff = audioEngine.getState() === 'unsupported';
    const off = onTrackAudioReady(track.id, (src, envelope) => {
      loadTrack(track.id, src, envelope);
      const store = usePlayerStore.getState();
      if (needsHandoff && store.time > 0) audioEngine.seek(store.time, true);
      if (store.playing) attemptPlay();
    });
    return off;
  }, [trackEpoch, attemptPlay, loadTrack]);

  /* ---------- 单曲循环原地重播：身份没变，装载 effect 不会重跑，这里自己把元素推回去 ---------- */
  /**
   * 曲尾 `ended` 会把 <audio> 原生暂停（`paused=true`），而 repeat one 下 store 只有
   * time 归 0、`trackEpoch` 不动 ⇒ 没人再 play 一次，于是界面显示在播却一点声音都没有。
   * 先立即写回 0（`immediate`，绕开拖拽节流，否则元素还停在曲尾会马上再 ended 一次），
   * 再请求起播；store 若已判成暂停（repeat off 到队尾）就只归零不起播，绝不擅自出声。
   */
  useEffect(() => {
    if (replayNonce === 0) return;
    /* 又完整听完一圈：这是**要计数**的一次收听，且与有没有真音源无关，先记账再推元素 */
    notePlay('loop');
    /* 兜底时钟（音源缺席）没有元素可推：进度已由 advance() 归零，别去写一个没 src 的元素 */
    if (audioEngine.getState() === 'unsupported') return;
    audioEngine.seek(0, true);
    if (usePlayerStore.getState().playing) attemptPlay();
  }, [replayNonce, attemptPlay]);

  /* ---------- 播放 / 暂停 ---------- */
  useEffect(() => {
    if (playing && currentTrackOf(usePlayerStore.getState())) {
      /* 播放头还在曲子开头 ⇒ 这是一次从头开始的收听；否则只是同一次收听的延续，不该计数 */
      notePlay(usePlayerStore.getState().time < RESUME_AS_FRESH_BELOW_SEC ? 'start' : 'resume');
      attemptPlay();
    } else {
      audioEngine.pause();
    }
  }, [playing, attemptPlay]);

  /* ---------- seek：store 时间写入元素（内部节流，元数据未到则排队） ---------- */
  useEffect(() => {
    if (!currentTrackOf(usePlayerStore.getState())) return;
    /* 位置变化不是新的收听（回退重听最容易重复计数），只把会话的 lastSeenAt 往前推 */
    notePlay('seek');
    audioEngine.seek(usePlayerStore.getState().time);
  }, [seekNonce]);

  /* ---------- 音量 / 静音：以元素为唯一真源 ---------- */
  useEffect(() => {
    audioEngine.setVolume(volume / 100);
    audioEngine.setMuted(muted || volume === 0);
  }, [volume, muted]);

  /* ---------- rAF：读真实 currentTime，而不是累加 dt ---------- */
  useEffect(() => {
    if (!playing || !currentTrackOf(usePlayerStore.getState())) return;
    let raf = 0;
    let last: number | null = null;
    /* 心跳只在状态跃迁之外补一句「还在这首上」：每帧 registerPlay 等于每帧写一次存档。
       用 rAF 的时间戳而不是 Date.now() 做节流——同一次循环里单调递增，测试也能按帧推进它。 */
    let tickTs: number | null = null;
    const loop = (ts: number) => {
      if (last === null) last = ts;
      const dt = Math.min(0.25, Math.max(0, (ts - last) / 1000));
      last = ts;
      const store = usePlayerStore.getState();
      if (audioEngine.getState() === 'unsupported') {
        /* 兜底：没有真实音频可用（无资产 / 无 AudioContext，如 jsdom）时保持设计稿行为 */
        store.advance(dt);
      } else {
        store.setTime(audioEngine.getCurrentTime());
        const d = audioEngine.getDuration();
        if (d > 0) store.setRealDur(d);
      }
      if (tickTs === null) tickTs = ts;
      else if (ts - tickTs >= PLAY_TICK_MS) {
        tickTs = ts;
        notePlay('tick');
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
}
