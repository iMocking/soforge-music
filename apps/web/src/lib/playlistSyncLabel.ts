import type { PlaylistSyncPhase } from '../store/playlistSync';

/** 可手动重试的同步状态：离线 / 限流 / 其他失败（拉取或上传失败后自动退避也会重试） */
export const PLAYLIST_SYNC_RETRYABLE: ReadonlySet<PlaylistSyncPhase> = new Set([
  'error',
  'offline',
  'rate-limited',
]);

/** 歌单同步状态条的人话文案（仅登录后显示；设计稿未覆盖的补充 UI） */
export function playlistSyncLabelOf(phase: PlaylistSyncPhase, error: string): string {
  switch (phase) {
    case 'pulling':
      return '正在同步歌单…';
    case 'pushing':
    case 'pending':
      return '正在保存歌单…';
    case 'synced':
      return '歌单已同步';
    case 'offline':
      return '离线 · 歌单保存在本机';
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
