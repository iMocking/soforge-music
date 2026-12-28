import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audioEngine } from '../lib/audioEngine';
import { playDurationOf, usePlayerStore } from '../store/playerStore';
import { resetPlayerStore } from '../test/utils';
import { SeekLine } from './SeekLine';

/**
 * 进度线：歌词下方、音浪行之上那根线（填的是 `.np__right-foot` 原来那条 border-top 的位置）。
 * 锁的是「seek 职责从音浪行搬过来之后行为没走样」这一件事：
 *  1. 滑杆读数与 `--p`（填充 + 滑块）都跟着 store 走；
 *  2. 命中按**轨道自身**的盒算，按下即 seek、拖动连续 seek、抬手只补一次精确定位；
 *  3. 键盘步进口径与搬之前一致：←/→ 5 秒（Shift 30 秒）、↑/↓ 5 秒、Home/End 到两端；
 *  4. 气泡指着指针所在位置，指针离开轨道后回到播放头；
 *  5. 没有当前曲目时整条线不接受操作（也别报出个假读数）。
 *
 * jsdom 算不出布局，轨道盒按测试给的常量 stub，与 PlayerPage.test 同一做法。
 */

const srcDir = dirname(fileURLToPath(import.meta.url));
const stylesDir = resolve(srcDir, '../styles');

/** 夹具首曲时长 252 秒 = 4:12 */
const DUR = 252;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** 轨道摆在 x=200..600：clientX 300 ⇒ 25%，400 ⇒ 50%，450 ⇒ 62.5% */
function mount() {
  const view = render(<SeekLine />);
  const rail = view.container.querySelector('.slider--seek .slider__rail') as HTMLElement;
  vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(rect(200, 120, 400, 1));
  const line = view.container.querySelector('#seekLine') as HTMLElement;
  const tip = view.container.querySelector('#seekTip') as HTMLElement;
  return { ...view, rail, line, tip };
}

const time = () => usePlayerStore.getState().time;

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  expect(playDurationOf(usePlayerStore.getState())).toBe(DUR);
  vi.spyOn(audioEngine, 'seek').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SeekLine · 读数', () => {
  it('滑杆身份在这根线上：aria 四件套与 --p 同源于 store', () => {
    const { line } = mount();
    expect(line).toHaveAttribute('role', 'slider');
    expect(line).toHaveAttribute('tabindex', '0');
    expect(line).toHaveAttribute('aria-label', '播放进度');
    expect(line).toHaveAttribute('aria-valuemin', '0');
    expect(line).toHaveAttribute('aria-valuemax', '252');
    expect(line).toHaveAttribute('aria-valuenow', '0');
    expect(line).toHaveAttribute('aria-valuetext', '0:00 / 4:12');
    expect(line.style.getPropertyValue('--p')).toBe('0.00%');

    fireEvent.pointerDown(line, { clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(line, { pointerId: 1 });
    /* --p 保留两位小数：填充宽度与滑块位置吃同一个值，两位足够稳，也不会每帧写一个新串 */
    expect(line.style.getPropertyValue('--p')).toBe('50.00%');
    expect(line).toHaveAttribute('aria-valuenow', '126');
    expect(line).toHaveAttribute('aria-valuetext', '2:06 / 4:12');
  });
});

describe('SeekLine · 指针', () => {
  it('按下即 seek 到轨道比例，拖动连续 seek，抬手之后只报气泡不再走', () => {
    const { line } = mount();
    fireEvent.pointerDown(line, { clientX: 300, pointerId: 1 });
    expect(time()).toBeCloseTo(63, 5);
    /* 按下这一次要精确落到元素，别等节流窗口 */
    expect(audioEngine.seek).toHaveBeenLastCalledWith(63, true);

    fireEvent.pointerMove(line, { clientX: 400, pointerId: 1 });
    expect(time()).toBeCloseTo(126, 5);
    fireEvent.pointerUp(line, { pointerId: 1 });
    /* 抬手补一次精确定位，绕开拖动期间的节流窗口 */
    expect(audioEngine.seek).toHaveBeenLastCalledWith(126, true);

    /* 没按住之后的移动只该改气泡，不该改进度 */
    fireEvent.pointerMove(line, { clientX: 450, pointerId: 1 });
    expect(time()).toBeCloseTo(126, 5);
  });

  it('气泡：指着哪儿读哪儿，指针离开轨道回到播放头', () => {
    const { line, tip } = mount();
    fireEvent.pointerMove(line, { clientX: 450, pointerId: 1 });
    expect(tip.textContent).toBe('2:37');
    expect(tip.style.left).toBe('62.5%');
    /* 悬停不改进度：气泡是「你会落到哪」的预告，不是已落点 */
    expect(time()).toBe(0);

    fireEvent.pointerDown(line, { clientX: 450, pointerId: 1 });
    fireEvent.pointerUp(line, { pointerId: 1 });
    fireEvent.pointerLeave(line);
    /* 指针走了 ⇒ 读播放头（否则键盘步进时气泡会停在上次指着的位置撒谎） */
    expect(tip.textContent).toBe('2:37');
    expect(tip.style.left).toBe('62.5%');
  });

  it('轨道量不到宽度时落在 0，不猜一个位置', () => {
    const { rail, line } = mount();
    fireEvent.pointerDown(line, { clientX: 400, pointerId: 1 });
    expect(time()).toBeCloseTo(126, 5);
    /* 布局没落定的那一帧（例如右栏还没排开）：宽度 0 ⇒ 比例取 0，与搬之前同一兜底口径 */
    rail.getBoundingClientRect = () => rect(200, 120, 0, 1);
    fireEvent.pointerDown(line, { clientX: 400, pointerId: 2 });
    expect(time()).toBe(0);
  });

  it('没有当前曲目：整条线不接受操作，也不报假读数', () => {
    resetPlayerStore({ seed: false });
    const { line } = mount();
    expect(line).toHaveAttribute('aria-valuemax', '0');
    fireEvent.pointerDown(line, { clientX: 400, pointerId: 1 });
    fireEvent.keyDown(line, { key: 'ArrowRight' });
    expect(time()).toBe(0);
    expect(audioEngine.seek).not.toHaveBeenCalled();
  });
});

describe('SeekLine · 键盘', () => {
  it('←/→ 五秒、Shift 三十秒、↑/↓ 五秒、Home/End 到两端', () => {
    const { line } = mount();
    fireEvent.keyDown(line, { key: 'ArrowRight' });
    expect(time()).toBe(5);
    fireEvent.keyDown(line, { key: 'ArrowLeft' });
    expect(time()).toBe(0);
    fireEvent.keyDown(line, { key: 'ArrowRight', shiftKey: true });
    expect(time()).toBe(30);
    fireEvent.keyDown(line, { key: 'ArrowDown' });
    expect(time()).toBe(25);
    fireEvent.keyDown(line, { key: 'ArrowUp' });
    expect(time()).toBe(30);
    fireEvent.keyDown(line, { key: 'Home' });
    expect(time()).toBe(0);
    fireEvent.keyDown(line, { key: 'End' });
    /* 与搬过来之前的音浪行同一口径：留 1 秒余量，别把播放器顶到曲末的 ended 上 */
    expect(time()).toBe(DUR - 1);
  });

  it('按键吃掉事件，冒泡到不了 document（全局快捷键就是这么挂的，于是也不会跟着切歌）', () => {
    const { line } = mount();
    /* React 19 把处理器挂在根容器上，所以「document 收不到」才同时证明 preventDefault 之外
       那句 stopPropagation 真的生效——PlayerPage 的全局快捷键用的就是 document 冒泡监听 */
    const atDocument = vi.fn();
    document.addEventListener('keydown', atDocument);
    fireEvent.keyDown(line, { key: 'ArrowRight' });
    document.removeEventListener('keydown', atDocument);
    expect(atDocument).not.toHaveBeenCalled();
    expect(time()).toBe(5);
    expect(usePlayerStore.getState().idx).toBe(0);
  });

  it('键盘步进时气泡跟播放头走（指针不在轨上）', () => {
    const { line, tip } = mount();
    fireEvent.keyDown(line, { key: 'ArrowRight' });
    expect(tip.textContent).toBe('0:05');
    /* 5 / 252 = 1.984…% ⇒ 两位小数 */
    expect(tip.style.left).toBe('1.98%');
  });
});

describe('接线与样式（样式表在 vitest 里不参与断言，按文本锁）', () => {
  const css = () => readFileSync(resolve(stylesDir, 'player.css'), 'utf8');
  const wave = () => readFileSync(resolve(srcDir, 'WaveProgress.tsx'), 'utf8');
  const now = () => readFileSync(resolve(srcDir, 'NowView.tsx'), 'utf8');

  it('音浪行交回滑杆身份：源码里没有滑杆属性、没有指针与按键处理、没有时间气泡', () => {
    const src = wave();
    expect(src).not.toMatch(/role="slider"/);
    expect(src).not.toMatch(/tabIndex/);
    expect(src).not.toMatch(/aria-valu/);
    expect(src).not.toMatch(/onPointer|onKeyDown/);
    expect(src).not.toContain('waveTip');
    /* 底色那几件事必须留下：这是点名要保住的进度反馈 */
    expect(src).toContain('is-played');
    expect(src).toContain('is-head');
    expect(src).toContain('waveClipRect');
  });

  it('进度线挂在歌词预览与 .np__right-foot 之间', () => {
    const src = now();
    expect(src).toContain('<SeekLine />');
    expect(src).toContain("from './SeekLine'");
    expect(src.indexOf('className="lyric-preview__list"')).toBeLessThan(src.indexOf('<SeekLine />'));
    expect(src.indexOf('<SeekLine />')).toBeLessThan(src.indexOf('className="np__right-foot"'));
  });

  it('player.css：那条 border-top 换成了 1px 轨道，颜色仍取 --line，音浪行不再声明指针形制', () => {
    const text = css();
    const foot = text.match(/\.np__right-foot\s*\{([^}]*)\}/);
    expect(foot?.[1]).toMatch(/padding-top:\s*0/);
    expect(foot?.[1]).not.toMatch(/border-top:/);
    /* 复用 base.css 的 .slider 基元，不另起一套控件语言 */
    expect(text).toMatch(/\.slider--seek\s*\{[^}]*height:\s*18px/);
    const rail = text.match(/\.slider--seek \.slider__rail\s*\{([^}]*)\}/);
    expect(rail?.[1]).toMatch(/height:\s*1px/);
    expect(rail?.[1]).toMatch(/background:\s*var\(--line\)/);
    expect(rail?.[1]).toMatch(/border-radius:\s*0/);
    /* 气泡：默认藏着，悬停或聚焦才显形 */
    const bubble = text.match(/\.slider--seek \.slider__tip\s*\{([^}]*)\}/);
    expect(bubble?.[1]).toMatch(/opacity:\s*0/);
    expect(text).toMatch(/\.slider--seek:hover \.slider__tip[^{]*\{[^}]*opacity:\s*1/);
    /* 音浪行不再是可点控件：cursor / touch-action 随滑杆身份一起摘掉 */
    const waveBlock = text.match(/\n\.wave\s*\{([^}]*)\}/);
    expect(waveBlock?.[1]).toMatch(/position:\s*relative/);
    expect(waveBlock?.[1]).not.toMatch(/cursor:|touch-action:/);
  });
});
