import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { THEME_IDS } from '../data/themes';
import { computeContrastRows, contrastRatio, lum, measureTokens, rgbOf, type Rgb } from './contrast';

describe('contrast lib', () => {
  it('parses rgb and falls back to black', () => {
    expect(rgbOf('rgb(6, 7, 10)')).toEqual([6, 7, 10]);
    expect(rgbOf('rgba(255, 255, 255, 0.5)')).toEqual([255, 255, 255]);
    expect(rgbOf('')).toEqual([0, 0, 0]);
  });

  it('computes WCAG luminance and ratio', () => {
    expect(lum([0, 0, 0])).toBe(0);
    expect(lum([255, 255, 255])).toBeCloseTo(1, 5);
    expect(contrastRatio([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  });

  it('computes rows with the right thresholds and verdicts', () => {
    const rows = computeContrastRows({
      bg: 'rgb(0, 0, 0)',
      accent: 'rgb(20, 20, 20)',
      colors: {
        '--text': 'rgb(255, 255, 255)',
        '--text-2': 'rgb(150, 150, 150)',
        '--text-3': 'rgb(40, 40, 40)',
        '--accent-text': 'rgb(230, 230, 230)',
        '--on-accent': 'rgb(0, 0, 0)',
      },
    });
    expect(rows.map((r) => r.token)).toEqual([
      '--text',
      '--text-2',
      '--text-3',
      '--accent-text',
      '--on-accent',
      '--bg',
      '--accent',
    ]);
    const text2 = rows.find((r) => r.token === '--text-2');
    const text3 = rows.find((r) => r.token === '--text-3');
    const accentText = rows.find((r) => r.token === '--accent-text');
    const accent = rows.find((r) => r.token === '--accent');
    expect(text2?.kind === 'text' && text2.ok).toBe(true);
    /* --text-3 门槛是 3，40/255 对黑底约 1.5 仍应 LOW */
    expect(text3?.kind === 'text' && text3.threshold).toBe(3);
    expect(text3?.kind === 'text' && text3.ok).toBe(false);
    expect(accentText?.kind === 'text' && accentText.ok).toBe(true);
    /* accent 是图形门槛 3；20/255 对黑底不达标 */
    expect(accent?.kind === 'accent' && accent.ok).toBe(false);
  });

  it('on-accent is compared against accent background', () => {
    const rows = computeContrastRows({
      bg: 'rgb(0, 0, 0)',
      accent: 'rgb(255, 255, 255)',
      colors: {
        '--text': 'rgb(255, 255, 255)',
        '--text-2': 'rgb(255, 255, 255)',
        '--text-3': 'rgb(255, 255, 255)',
        '--accent-text': 'rgb(255, 255, 255)',
        '--on-accent': 'rgb(0, 0, 0)',
      },
    });
    const onAccent = rows.find((r) => r.token === '--on-accent');
    expect(onAccent?.kind === 'text' && onAccent.ratio).toBeCloseTo(21, 3);
    expect(onAccent?.kind === 'text' && onAccent.ok).toBe(true);
    const accent = rows.find((r) => r.token === '--accent');
    expect(accent?.kind === 'accent' && accent.ratio).toBeCloseTo(21, 3);
    expect(accent?.kind === 'accent' && accent.ok).toBe(true);
  });

  it('measureTokens probes fresh spans on body and removes them', () => {
    const tokenColors: Record<string, string> = {
      '--accent': 'rgb(79, 209, 224)',
      '--text': 'rgb(242, 245, 248)',
      '--text-2': 'rgb(185, 194, 205)',
      '--text-3': 'rgb(121, 131, 143)',
      '--accent-text': 'rgb(143, 227, 240)',
      '--on-accent': 'rgb(4, 7, 10)',
    };
    const seen = new Set<Element>();
    const probeSpans: Element[] = [];
    const fakeWin = {
      getComputedStyle: vi.fn((el: Element) => {
        seen.add(el);
        if (el instanceof HTMLElement && el.dataset.token) {
          probeSpans.push(el);
          return { color: tokenColors[el.dataset.token] ?? 'rgb(0, 0, 0)' };
        }
        return { backgroundColor: 'rgb(6, 7, 10)' };
      }),
    } as unknown as Window;
    const before = document.body.children.length;
    const rows = measureTokens(document, fakeWin);
    /* accent + 5 text tokens，每次新建 span */
    expect(probeSpans.length).toBe(6);
    expect(seen.size).toBe(7);
    expect(document.body.children.length).toBe(before);
    const text = rows.find((r) => r.token === '--text');
    expect(text?.kind === 'text' && text.value).toBe('rgb(242, 245, 248)');
    const bg = rows.find((r) => r.token === '--bg');
    expect(bg?.kind === 'bg' && bg.value).toBe('rgb(6, 7, 10)');
  });
});

/* ---------- 海报态可读性实测 ----------
   数值不复制进测试，直接从 tokens.css 读回出厂值：改令牌即改判定。
   最坏情形取「纯白封面」与「纯黑封面」两端，把海报压暗层按各区等效 alpha 合成一次，
   要求正文与次要文本仍达 WCAG AA 4.5:1。 */
describe('poster scrim readability', () => {
  /* jsdom 改写了全局 URL（相对地址会解析成 dev-server 的 http:），
     所以这里走 node:url / node:path 拿真实文件路径，而不是 new URL(...) */
  const stylesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../styles');
  const tokens = readFileSync(resolve(stylesDir, 'tokens.css'), 'utf8');
  const baseCss = readFileSync(resolve(stylesDir, 'base.css'), 'utf8');

  /* 同名选择器可能出现多次（主题主块 + 强调色派生块 + 组件覆写块），按源序合并 */
  function declarations(selector: string, source: string): Record<string, string> {
    const out: Record<string, string> = {};
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const block of source.matchAll(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'g'))) {
      for (const line of block[1].split('\n')) {
        const d = line.match(/^\s*(--[\w-]+)\s*:\s*([^;]+);/);
        if (d) out[d[1]] = d[2].trim();
      }
    }
    return out;
  }

  const rootDecls = declarations(':root', tokens);
  const hex = (v: string): Rgb => {
    const m = v.match(/^#([0-9a-f]{6})$/i);
    if (!m) throw new Error(`unexpected color: ${v}`);
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const over = (cover: Rgb, ink: Rgb, a: number): Rgb =>
    [0, 1, 2].map((i) => cover[i] * (1 - a) + ink[i] * a) as Rgb;

  for (const id of THEME_IDS) {
    const d = { ...rootDecls, ...declarations(`html[data-theme="${id}"]`, tokens) };
    const ink = (d['--poster-ink'] ?? '').split(/\s+/).map(Number) as Rgb;
    /* 文本落点：右侧信息列、底部控制条/音浪带、顶栏条带与全屏歌词中带各自的等效 alpha
       （不含同样有帮助的暗角与 --scrim），最坏情形取纯白与纯黑封面两端 */
    const regions = ['--poster-a-side', '--poster-a-bottom', '--poster-a-center'].map(
      (t) => [t, Number(d[t])] as const,
    );
    /* 海报态会覆写次要文字令牌，判定要跟着覆写后的值走 */
    const inks = ['--text', '--poster-text-2', '--poster-text-3'];
    const top = Number(d['--poster-a-top']);

    it(`${id}: poster scrim keeps body text legible over both cover extremes`, () => {
      expect(ink).toHaveLength(3);
      expect(ink.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)).toBe(true);
      expect(top, '--poster-a-top').toBeGreaterThan(0.5);
      for (const [token, a] of [...regions, (['--poster-a-top', top] as const)]) {
        expect(a, token).toBeGreaterThan(0.5);
        expect(a, token).toBeLessThan(1);
        for (const fg of inks) {
          const c = hex(d[fg] ?? '');
          for (const cover of [[255, 255, 255], [0, 0, 0]] as Rgb[]) {
            expect(contrastRatio(c, over(cover, ink, a)), `${fg} @ ${token}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    });
  }

  it('lifts secondary text only in poster mode', () => {
    /* 暗场次要文字往 --text 提亮，浅场往 --text 压深；覆写只挂在海报轴上 */
    for (const id of THEME_IDS) {
      const d = { ...rootDecls, ...declarations(`html[data-theme="${id}"]`, tokens) };
      const dark = id !== 'linen';
      const base2 = lum(hex(d['--text-2']));
      const base3 = lum(hex(d['--text-3']));
      if (dark) {
        expect(lum(hex(d['--poster-text-2'])), id).toBeGreaterThan(base2);
        expect(lum(hex(d['--poster-text-3'])), id).toBeGreaterThan(base3);
      } else {
        expect(lum(hex(d['--poster-text-2'])), id).toBeLessThan(base2);
        expect(lum(hex(d['--poster-text-3'])), id).toBeLessThan(base3);
      }
      /* 提亮后允许的底板亮度仍是最紧的一档（暗场 <0.16），说明压暗层不能省 */
      const budget = (fg: string) => (lum(hex(d[fg])) + 0.05) / 4.5 - 0.05;
      if (dark) {
        expect(budget('--poster-text-2'), id).toBeLessThan(0.16);
        expect(budget('--poster-text-3'), id).toBeLessThan(budget('--poster-text-2'));
      } else {
        /* 浅场是反向问题：底板要够亮，故此处断言深色文本的最低保底亮度不超过纸色 */
        const floor = (fg: string) => (lum(hex(d[fg])) + 0.05) * 4.5 - 0.05;
        expect(floor('--poster-text-3'), id).toBeLessThan(0.62);
      }
    }
    expect(tokens).toMatch(/html\[data-poster="on"\]\s*\{[^}]*--text-2:\s*var\(--poster-text-2\)/);
    expect(tokens).toMatch(/html\[data-poster="on"\]\s*\{[^}]*--text-3:\s*var\(--poster-text-3\)/);
    expect(baseCss).toMatch(
      /html\[data-poster="on"\][^{}]*\.chip,[\s\S]*?\{[^}]*text-shadow:\s*var\(--poster-text-shadow\)/,
    );
  });

  it('tames the ambience layers and takes the scrim out of painting when off', () => {
    expect(Number(rootDecls['--poster-mesh-op'])).toBeLessThanOrEqual(0.25);
    expect(Number(rootDecls['--poster-veil-op'])).toBeLessThanOrEqual(0.6);
    expect(Number(rootDecls['--poster-dim-k'])).toBeLessThan(0.45);
    /* 氛围态（blur>24px）完全不绘制：默认 display:none，只有海报轴抬起 */
    expect(baseCss).toMatch(/\.stage__poster-scrim\s*\{[^}]*display:\s*none;[^}]*opacity:\s*0;/);
    expect(baseCss).toMatch(
      /html\[data-poster="on"\]\s*\.stage__poster-scrim\s*\{\s*display:\s*block;\s*opacity:\s*1;/,
    );
    /* 淡入淡出仍需连续：display 走 allow-discrete + @starting-style */
    expect(baseCss).toMatch(/display\s+var\(--d-slow\)\s+allow-discrete/);
    expect(baseCss).toMatch(/html\[data-poster="on"\]\s*\.stage__poster-scrim\s*\{\s*opacity:\s*0;/);
    /* 歌词中带同属海报态，且只在歌词视图出现 */
    expect(baseCss).toMatch(
      /html\[data-poster="on"\]\[data-view="lyrics"\]\s*\.stage__poster-scrim::before\s*\{\s*opacity:\s*1;/,
    );
    expect(baseCss).toMatch(/html\[data-poster="on"\]\s*\.stage__mesh\s*\{\s*opacity:\s*var\(--poster-mesh-op\)/);
    expect(baseCss).toMatch(/html\[data-poster="on"\]\s*\.stage__scrim\s*\{\s*opacity:\s*var\(--poster-veil-op\)/);
    /* 分区几何令牌化：base.css 的渐变停靠点不得写死百分比 */
    expect(baseCss).toMatch(
      /\.stage__poster-scrim\s*\{[\s\S]*?linear-gradient\(90deg,\s*transparent\s+var\(--poster-side-in\)/,
    );
    expect(baseCss).toMatch(/rgb\(var\(--poster-ink\) \/ var\(--poster-a-bottom\)\) 0 var\(--poster-bottom-flat\)/);
    /* 海报态控件实底：分段器、徽标、主控制键共用 --poster-plate，玻璃底会被清晰封面顶穿 */
    expect(tokens).toMatch(/--poster-plate:\s*rgb\(var\(--poster-ink\) \/ \.\d+\)/);
    expect(baseCss).toMatch(
      /html\[data-poster="on"\]\s*\.segmented,\s*html\[data-poster="on"\]\s*\.chip\s*\{[^}]*background:\s*var\(--poster-plate\)/,
    );
    expect(baseCss).toMatch(/html\[data-poster="on"\]\s*\.play-btn\s*\{\s*background:\s*var\(--poster-plate\)/);
  });
});
