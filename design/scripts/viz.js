/* ==========================================================================
   SOFORGE MUSIC · 频谱可视化实验台（Canvas 2D）

   设计稿专用：在**真实 Web Audio 分析链**上验证「柱状频谱 + 低频脉冲/发光」的形态与参数。
   确认效果后，本文件的 §分带 §AGC §平滑 §取色 §降级 五段算法原样搬进
   `apps/web/src/lib/spectrumViz.ts` + `components/SpectrumCanvas.tsx`，
   只有 §实验台面板 这一段是设计稿专属、不落码。

   两条数据通路：
     analyser  本机音频文件 / 流地址 → MediaElementSource → gain → destination
                                              └→ gain → analyser（旁路，不回接 destination）
               ⇒ 真 FFT。file: 走 Object URL 必然同源；http(s) 流地址会撞跨域污染，
                  面板会把「污染」显式报出来——这正是 apps/web 里 redirect 型取流的那条风险。
     synth     没有音源时的**演示谱形**（按拍点合成底鼓/贝斯/踩镲/铺底），
               界面上明写「演示谱形（非真实 FFT）」，不冒充真读数。

   两条画法：bars（对数分带柱状）/ wave（时域示波器）。
   ========================================================================== */
(function () {
  'use strict';

  /* ============================== 参数 ==============================
     与 apps/web 现有真源对齐的项都在注释里点了出处；带 ★ 的是本实验新调的。 */
  var P = {
    /* 分带边界：与 lib/wave.ts 的 WAVE_BAND_HZ_LO/HI 同一对数 */
    loHz: 30, hiHz: 9000,
    /* ★ 条数与条宽都对齐 CSS 音浪：桌面 `buildWave` 是 max(56, min(190, round(w / 6.4)))
       （scripts/app.js:256），手机端是 max(44, min(120, round(w / 6.2)))（scripts/mobile.js:252）。
       同音高同条距，频谱条带和进度条读起来才是同一种柱子，而不是并排两套形制。 */
    pitch: 6.4, minBars: 56, maxBars: 190, gapPx: 2,

    /* analyser：沿用 audioEngine.ts buildGraph 的读数（含注释里那条调参理由） */
    fftSize: 2048, smoothing: 0.6, minDb: -85, maxDb: -10,
    /* 斜率补偿，同 audioEngine.ts tiltOf：把低频从 byte 饱和区拉回来，不是为「看起来平」 */
    tiltExp: 0.25, tiltRefHz: 1000, tiltMax: 2.2,

    /* 平滑：起振快、回落慢（useAudioLevels 的 BAND_ATTACK/BAND_RELEASE ★ 回落略调快） */
    attack: 0.5, release: 0.16,
    /* 暂停/切歌未就绪时每帧向 0 收敛，而不是瞬掉（DECAY） */
    decay: 0.86,

    /* 每档自校准 AGC，系数同 useAudioLevels（真机读数支撑的那套） */
    agcMeanK: 0.006, agcDevK: 0.02, agcDevRel: 0.06, agcDevAbs: 0.008,
    /* ★ 独立频谱要全刻度动态，所以用「落在 [lo,hi] 就铺满 0..1」的线性映射，
       而不是进度条那套 0.5 上下 ±16% 的小摆幅。柱高吃两项：绝对档（v 在 [absFloor,absHi]
       的位置）给「谁在响」，相对项（z）给「比这一档平时响多少」的活气。
       配对 A/B 见文末「自检配方」：真谱回放、rAF 停摆、`rep.idx` 归零后各跑 900 帧、
       n=162 档按索引三等分；档均值 = 该档逐帧 h.out 的时间均值，反差 = 三档 max−min，
       r = 逐档 out 均值对逐档 raw 均值的 Pearson 相关，顶格 = 整排最高值 ≥0.999 的帧占比。
       原始折叠三档 .356/.298/.198（反差 .158）：
         absW=0    → .248/.226/.225，反差塌到 .023、r .777，12.3% 的帧×档 out<0.05（死柱）
         absW=0.82 → .468/.394/.308，反差 .160、r .990、死柱 3.9%、活动量 .0295、顶格 3.3%
         absW=1    → .516/.432/.327，反差 .189、r .991、活动量 .0293，但 p95 已经 1.000、
                     顶格 14.3%——强拍整排被削平，反而丢细节
       绝对项是主、相对项是辅；留一点 z 项也让绝对电平被压扁的素材（响度正常但频段能量
       分布偏斜）还有起伏，那一条本夹具测不出来，标为未证。 */
    absW: 0.82, absFloor: 0.06, absHi: 0.72,
    zLo: 0.15, zHi: 3.6,
    presenceRef: 0.3,
    /* 拍点脉冲：低频几档的正向 z 增量（同 PULSE_BANDS / ONSET_STEP_CAP）；
       onsetGate 是这一版新加的阈值——同一条 96bpm 真谱回放、rAF 停摆、900 帧（n=162）：
       不设阈值有 77.1% 的帧 pulse > 0.2（均值 .471、发光层均值 .267、顶格 8.7%），
       等于一直在亮，「起拍那一击」就没了；1.2 降到 32.7%（均值 .194、发光 .127、顶格 3.3%），
       而脉冲峰值只从 .975 掉到 .939——尖峰保住了，常亮没了。中间档 0.8 是 44.2% / .272。
       pulseRef 相应放宽到实测能压出尖峰的值。 */
    pulseBands: 4, pulseRef: 0.55, onsetGate: 1.2, onsetCap: 6, fluxAttack: 0.65, fluxRelease: 0.14,
    /* ★ 谱形吃大头、脉冲吃小头：进度条是 0.5/0.55，频谱的「谁在响」本身就是要看的。
       同一条真谱回放、rAF 停摆、各跑 900 帧、取每帧整排最高值（n=162）：
         0.82 / 0.55 → p50 .660 · p95 .896 · 顶格 0%，段均值 .444/.370/.286，活动量 .0338
         1.00 / 0.25 → p50 .750 · p95 .982 · 顶格 3.3%，段均值 .468/.394/.308，活动量 .0295
         1.00 / 0.55 → p50 .789 · p95 1.000 · 顶格 11.3%，段均值 .520/.435/.337，活动量 .0377
       脉冲项抬的是整排（低档权重 1.0、高档 0.4），所以 pulseMix 越大越像「整体闪」而不是
       「柱子在跳」：活动量确实涨了 .008，代价是顶格从 3.3% 冲到 11.3%。定 1.0 / 0.25。 */
    shapeMix: 1.0, pulseMix: 0.25,

    /* 画法 */
    bars: true, wave: false,
    mirror: null,            /* null = 按挂载位定（舞台贴底、条带居中） */
    minH: 0.16,              /* 静档留一小截：CSS 竖条是 16% + v·84%（scripts/app.js:266），同形制 */
    peakOn: false, peakFall: 0.985,   /* CSS 那版没有峰值帽，默认关；实验台可开回来对照 */
    /* 舞台挂载位是**背景层**：柱色必须整体压淡、且越高越淡。不压的话满幅不透明柱墙
       会把当前歌词行、音质徽标、传输图标整片盖掉（首轮截图实测不可读）。
       前景条带（现在视图 / Dock）不吃这两项。 */
    stageAlpha: 0.34, stageFade: 0.42,
    /* 低频发光：舞台铺一整块径向渐变（它本来就是背景层），条带挂载位只贴着柱身做 bloom
       （见 drawHost 的 bloom 段）——整块矩形压在进度条那一行上会读成「底板」。 */
    glow: 1, glowRef: 0.16, glowGain: 0.5, glowScale: 0.012,
    bloomGain: 0.5,   /* 条带 bloom 的叠加上限：对同一批柱形再走一遍 lighter，不扩边、不铺底 */

    /* ★ 波浪线形态的律动（`data-wave="line"` 时接管 `.wave` 那一行）。
       参考图（1296×660，底部波形带）逐列量过：648 列里 69% 贴着同一条地板、上下起伏 ≤1px，
       其余是稀疏的圆头峰（最高一座在 x≈6–15%），描边 1–2px，没有面积填充、也没有宽光晕。
       所以形制是「一条贴地的线 + 向上起峰」，不是绕中线对称的锯齿，也不是柱排压扁。
       峰形全部按**可画高度的分数**给（不是 SVG 那版的 viewBox 百分数），于是行高从 46 降到
       26（`.dock--slim`）时峰自己缩，不用另配一档。
       信号来源：地图吃曲目振幅包络（Prog.env，横轴＝时间），实时读数只在播放头附近把线
       往上推（`shim` × 半径 `liveW`，取 max 所以永远只加不减）。首版曾直接吃分带读数，
       横轴变成频率，于是画出来是一条频谱斜坡——峰太密、贴地率只剩 14%，读不出参考图那条稀疏波形。
       颜色只有一种：底色 `--wave-idle`。已播/未播分色与那层 lighter 光晕按用户要求撤掉，
       这一行不再盖高亮主题色（播放头那一点仍用 --accent-hi，是唯一的位置线索）。 */
    ridge: {
      on: true,
      pitch: 3, minSteps: 60, maxSteps: 320,   /* 采样列密度：线要连续，比柱子密得多（与示波器同式） */
      pad: 3, rest: 1.6,                       /* 峰顶留白 / 贴地那一截（px，让描边不被裁） */
      /* 地板残高 floorF、起峰的软阈值 soft、峰顶占比 peakF、峰形幂 pow、实时推高比 shim。 */
      soft: 0.62, floorF: 0.05, peakF: 0.90, pow: 1.6,
      shim: 0.6,                               /* 播放头那一截的实时推高比（只在 liveW 内生效） */
      liveW: 0.2,                              /* 实时推高的衰减半径，占行宽比例 */
      jit: 0.12,                               /* ±12% 确定性抖动，免得整排等高像梳子 */
      ripple: 1.6, rippleLen: 46, rippleRate: 0.9, rippleFlat: 0.30, rippleFloor: 0.45,
      bassLift: 2.2, bassMax: 6,               /* 低频抬整条地基（px，封顶 bassMax，峰高自己让） */
      w: 1.5,                                  /* 与 player.css:229 `.wave__path--idle` 同值 */
      headR: 2.6
    },

    /* 这一行的柱色按播放头分已播/未播（进度语义仍挂在这条线上，只是 seek 本身
       搬到了右栏的 #seekLine，见 app.js `bindSeek`）。envRate 是包络混合的每帧逼近系数
       （60fps 下 τ≈250ms，与 P.decay 同为帧基）——**现在它只服务「关动效 + 真在出声」
       那一定格帧**：暂停不再回落到振幅包络，而是躺平成一条平带（见下面的 restMinH / restRate）。 */
    envRate: 0.09,
    /**
     * 静止那一档（平带）：柱高已经由 P.decay 收敛到 0，这里给的是绘制期的底高与脊线峰高缩放，
     * 于是这一行读成一条 6% 高的带子而不是空行。restMinH 与 CSS 竖条的 WAVE_REST_PCT（app.js:301）
     * 同值，脊线那条乘到 0 即平线（ridgeY 的 rest 因子）——三条渲染路同一个落点。
     * restRate 每帧逼近系数，60fps 下 τ≈95ms，比 envRate 快：暂停要一眼读得出「停了」。
     */
    restMinH: 0.06, restRate: 0.16,

    /* 性能 */
    maxDpr: 2, pxBudget: 2.5e6, slowMs: 20, slowFrames: 30
  };

  /* 同一份脚本服务两个页面，音高跟着各自那行 CSS 音浪走：手机机身窄，
     scripts/mobile.js:252 用的是 6.2 / 44 / 120（下限压到 44 根才读得出节奏），
     桌面 scripts/app.js:256 是 6.4 / 56 / 190。374px 宽的条带上两者差 2 根，
     并排看没问题，但既然 CSS 已经分了两套，这里就不共用一套。 */
  if (document.getElementById('mApp')) { P.pitch = 6.2; P.minBars = 44; P.maxBars = 120; }

  /* ============================ 小工具 ============================ */
  function clamp01(v) { return !(v > 0) ? 0 : v > 1 ? 1 : v; }
  function lfo(rate, t) {                    /* 平滑伪噪声：[-1,1]，两个不可通约频率叠加 */
    return Math.sin(t * rate * 6.283) * 0.6 + Math.sin(t * rate * 2.317 + 1.7) * 0.4;
  }
  function hash01(a, b) {
    var h = (a * 374761393 + b * 668265263) | 0;
    h = (h ^ (h >>> 13)) * 1274126177 | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  /* 对数域高斯包：中心 c、宽 oct 个倍频程 */
  function bump(f, c, oct) {
    var x = Math.log(Math.max(1, f) / c) / Math.log(2) / oct;
    return Math.exp(-x * x * 1.4427);
  }
  /* --- 以下三个与 lib/wave.ts / audioEngine.ts 逐字同形制，落码时直接搬 --- */
  function bandEdges(b, n) {
    var k = Math.min(Math.max(b, 0), n - 1);
    var r = P.hiHz / P.loHz;
    return [P.loHz * Math.pow(r, k / n), P.loHz * Math.pow(r, (k + 1) / n)];
  }
  function bandCenter(b, n) { var e = bandEdges(b, n); return Math.sqrt(e[0] * e[1]); }
  function tiltOf(hz) {
    if (!(hz > 0)) return 1;
    return Math.min(P.tiltMax, Math.pow(hz / P.tiltRefHz, P.tiltExp));
  }

  /* ====================== 取色（canvas 不吃 var()） ======================
     --accent 存的是 `hsl(var(--a-h) var(--a-s) var(--a-l))` 这种**未解析**串，
     直接喂 fillStyle 会整条不画；照 lib/contrast.ts 的离屏探针取计算后的 rgb()。
     顺带绕开旧 Safari 不认空格分隔 HSL 语法的问题。 */
  var probe = null;
  function tokenColor(name) {
    if (!probe) {
      probe = document.createElement('span');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0';
      (document.body || document.documentElement).appendChild(probe);
    }
    probe.style.color = '';
    probe.style.color = 'var(' + name + ')';   /* 同值重赋不触发重算，先清空 */
    return getComputedStyle(probe).color || 'rgb(128,128,128)';
  }
  function toRgb(str) {
    str = str || '';
    var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(str);
    if (m) return [+m[1], +m[2], +m[3]];
    /* `--wave-idle` 写作 `color-mix(in srgb, … 62%, transparent)`，探针解析成
       `color(srgb .635 .565 .486 / .62)`——分量是 0..1 且自带 alpha。只认 rgb() 的话
       会静默掉进 128 灰兜底，暖调皮肤的静止底就变成中性灰，且丢了令牌那 62% 的透明度。 */
    m = /color\(\s*srgb[^\d]*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*\/\s*([\d.]+))?/.exec(str);
    if (!m) return [128, 128, 128];
    return [Math.round(+m[1] * 255), Math.round(+m[2] * 255), Math.round(+m[3] * 255),
            m[4] === undefined ? 1 : +m[4]];
  }
  /* 令牌自带的 alpha 要乘进来：`rgba(idle, .55)` 在 idle=.62 时是 .34，不是 .55 */
  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a * (c.length > 3 ? c[3] : 1)) + ')';
  }

  var PAL = null, palKey = '';
  function palette() {
    var d = document.documentElement.dataset;
    var key = (d.theme || '') + '|' + (d.accent || '') + '|' + (d.fx || '');
    if (PAL && palKey === key) return PAL;
    var lo = toRgb(tokenColor('--accent-lo'));
    var mid = toRgb(tokenColor('--accent'));
    var hi = toRgb(tokenColor('--accent-hi'));
    var idle = toRgb(tokenColor('--wave-idle'));
    /* `--wave-play` 就是 `--accent`、`--wave-head` 就是 `--accent-hi`（tokens.css:302-303），
       所以已播柱与播放头直接复用 mid/hi，不再单独取令牌；未播柱用 `--wave-idle` 原色。 */
    PAL = {
      lo: lo, mid: mid, hi: hi,
      light: (d.theme === 'linen'),
      sa: 1,
      barTop: rgba(hi, .96), barMid: rgba(mid, .9), barIdle: rgba(idle, .55),
      barUnplayed: rgba(idle, 1), head: rgba(hi, 1),
      cap: rgba(hi, .85), trace: rgba(mid, .9), traceIdle: rgba(idle, .8)
    };
    /* 背景层调色板：同一批色，alpha 整体乘 stageAlpha，柱顶再乘 stageFade——
       最高的那截正好是压住歌词的一段，所以它必须最淡。换肤时与主板一起失效。 */
    var sa = P.stageAlpha, sf = P.stageFade;
    PAL.bg = {
      lo: lo, mid: mid, hi: hi, light: PAL.light, sa: sa,
      barTop: rgba(hi, .96 * sa * sf), barMid: rgba(mid, .9 * sa), barIdle: rgba(idle, .55 * sa),
      barUnplayed: rgba(idle, sa), head: rgba(hi, sa),
      cap: rgba(hi, .85 * sa), trace: rgba(mid, .9 * sa), traceIdle: rgba(idle, .8 * sa)
    };
    palKey = key;
    for (var i = 0; i < hosts.length; i++) hosts[i].grad = null;   /* 换肤让渐变缓存失效 */
    return PAL;
  }

  /* ============================ 数据源 ============================ */
  var Src = {
    mode: 'synth',            /* 'synth' | 'analyser' */
    kind: 'none',             /* analyser 下再分 'file' | 'url' */
    live: false,              /* analyser 图已接好 */
    ctx: null, el: null, node: null, gain: null, analyser: null, url: null,
    freq: null, time: null, nyquist: 24000,
    tainted: false, blocked: false, zeroFrames: 0, posPrev: -1
    /* 每帧只 getByteFrequencyData 一次，多档折叠共用同一份读数（不许每档各读一遍） */
  };

  /* 宿主页面喂进来的两样东西（SM_VIZ.progress / .envelope）：
     r = 播放头比例，<0 表示没接线（整排按已播着色，即纯频谱）；
     env = 曲目振幅包络（0..1 数组），只在「关动效 + 真在出声」的定格帧顶上（定格成这首歌的波形）；
     暂停 / 停止不吃它，那一态是一条平带（见 P.restMinH 与 h.restE）。 */
  var Prog = { r: -1, env: null, mix: 0 };

  function ensureGraph(el) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      if (!Src.ctx) {
        Src.ctx = new AC();
        Src.node = Src.ctx.createMediaElementSource(el);
        Src.gain = Src.ctx.createGain();
        Src.gain.gain.value = 1;
        Src.analyser = Src.ctx.createAnalyser();
        Src.analyser.fftSize = P.fftSize;
        Src.analyser.smoothingTimeConstant = P.smoothing;
        Src.analyser.minDecibels = P.minDb;
        Src.analyser.maxDecibels = P.maxDb;
        Src.node.connect(Src.gain);
        Src.gain.connect(Src.ctx.destination);
        Src.gain.connect(Src.analyser);      /* 旁路，不回接 destination */
        Src.freq = new Uint8Array(Src.analyser.frequencyBinCount);
        Src.time = new Uint8Array(Src.analyser.fftSize);
        Src.nyquist = (Src.ctx.sampleRate || 48000) / 2;
      }
      /* 自动播放策略：ctx 必须在手势后 resume。载入文件那一下点击/选择就是手势 */
      if (Src.ctx.state === 'suspended') {
        Src.ctx.resume().catch(function (e) { notice('AudioContext 没能起来（' + e.name + '），频谱停在演示态'); });
      }
      Src.live = true;
      return true;
    } catch (e) {
      warnOnce('建图失败，频谱退回演示谱形：' + (e && e.name));
      return false;
    }
  }

  function fold(out, n) {
    var bins = Src.freq.length;
    for (var b = 0; b < n; b++) {
      var e = bandEdges(b, n);
      var from = Math.min(bins - 1, Math.max(0, Math.floor(e[0] / Src.nyquist * bins)));
      var to = Math.min(bins, Math.max(from + 1, Math.ceil(e[1] / Src.nyquist * bins)));
      var sum = 0;
      for (var i = from; i < to; i++) sum += Src.freq[i];
      out[b] = clamp01(sum / (to - from) / 255 * tiltOf(Math.sqrt(e[0] * e[1])));
    }
    return true;
  }

  /* ---- 演示谱形：分拍合成，不读 analyser ----
     absW 抬到 0.82 后柱高主要看绝对电平，而合成源本身偏软，所以要给低值抬一抬。
     curve 的判据是「演示态的三等分档均值离真谱回放多远」：同一台宿主、每臂先把 h.t
     与回放指针归零再跑 900 帧，档均值 = 该档逐帧 h.raw 的时间均值，误差 = 三档绝对差之和。
     桌面 n=162（真谱 .356/.298/.198，整排峰值 p50 .750 / p95 .982）：curve=1 是
     .219/.179/.149（误差 .305），0.85 .167，0.75 .121，0.70 .099，0.65 .117，0.55 .252；
     手机 n=58（真谱 .360/.289/.198，p50 .716 / p95 .952）：0.75 .113，0.70 .105，
     0.65 .132，0.60 .167，0.55 .254。两页都在 0.70 取到最小，故定 0.70。
     再低就顶格：0.65 的 p95 在桌面上已经是 1.000（真谱 .982），0.55 是 1.000 且
     三档全被抬到 .33 以上、包络压平；0.70 的 p95 是 .990 / .982，留得住峰。 */
  var SYN = { bpm: 96, seed: 20261228, curve: 0.70 };
  function synth(out, n, t) {
    var spb = 60 / SYN.bpm, beat = t / spb;
    var bi = Math.floor(beat), bp = beat - bi;
    var inBar = bi % 4;
    /* 段落起伏：16 小节一个来回，让「主歌收敛 / 副歌铺开」看得出来 */
    var swell = 0.66 + 0.34 * (0.5 + 0.5 * Math.sin(beat / 64 * 6.283 - 1.2));
    var kick = Math.pow(1 - Math.min(1, bp / 0.30), 3.4) * (inBar === 0 ? 1 : 0.82);
    var snare = inBar === 2 ? Math.pow(1 - Math.min(1, bp / 0.20), 2.2) : 0;
    var half = (t / (spb * 0.5)) % 1;
    var hat = Math.pow(1 - Math.min(1, half / 0.16), 3.0) * (0.5 + 0.5 * swell);
    var bassEnv = (0.55 + 0.45 * Math.max(0, lfo(0.5, t))) * swell;
    var pad = (0.35 + 0.25 * lfo(0.07, t)) * swell;
    for (var i = 0; i < n; i++) {
      var f = bandCenter(i, n);
      var w = 0;
      w += kick * bump(f, 56, 1.15) * 1.25;
      w += bassEnv * bump(f, 108, 0.9) * 0.72;
      w += snare * (bump(f, 220, 1.2) * 0.55 + bump(f, 1900, 0.9) * 0.62);
      w += hat * bump(f, 7600, 1.1) * 0.68;
      w += pad * bump(f, 1250, 2.6) * 0.5;
      /* 慢速移动的谱形：像一段旋律在档间走动，而不是整排齐抬 */
      w += (0.30 + 0.28 * Math.sin(i * 0.42 - t * 1.25) + 0.16 * Math.sin(i * 0.17 + t * 0.62))
           * bump(f, 900, 3.4) * swell * 0.5;
      w *= swell;
      w = Math.pow(clamp01(w), SYN.curve);   /* 先钳非负再求幂：走动谱形那一项会取到负值 */
      w += (hash01(i, Math.floor(t * 24) + SYN.seed) - 0.5) * 0.05;
      out[i] = clamp01(w);
    }
  }

  /* ============================ 处理链 ============================ */
  /* 每档自己的 mean/dev/level/peak + 全局脉冲，长度随条数变，挂在 host 上 */
  function ensureState(h, n) {
    if (h.n === n) return;
    h.n = n;
    h.raw = new Float32Array(n);
    h.mean = new Float32Array(n);
    h.dev = new Float32Array(n);
    h.zPrev = new Float32Array(n);
    h.level = new Float32Array(n);
    h.peak = new Float32Array(n);
    h.out = new Float32Array(n);
    h.sh = new Float32Array(n);   /* 本帧柱形高度缓存（out 与静止包络淡化后的结果），画三遍共用 */
    h.pulse = 0; h.bass = 0; h.rms = 0; h.warm = false;
  }
  function resetState(h) {
    if (!h.n) return;
    h.mean.fill(0); h.dev.fill(0); h.zPrev.fill(0);
    h.level.fill(0); h.peak.fill(0); h.out.fill(0);
    h.pulse = 0; h.bass = 0; h.rms = 0; h.warm = false;
  }

  function approach(prev, next, at, re) { return prev + (next - prev) * (next > prev ? at : re); }
  function pulseWeight(i, n) { return 0.4 + 0.6 * (1 - Math.min(Math.max(i, 0), n - 1) / Math.max(1, n - 1)); }

  /* 一帧：raw → AGC z → shape × presence → 平滑 → 叠脉冲。real=false 时整组按 decay 收敛 */
  function process(h, real, live) {
    var n = h.n, i, onset = 0, bassAcc = 0, bassCnt = 0, rmsAcc = 0;
    /* 包络混合按帧逼近，但只认「关动效 + 真在出声」这一支：那时没有新读数，柱高交给静止包络
       定格成这首歌的波形。暂停不吃它——平直才是口径，落点由 h.restE 给（见 drawHost）。 */
    var still = live || !Prog.env ? 0 : playing() ? 1 : 0;
    Prog.mix += (still - Prog.mix) * P.envRate;
    if (!live) {
      for (i = 0; i < n; i++) {
        h.level[i] *= P.decay; h.peak[i] *= P.decay; h.zPrev[i] = 0;
        h.out[i] = h.level[i] * P.shapeMix + h.pulse * P.pulseMix * pulseWeight(i, n);
      }
      h.pulse *= P.decay; h.bass *= P.decay; h.rms *= P.decay;
      return;
    }
    /* 冷启动播种：均值/偏差都从 0 爬要 ~3s（AGC_MEAN_K 0.6%/帧），
       表现是「刚切歌那几秒频谱是死的」。第一帧直接把本帧值当均值、按 22% 当偏差，
       于是从第二帧起就是「比这一档平时响多少」的真实起伏，之后仍按慢速自校准收敛。 */
    var cold = !h.warm;
    for (i = 0; i < n; i++) {
      var v = clamp01(h.raw[i]);
      var m, d;
      if (cold) {
        m = v; d = Math.max(v * 0.22, P.agcDevAbs);
      } else {
        m = h.mean[i] + (v - h.mean[i]) * P.agcMeanK;
        d = h.dev[i] + (Math.abs(v - m) - h.dev[i]) * P.agcDevK;
      }
      h.mean[i] = m;
      h.dev[i] = d;
      var devEff = Math.max(d, m * P.agcDevRel, P.agcDevAbs);
      var z = (v - m) / devEff;
      if (real && i < P.pulseBands) {
        var dz = z - h.zPrev[i];
        if (dz > P.onsetGate) onset += Math.min(dz, P.onsetCap);
      }
      h.zPrev[i] = z;
      var shape = P.absW * clamp01((v - P.absFloor) / (P.absHi - P.absFloor)) +
                  (1 - P.absW) * clamp01((z - P.zLo) / (P.zHi - P.zLo));
      var presence = clamp01((m + d) / P.presenceRef);
      h.level[i] = approach(h.level[i], shape * presence, P.attack, P.release);
      if (bandCenter(i, n) <= 160) { bassAcc += v; bassCnt++; }
      rmsAcc += v;
    }
    h.warm = true;
    h.pulse = approach(h.pulse, real ? clamp01(onset / P.pulseBands / P.pulseRef) : 0,
                       P.fluxAttack, P.fluxRelease);
    var bassRaw = bassCnt ? bassAcc / bassCnt : 0;
    /* 发光吃两路：宽带低频能量给出「厚度」，脉冲给出「起拍那一击」 */
    h.bass = approach(h.bass, clamp01(bassRaw * 0.55 + h.pulse * 0.8), P.attack, P.release * 1.4);
    h.rms = approach(h.rms, clamp01(rmsAcc / n), P.attack, P.release);
    for (i = 0; i < n; i++) {
      var o = clamp01(h.level[i] * P.shapeMix + h.pulse * P.pulseMix * pulseWeight(i, n));
      h.out[i] = o;
      h.peak[i] = Math.max(o, h.peak[i] * P.peakFall);
    }
  }

  /* ============================ 画布 ============================ */
  var hosts = [];
  function barCount(w) { return Math.max(P.minBars, Math.min(P.maxBars, Math.round(w / P.pitch))); }

  function sizeHost(h) {
    var r = h.cv.getBoundingClientRect();
    var cssW = Math.round(r.width), cssH = Math.round(r.height);
    if (cssW < 8 || cssH < 8) return false;
    var dpr = Math.min(P.maxDpr, window.devicePixelRatio || 1);
    if (h.degraded >= 1) dpr = 1;
    while (dpr > 1 && cssW * cssH * dpr * dpr > P.pxBudget) dpr -= 0.5;
    var bw = Math.max(1, Math.round(cssW * dpr)), bh = Math.max(1, Math.round(cssH * dpr));
    if (h.cv.width !== bw || h.cv.height !== bh) { h.cv.width = bw; h.cv.height = bh; }
    h.w = cssW; h.h = cssH; h.dpr = dpr; h.grad = null;
    var n = barCount(cssW) >> (h.degraded >= 2 ? 1 : 0);
    ensureState(h, Math.max(6, n));
    return true;
  }

  function ensureGrad(h, pal, axis, half, mirror) {
    if (h.grad && h.gradH === half && h.gradM === !!mirror) return h.grad;
    /* 镜像条是一根居中的胶囊，渐变必须跨过整条中线（两端深、中间浅）；
       只铺上半截的话下半截会接出一段不连续的色阶。非镜像（舞台贴底）沿用单向渐变。 */
    var g = mirror ? h.ctx.createLinearGradient(0, axis - half, 0, axis + half)
                   : h.ctx.createLinearGradient(0, axis - half, 0, axis);
    if (mirror) {
      g.addColorStop(0, pal.barTop);
      g.addColorStop(0.5, pal.barMid);
      g.addColorStop(1, pal.barTop);
    } else {
      g.addColorStop(0, pal.barTop);
      g.addColorStop(0.55, pal.barMid);
      g.addColorStop(1, pal.barMid);
    }
    h.grad = g; h.gradH = half; h.gradM = !!mirror;
    return g;
  }

  function roundRect(g, x, y, w, h, r) {
    if (h <= 0) return;
    r = Math.min(r, w / 2, h / 2);
    if (g.roundRect) { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); return; }
    g.fillRect(x, y, w, h);          /* 老浏览器方角兜底，不影响读法 */
  }

  /* 柱高：实时谱按 Prog.mix 向静止包络交叉淡化。包络数组长度与柱数无关（数据侧固定 128 段，
     scripts/data.js:177），所以按 i/n 取整映射，和 CSS 那版 `src[floor(i/n*len)]` 同一条式子。 */
  function barHeight(h, i, n) {
    var v = clamp01(h.out[i]);
    if (Prog.mix > 0.002 && Prog.env) {
      var m = Prog.env.length;
      v = v * (1 - Prog.mix) + clamp01(Prog.env[Math.min(m - 1, Math.floor(i / n * m))]) * Prog.mix;
    }
    return v;
  }

  /* ============================ 波浪线形态：贴地脊线 ============================
     柱状那一套换成画布后，波浪线形态也一起接管（原先是 app.js/mobile.js 各一份 SVG，
     吃 96bpm 合成电平）。下面三个函数只在 `data-wave="line"` 时被 drawHost 调到。 */
  var RIDGE_SEED = 20261228;   /* 列抖动的固定种子：换曲不改形，静止包络本身已经带曲目差异 */

  /* 进度比 u(0..1) → 曲目振幅包络值。包络按整曲时长均匀采样，所以横轴天然是时间，
     这正是「稀疏峰 + 大片贴地」的来源；分带读数没有这个形制（见 P.ridge 那段）。 */
  function envAt(u) {
    var e = Prog.env;
    if (!e || !e.length) return 0;
    var m = e.length, pos = u * m, a = Math.min(m - 1, Math.floor(pos));
    var b = Math.min(m - 1, a + 1), f = pos - a;
    return clamp01(f > 0 && f < 1 ? e[a] + (e[b] - e[a]) * f : e[a]);
  }

  /* 位置 u(0..1) → 线上那一点的 y（CSS 像素）。横坐标就是进度，所以只有峰高与涟漪在动，
     这一行的 x↔时间映射不受影响（seek 命中在 #seekLine，手机页才是这一行）。 */
  function ridgeY(h, u) {
    var R = P.ridge, n = h.n, H = h.h;
    /* rest = 峰高缩放（1 = 按包络起峰，0 = 每个折点都落在地板上，即一条平线）。
       没在出声时这一行必须读得出「停了」，所以暂停 / 停止不是定格成这首歌的波形，而是躺平。 */
    var rest = 1 - h.restE;
    var lift = Math.min(R.bassMax, h.bass * R.bassLift) * h.liveE * rest;
    var hh = Math.max(6, H - R.pad - R.rest - lift);
    var e = envAt(u);
    if (n < 2) return H - R.rest - lift;
    var pos = u * (n - 1), i = Math.floor(pos), f = pos - i;
    /* 实时读数只往上推（取 max 所以永不减），而且只在播放头附近推：这一行的横轴是整曲时间，
       此刻响不响不该把远处的峰也抬起来——上一版全行推，于是贴地率在 25%↔98% 之间随音量乱跳，
       读起来像一条频谱在喘，而不是地图在呼吸。衰减半径 liveW 占行宽比例，线性平方落。
       liveE 是「这一帧有没有新读数」的缓动量（推高与涟漪乘它），静止因子 rest 才决定
       这条地图画不画：暂停 / 停止时峰缓缓贴回地板，是一条平线而不是这首歌的波形。 */
    var v = e * rest;
    if (h.liveE > 0.002) {
      var du = Prog.r >= 0 ? Math.abs(u - Prog.r) : 0;
      var wf = du >= R.liveW ? 0 : (1 - du / R.liveW);
      if (wf > 0) {
        var a = barHeight(h, i, n), b = barHeight(h, Math.min(n - 1, i + 1), n);
        var l = clamp01(f ? a + (b - a) * f : a);
        v = v + (Math.max(l, e) - e) * R.shim * h.liveE * wf * wf * rest;
      }
    }
    v = clamp01(v * (1 + (hash01(i, RIDGE_SEED) * 2 - 1) * R.jit));
    var amp = v <= R.soft
      ? R.floorF
      : Math.min(1, R.floorF + Math.pow((v - R.soft) / (1 - R.soft), R.pow) * R.peakF);
    /* 行进涟漪只给平地：amp 爬到 rippleFlat 就收工。峰是「这一秒有多响」的地图，
       不许左右晃；地是活的，读起来才像一条被气流托着的线而不是一根折尺。 */
    var flat = clamp01(1 - amp / R.rippleFlat);
    var rip = R.ripple * h.liveE * (R.rippleFloor + (1 - R.rippleFloor) * h.rms) * flat * rest *
      Math.sin(u * h.w / R.rippleLen * 6.283 - (h.t || 0) * R.rippleRate * 6.283);
    return H - R.rest - lift - amp * hh * rest - rip;
  }

  function ridgeSteps(h, W) {
    return Math.max(P.ridge.minSteps, Math.min(P.ridge.maxSteps, Math.round(W / P.ridge.pitch))) + 1;
  }

  /* 折点当控制点、中点当落点的一趟二次样条：3px 一列已经够密，不平滑的话斜接处会起泡 */
  function ridgePath(g, h, m) {
    g.beginPath();
    g.moveTo(h.rx[0], h.ry[0]);
    for (var i = 1; i < m - 1; i++) {
      g.quadraticCurveTo(h.rx[i], h.ry[i], (h.rx[i] + h.rx[i + 1]) / 2, (h.ry[i] + h.ry[i + 1]) / 2);
    }
    g.lineTo(h.rx[m - 1], h.ry[m - 1]);
  }

  function drawRidge(h, pal, live) {
    var R = P.ridge, g = h.ctx, W = h.w;
    /* liveE = 「此刻有没有在出声」的缓动量（0.14/帧 ≈ 118ms τ）。实时推高、涟漪与
       低频抬升都乘它：无声时线不许自己晃，但也不硬切——硬切会读成整排跳一下。 */
    h.liveE += ((live ? 1 : 0) - h.liveE) * 0.14;
    var m = ridgeSteps(h, W);
    if (!h.rx || h.rx.length !== m) { h.rx = new Float32Array(m); h.ry = new Float32Array(m); }
    for (var k = 0; k < m; k++) {
      var u = k / (m - 1);
      h.rx[k] = u * W; h.ry[k] = ridgeY(h, u);
    }
    /* 一整条只有一个颜色：底色 --wave-idle（pal.barUnplayed 就是它）。已播段不再换成
       强调色、也不叠 lighter 光晕——按用户要求，这一行不盖高亮主题色。位置靠播放头那一点。 */
    g.lineJoin = 'round'; g.lineCap = 'round';
    ridgePath(g, h, m);
    g.strokeStyle = pal.barUnplayed; g.lineWidth = R.w; g.stroke();
    if (Prog.r >= 0) {
      var hy = ridgeY(h, Prog.r);
      g.fillStyle = pal.head;
      g.beginPath();
      g.arc(Math.max(0, Math.min(W, Prog.r * W)), hy, R.headR, 0, 6.283);
      g.fill();
    }
  }

  function drawHost(h, pal, live) {
    /* 静止因子：判据是「有没有在出声」（playing），不是 live——关动效时 live 也为假，
       但那一支要的是「定格成这首歌的波形」，不该跟着压平。爬到 1 的过程就是「缓缓躺平」。 */
    h.restE += ((playing() ? 0 : 1) - h.restE) * P.restRate;
    if (h.name === 'stage') pal = pal.bg;   /* 舞台走背景层调色板 */
    var g = h.ctx, n = h.n, W = h.w, H = h.h;
    g.setTransform(h.dpr, 0, 0, h.dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    /* 只有 now 挂载位（就是 `.wave` 那一行）在波浪线形态下改画脊线；stage 是背景层、
       dock 是实验对照位，两处都保持柱排——那条贴地线替的是「音浪行」，不是所有频谱。
       data-viz-mode 只为本轮量读数落个面，样式表不读它。 */
    var ridgeOn = !!(P.ridge.on && h.name === 'now' &&
                     document.documentElement.dataset.wave === 'line');
    var mode = ridgeOn ? 'ridge' : 'bars';
    if (document.documentElement.dataset.vizMode !== mode) {
      document.documentElement.dataset.vizMode = mode;
    }
    if (ridgeOn) { drawRidge(h, pal, live); return; }
    var mirror = P.mirror === null ? h.name !== 'stage' : P.mirror;
    var axis = mirror ? H / 2 : H;
    var half = mirror ? H / 2 : H;
    var pitch = W / n;
    /* 条距照 CSS 那版音浪写死 2px（`.wave__bars { gap: 2px }`）。之前用 0.34 系数
       自适应音高，在 14px 音高下算出 3px 距 + 11px 宽，比 CSS 的 4.4px 细柱粗了
       2.5 倍，两行并排时明显是两种东西。 */
    var gap = Math.max(0.5, Math.min(P.gapPx, pitch * 0.5));
    /* 条宽按 CSS flex 那套分配算：n 根条 + (n−1) 个缝 ⇒ (W − (n−1)·gap) / n。
       写成 pitch − gap 会少摊一个 gap/n（358px / 58 根上差 0.03px），并排看不出，
       但没必要留一个解释不清的误差。 */
    var bw = Math.max(1, (W - (n - 1) * gap) / n);
    var step = bw + gap;
    var i, x, v;

    /* 低频发光量。舞台（背景层）铺一整块径向渐变 + lighter 叠加；条带挂载位不铺底，
       改成对同一批柱形再走一遍 lighter（见 bars 段末尾）——整块矩形盖满画布时，
       实测画布 100% 的像素 alpha>0，圆角一裁就读成「柱子后面有块底板」。
       不用 shadowBlur：每帧几十次高斯是发热主力。 */
    var glowA = 0;
    if (P.glow > 0) {
      var a = clamp01((h.bass - P.glowRef) / (1 - P.glowRef)) * P.glowGain * P.glow * pal.sa;
      if (a > 0.004) {
        if (h.name === 'stage') {
          var cx = W / 2, cy = mirror ? axis : H * 0.72, rad = Math.max(W, H) * (0.42 + h.bass * P.glowScale * 12);
          var rg = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
          var tint = pal.light ? pal.lo : pal.mid;
          rg.addColorStop(0, rgba(tint, a));
          rg.addColorStop(1, rgba(tint, 0));
          g.save();
          g.globalCompositeOperation = pal.light ? 'source-over' : 'lighter';
          g.fillStyle = rg;
          g.fillRect(0, 0, W, H);
          g.restore();
        } else {
          glowA = Math.min(P.bloomGain, a);
        }
      }
    }

    if (P.bars) {
      /* 静止底：一条极淡的梳齿，让「有画面没声音」和「静音」在界面上不是一回事 */
      g.fillStyle = pal.barIdle;
      /* 底高随静止因子从 minH 滑到 restMinH（缓动途中读得出「落回」），下限同收：
         h.sh 已被压向 0，沿用 0.012 会把整排跳过，已播/未播的分色就跟着没了 */
      var mh = P.minH + (P.restMinH - P.minH) * h.restE;
      var restFloor = 0.012 * (1 - h.restE);
      var stub = Math.max(1, half * mh);
      for (i = 0; i < n; i++) {
        x = i * step;
        roundRect(g, x, axis - stub, bw, mirror ? stub * 2 : stub, bw / 2);
      }
      ensureGrad(h, pal, axis, half, mirror);
      /* 镜像 = 一根以中线为轴的胶囊（对齐 CSS `.wave__bars { align-items: center }` 的
         居中竖条），不是上下两段拼起来——两段各带圆角，中线上会留一条硬缝。
         柱高走 barHeight（实时谱，定格帧才掺静止包络），底高按 h.restE 从 minH 滑到 restMinH，
         柱色按播放头分已播/未播——
         进度语义挂在这一行上（手机页 `#mWave` 仍是 role=slider，桌面 seek 已搬到 `#seekLine`），
         与它替换掉的 CSS `.wave__bar.is-played` 同形制。 */
      var head = Prog.r >= 0 ? Math.min(n - 1, Math.floor(Prog.r * n)) : n - 1;
      for (i = 0; i < n; i++) h.sh[i] = barHeight(h, i, n);
      /* 已播/未播分两趟画：fillStyle 每根换一次（尤其是指向渐变对象）实测比多跑一趟
         循环贵——桌面 1036px / 162 根上单趟切换把帧耗时从 16.9ms 顶到 21.3ms。 */
      var i2;
      g.fillStyle = pal.barUnplayed;
      for (i2 = head + 1; i2 < n; i2++) {
        v = h.sh[i2];
        if (v < restFloor) continue;
        var hu = half * (mh + v * (1 - mh));
        roundRect(g, i2 * step, axis - hu, bw, mirror ? hu * 2 : hu, bw / 2);
      }
      g.fillStyle = h.grad;
      for (i = 0; i <= head; i++) {
        v = h.sh[i];
        if (v < restFloor) continue;
        var hh = half * (mh + v * (1 - mh));
        x = i * step;
        roundRect(g, x, axis - hh, bw, mirror ? hh * 2 : hh, bw / 2);
      }
      /* 播放头那一根：CSS 是 `.wave__bar.is-head` 换成 --accent-hi 并 scaleY(1.16)，同形制 */
      if (Prog.r >= 0) {
        var hv = Math.min(1, h.sh[head] * 1.16);
        var hh2 = half * (mh + hv * (1 - mh));
        g.fillStyle = pal.head;
        roundRect(g, head * step, axis - hh2, bw, mirror ? hh2 * 2 : hh2, bw / 2);
      }
      /* 条带的低频发光：同一批柱形再叠一遍 lighter，不扩边——扩边会把 2px 的条距吃掉，
         整排糊成一条带，又变成「底板」。这里只让柱子自己变亮。 */
      if (glowA > 0) {
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = rgba(pal.light ? pal.lo : pal.mid, glowA);
        for (i = 0; i < n; i++) {
          v = h.sh[i];
          if (v < restFloor) continue;
          var hg = half * (mh + v * (1 - mh));
          roundRect(g, i * step, axis - hg, bw, mirror ? hg * 2 : hg, bw / 2);
        }
        g.restore();
      }
      if (P.peakOn) {
        g.fillStyle = pal.cap;
        for (i = 0; i < n; i++) {
          var p = clamp01(h.peak[i]);
          if (p < 0.02) continue;
          var py = axis - half * (P.minH + p * (1 - P.minH));
          g.fillRect(i * step, Math.max(0, py - 1.6), bw, 1.6);
          /* 居中的胶囊两端都要有帽，只画上面会破坏镜像的对称 */
          if (mirror) g.fillRect(i * step, Math.min(H - 1.6, 2 * axis - py), bw, 1.6);
        }
      }
    }

    /* 时域示波器：真读数取 analyser 的 byte time domain，演示态用档值积分出一条包络线 */
    if (P.wave) {
      g.save();
      g.lineWidth = 1.6;
      g.strokeStyle = live ? pal.trace : pal.traceIdle;
      g.beginPath();
      var steps = Math.max(48, Math.min(320, Math.round(W / 3)));
      for (i = 0; i <= steps; i++) {
        var u = i / steps, y;
        if (Src.live && Src.mode === 'analyser' && Src.time) {
          var idx = Math.min(Src.time.length - 1, Math.floor(u * Src.time.length));
          y = axis - ((Src.time[idx] - 128) / 128) * half * 0.9;
        } else {
          var band = Math.min(n - 1, Math.floor(u * n));
          /* 柱状与波形同屏时波形压半幅，免得两条读法互相盖掉 */
          y = axis - Math.sin(u * 6.283 * 6 + h.t * 5.2) * half * (0.06 + h.out[band] * 0.78) * (P.bars ? 0.55 : 1);
        }
        if (i === 0) g.moveTo(u * W, y); else g.lineTo(u * W, y);
      }
      g.stroke();
      g.restore();
    }
  }

  /* ============================ 主循环 ============================ */
  var raf = 0, last = 0, sub = { fps: 60, ema: 16, frames: 0, degrade: 0, hidden: 0, slow: 0 };
  var warnSeen = {};
  function warnOnce(msg) { if (!warnSeen[msg]) { warnSeen[msg] = 1; console.warn('[viz] ' + msg); } }
  var stillKey = '';

  /* 频谱有没有接管这一行：CSS 靠 `html[data-viz-live="1"]` 决定还画不画那排静态柱。
     画布没挂上（挂载位=off、降级到停画、fx 关掉）时必须交还给静态柱，否则这一行
     既没有律动也没有底色，读起来就是一段空白。 */
  function setLive(on) {
    var d = document.documentElement.dataset;
    if ((d.vizLive === '1') !== on) d.vizLive = on ? '1' : '0';
  }

  function frozen() {
    var d = document.documentElement.dataset;
    if (d.fx === 'off' || d.motion === 'off') return true;
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function playing() {
    /* 播放器页挂 #app、手机页挂 #mApp，两边都用 .is-paused 表示暂停态 */
    var app = document.getElementById('app') || document.getElementById('mApp');
    return !!(app && !app.classList.contains('is-paused'));
  }

  function activeHost() {
    /* 只有一块画布在画：按 data-viz 取，别每帧给三块画布量 rect */
    var want = document.documentElement.getAttribute('data-viz') || 'off';
    for (var i = 0; i < hosts.length; i++) {
      var h = hosts[i];
      if (h.name !== want || !h.ok) continue;
      if (!h.n) sizeHost(h);          /* 首次显示、换挂载位、样式晚到都走这条懒量路径 */
      if (h.n > 0 && h.cv.clientWidth >= 8 && h.cv.clientHeight >= 8) return h;
      return null;
    }
    return null;
  }

  function frame(ts) {
    sub.frames++;
    var h = activeHost();
    if (!h) { sub.hidden++; setLive(false); return; }
    var dt = last ? ts - last : 16;
    last = ts;
    if (dt > 240) { h.t = h.t || 0; return; }      /* 后台标签页回来那一帧丢掉，整排不许跳变 */

    var fz = frozen(), live = playing() && !fz;
    /* fx 关掉时画布整块 display:none，这一行得交还给静态柱；因 reduced-motion 冻住的
       静帧仍然是画布在表达，不交还。 */
    setLive(document.documentElement.dataset.fx !== 'off');
    if (fz) {
      /* 冻结态只画一张静帧；换肤/换挂载位才重画，避免每帧白烧一次画布 */
      var pal = palette();
      var key = palKey + '|' + document.documentElement.getAttribute('data-viz');
      if (key !== stillKey) { stillKey = key; drawHost(h, pal, false); }
      return;
    }
    stillKey = '';

    /* 一次读谱，喂给当前活动画布（多宿主也只读一次） */
    var real = false;
    /* 回放接缝只在 live 时走：暂停了还每帧推 idx，恢复时指针已经跑到歌的另一段，
       AGC 均值对不上，柱排会趴在低位好几秒才爬回来——那是夹具的毛病，不是真谱的行为
       （真 AnalyserNode 暂停时返回的是衰减/零数据，恢复即回到原位）。 */
    if (Rep.on && live) real = readReplay();
    if (!real && Src.mode === 'analyser' && Src.analyser) {
      try {
        Src.analyser.getByteFrequencyData(Src.freq);
        real = true;
        if (P.wave) Src.analyser.getByteTimeDomainData(Src.time);
      } catch (e) { warnOnce('频谱读取失败：' + (e && e.name)); }
    }
    if (!real) synth(h.raw, h.n, h.t);
    else fold(h.raw, h.n);

    /* 跨域污染探测：图已接、时间在走，读数却连续全 0 ⇒ 是脏媒体而不是没歌 */
    if (Src.mode === 'analyser') {
      var el = Src.el, sum = 0;
      for (var i = 0; i < h.n; i++) sum += h.raw[i];
      var advancing = el && !el.paused && Math.abs(el.currentTime - Src.posPrev) > 0.0005;
      if (el) Src.posPrev = el.currentTime;
      if (advancing && sum < 0.002) {
        if (++Src.zeroFrames > 45 && !Src.tainted && !Src.blocked) {
          /* 时间在走却全 0：先看上下文起没起来——没起来是「缺一次真实点击」，起来才是「脏媒体」。
             两者处置不同，别把用户往跨域那条死路上赶。 */
          var st = Src.ctx ? Src.ctx.state : 'none';
          if (st === 'running') {
            Src.tainted = true;
            notice('该音源跨域，频谱不可分析（画面已冻结，播放不受影响）');
          } else {
            Src.blocked = true;
            notice('音频上下文处于 ' + st + ' 状态，分析没起来：点一下页面就会恢复');
          }
        }
      } else if (Src.zeroFrames) { Src.zeroFrames = 0; Src.tainted = false; Src.blocked = false; }
    }

    h.t = (h.t || 0) + dt / 1000;
    process(h, real || Src.mode === 'synth', live);
    drawHost(h, palette(), live);

    /* 帧耗时自适应降级：DPR → 条数减半 → 关掉画布（保留 CSS 那条音浪） */
    sub.ema = sub.ema * 0.9 + dt * 0.1;
    sub.fps = Math.round(1000 / Math.max(1, sub.ema));
    if (dt > P.slowMs) {
      if (++sub.slow >= P.slowFrames) {
        sub.slow = 0;
        if (h.degraded < 3) {
          h.degraded++; sub.degrade++;
          sizeHost(h);
          warnOnce('帧耗时连续超标，可视化降档到 ' + h.degraded + '（dpr ' + h.dpr + ' · ' + h.n + ' 条）');
          if (h.degraded === 3) { h.ok = false; notice('帧耗时持续超标，已停用频谱画布'); }
        }
      }
    } else if (sub.slow) sub.slow = Math.max(0, sub.slow - 1);
  }

  function step(ts) {
    raf = requestAnimationFrame(step);
    frame(ts);
  }

  /* 隐藏标签页不该排队等一个永远不会来的帧；回来时再启动，并丢掉跨周期的 dt */
  function startLoop() { if (raf === 0 && !document.hidden) raf = requestAnimationFrame(step); }
  function stopLoop() { if (raf !== 0) { cancelAnimationFrame(raf); raf = 0; } }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopLoop(); else { last = 0; startLoop(); }
  });

  /**
   * 手动推帧（设计稿自检 + 将来 apps/web 单测同款）：不依赖 rAF 是否真的在跑。
   * 隐藏 webview 里 rAF 与 ResizeObserver 都不出帧，靠这个把整条管线跑通再量。
   */
  function pump(n, dtMs) {
    var t = (last || 0) + (dtMs || 16.7);
    for (var i = 0; i < (n || 1); i++) { frame(t); t += (dtMs || 16.7); }
    last = t - (dtMs || 16.7);
    return sub.frames;
  }

  /* ============================ 宿主 ============================ */
  var MOUNTS = ['stage', 'now', 'dock'];
  function collect() {
    hosts = [];
    for (var i = 0; i < MOUNTS.length; i++) {
      var cv = document.querySelector('.viz--' + MOUNTS[i] + ' canvas');
      if (!cv) continue;
      var ctx = null;
      try { ctx = cv.getContext('2d'); } catch (e) { ctx = null; }
      if (!ctx) { notice('本机拿不到 Canvas 2D 上下文，频谱已停用'); continue; }
      hosts.push({ name: MOUNTS[i], cv: cv, ctx: ctx, n: 0, ok: true, degraded: 0, t: 0, grad: null, liveE: 0,
        restE: playing() ? 0 : 1 });
    }
    for (var j = 0; j < hosts.length; j++) sizeHost(hosts[j]);
    return hosts.length;
  }

  function setMount(name) {
    document.documentElement.setAttribute('data-viz', name || 'off');
    for (var i = 0; i < hosts.length; i++) if (hosts[i].ok) sizeHost(hosts[i]);
    lab.sync();
  }

  /* ============================ 音源 ============================ */
  function notice(msg) {
    /* 复用设计稿自己的 toast（同一份 .toast 视觉）。apps/web 落码时换成 hooks/failureNotice，
       由它保证「同类只说一次」；这里靠 warnOnce + 面板常驻说明行兜住重复。 */
    var wrap = document.getElementById('toastWrap');
    if (wrap) {
      var el = document.createElement('div');
      el.className = 'toast';
      el.innerHTML = '<svg><use href="#i-info"/></svg><span></span>';
      el.querySelector('span').textContent = msg;
      wrap.appendChild(el);
      setTimeout(function () {
        el.classList.add('is-out');
        setTimeout(function () { el.remove(); }, 260);
      }, 2600);
    }
    var note = document.getElementById('vizNote');
    if (note) note.textContent = msg;
  }
  function bindAudio(el) {
    Src.el = el;
    el.addEventListener('ended', function () { resetAll(); });
    el.addEventListener('error', function () { notice('音源读不出来：' + (el.error ? el.error.code : '未知')); resetAll(); });
    /* 重置挂在**换源**上（`emptied` 在赋新 src / load() 时触发），不挂 `play`：
       `play` 在暂停后恢复时也会发，那样每按一次继续播放就把 AGC 均值清一次，
       冷播种要从头爬，表现是「恢复播放后柱排先死一下」。暂停本身由 decay 收敛到 0。 */
    el.addEventListener('emptied', function () { resetAll(); });
  }
  function resetAll() { for (var i = 0; i < hosts.length; i++) resetState(hosts[i]); }

  function useFile(file) {
    if (!file) return;
    var el = Src.el || document.getElementById('vizAudio');
    if (!el) return;
    if (Src.url) { try { URL.revokeObjectURL(Src.url); } catch (e) {} }
    Src.url = URL.createObjectURL(file);
    el.src = Src.url;
    Src.kind = 'file';
    Src.tainted = false; Src.blocked = false;
    if (ensureGraph(el)) { Src.mode = 'analyser'; el.play().catch(function (e) { notice('播放被拦：' + e.name); }); }
    lab.sync();
  }
  function useUrl(u) {
    var el = Src.el || document.getElementById('vizAudio');
    if (!el || !u) return;
    el.crossOrigin = 'anonymous';
    el.src = u;
    Src.kind = 'url';
    Src.tainted = false; Src.blocked = false;
    if (ensureGraph(el)) { Src.mode = 'analyser'; el.play().catch(function (e) { notice('播放被拦：' + e.name); }); }
    lab.sync();
  }
  function useSynth() {
    if (Src.el) { try { Src.el.pause(); } catch (e) {} Src.el.removeAttribute('src'); }
    Src.mode = 'synth'; Src.tainted = false; Src.blocked = false;
    Rep.on = false; Rep.idx = 0;
    resetAll();
    lab.sync();
  }

  /* ============================ 实验台面板（设计稿专属） ============================ */
  /* ========================= 真谱回放（测量专用，不落码） =========================
     把离线 FFT 出来的字节谱序列（形制与 getByteFrequencyData 一致：fftSize 2048 ⇒ 1024 bin、
     byte = dBFS 在 [minDb,maxDb] 上线性映射）按帧灌进 fold/process/draw，于是「柱高能不能到顶、
     低频带不带得动脉冲」是在真实乐音动态下看的，而不是靠演示谱形那套偏软的包络。
     绕过的只是浏览器 AnalyserNode 这一层，被测的分带/AGC/平滑/画法/降级一步没跳。 */
  var Rep = { buf: null, bins: 1024, frames: 0, idx: 0, on: false, src: '' };

  function readReplay() {
    if (!Rep.frames || !Src.freq || Src.freq.length !== Rep.bins) return false;
    var from = (Rep.idx % Rep.frames) * Rep.bins;
    for (var i = 0; i < Rep.bins; i++) Src.freq[i] = Rep.buf[from + i];
    Rep.idx++;
    return true;
  }

  function replay(url, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.onload = function () {
      if (!xhr.response || xhr.status >= 400) {
        notice('回放数据读不出来：HTTP ' + (xhr.status || '空响应'));
        if (cb) cb(false); return;
      }
      var bytes = new Uint8Array(xhr.response);
      var frames = Math.floor(bytes.length / Rep.bins);
      if (!frames) { notice('回放数据不足一帧（需 ' + Rep.bins + ' 字节/帧）'); if (cb) cb(false); return; }
      Rep.buf = bytes; Rep.frames = frames; Rep.idx = 0; Rep.on = true; Rep.src = url;
      Src.freq = new Uint8Array(Rep.bins);
      Src.nyquist = 22050;                 /* 离线序列按 44.1kHz 折的，分带映射要吃这个值 */
      resetAll();
      lab.sync();
      if (cb) cb(true);
    };
    xhr.onerror = function () { notice('回放数据请求失败（同源被拒或路径不对）'); if (cb) cb(false); };
    xhr.send();
  }

  function replayOff() {
    Rep.on = false; Rep.idx = 0; Rep.frames = 0; Rep.buf = null; Rep.src = '';
    resetAll();
    lab.sync();
  }

  var lab = {
    root: null, open: false,
    build: function () {
      var host = document.createElement('div');
      host.className = 'viz-lab';
      host.innerHTML =
        '<button class="viz-lab__chip" id="vizLabChip" aria-expanded="false">频谱实验台</button>' +
        '<div class="viz-lab__body" id="vizLabBody" hidden>' +
          '<div class="viz-lab__row"><span>挂载</span><div class="seg" id="vizMount">' +
            '<button data-viz="off">关</button><button data-viz="now">现在视图</button>' +
            '<button data-viz="dock">Dock</button><button data-viz="stage">舞台</button></div></div>' +
          '<div class="viz-lab__row"><span>画法</span><div class="seg">' +
            '<button id="vizBars" class="is-on">柱状</button><button id="vizWave">波形</button></div></div>' +
          '<div class="viz-lab__row"><span>音源</span><div class="viz-lab__src">' +
            '<button id="vizSynth">演示谱形</button>' +
            '<label class="viz-lab__file">本机音频<input type="file" id="vizFile" accept="audio/*"></label>' +
            '<input type="url" id="vizUrl" placeholder="流地址；填 .bin 走离线真谱回放"><button id="vizGo">载入</button></div></div>' +
          '<div class="viz-lab__row"><span>音量</span><input type="range" id="vizVol" min="0" max="100" value="80"></div>' +
          '<div class="viz-lab__grid">' +
            row('绝对权重', 'absW', 0, 1, .02) + row('绝对上限', 'absHi', .4, 1.2, .02) +
            row('脉冲阈值', 'onsetGate', 0, 3, .1) + row('脉冲强度', 'pulseRef', .05, 1.5, .05) +
            row('音高', 'pitch', 4, 30, .2) + row('条数上限', 'maxBars', 12, 220, 2) +
            row('条距', 'gapPx', 0, 6, .5) + row('静档高', 'minH', 0, .35, .01) +
            row('起振', 'attack', .05, 1, .05) + row('回落', 'release', .02, .6, .02) +
            row('衰减', 'decay', .5, .99, .01) + row('脉冲混入', 'pulseMix', 0, 1, .05) +
            row('发光', 'glow', 0, 2.5, .1) +
            row('背景柱色', 'stageAlpha', .05, 1, .01) + row('背景淡出', 'stageFade', .1, 1, .05) +
          '</div>' +
          '<div class="viz-lab__row viz-lab__row--toggles"><span>细节</span><div class="seg">' +
            '<button id="vizPeak" class="is-on">峰值帽</button><button id="vizMirror">镜像</button>' +
            '<button id="vizReset">重置 AGC</button></div></div>' +
          '<p class="viz-lab__note" id="vizNote">演示谱形（非真实 FFT）：按拍点合成的鼓/贝斯/踩镲，仅用于看形态与调参。</p>' +
          '<pre class="viz-lab__stats" id="vizStats"></pre>' +
        '</div>';
      document.body.appendChild(host);
      this.root = host;
      var $ = function (s) { return host.querySelector(s); };

      $('#vizLabChip').addEventListener('click', toggle);
      $$('#vizMount button', host).forEach(function (b) {
        b.addEventListener('click', function () { setMount(b.getAttribute('data-viz')); });
      });
      $('#vizBars').addEventListener('click', function () { P.bars = !P.bars; this.classList.toggle('is-on', P.bars); });
      $('#vizWave').addEventListener('click', function () { P.wave = !P.wave; this.classList.toggle('is-on', P.wave); });
      $('#vizPeak').addEventListener('click', function () { P.peakOn = !P.peakOn; this.classList.toggle('is-on', P.peakOn); });
      $('#vizMirror').addEventListener('click', function () {
        P.mirror = P.mirror === null ? true : !P.mirror; this.classList.toggle('is-on', P.mirror !== false);
      });
      $('#vizReset').addEventListener('click', resetAll);
      $('#vizSynth').addEventListener('click', useSynth);
      $('#vizFile').addEventListener('change', function () { useFile(this.files && this.files[0]); });
      $('#vizGo').addEventListener('click', function () {
        var v = $('#vizUrl').value.trim();
        if (!v) return;
        if (/\.bin$/i.test(v)) replay(v); else useUrl(v);
      });
      $('#vizVol').addEventListener('input', function () {
        if (Src.el) Src.el.volume = (+this.value) / 100;
      });
      var inputs = host.querySelectorAll('input[type=range][data-p]');
      for (var k = 0; k < inputs.length; k++) {
        (function (inp) {
          inp.addEventListener('input', function () {
            P[inp.getAttribute('data-p')] = +inp.value;
            inp.nextElementSibling.textContent = inp.value;
            if (inp.getAttribute('data-p') === 'pitch' || inp.getAttribute('data-p') === 'maxBars') {
              for (var i = 0; i < hosts.length; i++) sizeHost(hosts[i]);
            }
            if (inp.getAttribute('data-p') === 'stageAlpha' || inp.getAttribute('data-p') === 'stageFade') {
              palKey = '';        /* 背景层 alpha 编在调色板里，不重算就拖了没反应 */
            }
          });
        })(inputs[k]);
      }
      setInterval(stats, 500);
      this.sync();

      function row(label, key, min, max, stepv) {
        return '<label class="viz-lab__p"><span>' + label + '</span>' +
               '<input type="range" data-p="' + key + '" min="' + min + '" max="' + max +
               '" step="' + stepv + '" value="' + P[key] + '"><b>' + P[key] + '</b></label>';
      }
      function toggle() {
        lab.open = !lab.open;
        $('#vizLabBody').hidden = !lab.open;
        $('#vizLabChip').setAttribute('aria-expanded', String(lab.open));
        $('#vizLabChip').classList.toggle('is-on', lab.open);
      }
      function $$(s, r) { return Array.prototype.slice.call((r || host).querySelectorAll(s)); }
    },
    sync: function () {
      var host = this.root; if (!host) return;
      var mount = document.documentElement.getAttribute('data-viz') || 'off';
      var btns = host.querySelectorAll('#vizMount button');
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('is-on', btns[i].getAttribute('data-viz') === mount);
      }
      var note = host.querySelector('#vizNote');
      if (note) {
        note.textContent = Rep.on
          ? '真谱回放：离线 FFT 的字节谱逐帧灌进 fold/process/draw（' + Rep.frames +
            ' 帧 @60fps）。分带、AGC、平滑、脉冲、画法一步没跳，跳过的只有浏览器 AnalyserNode 与编码。'
          : Src.mode === 'analyser'
          ? (Src.tainted
              ? '跨域污染：analyser 读出来是全零 PCM——播放照旧，但画面不可分析（apps/web 里 redirect 型取流就是这一态）。'
              : Src.blocked
                ? '上下文没起来（' + (Src.ctx ? Src.ctx.state : 'none') + '）：图接好了但一次真实点击都没有，等点击恢复。'
                : '真 FFT：' + (Src.kind === 'file' ? '本机文件（Object URL，同源必然可分析）' : '流地址') +
                  ' · fftSize ' + P.fftSize + ' · ' + (Src.ctx ? Math.round(Src.ctx.sampleRate / 1000) + 'kHz' : '—'))
          : '演示谱形（非真实 FFT）：按拍点合成的鼓/贝斯/踩镲，仅用于看形态与调参。';
      }
    }
  };

  function stats() {
    var el = document.getElementById('vizStats');
    if (!el) return;
    var h = activeHost();
    var d = document.documentElement.dataset;
    el.textContent = [
      'mount ' + (d.viz || 'off') + ' · bars ' + (h ? h.n : 0) + ' · dpr ' + (h ? h.dpr : '—') +
        ' · ' + (h ? h.w + '×' + h.h : '—'),
      'fps ~' + sub.fps + ' · frame ' + sub.ema.toFixed(1) + 'ms · degrade ' + sub.degrade,
      'src ' + (Rep.on ? 'replay' : Src.mode + (Src.mode === 'analyser' ? '/' + Src.kind : '')) +
        ' · ctx ' + (Src.ctx ? Src.ctx.state : 'none') +
        ' · real ' + (Rep.on || Src.mode === 'analyser') +
        (Rep.on ? ' · frame ' + (Rep.idx % Rep.frames) + '/' + Rep.frames : ''),
      'bass ' + (h ? h.bass.toFixed(3) : '—') + ' · pulse ' + (h ? h.pulse.toFixed(3) : '—') +
        ' · rms ' + (h ? h.rms.toFixed(3) : '—') + ' · live ' + (playing() ? 1 : 0) +
        ' · rest ' + (h ? h.restE.toFixed(3) : '—') + ' · frozen ' + (frozen() ? 1 : 0)
    ].join('\n');
  }

  /* ============================ 启动 ============================ */
  function boot() {
    if (!collect()) return;
    var el = document.createElement('audio');
    el.id = 'vizAudio';
    el.className = 'viz__audio';
    el.setAttribute('aria-hidden', 'true');
    el.volume = 0.8;
    el.loop = true;
    document.body.appendChild(el);
    bindAudio(el);
    lab.build();
    var q = /[?&]viz=([a-z]+)/.exec(location.search);
    document.documentElement.setAttribute('data-viz', q ? q[1] : 'now');
    if (/[?&]lab=0/.test(location.search) && lab.root) lab.root.style.display = 'none';
    for (var i = 0; i < hosts.length; i++) sizeHost(hosts[i]);   /* data-viz 落定后再量一次 */
    lab.sync();
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'v' && !/INPUT|TEXTAREA|SELECT/.test((ev.target || {}).tagName || '')) {
        var chip = document.getElementById('vizLabChip');
        if (chip) chip.click();
      }
    });
    window.addEventListener('resize', resizeAll);
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(resizeAll);
      for (var j = 0; j < hosts.length; j++) ro.observe(hosts[j].cv);
    }
    startLoop();
  }

  function resizeAll() {
    for (var i = 0; i < hosts.length; i++) if (hosts[i].ok) sizeHost(hosts[i]);
    stillKey = '';              /* 冻结态也要跟着新尺寸重画一张静帧 */
  }

  /* ============================ 自检配方（★ 读数的复现步骤） ============================
     参数注释里那批 A/B 读数都按这一段跑，宿主读数分别取自桌面页 n=162 与手机页 n=58：
       1. `?viz=now&lab=0` 打开页面，`SM_VIZ.replay('/probe/viz-test.spec.bin')` 接真谱回放；
       2. `SM_VIZ.stop()` 停掉 rAF。不停的话 `pump` 的读数会混进真实帧——同一份代码两次
          跑出两套档均值（实测 .468/.394/.308 vs .417/.361/.375），这是本轮踩过的坑；
       3. 每臂先 `SM_VIZ.rep.idx = 0` 再 `SM_VIZ.reset()`，然后逐帧 `SM_VIZ.pump(1)` 跑 900 帧；
       4. 档均值 = 该档逐帧值的算术均值，分别对 `h.out`（画出来的）和 `h.raw`（折叠后、
          进 AGC 之前的）取；三等分用 `Math.floor(band * 3 / n)`；
       5. 顶格 = 每帧整排 `max(h.out) ≥ 0.999` 的帧占比；活动量 = 逐帧逐档 `|Δout|` 的均值；
          发光层均值 = `clamp01((bass − glowRef) / (1 − glowRef)) × glowGain` 的时间均值。
     回放夹具是把 viz-test.wav 按 44.1kHz / fftSize 2048 / Hamming 窗离线折成 1024 bin×帧的
     字节序列，由临时静态服务的 `/probe/` 前缀挂载提供；折谱脚本与静态服务都不入库，
     所以这些读数属于「设计稿调参证据」，落码到 apps/web 后要在真 AnalyserNode 上复测。 */

  window.SM_VIZ = {
    params: P,
    synthCfg: SYN,
    hosts: function () { return hosts; },
    stats: function () { return sub; },
    src: Src,
    setMount: setMount,
    useFile: useFile,
    useUrl: useUrl,
    useSynth: useSynth,
    replay: replay,
    replayOff: replayOff,
    rep: Rep,
    reset: resetAll,
    resize: resizeAll,
    pump: pump,
    /* 自检要能在 rAF 与手动推帧之间二选一：不停掉循环，pump 的读数会混进真实帧——
       同一份 absW=0.82 的推帧脚本，停摆前跑出 .417/.361/.375，停摆后跑出 .468/.394/.308，
       差的正是被混进来的那几十帧回放指针。 */
    stop: stopLoop,
    start: startLoop,
    /* 宿主接线：progress 给播放头比例（0..1，传非数即撤掉进度着色），envelope 给曲目振幅
       包络（0..1 数组，长度与柱数无关）。apps/web 落码时同样只需要这两条，
       外加 CSS 里那条 `html[data-viz-live="1"] .wave__bars { display: none }`。 */
    progress: function (r) { Prog.r = (r >= 0 && r <= 1) ? r : -1; },
    envelope: function (a) { Prog.env = (a && a.length) ? a : null; },
    boot: boot
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
