/* 表格引擎：design/console/scripts/console.js:178-204 的 rows()/pageCount()/pageRows()。
   筛选与排序都是本次抓回结果的本地行为（admin/tracks 没有 offset / 筛选，见 G-2），
   界面文案已经写明「本地切片」，这里不改变语义。 */

import type { Track } from '../data/fixtures';
import type { DataState, SortKey } from '../store/console';

export interface Filters {
  source: string;
  state: DataState;
  loss: string;
}

export const DEFAULT_FILTERS: Filters = { source: 'all', state: 'in', loss: 'all' };

export function filterSortTracks(
  tracks: Track[],
  q: string,
  f: Filters,
  sort: { k: SortKey; d: number },
): Track[] {
  const needle = q.toLowerCase();
  return tracks
    .filter((t) => {
      if (f.source !== 'all' && t.source !== f.source) return false;
      if (f.state === 'in' && !t.objectKey) return false;
      if (f.state === 'out' && t.objectKey) return false;
      if (f.loss === 'yes' && !t.lossless) return false;
      if (f.loss === 'no' && t.lossless) return false;
      if (q) {
        if ((t.title + t.artist + t.album + t.externalId + t.objectKey).toLowerCase().indexOf(needle) < 0) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const x = a[sort.k] as string | number | null;
      const y = b[sort.k] as string | number | null;
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      if (typeof x === 'string') return sort.d * x.localeCompare(String(y), 'zh-CN');
      return sort.d * (Number(x) - Number(y));
    });
}

export function pageCount(n: number, pageSize: number): number {
  return Math.max(1, Math.ceil(n / pageSize));
}

/** 原稿在这里顺手把越界的 live.page 改回 1；React 渲染期不写状态，等价地夹一次。 */
export function clampPage(page: number, total: number, pageSize: number): number {
  return page > pageCount(total, pageSize) ? 1 : page;
}

export function sliceRows(all: Track[], page: number, pageSize: number): Track[] {
  return all.slice((page - 1) * pageSize, page * pageSize);
}

export interface Column {
  k: string;
  t: string;
  w?: string;
  n?: boolean;
  sort?: boolean;
}

/** 列定义照抄 console.js:205-216（含空串 w 与不排序的三列）。 */
export const COLS: Column[] = [
  { k: 'title', t: '曲目', w: '', sort: true },
  { k: 'album', t: '专辑 / 歌手', sort: true },
  { k: 'source', t: '源', sort: true },
  { k: 'externalId', t: '远端 ID' },
  { k: 'objectKey', t: '入库状态', sort: false },
  { k: 'duration', t: '时长', n: true, sort: true },
  { k: 'bitrateKbps', t: '规格', sort: true },
  { k: 'sizeMB', t: '体积', n: true, sort: true },
  { k: 'playCount', t: '播放', n: true, sort: true },
  { k: 'ingestedAt', t: '入库于', sort: true },
];
