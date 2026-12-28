import type { QueueSyncPhase } from '../store/queueSync';

/** 可手动重试的同步状态：离线 / 限流 / 其他失败（拉取或上传失败后自动退避也会重试） */
export const QUEUE_SYNC_RETRYABLE: ReadonlySet<QueueSyncPhase> = new Set([
  'error',
  'offline',
  'rate-limited',
]);

/** 队列同步状态条的人话文案（仅登录后显示；设计稿未覆盖的补充 UI） */
export function queueSyncLabelOf(phase: QueueSyncPhase, error: string): string {
  switch (phase) {
    case 'pulling':
      return '正在同步队列…';
    case 'pushing':
    case 'pending':
      return '正在保存队列…';
    case 'synced':
      return '队列已同步';
    case 'offline':
      return '离线 · 队列保存在本机';
    case 'rate-limited':
      return '同步被限流 · 稍后重试';
    case 'error': {
      const reason = error.trim();
      return `同步失败 · ${reason || '请重试'}`;
    }
    default:
      return '';
  }
}
