/**
 * 失败口径的一次性提示（toast 侧），不是 hook：模块级函数 + 会话内去重表。
 *
 * 为什么需要它：后端缺席 / 被限流时，播放器的曲库保持为空（不再回落到任何本地演示数据，
 * `store/playerStore.ts` 的 `loadCatalog` 注释），取流 429 时又只会让 `#soAudio` 永远停在 0:00。
 * 两种情况下界面都需要把失败说清楚，并且**按类别去重**：同一次会话里同一类失败只弹一次，
 * 不在每次 store 写入、每次重渲染、每次重试失败时重复轰炸。
 *
 * 文案口径：短句、「·」分隔、只说确实知道的事。
 * 限流的秒数只吃 `ApiError.retryAfterMs`（后端 `Retry-After` 换算而来）；
 * 音频元素报错时**拿不到任何 HTTP 头**，所以那条文案绝不编造秒数。
 */

import { toast } from './useToasts';
import type { FailureInfo } from '../lib/trackBridge';

/** 提示收敛成三类：限流（带秒数）／后端未连通／其他失败 */
export type NoticeKind = 'rate-limited' | 'offline' | 'other';

/** 会话内已弹过的键：`catalog:<kind>` 或 `stream:<曲目键>:<MediaError.code>` */
const shown = new Set<string>();

/** 仅供测试复位；界面代码不该清别人的去重记录 */
export function resetFailureNotices(): void {
  shown.clear();
}

/** 已弹过哪些（测试与调试用，界面上没有消费方） */
export function shownFailureNotices(): string[] {
  return [...shown];
}

/** 占一格算一次：同键第二次调用什么都不做 */
function claim(key: string): boolean {
  if (shown.has(key)) return false;
  shown.add(key);
  return true;
}

function secondsOf(retryAfterMs: number | null | undefined): number | null {
  if (typeof retryAfterMs !== 'number' || !Number.isFinite(retryAfterMs) || retryAfterMs < 0) return null;
  return Math.max(1, Math.ceil(retryAfterMs / 1000));
}

export function catalogNoticeKind(failure: FailureInfo | null | undefined): NoticeKind {
  if (failure?.rateLimited) return 'rate-limited';
  if (failure?.offline) return 'offline';
  return 'other';
}

/** 曲库失败的一句话：说明失败类别与重试提示，不再声称有本地演示集兜底 */
export function catalogNoticeCopy(failure: FailureInfo | null | undefined): string {
  const kind = catalogNoticeKind(failure);
  if (kind === 'rate-limited') {
    const secs = secondsOf(failure?.retryAfterMs);
    return secs
      ? `曲库被限流 · ${secs} 秒后可重试`
      : '曲库被限流 · 稍后可重试';
  }
  if (kind === 'offline') {
    return '连不上音源服务 · 曲库暂未加载';
  }
  const reason = failure?.copy?.trim();
  return reason ? `曲库装载失败 · ${reason}` : '曲库装载失败';
}

/**
 * 曲库取不到 → 一次性提示。返回是否真的弹了（便于测试断言「第二次不弹」）。
 * 成功路径绝不该调用它，成功不需要解释。
 */
export function notifyCatalogFailure(failure: FailureInfo | null | undefined): boolean {
  const kind = catalogNoticeKind(failure);
  if (!claim(`catalog:${kind}`)) return false;
  toast(catalogNoticeCopy(failure), 'disc');
  return true;
}

/** 播放队列同步失败（拉取/上传）的一次性说明：本机队列始终保留，失败只影响账号同步 */
export function queueSyncNoticeCopy(input: {
  kind: 'rate-limited' | 'offline' | 'other';
  message?: string;
  retryAfterMs?: number | null;
}): string {
  if (input.kind === 'rate-limited') {
    const secs = secondsOf(input.retryAfterMs);
    return secs
      ? `播放队列同步被限流 · ${secs} 秒后可重试 · 队列仍保存在本机`
      : '播放队列同步被限流 · 稍后可重试 · 队列仍保存在本机';
  }
  if (input.kind === 'offline') return '播放队列同步失败 · 连不上音源服务 · 队列仍保存在本机';
  const reason = input.message?.trim();
  return reason
    ? `播放队列同步失败 · ${reason} · 队列仍保存在本机`
    : '播放队列同步失败 · 队列仍保存在本机';
}

export function notifyQueueSyncFailure(input: {
  kind: 'rate-limited' | 'offline' | 'other';
  message?: string;
  retryAfterMs?: number | null;
}): boolean {
  if (!claim(`queue:${input.kind}`)) return false;
  toast(queueSyncNoticeCopy(input), 'queue');
  return true;
}

/** 歌单同步失败（拉取/上传）的一次性说明：本机歌单始终保留，失败只影响账号同步 */
export function playlistSyncNoticeCopy(input: {
  kind: 'rate-limited' | 'offline' | 'other';
  message?: string;
  retryAfterMs?: number | null;
}): string {
  if (input.kind === 'rate-limited') {
    const secs = secondsOf(input.retryAfterMs);
    return secs
      ? `歌单同步被限流 · ${secs} 秒后可重试 · 歌单仍保存在本机`
      : '歌单同步被限流 · 稍后可重试 · 歌单仍保存在本机';
  }
  if (input.kind === 'offline') return '歌单同步失败 · 连不上音源服务 · 歌单仍保存在本机';
  const reason = input.message?.trim();
  return reason ? `歌单同步失败 · ${reason} · 歌单仍保存在本机` : '歌单同步失败 · 歌单仍保存在本机';
}

export function notifyPlaylistSyncFailure(input: {
  kind: 'rate-limited' | 'offline' | 'other';
  message?: string;
  retryAfterMs?: number | null;
}): boolean {
  if (!claim(`playlist:${input.kind}`)) return false;
  toast(playlistSyncNoticeCopy(input), 'list');
  return true;
}

/** MediaError.code 的人话版（1 中止 / 2 网络 / 3 解码 / 4 源不可用） */
const MEDIA_ERR_COPY: Record<number, string> = {
  1: '取流被中断',
  2: '取流网络异常',
  3: '音频解码失败',
  4: '取流失败',
};

/**
 * 取流失败的文案。`retryAfterMs` 只在调用方**真的**握有响应头时才传：
 * `<audio>` 的 error 事件给不出 HTTP 头，拿不到就只说失败，不许编秒数。
 */
export function streamNoticeCopy(mediaErrCode = 0, retryAfterMs: number | null = null): string {
  const head = MEDIA_ERR_COPY[mediaErrCode] ?? '取流失败';
  const secs = secondsOf(retryAfterMs);
  if (secs) return `${head} · 音源被限流 · ${secs} 秒后可重试`;
  return `${head} · 远端音源不可达或被限流 · 稍后重试或换一首`;
}

/** 同一首 + 同一种媒体错误只弹一次；换一首或换成解码失败都还能再说一遍 */
export function notifyStreamError(input: { key: string; mediaErrCode?: number; retryAfterMs?: number | null }): boolean {
  const code = Number.isFinite(input.mediaErrCode) ? Math.trunc(input.mediaErrCode ?? 0) : 0;
  if (!claim(`stream:${input.key || 'unknown'}:${code}`)) return false;
  toast(streamNoticeCopy(code, input.retryAfterMs ?? null), 'volume');
  return true;
}
