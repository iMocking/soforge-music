/* 小工具：逐字对应 design/console/scripts/console.js:50-73 与 cdata.js:134-143。
   brk() 在原稿里拼 `<wbr>` 字符串，React 侧改成返回可断片段数组，避免 innerHTML 注入面。 */

/** 确定性伪随机（同一 seed 每次刷新同一份读数）。seed 走字符串哈希。 */
export function rnd(seed: string): () => number {
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  return function next() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s >>> 8) / 16777216;
  };
}

export function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
}

/** 去掉毫秒段：`2026-12-28T02:09:41Z` 这种形制才和后端 slog 时间戳一致。 */
export function stampISO(d: Date): string {
  return d.toISOString().replace(/\.\d+Z$/, 'Z');
}

export function num(n: number | null | undefined): string {
  return n == null ? '—' : Number(n).toLocaleString('zh-CN');
}

export function bytes(n: number | null | undefined): string {
  if (!n) return '—';
  const mb = n / 1048576;
  return mb >= 1000 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(1) + ' MB';
}

/** 相对时间以夹具的 NOW 为基准，不是 Date.now()——刷新后读数不能漂。 */
export function ago(iso: string | null | undefined, now: number): string {
  if (!iso) return '—';
  const s = (now - new Date(iso).getTime()) / 1000;
  if (s < 45) return '刚刚';
  if (s < 3600) return Math.round(s / 60) + ' 分钟前';
  if (s < 86400) return Math.round(s / 3600) + ' 小时前';
  if (s < 86400 * 30) return Math.round(s / 86400) + ' 天前';
  return iso.slice(0, 10);
}

export function hhmm(iso: string | null | undefined): string {
  return iso ? iso.slice(11, 16) : '—';
}

export function hueFor(str: string): number {
  let s = 0;
  for (let i = 0; i < str.length; i++) s = (s * 31 + str.charCodeAt(i)) >>> 0;
  return s % 360;
}

/** 长路径与对象键在窄列里会连着单词中间断开，原稿在每个分隔符后放一个 `<wbr>`；
    这里返回分段数组，渲染处在段间插 `<wbr />`，语义等价且不经 innerHTML。 */
const BREAKABLE = /[/_.\-]/;
export function brkParts(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of s) {
    cur += ch;
    if (BREAKABLE.test(ch)) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
}

/** CSV 单元格：与 design/console/scripts/console.js:1064 同形制（加引号 + 双写引号），不加额外处理。 */
export function csvCell(v: unknown): string {
  return '"' + String(v).replace(/"/g, '""') + '"';
}
