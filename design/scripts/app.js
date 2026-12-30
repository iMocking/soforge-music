/* ==========================================================================
   SOFORGE MUSIC · App
   纯前端模拟播放（无音频文件）：rAF 时钟驱动进度、波形、歌词与主题。
   ========================================================================== */
(function () {
  'use strict';

  var D = window.SM_DATA;
  var F = window.SM_FORM;          /* 浮层焦点陷阱 / 校验 / 验证码分格 / 倒计时，与 auth.html 同一份 */
  var $  = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var THEMES = D.themes, ACCENTS = D.accents;   /* 名册在 data.js，三页共用 */

  var LS = 'soforge-music-design-v1';
  /* 登录态单独一键：三页同源共享，写入时必须保留本页不认识的其他字段 */
  var LS_AUTH = 'soforge-music-auth-v1';

  /* ---------------------------- 状态 ---------------------------- */
  var state = {
    view: 'now',
    order: D.tracks.map(function (_, i) { return i; }),
    idx: 0,
    time: 0,
    playing: true,
    shuffle: false,
    repeat: 'all',            // off | all | one
    volume: 72,
    muted: false,
    liked: {},
    photo: true,
    showLyric: true,
    theme: null,
    accent: 'moonlight',
    fx: true,
    motion: null,
    density: 'normal',
    lymode: 'karaoke',
    wave: 'bars',              // bars | line
    blur: 64,
    /* ---- 账户 / 辅助视图（内存态，除登录态外不落任何 localStorage 键） ---- */
    signedIn: false,
    account: '',
    mePane: 'profile',
    detail: null,              // { kind:'pl'|'album', id }
    search: '',
    searchTab: '全部',
    dl: [],                    // 下载管理，条目来自曲目行的「下载到本地」
    favCol: {},                // 收藏的歌单 / 专辑
    twoFA: false,
    rowId: '',                 // 当前「更多操作」浮层对应的曲目
    src: '',                   // 队列来源（歌单 / 专辑名）
    mock: 'idle'               // idle | load | empty | fail —— 个人中心分区的走查态
  };
  D.tracks.forEach(function (t) { state.liked[t.id] = t.liked; });

  function save() {
    try {
      localStorage.setItem(LS, JSON.stringify({
        theme: state.theme, accent: state.accent, fx: state.fx, motion: state.motion,
        density: state.density, lymode: state.lymode, wave: state.wave, blur: state.blur,
        volume: state.volume, repeat: state.repeat, shuffle: state.shuffle,
        idx: state.idx, liked: state.liked, photo: state.photo, showLyric: state.showLyric
      }));
    } catch (e) { /* 隐私模式下忽略 */ }
  }
  function load() {
    var raw;
    try { raw = localStorage.getItem(LS); } catch (e) { raw = null; }
    if (!raw) return;
    var s;
    try { s = JSON.parse(raw); } catch (e) { return; }
    Object.keys(s).forEach(function (k) { if (k in state && s[k] != null) state[k] = s[k]; });
  }

  /* ---------------------------- 登录态（另键，读→合并→写） ---------------------------- */
  function readAuth() {
    var raw;
    try { raw = localStorage.getItem(LS_AUTH); } catch (e) { raw = null; }
    var o;
    try { o = JSON.parse(raw) || {}; } catch (e) { o = {}; }
    return (o && typeof o === 'object') ? o : {};
  }
  /* auth.js 用同样的「读出→浅合并 patch→写回」，这里不能整键覆盖，
     否则会把认证页写的 method / 其他页新增的字段抹掉。 */
  function patchAuth(patch) {
    var out = readAuth();
    Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
    try { localStorage.setItem(LS_AUTH, JSON.stringify(out)); } catch (e) { /* 隐私模式 */ }
    return out;
  }
  /* 登录方式收敛为邮箱验证码：method 存稳定 id，中文档位另存 methodLabel，
     与 auth.js / mobile.js 共用同一个会话键。 */
  var METHOD = {
    email: { code: 'email', label: '邮箱验证码登录', icon: 'i-mail' }
  };
  function maskAccount(v) {
    v = String(v || '').trim();
    if (/^1[3-9]\d{9}$/.test(v)) return v.slice(0, 3) + '****' + v.slice(7);
    if (v.indexOf('@') > 0) return v.slice(0, 1) + '***' + v.slice(v.indexOf('@'));
    return v || D.user.email;
  }
  function setSignedIn(on, patch) {
    state.signedIn = !!on;
    var out = { signedIn: !!on };
    Object.keys(patch || {}).forEach(function (k) { out[k] = patch[k]; });
    out.ts = Date.now();
    if (on) {
      state.account = out.account || D.user.email;
    } else {
      /* 退出要把方式与账号一并抹掉，否则认证页会读到上一次登录的残留 */
      state.account = out.account = '';
      out.method = ''; out.methodLabel = '';
    }
    patchAuth(out);
    updateAccountUI();
  }

  /* ---------------------------- 工具 ---------------------------- */
  function mmss(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function track() { return D.tracks[state.order[state.idx]]; }
  function albumOf(t) { return D.albums[t.album]; }
  /* 播放器常驻一张满版背景：封面缺席时（曲目没有 artwork、或根本还没选曲）用它顶上，
     并且走与专辑封面同一条管线——同一层 .stage__art 的 inline 背景，于是虚化滑杆、
     饱和度与压暗、海报压暗层对它同样生效，不是另一套常驻清晰的底图。 */
  var DEFAULT_BG = 'assets/defaut_bg.png';

  /* ---------------------------- 主题 ---------------------------- */
  function applyTheme() {
    var root = document.documentElement;
    root.setAttribute('data-theme', state.theme);
    root.setAttribute('data-accent', state.accent);
    root.setAttribute('data-fx', state.fx ? 'on' : 'off');
    root.setAttribute('data-motion', state.motion ? 'off' : 'on');
    root.setAttribute('data-density', state.density);
    root.setAttribute('data-wave', state.wave);
    root.style.setProperty('--art-blur', state.blur + 'px');
    $$('#themeGrid .theme-opt').forEach(function (b) {
      b.setAttribute('aria-checked', b.dataset.theme === state.theme ? 'true' : 'false');
    });
    $$('#accentRow .accent-dot').forEach(function (b) {
      b.setAttribute('aria-checked', b.dataset.accent === state.accent ? 'true' : 'false');
    });
    $$('.seg [data-density]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.density === state.density ? 'true' : 'false');
    });
    $$('.seg [data-lymode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.lymode === state.lymode ? 'true' : 'false');
    });
    $$('.seg [data-wave]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.wave === state.wave ? 'true' : 'false');
    });
    var wName = state.wave === 'line' ? '波浪线' : '竖条';
    $('#btnWaveToggle').setAttribute('aria-label', '音浪形态：' + wName + '，点击切换');
    $('#waveToggleIcon').setAttribute('href', state.wave === 'line' ? '#i-wave-line' : '#i-waveform');
    $('#blurVal').textContent = state.blur + 'px';
    setSlider($('#blurSlider'), state.blur, 100);
    $('#swFx').setAttribute('aria-checked', String(state.fx));
    $('#swMotion').setAttribute('aria-checked', String(!!state.motion));
  }

  function buildThemeUI() {
    var g = $('#themeGrid');
    g.innerHTML = THEMES.map(function (t) {
      return '<button class="theme-opt" role="radio" data-theme="' + t.id + '" aria-checked="false">' +
        '<span class="theme-opt__sw">' + t.sw.map(function (c) { return '<i style="background:' + c + '"></i>'; }).join('') + '</span>' +
        '<span class="theme-opt__check"><svg><use href="#i-check"/></svg></span>' +
        '<span class="theme-opt__n">' + t.name + '</span><br>' +
        '<span class="theme-opt__e">' + t.en + '</span>' +
        '</button>';
    }).join('');
    g.addEventListener('click', function (e) {
      var b = e.target.closest('.theme-opt'); if (!b) return;
      state.theme = b.dataset.theme; applyTheme(); save();
      toast('主题已切换 · ' + nameOfTheme(state.theme));
    });

    var a = $('#accentRow');
    a.innerHTML = ACCENTS.map(function (c) {
      return '<button class="accent-dot" role="radio" data-accent="' + c.id + '" aria-checked="false" ' +
        'title="' + c.name + '" aria-label="强调色 ' + c.name + '" ' +
        'style="background:radial-gradient(circle at 32% 30%,' + c.hsl + ', color-mix(in srgb,' + c.hsl + ' 45%, #000))"></button>';
    }).join('');
    a.addEventListener('click', function (e) {
      var b = e.target.closest('.accent-dot'); if (!b) return;
      state.accent = b.dataset.accent; applyTheme(); save();
    });
  }
  function nameOfTheme(id) {
    var t = THEMES.filter(function (x) { return x.id === id; })[0];
    return t ? t.name : id;
  }
  function cycleTheme(dir) {
    var i = THEMES.map(function (t) { return t.id; }).indexOf(state.theme);
    i = (i + (dir || 1) + THEMES.length) % THEMES.length;
    state.theme = THEMES[i].id; applyTheme(); save();
    toast('主题 · ' + THEMES[i].name);
  }

  /* ---------------------------- 滑杆通用 ---------------------------- */
  function setSlider(el, value, max) {
    el.style.setProperty('--p', (value / max * 100) + '%');
    el.setAttribute('aria-valuenow', Math.round(value));
  }
  function bindSlider(el, max, onChange) {
    var dragging = false;
    function fromEvent(ev) {
      var r = el.getBoundingClientRect();
      var x = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
      return Math.max(0, Math.min(1, x / r.width)) * max;
    }
    function move(ev) { if (dragging) { onChange(fromEvent(ev)); ev.preventDefault(); } }
    el.addEventListener('pointerdown', function (ev) {
      dragging = true; onChange(fromEvent(ev));
      try { el.setPointerCapture(ev.pointerId); } catch (e) { /* 同上 */ }
    });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', function () { dragging = false; });
    el.addEventListener('pointercancel', function () { dragging = false; });
    el.addEventListener('keydown', function (ev) {
      var cur = parseFloat(el.getAttribute('aria-valuenow')) || 0;
      var step = ev.shiftKey ? max / 4 : max / 20;
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') { onChange(Math.max(0, cur - step)); ev.preventDefault(); }
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') { onChange(Math.min(max, cur + step)); ev.preventDefault(); }
      if (ev.key === 'Home') { onChange(0); ev.preventDefault(); }
      if (ev.key === 'End') { onChange(max); ev.preventDefault(); }
    });
  }

  /* ---------------------------- 波形 ---------------------------- */
  /* 稳定散列：同一 (序号, 种子) 永远同一个数，缩放重建时摆动相位不会跳 */
  function hash01(i, s) {
    var x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
    return x - Math.floor(x);
  }
  /* Catmull-Rom → 三次贝塞尔，让折线读起来是「波浪」而不是锯齿 */
  function smoothPath(pts) {
    if (pts.length < 2) return '';
    var d = 'M' + pts[0][0].toFixed(1) + ',' + pts[0][1].toFixed(1);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += 'C' + (p1[0] + (p2[0] - p0[0]) / 6).toFixed(1) + ',' + (p1[1] + (p2[1] - p0[1]) / 6).toFixed(1) +
           ' ' + (p2[0] - (p3[0] - p1[0]) / 6).toFixed(1) + ',' + (p2[1] - (p3[1] - p1[1]) / 6).toFixed(1) +
           ' ' + p2[0].toFixed(1) + ',' + p2[1].toFixed(1);
    }
    return d;
  }
  var waveEls = [];
  function buildWave() {
    var host = $('#waveBars');
    /* 频谱接管这一行时 `.wave__bars` 是 display:none，clientWidth 恒 0；兜底要按容器的
       **内容盒**算，直接取 clientWidth 会把 `.wave` 的左右内缩也算进条数（差 152px）。 */
    var wcs = getComputedStyle($('#wave')), wr = $('#wave').clientWidth -
      (parseFloat(wcs.paddingLeft) || 0) - (parseFloat(wcs.paddingRight) || 0);
    var w = host.clientWidth || wr || window.innerWidth;
    var n = Math.max(56, Math.min(190, Math.round(w / 6.4)));
    var src = track().wave;
    if (window.SM_VIZ) SM_VIZ.envelope(src);   /* 冻结静帧的柱形真源；跑帧路径的暂停不再回落它（见 viz.js 的 restE） */
    host.innerHTML = '';
    waveEls = [];
    var frag = document.createDocumentFragment();
    for (var i = 0; i < n; i++) {
      var v = src[Math.floor(i / n * src.length)];
      var b = document.createElement('span');
      b.className = 'wave__bar';
      /* 包络那一档高度存一份：恢复播放时按它复位，不必重算一次 buildWave */
      b.dataset.h = (16 + v * 84).toFixed(2);
      b.style.height = (state.playing ? Number(b.dataset.h) : WAVE_REST_PCT) + '%';
      frag.appendChild(b);
      waveEls.push(b);
    }
    host.appendChild(frag);
    buildWaveLine(w, src);
    paintWave(true);
  }
  /**
   * 静止轴（竖条那一形制）：没在出声就把整排压到 WAVE_REST_PCT，恢复播放按各自包络高度复位。
   * 它与波浪线的 `ridgeAmp`、画布的 `restE` 是同一条判据的三个落点——三条渲染路必须同时躺平，
   * 否则会出现「线平了柱还鼓着」。高度变化本身交给 CSS 的 `height` 过渡缓动（player.css）。
   */
  function applyWaveRest() {
    for (var i = 0; i < waveEls.length; i++) {
      var el = waveEls[i];
      el.style.height = (state.playing ? Number(el.dataset.h) : WAVE_REST_PCT) + '%';
    }
  }
  /* ---------- 音浪形态二：波浪线 = 贴着基线的单侧脊线 ----------
     参考图实测（1296×660 的底部波形带，逐列取亮度 >168 的像素）：648 个采样列里 387 列的
     描边**下缘**恒落在同一条 y=88 上，69% 的列贴着这条地板起伏 ≤1px，其余是稀疏的圆头峰——
     最高的那枚在 85% 宽度处，44px 高、上升 32px / 下降 40px 的不对称钟形；描边只有 1–2px，
     上下各 1–2 行亮度就回到背景，既没有面积填充也没有宽光晕。
     所以线形不是绕中轴的对称锯齿，而是「一条地板 + 向上起峰」；峰高按 `cut` 分成两段曲线
     （阈值以下只给 10 单位缓坡，以上按 `env^1.35` 陡升），于是常见包络也读得出参考图那种
     「大片平地 + 少数尖峰」的性格（连续的幂曲线会把整条线抬成鼓包）。
     律动是**逐点**的：已播段那一条的第 i 点吃它所在位置那一档实时电平（档间连续插值，不留
     12 段台阶），只改高度不改横坐标——x→时间 的 slider 语义仍然成立，拖到哪儿还是哪儿。
     未播段那一条始终是**静态包络**（`#wavePathIdle` 只在建线时画一次）：它是你即将拖进去的那张地图。 */
  var RIDGE = {
    base: 92,       /* 基线（viewBox 100 高），与 #waveHeadBar 的 y2 同值 */
    rest: 2,        /* 贴地那 1–2px 描边，静音也不塌成零 */
    cut: 0.55,      /* 死区阈值：包络在它以下算「平地」，参考图 69% 的列就在这以下 */
    dead: 10,       /* 阈值那一段只给 10 单位缓坡（量程的 15%），安静段落不至于趴成零 */
    shape: 50,      /* 阈值以上的峰增益：cut→1 之间最多再抬 50 */
    pow: 1.35,      /* 阈值以上走幂曲线，「很响」比「中等」高出一大截，峰才是稀疏的 */
    max: 84,        /* 峰顶上限（含律动放大后夹取），留 8 单位给描边与光晕 */
    liveMin: 0.86,  /* 电平归零时的缩放：静段略塌，但仍是读得出的脊 */
    liveSpan: 0.62, /* 电平打满时多抬起来的那一截 */
    beat: 5,        /* 拍点给整条线的地基抬升（viewBox 单位） */
    restAmp: 0      /* 没在出声时整条线贴回基线：0 = 一条平线（见 paintWaveRidge 的静止轴） */
  };
  /**
   * 静止（暂停 / 停止 / 没有曲目）那一档的三条渲染路共用常量：
   * 竖条压在行高的 6%，脊线的峰高缩放取 RIDGE.restAmp（=0，即平线），
   * 缓动系数与落码 `components/WaveProgress.tsx` 的 REST_EASE / REST_EPS 同值——
   * 「平直」是产品口径，但落回过程仍然缓一档，避免看着像断线。
   */
  var WAVE_REST_PCT = 6, REST_EASE = 0.18, REST_EPS = 0.002;
  /* 位置 → 电平：连续插值而不是取整档，12 档在 110 个采样点上会露出台阶 */
  function ridgeScale(i, n, bands) {
    if (!bands) return 1;
    var pos = n > 1 ? i / (n - 1) * (bands.length - 1) : 0;
    var k = Math.floor(pos), f = pos - k, b1 = Math.min(bands.length - 1, k + 1);
    return RIDGE.liveMin + RIDGE.liveSpan * (bands[k] + (bands[b1] - bands[k]) * f);
  }
  /* 包络 → 离基线多高：先按 cut 分成「缓坡 + 陡升」两段，再接 ±12% 抖动。
     连续的 env^p 在常见包络（本稿数据均值约 0.48）上会把整条线抬成鼓包，读不出参考图那种
     地板；阈值以下只留缓坡，地板才成立，而缓坡不归零是为了安静段落仍有可读的起伏。 */
  function ridgeRelief(v) {
    if (v <= RIDGE.cut) return (v / RIDGE.cut) * RIDGE.dead;
    return RIDGE.dead + Math.pow((v - RIDGE.cut) / (1 - RIDGE.cut), RIDGE.pow) * RIDGE.shape;
  }
  function ridgePoints(n, src, seed, bands, lift, amp) {
    var pts = [];
    var k = amp === undefined ? 1 : amp;   /* 静止因子：0 = 平线，1 = 完全按包络起峰 */
    for (var i = 0; i < n; i++) {
      var v = Math.min(1, Math.max(0, src[Math.floor(i / n * src.length)] || 0));
      var jit = 1 + (hash01(i, seed) * 2 - 1) * 0.12;   /* ±12% 确定性抖动，避免机械等幅 */
      var a = (RIDGE.rest + ridgeRelief(v) * jit) * ridgeScale(i, n, bands);
      pts.push([i / (n - 1) * 1000, RIDGE.base - Math.min(RIDGE.max, a) * k - (lift || 0) * k]);
    }
    return pts;
  }
  /* 采样点横等距，播放头 y 在相邻两点间线性内插（落码走同一条贝塞尔的解析求值） */
  function ridgeYAt(pts, ratio) {
    if (!pts.length) return RIDGE.base;
    var pos = Math.max(0, Math.min(1, ratio)) * (pts.length - 1);
    var i = Math.floor(pos), f = pos - i, b = Math.min(pts.length - 1, i + 1);
    return pts[i][1] + (pts[b][1] - pts[i][1]) * f;
  }
  /* 设计稿没有真音频：这一路合成电平只服务波浪线的律动演示，形状与落码的
     `hooks/useAudioLevels` 同构（低频吃拍点、高频吃四成），落码由真频谱顶上。 */
  var RIDGE_BANDS = 12;
  function ridgeLevels(t) {
    var spb = 60 / 96, bp = (t / spb) % 1;
    var kick = Math.pow(1 - Math.min(1, bp / 0.34), 2.6);
    var swell = 0.5 + 0.5 * Math.sin(t * 0.55);   /* 段落起伏：主歌收敛 / 副歌铺开 */
    var out = [];
    for (var b = 0; b < RIDGE_BANDS; b++) {
      var w = 0.4 + 0.6 * (1 - b / (RIDGE_BANDS - 1));
      out.push(Math.max(0, Math.min(1, 0.26 + 0.46 * swell * w + kick * w * 0.66 + 0.1 * Math.sin(t * 2.1 + b * 0.9))));
    }
    return out;
  }
  var ridgeN = 0, ridgeSeed = 0, ridgeAmp = 1;
  function buildWaveLine(w, src) {
    ridgeN = Math.max(40, Math.min(150, Math.round(w / 9)));
    ridgeSeed = ridgeSeedOf();
    if (!src || !src.length) return;
    /* 未播层＝静态地图，只在建线时画一次；已播层由 paintWaveRidge 逐帧顶上。
       两层都吃当前静止因子：暂停中重建线（切歌 / 改宽度）不该画出一条起峰的线 */
    $('#wavePathIdle').setAttribute('d', smoothPath(ridgePoints(ridgeN, src, ridgeSeed, null, 0, ridgeAmp)));
    paintWaveLine(null, 0, ridgeAmp);
  }
  function ridgeSeedOf() {
    var id = String(track().id || ''), seed = 0;
    for (var c = 0; c < id.length; c++) seed += id.charCodeAt(c);
    return seed;
  }
  /* bands 传 null 即不吃实时电平（只按包络），首帧之前与减少动画都是这一态；
     amp 传 0 则整条贴回基线——暂停 / 停止的平线由此给出 */
  function paintWaveLine(bands, lift, amp) {
    var t = track(), src = t.wave;
    if (!ridgeN || !src || !src.length) return;
    var play = ridgePoints(ridgeN, src, ridgeSeed, bands, lift, amp);
    $('#wavePathPlay').setAttribute('d', smoothPath(play));
    $('#waveHead').setAttribute('cy', ridgeYAt(play, t.dur ? state.time / t.dur : 0).toFixed(1));
  }
  function paintWaveRidge(t) {
    if (state.wave !== 'line' || state.motion) return;   /* 减少动画：留在最后一帧，不再重画 */
    /* 画布已用 AnalyserNode 真读数接管这一行（viz.css 把 .wave__line 藏了），
       这条吃 96bpm 合成电平的 SVG 就停在最后一帧，不再逐帧白烧一次路径。 */
    var vd = document.documentElement.dataset;
    if (vd.viz === 'now' && vd.vizLive === '1') return;
    /* 静止轴：没在出声就把峰高缩放朝 RIDGE.restAmp 缓动到平线，播放才回 1。
       平直是产品口径——暂停 / 停止时这一行读得出「没在播」，而不是定格成这首歌的波形。 */
    var goal = state.playing ? 1 : RIDGE.restAmp;
    var delta = goal - ridgeAmp;
    var next = Math.abs(delta) < REST_EPS ? goal : ridgeAmp + delta * REST_EASE;
    var moved = next !== ridgeAmp;
    ridgeAmp = next;
    /* 已经躺平就别每帧重写同一条平线：目标与现值都是 restAmp，形状不会变 */
    if (!moved && goal === RIDGE.restAmp) return;
    /* 未播层跟着静止因子走（不吃电平，只跟着一起躺平），否则回落途中两条会错开一截 */
    if (moved) {
      var src = track().wave;
      if (ridgeN && src && src.length) {
        $('#wavePathIdle').setAttribute('d', smoothPath(ridgePoints(ridgeN, src, ridgeSeed, null, 0, next)));
      }
    }
    var spb = 60 / 96;
    paintWaveLine(state.playing ? ridgeLevels(t) : null,
      state.playing ? Math.pow(1 - Math.min(1, (t % spb) / spb), 2.6) * RIDGE.beat : 0, next);
  }
  var lastPlayed = -1, lastLineX = -1;
  function paintWave(force) {
    var t = track();
    var ratio = t.dur ? state.time / t.dur : 0;
    var lx = ratio * 1000;
    if (force || Math.abs(lx - lastLineX) > 0.6) {
      if (window.SM_VIZ) SM_VIZ.progress(ratio);   /* 频谱柱的已播/未播分界跟着同一根播放头走 */
      $('#waveClipRect').setAttribute('width', lx.toFixed(1));
      $('#waveHead').setAttribute('cx', lx.toFixed(1));
      $('#waveHeadBar').setAttribute('x1', lx.toFixed(1));
      $('#waveHeadBar').setAttribute('x2', lx.toFixed(1));
      lastLineX = lx;
    }
    var head = Math.floor(ratio * waveEls.length);
    if (!force && head === lastPlayed) { return; }
    for (var i = 0; i < waveEls.length; i++) {
      var played = i <= head;
      if (waveEls[i].classList.contains('is-played') !== played || waveEls[i].classList.contains('is-head')) {
        waveEls[i].classList.toggle('is-played', played);
      }
      if (waveEls[i].classList.contains('is-head')) waveEls[i].classList.remove('is-head');
    }
    if (waveEls[head]) waveEls[head].classList.add('is-head');
    lastPlayed = head;
  }
  function setWave(mode) {
    state.wave = mode === 'line' ? 'line' : 'bars';
    applyTheme();
    save();
    toast(state.wave === 'line' ? '音浪：波浪线' : '音浪：竖条',
          state.wave === 'line' ? 'i-wave-line' : 'i-waveform');
  }

  /* 音浪行只剩形态开关：拖拽与键盘 seek 都在下面的进度线上（#seekLine） */
  function bindWave() {
    $('#btnWaveToggle').addEventListener('click', function () {
      setWave(state.wave === 'bars' ? 'line' : 'bars');
    });
    $$('.seg [data-wave]').forEach(function (b) {
      b.addEventListener('click', function () { setWave(b.dataset.wave); });
    });
  }

  /* ---------------------------- 进度线 ----------------------------
     这一根线原本只是右栏底部的一条装饰性分隔线。音浪行改成纯律动（只留已播/未播底色）
     之后，seek 的命中区搬到这里，形制复用 base.css 的 .slider 基元。
     比例直接按 .slider__rail 的盒算：进度线不带内边距，轨道宽度就是命中宽度，
     不像音浪行那样要扣容器的左右内缩。 */
  function bindSeek() {
    var line = $('#seekLine'), rail = $('.slider__rail', line), tip = $('#seekTip');
    var dragging = false;
    function ratioFrom(ev) {
      var r = rail.getBoundingClientRect();
      return Math.max(0, Math.min(1, ((ev.clientX || 0) - r.left) / Math.max(1, r.width)));
    }
    function grab(ev) { try { line.setPointerCapture(ev.pointerId); } catch (e) { /* 合成指针不可捕获时忽略 */ } }
    line.addEventListener('pointermove', function (ev) {
      var q = ratioFrom(ev);
      tip.style.left = (q * 100) + '%';
      tip.textContent = mmss(q * track().dur);
      if (dragging) seek(q * track().dur);
    });
    line.addEventListener('pointerdown', function (ev) {
      dragging = true; seek(ratioFrom(ev) * track().dur); grab(ev);
    });
    line.addEventListener('pointerup', function () { dragging = false; });
    line.addEventListener('pointercancel', function () { dragging = false; });
    line.addEventListener('keydown', function (ev) {
      /* 步进口径沿用音浪行原来的那套：←/→ 5 秒（Shift 30 秒），↑/↓ 固定 5 秒，Home/End 到两端 */
      var step = ev.shiftKey ? 30 : 5;
      if (ev.key === 'ArrowLeft') { seek(state.time - step); ev.preventDefault(); }
      if (ev.key === 'ArrowRight') { seek(state.time + step); ev.preventDefault(); }
      if (ev.key === 'ArrowUp') { seek(state.time + 5); ev.preventDefault(); }
      if (ev.key === 'ArrowDown') { seek(state.time - 5); ev.preventDefault(); }
      if (ev.key === 'Home') { seek(0); ev.preventDefault(); }
      if (ev.key === 'End') { seek(track().dur - 1); ev.preventDefault(); }
    });
  }

  /* 进度线的三件事：填充与滑块位置（--p）、aria 读数、气泡。
     气泡只在键盘聚焦时跟播放头走——指针悬停时它归 pointermove 管，
     这里再写一次会把用户正指着的那个位置顶掉。 */
  function syncSeek() {
    var line = $('#seekLine');
    if (!line) return;
    var t = track();
    var r = t.dur ? Math.max(0, Math.min(1, state.time / t.dur)) : 0;
    line.style.setProperty('--p', (r * 100).toFixed(2) + '%');
    line.setAttribute('aria-valuemax', t.dur);
    line.setAttribute('aria-valuenow', Math.floor(state.time));
    line.setAttribute('aria-valuetext', mmss(state.time) + ' / ' + mmss(t.dur));
    if (document.activeElement === line) {
      var tip = $('#seekTip');
      tip.style.left = (r * 100) + '%';
      tip.textContent = mmss(state.time);
    }
  }

  /* ---------------------------- 歌词 ---------------------------- */
  function lyricAt(t) {
    var ly = track().lyrics, i = 0;
    for (var k = 0; k < ly.length; k++) { if (ly[k].t <= t) i = k; else break; }
    return i;
  }
  function renderLyrics() {
    var ly = track().lyrics;
    /* 预览列 */
    $('#lyPreview').innerHTML = '<div class="lyric-preview__inner" id="lyInner">' +
      ly.map(function (l, i) {
        return '<p class="ly-line" data-i="' + i + '">' + esc(l.text) + '</p>';
      }).join('') + '</div>';
    /* 全屏 */
    $('#lyFull').innerHTML = ly.map(function (l, i) {
      return '<p class="ly-line--full" data-i="' + i + '">' + esc(l.text) + '</p>';
    }).join('');
    if (state.lymode === 'karaoke') splitWords();
  }
  function splitWords() {
    $$('#lyFull .ly-line--full').forEach(function (p) {
      var txt = p.textContent;
      p.innerHTML = txt.split('').map(function (c) {
        return c === ' ' ? ' ' : '<span class="word">' + esc(c) + '</span>';
      }).join('');
    });
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  /* 预览列：把当前行推到可视区中线 */
  function centerPreview(a) {
    var inner = $('#lyInner'), host = $('#lyPreview');
    if (!inner || !host) return;
    var el = inner.children[a];
    if (!el) return;
    var delta = el.offsetTop + el.offsetHeight / 2 - host.clientHeight / 2;
    inner.style.transform = 'translateY(' + (-delta) + 'px)';
  }

  var lastActive = -1;
  function syncLyric(scroll) {
    var ly = track().lyrics;
    var a = lyricAt(state.time);
    var states = { prev2: a - 2, prev1: a - 1, active: a, next1: a + 1, next2: a + 2 };

    if (a !== lastActive) {
      $$('#lyFull .ly-line--full').forEach(function (p) {
        var i = +p.dataset.i, cls = 'far';
        Object.keys(states).forEach(function (k) { if (states[k] === i) cls = k; });
        p.setAttribute('data-state', cls);
      });
      $$('#lyPreview .ly-line').forEach(function (p) {
        var i = +p.dataset.i, cls = 'next2';
        Object.keys(states).forEach(function (k) { if (states[k] === i) cls = k; });
        p.setAttribute('data-state', Math.abs(i - a) > 2 ? 'next2' : cls);
      });
      centerPreview(a);
      if (scroll && state.view === 'lyrics') {
        var el = $('#lyFull .ly-line--full[data-state="active"]');
        if (el) {
          /* 页面不可见时 smooth 会被挂起，退回瞬时滚动，避免歌词停在原位 */
          var smooth = !state.motion && document.visibilityState === 'visible';
          $('#lyScroll').scrollTo({
            top: el.offsetTop - ($('#lyScroll').clientHeight - el.offsetHeight) / 2,
            behavior: smooth ? 'smooth' : 'auto'
          });
        }
      }
      lastActive = a;
    }

    /* 逐字进度 */
    if (state.lymode === 'karaoke') {
      var cur = $('#lyFull .ly-line--full[data-state="active"]');
      if (cur) {
        var words = $$('.word', cur);
        var t0 = ly[a].t, t1 = (ly[a + 1] ? ly[a + 1].t : track().dur);
        var p = t1 > t0 ? (state.time - t0) / (t1 - t0) : 1;
        var cut = Math.floor(p * words.length);
        for (var i = 0; i < words.length; i++) words[i].classList.toggle('is-spun', i < cut);
      }
    }
  }

  /* ---------------------------- 曲目渲染 ---------------------------- */
  function renderTrack(announce) {
    var t = track(), al = albumOf(t);
    $('#npTitle').textContent = t.title;
    $('#npArtist').textContent = t.artist;
    $('#npAlbum').textContent = al.name;
    $('#lyTitle').textContent = t.title;
    $('#lyMeta').textContent = t.artist + ' · ' + al.name;
    $('#mbTitle').textContent = t.title;
    $('#mbArtist').textContent = t.artist + ' · ' + al.name;
    $('#npIndex').textContent = pad(state.idx + 1) + ' / ' + pad(D.tracks.length);
    $('#npPlays').textContent = t.plays + ' 次播放';
    $('#specCodec').textContent = t.spec.codec + ' ' + t.spec.bits + ' bits';
    $('#specRate').textContent = t.spec.rate;
    $('#bitDepth').textContent = t.spec.bits + 'bit / ' + t.spec.rate;
    $('#tRem').textContent = '-' + mmss(t.dur - state.time);
    syncSeek();   /* 进度线的 aria-valuemax 随曲目时长走 */

    /* 音质标签 */
    var tags = [
      '<span class="chip chip--lossless">' + t.spec.codec + '</span>',
      '<span class="chip">' + t.spec.bits + ' BIT</span>',
      '<span class="chip">' + t.spec.rate + '</span>'
    ];
    if (t.spec.extra) tags.push('<span class="chip">' + t.spec.extra + '</span>');
    tags.push('<span class="chip">' + al.year + '</span>');
    $('#npTags').innerHTML = tags.join('');
    $('#npHiRes').hidden = !(t.spec.bits >= 24);

    /* 封面（双层交叉淡入）：专辑没封面时背景仍要有那一层，用默认氛围底顶上（DEFAULT_BG）。
       它换的是**同一层的图**，不是新增一层常驻清晰的底，所以虚化滑杆、饱和度/压暗与
       海报压暗层对它同样生效；本稿每盘都有封面，这条分支是写下来给落码对齐用的。 */
    var next = $('#stageArt').classList.contains('is-on') ? $('#stageArt2') : $('#stageArt');
    var other = next === $('#stageArt') ? $('#stageArt2') : $('#stageArt');
    next.style.backgroundImage = 'url("' + (al.art || DEFAULT_BG) + '")';
    next.classList.add('is-on'); other.classList.remove('is-on');
    $('#discArt').src = al.art;
    $('#discArt').alt = '《' + t.title + '》专辑封面';
    $('#lyArt').src = al.art;
    $('#mbArt').src = al.art;
    $('#tCur').textContent = mmss(state.time);

    updateLike();
    renderLyrics();
    buildWave();
    lastActive = -1;
    syncLyric(false);
    markQueueActive();
    if (announce) {
      $('#liveRegion').textContent = '正在播放 ' + t.title + '，演唱 ' + t.artist;
    }
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function updateLike() {
    var t = track(), on = !!state.liked[t.id];
    var b = $('#btnLike');
    b.setAttribute('aria-pressed', String(on));
    b.querySelector('use').setAttribute('href', on ? '#i-heart-fill' : '#i-heart');
    $('#btnLikeText').textContent = on ? '已收藏' : '收藏';
    b.classList.toggle('btn--primary', on);
    b.classList.toggle('btn--ghost', !on);
    $('#btnLike').style.color = on ? '' : 'var(--text-2)';
  }

  /* ---------------------------- 队列 / 音乐库 ---------------------------- */
  function renderQueue() {
    var total = state.order.reduce(function (s, oi) { return s + D.tracks[oi].dur; }, 0);
    $('#queueCount').textContent = state.order.length + ' 首 · ' + Math.floor(total / 60) + ':' + pad(total % 60);
    $('#queueList').innerHTML =
      '<p class="queue__section">当前播放队列' + (state.src ? ' · 来自 ' + esc(state.src) : '') +
      ' · ' + (state.shuffle ? '随机' : '顺序') + '</p>' +
      state.order.map(function (oi, pos) {
        var t = D.tracks[oi], al = albumOf(t);
        return rowHTML(t, al, pos, pos === state.idx, { del: true, grip: true });
      }).join('');
  }
  function rowHTML(t, al, pos, playing, opts) {
    opts = opts || {};
    var side = '';
    if (opts.grip) {
      side += '<button class="icon-btn icon-btn--sm row__grip" type="button" title="拖动或按 ↑ / ↓ 调整顺序"' +
        ' aria-label="调整 ' + esc(t.title) + ' 的播放顺序"><i aria-hidden="true"></i><i aria-hidden="true"></i>' +
        '<i aria-hidden="true"></i></button>';
    }
    side += '<span class="row__dur">' + mmss(t.dur) + '</span>';
    if (opts.more !== false) {
      side += '<button class="icon-btn icon-btn--sm row__more" aria-label="' + esc(t.title) + ' 更多操作"' +
        ' data-more="' + t.id + '"><svg aria-hidden="true"><use href="#i-more"/></svg></button>';
    }
    if (opts.del) {
      side += '<button class="icon-btn icon-btn--sm del" aria-label="从队列移除 ' + esc(t.title) + '"' +
        ' data-del="' + t.id + '"><svg aria-hidden="true"><use href="#i-trash"/></svg></button>';
    }
    return '<div class="row queue__row' + (playing ? ' is-playing' : '') + '" data-track="' + t.id + '"' +
      (opts.grip ? ' draggable="true"' : '') + (playing ? ' aria-current="true"' : '') +
      ' tabindex="0" role="button" aria-label="播放 ' + esc(t.title) + '">' +
      '<div class="row__thumb"><img src="' + al.art + '" alt=""><span class="row__num">' + pad(pos + 1) + '</span>' +
      '<span class="eq row__eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
      '<button class="row__play" tabindex="-1" aria-hidden="true"><svg><use href="#i-play"/></svg></button></div>' +
      '<div class="row__main"><div class="row__title">' + esc(t.title) + '</div>' +
      '<div class="row__meta">' + esc(t.artist) + ' · ' + esc(al.name) + ' · ' + t.spec.codec + ' ' + t.spec.bits + 'bit</div></div>' +
      '<div class="row__side">' + side + '</div>' +
      '</div>';
  }
  function markQueueActive() {
    /* 播放态形制要同时落在队列、收藏、搜索结果与详情页的行上 */
    var cur = track().id;
    $$('.queue__row').forEach(function (r) {
      var on = r.dataset.track === cur;
      r.classList.toggle('is-playing', on);
      if (on) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
    });
  }
  function reorderQueue(from, to) {
    var n = state.order.length;
    if (from === to || from < 0 || to < 0 || from >= n || to >= n) return false;
    var curId = track().id;
    var moved = state.order.splice(from, 1)[0];
    state.order.splice(to, 0, moved);
    state.idx = Math.max(0, state.order.indexOf(idxOfTrack(curId)));
    renderQueue(); markQueueActive();
    return true;
  }

  function renderLibrary() {
    $('#recentCards').innerHTML = D.albums && Object.keys(D.albums).map(function (k) {
      var al = D.albums[k];
      var t = D.tracks.filter(function (x) { return x.album === al.id; })[0];
      return cardHTML('album', al.id, al.art, al.name, al.artist + ' · ' + al.year,
        (t && t.spec.bits >= 24 ? 'Hi-Res' : '无损'), al.name + ' 专辑封面');
    }).join('');

    $('#catalogCount').textContent = D.tracks.length + ' 首';
    $('#catalogList').innerHTML = D.tracks.map(function (t, i) {
      return rowHTML(t, albumOf(t), i, t.id === track().id);
    }).join('');

    $('#plCards').innerHTML = D.playlists.map(function (p) {
      return cardHTML('pl', p.id, p.art, p.name, p.count + ' 首 · ' + p.owner,
        p.mine ? '自建' : '编辑精选', p.name + ' 歌单封面', p.mine);
    }).join('');

    var favs = D.tracks.filter(function (t) { return state.liked[t.id]; });
    $('#favCount').textContent = favs.length;
    $('#favList').innerHTML = favs.length ? favs.map(function (t, i) {
      return rowHTML(t, albumOf(t), i, t.id === track().id);
    }).join('') : '<div class="empty"><svg><use href="#i-heart"/></svg><p>还没有收藏，按 H 收藏当前曲目</p></div>';
  }
  /* 卡片：整面可点＝进详情，右下角悬浮＝直接开播，两个命中区互不遮挡；
     自建歌单右上角多一枚管理钮（与卡面同级，不嵌套在按钮里） */
  function cardHTML(kind, id, art, title, sub, tag, alt, manage) {
    var ref = kind + ':' + id;
    return '<div class="card" data-kind="' + kind + '" data-id="' + id + '">' +
      '<div class="card__art"><img src="' + art + '" alt="' + esc(alt || title) + ' 封面">' +
      (manage ? '<button class="card__manage" type="button" data-manage="' + esc(id) + '"' +
        ' aria-label="管理歌单" title="管理歌单 · ' + esc(title) + '">' +
        '<svg aria-hidden="true"><use href="#i-list"/></svg></button>' : '') +
      '<button class="card__fab" type="button" data-play="' + ref + '" aria-label="立即播放《' + esc(title) + '》">' +
      '<svg><use href="#i-play"/></svg></button></div>' +
      '<div class="card__title">' + esc(title) + '</div>' +
      '<div class="card__sub">' + esc(sub) + '</div>' +
      '<span class="chip" style="margin-top:8px">' + esc(tag) + '</span>' +
      '<button class="card__face" type="button" data-open="' + ref + '" aria-label="打开《' + esc(title) + '》详情"></button>' +
      '</div>';
  }

  /* ======================================================================
     歌单管理 / 添加到歌单（设计稿不接服务端：只改内存名册 D.playlists）
     ====================================================================== */
  var manageLayer = null, addPlLayer = null, manageId = '', addPlTrackId = '', plmConfirmAct = '';
  var plSeq = D.playlists.length;

  function myPlaylistOf(id) {
    return D.playlists.filter(function (p) { return p.id === id && p.mine; })[0] || null;
  }
  function nextPlId() {
    var id;
    do { plSeq += 1; id = 'p' + plSeq; } while (playlistById(id));
    return id;
  }
  /* 登录后显示歌单同步条；设计稿只演示 synced 一态，其余相位与文案见 README */
  function updatePlSync() {
    var bar = $('#plSync');
    if (!bar) return;
    var on = !!state.signedIn;
    bar.hidden = !on;
    if (!on) return;
    bar.dataset.phase = 'synced';
    $('#plSyncLabel').textContent = '歌单已同步';
    $('#btnPlSyncRetry').hidden = true;
  }
  function plmSummaryText(p) {
    if (p.count > p.ids.length) {
      return '自建歌单 · 名册 ' + p.count + ' 首 · 演示只列 ' + p.ids.length + ' 首示例';
    }
    return '自建歌单 · 共 ' + p.ids.length + ' 首';
  }
  function renderManage() {
    var p = myPlaylistOf(manageId);
    if (!p) { if (manageLayer.isOpen()) manageLayer.close(); return; }
    $('#plmMain').hidden = false;
    $('#plmConfirm').hidden = true;
    $('#plmTitle').textContent = p.name;
    $('#plmSummary').textContent = plmSummaryText(p);
    $('#btnPlPlay').disabled = !p.ids.length;
    $('#btnPlClear').disabled = !p.ids.length;
    $('#plmTracks').innerHTML = p.ids.length ? p.ids.map(function (tid, i) {
      var t = trackById(tid);
      var label = t ? t.title : tid;
      var main = t
        ? '<button class="pl-row__main" type="button" data-plm-play="' + esc(tid) + '" aria-label="播放 ' + esc(label) + '">' +
          '<span class="pl-row__title">' + esc(label) + '</span>' +
          '<span class="pl-row__meta">' + esc(t.artist) + ' · ' + esc(albumOf(t).name) + '</span></button>'
        : '<div class="pl-row__main pl-row__main--missing">' +
          '<span class="pl-row__title">不在当前曲库</span>' +
          '<span class="pl-row__meta">' + esc(tid) + ' · 同步时仍会保留</span></div>';
      return '<div class="pl-row" role="listitem" data-key="' + esc(tid) + '">' + main +
        '<span class="pl-row__dur">' + (t ? mmss(t.dur) : '—') + '</span>' +
        '<button class="icon-btn icon-btn--sm" type="button" data-plm-move="-1"' + (i === 0 ? ' disabled' : '') +
        ' aria-label="上移 ' + esc(label) + '" title="上移"><svg class="is-up" aria-hidden="true"><use href="#i-chevron-down"/></svg></button>' +
        '<button class="icon-btn icon-btn--sm" type="button" data-plm-move="1"' + (i === p.ids.length - 1 ? ' disabled' : '') +
        ' aria-label="下移 ' + esc(label) + '" title="下移"><svg aria-hidden="true"><use href="#i-chevron-down"/></svg></button>' +
        '<button class="icon-btn icon-btn--sm del" type="button" data-plm-remove="' + esc(tid) +
        '" aria-label="从歌单移除 ' + esc(label) + '" title="移出歌单"><svg aria-hidden="true"><use href="#i-trash"/></svg></button>' +
        '</div>';
    }).join('') : '<div class="empty pl-empty"><svg aria-hidden="true"><use href="#i-list"/></svg>' +
      '<p>这张歌单还没有曲目</p><p class="badge-note">从曲库或收藏曲目里把歌加进来</p></div>';
  }
  function openManage(id) {
    var p = myPlaylistOf(id);
    if (!p) return;
    manageId = id;
    plmConfirmAct = '';
    F.setErr($('#f-plm-name'), '');
    $('#in-plm-name').value = p.name;
    renderManage();
    manageLayer.open();
  }
  function openPlmConfirm(act) {
    var p = myPlaylistOf(manageId);
    if (!p) return;
    if (act === 'clear' && !p.ids.length) return;
    plmConfirmAct = act;
    $('#plmMain').hidden = true;
    $('#plmConfirm').hidden = false;
    if (act === 'delete') {
      $('#plmTitle').textContent = '删除歌单';
      $('#plmSummary').textContent = '删除《' + p.name + '》？本机与服务端上的这份歌单都会删除，曲目本身不受影响。';
      $('#btnPlmOk').textContent = '确认删除';
    } else {
      $('#plmTitle').textContent = '清空曲目';
      $('#plmSummary').textContent = '清空《' + p.name + '》里的全部曲目？歌单本身会保留。';
      $('#btnPlmOk').textContent = '确认清空';
    }
    $('#btnPlmCancel').focus();
  }
  function closePlmConfirm() {
    plmConfirmAct = '';
    var p = myPlaylistOf(manageId);
    if (!p) return;
    $('#in-plm-name').value = p.name;
    renderManage();
  }
  function applyPlmConfirm() {
    var p = myPlaylistOf(manageId);
    if (!p) return;
    var act = plmConfirmAct;
    plmConfirmAct = '';
    if (act === 'delete') {
      var idx = D.playlists.indexOf(p);
      if (idx >= 0) D.playlists.splice(idx, 1);
      manageLayer.close();
      renderLibrary();
      toast('已删除歌单 · ' + p.name, 'i-trash');
      return;
    }
    if (act === 'clear') {
      p.ids = [];
      p.count = 0;
      renderLibrary();
      renderManage();
      toast('已清空歌单 · ' + p.name, 'i-trash');
    }
  }
  function onPlmRename(e) {
    if (e) e.preventDefault();
    var p = myPlaylistOf(manageId);
    if (!p) return;
    var name = $('#in-plm-name').value.trim();
    if (!name) { F.setErr($('#f-plm-name'), '歌单名称不能为空'); $('#in-plm-name').focus(); return; }
    if (name.length > 40) { F.setErr($('#f-plm-name'), '歌单名称最长 40 字'); return; }
    F.setErr($('#f-plm-name'), '');
    if (name === p.name) return;
    p.name = name;
    $('#in-plm-name').value = name;
    renderLibrary();
    renderManage();
    toast('已重命名歌单 · ' + name, 'i-edit');
  }
  function onPlmTracksClick(e) {
    var p = myPlaylistOf(manageId);
    if (!p) return;
    var hit;
    if ((hit = e.target.closest('[data-plm-play]'))) {
      var t = trackById(hit.dataset.plmPlay);
      if (!t) return;
      manageLayer.close();
      playTrackById(t.id);
      return;
    }
    if ((hit = e.target.closest('[data-plm-move]'))) {
      var key = hit.closest('.pl-row').dataset.key;
      var i = p.ids.indexOf(key);
      var to = i + (+hit.dataset.plmMove);
      if (i < 0 || to < 0 || to >= p.ids.length) return;
      p.ids.splice(i, 1);
      p.ids.splice(to, 0, key);
      renderManage();
      toast('已调整歌单顺序 · 第 ' + (to + 1) + ' 位', 'i-list');
      return;
    }
    if ((hit = e.target.closest('[data-plm-remove]'))) {
      var rid = hit.dataset.plmRemove;
      var at = p.ids.indexOf(rid);
      if (at < 0) return;
      p.ids.splice(at, 1);
      p.count = Math.max(0, p.count - 1);
      var rt = trackById(rid);
      renderLibrary();
      renderManage();
      toast('已从歌单移除 · ' + (rt ? rt.title : rid), 'i-trash');
    }
  }
  function playManaged() {
    var p = myPlaylistOf(manageId);
    if (!p) return;
    var ts = p.ids.map(trackById).filter(Boolean);
    if (!ts.length) { toast('这里还没有可播放的曲目', 'i-alert'); return; }
    manageLayer.close();
    playList(ts, ts[0].id, p.name);
    toast('播放全部 · ' + p.name + '（' + ts.length + ' 首）', 'i-play');
  }
  function addPlListHTML(t) {
    var mine = D.playlists.filter(function (p) { return p.mine; });
    if (!mine.length) return '<p class="pl-pick__empty">还没有自建歌单，可以在下面新建一张。</p>';
    return mine.map(function (p) {
      var has = p.ids.indexOf(t.id) >= 0;
      return '<button class="pl-pick__item" type="button" data-addpl="' + esc(p.id) + '"' +
        (has ? ' aria-pressed="true"' : '') + '>' +
        '<span class="pl-pick__name">' + esc(p.name) + '</span>' +
        '<span class="pl-pick__meta">' + (has ? '已在歌单' : p.count + ' 首') + '</span>' +
        '<svg aria-hidden="true"><use href="#' + (has ? 'i-check' : 'i-plus') + '"/></svg>' +
        '</button>';
    }).join('');
  }
  function renderAddPl() {
    var t = trackById(addPlTrackId);
    if (!t) return;
    $('#addPlTrack').textContent = t.title;
    $('#addPlList').innerHTML = addPlListHTML(t);
  }
  function openAddPl(id) {
    var t = trackById(id);
    if (!t) return;
    addPlTrackId = id;
    $('#in-addpl-name').value = '';
    F.setErr($('#f-addpl-name'), '');
    renderAddPl();
    addPlLayer.open();
  }
  function addPlClick(e) {
    var hit = e.target.closest('[data-addpl]');
    if (!hit) return;
    var t = trackById(addPlTrackId), p = playlistById(hit.dataset.addpl);
    if (!t || !p || !p.mine) return;
    if (p.ids.indexOf(t.id) >= 0) { toast('《' + p.name + '》里已有这首', 'i-info'); return; }
    p.ids.push(t.id);
    p.count += 1;
    renderAddPl();
    renderLibrary();
    toast('已加入《' + p.name + '》', 'i-check');
  }
  function onAddPlNew(e) {
    if (e) e.preventDefault();
    var t = trackById(addPlTrackId);
    if (!t) return;
    var name = $('#in-addpl-name').value.trim();
    if (!name) { F.setErr($('#f-addpl-name'), '歌单名称不能为空'); $('#in-addpl-name').focus(); return; }
    if (name.length > 40) { F.setErr($('#f-addpl-name'), '歌单名称最长 40 字'); return; }
    F.setErr($('#f-addpl-name'), '');
    var p = {
      id: nextPlId(), name: name, count: 1, art: 'assets/art/cover-mist.jpg',
      owner: me.name, desc: '新建的自建歌单（演示）', tags: ['自建'],
      plays: '0', subs: '0', ids: [t.id], mine: true
    };
    D.playlists.push(p);
    $('#in-addpl-name').value = '';
    renderAddPl();
    renderLibrary();
    toast('已新建歌单并加入 · ' + name, 'i-check');
  }
  function bindPlaylistUI() {
    manageLayer = mkLayer($('#dlgPlManage'), {
      backdrop: '#backdrop',
      onClose: function () { manageId = ''; plmConfirmAct = ''; }
    });
    addPlLayer = mkLayer($('#dlgAddPl'), {
      backdrop: '#backdrop',
      onClose: function () { addPlTrackId = ''; }
    });
    $('#formPlRename').addEventListener('submit', onPlmRename);
    $('#in-plm-name').addEventListener('input', function () {
      if ($('#f-plm-name').classList.contains('is-invalid')) F.setErr($('#f-plm-name'), '');
    });
    $('#plmTracks').addEventListener('click', onPlmTracksClick);
    $('#btnPlPlay').addEventListener('click', playManaged);
    $('#btnPlClear').addEventListener('click', function () { openPlmConfirm('clear'); });
    $('#btnPlDelete').addEventListener('click', function () { openPlmConfirm('delete'); });
    $('#btnPlmCancel').addEventListener('click', closePlmConfirm);
    $('#btnPlmOk').addEventListener('click', applyPlmConfirm);
    $('#addPlList').addEventListener('click', addPlClick);
    $('#formAddPl').addEventListener('submit', onAddPlNew);
    $('#in-addpl-name').addEventListener('input', function () {
      if ($('#f-addpl-name').classList.contains('is-invalid')) F.setErr($('#f-addpl-name'), '');
    });
    $('#plCards').addEventListener('click', function (e) {
      var hit = e.target.closest('[data-manage]');
      if (!hit) return;
      e.stopPropagation();
      openManage(hit.dataset.manage);
    });
  }

  /* ======================================================================
     账户 / 搜索 / 详情 / 个人中心
     浮层、校验、倒计时、验证码分格全部复用共享层 SM_FORM，与 auth.html 同形制。
     除登录态（soforge-music-auth-v1）外，这一层不新增任何存储键。
     ====================================================================== */

  /* 页签与数字键 1–4 的语义保持不变；辅助视图用返回栈退出，不加第五个页签 */
  var MAIN = ['now', 'lyrics', 'queue', 'library'];
  var AUX_VIEWS = ['search', 'me', 'detail'];
  var navStack = [];
  var layers = [];              /* 打开顺序：Esc 只该关掉最后打开的那一层 */

  /* 资料编辑落在这份内存副本上：名册只读，刷新即回默认值 */
  var me = (function () {
    try { return JSON.parse(JSON.stringify(D.user)); } catch (e) { return D.user; }
  })();
  var devList = D.devices.slice(0);     /* 「下线」是真删，注销账号后回到默认名册 */
  var dlQual = 'sq';                    /* 下载音质偏好，仅内存 */

  function inArr(a, v) { return a.indexOf(v) >= 0; }
  function trackById(id) { return D.tracks.filter(function (t) { return t.id === id; })[0]; }
  function playlistById(id) { return D.playlists.filter(function (p) { return p.id === id; })[0]; }
  function planOf(id) { return D.plans.filter(function (p) { return p.id === (id || me.plan); })[0]; }
  function planName(id) { var p = planOf(id); return p ? p.name : '标准'; }
  function likedList() { return D.tracks.filter(function (t) { return state.liked[t.id]; }); }
  function posOfId(id) {
    var out = -1;
    state.order.forEach(function (oi, i) { if (out < 0 && D.tracks[oi].id === id) out = i; });
    return out;
  }
  function playsNum(s) {
    var raw = String(s || '0');
    var n = parseFloat(raw.replace(/,/g, '')) || 0;
    return /万/.test(raw) ? n * 10000 : n;
  }
  function playsStr(n) {
    return n >= 10000 ? (Math.round(n / 1000) / 10) + '万' : String(Math.round(n));
  }
  /* 名册没有 size 字段，体积按位深与采样率折算，只为让读数可信 */
  function sizeMB(t) {
    var kbps = t.spec.bits >= 32 ? 9216 : t.spec.bits >= 24 ? 4608 : t.spec.bits >= 16 ? 1411 : 256;
    return Math.max(1, Math.round(t.dur * kbps / 8 / 1024));
  }
  function sizeStr(t) {
    var m = sizeMB(t);
    return m >= 1024 ? (m / 1024).toFixed(2) + ' GB' : m + ' MB';
  }

  /* ---------- 骨架 / 空态 / 失败态 ---------- */
  function skRows(n) {
    var out = '';
    for (var i = 0; i < n; i++) {
      out += '<div class="sk-row" aria-hidden="true"><span class="skeleton" style="width:46px;height:46px"></span>' +
        '<span class="sk-col"><span class="skeleton" style="height:13px;width:' + (44 + (i * 11) % 28) + '%"></span>' +
        '<span class="skeleton" style="height:11px;width:' + (22 + (i * 17) % 24) + '%"></span></span>' +
        '<span class="skeleton" style="height:11px;width:44px"></span></div>';
    }
    return out;
  }
  function skCards(n) {
    var out = '<div class="sk-cards" aria-hidden="true">';
    for (var i = 0; i < n; i++) out += '<span class="skeleton sk-card"></span>';
    return out + '</div>';
  }
  function skPad(n) {
    var out = '';
    for (var i = 0; i < (n || 3); i++) {
      out += '<div class="sk-pad" aria-hidden="true">' +
        '<span class="skeleton" style="display:block;height:54px;border-radius:var(--r-lg)"></span></div>';
    }
    return out;
  }
  function emptyHTML(icon, title, sub) {
    return '<div class="empty"><svg aria-hidden="true"><use href="#' + icon + '"/></svg>' +
      '<p>' + esc(title) + '</p>' + (sub ? '<p class="badge-note">' + esc(sub) + '</p>' : '') + '</div>';
  }
  function errHTML(title, msg) {
    return '<div class="banner banner--danger" role="alert"><svg aria-hidden="true"><use href="#i-alert"/></svg>' +
      '<span class="banner__body"><span class="banner__title">' + esc(title) + '</span>' +
      '<div>' + esc(msg) + '</div></span>' +
      '<span class="banner__act"><button class="btn btn--sm btn--ghost" type="button" data-retry>' +
      '<svg aria-hidden="true"><use href="#i-refresh"/></svg><span>重试</span></button></span></div>';
  }
  /* 骨架 → 数据。减少动画时不排计时器，避免同一帧里灰块闪一下 */
  var fillTimer = null;
  function fill(host, sk, render) {
    if (!host) return;
    clearTimeout(fillTimer);
    if (state.motion) {
      host.removeAttribute('aria-busy');
      host.innerHTML = render();
      return;
    }
    host.setAttribute('aria-busy', 'true');
    host.innerHTML = sk;
    fillTimer = setTimeout(function () {
      host.removeAttribute('aria-busy');
      host.innerHTML = render();
    }, 320);
  }

  /* ---------- 浮层登记：背景幕与 Esc 顺序 ---------- */
  function mkLayer(el, opts) {
    opts = opts || {};
    var inner = null;
    var L = {
      hasBd: !!opts.backdrop,
      isOpen: function () { return el.classList.contains('is-open'); },
      open: function () { inner.open(); },
      close: function () { inner.close(); },
      toggle: function () { inner.toggle(); }
    };
    var wasOpen = opts.onOpen, wasClose = opts.onClose;
    opts.onOpen = function () {
      if (layers.indexOf(L) < 0) layers.push(L);
      if (wasOpen) wasOpen();
    };
    opts.onClose = function () {
      var i = layers.indexOf(L);
      if (i >= 0) layers.splice(i, 1);
      syncBackdrop();
      if (wasClose) wasClose();
    };
    inner = F.layer(el, opts);
    return L;
  }
  function topLayer() { return layers.length ? layers[layers.length - 1] : null; }
  /* 多层叠加时背景幕只有一份：关掉内层后若外层仍在，幕要留着 */
  function syncBackdrop() {
    var need = $('#sheetSettings').classList.contains('is-open');
    layers.forEach(function (L) { if (L.hasBd) need = true; });
    $('#backdrop').classList.toggle('is-open', need);
  }

  /* ---------- 顶栏账户入口 ---------- */
  var gateLayer, acctLayer, pfLayer, cfLayer, rowLayer, gateOtp, stopCode = null, pendingAfterAuth = null;

  function updateAccountUI() {
    var on = state.signedIn;
    $('#acctWrap').setAttribute('data-signed', String(on));
    var btn = $('#btnAccount');
    btn.setAttribute('aria-label', on ? me.name + ' 的账户菜单' : '登录');
    btn.setAttribute('title', on ? '账户菜单' : '登录');
    var av = $('#acctAvatar');
    if (on) {
      av.style.setProperty('--h', me.hue);
      av.innerHTML = esc(me.mono);
    } else {
      av.style.removeProperty('--h');
      av.innerHTML = '<svg id="acctIco" aria-hidden="true"><use href="#i-user"/></svg>';
    }
    $('#menuAvatar').innerHTML = on ? esc(me.mono) : '';
    $('#menuAvatar').style.setProperty('--h', me.hue);
    $('#menuName').textContent = on ? me.name : '未登录';
    $('#menuHandle').textContent = on ? me.handle : '—';
    $('#menuUid').textContent = on ? me.uid : '—';
    $('#menuPlan').querySelector('span').textContent = on ? planName() : '未开通';
    $('#menuLiked').textContent = likedList().length;
    $('#menuDl').textContent = state.dl.length;
    $('#menuPlanName').textContent = on ? planName() : '—';
    $('#menuDev').textContent = devList.length;
    var unread = on ? D.notifications.filter(function (n) { return n.unread; }).length : 0;
    $('#menuUnread').hidden = !unread;
    $('#menuUnread').textContent = unread;
    updatePlSync();
    refreshMe();
  }
  /* 个人中心重渲染分两种：登录态变了走整块，只是数值变了只换头部与分区，
     免得一次下载完成就把用户正在读的分区连标签一起换掉 */
  var meAnon = null;
  function refreshMe() {
    var anon = !state.signedIn;
    if (anon !== meAnon) { renderMe(); return; }
    if (anon) return;
    $('#meHead').innerHTML = meHeadHTML();
    renderMePane();
  }

  /* ---------- 登录门禁（邮箱验证码） ---------- */
  var gateSeq = 0;
  function openGate(then) {
    pendingAfterAuth = then || null;
    gateSeq++;
    gateLayer.open();
  }
  function emailErr(v) { return F.rules.email(String(v || '').trim()); }
  function finishSignIn(kind, account) {
    var m = METHOD[kind];
    setSignedIn(true, { method: m.code, methodLabel: m.label, account: maskAccount(account) });
    var then = pendingAfterAuth;
    pendingAfterAuth = null;
    gateLayer.close();
    toast(m.label + '成功 · ' + maskAccount(account), m.icon);
    if (then) then();
  }

  /* ---------- 详情视图 ---------- */
  function detailOf(d) {
    if (!d) return null;
    if (d.kind === 'pl') {
      var p = playlistById(d.id);
      if (!p) return null;
      return {
        kicker: 'Playlist · 歌单', title: p.name, owner: p.owner, art: p.art, desc: p.desc,
        tags: (p.tags || []).concat(p.mine ? ['自建'] : ['编辑部']), ref: 'pl:' + p.id,
        nums: [p.count + ' 首', '播放 ' + p.plays, p.subs + ' 人收藏'],
        tracks: p.ids.map(trackById).filter(Boolean),
        sub: p.owner + ' · 更新于本周'
      };
    }
    var al = D.albums[d.id];
    if (!al) return null;
    var ts = D.tracks.filter(function (t) { return t.album === al.id; });
    var best = null, plays = 0;
    ts.forEach(function (t) {
      if (!best || t.spec.bits > best.bits) best = t.spec;
      plays = Math.max(plays, playsNum(t.plays));
    });
    var ar = D.artists[al.artist];
    /* albums 名册没有 desc / tags / plays：简介取歌手条目，读数取曲目最高值 */
    return {
      kicker: 'Album · 专辑', title: al.name, owner: al.artist, art: al.art,
      desc: ar ? ar.bio : '', tags: [String(al.year) + ' 年', '录音室专辑', ar && ar.verified ? '认证歌手' : '独立发行'],
      ref: 'album:' + al.id, tracks: ts,
      nums: [ts.length + ' 首', '最高 ' + (best ? best.bits + 'bit / ' + best.rate : '无损'), '播放 ' + playsStr(plays)],
      sub: al.artist + ' · ' + al.year
    };
  }
  function detailHeadHTML(x) {
    var faved = !!state.favCol[x.ref];
    return '<div class="detail__art"><img src="' + x.art + '" alt="《' + esc(x.title) + '》封面"></div>' +
      '<div><p class="h-kicker">' + esc(x.kicker) + '</p>' +
      '<h2 class="detail__title">' + esc(x.title) + '</h2>' +
      '<p class="detail__by">' + esc(x.sub) + '</p>' +
      (x.desc ? '<p class="detail__desc">' + esc(x.desc) + '</p>' : '') +
      '<div class="detail__tags">' + x.tags.map(function (g) { return '<span class="chip">' + esc(g) + '</span>'; }).join('') + '</div>' +
      '<div class="spec-line detail__tags">' + x.nums.map(function (n, i) {
        return (i ? '<span class="sep">·</span>' : '') + '<span>' + esc(n) + '</span>';
      }).join('') + '</div>' +
      '<div class="detail__acts">' +
      '<button class="btn btn--primary" type="button" data-dplay>' +
      '<svg aria-hidden="true"><use href="#i-play"/></svg><span>播放全部</span></button>' +
      '<button class="btn ' + (faved ? 'btn--primary' : 'btn--ghost') + '" type="button" data-dfav' +
      ' aria-pressed="' + faved + '">' +
      '<svg aria-hidden="true"><use href="#i-heart' + (faved ? '-fill' : '') + '"/></svg><span>' +
      (faved ? '已收藏' : '收藏') + '</span></button>' +
      '<button class="btn btn--ghost" type="button" data-ddl>' +
      '<svg aria-hidden="true"><use href="#i-download"/></svg><span>下载</span></button>' +
      '<button class="icon-btn icon-btn--ghost" type="button" data-dshare aria-label="分享链接">' +
      '<svg aria-hidden="true"><use href="#i-share"/></svg></button>' +
      '<span class="detail__num">' + esc(state.signedIn ? '已登录 · ' + maskAccount(state.account) : '登录后同步队列、收藏与歌单') + '</span>' +
      '</div></div>';
  }
  function openDetail(kind, id) {
    var x = detailOf({ kind: kind, id: id });
    if (!x) { toast('名册里没有这一项', 'i-alert'); return; }
    state.detail = { kind: kind, id: id };
    $('#detailKicker').textContent = x.kicker;
    $('#detailHead').innerHTML = detailHeadHTML(x);
    setView('detail');
    fill($('#detailList'), skRows(Math.min(6, x.tracks.length || 3)), function () {
      if (!x.tracks.length) return emptyHTML('i-inbox', '这个合集还没有收录曲目', '演示名册里它的 ids 为空。');
      /* 名册的 count 是线上口径，ids 只给了示例曲目，这里如实标出来免得走查当成 bug */
      var claimed = parseInt(x.nums[0], 10);
      var partial = !!(claimed && claimed !== x.tracks.length);
      var note = partial
        ? '<span class="h-kicker">名册共 ' + claimed + ' 首 · 这里只放 ' + x.tracks.length + ' 首示例</span>' : '';
      return '<p class="queue__section">' + (partial ? '示例曲目' : '全部曲目') + ' · ' + x.tracks.length + ' 首' + note + '</p>' +
        x.tracks.map(function (t, i) { return rowHTML(t, albumOf(t), i, t.id === track().id); }).join('');
    });
  }

  /* ---------- 播放整张合集 ---------- */
  function playList(ts, startId, src) {
    if (!ts.length) { toast('这里还没有可播放的曲目', 'i-alert'); return; }
    var idxOf = {};
    D.tracks.forEach(function (t, i) { idxOf[t.id] = i; });
    state.order = ts.map(function (t) { return idxOf[t.id]; }).filter(function (i) { return i != null; });
    state.idx = 0;
    if (startId) {
      var p = posOfId(startId);
      if (p >= 0) state.idx = p;
    }
    state.src = src || '';
    state.time = 0;
    renderQueue();
    seek(0);
    setPlaying(true);
    renderTrack(true);
  }

  /* ---------- 下载（内存态任务表） ---------- */
  /* 单条入队：不弹提示，供批量下载复用；返回 false 表示本地已有 */
  function queueDownload(id) {
    var t = trackById(id);
    if (!t) return false;
    var hit = state.dl.filter(function (d) { return d.id === id; })[0];
    if (hit && hit.pct >= 100) return false;
    if (hit) hit.pct = 6; else state.dl.unshift({ id: id, pct: 6, at: '刚刚' });
    setTimeout(function () {
      var d = state.dl.filter(function (x) { return x.id === id; })[0];
      if (!d) return;
      d.pct = 100;
      toast('下载完成 · ' + t.title, 'i-check');
      updateAccountUI();
    }, state.motion ? 160 : 1200);
    return true;
  }
  function startDownload(id) {
    var t = trackById(id);
    if (!t) return;
    if (!state.signedIn) { openGate(function () { startDownload(id); }); return; }
    if (!queueDownload(id)) { toast('本地已有 · ' + t.title + '（' + sizeStr(t) + '）', 'i-check'); return; }
    var q = planOf(dlQual);
    toast('开始下载 ' + t.title + ' · ' + sizeStr(t) + (q ? ' · ' + q.name : ''), 'i-download');
    updateAccountUI();
  }

  /* ---------- 曲目行「更多操作」 ---------- */
  function openRowMenu(btn) {
    var t = trackById(btn.dataset.more);
    if (!t) return;
    state.rowId = t.id;
    $('#rowMenuTitle').textContent = t.title + ' · ' + t.artist;
    $('#rowLikeText').textContent = state.liked[t.id] ? '取消收藏' : '收藏';
    $('#rowDlSize').textContent = sizeStr(t);
    $('#rowMenu').querySelector('[data-row="like"] use')
      .setAttribute('href', state.liked[t.id] ? '#i-heart-fill' : '#i-heart');
    rowLayer.open();
    /* 定位：默认贴按钮下沿右对齐，越界则翻到上方 / 收进视口 */
    var m = $('#rowMenu'), r = btn.getBoundingClientRect();
    var left = Math.min(window.innerWidth - m.offsetWidth - 12, Math.max(12, r.right - m.offsetWidth));
    var top = r.bottom + 6;
    if (top + m.offsetHeight > window.innerHeight - 12) top = Math.max(12, r.top - m.offsetHeight - 6);
    m.style.left = left + 'px';
    m.style.top = top + 'px';
  }
  function rowAction(act, id) {
    var t = trackById(id);
    if (!t) return;
    if (act === 'queue') {
      /* 加入队列＝排到最后；不在名册索引里时先补进去，两条动作互不重叠 */
      var last = posOfId(id);
      if (last < 0) state.order.push(idxOfTrack(id));
      else state.order.splice(last, 1);
      state.order.push(idxOfTrack(id));
      if (last >= 0 && last < state.idx) state.idx--;
      renderQueue();
      toast('已加入队列末尾 · ' + t.title, 'i-queue');
      return;
    }
    if (act === 'next') {
      /* 下一首播＝插到当前曲目之后 */
      var at = posOfId(id);
      if (at === state.idx + 1) { toast('《' + t.title + '》已经在下一首', 'i-next'); return; }
      if (at >= 0) state.order.splice(at, 1);
      state.order.splice(state.idx + 1, 0, idxOfTrack(id));
      if (at >= 0 && at < state.idx) state.idx--;
      renderQueue();
      toast('已排到下一首 · ' + t.title, 'i-next');
      return;
    }
    if (act === 'addpl') { openAddPl(id); return; }
    if (act === 'like') {
      state.liked[id] = !state.liked[id];
      if (t.id === track().id) updateLike();
      renderLibrary(); save(); updateAccountUI();
      toast(state.liked[id] ? '已收藏 ' + t.title : '已取消收藏 ' + t.title, state.liked[id] ? 'i-heart-fill' : 'i-heart');
      return;
    }
    if (act === 'download') { startDownload(id); return; }
    if (act === 'lyric') {
      if (t.id !== track().id) playTrackById(t.id);
      setView('lyrics');
      return;
    }
    if (act === 'copy') { toast('链接已复制到剪贴板 · ' + t.artist + '《' + t.title + '》', 'i-share'); return; }
    if (act === 'report') {
      confirmDo('举报该曲目', '将把《' + t.title + '》的版权与内容问题提交给编辑部复核。演示环境不会真的上报。', '提交举报', function () {
        toast('已提交举报，编辑部会在 24 小时内复核', 'i-flag');
      });
    }
  }
  function idxOfTrack(id) {
    var out = 0;
    D.tracks.forEach(function (x, i) { if (x.id === id) out = i; });
    return out;
  }

  /* ---------- 二次确认 ---------- */
  var cfDo = null;
  function confirmDo(title, body, label, fn) {
    $('#cfTitle').textContent = title;
    $('#cfBody').textContent = body;
    $('#btnConfirmOk').textContent = label || '确认';
    cfDo = fn;
    cfLayer.open();
  }

  /* ---------- 个人中心 ---------- */
  var ME_TABS = [
    { id: 'profile', name: '资料', sk: function () { return skPad(4); }, html: paneProfile,
      empty: ['i-user', '资料还没同步下来', '离线时这一格会保持上一次的缓存读数。'] },
    { id: 'plans', name: '会员', sk: function () { return skCards(3); }, html: panePlans,
      empty: ['i-crown', '暂时没有可订购的方案', '编辑部正在调整权益，稍后再看。'] },
    { id: 'liked', name: '收藏', sk: function () { return skRows(5); }, html: paneLiked,
      empty: ['i-heart', '还没有收藏任何曲目', '在任意曲目行按「更多 → 收藏」，或按 H 收藏当前曲目。'] },
    { id: 'playlists', name: '歌单', sk: function () { return skCards(3); }, html: panePl,
      empty: ['i-list', '还没有自建歌单', '在音乐库按「新建」建第一张，成员会自动带上你的头像。'] },
    { id: 'downloads', name: '下载', sk: function () { return skRows(4); }, html: paneDl,
      empty: ['i-download', '没有离线曲目', '在曲目行的「更多 → 下载到本地」加入，会员可取 FLAC 与母带。'] },
    { id: 'security', name: '安全', sk: function () { return skPad(5); }, html: paneSec,
      empty: ['i-shield', '安全信息读取失败', '这类信息只在会话有效时可见。'] },
    { id: 'devices', name: '设备', sk: function () { return skPad(4); }, html: paneDev,
      empty: ['i-monitor', '没有其他登录设备', '下线所有设备后，只有本机会保留会话。'] }
  ];
  function meTabId(v) {
    return ME_TABS.filter(function (p) { return p.id === v; }).length ? v : 'profile';
  }
  function renderMe() {
    var host = $('#mePane');
    if (!host) return;
    var anon = !state.signedIn;
    meAnon = anon;
    $('#meAnon').hidden = !anon;
    $('#meHead').hidden = anon;
    $('#meTabs').hidden = anon;
    host.hidden = anon;
    $('#mockBar').hidden = anon;
    if (anon) { host.innerHTML = ''; return; }
    $('#meHead').innerHTML = meHeadHTML();
    $('#meTabs').innerHTML = ME_TABS.map(function (p, i) {
      var on = p.id === state.mePane;
      return '<button class="tabs__btn" type="button" role="tab" data-me-pane="' + p.id + '"' +
        ' aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '">' + esc(p.name) + '</button>';
    }).join('');
    renderMePane();
  }
  function meHeadHTML() {
    return '<span class="avatar avatar--4" style="--h:' + me.hue + '" aria-hidden="true">' + esc(me.mono) + '</span>' +
      '<div class="me__id">' +
      '<div class="me__name">' + esc(me.name) +
      '<span class="badge badge--accent" style="margin-left:10px"><svg aria-hidden="true"><use href="#i-crown"/></svg>' +
      '<span>' + esc(planName()) + '</span></span></div>' +
      '<div class="spec-line">' + esc(me.handle) + '<span class="sep">·</span><span>ID ' + esc(me.uid) + '</span>' +
      '<span class="sep">·</span><span>' + esc(me.city) + '</span><span class="sep">·</span>' +
      '<span>' + me.level + ' 级 ' + esc(me.levelName) + '</span></div>' +
      '<p class="me__bio">' + esc(me.bio) + '</p>' +
      '<div class="me__lvl"><div class="me__lvlrow"><span>本周聆听 ' + Math.floor(me.weekMinutes / 60) + ' 小时</span>' +
      '<span>' + Math.round(me.weekMinutes / 18) + '% 距下一级</span></div>' +
      '<div class="meter"><div class="meter__fill" style="width:' + Math.min(96, Math.round(me.weekMinutes / 18)) + '%"></div></div></div>' +
      '</div>' +
      '<div class="me__acts">' +
      '<button class="btn btn--ghost btn--sm" type="button" id="btnEditProfile">' +
      '<svg aria-hidden="true"><use href="#i-edit"/></svg><span>编辑资料</span></button>' +
      '<button class="icon-btn icon-btn--ghost" type="button" data-mshare aria-label="分享个人主页">' +
      '<svg aria-hidden="true"><use href="#i-share"/></svg></button>' +
      '</div>';
  }
  function setMePane(id) {
    state.mePane = meTabId(id);
    state.mock = 'idle';
    $$('#meTabs [data-me-pane]').forEach(function (b) {
      var on = b.dataset.mePane === state.mePane;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $$('#mockBar [data-mock]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.mock === 'idle'));
    });
    renderMePane();
  }
  function renderMePane() {
    var host = $('#mePane');
    if (!host || !state.signedIn) return;
    var pane = ME_TABS.filter(function (p) { return p.id === state.mePane; })[0] || ME_TABS[0];
    if (state.mock === 'fail') {
      host.innerHTML = errHTML(pane.name + '分区拉取失败',
        '演示环境没有服务端，这一格用来走查断网与 5xx 的形制；重试会重新过一遍骨架。');
      return;
    }
    if (state.mock === 'load') { host.innerHTML = pane.sk(); return; }
    var sk = pane.sk();
    fill(host, sk, function () { return pane.html(state.mock === 'empty'); });
  }
  function paneProfile(empty) {
    if (empty) return emptyHTML.apply(null, ME_TABS[0].empty);
    var st = me.stats;
    var cells = [
      ['i-user', '昵称', '用于评论与歌单署名', me.name],
      ['i-globe', '城市', '影响现场与音乐节推荐', me.city],
      ['i-phone', '手机号', '用于登录与设备验证', me.phone],
      ['i-mail', '邮箱', '用于账单与安全提醒', me.email],
      ['i-history', '注册时间', '已满 ' + (2026 - +me.joined.slice(0, 4)) + ' 年', me.joined]
    ];
    return '<section class="sect me__sect"><div class="sect__head"><h3>数据读数</h3>' +
      '<span class="h-kicker">Stats</span></div>' +
      '<div class="stats">' +
      [['歌单', st.playlists], ['收藏', likedList().length], ['专辑', st.albums], ['歌手', st.artists],
      ['离线', state.dl.length], ['关注', st.follows], ['粉丝', st.fans]].map(function (x) {
        return '<span class="stat"><b class="stat__n">' + x[1] + '</b><span class="stat__l">' + esc(x[0]) + '</span></span>';
      }).join('') + '</div></section>' +
      '<section class="sect me__sect"><div class="sect__head"><h3>成就</h3>' +
      '<span class="h-kicker">' + me.badges.length + ' 枚</span></div>' +
      '<div class="me__badges">' + me.badges.map(function (b) {
        return '<span class="badge badge--' + (b.tone || 'ok') + '" title="' + esc(b.note) + '">' +
          '<svg aria-hidden="true"><use href="#i-' + b.icon + '"/></svg><span>' + esc(b.name) + '</span></span>';
      }).join('') + '</div>' +
      '<p class="badge-note">成就由编辑部按年度听歌报告发放，不可手动获得。</p></section>' +
      '<section class="sect me__sect"><div class="sect__head"><h3>账户信息</h3>' +
      '<button class="btn btn--sm btn--ghost" type="button" id="btnEditProfile2">' +
      '<svg aria-hidden="true"><use href="#i-edit"/></svg><span>编辑资料</span></button></div>' +
      '<div class="cells">' + cells.map(function (c) {
        return '<div class="cell cell--stack"><span class="cell__ico">' +
          '<svg aria-hidden="true"><use href="#' + c[0] + '"/></svg></span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(c[1]) + '</span>' +
          '<span class="cell__d">' + esc(c[2]) + '</span></span>' +
          '<span class="cell__val">' + esc(c[3]) + '</span></div>';
      }).join('') + '</div></section>';
  }
  function panePlans(empty) {
    if (empty) return emptyHTML.apply(null, ME_TABS[1].empty);
    var cur = me.plan;
    return '<div class="plan-grid">' + D.plans.map(function (p) {
      var on = p.id === cur;
      return '<div class="plan" data-current="' + on + '">' +
        (p.flag ? '<span class="plan__flag badge badge--solid">' + esc(p.flag) + '</span>' : '') +
        '<div class="plan__name">' + esc(p.name) +
        (on ? ' <span class="badge badge--ok">当前方案</span>' : '') + '</div>' +
        '<div class="plan__price"><span>¥</span><b>' + esc(p.price) + '</b><span>' + esc(p.unit) + '</span></div>' +
        '<p class="cell__d">' + esc(p.blurb) + '</p>' +
        '<ul class="plan__perks">' + p.perks.map(function (x) {
          return '<li><svg aria-hidden="true"><use href="#i-check"/></svg><span>' + esc(x) + '</span></li>';
        }).join('') + '</ul>' +
        (on ? '<p class="cell__d">到期 ' + esc(me.planUntil) + ' · 自动续费已开启</p>' : '') +
        '<button class="btn ' + (on ? 'btn--ghost' : 'btn--primary') + '" type="button" data-plan="' + p.id + '">' +
        (on ? '管理订阅' : p.state === 'upgrade' ? '升级到 ' + p.name : '切换到 ' + p.name) + '</button></div>';
    }).join('') + '</div>' +
      '<div class="banner banner--accent" style="margin-top:var(--sp-5)">' +
      '<svg aria-hidden="true"><use href="#i-info"/></svg>' +
      '<span class="banner__body"><span class="banner__title">母带档含家庭组 5 台设备</span>' +
      '<div>当前 ' + devList.length + ' 台设备在线，切换方案后权益即时生效，差价按日折算。</div></span></div>';
  }
  function paneLiked(empty) {
    var ts = likedList();
    if (empty || !ts.length) return emptyHTML.apply(null, ME_TABS[2].empty);
    return '<div class="dl__ops"><button class="btn btn--primary btn--sm" type="button" data-playall="liked">' +
      '<svg aria-hidden="true"><use href="#i-play"/></svg><span>播放全部</span></button>' +
      '<span class="badge">' + ts.length + ' 首 · ' + Math.round(ts.reduce(function (s, t) { return s + t.dur; }, 0) / 60) + ' 分钟</span>' +
      '<span class="badge-note">与「音乐库 → 收藏曲目」是同一份状态</span></div>' +
      ts.map(function (t, i) { return rowHTML(t, albumOf(t), i, t.id === track().id); }).join('');
  }
  function panePl(empty) {
    if (empty) return emptyHTML.apply(null, ME_TABS[3].empty);
    var mine = D.playlists.filter(function (p) { return p.mine; });
    var rest = D.playlists.filter(function (p) { return !p.mine; });
    return '<section class="sect me__sect"><div class="sect__head"><h3>我建的歌单</h3>' +
      '<span class="h-kicker">' + mine.length + ' 张</span></div>' +
      (mine.length ? '<div class="cards">' + mine.map(function (p) {
        return cardHTML('pl', p.id, p.art, p.name, p.count + ' 首 · ' + p.owner, '自建');
      }).join('') + '</div>' : emptyHTML('i-list', '还没有自建歌单', ME_TABS[3].empty[1])) + '</section>' +
      '<section class="sect me__sect"><div class="sect__head"><h3>收藏的歌单</h3>' +
      '<span class="h-kicker">' + rest.length + ' 张</span></div><div class="cells">' +
      rest.map(function (p) {
        return '<button class="cell cell--stack" type="button" data-open="pl:' + p.id + '">' +
          '<span class="cell__ico"><img src="' + p.art + '" alt=""></span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(p.name) + '</span>' +
          '<span class="cell__d">' + esc(p.owner) + ' · ' + p.count + ' 首</span></span>' +
          '<svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg></button>';
      }).join('') + '</div></section>';
  }
  function paneDl(empty) {
    if (empty || !state.dl.length) return emptyHTML.apply(null, ME_TABS[4].empty);
    var bytes = state.dl.reduce(function (s, d) {
      var t = trackById(d.id); return s + (t && d.pct >= 100 ? sizeMB(t) : 0);
    }, 0);
    var opts = '<div class="dl__ops">' +
      '<span class="select__wrap"><select class="select" id="dlQuality" aria-label="下载音质">' +
      D.qualityOptions.map(function (o) {
        return '<option value="' + o.id + '"' + (o.id === dlQual ? ' selected' : '') + '>' +
          esc(o.name + ' · ' + o.note) + '</option>';
      }).join('') + '</select>' +
      '<svg aria-hidden="true"><use href="#i-chevron-down"/></svg></span>' +
      '<span class="badge">' + state.dl.length + ' 项 · ' + (bytes >= 1024 ? (bytes / 1024).toFixed(2) + ' GB' : bytes + ' MB') + '</span>' +
      '<button class="btn btn--sm btn--ghost" type="button" data-dlclear>清除已完成</button></div>';
    var rows = state.dl.map(function (d, i) {
      var t = trackById(d.id);
      if (!t) return '';
      var done = d.pct >= 100;
      return '<div class="row queue__row' + (t.id === track().id ? ' is-playing' : '') + '" data-track="' + t.id + '"' +
        ' tabindex="0" role="button" aria-label="播放 ' + esc(t.title) + '">' +
        '<div class="row__thumb"><img src="' + albumOf(t).art + '" alt=""><span class="row__num">' + pad(i + 1) + '</span>' +
        '<span class="eq row__eq" aria-hidden="true"><i></i><i></i><i></i></span></div>' +
        '<div class="row__main"><div class="row__title">' + esc(t.title) + '</div>' +
        '<div class="row__meta">' + esc(t.spec.codec + ' ' + t.spec.bits + 'bit / ' + t.spec.rate) + ' · ' + sizeStr(t) +
        ' · ' + esc(d.at) + '</div>' +
        (done ? '' : '<div class="meter dl__meter"><div class="meter__fill" style="width:' + d.pct + '%"></div></div>') +
        '</div><div class="row__side">' +
        '<span class="row__dur">' + (done ? '已就绪' : d.pct + '%') + '</span>' +
        '<button class="icon-btn icon-btn--sm del" type="button" data-dldel="' + t.id + '"' +
        ' aria-label="删除本地文件 ' + esc(t.title) + '"><svg aria-hidden="true"><use href="#i-trash"/></svg></button>' +
        '</div></div>';
    }).join('');
    return opts + rows;
  }
  function paneSec(empty) {
    if (empty) return emptyHTML.apply(null, ME_TABS[5].empty);
    var one = function (ico, title, desc, tail) {
      return '<span class="cell__ico"><svg aria-hidden="true"><use href="#' + ico + '"/></svg></span>' +
        '<span class="cell__main"><span class="cell__t">' + esc(title) + '</span>' +
        '<span class="cell__d">' + esc(desc) + '</span></span>' + tail;
    };
    var chev = '<svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg>';
    return '<div class="cells">' +
      '<div class="cell cell--stack">' + one('i-mail', '登录邮箱', me.email + ' · 验证码 5 分钟内有效，60 秒后可重发', '') + '</div>' +
      '<div class="cell cell--stack">' + one('i-shield', '登录方式', '邮箱验证码登录 · 首次登录自动创建账号，未设密码', '') + '</div>' +
      '<button class="cell cell--stack" type="button" data-me-pane-go="devices">' +
      one('i-monitor', '登录设备', devList.length + ' 台设备在线，最近 12 分钟内有心跳', chev) + '</button>' +
      '<button class="cell cell--stack" type="button" data-act="sessions">' +
      one('i-logout', '退出本机登录', '退出后本机队列与偏好保留，账号停止同步', chev) + '</button>' +
      '<button class="cell cell--stack cell--danger" type="button" data-act="cancel">' +
      one('i-ban', '注销账号', '数据保留 30 天后清除，会员余额不退', chev) + '</button>' +
      '</div><p class="badge-note" style="margin-top:var(--sp-4)">注销为演示动作：确认后仅清除本机登录态。</p>';
  }
  function paneDev(empty) {
    if (empty || !devList.length) return emptyHTML.apply(null, ME_TABS[6].empty);
    return '<div class="cells">' + devList.map(function (dv) {
      var tail = dv.current
        ? '<span class="badge badge--ok">本机</span>'
        : '<button class="btn btn--sm btn--ghost" type="button" data-deoff="' + dv.id + '">下线</button>';
      return '<div class="cell cell--stack"><span class="cell__ico">' +
        '<svg aria-hidden="true"><use href="#i-' + dv.icon + '"/></svg></span>' +
        '<span class="cell__main"><span class="cell__t">' + esc(dv.name) +
        (dv.risk ? ' <span class="badge badge--warn">异地</span>' : '') + '</span>' +
        '<span class="cell__d">' + esc(dv.place) + ' · ' + esc(dv.last) + '</span></span>' + tail + '</div>';
    }).join('') + '</div>' +
      '<p class="badge-note" style="margin-top:var(--sp-4)">' +
      '母带档上限 5 台设备，当前 ' + devList.length + ' 台。下线后该设备需要重新用邮箱验证码登录。</p>';
  }

  /* ---------- 搜索 ---------- */
  /* 名册的 searchTabs 只有五个分类，「全部」这一格由播放器补上 */
  var STABS = ['全部'].concat(D.searchTabs.filter(function (x) { return x !== '全部'; }));
  /* 分类名 → searchSets 的键：点建议词时判断当前分类能否接住 */
  var TABSET = { 单曲: 'tracks', 歌手: 'artists', 专辑: 'albums', 歌单: 'pls', 歌词: 'lyrics' };
  function renderSearchTabs() {
    $('#searchTabs').innerHTML = STABS.map(function (n) {
      var on = n === state.searchTab;
      return '<button class="tabs__btn" type="button" role="tab" data-stab="' + esc(n) + '"' +
        ' aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '">' + esc(n) + '</button>';
    }).join('');
  }
  function kw() { return state.search.trim().toLowerCase(); }
  function hitTracks(k) {
    return D.tracks.filter(function (t) {
      var hay = (t.title + ' ' + t.artist + ' ' + (albumOf(t) || {}).name + ' ' + t.spec.codec).toLowerCase();
      return hay.indexOf(k) >= 0;
    });
  }
  function lyricLine(t, k) {
    var out = '';
    t.lyrics.forEach(function (l) { if (!out && l.text.toLowerCase().indexOf(k) >= 0) out = l.text; });
    return out;
  }
  function searchSets(k) {
    return {
      tracks: k ? hitTracks(k) : [],
      lyrics: k ? D.tracks.filter(function (t) { return !!lyricLine(t, k); }) : [],
      artists: k ? Object.keys(D.artists).filter(function (n) { return n.toLowerCase().indexOf(k) >= 0; }) : [],
      albums: k ? Object.keys(D.albums).map(function (x) { return D.albums[x]; }).filter(function (a) {
        return (a.name + ' ' + a.artist + ' ' + a.year).toLowerCase().indexOf(k) >= 0;
      }) : [],
      pls: k ? D.playlists.filter(function (p) {
        return (p.name + ' ' + p.owner + ' ' + (p.tags || []).join(' ') + ' ' + p.desc).toLowerCase().indexOf(k) >= 0;
      }) : []
    };
  }
  function cellRow(kind, id, art, title, sub, tail) {
    return '<button class="cell cell--stack" type="button" data-open="' + kind + ':' + id + '">' +
      '<span class="cell__ico"><img src="' + art + '" alt=""></span>' +
      '<span class="cell__main"><span class="cell__t">' + esc(title) + '</span>' +
      '<span class="cell__d">' + esc(sub) + '</span></span>' +
      (tail || '<svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg>') + '</button>';
  }
  function hotHTML() {
    return '<section class="sect"><div class="sect__head"><h3>热门搜索</h3>' +
      '<span class="h-kicker">Hot · 实时</span></div><div class="hot">' +
      D.hotSearches.map(function (w, i) {
        return '<button class="hot__b" type="button" data-hot="' + esc(w) + '">' +
          '<span class="hot__r">' + (i + 1) + '</span><span>' + esc(w) + '</span>' +
          (i < 3 ? '<span class="badge badge--danger">热</span>' : '') + '</button>';
      }).join('') + '</div></section>' +
      '<section class="sect"><div class="sect__head"><h3>编辑在推</h3>' +
      '<span class="h-kicker">Editor</span></div><div class="cards">' +
      D.playlists.map(function (p) {
        return cardHTML('pl', p.id, p.art, p.name, p.count + ' 首 · ' + p.owner, '歌单');
      }).join('') + '</div></section>';
  }
  function searchBodyHTML() {
    var k = kw();
    if (!k) return hotHTML();
    var s = searchSets(k), tab = state.searchTab, out = '';
    var sugg = D.hotSearches.slice(0, 4).map(function (w) {
      return '<button class="hot__b" type="button" data-hot="' + esc(w) + '"><span>' + esc(w) + '</span></button>';
    }).join('');
    var none = function (what) {
      return emptyHTML('i-search', '没有找到与「' + state.search.trim() + '」相关的' + what,
        '换个说法，或试试这些词：') + '<div class="hot" style="justify-content:center">' + sugg + '</div>';
    };
    if (tab === '全部') {
      if (!s.tracks.length && !s.albums.length && !s.pls.length && !s.artists.length) return none('内容');
      if (s.tracks.length) {
        out += '<section class="sect"><div class="sect__head"><h3>单曲</h3>' +
          '<button class="btn btn--sm btn--quiet" type="button" data-stab-go="单曲">只看单曲</button></div>' +
          s.tracks.slice(0, 4).map(function (t, i) {
            return rowHTML(t, albumOf(t), i, t.id === track().id);
          }).join('') + '</section>';
      }
      if (s.pls.length || s.albums.length) {
        out += '<div class="search__grid">';
        if (s.pls.length) {
          out += '<section class="sect"><div class="sect__head"><h3>歌单</h3>' +
            '<span class="h-kicker">' + s.pls.length + ' 张</span></div><div class="cells">' +
            s.pls.map(function (p) {
              return cellRow('pl', p.id, p.art, p.name, p.owner + ' · ' + p.count + ' 首');
            }).join('') + '</div></section>';
        }
        if (s.albums.length) {
          out += '<section class="sect"><div class="sect__head"><h3>专辑</h3>' +
            '<span class="h-kicker">' + s.albums.length + ' 张</span></div><div class="cells">' +
            s.albums.map(function (a) {
              return cellRow('album', a.id, a.art, a.name, a.artist + ' · ' + a.year);
            }).join('') + '</div></section>';
        }
        out += '</div>';
      }
      if (s.artists.length) {
        out += '<section class="sect"><div class="sect__head"><h3>歌手</h3>' +
          '<span class="h-kicker">' + s.artists.length + ' 位</span></div><div class="cells">' +
          s.artists.map(function (n) {
            var a = D.artists[n];
            return '<button class="cell cell--stack" type="button" data-artist="' + esc(n) + '">' +
              '<span class="avatar avatar--3" style="--h:' + a.hue + '" aria-hidden="true">' + esc(n.slice(0, 1)) + '</span>' +
              '<span class="cell__main"><span class="cell__t">' + esc(n) +
              (a.verified ? ' <span class="badge badge--accent">认证</span>' : '') + '</span>' +
              '<span class="cell__d">' + esc(a.bio) + '</span></span>' +
              '<span class="cell__val">' + esc(a.fans) + ' 粉丝</span></button>';
          }).join('') + '</div></section>';
      }
      return out;
    }
    if (tab === '单曲') {
      if (!s.tracks.length) return none('单曲');
      return s.tracks.map(function (t, i) {
        return rowHTML(t, albumOf(t), i, t.id === track().id);
      }).join('');
    }
    if (tab === '歌词') {
      if (!s.lyrics.length) return none('歌词');
      return s.lyrics.map(function (t, i) {
        var line = lyricLine(t, k);
        return '<div class="row queue__row' + (t.id === track().id ? ' is-playing' : '') + '"' +
          ' data-track="' + t.id + '" tabindex="0" role="button" aria-label="播放 ' + esc(t.title) + '">' +
          '<div class="row__thumb"><img src="' + albumOf(t).art + '" alt=""><span class="row__num">' + pad(i + 1) + '</span>' +
          '<span class="eq row__eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
          '<button class="row__play" tabindex="-1" aria-hidden="true"><svg><use href="#i-play"/></svg></button></div>' +
          '<div class="row__main"><div class="row__title">' + esc(t.title) + '</div>' +
          '<div class="row__meta">「' + esc(line) + '」</div></div>' +
          '<div class="row__side"><span class="row__dur">' + mmss(t.dur) + '</span>' +
          '<button class="icon-btn icon-btn--sm row__more" aria-label="' + esc(t.title) + ' 更多操作"' +
          ' data-more="' + t.id + '"><svg aria-hidden="true"><use href="#i-more"/></svg></button></div></div>';
      }).join('');
    }
    if (tab === '歌手') {
      if (!s.artists.length) return none('歌手');
      return '<div class="cells">' + s.artists.map(function (n) {
        var a = D.artists[n];
        return '<button class="cell cell--stack" type="button" data-artist="' + esc(n) + '">' +
          '<span class="avatar avatar--3" style="--h:' + a.hue + '" aria-hidden="true">' + esc(n.slice(0, 1)) + '</span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(n) + '</span>' +
          '<span class="cell__d">' + esc(a.bio) + '</span></span>' +
          '<span class="cell__val">' + esc(a.fans) + ' · ' + a.albums + ' 张专辑</span></button>';
      }).join('') + '</div>';
    }
    var isPl = tab === '歌单';
    var list = isPl ? s.pls : s.albums;
    if (!list.length) return none(isPl ? '歌单' : '专辑');
    return '<div class="cards">' + list.map(function (x) {
      return isPl
        ? cardHTML('pl', x.id, x.art, x.name, x.count + ' 首 · ' + x.owner, '歌单')
        : cardHTML('album', x.id, x.art, x.name, x.artist + ' · ' + x.year, '专辑');
    }).join('') + '</div>';
  }
  var searchTimer = null;
  function runSearch(immediate, sk) {
    var host = $('#searchBody');
    if (!host) return;
    var body = searchBodyHTML();
    $('#btnSearchClear').hidden = !state.search.length;
    $('#searchHint').textContent = kw()
      ? '共 ' + (function () {
        var s = searchSets(kw());
        return s.tracks.length + s.albums.length + s.pls.length + s.artists.length;
      })() + ' 项候选 · 回车按「' + state.searchTab + '」分类检索'
      : '按 / 随时唤起；回车按当前分类检索。';
    if (immediate || state.motion) {
      clearTimeout(searchTimer);
      host.innerHTML = body;
      return;
    }
    clearTimeout(searchTimer);
    /* 首次进搜索视图先给一段骨架，与个人中心/详情页同一套节奏 */
    if (sk) { fill(host, sk, function () { return body; }); return; }
    searchTimer = setTimeout(function () { host.innerHTML = body; }, 220);
  }
  function openSearch() {
    setView('search');
    /* 进视图就要有内容：空查询落在一屏热搜词上，而不是一片空白 */
    var host = $('#searchBody');
    if (host && !host.innerHTML.trim()) runSearch(false, skRows(3) + skCards(3));
    else runSearch(true);
    var el = $('#inSearch');
    if (el) setTimeout(function () { el.focus(); el.select(); }, state.motion ? 0 : 120);
  }

  /* ---------------------------- 播放控制 ---------------------------- */
  function setPlaying(on) {
    state.playing = on;
    $('#btnPlay').classList.toggle('is-playing', on);
    $('#app').classList.toggle('is-paused', !on);
    $('#tonearm').classList.toggle('is-on', on);
    $('#btnPlay').setAttribute('aria-label', on ? '暂停 (空格)' : '播放 (空格)');
    $('#liveRegion').textContent = (on ? '已播放 ' : '已暂停 ') + track().title;
    applyWaveRest();   /* 音浪行：暂停即压平，播放才起落（见 buildWave 的静止轴） */
  }
  function togglePlay() { setPlaying(!state.playing); }

  function seek(sec) {
    var t = track();
    state.time = Math.max(0, Math.min(t.dur - 0.2, sec));
    lastActive = -1;
    paintWave(true);
    syncLyric(true);
    $('#tCur').textContent = mmss(state.time);
    $('#tRem').textContent = '-' + mmss(t.dur - state.time);
    syncSeek();
  }

  function next(auto) {
    var last = state.order.length - 1;
    if (state.shuffle) {
      var pool = state.order.map(function (_, i) { return i; }).filter(function (i) { return i !== state.idx; });
      state.idx = pool[Math.floor(Math.random() * pool.length)];
    } else if (state.idx < last) {
      state.idx++;
    } else {
      if (state.repeat === 'one' && auto) { seek(0); return; }
      if (state.repeat === 'off' && auto) { setPlaying(false); seek(0); return; }
      state.idx = 0;
    }
    state.time = 0; seek(0); renderTrack(true);
  }
  function prev() {
    if (state.time > 4) { seek(0); return; }
    state.idx = state.idx > 0 ? state.idx - 1 : state.order.length - 1;
    state.time = 0; seek(0); renderTrack(true);
  }
  function playTrackById(id) {
    var pos = state.order.map(function (oi) { return D.tracks[oi].id; }).indexOf(id);
    if (pos < 0) return;
    state.idx = pos; state.time = 0; seek(0); setPlaying(true); renderTrack(true);
    /* 从搜索 / 详情 / 个人中心点开一行时留在原地，别把用户踢回正在播放 */
    if (inArr(MAIN, state.view)) setView('now');
    else markQueueActive();
  }

  /* ---------- 个人中心 / 搜索 / 门禁的其余动作 ---------- */
  function refOf(ref) {
    var m = String(ref || '').split(':');
    return m.length === 2 ? { kind: m[0], id: m[1] } : null;
  }
  function gotoMe(pane) {
    if (!state.signedIn) { openGate(function () { gotoMe(pane); }); return; }
    setMePane(pane || state.mePane);
    setView('me');
  }
  function pickSearchTab(name) {
    if (!inArr(STABS, name)) name = '全部';
    state.searchTab = name;
    $$('#searchTabs [data-stab]').forEach(function (b) {
      var on = b.dataset.stab === name;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    runSearch(true);
  }
  function pickPlan(id) {
    var p = planOf(id);
    if (!p) return;
    if (p.id === me.plan) {
      confirmDo('管理订阅', '「' + p.name + '」将于 ' + me.planUntil + ' 到期。演示环境不接支付，这里只展示挽留与取消的路径。', '取消自动续费', function () {
        toast('已关闭自动续费 · 到期后降级为标准', 'i-clock');
      });
      return;
    }
    var up = playsNum(p.price) > playsNum(planOf(me.plan).price);
    confirmDo(up ? '升级到 ' + p.name : '切换到 ' + p.name,
      '¥' + p.price + ' ' + p.unit + ' · ' + p.blurb + '。演示环境不扣款，确认后本机的档位读数立即变化。',
      up ? '确认升级' : '确认切换', function () {
        me.plan = p.id;
        me.planUntil = p.id === 'free' ? '—' : '2027-03-02';
        updateAccountUI();
        toast('已切换到「' + p.name + '」方案', 'i-crown');
      });
  }
  function openProfile() {
    $('#in-pf-name').value = me.name;
    $('#in-pf-city').value = me.city;
    $('#in-pf-bio').value = me.bio;
    $('#pfBioVal').textContent = me.bio.length + ' / 60';
    F.setErr($('#f-pf-name'), ''); F.setErr($('#f-pf-city'), ''); F.setErr($('#f-pf-bio'), '');
    pfLayer.open();
  }
  function saveProfile() {
    var n = $('#in-pf-name').value.trim();
    var c = $('#in-pf-city').value.trim();
    var b = $('#in-pf-bio').value.trim();
    var okN = F.setErr($('#f-pf-name'), F.rules.name(n));
    var okC = F.setErr($('#f-pf-city'), c ? (c.length <= 20 ? '' : '城市名控制在 20 字以内') : '城市不能为空');
    var okB = F.setErr($('#f-pf-bio'), b.length <= 60 ? '' : '简介最多 60 个字符');
    if (!okN || !okC || !okB) {
      toast('还有 ' + ((!okN) + (!okC) + (!okB)) + ' 项需要处理', 'i-alert');
      $(!okN ? '#in-pf-name' : !okC ? '#in-pf-city' : '#in-pf-bio').focus();
      return;
    }
    me.name = n; me.city = c; me.bio = b; me.mono = n.slice(0, 1);
    pfLayer.close();
    updateAccountUI();
    toast('资料已更新 · 仅存内存，刷新回默认', 'i-check');
  }

  /* ---------- 浮层与门禁的绑定 ---------- */
  function bindAccount() {
    acctLayer = mkLayer($('#acctMenu'), {
      dismiss: '.acct',
      onOpen: function () { $('#btnAccount').setAttribute('aria-expanded', 'true'); },
      onClose: function () { $('#btnAccount').setAttribute('aria-expanded', 'false'); }
    });
    gateLayer = mkLayer($('#dlgLogin'), {
      backdrop: '#backdrop',
      onClose: function () {
        pendingAfterAuth = null; gateSeq++;
        if (stopCode) { stopCode(); stopCode = null; }
        F.busy($('#btnGateEmail'), false);
      }
    });
    pfLayer = mkLayer($('#dlgProfile'), { backdrop: '#backdrop' });
    cfLayer = mkLayer($('#dlgConfirm'), { backdrop: '#backdrop' });
    /* 行内浮层的触发点是每行的按钮，不能用 layer 的 dismiss：
       点另一行的按钮会被判成「外部」而立刻关掉，这里改为显式处理 */
    rowLayer = mkLayer($('#rowMenu'), {});

    gateOtp = F.otp($('#otpGate'));
    F.remember($('#btnGateEmail'));

    $('#btnAccount').addEventListener('click', function () {
      if (state.signedIn) acctLayer.toggle(); else openGate();
    });
    $('#btnMeSignin').addEventListener('click', function () { openGate(function () { gotoMe('profile'); }); });

    /* 发送验证码：本地模拟 60 秒重发锁；真实后端还会在 60 秒/日配额处回 429 + Retry-After */
    $('#btnGateSend').addEventListener('click', function () {
      var v = $('#in-gate-email').value.trim();
      if (!F.setErr($('#f-gate-email'), emailErr(v))) { $('#in-gate-email').focus(); return; }
      if (this.disabled) return;
      stopCode = F.countdown(this, 60);
      $('#gateCodeHint').textContent = '验证码已发送（设计稿演示：任意 6 位数字可登录，000000 触发拒绝态）。';
      $('#gc1').focus();
      toast('验证码已发送 · 60 秒后可重发', 'i-mail');
    });
    $('#in-gate-email').addEventListener('input', function () {
      if ($('#f-gate-email').classList.contains('is-invalid')) {
        F.setErr($('#f-gate-email'), emailErr(this.value));
      }
    });
    $('#in-gate-email').addEventListener('blur', function () {
      if (this.value.trim()) F.setErr($('#f-gate-email'), emailErr(this.value));
    });
    $('#in-gate-terms').addEventListener('change', function () {
      if (this.checked) F.setErr($('#f-gate-terms'), '');
    });

    $('#gp-email').addEventListener('submit', function (e) {
      e.preventDefault();
      var email = $('#in-gate-email').value.trim();
      var okE = F.setErr($('#f-gate-email'), emailErr(email));
      var code = gateOtp.value();
      var okC = F.setErr($('#f-gate-code'), F.rules.code(code));
      var okT = F.setErr($('#f-gate-terms'), $('#in-gate-terms').checked ? '' : '请先阅读并同意协议');
      if (!okE || !okC || !okT) {
        $(!okE ? '#in-gate-email' : !okC ? '#gc1' : '#in-gate-terms').focus();
        toast('还有 ' + ((!okE) + (!okC) + (!okT)) + ' 项需要处理', 'i-alert');
        return;
      }
      if (code === '000000') {
        F.setErr($('#f-gate-code'), '验证码不正确或已过期');
        $('#gc1').focus();
        toast('登录失败 · 验证码不正确或已过期', 'i-alert');
        return;
      }
      F.busy($('#btnGateEmail'), true, '正在登录…');
      var seq = gateSeq;
      setTimeout(function () {
        if (seq !== gateSeq) return;
        F.busy($('#btnGateEmail'), false);
        if (stopCode) { stopCode(); stopCode = null; }
        finishSignIn('email', email);
      }, state.motion ? 120 : 640);
    });

    /* 编辑资料 */
    $('#in-pf-bio').addEventListener('input', function () {
      $('#pfBioVal').textContent = this.value.length + ' / 60';
    });
    $('#btnPfSave').addEventListener('click', saveProfile);
    $('#formProfile').addEventListener('submit', function (e) { e.preventDefault(); saveProfile(); });

    /* 二次确认 */
    $('#btnConfirmOk').addEventListener('click', function () {
      var f = cfDo; cfDo = null; cfLayer.close();
      if (f) f();
    });

    /* 搜索输入 */
    $('#inSearch').addEventListener('input', function () {
      state.search = this.value;
      runSearch(false);
    });
    $('#inSearch').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); runSearch(true); }
    });
    $('#btnSearchClear').addEventListener('click', function () {
      state.search = '';
      $('#inSearch').value = '';
      runSearch(true);
      $('#inSearch').focus();
    });
    bindTabRoving($('#searchTabs'), function (n) { pickSearchTab(n); });
    bindTabRoving($('#meTabs'), function (n) { setMePane(n); });

    /* 两步验证开关 / 下载音质 */
    $('#mePane').addEventListener('click', function (e) {
      var sw = e.target.closest('.switch[role="switch"]');
      if (!sw) return;
      state.twoFA = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', String(state.twoFA));
      toast(state.twoFA ? '两步验证已开启' : '两步验证已关闭', 'i-shield');
    });
    $('#mePane').addEventListener('keydown', function (e) {
      var sw = e.target.closest('.switch[role="switch"]');
      if (sw && (e.key === 'Enter' || e.key === ' ')) { sw.click(); e.preventDefault(); }
    });
    $('#mePane').addEventListener('change', function (e) {
      if (e.target.id !== 'dlQuality') return;
      dlQual = e.target.value;
      var o = D.qualityOptions.filter(function (x) { return x.id === dlQual; })[0];
      toast('下载音质设为「' + (o ? o.name : dlQual) + '」', 'i-slider');
    });

    /* 行内更多操作浮层：点别处或滚动就收起来，Esc 由 topLayer 统一处理 */
    document.addEventListener('click', function (e) {
      if (!rowLayer.isOpen()) return;
      if (e.target.closest('#rowMenu') || e.target.closest('[data-more]')) return;
      rowLayer.close();
    }, true);
    window.addEventListener('resize', function () {
      if (rowLayer.isOpen()) rowLayer.close();
      if (acctLayer.isOpen()) acctLayer.close();
    });
  }
  /* 标签组的左右键漫游（role=tablist 的基本可达性；容器上委托，重渲染不掉绑） */
  function bindTabRoving(root, pick) {
    if (!root) return;
    root.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var tabs = $$('[role="tab"]', root);
      var i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      var n = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      var id = tabs[n].dataset.stab || tabs[n].dataset.mePane;
      tabs[n].focus();
      if (id) pick(id);
      e.preventDefault();
    });
  }

  /* ---------------------------- 视图 ---------------------------- */
  var navBack = false;
  function setView(v) {
    var prev = state.view;
    /* 辅助视图记一笔来处，返回时按栈弹出；四个页签与数字键 1–4 的行为不变 */
    if (navBack) navBack = false;
    else if (inArr(AUX_VIEWS, v) && v !== prev) navStack.push(prev);
    if (inArr(MAIN, v)) navStack = [];
    state.view = v;
    MAIN.concat(AUX_VIEWS).forEach(function (k) {
      $('#view-' + k).hidden = k !== v;
    });
    $$('.segmented__btn').forEach(function (b) {
      b.setAttribute('aria-selected', b.dataset.view === v ? 'true' : 'false');
    });
    $('#dock').classList.toggle('dock--slim', v !== 'now');
    $('#minibar').classList.toggle('is-on', v === 'queue' || v === 'library' || inArr(AUX_VIEWS, v));
    $('#btnBack').setAttribute('aria-label', navStack.length ? '返回上一个视图' : '返回正在播放');
    $('#btnBack').setAttribute('title', navStack.length ? '返回 (Esc)' : '正在播放 (Esc)');
    if (v === 'lyrics') { lastActive = -1; syncLyric(true); }
    if (v !== 'now') buildWave();
  }
  /* 返回路径可预测：辅助视图按打开顺序退，退干净再回「正在播放」 */
  function goBack() {
    closeMenus();
    var prev = navStack.pop();
    while (prev && prev === state.view) prev = navStack.pop();
    navBack = true;
    setView(prev || 'now');
  }
  function closeMenus() {
    if (rowLayer && rowLayer.isOpen()) rowLayer.close();
    if (acctLayer && acctLayer.isOpen()) acctLayer.close();
  }

  /* ---------------------------- 提示 ---------------------------- */
  function toast(msg, icon) {
    var wrap = $('#toastWrap');
    var el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = '<svg><use href="#' + (icon || 'i-sparkle') + '"/></svg><span>' + esc(msg) + '</span>';
    wrap.appendChild(el);
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { el.remove(); }, 260);
    }, 2000);
  }

  /* ---------------------------- 时钟 ---------------------------- */
  var lastTick = 0, acc = 0;
  function loop(ts) {
    if (!lastTick) lastTick = ts;
    var dt = Math.min(0.25, (ts - lastTick) / 1000);
    lastTick = ts;
    if (state.playing) {
      state.time += dt;
      var t = track();
      if (state.time >= t.dur) { next(true); }
      else {
        paintWave(false);
        syncLyric(true);
        acc += dt;
        if (acc > 0.25) {
          acc = 0;
          $('#tCur').textContent = mmss(state.time);
          $('#tRem').textContent = '-' + mmss(t.dur - state.time);
          var r = state.time / t.dur;
          $('#btnPlay').style.setProperty('--p', r);
          $('#mbProg').style.width = (r * 100) + '%';
          syncSeek();
        }
      }
    }
    /* 波浪线的律动只能逐帧重画 `d`（竖条那一路走 CSS 变量），所以挂在同一个 rAF 上 */
    paintWaveRidge(ts / 1000);
    requestAnimationFrame(loop);
  }

  /* ---------------------------- 事件绑定 ---------------------------- */
  function bind() {
    bindWave();
    bindSeek();
    bindAccount();
    bindPlaylistUI();
    $('#btnPlay').addEventListener('click', togglePlay);
    $('#btnNext').addEventListener('click', function () { next(false); });
    $('#btnPrev').addEventListener('click', prev);
    $('#btnShuffle').addEventListener('click', function () {
      state.shuffle = !state.shuffle;
      this.setAttribute('aria-pressed', String(state.shuffle));
      this.classList.toggle('is-on', state.shuffle);
      renderQueue(); toast(state.shuffle ? '随机播放 开' : '随机播放 关', 'i-shuffle'); save();
    });
    $('#btnRepeat').addEventListener('click', function () {
      var modes = ['all', 'one', 'off'];
      state.repeat = modes[(modes.indexOf(state.repeat) + 1) % 3];
      var label = { all: '列表循环', one: '单曲循环', off: '不循环' }[state.repeat];
      this.querySelector('use').setAttribute('href', state.repeat === 'one' ? '#i-repeat-one' : '#i-repeat');
      this.classList.toggle('is-on', state.repeat !== 'off');
      this.setAttribute('aria-label', '循环模式：' + label);
      toast(label, 'i-repeat'); save();
    });
    $('#btnLike').addEventListener('click', function () {
      var t = track(); state.liked[t.id] = !state.liked[t.id];
      updateLike(); renderLibrary(); save();
      toast(state.liked[t.id] ? '已收藏 ' + t.title : '已取消收藏', 'i-heart');
    });
    $('#btnDownload').addEventListener('click', function () {
      startDownload(track().id);
    });
    $('#btnShare').addEventListener('click', function () { toast('链接已复制到剪贴板', 'i-share'); });
    $('#btnQueue').addEventListener('click', function () { setView('queue'); });
    $('#btnBack').addEventListener('click', goBack);
    $('#btnSearch').addEventListener('click', openSearch);
    $$('[data-goto]').forEach(function (b) {
      b.addEventListener('click', function () { setView(b.dataset.goto); });
    });

    /* 写真 / 歌词 开关（对应参考图右下两个开关） */
    $('#btnArtToggle').addEventListener('click', function () {
      state.photo = !state.photo;
      this.setAttribute('aria-pressed', String(state.photo));
      this.classList.toggle('is-on', state.photo);
      $('.np').classList.toggle('np--photo', !state.photo);
      save();
    });
    $('#btnLyricToggle').addEventListener('click', function () {
      state.showLyric = !state.showLyric;
      this.setAttribute('aria-pressed', String(state.showLyric));
      this.classList.toggle('is-on', state.showLyric);
      $('.np').classList.toggle('np--nolyric', !state.showLyric);
      save();
    });
    $('#btnArtToggle').classList.toggle('is-on', state.photo);
    $('#btnLyricToggle').classList.toggle('is-on', state.showLyric);

    /* 视图 tab */
    $$('.segmented__btn').forEach(function (b, i, all) {
      b.addEventListener('click', function () { setView(b.dataset.view); });
      b.addEventListener('keydown', function (ev) {
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
          var n = (i + (ev.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length;
          all[n].focus(); setView(all[n].dataset.view); ev.preventDefault();
        }
      });
    });

    /* 列表 / 卡片 / 行内更多操作：一处委托到底，新增视图不再散绑事件 */
    document.addEventListener('click', function (e) {
      var t = e.target, hit;

      /* --- 行内钮优先，命中后必须 return，否则会连带触发整行的播放 --- */
      if ((hit = t.closest('.row__grip'))) { e.stopPropagation(); return; }
      if ((hit = t.closest('[data-more]'))) { openRowMenu(hit); return; }
      if ((hit = t.closest('[data-dldel]'))) {
        e.stopPropagation();
        var did = hit.dataset.dldel;
        state.dl = state.dl.filter(function (d) { return d.id !== did; });
        toast('已删除本地文件（演示）', 'i-trash');
        updateAccountUI();
        return;
      }
      if ((hit = t.closest('[data-del]'))) {
        e.stopPropagation();
        if (state.order.length <= 1) { toast('队列至少要留一首', 'i-alert'); return; }
        var pos = posOfId(hit.dataset.del), wasCur = pos === state.idx;
        var offName = trackById(hit.dataset.del);
        state.order.splice(pos, 1);
        if (pos < state.idx) state.idx--;
        else if (wasCur) {
          state.idx = Math.min(state.idx, state.order.length - 1);
          state.time = 0; seek(0); renderTrack(false);
        }
        renderQueue(); markQueueActive();
        toast('已从队列移除 · ' + (offName ? offName.title : ''), 'i-trash');
        return;
      }
      if ((hit = t.closest('[data-row]'))) {
        if (!rowLayer.isOpen()) return;
        var rid = state.rowId;
        rowLayer.close();
        rowAction(hit.dataset.row, rid);
        return;
      }

      /* --- 账户菜单 --- */
      if (t.closest('#acctMenu') && !acctLayer.isOpen()) return;
      if ((hit = t.closest('#acctMenu [data-me]'))) { acctLayer.close(); gotoMe(hit.dataset.me); return; }
      if ((hit = t.closest('#acctMenu [data-act="look"]'))) { acctLayer.close(); openSheet(); return; }
      if ((hit = t.closest('#acctMenu [data-act="signout"]'))) {
        acctLayer.close();
        confirmDo('退出登录', '退出后本机队列、收藏与下载记录保留，账号停止同步，顶栏入口会变回登录。', '确认退出', function () {
          setSignedIn(false, { account: '', method: '', methodLabel: '' });
          toast('已退出登录', 'i-logout');
        });
        return;
      }

      /* --- 卡片：整面＝进详情，悬浮＝直接开播 --- */
      if ((hit = t.closest('[data-play]'))) {
        var x = detailOf(refOf(hit.dataset.play));
        if (x) playList(x.tracks, x.tracks[0] ? x.tracks[0].id : '', x.title);
        return;
      }
      if ((hit = t.closest('[data-open]'))) {
        var r = refOf(hit.dataset.open);
        if (r) openDetail(r.kind, r.id);
        return;
      }

      /* --- 搜索 --- */
      if ((hit = t.closest('[data-hot]'))) {
        state.search = hit.dataset.hot;
        $('#inSearch').value = state.search;
        /* 建议词是按「全部」给的：当前分类接不住就退回全部，别把用户顶在空态上 */
        var key = TABSET[state.searchTab];
        if (key && !searchSets(kw())[key].length) {
          state.searchTab = '全部';
          $$('#searchTabs [data-stab]').forEach(function (b) {
            var on = b.dataset.stab === '全部';
            b.setAttribute('aria-selected', String(on));
            b.tabIndex = on ? 0 : -1;
          });
        }
        runSearch(true);
        $('#inSearch').focus();
        return;
      }
      if ((hit = t.closest('[data-stab]'))) { pickSearchTab(hit.dataset.stab); return; }
      if ((hit = t.closest('[data-stab-go]'))) { pickSearchTab(hit.dataset.stabGo); return; }
      if ((hit = t.closest('[data-artist]'))) {
        state.search = hit.dataset.artist;
        $('#inSearch').value = state.search;
        pickSearchTab('单曲');
        return;
      }
      if ((hit = t.closest('[data-back]'))) { goBack(); return; }

      /* --- 个人中心 --- */
      if ((hit = t.closest('[data-mock]'))) {
        state.mock = hit.dataset.mock;
        $$('#mockBar [data-mock]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.dataset.mock === state.mock));
        });
        renderMePane();
        return;
      }
      if ((hit = t.closest('[data-retry]'))) {
        state.mock = 'idle';
        $$('#mockBar [data-mock]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.dataset.mock === 'idle'));
        });
        renderMePane();
        toast('已重新拉取', 'i-refresh');
        return;
      }
      if ((hit = t.closest('[data-me-pane]'))) { setMePane(hit.dataset.mePane); return; }
      if ((hit = t.closest('[data-me-pane-go]'))) { setMePane(hit.dataset.mePaneGo); return; }
      if ((hit = t.closest('[data-plan]'))) { pickPlan(hit.dataset.plan); return; }
      if ((hit = t.closest('[data-deoff]'))) {
        var dv = devList.filter(function (d) { return d.id === hit.dataset.deoff; })[0];
        if (dv) confirmDo('下线这台设备', '「' + dv.name + '」将立即退出登录，下次要重新用邮箱验证码登录。', '下线', function () {
          devList = devList.filter(function (d) { return d.id !== dv.id; });
          updateAccountUI();
          toast('已下线 ' + dv.name, 'i-monitor');
        });
        return;
      }
      if ((hit = t.closest('[data-dlclear]'))) {
        var n = state.dl.filter(function (d) { return d.pct >= 100; }).length;
        if (!n) { toast('没有已完成的下载可清除', 'i-inbox'); return; }
        state.dl = state.dl.filter(function (d) { return d.pct < 100; });
        updateAccountUI();
        toast('已清除 ' + n + ' 条下载记录', 'i-trash');
        return;
      }
      if ((hit = t.closest('[data-playall]'))) {
        playList(likedList(), likedList()[0] ? likedList()[0].id : '', '我的收藏');
        toast('正在播放收藏 ' + likedList().length + ' 首', 'i-play');
        return;
      }
      if ((hit = t.closest('[data-mshare]'))) { toast('个人主页链接已复制 · soforge.dev/u/' + me.handle.slice(1), 'i-share'); return; }
      if ((hit = t.closest('[data-act="sessions"]'))) {
        confirmDo('退出本机登录', '顶栏入口会变回登录，其他设备不受影响。', '退出本机', function () {
          setSignedIn(false, { account: '', method: '', methodLabel: '' });
          toast('已退出本机登录', 'i-logout');
        });
        return;
      }
      if ((hit = t.closest('[data-act="cancel"]'))) {
        confirmDo('注销账号', '演示动作：确认后只清除本机登录态与内存中的资料改动，名册会恢复默认值。', '仍要注销', function () {
          devList = D.devices.slice(0);
          state.dl = []; state.twoFA = false; state.favCol = {};
          setSignedIn(false, { account: '', method: '', methodLabel: '' });
          toast('已提交注销申请（演示）', 'i-ban');
        });
        return;
      }

      /* --- 详情头 --- */
      if ((hit = t.closest('[data-dplay]'))) {
        var d = detailOf(state.detail);
        if (d) { playList(d.tracks, d.tracks[0] ? d.tracks[0].id : '', d.title); toast('正在播放 ' + d.title, 'i-play'); }
        return;
      }
      if ((hit = t.closest('[data-dfav]'))) {
        var y = detailOf(state.detail);
        if (!y) return;
        if (!state.signedIn) { openGate(function () { hit.click(); }); return; }
        state.favCol[y.ref] = !state.favCol[y.ref];
        $('#detailHead').innerHTML = detailHeadHTML(y);
        toast(state.favCol[y.ref] ? '已收藏《' + y.title + '》' : '已取消收藏《' + y.title + '》',
          state.favCol[y.ref] ? 'i-heart-fill' : 'i-heart');
        return;
      }
      if ((hit = t.closest('[data-ddl]'))) {
        var z = detailOf(state.detail);
        if (!z) return;
        if (!z.tracks.length) { toast('这里没有可下载的曲目', 'i-alert'); return; }
        /* 未登录时只拉一次门禁，登录后续跑整批，不能每首都弹一次 */
        if (!state.signedIn) { openGate(function () { t.click(); }); return; }
        z.tracks.forEach(function (t2) { queueDownload(t2.id); });
        toast('已加入下载 · ' + z.tracks.length + ' 首', 'i-download');
        updateAccountUI();
        return;
      }
      if ((hit = t.closest('[data-dshare]'))) { toast('链接已复制到剪贴板', 'i-share'); return; }
      if ((hit = t.closest('#btnEditProfile')) || (hit = t.closest('#btnEditProfile2'))) { openProfile(); return; }

      /* --- 曲目行 --- */
      var row = t.closest('.queue__row');
      if (row) { playTrackById(row.dataset.track); return; }
    });
    document.addEventListener('keydown', function (e) {
      var row = e.target.closest && e.target.closest('.queue__row');
      if (row && !e.target.closest('button') && (e.key === 'Enter' || e.key === ' ')) {
        playTrackById(row.dataset.track); e.preventDefault();
      }
    });

    $('#btnPlayAlbum').addEventListener('click', function () {
      var albumTracks = D.tracks.filter(function (t) { return t.album === 'wan'; });
      playList(albumTracks, albumTracks[0] && albumTracks[0].id, '万妖图录');
      toast('播放全部 · 万妖图录（' + albumTracks.length + ' 首）', 'i-play');
    });
    /* 队列至少留当前这首：清空后播别的，等于开一个新的随机队列 */
    $('#btnClearQueue').addEventListener('click', function () {
      if (state.order.length <= 1) { toast('队列里只剩当前这首', 'i-inbox'); return; }
      confirmDo('清空播放队列', '保留正在播放的《' + track().title + '》，其余 ' + (state.order.length - 1) + ' 首移出队列。', '清空', function () {
        var cur = track().id, n = state.order.length - 1;
        state.order = [idxOfTrack(cur)];
        state.idx = 0;
        renderQueue(); markQueueActive();
        toast('已移出 ' + n + ' 首，队列只留当前曲目', 'i-trash');
      });
    });
    $('#btnSortQueue').addEventListener('click', function () {
      state.order.sort(function (a, b) {
        var x = D.tracks[a], y = D.tracks[b], cur = track().id;
        if (x.id === cur) return -1; if (y.id === cur) return 1;
        return (y.spec.bits - x.spec.bits) || (parseFloat(y.spec.rate) - parseFloat(x.spec.rate));
      });
      state.idx = state.order.map(function (oi) { return D.tracks[oi].id; }).indexOf(track().id);
      renderQueue(); toast('已按音质排序', 'i-list');
    });
    /* 队列拖动排序：整行可拖，落点行两侧只显示插入提示；键盘兜底在拖拽柄上（↑ / ↓ 调位） */
    var queueDragFrom = -1;
    $('#queueList').addEventListener('dragstart', function (e) {
      var row = e.target.closest && e.target.closest('.queue__row');
      if (!row) return;
      queueDragFrom = state.order.indexOf(idxOfTrack(row.dataset.track));
      if (queueDragFrom < 0) return;
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', row.dataset.track);
      }
    });
    $('#queueList').addEventListener('dragover', function (e) {
      var row = e.target.closest && e.target.closest('.queue__row');
      if (!row || queueDragFrom < 0) return;
      e.preventDefault();
      $$('.queue__row.is-drop-target').forEach(function (r) { r.classList.remove('is-drop-target'); });
      row.classList.add('is-drop-target');
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    });
    $('#queueList').addEventListener('drop', function (e) {
      var row = e.target.closest && e.target.closest('.queue__row');
      if (!row || queueDragFrom < 0) return;
      e.preventDefault();
      var from = queueDragFrom, to = state.order.indexOf(idxOfTrack(row.dataset.track));
      queueDragFrom = -1;
      if (to >= 0 && reorderQueue(from, to)) {
        toast('已调整播放顺序 · 第 ' + (to + 1) + ' 位', 'i-list');
      } else {
        renderQueue(); markQueueActive();
      }
    });
    $('#queueList').addEventListener('dragend', function () {
      queueDragFrom = -1;
      $$('.queue__row.is-dragging, .queue__row.is-drop-target').forEach(function (r) {
        r.classList.remove('is-dragging', 'is-drop-target');
      });
    });
    $('#queueList').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      var grip = e.target.closest && e.target.closest('.row__grip');
      if (!grip) return;
      var row = grip.closest('.queue__row');
      var from = row ? state.order.indexOf(idxOfTrack(row.dataset.track)) : -1;
      var to = from + (e.key === 'ArrowUp' ? -1 : 1);
      if (from < 0 || to < 0 || to >= state.order.length) return;
      e.preventDefault(); e.stopPropagation();
      if (reorderQueue(from, to)) {
        toast('已调整播放顺序 · 第 ' + (to + 1) + ' 位', 'i-list');
        var grips = $$('#queueList .row__grip');
        if (grips[to]) grips[to].focus();
      }
    });

    /* 音量 */
    bindSlider($('#volSlider'), 100, function (v) {
      state.volume = v; state.muted = v === 0;
      setSlider($('#volSlider'), v, 100);
      $('#btnMute').querySelector('use').setAttribute('href', state.muted ? '#i-mute' : '#i-volume');
      save();
    });
    $('#btnMute').addEventListener('click', function () {
      state.muted = !state.muted;
      var v = state.muted ? 0 : Math.max(20, state.volume || 72);
      setSlider($('#volSlider'), v, 100);
      this.querySelector('use').setAttribute('href', state.muted ? '#i-mute' : '#i-volume');
    });

    /* 设置抽屉 */
    var sheet = $('#sheetSettings'), bd = $('#backdrop');
    function openSheet() {
      sheet.classList.add('is-open');
      sheet.setAttribute('aria-hidden', 'false');
      syncBackdrop();
      $('#btnCloseSettings').focus();
    }
    function closeSheet() {
      sheet.classList.remove('is-open');
      sheet.setAttribute('aria-hidden', 'true');
      syncBackdrop();
      $('#btnSettings').focus();
    }
    $('#btnSettings').addEventListener('click', openSheet);
    $('#btnCloseSettings').addEventListener('click', closeSheet);
    /* 幕布点一次只收最上面那一层，抽屉压在最底下 */
    bd.addEventListener('click', function () {
      for (var i = layers.length - 1; i >= 0; i--) {
        if (layers[i].hasBd) { layers[i].close(); return; }
      }
      closeSheet();
    });
    $('#btnThemeQuick').addEventListener('click', function () { cycleTheme(1); });

    $('#swFx').addEventListener('click', function () {
      state.fx = !state.fx; applyTheme(); save();
    });
    $('#swMotion').addEventListener('click', function () {
      state.motion = !state.motion; applyTheme(); save();
      toast(state.motion ? '已减少动画' : '已恢复动画', 'i-sparkle');
    });
    bindSlider($('#blurSlider'), 100, function (v) {
      state.blur = Math.round(v); applyTheme(); save();
    });
    $$('.seg [data-density]').forEach(function (b) {
      b.addEventListener('click', function () { state.density = b.dataset.density; applyTheme(); save(); });
    });
    $$('.seg [data-lymode]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.lymode = b.dataset.lymode; applyTheme(); renderLyrics();
        lastActive = -1; syncLyric(false); save();
      });
    });

    /* 迷你条展开 */
    $('#minibar').addEventListener('click', function () { setView('now'); });
    $('#minibar').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { setView('now'); e.preventDefault(); }
    });

    /* 键盘快捷键 */
    document.addEventListener('keydown', function (e) {
      /* 本处理器先于各浮层的 keydown 注册，多层叠着时由这里挑选最上面那一层，
         并截断后续处理，避免一次 Esc 把两层一起关掉 */
      if (e.key === 'Escape') {
        var top = topLayer();
        if (top) { e.stopImmediatePropagation(); top.close(); return; }
        if (e.target.matches && e.target.matches('input, textarea')) return;
        if (sheet.classList.contains('is-open')) { closeSheet(); return; }
        if (navStack.length) { goBack(); return; }
        if (state.view !== 'now') { setView('now'); return; }
        return;
      }
      if (e.target.matches && e.target.matches('input, textarea')) return;
      if (e.code === 'Space') { togglePlay(); e.preventDefault(); return; }
      if (e.key === 'ArrowRight' && !e.target.closest('.wave,[role=slider]')) { next(false); e.preventDefault(); return; }
      if (e.key === 'ArrowLeft' && !e.target.closest('.wave,[role=slider]')) { prev(); e.preventDefault(); return; }
      if (e.key === 'ArrowUp') { seek(state.time + 5); e.preventDefault(); return; }
      if (e.key === 'ArrowDown') { seek(state.time - 5); e.preventDefault(); return; }
      var k = e.key.toLowerCase();
      if (k === 't') { cycleTheme(1); }
      if (k === 'h') { $('#btnLike').click(); }
      if (k === 's') { $('#btnShuffle').click(); }
      if (k === 'r') { $('#btnRepeat').click(); }
      if (k === 'q') { setView('queue'); }
      if (k === 'l') { setView('lyrics'); }
      if (k === 'i') { $('#btnArtToggle').click(); }
      if (k === 'w') { setWave(state.wave === 'bars' ? 'line' : 'bars'); }
      if (k === 'm') { $('#btnMute').click(); }
      if (k === '/') { $('#btnSearch').click(); e.preventDefault(); }
      if (k === '=' || k === '+') { $('#volSlider').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); }
      if (k === '-') { $('#volSlider').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); }
      if (['1', '2', '3', '4'].indexOf(k) >= 0) { setView(['now', 'lyrics', 'queue', 'library'][+k - 1]); }
    });

    /* 尺寸变化 → 重建波形 */
    var rt;
    window.addEventListener('resize', function () {
      clearTimeout(rt); rt = setTimeout(function () { buildWave(); }, 180);
    });
  }

  /* ---------------------------- 启动 ---------------------------- */
  function init() {
    load();
    if (!state.theme) {
      state.theme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'linen' : 'obsidian';
    }
    if (state.motion === null) {
      state.motion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    buildThemeUI();
    applyTheme();
    /* 登录态来自共享键：认证页登过就来这里接着用，反之亦然 */
    var ses = readAuth();
    state.signedIn = ses.signedIn === true;
    state.account = state.signedIn ? (ses.account || D.user.email) : '';
    state.dl = [
      { id: 't1', pct: 100, at: '昨天 22:16' },
      { id: 't3', pct: 100, at: '3 天前' },
      { id: 't7', pct: 100, at: '本周' }
    ];
    renderSearchTabs();
    updateAccountUI();
    renderTrack(false);
    renderQueue();
    renderLibrary();
    setView(state.view || 'now');
    setPlaying(state.playing);
    seek(state.time);
    setSlider($('#volSlider'), state.volume, 100);
    $('#btnShuffle').setAttribute('aria-pressed', String(state.shuffle));
    $('#btnShuffle').classList.toggle('is-on', state.shuffle);
    $('.np').classList.toggle('np--photo', !state.photo);
    $('.np').classList.toggle('np--nolyric', !state.showLyric);
    bind();
    requestAnimationFrame(loop);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
