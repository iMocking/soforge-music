/* 视图名册：console.js:102-111 的 VIEWS。角标计数改成从状态算，不在名册里读写全局。 */

import { GAPS } from '../data/fixtures';
import type { State, ViewId } from '../store/console';

export interface ViewDef {
  id: ViewId;
  t: string;
  icon: string;
  grp: string;
  count?: (s: State) => number;
}

export const VIEWS: ViewDef[] = [
  { id: 'overview', t: '总览', icon: 'disc', grp: '运营' },
  { id: 'ingest', t: '入库', icon: 'download', grp: '运营' },
  { id: 'library', t: '曲库', icon: 'library', grp: '运营', count: (s) => s.tracks.filter((t) => t.objectKey).length },
  { id: 'sources', t: '音源', icon: 'globe', grp: '配置' },
  { id: 'users', t: '用户与角色', icon: 'user', grp: '配置' },
  { id: 'diag', t: '请求诊断', icon: 'slider', grp: '排障' },
  { id: 'backlog', t: '能力缺口', icon: 'flag', grp: '排障', count: () => GAPS.length },
  { id: 'settings', t: '外观与连接', icon: 'palette', grp: '排障' },
];

export const VIEW_IDS: ViewId[] = VIEWS.map((v) => v.id);

export function viewTitle(id: ViewId): string {
  return VIEWS.filter((v) => v.id === id)[0]?.t || id;
}
