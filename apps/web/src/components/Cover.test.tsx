import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Cover, type CoverProps } from './Cover';
import { coverSrcOf } from '../lib/coverSrc';
import { Row } from './Row';
import { VinylDisc } from './VinylDisc';
import { ART } from '../data/music';
import { TRACKS } from '../test/fixtures';
import type { ApiTrack } from '../lib/api';
import { hueOf, toLocalTrack } from '../lib/trackBridge';
import { renderApp, resetPlayerStore } from '../test/utils';

/* --------------------------------------------------------------------------
   封面降级（components/Cover.tsx）

   真机抓到的缺陷：曲库切到真实音源后 artwork 全是指向第三方内容节点的 URL，节点宕机时
   `net::ERR_CONNECTION_REFUSED`，而当时的代码只兜了「后端没给 artwork」那一半——
   「给了 URL 却取不到」会在每一行缩略图、迷你条、唱片中心留一枚破图占位符。
   下面这些断言盯的就是降级本身：坏图必须从渲染里**撤掉**（不是藏起来）、不许重试、
   降级形态要 deterministic，并且唱片旋转的结构前提一条都不能松。

   缺陷来源是验收侧在浏览器里打真实 Audius 契约的桩服务时实测到的节点拒连
   （`https://audius.zeogrid.com/content/…/480x480.jpg` → `net::ERR_CONNECTION_REFUSED`）：
   此时 `<img>` 的 naturalWidth 为 0、currentSrc 为空，浏览器画的是破图占位符（alt 为空时
   是一个小灰框），而不是父盒底色——所以「不塞空 src」那一半兜不住它。
   jsdom 里图片不会自然 error，所以下面用 fireEvent.error / dispatchEvent / 直接调 img.onerror
   三种驱动方式各打一遍，确认实现的降级与驱动方式无关。
   -------------------------------------------------------------------------- */

/** 报告里那条实测挂掉的内容节点 URL */
const DEAD =
  'https://audius.zeogrid.com/content/baeaaaiqsean4kx3hbcw7zn2dicrix5urjv746c47w525pxdec65u6zysbs7co/480x480.jpg';
/** 能取到的远端地址（jsdom 不会自然触发 load/error，只用来确认「该出图时出图」） */
const LIVE = 'https://audius.zeogrid.com/content/other/480x480.jpg';

const REMOTE: ApiTrack = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  album: '夜色航线',
  duration: 187,
  bitrateKbps: 128,
  previewOnly: false,
  lossless: false,
  artwork: DEAD,
};

const stylesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../styles');
const cssOf = (name: string) => readFileSync(resolve(stylesDir, `${name}.css`), 'utf8');

/** 取某个选择器的声明体（结构断言用，故意不引 CSS 解析器） */
function ruleBody(css: string, sel: RegExp): string {
  const m = css.match(new RegExp(`${sel.source}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
});

afterEach(() => {
  cleanup();
});

describe('Cover · src 合法性', () => {
  it('空 / 空白 / 非字符串 ⇒ 判为「没有封面」', () => {
    expect(coverSrcOf(undefined)).toBe('');
    expect(coverSrcOf(null)).toBe('');
    expect(coverSrcOf('')).toBe('');
    expect(coverSrcOf('   ')).toBe('');
    expect(coverSrcOf(42)).toBe('');
    expect(coverSrcOf({})).toBe('');
  });

  it('不可取的 scheme 一律拦下：javascript: / file: / about: / mailto:', () => {
    expect(coverSrcOf('javascript:alert(1)')).toBe('');
    expect(coverSrcOf('JaVaScRiPt:alert(1)')).toBe('');
    expect(coverSrcOf('file:///etc/passwd')).toBe('');
    expect(coverSrcOf('about:blank')).toBe('');
    expect(coverSrcOf('mailto:a@b.c')).toBe('');
  });

  it('放行 http(s) / data / blob，也放行同源相对路径（本地打包产物就是这种）', () => {
    expect(coverSrcOf(DEAD)).toBe(DEAD);
    expect(coverSrcOf('https://x.test/a.jpg')).toBe('https://x.test/a.jpg');
    expect(coverSrcOf('http://x.test/a.jpg')).toBe('http://x.test/a.jpg');
    expect(coverSrcOf('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(coverSrcOf('blob:https://x.test/uuid')).toBe('blob:https://x.test/uuid');
    /* vite dev 给 /src/assets/art/…，构建后是 /assets/…：拦掉等于让本地四张专辑封面集体失明 */
    expect(coverSrcOf('/src/assets/art/cover-mist.jpg')).toBe('/src/assets/art/cover-mist.jpg');
    expect(coverSrcOf('/assets/cover-abyss-1f2e3d.png')).toBe('/assets/cover-abyss-1f2e3d.png');
    /* 真·本地资产：data/music 里那几张打包封面必须是可取的，否则行内首屏就没图了 */
    expect(coverSrcOf(ART.mist)).toBe(ART.mist);
  });

  it('src 无效时只画占位，绝不留一个 src 为空的 <img>', () => {
    const { container } = render(<Cover src="" alt="" />);
    expect(container.querySelector('img')).toBeNull();
    const ghost = container.querySelector('.cover__ph');
    expect(ghost?.tagName).toBe('SPAN');
  });

  it('src 有效时正常出图，并带着调用点要的 id / className / alt', () => {
    const { container } = render(
      <Cover src={LIVE} alt="《夜航》专辑封面" id="mbArt" className="x" />,
    );
    const img = container.querySelector('img#mbArt.x');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(LIVE);
    expect(img?.getAttribute('alt')).toBe('《夜航》专辑封面');
    expect(container.querySelector('.cover__ph')).toBeNull();
  });
});

describe('Cover · 加载失败降级', () => {
  it('onError ⇒ <img> 整棵撤出渲染（不是 display:none），占位顶上同一块盒', () => {
    const { container } = render(<Cover src={DEAD} alt="" seed="audius:9OrQaKk" id="mbArt" />);
    const img = container.querySelector('img')!;
    expect(img).toBeDefined();

    fireEvent.error(img);

    /* 节点已从文档里摘掉 ⇒ 既没有残留的破图占位符，也没有一个还能再次触发的坏 img */
    expect(img.isConnected).toBe(false);
    expect(container.querySelector('img')).toBeNull();
    const ghost = container.querySelector('.cover__ph');
    expect(ghost?.getAttribute('data-cover')).toBe('ghost');
    /* id 跟着降级走：#mbArt 这类既有选择器不会因为「这次图挂了」就选不到东西 */
    expect(ghost?.getAttribute('id')).toBe('mbArt');
  });

  it('两种驱动方式行为一致：fireEvent.error / dispatchEvent / 直接调 img.onerror', () => {
    const drives = [
      (el: HTMLImageElement) => fireEvent.error(el),
      (el: HTMLImageElement) => el.dispatchEvent(new Event('error', { bubbles: true })),
      (el: HTMLImageElement) => el.dispatchEvent(new Event('error')),
      /* jsdom 里 React 不占用 img.onerror 属性位，测试可能直接手工调它 */
      (el: HTMLImageElement) => {
        expect(typeof el.onerror).toBe('function');
        el.onerror?.(new Event('error'));
      },
    ];
    for (const drive of drives) {
      const { container } = render(<Cover src={DEAD} alt="" seed="audius:9OrQaKk" />);
      const img = container.querySelector('img')!;
      expect(img).toBeDefined();
      /* 原生 dispatch 不经 RTL 的 act 包装，自己包一层，四种驱动方式走同一条判定 */
      act(() => drive(img));
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('.cover__ph')).not.toBeNull();
      cleanup();
    }
  });

  it('同一实例不重试同一坏 URL：再多次重渲染也不会把 img 插回去', () => {
    const { container, rerender } = render(<Cover src={DEAD} alt="" seed="audius:9OrQaKk" />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();

    /* 进度写入 / 切视图回来都会带新 props 重渲染：坏 URL 已记在 state 上，不再发起第二次取图 */
    for (let i = 0; i < 3; i++) {
      rerender(<Cover src={DEAD} alt="" seed="audius:9OrQaKk" hue={i * 10} />);
      expect(container.querySelectorAll('img')).toHaveLength(0);
      expect(container.querySelector('.cover__ph')).not.toBeNull();
    }
  });

  it('换成另一个 URL 时重新给一次机会（降级是针对这张 URL 的，不是针对组件的）', () => {
    const { container, rerender } = render(<Cover src={DEAD} alt="" />);
    fireEvent.error(container.querySelector('img')!);
    rerender(<Cover src={LIVE} alt="" />);
    expect(container.querySelector(`img[src="${LIVE}"]`)).not.toBeNull();
    /* 新地址再失败也照样降级，不会卡在上一条坏 URL 的判断上 */
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.cover__ph')).not.toBeNull();
  });
});

describe('Cover · 占位形态与无障碍语义', () => {
  it('hue 稳定：同 seed 两次渲染得到同一个色相与同一串渐变', () => {
    const a = render(<Cover src="" alt="" seed="audius:9OrQaKk" />);
    const b = render(<Cover src="" alt="" seed="audius:9OrQaKk" />);
    const ga = a.container.querySelector<HTMLElement>('.cover__ph')!;
    const gb = b.container.querySelector<HTMLElement>('.cover__ph')!;
    expect(ga.style.backgroundImage).toBe(gb.style.backgroundImage);
    expect(ga.dataset.hue).toBe(gb.dataset.hue);
    /* 与 lib/trackBridge 的 hueOf 同源 ⇒ 与 albumFaceOf().hue、刷新前后都对得上 */
    expect(Number(ga.dataset.hue)).toBe(hueOf('audius:9OrQaKk'));
    expect(ga.style.backgroundImage).toContain(`hsl(${hueOf('audius:9OrQaKk')} `);
  });

  it('不同 seed 得到不同色相（占位不是同一个灰块，能一眼区分曲目）', () => {
    const a = render(<Cover src="" alt="" seed="audius:9OrQaKk" />);
    const b = render(<Cover src="" alt="" seed="meting:42" />);
    expect(a.container.querySelector('.cover__ph')?.getAttribute('data-hue')).not.toBe(
      b.container.querySelector('.cover__ph')?.getAttribute('data-hue'),
    );
  });

  it('hue 归一化：越界与负数折回 0..359，显式 hue 优先于 seed', () => {
    const wrap = (props: CoverProps) =>
      render(<Cover src="" alt="" {...props} />).container.querySelector<HTMLElement>('.cover__ph')!;
    expect(wrap({ hue: 400 }).dataset.hue).toBe('40');
    expect(wrap({ hue: -20 }).dataset.hue).toBe('340');
    expect(wrap({ hue: 40 }).dataset.hue).toBe('40');
    expect(wrap({ hue: 100, seed: 'audius:9OrQaKk' }).dataset.hue).toBe('100');
    /* 两个都没给时落在中性色相，而不是 NaN 把整条渐变废掉 */
    const neutral = wrap({});
    expect(neutral.dataset.hue).toBe('212');
    expect(neutral.style.backgroundImage).toContain('linear-gradient');
  });

  it('占位是可解释的渐变而不是纯色块塌陷：两层叠色 + 调用点 style 仍可覆盖', () => {
    const { container } = render(<Cover src={null} alt="" seed="t1" style={{ borderRadius: 8 }} />);
    const ghost = container.querySelector<HTMLElement>('.cover__ph')!;
    const paint = ghost.style.backgroundImage;
    expect(paint).toContain('radial-gradient');
    expect(paint).toContain('linear-gradient');
    expect((paint.match(/hsl\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(ghost.style.borderRadius).toBe('8px');
  });

  it('纯装饰（alt=""）：img 与占位都是装饰，降级不会凭空造出一个可读元素', () => {
    const { container, rerender } = render(<Cover src={LIVE} alt="" />);
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('');
    fireEvent.error(container.querySelector('img')!);
    const ghost = container.querySelector<HTMLElement>('.cover__ph')!;
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.getAttribute('role')).toBeNull();
    expect(ghost.getAttribute('aria-label')).toBeNull();
    rerender(<Cover src={LIVE} alt="" />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('有意义的封面：降级后仍可被辅助技术读出同一个名字', () => {
    const { container } = render(<Cover src={DEAD} alt="《夜航》专辑封面" />);
    fireEvent.error(container.querySelector('img')!);
    const ghost = container.querySelector<HTMLElement>('.cover__ph')!;
    expect(ghost.getAttribute('role')).toBe('img');
    expect(ghost.getAttribute('aria-label')).toBe('《夜航》专辑封面');
    expect(ghost.getAttribute('aria-hidden')).toBeNull();
  });
});

describe('Cover · CSS 契约（新增规则只兜盒模型，不动主题基线）', () => {
  it('.cover__ph 脱流铺满父盒、不吃点击，且不带任何动画与滤镜', () => {
    const body = ruleBody(cssOf('base'), /\.cover__ph/);
    expect(body).not.toBe('');
    expect(body).toMatch(/position:\s*absolute/);
    expect(body).toMatch(/inset:\s*0/);
    expect(body).toMatch(/pointer-events:\s*none/);
    /* 兜底色走既有 token，不新调一处对比度基线 */
    expect(body).toMatch(/var\(--surface-2\)/);
    expect(body).not.toMatch(/animation/);
    expect(body).not.toMatch(/filter\s*:/);
    expect(body).not.toMatch(/transform\s*:/);
    expect(body).not.toMatch(/backdrop-filter/);
  });

  it('两个原本不是包含块的封面盒补了 position: relative（占位才有依附处）', () => {
    const player = cssOf('player');
    expect(ruleBody(player, /\.minibar__art/)).toMatch(/position:\s*relative/);
    expect(ruleBody(player, /\.lyrics__cover/)).toMatch(/position:\s*relative/);
    /* 尺寸仍是死值：占位换上去不会改行高 */
    expect(ruleBody(player, /\.minibar__art/)).toMatch(/width:\s*40px;\s*height:\s*40px/);
  });

  it('盘面占位只用静态 opacity 压暗，旋转层与标贴的属性一字未改', () => {
    const player = cssOf('player');
    const discGhost = ruleBody(player, /\.disc__spin > \.cover__ph/);
    expect(discGhost).toMatch(/opacity/);
    expect(discGhost).not.toMatch(/animation|filter\s*:|transform\s*:/);
    /* .disc__spin 仍然是「animation + will-change」那一份，没有新增第三处驱动 */
    const spin = ruleBody(player, /\.disc__spin/);
    expect(spin).toMatch(/will-change:\s*transform/);
    expect(spin).toMatch(/animation:\s*spin/);
    /* .disc__label 的静态绘制前提照旧 */
    const label = ruleBody(player, /(?:^|\n)\.disc__label/);
    expect(label).not.toMatch(/animation|filter\s*:|transform\s*:/);
  });
});

describe('Row · 列表行封面降级（集成）', () => {
  it('远端 artwork 取不到 ⇒ 行内不留破图，占位按 track.id 派生色相', () => {
    const track = toLocalTrack(REMOTE);
    const { container } = render(
      <Row track={track} position={3} playing={false} onPlay={() => {}} />,
    );
    const thumb = container.querySelector('.row__thumb')!;
    const img = thumb.querySelector('img')!;
    expect(img?.getAttribute('src')).toBe(DEAD);

    fireEvent.error(img);

    /* 破图不残留：整行没有任何 <img>，也就没有 alt 为空时那个小灰框 */
    expect(thumb.querySelector('img')).toBeNull();
    const ghost = thumb.querySelector<HTMLElement>('.cover__ph')!;
    expect(ghost).toBeDefined();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    /* seed 用的是 track.id（远端即 `source:id`），与 albumFaceOf().hue 同源 */
    expect(Number(ghost.dataset.hue)).toBe(hueOf(track.id));
    /* 占位脱流 ⇒ 行号仍按「后端没给 artwork」那一版排版，不跟着图挂没图跳动 */
    expect(thumb.querySelector('.row__num')?.textContent).toBe('03');
    /* 行本身的可点性与播报文本不受影响 */
    expect(container.querySelector('[data-track="audius:9OrQaKk"]')).not.toBeNull();
  });

  it('本地曲目照旧出图（同源相对路径没被 Cover 拦掉）', () => {
    const { container } = render(
      <Row track={TRACKS[0]} position={1} playing={false} onPlay={() => {}} />,
    );
    const img = container.querySelector('.row__thumb img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toContain('cover-');
    expect(container.querySelector('.row__thumb .cover__ph')).toBeNull();
  });
});

describe('VinylDisc · 唱片封面降级（集成）', () => {
  it('正常封面：绘制序仍是 [img, .disc__grooves, .disc__label]，标贴留在旋转层内', () => {
    const { container } = render(
      <VinylDisc art={LIVE} imgId="discArt" id="disc" alt="《夜航》专辑封面" seed="audius:9OrQaKk" />,
    );
    const spin = container.querySelector('.disc__spin')!;
    expect(Array.from(spin.children).map((el) => el.tagName.toLowerCase())).toEqual([
      'img',
      'span',
      'span',
    ]);
    expect(spin.children[0].id).toBe('discArt');
    expect(spin.children[1].className).toBe('disc__grooves');
    const label = spin.children[2];
    expect(label.className).toBe('disc__label');
    expect(label.parentElement).toBe(spin);
  });

  it('封面失败：img 撤出、旋转层不塌，占位顶在第一槽位且标贴位置不动', () => {
    const { container } = render(
      <VinylDisc art={DEAD} imgId="discArt" id="disc" alt="《夜航》专辑封面" seed="audius:9OrQaKk" />,
    );
    const spin = container.querySelector('.disc__spin')!;
    fireEvent.error(spin.querySelector('img')!);

    expect(spin.querySelector('img')).toBeNull();
    /* 顺序保持：封面槽位 → 纹路 → 标贴，overlay 混色仍只作用于下方的盘面占位 */
    const cls = Array.from(spin.children).map((el) => el.getAttribute('class'));
    expect(cls).toEqual(['cover__ph', 'disc__grooves', 'disc__label']);
    /* 旋转层还是那一个元素、ref 没换过（WAAPI 动画挂在它身上，换元素等于停转） */
    expect(spin.getAttribute('class')).toBe('disc__spin');
    expect(spin.querySelector('.disc__label')?.parentElement).toBe(spin);
    /* 占位带 hue 且顶得起整张盘面：脱流铺满 inset:0 的旋转层，父盒不会塌成 0 高 */
    const ghost = spin.querySelector<HTMLElement>('.cover__ph')!;
    expect(Number(ghost.dataset.hue)).toBe(hueOf('audius:9OrQaKk'));
    expect(ghost.style.backgroundImage).toContain('linear-gradient');
    /* 有意义的 alt 不因降级消失 */
    expect(ghost.getAttribute('role')).toBe('img');
    expect(ghost.getAttribute('aria-label')).toBe('《夜航》专辑封面');
    /* #discArt 仍在旋转层内，既有选择器口径不断 */
    expect(spin.querySelector('#discArt')).toBe(ghost);
  });

  it('远端压根没给 artwork ⇒ 画占位盘，而不是给 img 塞一个空 src（整页重取）', () => {
    const { container } = render(
      <VinylDisc art={undefined} imgId="discArt" id="disc" alt="《夜航》专辑封面" seed="audius:9OrQaKk" />,
    );
    const spin = container.querySelector('.disc__spin')!;
    expect(spin.querySelector('img')).toBeNull();
    expect(spin.children[0].getAttribute('class')).toBe('cover__ph');
  });

  it('播放器页（#disc）实测链路：#discArt 失败后盘面上不再有破图', () => {
    const { container } = renderApp('/');
    const spin = container.querySelector('#disc .disc__spin')!;
    const img = spin.querySelector('img#discArt');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(spin.querySelector('img')).toBeNull();
    const ghost = spin.querySelector<HTMLElement>('.cover__ph');
    expect(ghost).not.toBeNull();
    /* 本地曲目的 alt 是有意义的专辑封面，降级后照样读得出名字 */
    expect(ghost?.getAttribute('role')).toBe('img');
    expect(ghost?.getAttribute('aria-label')).toContain('专辑封面');
    /* 厂牌标贴依然跟盘一起转（在旋转层内） */
    expect(spin.querySelector('.disc__label')?.parentElement).toBe(spin);
  });
});
