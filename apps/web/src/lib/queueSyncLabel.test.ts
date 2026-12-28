import { describe, expect, it } from 'vitest';
import { QUEUE_SYNC_RETRYABLE, queueSyncLabelOf } from './queueSyncLabel';

describe('queueSyncLabel', () => {
  it('各相位的人话文案；idle/stopped 不显示', () => {
    expect(queueSyncLabelOf('pulling', '')).toBe('正在同步队列…');
    expect(queueSyncLabelOf('pushing', '')).toBe('正在保存队列…');
    expect(queueSyncLabelOf('pending', '')).toBe('正在保存队列…');
    expect(queueSyncLabelOf('synced', '')).toBe('队列已同步');
    expect(queueSyncLabelOf('offline', '')).toBe('离线 · 队列保存在本机');
    expect(queueSyncLabelOf('rate-limited', '')).toBe('同步被限流 · 稍后重试');
    expect(queueSyncLabelOf('error', '数据库暂时不可用')).toBe('同步失败 · 数据库暂时不可用');
    expect(queueSyncLabelOf('idle', '')).toBe('');
    expect(queueSyncLabelOf('stopped', '')).toBe('');
  });

  it('error 没有原因时兜底「请重试」', () => {
    expect(queueSyncLabelOf('error', '')).toBe('同步失败 · 请重试');
    expect(queueSyncLabelOf('error', '   ')).toBe('同步失败 · 请重试');
  });

  it('可手动重试的相位只有 error/offline/rate-limited', () => {
    expect([...QUEUE_SYNC_RETRYABLE].sort()).toEqual(['error', 'offline', 'rate-limited']);
    for (const phase of ['idle', 'pulling', 'pushing', 'pending', 'synced', 'stopped'] as const) {
      expect(QUEUE_SYNC_RETRYABLE.has(phase)).toBe(false);
    }
  });
});
