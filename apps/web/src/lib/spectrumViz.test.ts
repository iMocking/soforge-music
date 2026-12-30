import { describe, expect, it } from 'vitest';
import {
  SPECTRUM_DEFAULTS,
  barGeometry,
  barHeightPx,
  barRadius,
  buildPalette,
  createSpectrumEngine,
  parseTokenColor,
  playedHeadIndex,
  rgbaString,
  type SpectrumEngine,
} from './spectrumViz';
import { barCountForWidth } from './wave';

/**
 * 频谱内核（`design/scripts/viz.js` 的落码版）的数值契约。
 *
 * 分带来自注入点 `read`，所以这里完全不碰 Web Audio 与 DOM——真源接线由
 * `audioEngine.test.ts` 与 `components/SpectrumCanvas.test.tsx` 各自负责。
 * 画布用最小假上下文顶替（jsdom 的 `getContext('2d')` 返回 null，见组件测试的说明）。
 */

/** 造一个每次喂固定谱形的 read；fill 可以是函数（按档给值） */
function feeder(fill: number | ((out: Float32Array, frame: number) => number)) {
  let frame = 0;
  return {
    hits: () => frame,
    read: (out: Float32Array) => {
      frame += 1;
      const v = typeof fill === 'function' ? fill(out, frame) : fill;
      out.fill(v);
      return true;
    },
  };
}

function engine(fill: number | ((out: Float32Array, frame: number) => number), w = 1036, h = 46): SpectrumEngine {
  const f = feeder(fill);
  const e = createSpectrumEngine({ read: f.read });
  e.setViewport(w, h, 1);
  return e;
}

/** 把内核推 n 帧（live 默认按「在播」） */
function pump(e: SpectrumEngine, n: number, live = true, dt = 16): void {
  for (let i = 0; i < n; i++) e.advance(dt, live);
}

/** 最小可用的 2d 上下文：只记画布调用与参数，不做光栅化 */
function fakeCtx() {
  const calls = { roundRect: 0, fillRect: 0, clearRect: 0, gradient: 0, stops: 0, lighter: 0 };
  const styles: string[] = [];
  const args: Array<[number, number, number, number, number]> = [];
  const ctx = {
    setTransform: () => {},
    clearRect: () => {
      calls.clearRect += 1;
    },
    beginPath: () => {},
    roundRect: (x: number, y: number, w: number, h: number, r: number) => {
      calls.roundRect += 1;
      args.push([x, y, w, h, r]);
    },
    fill: () => {
      styles.push(String(ctx.fillStyle));
    },
    fillRect: () => {
      calls.fillRect += 1;
    },
    save: () => {},
    restore: () => {
      ctx.globalCompositeOperation = 'source-over';
    },
    createLinearGradient: () => {
      calls.gradient += 1;
      return { addColorStop: () => { calls.stops += 1; } };
    },
    fillStyle: '' as unknown,
    globalCompositeOperation: 'source-over',
  };
  /* 合成模式在 save/restore 之外改了要记账：bloom 那一趟必须是 lighter，否则柱子不发光 */
  let composite = 'source-over';
  Object.defineProperty(ctx, 'globalCompositeOperation', {
    get: () => composite,
    set: (v: string) => {
      if (v === 'lighter') calls.lighter += 1;
      composite = v;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, styles, args };
}

describe('spectrumViz · 取色（canvas 不吃 var()）', () => {
  it('认 rgb()/rgba() 两种写法，第四项是令牌自带的 alpha', () => {
    expect(parseTokenColor('rgb(255, 128, 0)')).toEqual([255, 128, 0, 1]);
    expect(parseTokenColor('rgba(255, 128, 0, 0.5)')).toEqual([255, 128, 0, 0.5]);
    /* 现代空格语法（无逗号）也要解得开，Safari 的 computed value 就是这么给的；
       alpha 允许 `40%` 写法，除回 0..1 才能直接乘 */
    expect(parseTokenColor('rgb(255 128 0 / 40%)')).toEqual([255, 128, 0, 0.4]);
  });

  it('认 --wave-idle 那种 color(srgb … / a)：分量 0..1 要放大，alpha 要留住', () => {
    /* 只认 rgb() 会掉进 128 灰兜底，暖调皮肤的静止底就变成中性灰了 */
    expect(parseTokenColor('color(srgb 0.51 0.545 0.592 / 0.62)')).toEqual([130, 139, 151, 0.62]);
  });

  it('解不开的串退回中性灰（不抛、不画成透明）', () => {
    expect(parseTokenColor('')).toEqual([128, 128, 128, 1]);
    expect(parseTokenColor('var(--nope)')).toEqual([128, 128, 128, 1]);
    expect(parseTokenColor('hsl(210 90% 60%)')).toEqual([128, 128, 128, 1]);
  });

  it('rgbaString 把令牌自带的 alpha **乘**进来，不是覆盖', () => {
    const idle = parseTokenColor('color(srgb 0.51 0.545 0.592 / 0.62)');
    /* .55 × .62 = .341；写成覆盖会得到 .55，静止底比设计稿读起来重得多 */
    expect(rgbaString(idle, 0.55)).toBe('rgba(130,139,151,0.341)');
    expect(rgbaString([10, 20, 30, 1], 0.5)).toBe('rgba(10,20,30,0.5)');
  });

  it('buildPalette 每个令牌只解析一次，未播柱保留 --wave-idle 原色（含其 alpha）', () => {
    const reads: string[] = [];
    const table: Record<string, string> = {
      '--accent-lo': 'rgb(20, 30, 40)',
      '--accent': 'rgb(60, 130, 246)',
      '--accent-hi': 'rgb(120, 180, 255)',
      '--wave-idle': 'color(srgb 0.51 0.545 0.592 / 0.62)',
    };
    const pal = buildPalette({ theme: 'onyx', accent: 'amber' }, (name) => {
      reads.push(name);
      return table[name] ?? '';
    });
    expect(reads).toEqual(['--accent-lo', '--accent', '--accent-hi', '--wave-idle']);
    /* --wave-play / --wave-head 就是 --accent / --accent-hi（tokens.css:323），不再发探针 */
    expect(pal.barMid).toBe('rgba(60,130,246,0.9)');
    expect(pal.head).toBe('rgba(120,180,255,1)');
    expect(pal.barUnplayed).toBe('rgba(130,139,151,0.62)');
    expect(pal.barIdle).toBe('rgba(130,139,151,0.341)');
    expect(pal.light).toBe(false);
    /* 暗底用强调色发光，浅底（linen）换深色档，否则整排发白 */
    expect(pal.glowTint).toEqual([60, 130, 246, 1]);
    const linen = buildPalette({ theme: 'linen', accent: 'amber' }, (name) => table[name] ?? '');
    expect(linen.light).toBe(true);
    expect(linen.glowTint).toEqual([20, 30, 40, 1]);
  });
});

describe('spectrumViz · 几何（与 CSS 那排竖条逐条对齐）', () => {
  it('播放头档位：设计稿实测锚点 10%/50%/90% → 5/29/52（n=58）', () => {
    expect([playedHeadIndex(58, 0.1), playedHeadIndex(58, 0.5), playedHeadIndex(58, 0.9)]).toEqual([5, 29, 52]);
    expect(playedHeadIndex(58, 0)).toBe(0);
    expect(playedHeadIndex(58, 1)).toBe(57);
    /* 没接进度（负数 / 非数）= 整排按已播着色，不是「停在 0」 */
    expect(playedHeadIndex(58, -1)).toBe(57);
    expect(playedHeadIndex(58, NaN)).toBe(57);
    expect(playedHeadIndex(0, 0.5)).toBe(-1);
  });

  it('条宽按 CSS flex 分配（n 根条 + n−1 个缝），不是 pitch − gap', () => {
    const { gap, barWidth, step } = barGeometry(358, 58, SPECTRUM_DEFAULTS.gapPx);
    expect(gap).toBe(2);
    expect(barWidth).toBeCloseTo((358 - 57 * 2) / 58, 6);
    expect(step).toBeCloseTo(barWidth + 2, 6);
    /* pitch − gap 的老写法少摊一个 gap/n，这里差 0.034px：并排看得出两种东西 */
    expect(barWidth).not.toBeCloseTo(358 / 58 - 2, 4);
    /* 条数极密时缝不能吃掉半条音高（窄档兜底） */
    expect(barGeometry(20, 190, 2).gap).toBe(0.5);
  });

  it('柱高：v=0 落在 minH、v=1 落满，越界夹住', () => {
    const { minH } = SPECTRUM_DEFAULTS;
    expect(barHeightPx(23, 0, minH)).toBeCloseTo(23 * minH, 9);
    expect(barHeightPx(23, 1, minH)).toBe(23);
    expect(barHeightPx(23, 5, minH)).toBe(23);
    expect(barHeightPx(23, NaN, minH)).toBeCloseTo(23 * minH, 9);
  });

  it('胶囊圆角取条宽与柱高的一半之小（超过会变成药丸头）', () => {
    expect(barRadius(4, 40)).toBe(2);
    expect(barRadius(4, 3)).toBe(1.5);
  });

  it('条数仍走 lib/wave 那一根轴：1036px → 162 根（与设计稿桌面读数一致）', () => {
    expect(barCountForWidth(1036)).toBe(162);
    const e = engine(0.5, 1036, 46);
    expect(e.n).toBe(162);
    expect(e.width).toBe(1036);
    /* 位图 = CSS 尺寸 × dpr；dpr 受 maxDpr 帽住 */
    expect(e.dpr).toBe(1);
    expect(e.bitmapWidth).toBe(1036);
  });

  it('量不到尺寸就不接管：过窄、0、非数都返回 false', () => {
    const e = createSpectrumEngine({ read: () => true });
    expect(e.setViewport(6, 46, 1)).toBe(false);
    expect(e.setViewport(400, 4, 1)).toBe(false);
    expect(e.setViewport(NaN, 46, 1)).toBe(false);
    expect(e.n).toBe(0);
  });

  it('dpr 双帽：先听 maxDpr，再听像素预算，地板是 1', () => {
    const e = createSpectrumEngine({ read: () => true });
    e.setViewport(1036, 46, 3);
    expect(e.dpr).toBe(SPECTRUM_DEFAULTS.maxDpr);
    /* 1200×600：dpr 2 要 2.88e6 px > 预算 2.5e6 ⇒ 退到 1.5（1.62e6）——预算比 maxDpr 先到 */
    const mid = createSpectrumEngine({ read: () => true });
    mid.setViewport(1200, 600, 2);
    expect(mid.dpr).toBe(1.5);
    /* 2560×1400 连 dpr 1 都超预算：阶梯只降 dpr，不降画布本身（地板 1，与设计稿同式） */
    const big = createSpectrumEngine({ read: () => true });
    big.setViewport(2560, 1400, 2);
    expect(big.dpr).toBe(1);
    expect(big.bitmapWidth).toBe(2560);
  });
});

describe('spectrumViz · AGC 与冷启动', () => {
  it('首帧就按本档自身电平起算（播种），不等 AGC 爬三秒', () => {
    const e = engine(0.5);
    expect(e.advance(16, true)).toBe(true);
    const first = e.heights()[0];
    /* 未播种时 presence = (0.003+0.0099)/0.3 ≈ 0.043，柱高只有 0.016——表现为「刚切歌几秒频谱是死的」 */
    expect(first).toBeGreaterThan(0.2);
    expect(first).toBeLessThan(0.4);
  });

  it('恒定谱形不产生脉冲：整排等高，读得出「没有节奏」而不是「一直在抖」', () => {
    const e = engine(0.5);
    pump(e, 120, true);
    const h = e.heights();
    const set = new Set<number>();
    for (let i = 0; i < h.length; i++) set.add(Number(h[i].toFixed(4)));
    expect(set.size).toBe(1);
    /* 也不会趴平：绝对电平项在（absW=0.82 是主项） */
    expect(Number([...set][0])).toBeGreaterThan(0.4);
  });

  it('onsetGate 起作用：小幅上浮不算拍点，真起振才算', () => {
    let v = 0.5;
    const e = engine(() => v);
    pump(e, 60, true);
    const flat = Number(e.heights()[0]);
    v = 0.52;
    pump(e, 1, true);
    /* dz ≈ 0.2，远小于 1.2 ⇒ 阈值把它拒了：脉冲项恰好为 0，于是逐档严格等高。
       柱高会因为绝对电平项挪一点（0.024），那是 shape 在跟，不是「整排齐抬」 */
    const tiny = e.heights();
    expect(Number(tiny[0])).toBe(Number(tiny[tiny.length - 1]));
    expect(Math.abs(Number(tiny[0]) - flat)).toBeLessThan(0.05);

    v = 0.9;
    pump(e, 1, true);
    /* 强起振：脉冲按「低频吃满、高频吃四成」叠上去，两端必须拉开 */
    const hit = e.heights();
    expect(hit[0]).toBeGreaterThan(hit[hit.length - 1] + 0.05);
  });

  it('读不到谱（无 analyser / 建图失败）⇒ advance 为假，调用方交还静态柱', () => {
    const e = createSpectrumEngine({ read: () => false });
    e.setViewport(600, 46, 1);
    expect(e.advance(16, true)).toBe(false);
    expect(e.ok).toBe(true);
  });
});

describe('spectrumViz · 平滑与暂停回落', () => {
  it('暂停时柱高按 decay 落回、底高换静止档：缓动躺平成平带，不留在高位也不一帧砸平', () => {
    const e = engine(0.5);
    e.setEnvelope(Array.from({ length: 64 }, () => 0.8));
    pump(e, 80, true);
    const playing = Number(e.heights()[0]);
    expect(playing).toBeGreaterThan(0.2);
    /* 在出声 ⇒ 静止因子为 0，底高仍是 minH */
    expect(e.restMix).toBe(0);

    pump(e, 1, false);
    const first = Number(e.heights()[0]);
    /* 一帧之内既没躺平也没掉光：过渡才是「落回」 */
    expect(first).toBeLessThan(playing);
    expect(first).toBeGreaterThan(playing * 0.5);
    expect(e.restMix).toBeGreaterThan(0);
    expect(e.restMix).toBeLessThan(1);

    pump(e, 120, false);
    const settled = Number(e.heights()[0]);
    /* 旧口径是「暂停 = 定格成这首歌的波形」（envMix→1 ⇒ 柱高落回 0.8 的包络脸），
       与「暂停即平直」冲突：现在包络不再顶上来，柱高收敛到 0，平带来自满档的静止底高 */
    expect(settled).toBeLessThan(0.01);
    expect(e.restMix).toBeGreaterThan(0.999);

    /* 恢复播放 ⇒ 静止因子退回 0，实时谱重新说话（不是一条再也鼓不起来的带子） */
    pump(e, 80, true);
    expect(e.restMix).toBeLessThan(0.001);
    expect(Number(e.heights()[0])).toBeGreaterThan(0.2);
  });

  it('静止满档画出来是一排等高胶囊（这一行读成平带）', () => {
    const e = engine(0.5);
    pump(e, 80, true);
    const liveArgs = fakeCtx();
    e.paint(liveArgs.ctx, buildPalette({ theme: 'onyx', accent: 'amber' }, () => 'rgb(1,2,3)'));
    /* 对照臂：在播时柱高参差不齐，否则下面的「等高」断言可以永远成立 */
    const liveHeights = liveArgs.args.map((a) => a[3]);
    expect(Math.max(...liveHeights) - Math.min(...liveHeights)).toBeGreaterThan(4);

    pump(e, 200, false);
    const { ctx, args } = fakeCtx();
    e.paint(ctx, buildPalette({ theme: 'onyx', accent: 'amber' }, () => 'rgb(1,2,3)'));
    const rest = args.map((a) => a[3]);
    /* 梳齿之外还剩几根已播/未播柱（floor 随静止因子收到 0，分色进度反馈不能被跳过），
       但它们与梳齿同高 ⇒ 整排一条直线 */
    expect(rest.length).toBeGreaterThan(e.n);
    expect(Math.max(...rest) - Math.min(...rest)).toBeLessThan(0.05);
    expect(rest[0]).toBeCloseTo(SPECTRUM_DEFAULTS.restMinH * 46, 6);
  });

  it('冻结静帧只摆「在出声」那一态：摆完底高回 minH、柱形是包络', () => {
    const e = engine(0.5);
    e.setEnvelope(Array.from({ length: 64 }, () => 0.8));
    pump(e, 80, true);
    /* 先落到暂停态，再摆静帧：静止因子必须归零，否则静帧带着压平的底高 */
    pump(e, 120, false);
    expect(e.restMix).toBeGreaterThan(0.999);
    e.poseStill();
    expect(e.restMix).toBe(0);
    expect(Number(e.heights()[0])).toBeCloseTo(0.8, 6);
  });

  it('没有包络时暂停就按 decay 收敛到 minH 之下', () => {
    const e = engine(0.5);
    pump(e, 80, true);
    pump(e, 120, false);
    expect(Number(e.heights()[0])).toBeLessThan(0.01);
  });

  it('后台标签页回来的那一帧整帧丢掉：不推状态，也不跳变', () => {
    const e = engine(0.5);
    pump(e, 30, true);
    const before = Number(e.heights()[0]);
    expect(e.advance(4000, true)).toBe(true);
    expect(Number(e.heights()[0])).toBeCloseTo(before, 9);
  });

  it('起振快、回落慢（attack>release）：同一目标值上行比下行更接近', () => {
    const e = engine(0.5);
    pump(e, 1, true);
    const up = Number(e.heights()[0]);
    pump(e, 1, true);
    expect(Number(e.heights()[0])).toBeGreaterThan(up);
    /* 满幅到静止那一帧只掉 release 的比例，掉太多拍间就空了 */
    e.reset();
    pump(e, 40, true);
    const high = Number(e.heights()[0]);
    pump(e, 1, false);
    expect(Number(e.heights()[0])).toBeGreaterThan(high * 0.8);
  });
});

describe('spectrumViz · 降级阶梯（DPR → 条数减半 → 停画）', () => {
  it('连续超帧预算才降档；一帧好帧只回冲一个计数，不清零', () => {
    const e = engine(0.5, 1036, 46);
    pump(e, SPECTRUM_DEFAULTS.slowFrames - 1, true, 40);
    expect(e.degraded).toBe(0);
    expect(e.stats.slow).toBe(SPECTRUM_DEFAULTS.slowFrames - 1);
    pump(e, 1, true, 5);
    /* 29 → 28：毛刺要攒满 slowFrames 次才砸得下画质，回落一帧只扣一帧 */
    expect(e.stats.slow).toBe(SPECTRUM_DEFAULTS.slowFrames - 2);
    pump(e, 2, true, 40);
    expect(e.degraded).toBe(1);
    /* 降档 1：DPR 压到 1，条数不变 */
    e.setViewport(1036, 46, 2);
    expect(e.dpr).toBe(1);
    expect(e.n).toBe(162);
  });

  it('降档 2 条数减半，降档 3 停画并交出这一行', () => {
    const e = engine(0.5, 1036, 46);
    pump(e, SPECTRUM_DEFAULTS.slowFrames * 2, true, 40);
    expect(e.degraded).toBe(2);
    e.setViewport(1036, 46, 1);
    expect(e.n).toBe(81);
    pump(e, SPECTRUM_DEFAULTS.slowFrames, true, 40);
    expect(e.degraded).toBe(3);
    expect(e.ok).toBe(false);
    expect(e.advance(16, true)).toBe(false);
  });

  it('换曲 reset 之后 AGC 与脉冲清零，柱形回到未播种', () => {
    const e = engine(0.5);
    pump(e, 40, true);
    expect(Number(e.heights()[0])).toBeGreaterThan(0.3);
    e.reset();
    expect(Number(e.heights()[0])).toBe(0);
    /* 下一首的第一帧仍然要立刻有内容（播种路径不是一次性的） */
    expect(e.advance(16, true)).toBe(true);
    expect(Number(e.heights()[0])).toBeGreaterThan(0.2);
  });
});

describe('spectrumViz · 画法', () => {
  it('静档只画梳齿：n 根一次，不逐根重复', () => {
    const e = engine(0.5);
    const { ctx, calls } = fakeCtx();
    /* 还没 advance 过：out 全 0，低于 drawFloor 的柱子一律不画 */
    e.paint(ctx, buildPalette({ theme: 'onyx', accent: 'amber' }, () => 'rgb(1,2,3)'));
    expect(calls.roundRect).toBe(e.n);
    expect(calls.clearRect).toBe(1);
    /* 没有低频能量就不该有 bloom 那一趟 */
    expect(calls.lighter).toBe(0);
  });

  it('已播/未播分两趟画，播放头那一根单独再画一次', () => {
    const e = engine(0.5);
    pump(e, 60, true);
    e.setProgress(0.5);
    const { ctx, calls, styles } = fakeCtx();
    const pal = buildPalette({ theme: 'onyx', accent: 'amber' }, (n) =>
      n === '--wave-idle' ? 'color(srgb 0.5 0.5 0.5 / 0.6)' : 'rgb(9, 9, 9)',
    );
    e.paint(ctx, pal);
    /* 梳齿 n 根 + 已播/未播各一遍（每根恰好第二次）+ 播放头再来一次 + bloom 一遍 */
    expect(calls.roundRect).toBe(3 * e.n + 1);
    const at = (s: unknown) => styles.indexOf(String(s));
    expect(styles[0]).toBe(pal.barIdle);
    /* 已播那趟吃的是缓存渐变对象（不是每根重建），顺序必须是梳齿 → 未播 → 已播 → 头 → bloom */
    expect(at(pal.barUnplayed)).toBeGreaterThan(0);
    expect(at('[object Object]')).toBeGreaterThan(at(pal.barUnplayed));
    expect(at(pal.head)).toBeGreaterThan(at('[object Object]'));
    expect(calls.lighter).toBe(1);
    /* 渐变跨整个胶囊（两端深、中间浅），且一帧只建一次 */
    expect(calls.gradient).toBe(1);
    expect(calls.stops).toBe(3);
  });

  it('没有进度时整排按已播着色（不画未播那一趟）', () => {
    const e = engine(0.5);
    pump(e, 30, true);
    e.setProgress(NaN);
    const { ctx, styles } = fakeCtx();
    const pal = buildPalette({ theme: 'onyx' }, () => 'rgb(9, 9, 9)');
    e.paint(ctx, pal);
    expect(styles).not.toContain(pal.barUnplayed);
  });

  it('低频能量起来才有 bloom，且叠加上限不超过 bloomGain', () => {
    const loud = engine(0.95);
    pump(loud, 60, true);
    expect(loud.glowAmount()).toBeGreaterThan(0);
    expect(loud.glowAmount()).toBeLessThanOrEqual(SPECTRUM_DEFAULTS.bloomGain);
    const { ctx, calls } = fakeCtx();
    loud.paint(ctx, buildPalette({ theme: 'onyx' }, () => 'rgb(9, 9, 9)'));
    /* 发光是对同一批柱形再走一遍 lighter，不铺矩形底——扩边会把 2px 条距吃掉，
       整排糊成一条带，圆角一裁就读成「柱子后面有块底板」 */
    expect(calls.lighter).toBe(1);
    expect(calls.fillRect).toBe(0);

    /* 对照臂：安静段 bass 在 glowRef 之下，那一趟必须完全不跑 */
    const quiet = engine(0.05);
    pump(quiet, 60, true);
    expect(quiet.glowAmount()).toBe(0);
    const q = fakeCtx();
    quiet.paint(q.ctx, buildPalette({ theme: 'onyx' }, () => 'rgb(9, 9, 9)'));
    expect(q.calls.lighter).toBe(0);
  });

  it('胶囊圆角永远不超过条宽/柱高之半（细柱满幅也不戳出上下端）', () => {
    const e = engine(0.95);
    pump(e, 40, true);
    const { ctx, args } = fakeCtx();
    e.paint(ctx, buildPalette({ theme: 'onyx' }, () => 'rgb(9, 9, 9)'));
    expect(args.length).toBeGreaterThan(0);
    for (const [, , w, h, r] of args) {
      expect(r).toBeLessThanOrEqual(w / 2 + 1e-9);
      expect(r).toBeLessThanOrEqual(h / 2 + 1e-9);
    }
    /* 桌面 1036px / 162 根：条宽 4.41px，圆角由条宽封顶而不是由柱高 */
    expect(Math.max(...args.map((a) => a[4]))).toBeCloseTo(barGeometry(1036, e.n, SPECTRUM_DEFAULTS.gapPx).barWidth / 2, 9);
    /* 兜底路径也验一次：没有 roundRect 的老浏览器退化成方角，不能整块不画 */
    const legacy = { ...fakeCtx().ctx, roundRect: undefined } as unknown as CanvasRenderingContext2D;
    const legacyCalls = { fillRect: 0 };
    (legacy as unknown as { fillRect: () => void }).fillRect = () => {
      legacyCalls.fillRect += 1;
    };
    e.paint(legacy, buildPalette({ theme: 'onyx' }, () => 'rgb(9, 9, 9)'));
    expect(legacyCalls.fillRect).toBeGreaterThan(0);
  });
});
