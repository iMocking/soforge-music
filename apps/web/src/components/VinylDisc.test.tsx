import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { VinylDisc } from './VinylDisc';
import { resetPlayerStore, renderApp } from '../test/utils';

/* --------------------------------------------------------------------------
   中心厂牌标贴（.disc__label）的结构契约

   它把顶栏那枚品牌标志（accent → accent-2 渐变 + `#i-waveform`）搬到唱片中心当
   厂牌贴，因此有两条不能松的线：
     1. 必须在旋转层 .disc__spin **内部** —— 否则不跟唱片转，需求直接落空；
     2. 自身必须保持静态绘制 —— 一旦写了 animation / filter，旋转层就可能退回
        主线程逐帧重绘，前面那轮 WAAPI 合成层改造就白做了。
   写法沿用 useDiscSpin.test.tsx：DOM 结构 + 直接读 CSS 源文本做静态断言。
   -------------------------------------------------------------------------- */

const stylesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../styles');
const cssOf = (name: string) => readFileSync(resolve(stylesDir, `${name}.css`), 'utf8');

/** 取某个选择器的声明体（只用于结构性断言，故意不引 CSS 解析器） */
function ruleBody(css: string, sel: RegExp): string {
  const m = css.match(new RegExp(`${sel.source}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
}

describe('VinylDisc · 中心厂牌标贴', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlayerStore();
  });

  it('标贴在旋转层内部：这是「跟唱片一起转」的结构前提', () => {
    render(<VinylDisc art="/art/cover.png" id="disc" imgId="discArt" />);
    const disc = document.querySelector('#disc');
    const spin = disc?.querySelector('.disc__spin');
    const label = spin?.querySelector('.disc__label');

    expect(disc).not.toBeNull();
    expect(spin).not.toBeNull();
    expect(label).not.toBeNull();
    /* 父节点就是旋转层本身，不是外层 .disc */
    expect(label?.parentElement).toBe(spin);
    expect(disc?.querySelector(':scope > .disc__label')).toBeNull();
    /* 轴标已演进为标贴：同一语义元素，不再有两套中心装饰叠加 */
    expect(disc?.querySelector('.disc__spindle')).toBeNull();
    /* 既有选择器契约不动：#disc 外壳、#discArt 封面仍在旋转层里 */
    expect(spin?.querySelector('img#discArt')).not.toBeNull();
  });

  it('标贴复用品牌标志，且绘制序在 overlay 纹路之后（不会被洗白）', () => {
    render(<VinylDisc art="/art/cover.png" />);
    const spin = document.querySelector('.disc__spin')!;
    const label = spin.querySelector('.disc__label');
    const grooves = spin.querySelector('.disc__grooves');

    /* 与顶栏 .brand__mark 同一枚符号，不新画图标、不引图片资产 */
    expect(label?.querySelector('use')?.getAttribute('href')).toBe('#i-waveform');
    expect(label?.getAttribute('aria-hidden')).toBe('true');

    /* 同为绝对定位、z-index auto → 后面的画在上面，overlay 纹路只混色它下方的封面 */
    const kids = Array.from(spin.children);
    expect(kids.indexOf(label!)).toBeGreaterThan(kids.indexOf(grooves!));
  });

  it('CSS：尺寸按容器比例走、颜色全走 token、自身零动画零滤镜', () => {
    const player = cssOf('player');
    const body = ruleBody(player, /(?:^|\n)\.disc__label/);
    expect(body).not.toBe('');

    /* 直径 = .disc 的 24%（left/top 38% = (100 − 24) / 2），图标 / 容器 56% 同 .brand__mark */
    expect(body).toMatch(/width:\s*24%/);
    expect(body).toMatch(/height:\s*24%/);
    expect(body).toMatch(/left:\s*38%/);
    expect(body).toMatch(/top:\s*38%/);
    expect(body).toMatch(/border-radius:\s*50%/);
    /* 尺寸与定位都是百分比：顶栏 .brand__mark svg 那种 19px 死值在这里会随盘面失配 */
    expect(body).toMatch(/width:\s*24%\s*;\s*height:\s*24%/);

    /* 配色只用 token，五套 accent 与亮 / 暗主题都自动跟上 */
    expect(body).toMatch(/var\(--disc-label\)/);
    expect(body).toMatch(/var\(--accent-2\)/);
    expect(body).toMatch(/var\(--on-accent\)/);
    expect(body).toMatch(/var\(--accent-glow\)/);

    /* 静态绘制：旋转层不能因为这些属性每帧失效而退回主线程 */
    expect(body).not.toMatch(/animation/);
    expect(body).not.toMatch(/filter\s*:/);
    expect(body).not.toMatch(/backdrop-filter/);
    expect(body).not.toMatch(/mix-blend-mode/);
    expect(body).not.toMatch(/transform\s*:/);
    expect(ruleBody(player, /(?:^|\n)\.disc__label svg/)).toMatch(/width:\s*56%/);
  });

  it('写真 / 海报模式把标贴连同纹路一起隐藏（与旧轴标同处）', () => {
    const player = cssOf('player');
    expect(player).toMatch(/\.np--photo \.disc__label[,\s][^{]*\{[^}]*display:\s*none/);
    /* 旧类名不再出现在任何选择器里（注释里保留一句演进说明是刻意的） */
    expect(player).not.toMatch(/\.disc__spindle\s*[,{]/);
  });

  it('播放器页（#disc）渲染出标贴', () => {
    renderApp('/');
    const disc = document.querySelector('#disc');
    expect(disc).not.toBeNull();
    expect(disc?.querySelector('.disc__spin > .disc__label use')).not.toBeNull();
  });

  it('规范板页的演示盘同样渲染出标贴', () => {
    renderApp('/showcase');
    const labels = document.querySelectorAll('.disc__spin > .disc__label');
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.parentElement?.classList.contains('disc__spin')).toBe(true);
      expect(label.querySelector('use')?.getAttribute('href')).toBe('#i-waveform');
    }
  });
});
