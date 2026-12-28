import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '../test/utils';
import { AMBIENT_BLUR_PX, POSTER_BLUR_MAX_PX } from '../hooks/usePlayerTheme';

const THEME_COLORS: Record<string, Record<string, string>> = {
  obsidian: {
    bg: 'rgb(6, 7, 10)',
    '--text': 'rgb(242, 245, 248)',
    '--text-2': 'rgb(185, 194, 205)',
    '--text-3': 'rgb(121, 131, 143)',
    '--accent-text': 'rgb(143, 227, 240)',
    '--on-accent': 'rgb(4, 7, 10)',
  },
  linen: {
    bg: 'rgb(244, 241, 234)',
    '--text': 'rgb(27, 26, 23)',
    '--text-2': 'rgb(74, 71, 63)',
    '--text-3': 'rgb(107, 102, 89)',
    '--accent-text': 'rgb(30, 70, 80)',
    '--on-accent': 'rgb(255, 253, 247)',
  },
};

const ACCENT_COLORS: Record<string, string> = {
  moonlight: 'rgb(79, 209, 224)',
  jade: 'rgb(61, 190, 130)',
  amber: 'rgb(250, 176, 52)',
  vermilion: 'rgb(244, 76, 60)',
  orchid: 'rgb(171, 110, 240)',
  glacier: 'rgb(79, 155, 245)',
};

function mockComputedStyle() {
  const original = window.getComputedStyle.bind(window);
  const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const root = document.documentElement;
    const theme = root.getAttribute('data-theme') ?? 'obsidian';
    const accent = root.getAttribute('data-accent') ?? 'moonlight';
    const colors = THEME_COLORS[theme] ?? THEME_COLORS.obsidian;
    if (el === document.body) {
      return { backgroundColor: colors.bg, display: 'block', visibility: 'visible' } as CSSStyleDeclaration;
    }
    if (el instanceof HTMLElement && el.dataset.token) {
      const token = el.dataset.token;
      const color = token === '--accent' ? ACCENT_COLORS[accent] ?? ACCENT_COLORS.moonlight : colors[token] ?? 'rgb(0, 0, 0)';
      return { color, display: 'inline', visibility: 'visible' } as CSSStyleDeclaration;
    }
    return original(el);
  });
  return spy;
}

describe('ShowcasePage', () => {
  beforeEach(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', 'plasma');
    root.setAttribute('data-accent', 'orchid');
    root.setAttribute('data-fx', 'off');
    root.setAttribute('data-motion', 'off');
    root.setAttribute('data-density', 'compact');
    root.setAttribute('data-wave', 'line');
    root.setAttribute('data-poster', 'on');
    root.setAttribute('data-view', 'lyrics');
    root.setAttribute('data-viz-live', '1');
    root.style.setProperty('--art-blur', '12px');
  });

  it('resets player preference axes and renders all sections with live contrast rows', () => {
    const spy = mockComputedStyle();
    renderApp('/showcase');
    const root = document.documentElement;
    expect(root.getAttribute('data-theme')).toBe('obsidian');
    expect(root.getAttribute('data-accent')).toBe('moonlight');
    expect(root.getAttribute('data-fx')).toBe('on');
    expect(root.getAttribute('data-motion')).toBe('on');
    expect(root.getAttribute('data-density')).toBe('normal');
    expect(root.getAttribute('data-wave')).toBe('bars');
    /* 规范板演示氛围态：海报轴与视图轴必须复位，不残留播放器页的海报压暗 */
    expect(root.getAttribute('data-poster')).toBe('off');
    expect(root.hasAttribute('data-view')).toBe(false);
    /* 频谱接管标志残留会把规范板的 .wave__bars 整排隐藏（声波轨道演示只剩一条空线） */
    expect(root.getAttribute('data-viz-live')).toBe('0');
    /* 虚化要显式写回氛围档，不能只删内联（出厂 --art-blur 是 8px 海报值） */
    expect(root.style.getPropertyValue('--art-blur')).toBe(`${AMBIENT_BLUR_PX}px`);
    expect(AMBIENT_BLUR_PX).toBeGreaterThan(POSTER_BLUR_MAX_PX);
    expect(document.title).toBe('Soforge Music · 设计规范总览板');

    /* 01-09 全部章节 */
    for (const no of [
      '01 / THEMES',
      '02 / COLOR TOKENS',
      '03 / TYPOGRAPHY',
      '04 / SCALE',
      '05 / COMPONENTS',
      '06 / SIGNATURE MECHANICS',
      '07 / RESPONSIVE',
      '08 / ACCESSIBILITY',
      '09 / SCOPE',
    ]) {
      expect(screen.getByText(no)).toBeInTheDocument();
    }
    expect(screen.getByRole('heading', { name: /界面设计规范/ })).toBeInTheDocument();
    expect(screen.getByText('色彩令牌与实测对比度')).toBeInTheDocument();
    expect(screen.getByText('本稿已含 / 未含')).toBeInTheDocument();

    /* 结构与滚动容器 */
    const route = document.querySelector('.showcase-route') as HTMLElement;
    expect(route).toBeTruthy();
    expect(route.querySelector('.board')).toBeTruthy();
    expect(document.querySelector('.stage')).toBeTruthy();

    /* 主题卡 6 张，aria-current 初始指向当前主题 */
    const cards = document.querySelectorAll('.theme-card');
    expect(cards).toHaveLength(6);
    expect(document.querySelector('.theme-card[data-t="obsidian"]')).toHaveAttribute('aria-current', 'true');
    expect(document.querySelector('.theme-card[data-t="linen"]')).toHaveAttribute('aria-current', 'false');

    /* 强调色 6 个 radiogroup，aria-checked 初始正确 */
    const accentGroup = document.querySelector('#accentPick') as HTMLElement;
    expect(accentGroup).toHaveAttribute('role', 'radiogroup');
    const accentRadios = within(accentGroup).getAllByRole('radio');
    expect(accentRadios).toHaveLength(6);
    expect(within(accentGroup).getByRole('radio', { name: '强调色 月白' })).toHaveAttribute('aria-checked', 'true');
    expect(within(accentGroup).getByRole('radio', { name: '强调色 翡翠' })).toHaveAttribute('aria-checked', 'false');

    /* 02 对比度表首屏已计算 7 行 */
    const rows = document.querySelectorAll('#tokenTable tbody tr');
    expect(rows).toHaveLength(7);
    expect(rows[0].textContent).toContain('--text');
    expect(rows[0].textContent).toContain('rgb(242, 245, 248)');
    expect(rows[0].textContent).toContain('标题 / 歌词当前行');
    expect(rows[0].textContent).toContain('PASS ≥ 4.5');
    expect(rows[0].querySelector('.pass')).toBeTruthy();
    expect(rows[5].textContent).toContain('--bg');
    expect(rows[5].textContent).toContain('基准');
    expect(rows[6].textContent).toContain('--accent');
    expect(rows[6].textContent).toContain('图形 ≥ 3');
    expect(spy).toHaveBeenCalled();

    /* 04 间距 8 行、07 响应式 4 卡、08 规则 8 条 */
    expect(document.querySelectorAll('#spaceScale .scale-row')).toHaveLength(8);
    expect(document.querySelectorAll('.frames .frame')).toHaveLength(4);
    expect(document.querySelectorAll('.rule-list .rule')).toHaveLength(8);
  });

  it('recomputes the contrast table after theme and accent switches', async () => {
    const user = userEvent.setup();
    const spy = mockComputedStyle();
    renderApp('/showcase');
    const root = document.documentElement;
    const callsBefore = spy.mock.calls.length;
    expect(document.querySelectorAll('#tokenTable tbody tr')[0].textContent).toContain('rgb(242, 245, 248)');

    await user.click(document.querySelector('.theme-card[data-t="linen"]') as HTMLElement);
    expect(root.getAttribute('data-theme')).toBe('linen');
    expect(document.querySelector('.theme-card[data-t="linen"]')).toHaveAttribute('aria-current', 'true');
    expect(document.querySelector('.theme-card[data-t="obsidian"]')).toHaveAttribute('aria-current', 'false');
    expect(spy.mock.calls.length).toBeGreaterThan(callsBefore);
    const rows = document.querySelectorAll('#tokenTable tbody tr');
    expect(rows[0].textContent).toContain('rgb(27, 26, 23)');
    expect(rows[5].textContent).toContain('--bg');

    const callsBeforeAccent = spy.mock.calls.length;
    await user.click(screen.getByRole('radio', { name: '强调色 琥珀' }));
    expect(root.getAttribute('data-accent')).toBe('amber');
    expect(screen.getByRole('radio', { name: '强调色 琥珀' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '强调色 月白' })).toHaveAttribute('aria-checked', 'false');
    expect(spy.mock.calls.length).toBeGreaterThan(callsBeforeAccent);
    const accentSw = document.querySelectorAll('#tokenTable tbody tr')[6].querySelector('.sw') as HTMLElement;
    expect(accentSw.style.background).toContain('250, 176, 52');

    /* 切回深色主题后数值随之变化（每次新建探针 span） */
    await user.click(document.querySelector('.theme-card[data-t="obsidian"]') as HTMLElement);
    expect(root.getAttribute('data-theme')).toBe('obsidian');
    expect(document.querySelectorAll('#tokenTable tbody tr')[0].textContent).toContain('rgb(242, 245, 248)');
  });

  it('renders the demo waveform with 96 bars and toggles data-shape', async () => {
    const user = userEvent.setup();
    mockComputedStyle();
    renderApp('/showcase');

    const demoBars = document.querySelectorAll('#demoWave .wave__bar');
    expect(demoBars).toHaveLength(96);
    expect(document.querySelectorAll('#demoWave .wave__bar.is-played')).toHaveLength(44);
    const pathIdle = document.querySelector('#demoPathIdle')?.getAttribute('d') ?? '';
    const pathPlay = document.querySelector('#demoPathPlay')?.getAttribute('d') ?? '';
    expect(pathIdle.length).toBeGreaterThan(100);
    expect(pathIdle).toBe(pathPlay);
    expect(pathIdle).not.toContain('Z');

    const box = document.querySelector('#demoWaveBox') as HTMLElement;
    expect(box).toHaveAttribute('data-shape', 'bars');
    const barsBtn = screen.getByRole('button', { name: '竖条' });
    const lineBtn = screen.getByRole('button', { name: '波浪线' });
    expect(barsBtn).toHaveAttribute('aria-pressed', 'true');
    expect(lineBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(lineBtn);
    expect(box).toHaveAttribute('data-shape', 'line');
    expect(lineBtn).toHaveAttribute('aria-pressed', 'true');
    expect(barsBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(barsBtn);
    expect(box).toHaveAttribute('data-shape', 'bars');
  });

  it('links back to the interactive prototype', async () => {
    const user = userEvent.setup();
    mockComputedStyle();
    const view = renderApp('/showcase');
    expect(document.querySelector('.board__back')).toHaveAttribute('href', '/');
    await user.click(screen.getByRole('link', { name: '打开可交互原型' }));
    expect(document.querySelector('#npTitle')?.textContent).toBe('云海尽处');
    expect(document.title).toBe('Soforge Music · 播放器界面设计稿');
    view.unmount();
  });
});
