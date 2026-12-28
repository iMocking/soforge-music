/**
 * 失败口径的一次性提示（toast 侧），不是 hook：模块级函数 + 会话内去重表。
 *
 * 为什么需要它：后端缺席 / 被限流时，播放器会**静默**回落到本地演示 8 首（`store/playerStore.ts`
 * 的 `loadCatalog` 注释），取流 429 时又只会让 `#soAudio` 永远停在 0:00。两种情况下界面都在
 * 「说谎」——用户看到的列表像真曲库，看到的播放态像能播。演示集冒充真曲库比多一枚提示更糟，
 * 所以这里把失败说清楚，并且**按类别去重**：同一次会话里同一类失败只弹一次，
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

/** 曲库失败的一句话：先说「现在看到的是演示集」，再说失败原因 */
export function catalogNoticeCopy(failure: FailureInfo | null | undefined): string {
  const kind = catalogNoticeKind(failure);
  if (kind === 'rate-limited') {
    const secs = secondsOf(failure?.retryAfterMs);
    return secs
      ? `曲库被限流 · 当前是本地演示集 · ${secs} 秒后可重试`
      : '曲库被限流 · 当前是本地演示集 · 稍后可重试';
  }
  if (kind === 'offline') {
    return '连不上音源服务 · 当前是本地演示集';
  }
  const reason = failure?.copy?.trim();
  return reason ? `曲库装载失败 · 当前是本地演示集 · ${reason}` : '曲库装载失败 · 当前是本地演示集';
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
