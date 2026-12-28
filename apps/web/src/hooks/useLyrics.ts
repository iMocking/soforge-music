/**
 * 歌词取数（真源侧唯一入口）。
 *
 * 为什么单独一个 hook：`LyricsView` 过去只读 `track.lyrics`（本地演示字段），远端曲目那条数组
 * 恒为空 ⇒ 切到真实曲库后歌词页永远显示「暂无歌词」。取数、去重、退避、中断都塞进组件里，
 * 切歌时会漏 abort、失败会被说成「没歌词」，所以在这里一次做对，组件只负责把三态说出来。
 *
 * ## 三种可见状态是硬要求（`LyricsView` 的文案依赖它）
 * - `'miss'`    —— 后端**明确**说这首没词（404 `not_found`，`fetchLyrics` 翻成 `null`），
 *                  或返回的 `syncedLyrics`/`plainLyrics` 都是空。这是一次成功的查询结论。
 * - `'error'`   —— 请求本身失败（离线 / 429 限流 / 5xx / 缺 title）。**绝不**能显示成「没歌词」，
 *                  否则后端没起的时候满屏都是「这首歌没有歌词」。
 * - `'loading'` —— 在飞。
 * 另有 `'local'`（本地演示曲目，直接吃 `track.lyrics`，**不发请求**）与 `'idle'`（没有曲目）。
 *
 * ## 取值与转换
 * 命中后把 `ApiLyrics` 交给 `trackBridge.lyricsOf()`：它只在文本真带 `[mm:ss]` 时出同步行，
 * 纯文本一律走 `blocks` 出口。这里刻意不自己造 `t: 0` 的行——`format.lyricIndexAt` 会把当前行
 * 一路判到最后一行、其余全灰，等于把「没同步」演成「已经唱完」。
 *
 * ## 失败退避
 * `ApiError.retryAfterMs`（429 的 `Retry-After`）优先；离线给一个短探测窗，5xx 给中间值；
 * 400/401/403/405 这类「重试也不会变」的形态不自动重试，只留 `retry()` 给界面。
 * 自动重试最多 `LYRICS_MAX_ATTEMPTS` 次——后端没起时不该在后台一直敲门。
 *
 * ## 生命周期
 * 换曲（计费键变化）→ `AbortController.abort()` 上一发；卸载同样 abort；abort 引发的拒绝
 * 不进 error 分支（jsdom/undici 的 AbortError 会被 `api.request` 包成 `unreachable`，
 * 不挡就会把「我自己取消的请求」显示成「连不上音源服务」）。成功结果按计费键做 LRU 记忆，
 * `'miss'` 带 TTL：后端可能补上词，但也不必为同一首反复敲门。
 *
 * 取数 effect 的依赖是 **原始值指纹**（`lyricsSignatureOf`）而不是 `track` 的对象身份：
 * 上层现造 Track（`useLyrics(find(...))`、测试里每帧新建）时身份一直在变，按身份重跑会变成
 * 「发请求 → setState → 新对象 → 再发」的死循环。本地曲目更简单——它不进 effect，快照在渲染期
 * 纯算出来，结构上就不可能循环。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { LyricLine, Track } from '../data/music';
import { ApiError, fetchLyrics, type LyricsRef } from '../lib/api';
import {
  classifyFailure,
  lyricsOf,
  remoteOf,
  UNKNOWN_ALBUM,
  UNKNOWN_TITLE,
  type FailureInfo,
} from '../lib/trackBridge';

export type LyricsStatus = 'idle' | 'local' | 'loading' | 'ready' | 'miss' | 'error';

export interface LyricsSnapshot {
  status: LyricsStatus;
  /** 可同步行（有时间戳）。空数组时看 `blocks` */
  lines: LyricLine[];
  /** 不可同步的正文行：有它就不该说「暂无歌词」 */
  blocks: string[];
  /** 拿到的是否为可同步歌词 */
  synced: boolean;
  /** `status === 'error'` 时的可判定形态（离线 / 限流 / 5xx / 参数不全） */
  failure: FailureInfo | null;
  /** 自动重试的最早时刻（`Date.now()` 口径）；0 = 不再自动重试 */
  retryAt: number;
  /** 本轮发过几个请求（含自动重试），用于「已重试 n 次」这类文案 */
  attempts: number;
}

export interface UseLyricsResult extends LyricsSnapshot {
  /** 这一首的计费键（远端 `source:id`，本地裸 id，无曲目空串） */
  key: string;
  /** 手动重试：清掉本首的缓存并重新发一次 */
  retry: () => void;
}

/* ==========================================================================
   常量与缓存
   ========================================================================== */

/** 一轮取数最多发几个请求（含自动重试）：后端没起时别在后台一直敲门 */
export const LYRICS_MAX_ATTEMPTS = 3;
/** 离线后的重试窗：够短（后端起来就能看见），也够长（不会变成轮询） */
export const LYRICS_OFFLINE_RETRY_MS = 5_000;
/** 5xx / 未知失败的重试窗 */
export const LYRICS_SERVER_RETRY_MS = 10_000;
/** 服务端 Retry-After 的夹紧区间：尊重它，但别让它把定时器挂到天上去 */
export const LYRICS_RETRY_MIN_MS = 1_000;
export const LYRICS_RETRY_MAX_MS = 60_000;
/** `'miss'` 的记忆时长：后端可能补上词，过期后再问一次 */
export const LYRICS_MISS_TTL_MS = 60_000;
/** 结果缓存条数上限（LRU）：切歌来回不该反复打接口 */
export const LYRICS_CACHE_MAX = 64;

interface CacheEntry {
  status: 'ready' | 'miss';
  lines: LyricLine[];
  blocks: string[];
  synced: boolean;
  at: number;
}

const cache = new Map<string, CacheEntry>();

export function clearLyricsCache(): void {
  cache.clear();
}

export function lyricsCacheSize(): number {
  return cache.size;
}

function readCache(key: string, now: number): CacheEntry | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.status === 'miss' && now - hit.at > LYRICS_MISS_TTL_MS) {
    cache.delete(key);
    return null;
  }
  /* 命中即最近使用：Map 的插入序就是 LRU 顺序 */
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function writeCache(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > LYRICS_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/* ==========================================================================
   判定：这一首要不要发请求、发什么、失败之后等多久
   ========================================================================== */

const REMOTE_KEY_SEP = ':';

/** 远端身份：桥接层产出的 id 恒为 `source:id`；本地演示曲目是裸 `t1..t8` */
export function isRemoteTrackKey(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  const at = id.indexOf(REMOTE_KEY_SEP);
  return at > 0 && at < id.length - 1;
}

/** 这一首要不要走后端取词；本地演示曲目与形状不对的 id 一律回 null（不发必然 400 的请求） */
export function lyricsRefOf(track: Track | null | undefined): LyricsRef | null {
  if (!track) return null;
  const meta = remoteOf(track);
  const at = track.id.indexOf(REMOTE_KEY_SEP);
  const shaped = isRemoteTrackKey(track.id);
  if (!meta && !shaped) return null;
  const source = clean(meta?.api?.source) || (shaped ? track.id.slice(0, at) : '');
  const id = clean(meta?.api?.id) || (shaped ? track.id.slice(at + 1) : '');
  if (!source || !id) return null;
  return {
    source,
    id,
    title: clean(track.title),
    artist: clean(track.artist),
    /* 专辑名是桥接层的占位值时别把它当线索发出去，会让上游拿「未知专辑」去匹配 */
    ...(isPlaceholderAlbum(track.album) ? {} : { album: track.album }),
    duration: track.dur,
  };
}

export function isPlaceholderTitle(title: unknown): boolean {
  const value = clean(title);
  return !value || value === UNKNOWN_TITLE;
}

function isPlaceholderAlbum(album: unknown): boolean {
  const value = clean(album);
  return !value || value === UNKNOWN_ALBUM;
}

/**
 * 失败之后该不该自动再来一次，以及等多久。
 * 返回 null = 不自动重试（重试也改变不了结果），界面上只剩手动 `retry()`。
 */
export function lyricsRetryDelayMs(failure: FailureInfo): number | null {
  if (failure.rateLimited) {
    const raw = failure.retryAfterMs;
    const ms = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : LYRICS_RETRY_MAX_MS;
    return clampMs(ms);
  }
  if (failure.kind === 'offline') return LYRICS_OFFLINE_RETRY_MS;
  if (failure.kind === 'server' || failure.kind === 'dependency' || failure.kind === 'unknown') {
    return LYRICS_SERVER_RETRY_MS;
  }
  /* bad-request / unauthorized / forbidden / unsupported / proxy-config / not-found：再问一遍也一样 */
  return null;
}

function clampMs(ms: number): number {
  return Math.min(LYRICS_RETRY_MAX_MS, Math.max(LYRICS_RETRY_MIN_MS, Math.round(ms)));
}

/** abort 造成的拒绝不能被当成「请求失败」：认 DOMException 与常见 message/name 形状 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const bag = err as { name?: unknown; message?: unknown };
  if (bag.name === 'AbortError') return true;
  return typeof bag.message === 'string' && /aborted|abort\(\)/i.test(bag.message);
}

/**
 * 取数身份的指纹：全是原始值。
 *
 * effect 只认这个串，**不认 `track` 的对象身份**。上层很容易写出
 * `useLyrics(trackOf(id))` 这种每帧现造 Track 的调用（组件里 map 出来的、测试里现拼的都算）；
 * 按对象身份跑 effect 就会「setState → 新对象 → 重发 → setState」无限循环，
 * 每圈还多一个 AbortController 与在飞请求——实测几分钟就能把 node 堆吃满。
 */
export function lyricsSignatureOf(ref: LyricsRef): string {
  return JSON.stringify([ref.source, ref.id, ref.title, ref.artist ?? '', ref.album ?? '', ref.duration]);
}

/* ==========================================================================
   快照工厂
   ========================================================================== */

const IDLE: LyricsSnapshot = {
  status: 'idle',
  lines: [],
  blocks: [],
  synced: false,
  failure: null,
  retryAt: 0,
  attempts: 0,
};

const LOADING: LyricsSnapshot = {
  status: 'loading',
  lines: [],
  blocks: [],
  synced: false,
  failure: null,
  retryAt: 0,
  attempts: 0,
};

/** 本地演示曲目（或上层自造、没有远端身份的 Track）：不发请求，直接吃 `track.lyrics` */
function localSnapshotOf(track: Track | null | undefined): LyricsSnapshot {
  const lines = Array.isArray(track?.lyrics) ? (track as Track).lyrics : [];
  return {
    status: 'local',
    lines,
    blocks: [],
    synced: lines.length > 0,
    failure: null,
    retryAt: 0,
    attempts: 0,
  };
}

function readySnapshotOf(
  entry: Pick<CacheEntry, 'lines' | 'blocks' | 'synced'>,
  attempts: number,
): LyricsSnapshot {
  const hasContent = entry.lines.length > 0 || entry.blocks.length > 0;
  return {
    status: hasContent ? 'ready' : 'miss',
    lines: entry.lines,
    blocks: entry.blocks,
    synced: entry.synced,
    failure: null,
    retryAt: 0,
    attempts,
  };
}

function errorSnapshotOf(failure: FailureInfo, attempts: number, delay: number | null): LyricsSnapshot {
  return {
    status: 'error',
    lines: [],
    blocks: [],
    synced: false,
    failure,
    retryAt: delay === null ? 0 : Date.now() + delay,
    attempts,
  };
}

/* ==========================================================================
   hook
   ========================================================================== */

export function useLyrics(track: Track | null | undefined): UseLyricsResult {
  const ref = useMemo(() => lyricsRefOf(track), [track]);
  /** 计费/缓存键：远端 `source:id`，本地裸 id，无曲目空串 */
  const key = track?.id ?? '';
  /** 取数身份指纹（原始值拼的串）：本地曲目为空串，它也压根不进 effect */
  const signature = ref ? lyricsSignatureOf(ref) : '';
  /** 手动重试轮次：每 +1 就把这一首的取数从头再来一遍（attempt 计数也随之归零） */
  const [round, setRound] = useState(0);
  /** 最近一次取数结果 + 它属于哪个指纹。指纹一变就当它不存在，上一首的词不会串到这一首 */
  const [fetched, setFetched] = useState<{ sig: string; snap: LyricsSnapshot } | null>(null);

  /**
   * 依赖表只放 `key`/`signature`/`round` 三个原始值，effect 里要用的 `track` 从盒子里拿。
   * 盒子 effect 声明在取数 effect 之前 ⇒ 同一批提交里它先跑，取数时读到的一定是本轮最新的 track。
   */
  const holder = useRef({ track, ref });
  useEffect(() => {
    holder.current = { track, ref };
  });

  useEffect(() => {
    const liveTrack = holder.current.track;
    const liveRef = holder.current.ref;
    /* 本地演示曲目（或没有曲目）不走这里：一次请求都不该发，`fetchLyrics` 缺 source/id 会打回 400 */
    if (!liveTrack || !liveRef) return;

    const publish = (snap: LyricsSnapshot) => setFetched({ sig: signature, snap });

    const cached = readCache(key, Date.now());
    if (cached) {
      publish(readySnapshotOf(cached, 0));
      return;
    }

    if (isPlaceholderTitle(liveRef.title)) {
      /* 后端 handlers_music.go 对缺 title 一律 400：这里连发都不发，形态与 api.ts 保持一致 */
      const failure = classifyFailure(new ApiError(400, 'bad_request', '歌词检索需要 title'));
      publish(errorSnapshotOf(failure, 0, null));
      return;
    }

    const ac = new AbortController();
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const send = (attempt: number) => {
      publish({ ...LOADING, attempts: attempt });
      fetchLyrics(liveRef, { signal: ac.signal }).then(
        (data) => {
          if (!alive || ac.signal.aborted) return;
          const result = lyricsOf(data);
          const next = readySnapshotOf(result, attempt);
          const entry: CacheEntry = {
            status: next.status === 'ready' ? 'ready' : 'miss',
            lines: result.lines,
            blocks: result.blocks,
            synced: result.synced,
            at: Date.now(),
          };
          writeCache(key, entry);
          publish(next);
        },
        (err: unknown) => {
          if (!alive || ac.signal.aborted || isAbortError(err)) return;
          const failure = classifyFailure(err);
          const delay = lyricsRetryDelayMs(failure);
          const willRetry = attempt < LYRICS_MAX_ATTEMPTS && delay !== null;
          publish(errorSnapshotOf(failure, attempt, willRetry ? delay : null));
          if (willRetry && delay !== null) {
            timer = setTimeout(() => {
              timer = null;
              if (alive) send(attempt + 1);
            }, delay);
          }
        },
      );
    };

    send(1);

    return () => {
      alive = false;
      if (timer !== null) clearTimeout(timer);
      ac.abort();
    };
    /* `round` 只是重试扳机：它变化时 key 一定还在，effect 重跑就是「同一首再来一轮」 */
  }, [key, signature, round]);

  /* 三选一：没曲目 → idle；本地曲目 → 直接吃 track.lyrics（纯计算，不进 effect 也就不会循环）；
     远端 → 本轮指纹的结果，还没有就是「在飞」 */
  const snap: LyricsSnapshot = !track
    ? IDLE
    : !ref
      ? localSnapshotOf(track)
      : fetched && fetched.sig === signature
        ? fetched.snap
        : LOADING;

  const retry = useMemo(
    () => () => {
      cache.delete(key);
      setRound((n) => n + 1);
    },
    [key],
  );

  return { ...snap, key, retry };
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
