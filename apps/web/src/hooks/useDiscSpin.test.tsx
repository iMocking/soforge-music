import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VinylDisc } from '../components/VinylDisc';
import { usePlayerStore } from '../store/playerStore';
import { resetPlayerStore, renderApp } from '../test/utils';
import {
  DISC_SPIN_MS,
  DISC_SPIN_SELECTOR,
  SPIN_OFF_VALUE,
  SPIN_TAKEOVER_ATTR,
  SPIN_TAKEOVER_VALUE,
  createDiscSpin,
  discSpinEnabled,
  supportsWebAnimations,
} from './useDiscSpin';

/* --------------------------------------------------------------------------
   工具
   -------------------------------------------------------------------------- */

const stylesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../styles');
const cssOf = (name: string) => readFileSync(resolve(stylesDir, `${name}.css`), 'utf8');

/** 取某个选择器的声明体（只用于结构性断言，故意不引 CSS 解析器） */
function ruleBody(css: string, sel: RegExp): string {
  const m = css.match(new RegExp(`${sel.source}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
}

/** 复制 NowView 的类名映射：photo===false 才有 .np--photo（写真 / 方形封面） */
function Harness({ followPlaying = true }: { followPlaying?: boolean }) {
  const photo = usePlayerStore((s) => s.photo);
  return (
    <div className={`np${photo ? '' : ' np--photo'}`}>
      <div className="disc-halo">
        <VinylDisc art="/art/cover.png" imgId="discArt" followPlaying={followPlaying} />
      </div>
    </div>
  );
}

function spinLayer(): HTMLElement {
  const el = document.querySelector<HTMLElement>(DISC_SPIN_SELECTOR);
  if (!el) throw new Error('.disc__spin 缺失：旋转层没渲染出来');
  return el;
}

/** 系统动效偏好桩：普通函数（不用 vi.fn），顺带抓 change 回调（跨桩保留，因为 hook 挂在旧 MediaQueryList 上） */
let mqChangeHandlers: Array<() => void> = [];
function clearMqHandlers() {
  mqChangeHandlers = [];
}
function stubReducedMotion(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: on && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (type: string, cb: () => void) => {
        if (type === 'change') mqChangeHandlers.push(cb);
      },
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function setHidden(on: boolean) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (on ? 'hidden' : 'visible'),
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function clearHidden() {
  Reflect.deleteProperty(document, 'visibilityState');
}

/* -------------------------------------------------------------------------- */

describe('useDiscSpin · 唱片旋转的 WAAPI 实现', () => {
  beforeEach(() => {
    localStorage.clear();
    stubReducedMotion(false); // 先定桩：createInitialData 会读系统动效偏好
    clearMqHandlers();
    resetPlayerStore();
    window.__soAnimate.reset();
    document.documentElement.removeAttribute('style');
  });

  afterEach(() => {
    clearHidden();
    stubReducedMotion(false);
  });

  it('挂载即在旋转层上创建 WAAPI 动画，参数为每圈 DISC_SPIN_MS / 无限 / 线性', () => {
    render(<Harness />);
    const spin = spinLayer();
    const calls = window.__soAnimate.for(spin);

    expect(calls).toHaveLength(1);
    const { options, anim } = calls[0];
    expect(options.duration).toBe(DISC_SPIN_MS);
    expect(options.iterations).toBe(Infinity);
    expect(options.easing).toBe('linear');
    /* 只动 transform：没有 composite 花活，也不碰其它属性 */
    expect(options.composite ?? 'replace').toBe('replace');
    expect(calls[0].keyframes).toEqual([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }]);
    expect(anim.playState).toBe('running');
    /* animate() 即自动播放，不该再多此一举地 play() 一次 */
    expect(anim.playCalls).toBe(0);
  });

  it('接管后关掉 CSS 兜底动画并声明合成层提示', () => {
    render(<Harness />);
    const spin = spinLayer();
    expect(spin.getAttribute(SPIN_TAKEOVER_ATTR)).toBe(SPIN_TAKEOVER_VALUE);
    expect(spin.style.willChange).toBe('transform');
  });

  it('旋转层与脉冲层是不同元素：动画只作用在 .disc__spin，不碰 .disc / .disc-halo', () => {
    render(<Harness />);
    const spin = spinLayer();
    const disc = document.querySelector('#disc') ?? document.querySelector('.disc');
    const halo = document.querySelector('.disc-halo');

    const targets = window.__soAnimate.calls.map((c) => c.target);
    expect(targets).toEqual([spin]);
    expect(targets).not.toContain(disc);
    expect(targets).not.toContain(halo);
    /* 结构事实：裁剪在外层 .disc，旋转层是它的子节点，脉冲在祖先 .disc-halo */
    expect(spin.parentElement).toBe(disc);
    expect(disc?.parentElement).toBe(halo);
    /* 旋转层里是「封面 + 纹路 + 中心厂牌标贴」：标贴必须留在旋转层内才跟着转；
       外层 .disc 只剩裁剪 / 底色，不再有中心装饰（原 .disc__spindle 已演进为 .disc__label） */
    expect(spin.querySelector('img#discArt')).not.toBeNull();
    expect(spin.querySelector('.disc__grooves')).not.toBeNull();
    expect(spin.querySelector('.disc__label')).not.toBeNull();
    expect(disc?.querySelector(':scope > .disc__label')).toBeNull();
    expect(disc?.querySelector('.disc__spindle')).toBeNull();
  });

  it('playing=false 走 pause()、true 走 play()，且复用同一 Animation 保留相位', () => {
    render(<Harness />);
    const spin = spinLayer();
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    const anim = window.__soAnimate.lastFor(spin)!.anim;

    act(() => usePlayerStore.getState().setPlaying(false));
    expect(anim.pauseCalls).toBe(1);
    expect(anim.playState).toBe('paused');

    act(() => usePlayerStore.getState().setPlaying(true));
    expect(anim.playCalls).toBe(1);
    expect(anim.playState).toBe('running');

    /* 暂停 / 恢复不重建动画：重建会把 currentTime 归零，唱片会跳回起点 */
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    expect(window.__soAnimate.lastFor(spin)!.anim).toBe(anim);
    expect(anim.cancelCalls).toBe(0);
  });

  it('暂停态挂载：创建后立即定格（play 不被调用）', () => {
    usePlayerStore.getState().setPlaying(false);
    render(<Harness />);
    const anim = window.__soAnimate.lastFor(spinLayer())!.anim;
    expect(anim.playState).toBe('paused');
    expect(anim.pauseCalls).toBe(1);
    expect(anim.playCalls).toBe(0);
  });

  it('data-motion=off（store.motion=true）时 cancel 且不残留动画，恢复后重建', () => {
    render(<Harness />);
    const spin = spinLayer();
    const first = window.__soAnimate.lastFor(spin)!.anim;

    act(() => usePlayerStore.getState().setMotion(true));
    expect(first.cancelCalls).toBe(1);
    expect(first.playState).toBe('idle');
    expect(spin.getAttribute(SPIN_TAKEOVER_ATTR)).toBe(SPIN_OFF_VALUE);
    expect(spin.style.willChange).toBe('');
    expect(discSpinEnabled(spin)).toBe(false);
    /* 定格而不是换成另一套动画 */
    expect(window.__soAnimate.for(spin)).toHaveLength(1);

    act(() => usePlayerStore.getState().setMotion(false));
    expect(window.__soAnimate.for(spin)).toHaveLength(2);
    expect(window.__soAnimate.lastFor(spin)!.anim.playState).toBe('running');
    expect(spin.getAttribute(SPIN_TAKEOVER_ATTR)).toBe(SPIN_TAKEOVER_VALUE);
  });

  it('data-fx=off 同样不旋转', () => {
    render(<Harness />);
    const spin = spinLayer();
    const anim = window.__soAnimate.lastFor(spin)!.anim;
    act(() => usePlayerStore.getState().setFx(false));
    expect(anim.playState).toBe('idle');
    expect(discSpinEnabled(spin)).toBe(false);
    expect(spin.getAttribute(SPIN_TAKEOVER_ATTR)).toBe(SPIN_OFF_VALUE);
  });

  it('prefers-reduced-motion: reduce 时不创建动画，系统偏好回摆后自动接上', () => {
    stubReducedMotion(true);
    render(<Harness />);
    const spin = spinLayer();
    expect(window.__soAnimate.calls).toHaveLength(0);
    /* 定格标记必须写死在旋转层上：规范板会硬写 data-motion=on，只靠 html 属性按不住 CSS 兜底 */
    expect(spin.getAttribute(SPIN_TAKEOVER_ATTR)).toBe(SPIN_OFF_VALUE);

    stubReducedMotion(false);
    expect(mqChangeHandlers.length).toBeGreaterThan(0);
    act(() => mqChangeHandlers.forEach((cb) => cb()));
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    expect(window.__soAnimate.lastFor(spin)!.anim.playState).toBe('running');
  });

  it('写真模式 .np--photo 定格：撤销动画，切回唱片再建', () => {
    render(<Harness />);
    const spin = spinLayer();
    const first = window.__soAnimate.lastFor(spin)!.anim;

    act(() => usePlayerStore.getState().setPhoto(false));
    expect(document.querySelector('.np')).toHaveClass('np--photo');
    expect(first.cancelCalls).toBe(1);
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    expect(discSpinEnabled(spin)).toBe(false);
    expect(spin.getAttribute(SPIN_TAKEOVER_ATTR)).toBe(SPIN_OFF_VALUE);

    act(() => usePlayerStore.getState().setPhoto(true));
    expect(window.__soAnimate.for(spin)).toHaveLength(2);
    expect(window.__soAnimate.lastFor(spin)!.anim.playState).toBe('running');
  });

  it('页面 hidden 不打断合成动画；回到 visible 只补挂被引擎搁置的播放', () => {
    render(<Harness />);
    const anim = window.__soAnimate.lastFor(spinLayer())!.anim;

    setHidden(true);
    /* 策略：hidden 期间不 pause —— 不出帧就不耗电，pause/play 反而让相位与真实时间脱钩 */
    expect(anim.pauseCalls).toBe(0);
    expect(anim.playState).toBe('running');

    /* 模拟被 UA 在后台置为 paused（部分引擎 / CDP 冻结路径会留下这种状态） */
    anim.pause();
    expect(anim.playState).toBe('paused');

    setHidden(false);
    expect(anim.playState).toBe('running');
    expect(anim.playCalls).toBe(1);
    expect(anim.cancelCalls).toBe(0);
  });

  it('Page Lifecycle：freeze 锁住相位，resume 从原相位接着转', () => {
    render(<Harness />);
    const anim = window.__soAnimate.lastFor(spinLayer())!.anim;

    document.dispatchEvent(new Event('freeze'));
    expect(anim.pauseCalls).toBe(1);
    expect(anim.playState).toBe('paused');

    document.dispatchEvent(new Event('resume'));
    expect(anim.playState).toBe('running');
    /* 始终是同一个动画对象 → currentTime 没有被重置，不存在角度回弹 */
    expect(window.__soAnimate.for(spinLayer())).toHaveLength(1);
  });

  it('不支持 WAAPI 时静默降级：不建动画、不写接管标记，CSS 兜底保留', () => {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
    if (!desc) throw new Error('前置条件：animate 桩未安装');
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      const host = document.createElement('div');
      const spin = document.createElement('div');
      host.append(spin);
      document.body.append(host);
      expect(supportsWebAnimations(spin)).toBe(false);
      const handle = createDiscSpin(spin);
      expect(() => handle.sync({ enabled: true, running: true })).not.toThrow();
      expect(handle.animation).toBeNull();
      expect(spin.hasAttribute(SPIN_TAKEOVER_ATTR)).toBe(false);
      expect(spin.style.willChange).toBe('');
      handle.destroy();
      host.remove();
    } finally {
      Object.defineProperty(Element.prototype, 'animate', desc);
    }
    expect(supportsWebAnimations(document.createElement('div'))).toBe(true);
  });

  it('createDiscSpin 幂等：重复 sync 不叠加动画，destroy 释放标记', () => {
    const spin = document.createElement('div');
    document.body.append(spin);
    const handle = createDiscSpin(spin);
    handle.sync({ enabled: true, running: true });
    handle.sync({ enabled: true, running: true });
    handle.sync({ enabled: true, running: false });
    handle.sync({ enabled: true, running: true });
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    const logged = window.__soAnimate.for(spin)[0].anim;
    expect(handle.animation).toBe(logged);
    expect(logged.playState).toBe('running');
    handle.destroy();
    expect(logged.cancelCalls).toBe(1);
    expect(spin.hasAttribute(SPIN_TAKEOVER_ATTR)).toBe(false);
    handle.sync({ enabled: true, running: true }); // destroy 之后不再复活
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    spin.remove();
  });

  it('CSS 职责划分：裁剪层不再挂动画，旋转兜底与拍点脉冲分层', () => {
    const player = cssOf('player');
    const discBody = ruleBody(player, /(?:^|\n)\.disc/);
    expect(discBody).not.toBe('');
    expect(discBody).toMatch(/border-radius:\s*50%/);
    expect(discBody).toMatch(/overflow:\s*hidden/);
    expect(discBody).not.toMatch(/animation/); // 裁剪与旋转分家

    const spinBody = ruleBody(player, /(?:^|\n)\.disc__spin/);
    expect(spinBody).toMatch(/will-change:\s*transform/);
    expect(spinBody).toMatch(/animation:\s*spin var\(--d-spin\)/);
    expect(spinBody).not.toMatch(/transform:/); // 旋转层自身不带 transform，WAAPI 独占该属性

    expect(player).toMatch(/\.disc__spin\[data-spin="waapi"\][^{]*\{[^}]*animation:\s*none/); // WAAPI 独占 transform
    expect(player).toMatch(/\.disc__spin\[data-spin="off"\][^{]*\{[^}]*animation:\s*none/); // 定格时 CSS 也不接棒
    expect(player).toMatch(/\.is-paused \.disc__spin/); // 降级态暂停语义保留
    expect(player).not.toMatch(/\.is-paused \.disc\s*[,{]/);
    expect(player).toMatch(/\.disc-halo\s*\{[^}]*transform:\s*scale\(calc\(1 \+ var\(--lvl-beat\)/); // 脉冲不被破坏
    expect(ruleBody(player, /(?:^|\n)\.np--photo \.disc__spin/)).toMatch(/animation:\s*none/);
  });

  it('--d-spin（CSS 兜底周期）与 DISC_SPIN_MS（WAAPI 周期）同值', () => {
    const m = cssOf('tokens').match(/--d-spin:\s*(\d+(?:\.\d+)?)s/);
    expect(m, 'tokens.css 缺少 --d-spin').not.toBeNull();
    expect(Number(m![1]) * 1000).toBe(DISC_SPIN_MS);
  });
});

describe('useDiscSpin · 两处唱片实例的接线', () => {
  beforeEach(() => {
    localStorage.clear();
    stubReducedMotion(false); // 先定桩：createInitialData 会读系统动效偏好
    clearMqHandlers();
    resetPlayerStore();
    window.__soAnimate.reset();
    document.documentElement.removeAttribute('style');
  });

  it('正在播放页：#disc 外壳不被动画，旋转层接管；点暂停键即 pause', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const disc = document.querySelector('#disc')!;
    const spin = disc.querySelector('.disc__spin') as HTMLElement;
    expect(spin).not.toBeNull();
    expect(window.__soAnimate.calls.map((c) => c.target)).toEqual([spin]);

    await user.click(screen.getByRole('button', { name: '暂停 (空格)' }));
    const anim = window.__soAnimate.lastFor(spin)!.anim;
    expect(anim.playState).toBe('paused');

    await user.click(screen.getByRole('button', { name: '播放 (空格)' }));
    expect(anim.playState).toBe('running');
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
  });

  it('正在播放页：换曲复用同一动画（不重建、不跳角）', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const spin = document.querySelector('.disc__spin') as HTMLElement;
    const anim = window.__soAnimate.lastFor(spin)!.anim;
    await user.click(screen.getByRole('button', { name: '下一首 (→)' }));
    expect(window.__soAnimate.for(spin)).toHaveLength(1);
    expect(window.__soAnimate.lastFor(spin)!.anim).toBe(anim);
    expect(anim.cancelCalls).toBe(0);
  });

  it('规范板第二处 .disc 同样由 WAAPI 旋转，且不受播放态影响', () => {
    renderApp('/showcase');
    const spins = Array.from(document.querySelectorAll<HTMLElement>('.disc__spin'));
    expect(spins.length).toBeGreaterThan(0);
    const targets = window.__soAnimate.calls.map((c) => c.target);
    for (const spin of spins) expect(targets).toContain(spin);

    const spin = spins[0];
    const anim = window.__soAnimate.lastFor(spin)!.anim;
    act(() => usePlayerStore.getState().setPlaying(false));
    expect(anim.playState).toBe('running'); // 演示盘历史上就是一直转的设计稿元素
    act(() => usePlayerStore.getState().setMotion(true));
    expect(anim.playState).toBe('idle'); // 动效总开关仍然管得住它
  });

  it('规范板渲染出的唱片结构与播放器一致（img、纹路、厂牌标贴都在旋转层内）', () => {
    renderApp('/showcase');
    const spin = document.querySelector('.disc__spin')!;
    const disc = spin.parentElement!;
    expect(disc.classList.contains('disc')).toBe(true);
    expect(disc.parentElement?.classList.contains('disc-halo')).toBe(true);
    expect(spin.querySelector('img')).not.toBeNull();
    expect(spin.querySelector('.disc__grooves')).not.toBeNull();
    expect(spin.querySelector('.disc__label')).not.toBeNull();
    expect(disc.querySelector(':scope > .disc__label')).toBeNull();
  });
});
