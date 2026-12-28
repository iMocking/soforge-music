import { describe, expect, it } from 'vitest';
import { PLAYLIST_SYNC_RETRYABLE, playlistSyncLabelOf } from './playlistSyncLabel';

describe('playlistSyncLabel', () => {
  it('各相位的人话文案；idle/stopped 不显示', () => {
    expect(playlistSyncLabelOf('pulling', '')).toBe('正在同步歌单…');
    expect(playlistSyncLabelOf('pushing', '')).toBe('正在保存歌单…');
    expect(playlistSyncLabelOf('pending', '')).toBe('正在保存歌单…');
    expect(playlistSyncLabelOf('synced', '')).toBe('歌单已同步');
    expect(playlistSyncLabelOf('offline', '')).toBe('离线 · 歌单保存在本机');
    expect(playlistSyncLabelOf('rate-limited', '')).toBe('同步被限流 · 稍后重试');
    expect(playlistSyncLabelOf('error', '歌单响应不完整')).toBe('同步失败 · 歌单响应不完整');
    expect(playlistSyncLabelOf('idle', '')).toBe('');
    expect(playlistSyncLabelOf('stopped', '')).toBe('');
  });

  it('error 没有原因时兜底「请重试」', () => {
    expect(playlistSyncLabelOf('error', '')).toBe('同步失败 · 请重试');
    expect(playlistSyncLabelOf('error', '   ')).toBe('同步失败 · 请重试');
  });

  it('可手动重试的相位只有 error/offline/rate-limited', () => {
    expect([...PLAYLIST_SYNC_RETRYABLE].sort()).toEqual(['error', 'offline', 'rate-limited']);
    for (const phase of ['idle', 'pulling', 'pushing', 'pending', 'synced', 'stopped'] as const) {
      expect(PLAYLIST_SYNC_RETRYABLE.has(phase)).toBe(false);
    }
  });
});
