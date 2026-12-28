import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NowView } from './NowView';
import { Row } from './Row';
import { TRACKS } from '../test/fixtures';
import type { ApiTrack } from '../lib/api';
import { toLocalTrack, toLocalTracks } from '../lib/trackBridge';
import { clearLyricsCache } from '../hooks/useLyrics';
import { resetPlayerStore } from '../test/utils';
import { usePlayerStore } from '../store/playerStore';

/**
 * 正在播放视图的两条真机验收结论落成的回归：
 *
 *  1. **`hidden` 必须真的没有布局盒**。`#npHiRes` 的 `hidden={!hiRes}` 语义一直是对的
 *     （桥接层把远端 `spec.bits` 钉在 16 ⇒ hiRes 恒 false），但作者侧 `.chip{display:inline-flex}`
 *     在层叠里赢过 UA 的 `[hidden]{display:none}`，于是每首远端曲都亮一枚假 Hi-Res。
 *     jsdom 的 getComputedStyle 只做朴素「后写先赢」层叠（不实现 !important），
 *     而 base.css 把兜底规则放在 `.chip` 之后 ⇒ 这里能量出**盒级**结论，不只是属性级。
 *  2. **远端曲目要有来源署名**。后端每条都带 `attribution` / `detailUrl`（Open Music License
 *     要署名 + 回链），早先整页 DOM 搜不到 `via Audius` 任何文本。
 */

const stylesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../styles');
const baseCss = readFileSync(resolve(stylesDir, 'base.css'), 'utf8');
const playerCss = readFileSync(resolve(stylesDir, 'player.css'), 'utf8');

const AUDIUS: ApiTrack = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  album: '夜色航线',
  duration: 187,
  bitrateKbps: 320,
  previewOnly: false,
  lossless: false,
  license: 'audius-open-music-license',
  attribution: 'via Audius (Open Music License)',
  detailUrl: 'https://audius.co/山风团/夜航-9OrQaKk',
};

const toast = vi.fn();

/** 把 base.css + player.css 原样灌进文档，让 jsdom 按作者层叠算 computed style */
function injectSheets(): void {
  const style = document.createElement('style');
  style.setAttribute('data-probe', 'sheets');
  style.textContent = `${baseCss}\n${playerCss}`;
  document.head.appendChild(style);
}

/** 只放当前这一首远端曲，然后渲染正在播放视图 */
function renderNow(api: ApiTrack) {
  const tracks = toLocalTracks([api]);
  usePlayerStore.setState({ tracks, order: tracks.map((_, i) => i), idx: 0, time: 0, realDur: 0 });
  return render(<NowView toast={toast} />);
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  clearLyricsCache();
  toast.mockClear();
});

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
});

describe('NowView · Hi-Res 徽标的 hidden 兜底（缺陷 1）', () => {
  it('CSS 源里有一条全局 [hidden] 兜底，且带 until-found 豁免', () => {
    expect(baseCss).toMatch(
      /\[hidden\]:not\(\[hidden="until-found"\]\)\s*\{\s*display:\s*none\s*!important\s*;/,
    );
    /* 位置也要对：兜底写在 `.chip` 之后，朴素层叠的引擎（jsdom）与不认 !important 的老实现
       才同样量得到 display:none；浏览器侧靠 !important 赢过后加载的 player.css */
    expect(baseCss.search(/\[hidden\]:not\(\[hidden="until-found"\]\)\s*\{/)).toBeGreaterThan(
      baseCss.indexOf('.chip {'),
    );
    /* 注释里那句「作者 display 会吃掉 hidden」得留下来，否则下一个改样式的人会重新踩 */
    expect(baseCss).toMatch(/作者侧 display 会吃掉 hidden/);
  });

  it('远端曲目：#npHiRes 不仅 hidden 为真，computed display 也是 none（盒级）', () => {
    injectSheets();
    const { container } = renderNow(AUDIUS);
    const chip = container.querySelector<HTMLElement>('#npHiRes');

    expect(chip).not.toBeNull();
    expect(chip?.hasAttribute('hidden')).toBe(true);
    /* 盒级证据：这才是真机 1440×900 上「看得见」的那一步 */
    expect(getComputedStyle(chip as HTMLElement).display).toBe('none');
    expect(chip?.textContent).toBe('Hi-Res');
    /* 文本仍在 DOM 里（设计稿口径不变），但它已经不占版面 */
    expect(container.querySelector('#npTags')?.textContent).toContain('320kbps');
  });

  it('本地 24bit 曲目：徽标照常亮，兜底没有把真 Hi-Res 一起打死', () => {
    injectSheets();
    const tracks = [TRACKS[0]];
    usePlayerStore.setState({ tracks, order: [0], idx: 0, time: 0, realDur: 0 });
    const { container } = render(<NowView toast={toast} />);
    const chip = container.querySelector<HTMLElement>('#npHiRes');

    expect(chip?.hasAttribute('hidden')).toBe(false);
    expect(getComputedStyle(chip as HTMLElement).display).toBe('inline-flex');
    /* 本地表是真 24bit：规格行念得出 24 BIT */
    expect(container.querySelector('#npTags')?.textContent).toContain('24 BIT');
  });

  it('其它带作者 display 的类同样被兜住，hidden="until-found" 例外', () => {
    injectSheets();
    /* .chip 只是露出来的那一个：base.css 里同风险的类还有一串，逐类打补丁等于等着再漏 */
    for (const cls of ['chip', 'spec-line', 'row', 'eq', 'btn', 'icon-btn', 'empty', 'toast']) {
      const el = document.createElement('span');
      el.className = cls;
      el.hidden = true;
      document.body.appendChild(el);
      expect(getComputedStyle(el).display, `.${cls}[hidden]`).toBe('none');
    }
    /* until-found 是 find-in-page 的原生语义：命中前不占位、命中后自动展开，不能被打死 */
    const found = document.createElement('span');
    found.className = 'chip';
    found.setAttribute('hidden', 'until-found');
    document.body.appendChild(found);
    expect(getComputedStyle(found).display).toBe('inline-flex');
  });

  it('兜底带 !important：player.css / showcase.css 里后加载的 display 也压得住', () => {
    /* .link-btn、.play-btn、.controls 这些 display 写在 base.css 之后的文件里。
       浏览器侧 !important 与文件顺序无关，照样赢；jsdom 的 getComputedStyle 不实现
       !important，量不到这一段，所以这里做源文本断言（真机 Playwright 可补验）。 */
    expect(baseCss).toMatch(/\[hidden\]:not\(\[hidden="until-found"\]\)\s*\{\s*display:\s*none\s*!important/);
    for (const cls of ['link-btn', 'play-btn', 'controls', 'np__tags']) {
      expect(playerCss).toMatch(new RegExp(`\\.${cls}\\s*\\{[^}]*display:`));
    }
    /* 用「兜底规则排在后」这份表再量一次盒级结论，确认规则本身写得对 */
    const rule = baseCss.match(
      /\[hidden\]:not\(\[hidden="until-found"\]\)\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/,
    )?.[0];
    expect(rule, '源文本里那条兜底规则').toBeTruthy();
    const style = document.createElement('style');
    style.textContent = `${playerCss}\n${rule}`;
    document.head.appendChild(style);
    const el = document.createElement('span');
    el.className = 'link-btn';
    el.hidden = true;
    document.body.appendChild(el);
    expect(getComputedStyle(el).display).toBe('none');
  });
});

describe('NowView · 远端来源署名（缺陷 2）', () => {
  it('远端曲目画出 via Audius，回链指向 detailUrl 且带 rel 安全值', () => {
    const { container } = renderNow(AUDIUS);
    const node = container.querySelector<HTMLElement>('#npSource');

    expect(node).not.toBeNull();
    expect(node?.tagName).toBe('A');
    expect(node?.getAttribute('href')).toBe('https://audius.co/山风团/夜航-9OrQaKk');
    expect(node?.getAttribute('target')).toBe('_blank');
    expect(node?.getAttribute('rel')).toBe('noopener noreferrer');
    /* 可见文本短，完整许可串挂 title；芯片复用 .chip 体系（无新增 token） */
    expect(node?.textContent).toBe('via Audius');
    expect(node?.getAttribute('title')).toBe('via Audius (Open Music License)');
    /* 无障碍名包含可见文本（WCAG 2.5.3），且完整署名对读屏可读 */
    expect(node?.getAttribute('aria-label')).toContain('via Audius');
    expect(node?.getAttribute('aria-label')).toContain('Open Music License');
    /* 键盘可达：锚点带 href 天然可聚焦，没被 tabIndex=-1 摘掉 */
    expect(node?.hasAttribute('tabindex')).toBe(false);
    expect(node?.closest('#npTags')).not.toBeNull();
  });

  it('脏 detailUrl（javascript: 之类）退化为纯文本，不留坏链接', () => {
    const { container } = renderNow({ ...AUDIUS, detailUrl: 'javascript:alert(1)' });
    const node = container.querySelector<HTMLElement>('#npSource');

    expect(node?.tagName).toBe('SPAN');
    expect(node?.hasAttribute('href')).toBe(false);
    expect(node?.textContent).toBe('via Audius');
    expect(node?.getAttribute('title')).toBe('via Audius (Open Music License)');
  });

  it('后端没给 detailUrl 时不渲染空链接，也不画出 undefined', () => {
    const noLink = { ...AUDIUS };
    delete noLink.detailUrl;
    const { container } = renderNow(noLink);
    const node = container.querySelector<HTMLElement>('#npSource');

    expect(node?.tagName).toBe('SPAN');
    expect(node?.hasAttribute('href')).toBe(false);
    expect(container.textContent).not.toMatch(/undefined/);
  });

  it('本地演示集不出现署名；只有 attribution 缺席才整块不画', () => {
    const local = [TRACKS[0]];
    usePlayerStore.setState({ tracks: local, order: [0], idx: 0, time: 0, realDur: 0 });
    const { container } = render(<NowView toast={toast} />);
    expect(container.querySelector('#npSource')).toBeNull();

    /* 远端但后端没给署名：不硬造一句「via 」 */
    const bare = { ...AUDIUS };
    delete bare.attribution;
    const second = renderNow(bare);
    expect(second.container.querySelector('#npSource')).toBeNull();
  });
});

describe('Row · 远端行的署名 tooltip（缺陷 2 的低成本出口）', () => {
  it('远端行的元信息行带完整 attribution，本地行不带 title 属性', () => {
    const remote = toLocalTrack(AUDIUS);
    const { unmount, container } = render(
      <Row track={remote} position={1} playing={false} onPlay={() => {}} />,
    );
    const meta = container.querySelector('.row__meta');
    expect(meta?.getAttribute('title')).toBe('via Audius (Open Music License)');
    /* 只是悬停文案，不新增可见文本、不动版式 */
    expect(meta?.textContent).toBe('山风团 · 夜色航线 · 有损');
    unmount();

    const local = render(<Row track={TRACKS[0]} position={1} playing={false} onPlay={() => {}} />);
    expect(local.container.querySelector('.row__meta')?.hasAttribute('title')).toBe(false);
  });
});
