/* WCAG 相对亮度与对比度：纯函数 + 离屏探针测量 */

export type Rgb = [number, number, number];

export function rgbOf(str: string): Rgb {
  const m = String(str).match(/[\d.]+/g);
  return m ? [Number(m[0]), Number(m[1]), Number(m[2])] : [0, 0, 0];
}

export function lum(c: Rgb): number {
  const f = (v: number) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export interface TextTokenRowSpec {
  token: string;
  use: string;
  threshold: number;
}

export const TEXT_TOKEN_ROWS: TextTokenRowSpec[] = [
  { token: '--text', use: '标题 / 歌词当前行', threshold: 4.5 },
  { token: '--text-2', use: '正文 / 控件文本', threshold: 4.5 },
  { token: '--text-3', use: '次要读数（非关键信息）', threshold: 3 },
  { token: '--accent-text', use: '强调文本 / 当前行标题', threshold: 4.5 },
  { token: '--on-accent', use: '按钮前景 vs 强调底', threshold: 4.5 },
];

export type ContrastRow =
  | {
      kind: 'text';
      token: string;
      use: string;
      threshold: number;
      value: string;
      ratio: number;
      ok: boolean;
    }
  | { kind: 'bg'; token: '--bg'; value: string }
  | { kind: 'accent'; token: '--accent'; value: string; ratio: number; ok: boolean };

export interface ContrastInputs {
  bg: string;
  accent: string;
  colors: Record<string, string>;
}

export function computeContrastRows(inputs: ContrastInputs): ContrastRow[] {
  const bgRgb = rgbOf(inputs.bg);
  const accentRgb = rgbOf(inputs.accent);
  const rows: ContrastRow[] = TEXT_TOKEN_ROWS.map((spec) => {
    const isBtn = spec.token === '--on-accent';
    const fg = inputs.colors[spec.token] ?? '';
    const back = isBtn ? inputs.accent : inputs.bg;
    const cr = contrastRatio(rgbOf(fg), rgbOf(back));
    return {
      kind: 'text' as const,
      token: spec.token,
      use: spec.use,
      threshold: spec.threshold,
      value: fg,
      ratio: cr,
      ok: cr >= spec.threshold,
    };
  });
  rows.push({ kind: 'bg', token: '--bg', value: inputs.bg });
  const accentRatio = contrastRatio(accentRgb, bgRgb);
  rows.push({
    kind: 'accent',
    token: '--accent',
    value: inputs.accent,
    ratio: accentRatio,
    ok: accentRatio >= 3,
  });
  return rows;
}

/* 离屏探针：在真实 body 底色上渲染令牌色，避免改写页面自身样式。
   每次新建元素——复用同一元素并重赋相同的 var() 内联值不会触发重算，会读到旧主题缓存色。 */
export function measureTokens(doc: Document = document, win: Window = window): ContrastRow[] {
  const cs = (el: Element) => win.getComputedStyle(el);
  const colorOf = (token: string): string => {
    const p = doc.createElement('span');
    p.dataset.token = token;
    p.style.cssText = `position:absolute;left:-9999px;top:0;color:var(${token})`;
    doc.body.appendChild(p);
    const c = cs(p).color;
    p.remove();
    return c;
  };
  const bg = cs(doc.body).backgroundColor;
  const accentBg = colorOf('--accent');
  const colors: Record<string, string> = {};
  for (const row of TEXT_TOKEN_ROWS) {
    colors[row.token] = colorOf(row.token);
  }
  return computeContrastRows({ bg, accent: accentBg, colors });
}
