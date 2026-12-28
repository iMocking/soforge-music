/**
 * 封面 URL 的可取性判定（`components/Cover.tsx` 的唯一真源，抽出来是为了：
 * ① 组件文件只导出组件，别撞 eslint 的 react-refresh 口径；
 * ② 这个「什么算有封面」的判定将来 PlayerPage 的背景层也要用（背景走 CSS
 *    `background-image`，失败时天然不画破图，但仍不该为 `javascript:` 这类值生成 style）。
 *
 * 注意「无 scheme 的同源路径」是**有效**的：本地四张专辑封面在 dev 解析成
 * `/src/assets/art/cover-*.jpg`、构建后是 `/assets/cover-*-<hash>.png`，
 * 把它们当非法拦掉等于让本地图集体失明。
 */

/** 能取到字节的 scheme。其余带 scheme 的值（`javascript:` / `file:` / `about:`）一律当「没有封面」 */
const FETCHABLE = new Set(['http:', 'https:', 'data:', 'blob:']);

/**
 * 归一化并校验：返回可直接给 `<img src>` 的字符串，判为不可取时返回空串。
 * 非字符串、空串、纯空白、不可取 scheme ⇒ 空串。
 */
export function coverSrcOf(src: unknown): string {
  if (typeof src !== 'string') return '';
  const value = src.trim();
  if (!value) return '';
  const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(value)?.[1].toLowerCase();
  if (scheme) return FETCHABLE.has(scheme) ? value : '';
  return value;
}
