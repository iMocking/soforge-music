import { toast } from '../hooks/useToasts';

/**
 * 设计稿占位链接的统一提示（对齐 `design/scripts/auth.js` 的 bindNav 口径）：
 * 文案直接取链接可见文本，例如「服务条款」「《服务条款》」。
 */
export function notifyPlaceholder(label: string): void {
  const text = label.trim() || '该页面';
  toast(`设计稿占位：${text}正文不在本稿范围`, 'info');
}
