/* CSV / YAML / 剪贴板 / 下载：console.js:1060-1072、1171-1178、1227-1237 的移植。
   列名与原稿一字不差；导出的是「当前筛选后的行」，所以表头也保持同一口径。 */

import { toast } from '../store/toastBus';
import { csvCell } from './format';
import { GAPS, type Provider, type Track } from '../data/fixtures';

const TRACK_HEAD = 'title,artist,album,source,externalId,objectKey,durationSec,bitrateKbps,lossless,playCount,ingestedAt';
const GAP_HEAD = 'id,priority,area,title,evidence,suggested';

export function tracksCsv(rows: Track[]): string {
  return [TRACK_HEAD]
    .concat(
      rows.map((t) =>
        [t.title, t.artist, t.album, t.source, t.externalId, t.objectKey, t.duration, t.bitrateKbps, t.lossless, t.playCount, t.ingestedAt || '']
          .map(csvCell)
          .join(','),
      ),
    )
    .join('\n');
}

export function gapsCsv(): string {
  return [GAP_HEAD]
    .concat(GAPS.map((g) => [g.id, g.pri, g.area, g.t, g.e, g.s].map(csvCell).join(',')))
    .join('\n');
}

/** 原样落回 config.yaml 的 music.providers 子块：键名与 Go 结构体 tag 同名。 */
export function yamlFor(p: Provider): string {
  return (
    p.name + ':\n  enabled: ' + (p.enabled ? 'true' : 'false') +
    '\n  base_url: ' + p.base +
    (p.name === 'subsonic' ? '\n  username: ""\n  password: ""' : p.name === 'audius' ? '\n  api_key: ""' : '') +
    (p.name === 'meting' ? '\n  platform: netease' : '') +
    '\n  ingestible: ' + (p.ingestible ? 'true' : 'false') +
    (p.attribution ? '\n  attribution: ' + p.attribution : '')
  );
}

export function copyText(text: string, ok?: string) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      () => toast(ok || '已复制', ''),
      () => toast('浏览器拒绝了剪贴板写入，选中内容手工复制', 'bad'),
    );
  } else {
    toast('这台环境没有剪贴板 API，选中内容手工复制', 'bad');
  }
}

export function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
