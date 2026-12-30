/* ==========================================================================
   SOFORGE MUSIC · 手机端原型逻辑
   与桌面版 app.js 同一套约定：IIFE、ES5、无框架、rAF 模拟播放时钟。
   共用 localStorage 键 soforge-music-design-v1，因此两页的主题 / 音浪 /
   歌词模式 / 队列状态互相延续；机身独有的 sheet、page 不落盘。
   登录态另存一键 soforge-music-auth-v1（与 auth.js 同键同形状，读写都走合并，
   两边都不会抹掉对方不认识的字段）。
   ========================================================================== */
(function () {
  'use strict';

  var D = window.SM_DATA;
  var F = window.SM_FORM;   /* 共享表单件：校验 / 倒计时 / 提交态 / 焦点陷阱 */
  var $  = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var appEl = $('#mApp');

  var THEMES = D.themes, ACCENTS = D.accents;   /* 名册在 data.js，三页共用 */
  var TABS = ['discover', 'library', 'queue', 'me'];

  var LS = 'soforge-music-design-v1';

  /* ---------------------------- 状态 ---------------------------- */
  var state = {
    order: D.tracks.map(function (_, i) { return i; }),
    base: D.tracks.map(function (_, i) { return i; }),   /* 未排序的自然顺序，供「播放顺序」复位 */
    saved: null,            /* 清空队列时的快照，供「恢复演示队列」还原 */
    anchor: D.tracks[0],    /* 队列空了仍要能描述「正在播放」这一首 */
    idx: 0,
    time: 0,
    playing: true,
    shuffle: false,
    repeat: 'all',
    volume: 72,
    muted: false,
    liked: {},
    photo: true,
    theme: null,
    accent: 'moonlight',
    fx: true,
    motion: null,
    density: 'normal',
    lymode: 'karaoke',
    wave: 'bars',
    blur: 64,
    tab: 'discover',
    sheet: false,
    page: 0,
    libSort: 'default',
    recent: ['t3', 't6', 't2'],
    /* ---- 账户 / 内容层新增：只有这几项落盘，其余机身态仍旧不存 ---- */
    plan: D.user.plan,      /* 会员方案，覆盖 data.js 的只读初值 */
    quality: 'sq',          /* 播放音质偏好，对应 data-wave 之外的产品轴 */
    query: '',              /* 搜索关键词：留在内存，推送页返回时不丢 */
    searchTab: 0,           /* 搜索分类下标，对应 SM_DATA.searchTabs */
    history: ['万妖图录', 'OPAL'],
    dl: {},                 /* id -> 'busy' | 'done' | 'fail' */
    notif: [],              /* 已读通知 id */
    off: []                 /* 已下线的设备 id */
  };
  var DL_SEED = { t7: 'done', t8: 'fail', t3: 'busy' };
  D.tracks.forEach(function (t) { state.liked[t.id] = t.liked; });

  function save() {
    /* 先读后写：桌面端 app.js 往同一键里放了别的字段，这里不能整键覆盖 */
    var out = {};
    try { out = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { out = {}; }
    var mine = {
        theme: state.theme, accent: state.accent, fx: state.fx, motion: state.motion,
        density: state.density, lymode: state.lymode, wave: state.wave, blur: state.blur,
        volume: state.volume, repeat: state.repeat, shuffle: state.shuffle,
        idx: state.idx, liked: state.liked, photo: state.photo,
        plan: state.plan, quality: state.quality, history: state.history,
        dl: state.dl, notif: state.notif, off: state.off
      };
    Object.keys(mine).forEach(function (k) { out[k] = mine[k]; });
    try { localStorage.setItem(LS, JSON.stringify(out)); } catch (e) { /* 隐私模式 / file:// 禁用存储时忽略 */ }
  }
  function load() {
    var raw;
    try { raw = localStorage.getItem(LS); } catch (e) { raw = null; }
    if (!raw) { state.dl = JSON.parse(JSON.stringify(DL_SEED)); return; }   /* 首次进入给下载页一份可看的清单 */
    var s;
    try { s = JSON.parse(raw); } catch (e) { return; }
    Object.keys(s).forEach(function (k) { if (k in state && s[k] != null) state[k] = s[k]; });
    if (state.idx >= D.tracks.length) state.idx = 0;
    if (!s.dl) state.dl = JSON.parse(JSON.stringify(DL_SEED));
    /* 上次退出时还在下载的行回到失败态：刷新即中断，这是真实语义 */
    Object.keys(state.dl).forEach(function (k) { if (state.dl[k] === 'busy') state.dl[k] = 'fail'; });
    if (!s.plan) state.plan = D.user.plan;
  }

  /* ---------------------------- 工具 ---------------------------- */
  function mmss(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }
  function track() { return D.tracks[state.order[state.idx]] || state.anchor; }
  function albumOf(t) { return D.albums[t.album]; }
  function posOf(id) {
    return state.order.map(function (oi) { return D.tracks[oi].id; }).indexOf(id);
  }

  /* ---------------------------- 外观轴 ---------------------------- */
  function applyTheme() {
    var root = document.documentElement;
    root.setAttribute('data-theme', state.theme);
    root.setAttribute('data-accent', state.accent);
    root.setAttribute('data-fx', state.fx ? 'on' : 'off');
    root.setAttribute('data-motion', state.motion ? 'off' : 'on');
    root.setAttribute('data-density', state.density);
    root.setAttribute('data-wave', state.wave);
    root.style.setProperty('--art-blur', state.blur + 'px');
    appEl.setAttribute('data-photo', state.photo ? 'on' : 'off');
    /* 静态歌词需要整列同权重，靠机身级的 data-lymode 关掉分级淡出 */
    appEl.setAttribute('data-lymode', state.lymode);

    /* 必须限定在 .seg 内：<html> 自身也带 data-wave / data-density，裸属性选择器
       会把它一并选中，给根元素贴上无意义的 aria-pressed。 */
    $$('.seg [data-wave]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.wave === state.wave ? 'true' : 'false');
    });
    $$('.seg [data-lymode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.lymode === state.lymode ? 'true' : 'false');
    });
    $$('.seg [data-density]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.density === state.density ? 'true' : 'false');
    });
    $$('.mtheme').forEach(function (b) {
      b.setAttribute('aria-current', b.dataset.theme === state.theme ? 'true' : 'false');
    });
    $$('.maccent').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.accent === state.accent ? 'true' : 'false');
    });

    var name = state.wave === 'line' ? '波浪线' : '竖条';
    $('#mWaveToggle').setAttribute('aria-label', '音浪形态：' + name + '，点击切换');
    $('#mWaveToggleIcon').setAttribute('href', state.wave === 'line' ? '#i-wave-line' : '#i-waveform');
    $('#mBlurVal').textContent = state.blur + '%';
    setSlider($('#mBlur'), state.blur, 100);
    $('#mSwFx').setAttribute('aria-checked', String(state.fx));
    $('#mSwMotion').setAttribute('aria-checked', String(!!state.motion));
    $('#mSwPhoto').setAttribute('aria-checked', String(state.photo));
    /* 设置页可能正开在栈里：轴变了要让它读到新值 */
    if (navStack.length) refresh('settings');
  }

  function themeStrip(t) {
    return '<span class="mtheme__strip">' +
      t.sw.map(function (c) { return '<i style="background:' + c + '"></i>'; }).join('') + '</span>';
  }
  function buildLookUI() {
    $('#mThemes').innerHTML = THEMES.map(function (t) {
      return '<button class="mtheme" role="radio" data-theme="' + t.id + '" aria-current="false" ' +
        'aria-label="主题 ' + t.name + '"><span class="mtheme__n">' + t.name + ' · ' + t.en + '</span>' +
        themeStrip(t) + '</button>';
    }).join('');
    $('#mSideThemes').innerHTML = THEMES.map(function (t) {
      return '<button class="mtheme" data-theme="' + t.id + '" aria-current="false">' +
        t.name + '</button>';
    }).join('');

    var dot = ACCENTS.map(function (c) {
      return '<button class="maccent" role="radio" data-accent="' + c.id + '" aria-pressed="false" ' +
        'title="' + c.name + '" aria-label="强调色 ' + c.name + '">' +
        '<i style="background:radial-gradient(circle at 32% 30%,' + c.hsl + ', color-mix(in srgb,' + c.hsl + ' 45%, #000))"></i></button>';
    }).join('');
    $('#mAccents').innerHTML = dot;
    $('#mSideAccents').innerHTML = dot;

    function pickTheme(e) {
      var b = e.target.closest('.mtheme'); if (!b) return;
      state.theme = b.dataset.theme; applyTheme(); save();
      toast('主题 · ' + b.textContent.trim().split(' ')[0]);
    }
    $('#mThemes').addEventListener('click', pickTheme);
    $('#mSideThemes').addEventListener('click', pickTheme);

    function pickAccent(e) {
      var b = e.target.closest('.maccent'); if (!b) return;
      state.accent = b.dataset.accent; applyTheme(); save();
    }
    $('#mAccents').addEventListener('click', pickAccent);
    $('#mSideAccents').addEventListener('click', pickAccent);
  }
  function cycleTheme(dir) {
    var ids = THEMES.map(function (t) { return t.id; });
    var i = (ids.indexOf(state.theme) + (dir || 1) + ids.length) % ids.length;
    state.theme = ids[i]; applyTheme(); save();
    toast('主题 · ' + THEMES[i].name);
  }

  /* ---------------------------- 滑杆 ---------------------------- */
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
    function grab(ev) { try { el.setPointerCapture(ev.pointerId); } catch (e) { /* 合成指针不可捕获 */ } }
    el.addEventListener('pointerdown', function (ev) {
      dragging = true; onChange(fromEvent(ev)); grab(ev);
    });
    el.addEventListener('pointermove', function (ev) {
      if (dragging) { onChange(fromEvent(ev)); ev.preventDefault(); }
    });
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

  /* ---------------------------- 音浪 ---------------------------- */
  function hash01(i, s) {
    var x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453;
    return x - Math.floor(x);
  }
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
    var host = $('#mWaveBars');
    var w = host.clientWidth || $('#mWave').clientWidth || 320;
    /* 窄机身里 6.2px/根会挤成一片，下限压到 44 根保证读得出节奏 */
    var n = Math.max(44, Math.min(120, Math.round(w / 6.2)));
    var src = track().wave;
    if (window.SM_VIZ) SM_VIZ.envelope(src);   /* 冻结静帧的柱形真源；跑帧路径的暂停不再回落它（见 viz.js 的 restE） */
    host.innerHTML = '';
    waveEls = [];
    var frag = document.createDocumentFragment();
    for (var i = 0; i < n; i++) {
      var v = src[Math.floor(i / n * src.length)];
      var b = document.createElement('span');
      b.className = 'wave__bar';
      /* 包络那一档高度存一份：恢复播放时按它复位，不必重算一次 buildWave（口径同 app.js） */
      b.dataset.h = (16 + v * 84).toFixed(2);
      b.style.height = (state.playing ? Number(b.dataset.h) : WAVE_REST_PCT) + '%';
      frag.appendChild(b);
      waveEls.push(b);
    }
    host.appendChild(frag);
    buildWaveLine(w, src);
    paintWave(true);
  }
  /* 波浪线 = 贴着基线的单侧脊线，几何与律动口径同 scripts/app.js（那边有逐条实测注释）。
     机身 `--wave-h: 40px`，采样点上限压到 110 根，避免窄屏上峰被抹成一片。 */
  var RIDGE = { base: 92, rest: 2, cut: 0.55, dead: 10, shape: 50, pow: 1.35, max: 84, liveMin: 0.86, liveSpan: 0.62, beat: 5, restAmp: 0 };
  /* 静止那一档与缓动系数：与 app.js / styles/player.css 同一组值，机身不给第二套口径 */
  var WAVE_REST_PCT = 6, REST_EASE = 0.18, REST_EPS = 0.002;
  /** 静止轴（竖条）：没在出声整排压到 WAVE_REST_PCT，恢复播放按各自包络高度复位 */
  function applyWaveRest() {
    for (var i = 0; i < waveEls.length; i++) {
      var el = waveEls[i];
      el.style.height = (state.playing ? Number(el.dataset.h) : WAVE_REST_PCT) + '%';
    }
  }
  function ridgeScale(i, n, bands) {
    if (!bands) return 1;
    var pos = n > 1 ? i / (n - 1) * (bands.length - 1) : 0;
    var k = Math.floor(pos), f = pos - k, b1 = Math.min(bands.length - 1, k + 1);
    return RIDGE.liveMin + RIDGE.liveSpan * (bands[k] + (bands[b1] - bands[k]) * f);
  }
  /* 包络 → 离基线多高：cut 以下只给 dead 那一截缓坡，以上按 pow 陡升（见 app.js 同段注释） */
  function ridgeRelief(v) {
    if (v <= RIDGE.cut) return (v / RIDGE.cut) * RIDGE.dead;
    return RIDGE.dead + Math.pow((v - RIDGE.cut) / (1 - RIDGE.cut), RIDGE.pow) * RIDGE.shape;
  }
  function ridgePoints(n, src, seed, bands, lift, amp) {
    var pts = [];
    var k = amp === undefined ? 1 : amp;   /* 静止因子：0 = 平线，1 = 完全按包络起峰 */
    for (var i = 0; i < n; i++) {
      var v = Math.min(1, Math.max(0, src[Math.floor(i / n * src.length)] || 0));
      var jit = 1 + (hash01(i, seed) * 2 - 1) * 0.12;
      var a = (RIDGE.rest + ridgeRelief(v) * jit) * ridgeScale(i, n, bands);
      pts.push([i / (n - 1) * 1000, RIDGE.base - Math.min(RIDGE.max, a) * k - (lift || 0) * k]);
    }
    return pts;
  }
  function ridgeYAt(pts, ratio) {
    if (!pts.length) return RIDGE.base;
    var pos = Math.max(0, Math.min(1, ratio)) * (pts.length - 1);
    var i = Math.floor(pos), f = pos - i, b = Math.min(pts.length - 1, i + 1);
    return pts[i][1] + (pts[b][1] - pts[i][1]) * f;
  }
  var RIDGE_BANDS = 12;
  function ridgeLevels(t) {
    var spb = 60 / 96, bp = (t / spb) % 1;
    var kick = Math.pow(1 - Math.min(1, bp / 0.34), 2.6);
    var swell = 0.5 + 0.5 * Math.sin(t * 0.55);
    var out = [];
    for (var b = 0; b < RIDGE_BANDS; b++) {
      var w = 0.4 + 0.6 * (1 - b / (RIDGE_BANDS - 1));
      out.push(Math.max(0, Math.min(1, 0.26 + 0.46 * swell * w + kick * w * 0.66 + 0.1 * Math.sin(t * 2.1 + b * 0.9))));
    }
    return out;
  }
  var ridgeN = 0, ridgeSeed = 0, ridgeAmp = 1;
  function buildWaveLine(w, src) {
    ridgeN = Math.max(36, Math.min(110, Math.round(w / 9)));
    ridgeSeed = ridgeSeedOf();
    if (!src || !src.length) return;
    /* 两层都吃当前静止因子：暂停中重建线（切歌 / 转屏）不该画出一条起峰的线 */
    $('#mWavePathIdle').setAttribute('d', smoothPath(ridgePoints(ridgeN, src, ridgeSeed, null, 0, ridgeAmp)));
    paintWaveLine(null, 0, ridgeAmp);
  }
  function ridgeSeedOf() {
    var id = String(track().id || ''), seed = 0;
    for (var c = 0; c < id.length; c++) seed += id.charCodeAt(c);
    return seed;
  }
  function paintWaveLine(bands, lift, amp) {
    var t = track(), src = t.wave;
    if (!ridgeN || !src || !src.length) return;
    var play = ridgePoints(ridgeN, src, ridgeSeed, bands, lift, amp);
    $('#mWavePathPlay').setAttribute('d', smoothPath(play));
    $('#mWaveHead').setAttribute('cy', ridgeYAt(play, t.dur ? state.time / t.dur : 0).toFixed(1));
  }
  function paintWaveRidge(t) {
    if (state.wave !== 'line' || state.motion) return;
    /* 同 app.js:367：画布接管这一行时，吃合成电平的 SVG 停在最后一帧。 */
    var vd = document.documentElement.dataset;
    if (vd.viz === 'now' && vd.vizLive === '1') return;
    /* 静止轴：暂停 / 停止把峰高缩放缓动到 RIDGE.restAmp（=0，一条平线），播放才回 1。
       平直是产品口径，不是定格成这首歌的波形；缓动落点与竖条、画布同一条判据。 */
    var goal = state.playing ? 1 : RIDGE.restAmp;
    var delta = goal - ridgeAmp;
    var next = Math.abs(delta) < REST_EPS ? goal : ridgeAmp + delta * REST_EASE;
    var moved = next !== ridgeAmp;
    ridgeAmp = next;
    if (!moved && goal === RIDGE.restAmp) return;   /* 已经躺平就别每帧重写同一条平线 */
    var spb = 60 / 96;
    if (moved) {
      var idle = track().wave;
      if (ridgeN && idle && idle.length) {
        $('#mWavePathIdle').setAttribute('d', smoothPath(ridgePoints(ridgeN, idle, ridgeSeed, null, 0, next)));
      }
    }
    paintWaveLine(state.playing ? ridgeLevels(t) : null,
      state.playing ? Math.pow(1 - Math.min(1, (t % spb) / spb), 2.6) * RIDGE.beat : 0, next);
  }
  var lastPlayed = -1, lastLineX = -1;
  function paintWave(force) {
    var t = track(), ratio = t.dur ? state.time / t.dur : 0, lx = ratio * 1000;
    if (force || Math.abs(lx - lastLineX) > 0.6) {
      if (window.SM_VIZ) SM_VIZ.progress(ratio);   /* 频谱柱的已播/未播分界跟着同一根播放头走 */
      $('#mWaveClipRect').setAttribute('width', lx.toFixed(1));
      $('#mWaveHead').setAttribute('cx', lx.toFixed(1));
      $('#mWaveHeadBar').setAttribute('x1', lx.toFixed(1));
      $('#mWaveHeadBar').setAttribute('x2', lx.toFixed(1));
      lastLineX = lx;
    }
    var head = Math.floor(ratio * waveEls.length);
    if (!force && head === lastPlayed) return;
    for (var i = 0; i < waveEls.length; i++) {
      waveEls[i].classList.toggle('is-played', i <= head);
      if (waveEls[i].classList.contains('is-head')) waveEls[i].classList.remove('is-head');
    }
    if (waveEls[head]) waveEls[head].classList.add('is-head');
    lastPlayed = head;
  }
  function setWave(mode) {
    state.wave = mode === 'line' ? 'line' : 'bars';
    applyTheme(); save();
    toast(state.wave === 'line' ? '音浪：波浪线' : '音浪：竖条',
          state.wave === 'line' ? 'i-wave-line' : 'i-waveform');
  }
  function bindWave() {
    var wave = $('#mWave'), tip = $('#mWaveTip'), dragging = false;
    /* 另一种形态处于 display:none，rect 恒为 0；比例必须按容器的内容盒算，
       容器还有左右内边距，直接拿 border-box 会把首尾各算进一段空白。 */
    function box() {
      var cs = getComputedStyle(wave), r = wave.getBoundingClientRect();
      var pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
      return { left: r.left + pl, w: Math.max(1, wave.clientWidth - pl - pr) };
    }
    function ratioFrom(ev) {
      var b = box();
      return Math.max(0, Math.min(1, ((ev.clientX || 0) - b.left) / b.w));
    }
    wave.addEventListener('pointermove', function (ev) {
      var q = ratioFrom(ev), b = box();
      tip.style.left = (b.left - wave.getBoundingClientRect().left + q * b.w) + 'px';
      tip.textContent = mmss(q * track().dur);
      if (dragging) { seek(q * track().dur); ev.preventDefault(); }
    });
    wave.addEventListener('pointerdown', function (ev) {
      dragging = true; seek(ratioFrom(ev) * track().dur);
      try { wave.setPointerCapture(ev.pointerId); } catch (e) { /* 同上 */ }
    });
    wave.addEventListener('pointerup', function () { dragging = false; });
    wave.addEventListener('pointercancel', function () { dragging = false; });
    wave.addEventListener('keydown', function (ev) {
      var step = ev.shiftKey ? 30 : 5;
      if (ev.key === 'ArrowLeft') { seek(state.time - step); ev.preventDefault(); }
      if (ev.key === 'ArrowRight') { seek(state.time + step); ev.preventDefault(); }
      if (ev.key === 'Home') { seek(0); ev.preventDefault(); }
      if (ev.key === 'End') { seek(track().dur - 1); ev.preventDefault(); }
    });
  }

  /* ---------------------------- 歌词 ---------------------------- */
  var lyricEls = [];
  function renderLyrics() {
    var ly = track().lyrics;
    $('#mLyric').innerHTML = ly.map(function (l, i) {
      return '<p class="ly-line--full" data-i="' + i + '">' + esc(l.text) + '</p>';
    }).join('');
    lyricEls = $$('#mLyric .ly-line--full');
    if (state.lymode === 'karaoke') {
      lyricEls.forEach(function (p) {
        p.innerHTML = p.textContent.split('').map(function (c) {
          return c === ' ' ? ' ' : '<span class="word">' + esc(c) + '</span>';
        }).join('');
      });
    }
    lastActive = -1;
    syncLyric(false);
  }
  function lyricAt() {
    var ly = track().lyrics, i = 0;
    for (var k = 0; k < ly.length; k++) { if (ly[k].t <= state.time) i = k; else break; }
    return i;
  }
  function centerLyric(el) {
    var host = $('#mLyric');
    var top = el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
    host.scrollTo({ top: top - (host.clientHeight - el.offsetHeight) / 2 });
  }
  var lastActive = -1;
  function syncLyric(scroll) {
    var ly = track().lyrics, a = lyricAt();
    if (a !== lastActive) {
      var tiers = { prev2: a - 2, prev1: a - 1, active: a, next1: a + 1, next2: a + 2 };
      lyricEls.forEach(function (p) {
        var i = +p.dataset.i, cls = 'far';
        Object.keys(tiers).forEach(function (k) { if (tiers[k] === i) cls = k; });
        p.setAttribute('data-state', cls);
      });
      if (scroll && state.page === 1) {
        var el = lyricEls[a];
        /* 页面不可见时 smooth 会被挂起，统一用瞬时对齐，歌词不会停在原位 */
        if (el) centerLyric(el);
      }
      lastActive = a;
    }
    if (state.lymode === 'karaoke') {
      var cur = lyricEls[a];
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
    state.anchor = t;
    $('#mTitle').textContent = t.title;
    $('#mArtist').textContent = t.artist + ' · ' + al.name;
    $('#mAlbumName').textContent = al.name;
    $('#mMiniTitle').textContent = t.title;
    $('#mMiniArtist').textContent = t.artist;
    $('#mTimeRem').textContent = '-' + mmss(t.dur - state.time);
    $('#mTimeCur').textContent = mmss(state.time);
    $('#mWave').setAttribute('aria-valuemax', t.dur);
    $('#mArtImg').src = al.art;
    $('#mArtImg').alt = '《' + t.title + '》专辑封面：' + al.name;
    $('#mMiniArt').src = al.art;

    var chips = [
      '<span class="chip chip--lossless">' + t.spec.codec + '</span>',
      '<span class="chip">' + t.spec.bits + 'bit / ' + t.spec.rate + '</span>'
    ];
    if (t.spec.extra) chips.push('<span class="chip">' + esc(t.spec.extra) + '</span>');
    $('#mSpecChips').innerHTML = chips.join('');

    updateLike();
    renderLyrics();
    buildWave();
    markActive();
    if (announce) $('#mLive').textContent = '正在播放 ' + t.title + '，演唱 ' + t.artist;
  }
  function updateLike() {
    var t = track(), on = !!state.liked[t.id], b = $('#mLike');
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? '取消收藏' : '收藏');
    $('#mLikeIcon').setAttribute('href', on ? '#i-heart-fill' : '#i-heart');
  }
  function markActive() {
    var cur = track().id;
    $$('[data-track]').forEach(function (r) {
      var on = r.dataset.track === cur;
      r.classList.toggle('is-playing', on);
      if (on) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
    });
  }

  /* ---------------------------- 列表 ---------------------------- */
  function rowHTML(t, pos, removable) {
    var al = albumOf(t);
    return '<div class="row" data-track="' + t.id + '"' + (removable ? ' draggable="true"' : '') +
      ' tabindex="0" role="button" aria-label="播放 ' + esc(t.title) + '">' +
      '<div class="row__thumb"><img src="' + al.art + '" alt="" loading="lazy">' +
      '<span class="row__num">' + pad(pos + 1) + '</span>' +
      '<span class="eq row__eq" aria-hidden="true"><i></i><i></i><i></i></span></div>' +
      '<div class="row__main"><div class="row__title">' + esc(t.title) + '</div>' +
      '<div class="row__meta">' + esc(t.artist) + ' · ' + esc(al.name) + ' · ' +
      t.spec.codec + ' ' + t.spec.bits + 'bit</div></div>' +
      '<div class="row__side">' +
      (removable ? '<button class="row__x row__grip" type="button" aria-label="调整 ' + esc(t.title) +
        ' 的播放顺序" title="拖动或按 ↑ / ↓ 调整顺序"><i aria-hidden="true"></i><i aria-hidden="true"></i>' +
        '<i aria-hidden="true"></i></button>' : '') +
      '<span class="row__dur">' + mmss(t.dur) + '</span>' +
      '<button class="row__x more" type="button" tabindex="-1" data-more="' + t.id + '" ' +
      'aria-label="更多操作 · ' + esc(t.title) + '"><svg aria-hidden="true"><use href="#i-more"/></svg></button>' +
      (removable ? '<button class="row__x del" type="button" tabindex="-1" aria-label="从队列移除 ' +
        esc(t.title) + '"><svg aria-hidden="true"><use href="#i-trash"/></svg></button>' : '') +
      '</div></div>';
  }
  function trackById(id) {
    return D.tracks.filter(function (t) { return t.id === id; })[0];
  }
  function renderPlaylists() {
    $('#mPlaylists').innerHTML = D.playlists.map(function (p) {
      return '<button class="mpcard" data-pl="' + p.id + '">' +
        '<span class="mpcard__art"><img src="' + p.art + '" alt="" loading="lazy">' +
        '<span class="mpcard__go"><svg aria-hidden="true"><use href="#i-play"/></svg></span></span>' +
        '<span class="mpcard__n">' + esc(p.name) + '</span>' +
        '<span class="mpcard__m">' + p.count + ' 首</span></button>';
    }).join('');
  }
  function renderRecent() {
    var list = state.recent.map(trackById).filter(Boolean);
    $('#mRecent').innerHTML = list.length
      ? list.map(function (t, i) { return rowHTML(t, i, false); }).join('')
      : '<div class="empty"><svg aria-hidden="true"><use href="#i-clock"/></svg><p>还没有播放记录</p></div>';
  }
  function renderAlbums() {
    var keys = Object.keys(D.albums);
    $('#mAlbumCount').textContent = keys.length + ' 张';
    $('#mAlbums').innerHTML = keys.map(function (k) {
      var al = D.albums[k];
      var n = D.tracks.filter(function (t) { return t.album === al.id; }).length;
      return '<button class="malg mpcard" data-album="' + al.id + '">' +
        '<span class="mpcard__art"><img src="' + al.art + '" alt="《' + esc(al.name) + '》专辑封面" loading="lazy">' +
        '<span class="mpcard__go"><svg aria-hidden="true"><use href="#i-play"/></svg></span></span>' +
        '<span class="mpcard__n">' + esc(al.name) + '</span>' +
        '<span class="mpcard__m">' + esc(al.artist) + ' · ' + n + ' 首</span></button>';
    }).join('');
  }
  function sortedTracks() {
    var out = D.tracks.slice();
    if (state.libSort === 'title') out.sort(function (a, b) { return a.title.localeCompare(b.title, 'zh'); });
    if (state.libSort === 'dur') out.sort(function (a, b) { return a.dur - b.dur; });
    if (state.libSort === 'quality') out.sort(function (a, b) {
      return (b.spec.bits - a.spec.bits) || (parseFloat(b.spec.rate) - parseFloat(a.spec.rate));
    });
    return out;
  }
  function renderTracks() {
    var out = sortedTracks();
    $('#mTrackCount').textContent = out.length + ' 首';
    $('#mTracks').innerHTML = out.map(function (t, i) { return rowHTML(t, i, false); }).join('');
    markActive();
  }
  function renderQueue() {
    var total = state.order.reduce(function (s, oi) { return s + D.tracks[oi].dur; }, 0);
    $('#mQueueSum').textContent = state.order.length
      ? state.order.length + ' 首 · 共 ' + Math.round(total / 60) + ' 分钟'
      : '队列为空';
    $('#mQueue').innerHTML = state.order.map(function (oi, pos) {
      return rowHTML(D.tracks[oi], pos, true);
    }).join('');
    $('#mQueue').hidden = state.order.length === 0;
    $('#mQueueEmpty').hidden = state.order.length !== 0;
    markActive();
  }

  /* ---------------------------- 播放控制 ---------------------------- */
  function setPlaying(on) {
    state.playing = on;
    $('#mPlay').classList.toggle('is-playing', on);
    appEl.classList.toggle('is-paused', !on);
    $('#mPlay').setAttribute('aria-label', on ? '暂停 (空格)' : '播放 (空格)');
    $('#mMiniPlay').setAttribute('aria-label', on ? '暂停' : '播放');
    $('#mMiniPlay').querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
    $('#mLive').textContent = (on ? '已播放 ' : '已暂停 ') + track().title;
    applyWaveRest();   /* 音浪行：暂停即压平，播放才起落（口径同 app.js 的 setPlaying） */
  }
  function togglePlay() { setPlaying(!state.playing); }

  function seek(sec) {
    var t = track();
    state.time = Math.max(0, Math.min(t.dur - 0.2, sec));
    lastActive = -1;
    paintWave(true);
    syncLyric(false);
    $('#mTimeCur').textContent = mmss(state.time);
    $('#mTimeRem').textContent = '-' + mmss(t.dur - state.time);
    var w = $('#mWave');
    var cur = Math.floor(state.time);
    w.setAttribute('aria-valuenow', cur);
    w.setAttribute('aria-valuetext', Math.floor(cur / 60) + ' 分 ' + pad(cur % 60) + ' 秒，共 ' +
      Math.floor(t.dur / 60) + ' 分 ' + pad(t.dur % 60) + ' 秒');
    $('#mMiniProg').style.setProperty('--mp', t.dur ? state.time / t.dur : 0);
    /* 进度环要跟着跳转立刻落位，不能等下一帧时钟 */
    $('#mPlay').style.setProperty('--p', t.dur ? state.time / t.dur : 0);
  }
  function next(auto) {
    if (!state.order.length) { setPlaying(false); seek(0); toast('队列为空', 'i-queue'); return; }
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
    state.time = 0; pushRecent(track().id); seek(0); renderTrack(true);
  }
  function prev() {
    if (!state.order.length) return;
    if (state.time > 4) { seek(0); return; }
    state.idx = state.idx > 0 ? state.idx - 1 : state.order.length - 1;
    state.time = 0; pushRecent(track().id); seek(0); renderTrack(true);
  }
  function playTrackById(id) {
    var pos = posOf(id);
    if (pos < 0) {
      /* 乐库/最近播放里的曲目可能已被移出队列：点即回填队尾 */
      var natural = D.tracks.map(function (t) { return t.id; }).indexOf(id);
      if (natural < 0) return;
      state.order.push(natural);
      state.base = state.order.slice();
      pos = posOf(id);
      toast('已加入队列末尾 · ' + D.tracks[natural].title, 'queue');
    }
    state.idx = pos; state.time = 0; pushRecent(id); seek(0);
    setPlaying(true); renderTrack(true);
  }
  function pushRecent(id) {
    state.recent = [id].concat(state.recent.filter(function (x) { return x !== id; })).slice(0, 4);
    renderRecent();
  }

  /* ---------------------------- 标签页 ---------------------------- */
  function setTab(k) {
    if (TABS.indexOf(k) < 0) k = 'discover';
    if (k === 'me') renderMe();
    state.tab = k;
    TABS.forEach(function (key) {
      var p = $('#mPanel-' + key);
      p.classList.toggle('is-on', key === k);
      p.hidden = key !== k;
    });
    $$('.mtab').forEach(function (b) {
      var on = b.dataset.tab === k;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  }

  /* ---------------------------- 播放面板 / 两页 ---------------------------- */
  function setSheet(open) {
    state.sheet = !!open;
    appEl.setAttribute('data-sheet', open ? 'open' : 'closed');
    $('#mMini').setAttribute('aria-expanded', String(open));
    $('#mGrab').setAttribute('aria-valuenow', open ? 100 : 0);
    $('#mGrab').setAttribute('aria-valuetext', open ? '已展开' : '已收起');
    if (open) { $('#mPlayer').focus(); } else { $('#mMini').focus(); }
  }
  function setPage(n) {
    state.page = Math.max(0, Math.min(1, n));
    $$('.mpage').forEach(function (p) {
      var i = +p.dataset.page;
      p.style.setProperty('--py', ((i - state.page) * 100) + '%');
      p.classList.toggle('is-on', i === state.page);
    });
    $$('.mpager__dot').forEach(function (b) {
      var on = +b.dataset.page === state.page;
      b.classList.toggle('is-on', on);
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    $('#mPageNext').setAttribute('aria-label', state.page ? '切到封面页' : '切到歌词页');
    if (state.page === 1) { lastActive = -1; syncLyric(false); }
  }
  function bindSheetDrag() {
    var player = $('#mPlayer');
    var start = null;
    function down(e) {
      if (e.target.closest('button, .slider, .mwave')) return;
      var h = player.getBoundingClientRect().height || 1;
      start = { y: e.clientY, h: h, t: Date.now(), y0: state.sheet ? 0 : h };
      player.classList.add('is-dragging');
      try { player.setPointerCapture(e.pointerId); } catch (err) { /* 合成指针不可捕获 */ }
    }
    function move(e) {
      if (!start) return;
      var dy = Math.max(0, Math.min(start.h, start.y0 + (e.clientY - start.y)));
      player.style.setProperty('--sheet-y', (dy / start.h * 100) + '%');
      e.preventDefault();
    }
    function up(e) {
      if (!start) return;
      var dy = e.clientY - start.y, dt = Math.max(1, Date.now() - start.t);
      player.classList.remove('is-dragging');
      player.style.removeProperty('--sheet-y');
      /* 位移过半或甩速够快就翻页，其余情况弹回原态 */
      var open = state.sheet ? !(dy > start.h * 0.3 || (dy / dt > 0.5 && dy > 24))
                             : (dy < -start.h * 0.3 || (dy / dt < -0.5 && dy < -24));
      setSheet(open);
      start = null;
    }
    ['#mGrab', '.mplayer__nav'].forEach(function (sel) {
      var el = $(sel);
      el.addEventListener('pointerdown', down);
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
    $('#mGrab').addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { setSheet(true); e.preventDefault(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { setSheet(false); e.preventDefault(); }
    });
  }
  function bindPageSwipe() {
    var pages = $('#mPages'), lyr = $('#mLyric'), st = null;
    pages.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button, .slider, .mwave, .row')) return;
      st = { x: e.clientX, y: e.clientY, t: Date.now(), top: lyr.scrollTop };
    });
    pages.addEventListener('pointerup', function (e) {
      if (!st) return;
      var dx = e.clientX - st.x, dy = e.clientY - st.y;
      var inLyric = !!e.target.closest('.mlyric');
      /* 歌词区自己可滚：只有在顶部继续下拉时才交还给翻页手势 */
      if (inLyric && !(state.page === 1 && st.top <= 0 && dy > 0)) { st = null; return; }
      if (Math.abs(dy) > 46 && Math.abs(dy) > Math.abs(dx)) {
        setPage(state.page + (dy < 0 ? 1 : -1));
      } else if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) && e.target.closest('.mart')) {
        if (dx < 0) next(false); else prev();
      }
      st = null;
    });
    pages.addEventListener('pointercancel', function () { st = null; });
  }

  /* ---------------------------- 外观弹层 ---------------------------- */
  var look = $('#mLook'), bd = $('#mBackdrop'), lastFocus = null;
  function openLook() {
    /* 弹层与抽屉共用 #mBackdrop，同一时刻只能有一个主人 */
    if (sheet.classList.contains('is-open')) sheetLayer.close();
    lastFocus = document.activeElement;
    look.classList.add('is-open'); bd.classList.add('is-open');
    look.setAttribute('aria-hidden', 'false');
    syncBg();
    $('#mLookClose').focus();
  }
  function closeLook() {
    look.classList.remove('is-open'); bd.classList.remove('is-open');
    look.setAttribute('aria-hidden', 'true');
    syncBg();
    (lastFocus && lastFocus.focus ? lastFocus : $('#mLookOpen')).focus();
  }

  /* ---------------------------- 提示 ---------------------------- */
  function toast(msg, icon) {
    var el = document.createElement('div');
    el.className = 'toast';
    /* 图标名允许带或不带 i- 前缀，与桌面版调用形制兼容 */
    el.innerHTML = '<svg aria-hidden="true"><use href="#i-' + String(icon || 'sparkle').replace(/^i-/, '') +
      '"/></svg><span>' + esc(msg) + '</span>';
    $('#mToastWrap').appendChild(el);
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { el.remove(); }, 260);
    }, 2000);
  }

  /* ---------------------------- 状态栏时钟 ---------------------------- */
  function tickClock() {
    var d = new Date();
    $('#mClock').textContent = d.getHours() + ':' + pad(d.getMinutes());
  }

  /* ---------------------------- 时钟循环 ---------------------------- */
  var lastTick = 0, acc = 0;
  function loop(ts) {
    if (!lastTick) lastTick = ts;
    var dt = Math.min(0.25, (ts - lastTick) / 1000);
    lastTick = ts;
    if (state.playing) {
      var t = track();
      state.time += dt;
      if (state.time >= t.dur) { next(true); }
      else {
        paintWave(false);
        syncLyric(true);
        acc += dt;
        if (acc > 0.25) {
          acc = 0;
          $('#mTimeCur').textContent = mmss(state.time);
          $('#mTimeRem').textContent = '-' + mmss(t.dur - state.time);
          var r = state.time / t.dur;
          $('#mPlay').style.setProperty('--p', r);
          $('#mMiniProg').style.setProperty('--mp', r);
          $('#mWave').setAttribute('aria-valuenow', Math.floor(state.time));
        }
      }
    }
    /* 波浪线的律动逐帧重画 `d`，与桌面端同一套口径 */
    paintWaveRidge(ts / 1000);
    requestAnimationFrame(loop);
  }

  /* ============================ 身份会话 ============================ */
  /* 登录态与外观偏好分键存放。形状与 auth.js 一致：
     { signedIn:boolean, method:'email', methodLabel:string, account:string, ts:number }
     读→浅合并→写回：其它字段原样保留，三端互不覆盖。 */
  var LS_AUTH = 'soforge-music-auth-v1';
  function readLS(key) {
    var raw;
    try { raw = localStorage.getItem(key); } catch (e) { return {}; }
    if (!raw) return {};
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
  }
  var auth = readLS(LS_AUTH);
  function signedIn() { return auth.signedIn === true; }
  function saveAuth(patch) {
    var s = readLS(LS_AUTH);
    Object.keys(patch).forEach(function (k) { s[k] = patch[k]; });
    try { localStorage.setItem(LS_AUTH, JSON.stringify(s)); } catch (e) { /* 隐私模式忽略 */ }
    auth = s;
  }
  /* 账号只留形制不留明文：手机号打码中段，邮箱留首字母与域名。
     写入共享键前就打码，与 app.js / auth.js 存的是同一个形制。 */
  function maskAccount(v) {
    v = String(v || '').trim();
    if (/^1[3-9]\d{9}$/.test(v)) return v.slice(0, 3) + '****' + v.slice(7);
    if (v.indexOf('@') > 0) return v.slice(0, 1) + '***' + v.slice(v.indexOf('@'));
    return v;
  }
  function accountText() {
    return maskAccount(auth.account) || maskAccount(D.user.email);
  }
  /* 短标签用于本机文案；未知 code 时退回会话随行的 methodLabel。 */
  var METHOD_SHORT = { email: '邮箱验证码' };
  var METHOD_LONG = { email: '邮箱验证码登录' };
  function methodText(m) {
    m = m || auth.method;
    return METHOD_SHORT[m] || auth.methodLabel || '邮箱验证码';
  }

  /* ---------------- 读数小工具 ---------------- */
  function natIdx(id) {
    for (var i = 0; i < D.tracks.length; i++) if (D.tracks[i].id === id) return i;
    return -1;
  }
  function likedList() { return D.tracks.filter(function (t) { return state.liked[t.id]; }); }
  function unreadCount() {
    return D.notifications.filter(function (n) {
      return n.unread && state.notif.indexOf(n.id) < 0;
    }).length;
  }
  function dlCount(st) {
    return Object.keys(state.dl).filter(function (k) { return !st || state.dl[k] === st; }).length;
  }
  function planOf(id) {
    return D.plans.filter(function (p) { return p.id === (id || state.plan); })[0] || D.plans[0];
  }
  function qualityOf(id) {
    return D.qualityOptions.filter(function (q) { return q.id === id; })[0] || D.qualityOptions[1];
  }
  function devOn(d) { return state.off.indexOf(d.id) < 0; }
  function announce(msg) { $('#mLive').textContent = msg; }

  /* ============================ 推送式二级页 ============================
     一层一个 .mnav，全部由 #mNav 模板克隆后压进 #mPush。
     下层不重绘：滚动位置与表单状态因此天然保留，返回时不需要快照。 */
  var pushEl = $('#mPush'), navTpl = $('#mNav'), navStack = [], histDepth = 0;
  var sheet = $('#mSheet'), outDialog = $('#mOutDialog'), sheetTrack = null;

  /* 被覆盖的层必须整体退出 Tab 序：用 inert（连带移出无障碍树）。
     逐个 tabindex="-1" 不可靠——列表会被重绘换新节点；aria-hidden 只挡 AT
     不挡键盘。老浏览器忽略 inert 时，aria-hidden 兜住读屏，data-push 的
     pointer-events 规则兜住鼠标。 */
  function setInert(el, on) {
    if (!el) return;
    if (on) { try { el.inert = true; } catch (e) {} el.setAttribute('aria-hidden', 'true'); }
    else { try { el.inert = false; } catch (e) {} el.removeAttribute('aria-hidden'); }
  }
  /* trapped：带焦点陷阱的层（弹层 / 确认框），Esc 由 SM_FORM.layer 自己收
     layerOpen：还包括外观抽屉，只用于判断背景该不该退出 Tab 序 */
  function trapped() {
    return sheet.classList.contains('is-open') || outDialog.classList.contains('is-open');
  }
  function layerOpen() { return trapped() || look.classList.contains('is-open'); }
  function syncBg() {
    var modal = layerOpen(), pushed = navStack.length > 0;
    setInert($('.mscreen'), modal || pushed);
    setInert($('.mtabs'), modal || pushed);
    setInert($('#mMini'), modal);
    setInert($('#mPlayer'), modal);
    setInert(pushEl, modal);
    navStack.forEach(function (r, i) { setInert(r.node, modal || i !== navStack.length - 1); });
  }
  function setPush(on) { appEl.setAttribute('data-push', on ? 'on' : 'off'); syncBg(); }
  /* 满屏层落在状态栏下方：高度实测自 .mstatus，比在 CSS 里硬写安全区更准 */
  function statusH() {
    var st = $('.mstatus');
    if (st && st.offsetHeight) {
      document.documentElement.style.setProperty('--status-h', st.offsetHeight + 'px');
    }
  }
  function decorate() {
    navStack.forEach(function (r, i) {
      if (i === navStack.length - 2) r.node.setAttribute('data-depth', '1');
      else r.node.removeAttribute('data-depth');
    });
    syncBg();
  }
  function skeleton(rows) {
    var out = '<div class="mskel" aria-hidden="true"><div class="mskel__head">' +
      '<span class="skeleton mskel__art"></span><span class="mskel__col">' +
      '<span class="skeleton mskel__line"></span>' +
      '<span class="skeleton mskel__line mskel__line--sm"></span></span></div>';
    for (var i = 0; i < (rows || 4); i++) out += '<span class="skeleton mskel__row"></span>';
    return out + '</div>';
  }
  function dropFrame() {
    var rec = navStack.pop();
    if (!rec) return null;
    if (rec.timer) clearTimeout(rec.timer);
    (rec.timers || []).forEach(clearInterval);
    rec.node.remove();
    return rec;
  }
  /* 壳内返回与系统返回共用一条历史轨道：后退的 state 决定该留几层 */
  function trimHistory(n) {
    if (n <= 0 || histDepth !== navStack.length + n) return;
    histDepth = navStack.length;
    try { history.go(-n); } catch (e) { /* 受限环境只剩壳内返回 */ }
  }
  function focusFrame(rec, force) {
    if (!force && rec.node.contains(document.activeElement)) return;
    var f = rec.node.querySelector('[data-autofocus]');
    (f || rec.node).focus();
  }
  function paint(rec, opts) {
    opts = opts || {};
    var keep = rec.body.scrollTop;
    rec.kick.textContent = rec.def.kick;
    rec.title = typeof rec.def.title === 'function' ? rec.def.title(rec) : rec.def.title;
    rec.h2.textContent = rec.title;
    rec.node.setAttribute('aria-label', rec.title);
    rec.acts.innerHTML = rec.def.acts ? rec.def.acts(rec) : '';
    function fill() {
      rec.timer = 0;
      (rec.timers || []).forEach(clearInterval);
      rec.timers = [];
      rec.body.removeAttribute('aria-busy');
      rec.body.innerHTML = rec.def.body(rec);
      if (rec.def.after) rec.def.after(rec);
      rec.body.scrollTop = keep;
      if (!opts.quiet) focusFrame(rec, opts.refocus);
      if (!opts.quiet) announce(rec.title + ' 已打开');
    }
    if (rec.def.async === false || opts.instant) { fill(); return; }
    rec.body.setAttribute('aria-busy', 'true');
    rec.body.innerHTML = skeleton(rec.def.skel || 4);
    rec.timer = setTimeout(function () {
      if (navStack.indexOf(rec) < 0) return;      /* 骨架期间已被弹掉 */
      fill();
    }, 240);
  }
  function openPage(key, param, src) {
    var def = PAGES[key];
    if (!def) return null;
    var top = navStack[navStack.length - 1];
    if (top && top.key === key && String(top.param || '') === String(param || '')) {
      focusFrame(top, true);                       /* 同一页不重复压栈 */
      return top;
    }
    if (def.auth && !signedIn()) {
      /* 不装作"已登录但空数据"：先送去登录，登录成功后回到原本要去的层 */
      toast('需要先登录：' + def.title, 'lock');
      var l = openPage('login', '', src);
      if (l) l.data.then = { key: key, param: param };
      return l;
    }
    var i;
    for (i = navStack.length - 1; i >= 0; i--) {
      /* 带 id 的表单页只允许一份实例：回到已打开那层，中间的层退掉 */
      if (!def.unique || navStack[i].key !== key) continue;
      var gone = 0;
      while (navStack.length - 1 > i) { dropFrame(); gone++; }
      trimHistory(gone);
      var exist = navStack[navStack.length - 1];
      decorate();
      paint(exist, { refocus: true });
      return exist;
    }
    var node = navTpl.cloneNode(true);
    node.removeAttribute('id');
    node.removeAttribute('hidden');
    node.removeAttribute('data-depth');
    if (!navStack.length) pushEl.hidden = false;
    pushEl.appendChild(node);
    var rec = {
      key: key, param: param, def: def, node: node, data: {}, timers: [], opener: src || null,
      body: $('.mnav__body', node), kick: $('.mnav__kick', node),
      h2: $('.mnav__h', node), acts: $('.mnav__acts', node), timer: 0, title: ''
    };
    navStack.push(rec);
    decorate();                    /* 压栈后再标记上一层，深度读数才对得上 */
    void node.offsetWidth;          /* 先落一帧停在右侧，再滑入 */
    node.classList.add('is-on');
    histDepth = navStack.length;
    try { history.pushState({ mnav: histDepth }, ''); } catch (e) { /* 受限环境 */ }
    setPush(true);
    paint(rec);
    return rec;
  }
  function closePage() {
    if (!navStack.length) return false;
    var rec = dropFrame();
    var top = navStack[navStack.length - 1];
    if (!top) pushEl.hidden = true;
    decorate();
    trimHistory(1);
    /* 焦点优先还给触发压栈的那枚按钮；它可能已随列表重绘消失，则落在揭开的那层 */
    var back = rec.opener;
    if (back && document.contains(back) && (back.offsetWidth || back.offsetHeight)) back.focus();
    else if (top) focusFrame(top, true);
    else { var t = $('#mTab-' + state.tab); if (t) t.focus(); }
    announce((top ? top.title : '已返回上一层') + '，共 ' + navStack.length + ' 层');
    return true;
  }
  function closePages() {
    if (!navStack.length) return;
    var n = navStack.length;
    while (navStack.length) dropFrame();
    pushEl.hidden = true;
    decorate();
    trimHistory(n);
  }
  function recOf(el) {
    for (var i = 0; i < navStack.length; i++) if (navStack[i].node.contains(el)) return navStack[i];
    return null;
  }
  function refresh(key) {
    navStack.forEach(function (r) {
      if (r.key === key) paint(r, { instant: true, quiet: true });
    });
  }
  window.addEventListener('popstate', function (e) {
    var d = (e.state && typeof e.state.mnav === 'number') ? e.state.mnav : 0;
    histDepth = d;
    if (d >= navStack.length) return;             /* 壳内返回自己触发的后退 */
    while (navStack.length > d) dropFrame();
    if (!navStack.length) { pushEl.hidden = true; setPush(false); return; }
    decorate();
    focusFrame(navStack[navStack.length - 1], true);
  });
  /* 提交失败时把焦点送进第一个非法字段（错误文案由 F.setErr 写在字段下方） */
  function focusFirstBad(root) {
    var bad = root.querySelector('.field.is-invalid input, .field.is-invalid select, .field.is-invalid .otp__cell');
    if (bad) { bad.focus(); return true; }
    return false;
  }

  /* ============================ 二级页名册 ============================ */
  var PAGES = {};

  /* ---------- 登录：邮箱验证码，壳内推送而非整页跳转 ---------- */
  function otpCells() {
    var out = '';
    for (var i = 0; i < 6; i++) {
      out += '<input class="otp__cell" type="text" inputmode="numeric" maxlength="1" placeholder="·"' +
        ' autocomplete="' + (i ? 'off' : 'one-time-code') + '" aria-label="验证码第 ' + (i + 1) + ' 位">';
    }
    return out;
  }
  function termsRow() {
    return '<div class="field" data-field="ml-terms">' +
      '<label class="check check--hit"><input type="checkbox" data-lterms>' +
      '<span>已阅读并同意<a class="mlink" href="#" data-ph="《服务条款》">《服务条款》</a>与' +
      '<a class="mlink" href="#" data-ph="《隐私政策》">《隐私政策》</a>，' +
      '同意将播放队列、收藏与歌单同步到我的账号。</span></label>' +
      '<p class="field__err"><svg aria-hidden="true"><use href="#i-alert"/></svg><span></span></p></div>';
  }
  PAGES.login = {
    kick: 'ACCOUNT · 账号', title: '登录 Soforge Music', async: false, unique: true,
    body: function () {
      return '<div class="banner banner--danger" data-el="reject" role="alert" hidden>' +
        '<svg aria-hidden="true"><use href="#i-alert"/></svg>' +
        '<span class="banner__body"><span class="banner__title">验证码不正确或已过期</span><br>' +
        '请检查邮箱里的 6 位验证码，或重新获取后再试（设计稿走查样本：000000）。</span>' +
        '<span class="banner__act"><button class="btn btn--sm btn--ghost" type="button" ' +
        'data-act="login-retry">重试</button></span></div>' +
        '<form class="mform" data-lform="email" novalidate>' +
        fld({ id: 'ml-email', label: '邮箱', ico: 'mail', type: 'email', ac: 'email', auto: true,
          ph: 'you@soforge.dev', attrs: 'inputmode="email"',
          hint: '验证码 5 分钟内有效；首次登录自动创建账号。' }) +
        '<div class="field" data-field="ml-code">' +
        '<div class="field__row"><span class="field__label">验证码<span class="field__req" aria-hidden="true">*</span></span>' +
        '<button class="field__tool" type="button" data-act="sendcode" id="ml-send">获取验证码</button></div>' +
        '<div class="otp otp--sm" id="ml-otp">' + otpCells() + '</div>' +
        '<p class="field__err" id="ml-code-e"><svg aria-hidden="true"><use href="#i-alert"/></svg><span></span></p>' +
        '<p class="field__hint" id="ml-code-h">6 位数字，5 分钟内有效；错误或过期时需重新获取。</p></div>' +
        termsRow() +
        '<button class="btn btn--primary btn--block btn--lg" type="submit">登录并同步队列</button>' +
        '</form>' +
        '<p class="mnote">首次登录会自动创建账号，无需单独注册。</p>';
    },
    after: function (rec) {
      /* 六格验证码只在首次渲染时接管，重绘后节点是新的所以要跟着 rec 存引用 */
      var box = $('#ml-otp', rec.node);
      if (box && F && F.otp) {
        rec.data.otp = F.otp(box, {
          onComplete: function () {
            var f = $('form[data-lform="email"]', rec.node);
            var em = $('#ml-email', rec.node), terms = $('[data-lterms]', rec.node);
            if (f && !rec.data.busy && !signedIn() && F.rules.email(em.value.trim()) === '' &&
              terms && terms.checked) submitLogin(rec, f);
          }
        });
      }
      if (rec.data.sendUntil && rec.data.sendUntil > Date.now() && $('#ml-send', rec.node)) {
        var left = Math.max(1, Math.ceil((rec.data.sendUntil - Date.now()) / 1000));
        F.countdown($('#ml-send', rec.node), left, function () { rec.data.sendUntil = 0; });
      }
    }
  };
  function loginReject(rec, msg) {
    var el = rec.node.querySelector('[data-el="reject"]');
    if (!el) return;
    el.hidden = !msg;
    if (msg) {
      el.querySelector('.banner__title').textContent = msg;
      el.scrollIntoView({ block: 'nearest' });
    }
  }
  function signIn(method, account, rec) {
    saveAuth({ signedIn: true, method: method, methodLabel: METHOD_LONG[method] || '邮箱验证码登录',
      account: maskAccount(account), ts: Date.now() });
    closePages();
    applyAuth();
    setTab('me');
    if (!state.sheet) setSheet(false);
    toast('已登录 · ' + methodText(method) + ' · ' + accountText(), 'check');
    announce('已登录，我的页面已就绪');
  }
  function signOut() {
    /* 与桌面端 setSignedIn 同规：退出要把方式与账号一并抹掉，不保留上次会话残影 */
    saveAuth({ signedIn: false, method: '', methodLabel: '', account: '', ts: Date.now() });
    closePages();
    applyAuth();
    toast('已退出登录 · 本机队列与外观偏好保留', 'logout');
    $('#mTab-me').focus();
  }

  /* ---------- 搜索：空态给热搜与历史，无结果给可点的建议词 ---------- */
  PAGES.search = {
    kick: 'SEARCH · 搜索', title: '搜索', async: false, unique: true,
    body: function () {
      return '<div class="msearch"><div class="field-wrap field-wrap--ico field-wrap--tool">' +
        '<svg class="field__ico" aria-hidden="true"><use href="#i-search"/></svg>' +
        '<input class="field__input" id="ms-q" type="search" inputmode="search" autocomplete="off"' +
        ' placeholder="曲目 / 歌手 / 专辑 / 歌单 / 歌词" aria-label="搜索关键词"' +
        ' aria-describedby="ms-sum" data-q data-autofocus value="' + esc(state.query) + '">' +
        '<button class="msearch__clear" type="button" data-act="qclear" aria-label="清空关键词"' +
        (state.query ? '' : ' hidden') + '><svg aria-hidden="true"><use href="#i-close"/></svg></button>' +
        '</div></div>' +
        '<div class="tabs" role="tablist" aria-label="搜索分类">' + D.searchTabs.map(function (t, i) {
          return '<button class="tabs__btn" type="button" role="tab" data-stab="' + i + '"' +
            ' aria-controls="ms-out" aria-selected="' + (i === state.searchTab) + '"' +
            (i === state.searchTab ? '' : ' tabindex="-1"') + '>' + esc(t) + '</button>';
        }).join('') + '</div>' +
        '<p class="spec-line" id="ms-sum" role="status"></p>' +
        '<div id="ms-out" class="msearch__hits" role="tabpanel"></div>';
    },
    after: function (rec) { paintSearch(rec); }
  };
  function searchHits(q) {
    var k = q.trim().toLowerCase();
    var out = { tracks: [], artists: [], albums: [], playlists: [], lyrics: [] };
    if (!k) return out;
    out.tracks = D.tracks.filter(function (t) {
      return (t.title + ' ' + t.artist + ' ' + albumOf(t).name).toLowerCase().indexOf(k) >= 0;
    });
    Object.keys(D.artists).forEach(function (n) {
      if (n.toLowerCase().indexOf(k) >= 0) out.artists.push({ name: n, a: D.artists[n] });
    });
    Object.keys(D.albums).forEach(function (id) {
      var a = D.albums[id];
      if ((a.name + ' ' + a.artist).toLowerCase().indexOf(k) >= 0) out.albums.push(a);
    });
    out.playlists = D.playlists.filter(function (p) {
      return (p.name + ' ' + p.desc + ' ' + p.tags.join(' ')).toLowerCase().indexOf(k) >= 0;
    });
    D.tracks.forEach(function (t) {
      t.lyrics.forEach(function (l) {
        if (l.text.toLowerCase().indexOf(k) >= 0) out.lyrics.push({ t: t, l: l });
      });
    });
    return out;
  }
  function paintSearch(rec) {
    var out = rec.node.querySelector('#ms-out'), sum = rec.node.querySelector('#ms-sum');
    if (!out) return;
    $$('[data-stab]', rec.node).forEach(function (b) {
      var on = +b.dataset.stab === state.searchTab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    var q = state.query.trim(), h = searchHits(q);
    if (!q) {
      sum.innerHTML = '<span>热搜与历史</span>';
      out.innerHTML =
        '<p class="cells__head">热门搜索</p><div class="mhot">' + D.hotSearches.map(function (w, i) {
          return '<button class="mhot__item" type="button" data-act="hot" data-param="' + esc(w) + '">' +
            '<span class="mhot__rank mono">' + (i + 1) + '</span><span>' + esc(w) + '</span>' +
            (i < 3 ? '<span class="badge badge--accent">热</span>' : '') + '</button>';
        }).join('') + '</div>' +
        (state.history.length
          ? '<p class="cells__head">搜索历史</p><div class="mhot">' + state.history.map(function (w) {
            return '<button class="mhot__item" type="button" data-act="hot" data-param="' + esc(w) + '">' +
              '<span class="mhot__rank"><svg aria-hidden="true"><use href="#i-history"/></svg></span>' +
              '<span>' + esc(w) + '</span></button>';
          }).join('') + '</div>' +
          '<button class="btn btn--quiet btn--block" type="button" data-act="clearhist">清空历史</button>'
          : emptyBox('history', '没有搜索历史', '点一条热搜，或直接敲关键词。')) +
        '<p class="mnote">热搜名册来自 SM_DATA.hotSearches；历史落 ' + LS + '，与外观偏好同键。</p>';
      return;
    }
    var tab = D.searchTabs[state.searchTab];
    var total = h.tracks.length + h.artists.length + h.albums.length + h.playlists.length + h.lyrics.length;
    sum.innerHTML = '<span>“' + esc(q) + '”</span><span class="sep">/</span><span>' + tab +
      '命中</span><span class="sep">/</span><span class="mono">' + total + '</span>';
    var body = '';
    if (state.searchTab === 0) {
      body = h.tracks.length ? rowsHTML(h.tracks)
        : noResult(q, ['万妖图录', '夜行高速', 'OPAL']);
    } else if (state.searchTab === 1) {
      body = h.artists.length ? '<div class="cells">' + h.artists.map(function (x) {
        return '<button class="cell" type="button" data-act="byartist" data-param="' + esc(x.name) + '">' +
          '<span class="cell__ico cell__ico--hue" style="--h:' + x.a.hue + '">' + esc(x.name.slice(0, 1)) + '</span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(x.name) +
          (x.a.verified ? ' <span class="badge badge--accent">认证</span>' : '') + '</span>' +
          '<span class="cell__d">' + esc(x.a.bio) + '</span></span>' +
          '<span class="cell__end"><span class="cell__val">' + esc(x.a.fans) + ' 粉丝</span>' +
          '<svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg></span></button>';
      }).join('') + '</div>' : noResult(q, ['姜月初', '陈屿']);
    } else if (state.searchTab === 2) {
      body = h.albums.length ? '<div class="mgrid">' + h.albums.map(function (a) {
        return '<button class="mpcard" type="button" data-album="' + a.id + '">' +
          '<span class="mpcard__art"><img src="' + a.art + '" alt="" loading="lazy">' +
          '<span class="mpcard__go"><svg aria-hidden="true"><use href="#i-play"/></svg></span></span>' +
          '<span class="mpcard__n">' + esc(a.name) + '</span>' +
          '<span class="mpcard__m">' + a.artist + ' · ' + a.year + '</span></button>';
      }).join('') + '</div>' : noResult(q, ['万妖图录', '液态深渊']);
    } else if (state.searchTab === 3) {
      body = h.playlists.length ? '<div class="cells">' + h.playlists.map(function (p) {
        return '<button class="cell" type="button" data-pl="' + p.id + '">' +
          '<span class="cell__ico cell__ico--art"><img src="' + p.art + '" alt=""></span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(p.name) + '</span>' +
          '<span class="cell__d">' + p.count + ' 首 · ' + esc(p.owner) + '</span></span>' +
          '<span class="cell__end"><svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg></span></button>';
      }).join('') + '</div>' : noResult(q, ['通勤 · 夜色', '无损 · 国风']);
    } else {
      body = h.lyrics.length ? '<div class="cells">' + h.lyrics.map(function (x) {
        return '<button class="cell" type="button" data-act="lyrhit" data-param="' + x.t.id + ':' + x.l.t + '">' +
          '<span class="cell__ico"><svg aria-hidden="true"><use href="#i-lyrics"/></svg></span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(x.l.text) + '</span>' +
          '<span class="cell__d">' + esc(x.t.title) + ' · ' + esc(x.t.artist) + ' · ' + mmss(x.l.t) + '</span></span>' +
          '<span class="cell__end"><svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg></span></button>';
      }).join('') + '</div>' : noResult(q, ['一面', '山']);
    }
    out.innerHTML = body;
  }
  function noResult(q, suggest) {
    return emptyBox('search', '没有匹配结果', '换个说法，或从下面的词试试：',
      '<div class="mdet__tags">' + suggest.map(function (w) {
        return '<button class="chip" type="button" data-act="hot" data-param="' + esc(w) + '">' + esc(w) + '</button>';
      }).join('') + '</div>');
  }

  /* ---------- 表单字段生成（与 auth.html 同形制） ---------- */
  function fld(o) {
    return '<div class="field" data-field="' + o.id + '">' +
      '<label class="field__label" for="' + o.id + '">' + esc(o.label) +
      '<span class="field__req" aria-hidden="true">*</span></label>' +
      '<div class="field-wrap' + (o.ico ? ' field-wrap--ico' : '') + (o.tool ? ' field-wrap--tool' : '') + '">' +
      (o.ico ? '<svg class="field__ico" aria-hidden="true"><use href="#i-' + o.ico + '"/></svg>' : '') +
      '<input class="field__input" id="' + o.id + '" type="' + (o.type || 'text') + '"' +
      ' placeholder="' + esc(o.ph || '') + '" autocomplete="' + (o.ac || 'off') + '"' +
      (o.auto ? ' data-autofocus' : '') + ' aria-describedby="' + o.id + '-e ' + o.id + '-h"' +
      ' ' + (o.attrs || '') + '>' + (o.tool || '') + '</div>' +
      '<p class="field__err" id="' + o.id + '-e"><svg aria-hidden="true"><use href="#i-alert"/></svg><span></span></p>' +
      '<p class="field__hint" id="' + o.id + '-h">' + esc(o.hint || '') + '</p></div>';
  }
  /* 单元格：无跳转与动作时渲染成只读行，不留一枚点了没反应的按钮 */
  function cellHTML(c) {
    var interactive = !!(c.nav || c.act || c.href);
    var third = (c.val || c.badge)
      ? '<span class="cell__val">' + (c.badge ? '<span class="badge badge--count">' + c.badge + '</span>' : esc(c.val)) + '</span>'
      : '';
    var inner = '<span class="cell__ico' + (c.tone ? ' is-' + c.tone : '') + (c.art ? ' cell__ico--art' : '') + '">' +
      (c.art ? '<img src="' + c.art + '" alt="">' : '<svg aria-hidden="true"><use href="#i-' + c.ico + '"/></svg>') +
      '</span><span class="cell__main"><span class="cell__t">' + esc(c.t) + '</span>' +
      (c.d ? '<span class="cell__d">' + esc(c.d) + '</span>' : '') + '</span>' +
      '<span class="cell__end">' + (c.dot ? '<span class="mdot" aria-hidden="true"></span>' : '') + third +
      (interactive ? '<svg class="cell__chev" aria-hidden="true"><use href="#i-chevron-right"/></svg>' : '') +
      '</span>';
    var cls = 'cell' + (c.danger ? ' cell--danger' : '');
    if (!interactive) return '<div class="' + cls + '">' + inner + '</div>';
    return '<' + (c.href ? 'a' : 'button') + ' class="' + cls + '" ' +
      (c.href ? 'href="' + c.href + '" ' : 'type="button" ') +
      (c.nav ? 'data-nav="' + c.nav + '" ' : '') +
      (c.act ? 'data-act="' + c.act + '" ' : '') +
      (c.param ? 'data-param="' + c.param + '" ' : '') +
      'aria-label="' + esc(c.t + (c.d ? '，' + c.d : '') + (c.val ? '，' + c.val : '')) + '">' +
      inner + '</' + (c.href ? 'a' : 'button') + '>';
  }
  function groupsHTML(gs) {
    return gs.map(function (g) {
      return (g.head ? '<p class="cells__head">' + esc(g.head) + '</p>' : '') +
        '<div class="cells">' + g.items.map(cellHTML).join('') + '</div>';
    }).join('');
  }
  function switchHTML(o) {
    return '<button class="switch" type="button" role="switch" aria-checked="' + !!o.on + '" ' +
      'data-set="' + o.set + '"><span class="switch__label">' + esc(o.t) +
      (o.d ? '<span class="cell__d">' + esc(o.d) + '</span>' : '') + '</span>' +
      '<span class="switch__track" aria-hidden="true"><i></i></span></button>';
  }
  function listHead(o) {
    return '<div class="mdet"><span class="mdet__art' + (o.ico ? ' mdet__art--ico' : '') + '">' +
      (o.art ? '<img src="' + o.art + '" alt="">'
        : '<svg aria-hidden="true"><use href="#i-' + o.ico + '"/></svg>') + '</span>' +
      '<div class="mdet__body"><h3 class="mdet__t">' + esc(o.t) + '</h3>' +
      '<p class="mdet__o">' + o.o + '</p>' +
      (o.d ? '<p class="mdet__d">' + esc(o.d) + '</p>' : '') +
      (o.tags ? '<p class="mdet__tags">' + o.tags.map(function (x) {
        return '<span class="chip">' + esc(x) + '</span>';
      }).join('') + '</p>' : '') +
      '<p class="mdet__spec spec-line">' + o.spec + '</p>' +
      (o.act ? '<div class="mdet__act">' + o.act + '</div>' : '') + '</div></div>';
  }
  function rowsHTML(list, from) {
    return '<div class="mlist">' + list.map(function (t, i) {
      return rowHTML(t, (from || 0) + i, false);
    }).join('') + '</div>';
  }
  function emptyBox(icon, line, sub, btn) {
    return '<div class="empty"><svg aria-hidden="true"><use href="#i-' + icon + '"/></svg>' +
      '<p>' + esc(line) + '</p>' + (sub ? '<p class="mnote">' + esc(sub) + '</p>' : '') + (btn || '') + '</div>';
  }
  function btnHTML(o) {
    return '<button class="btn ' + (o.cls || 'btn--ghost') + '" type="button" data-act="' + o.act + '"' +
      (o.param ? ' data-param="' + o.param + '"' : '') + '>' +
      '<svg aria-hidden="true"><use href="#i-' + o.ico + '"/></svg><span>' + esc(o.t) + '</span></button>';
  }
  function playAll(label, act, param) {
    return btnHTML({ cls: 'btn--primary', act: act, ico: 'play', t: label, param: param });
  }

  /* ---------- 歌单 / 专辑详情 ---------- */
  PAGES.pl = {
    kick: 'PLAYLIST · 歌单', skel: 5,
    acts: function (rec) {
      var on = !!subbed[rec.param];
      return '<button class="icon-btn" type="button" data-act="plsub" data-param="' + rec.param + '" ' +
        'aria-pressed="' + on + '" aria-label="' + (on ? '取消收藏歌单' : '收藏歌单') + '">' +
        '<svg aria-hidden="true"><use href="#i-' + (on ? 'heart-fill' : 'heart') + '"/></svg></button>';
    },
    title: function (rec) { return plOf(rec.param).name; },
    body: function (rec) {
      var p = plOf(rec.param), list = p.ids.map(trackById).filter(Boolean);
      return listHead({
        art: p.art, t: p.name,
        o: esc(p.owner) + (p.mine ? ' · 自建' : ' · 来自编辑部') + ' · ' + esc(auth.account ? accountText() : D.user.handle) + ' 收藏',
        d: p.desc, tags: p.tags,
        spec: '<span>' + p.count + ' 首</span><span class="sep">/</span><span>播放 ' + esc(p.plays) +
          '</span><span class="sep">/</span><span>收藏 ' + esc(p.subs) + '</span><span class="sep">/</span>' +
          '<span>' + esc(qualityOf(state.quality).name) + '</span>',
        act: playAll('播放全部', 'plplay', p.id) +
          btnHTML({ act: 'plenq', ico: 'queue', t: '加入队列', param: p.id })
      }) + (list.length ? rowsHTML(list)
        : emptyBox('inbox', '歌单还是空的', '从乐库或搜索结果里添加曲目后即可播放。'));
    }
  };
  function plOf(id) {
    return D.playlists.filter(function (p) { return p.id === id; })[0] ||
      { id: id, name: '未知歌单', owner: '—', desc: '', tags: [], count: 0, plays: '0', subs: '0', ids: [], art: 'assets/art/cover-ink.png' };
  }
  PAGES.album = {
    kick: 'ALBUM · 专辑', skel: 5,
    title: function (rec) { return (D.albums[rec.param] || { name: '专辑' }).name; },
    body: function (rec) {
      var a = D.albums[rec.param];
      if (!a) return emptyBox('disc', '专辑不存在', '链接可能来自旧版本名册。');
      var list = D.tracks.filter(function (t) { return t.album === rec.param; });
      var ar = D.artists[a.artist] || {};
      var hi = Math.max.apply(null, list.map(function (t) { return t.spec.bits; }));
      var dur = list.reduce(function (s, t) { return s + t.dur; }, 0);
      return listHead({
        art: a.art, t: a.name,
        o: esc(a.artist) + (ar.verified ? ' · 已认证' : '') + ' · ' + a.year + ' 年发行',
        d: ar.bio, tags: [a.year + ' 发行', hi + 'bit 上限'],
        spec: '<span>' + list.length + ' 首 / ' + mmss(dur) + '</span><span class="sep">/</span>' +
          '<span>' + hi + 'bit 母带</span><span class="sep">/</span><span>粉丝 ' + esc(ar.fans || '—') + '</span>',
        act: playAll('播放全专', 'albumplay', a.id) +
          btnHTML({ act: 'albumdl', ico: 'download', t: '下载全专', param: a.id }) +
          btnHTML({ act: 'albumlike', ico: 'heart', t: '收藏专辑', param: a.id })
      }) + rowsHTML(list) +
        '<p class="mnote">曲目按母带版本排序。实际取流音质随「设置 → 播放音质」，当前 ' +
        esc(qualityOf(state.quality).name) + '（' + esc(qualityOf(state.quality).note) + '）。</p>';
    }
  };

  /* ---------- 收藏 / 历史 / 我的歌单 ---------- */
  PAGES.liked = {
    kick: 'COLLECTION · 收藏', title: '我喜欢的', auth: true, reauth: true, skel: 4,
    body: function () {
      var list = likedList();
      return listHead({
        ico: 'heart-fill', t: '我喜欢的', o: '与账号同步 · ' + esc(accountText()),
        spec: '<span>本机 ' + list.length + ' 首</span><span class="sep">/</span>' +
          '<span>云端 ' + D.user.stats.liked + ' 首</span>',
        act: playAll('播放全部', 'likedplay')
      }) + (list.length ? rowsHTML(list)
        : emptyBox('heart', '还没有收藏曲目', '在播放面板点心形，或从曲目行右侧「更多」里收藏。',
          '<button class="btn btn--primary" type="button" data-nav="search">去搜索曲目</button>'));
    }
  };
  PAGES.recent = {
    kick: 'HISTORY · 历史', title: '最近播放', auth: true, reauth: true, skel: 4,
    body: function () {
      var list = state.recent.map(trackById).filter(Boolean);
      return listHead({
        ico: 'history', t: '最近播放', o: '本机保留 ' + list.length + ' 条 · 云端可回溯 30 天',
        act: list.length ? btnHTML({ cls: 'btn--danger-quiet', act: 'clearrecent', ico: 'trash', t: '清空记录' }) : ''
      }) + (list.length ? rowsHTML(list)
        : emptyBox('history', '还没有播放记录', '随便放一首，这里就会开始积累。'));
    }
  };
  PAGES.mypl = {
    kick: 'LIBRARY · 歌单', title: '我的歌单', auth: true, reauth: true, skel: 3,
    body: function () {
      var mine = D.playlists.filter(function (p) { return p.mine; });
      var subs = D.playlists.filter(function (p) { return !p.mine; });
      function card(p) {
        return cellHTML({ art: p.art, t: p.name, d: p.count + ' 首 · ' + p.owner, nav: 'pl:' + p.id });
      }
      return '<p class="cells__head">自建（' + mine.length + '）</p><div class="cells">' +
        mine.map(card).join('') + '</div>' +
        '<p class="cells__head">订阅（' + subs.length + '）</p><div class="cells">' +
        subs.map(card).join('') + '</div>' +
        btnHTML({ cls: 'btn--ghost btn--block', act: 'newpl', ico: 'plus', t: '新建歌单' });
    }
  };

  /* ---------- 通知中心 ---------- */
  PAGES.notif = {
    kick: 'INBOX · 通知', title: '通知中心', auth: true, skel: 4,
    acts: function () {
      return '<button class="btn btn--sm btn--quiet" type="button" data-act="readall"' +
        (unreadCount() ? '' : ' disabled') + '>全部已读</button>';
    },
    body: function (rec) {
      var n = unreadCount();
      var list = rec.data.only ? D.notifications.filter(function (x) {
        return x.unread && state.notif.indexOf(x.id) < 0;
      }) : D.notifications;
      return listHead({
        ico: 'inbox', t: '通知中心', o: (n ? n + ' 条未读' : '全部已读') + ' · 推送与免打扰时段在系统层',
        act: btnHTML({ cls: 'btn--quiet', act: 'notiffilter', ico: 'list', t: rec.data.only ? '看全部' : '只看未读' })
      }) + (list.length ? '<div class="cells">' + list.map(function (x) {
        var read = state.notif.indexOf(x.id) >= 0 || !x.unread;
        return cellHTML({
          ico: x.icon, tone: x.tone, t: x.title, d: x.when + (x.action ? ' · ' + x.action : ''),
          act: 'notify', param: x.id, dot: !read
        });
      }).join('') + '</div>' : emptyBox('check',
        rec.data.only ? '没有未读通知' : '还没有通知', '会员到期、下载完成与异地登录都会写到这里。')) +
        '<p class="mnote">已读状态写进 ' + LS + ' 的 notif 数组，与外观偏好同键不同字段。</p>';
    }
  };

  /* ---------- 下载管理：真进度 + 失败重试 ---------- */
  PAGES.dl = {
    kick: 'OFFLINE · 下载', title: '下载管理', auth: true, reauth: true, skel: 4,
    body: function (rec) {
      var ids = Object.keys(state.dl);
      var list = ids.map(function (id) { return { t: trackById(id), st: state.dl[id] }; })
        .filter(function (x) { return x.t; });
      var failed = list.filter(function (x) { return x.st === 'fail'; });
      var size = list.filter(function (x) { return x.st === 'done'; })
        .reduce(function (s, x) { return s + Math.round(x.t.dur * 3.1 / 60 * 10) / 10; }, 0);
      var txt = { busy: '下载中', done: '已就绪', fail: '已中断' };
      function row(x) {
        var t = x.t, st = x.st;
        return '<div class="cell"><span class="cell__ico' + (st === 'fail' ? ' is-danger' : st === 'done' ? ' is-ok' : '') +
          '"><svg aria-hidden="true"><use href="#i-' +
          (st === 'fail' ? 'alert' : st === 'done' ? 'check' : 'download') + '"/></svg></span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(t.title) + '</span>' +
          '<span class="cell__d">' + esc(t.artist) + ' · ' + t.spec.codec + ' ' + t.spec.bits + 'bit · ' +
          Math.round(t.dur * 3.1 / 60 * 10) / 10 + ' GB · ' + mmss(t.dur) + '</span>' +
          (st === 'busy' ? '<span class="meter mprog" role="progressbar" aria-label="' + esc(t.title) +
            ' 下载进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + (rec.data['p_' + t.id] || 34) +
            '"><i class="meter__fill" style="width:' + (rec.data['p_' + t.id] || 34) + '%"></i></span>' : '') +
          '</span><span class="cell__end"><span class="cell__val">' + txt[st] + '</span>' +
          (st === 'fail' ? '<button class="btn btn--sm btn--ghost" type="button" data-act="dlretry" data-param="' +
            t.id + '">重试</button>' : '') +
          (st === 'done' ? '<button class="icon-btn icon-btn--sm" type="button" data-act="dlplay" data-param="' +
            t.id + '" aria-label="离线播放 ' + esc(t.title) + '"><svg aria-hidden="true">' +
            '<use href="#i-play"/></svg></button>' : '') +
          '</span></div>';
      }
      return (failed.length
        ? '<div class="banner banner--danger" role="alert"><svg aria-hidden="true"><use href="#i-wifi"/></svg>' +
          '<span class="banner__body"><span class="banner__title">' + failed.length + ' 项下载中断</span><br>' +
          '移动网络下母带会被网关掐断。重试按当前音质方案续传。</span>' +
          '<span class="banner__act"><button class="btn btn--sm btn--ghost" type="button" ' +
          'data-act="dlretryall">全部重试</button></span></div>'
        : '') +
        '<p class="spec-line"><span>' + list.length + ' 项</span><span class="sep">/</span>' +
        '<span>' + size.toFixed(1) + ' GB</span><span class="sep">/</span><span>存于本机</span>' +
        '<span class="sep">/</span><span>' + esc(qualityOf(state.quality).name) + '</span></p>' +
        (list.length ? '<div class="cells">' + list.map(row).join('') + '</div>'
          : emptyBox('folder', '离线清单是空的', '会员可缓存整张专辑，断网也能放无损。',
            '<button class="btn btn--primary" type="button" data-nav="search">去挑要下载的歌</button>'));
    },
    after: function (rec) {
      /* 骨架到内容之间可能有新的 busy 项落地，这里只做一次收尾演示 */
      Object.keys(state.dl).forEach(function (id) {
        if (state.dl[id] !== 'busy') return;
        var step = rec.data['p_' + id] || 34;
        var iv = setInterval(function () {
          if (navStack.indexOf(rec) < 0) { clearInterval(iv); return; }
          step += 22;
          if (step >= 100) { clearInterval(iv); finishDL(id, true); return; }
          rec.data['p_' + id] = step;
          var m = rec.body.querySelector('.mprog .meter__fill');
          var bar = rec.body.querySelector('.mprog');
          if (m) m.style.width = step + '%';
          if (bar) bar.setAttribute('aria-valuenow', step);
        }, 420);
        rec.timers = (rec.timers || []).concat([iv]);
      });
    }
  };
  function finishDL(id, ok) {
    if (!state.dl[id]) return;
    state.dl[id] = ok ? 'done' : 'fail';
    save();
    refresh('dl');
    renderMe();
    if (sheetTrack === id) paintSheet();
    toast(ok ? '下载完成 · ' + trackById(id).title + ' 已可离线播放' : '下载失败 · 网络中断',
      ok ? 'check' : 'alert');
  }
  function startDownload(id) {
    if (!signedIn()) { toast('下载需要登录：无损只对会员开放', 'lock'); openPage('login', '', null); return; }
    if (state.dl[id] === 'done') { toast('这一项已在离线清单里', 'check'); return; }
    if (state.dl[id] === 'busy') { toast('这一项正在下载', 'download'); return; }
    state.dl[id] = 'busy';
    save(); refresh('dl'); renderMe();
    toast('开始下载 · ' + trackById(id).title + ' · ' + qualityOf(state.quality).name, 'download');
    setTimeout(function () { finishDL(id, true); }, 1500);
  }

  /* ---------- 设备管理 ---------- */
  PAGES.devices = {
    kick: 'SESSIONS · 设备', title: '设备管理', auth: true, reauth: true, skel: 3,
    body: function () {
      var live = D.devices.filter(devOn).length;
      var cap = state.plan === 'hifi' ? 5 : 3;
      function row(d) {
        var on = devOn(d);
        return '<div class="cell"><span class="cell__ico' + (d.risk && on ? ' is-warn' : '') + '">' +
          '<svg aria-hidden="true"><use href="#i-' + d.icon + '"/></svg></span>' +
          '<span class="cell__main"><span class="cell__t">' + esc(d.name) +
          (d.current ? ' <span class="badge badge--ok">本机</span>' : '') +
          (d.risk && on ? ' <span class="badge badge--warn">异地登录</span>' : '') +
          (!on ? ' <span class="badge">已下线</span>' : '') + '</span>' +
          '<span class="cell__d">' + esc(d.place) + ' · ' + (on ? esc(d.last) : '会话令牌已撤销') + '</span></span>' +
          '<span class="cell__end">' + (on && !d.current
            ? '<button class="btn btn--sm btn--danger-quiet" type="button" data-act="devoff" data-param="' +
              d.id + '">退出登录</button>'
            : (!on ? '<button class="btn btn--sm btn--ghost" type="button" data-act="devon" data-param="' +
              d.id + '">重新信任</button>' : '<span class="cell__val">保持</span>')) + '</span></div>';
      }
      return (live > cap
        ? '<div class="banner banner--warn" role="status"><svg aria-hidden="true"><use href="#i-shield"/></svg>' +
          '<span class="banner__body"><span class="banner__title">登录设备超出方案上限</span><br>' +
          esc(planOf().name) + ' 允许 ' + cap + ' 台，现在 ' + live + ' 台在线。' +
          '退出多余设备或升级母带（5 台）。</span></div>'
        : '') +
        '<p class="spec-line"><span>' + live + ' / ' + cap + ' 台在线</span><span class="sep">/</span>' +
        '<span>会话账号 ' + esc(accountText()) + '</span></p>' +
        '<div class="cells">' + D.devices.map(row).join('') + '</div>' +
        btnHTML({ cls: 'btn--danger-quiet btn--block', act: 'devalloff', ico: 'logout', t: '退出其他所有设备' });
    }
  };

  /* ---------- 账号安全 ---------- */
  PAGES.security = {
    kick: 'SECURITY · 安全', title: '账号安全', auth: true, reauth: true, async: false,
    body: function () {
      return groupsHTML([
        { head: '登录方式', items: [
          { ico: 'mail', t: '邮箱验证码登录', d: accountText() + ' · 6 位验证码 5 分钟内有效', val: '可用' }
        ] },
        { head: '身份', items: [
          { ico: 'verified', t: '邮箱', d: D.user.email, val: '已验证' },
          { ico: 'verified', t: '创作者认证', d: D.user.levelName, val: 'Lv.' + D.user.level }
        ] },
        { head: '会话保护', items: [
          { ico: 'monitor', t: '设备管理', d: '在线设备与异地提醒', nav: 'devices' },
          { ico: 'bell', t: '新设备登录提醒', d: '写入通知中心', nav: 'notif' }
        ] }
      ]) +
        '<p class="cells__head">危险操作（单独成组）</p><div class="cells">' +
        cellHTML({ ico: 'logout', t: '退出其他所有设备', d: '本机保持登录', act: 'devalloff', danger: true }) +
        cellHTML({ ico: 'ban', t: '退出登录', d: '本机队列与外观偏好保留', act: 'signout', danger: true }) +
        cellHTML({ ico: 'trash', t: '注销账号', d: '需邮件确认，本稿不实现删除', act: 'cancel-acct', danger: true }) +
        '</div>' +
        '<p class="mnote">登录态与「我的」共用 ' + LS_AUTH + '：读出→浅合并→写回，' +
        '其它字段原样保留。退出会清空登录方式与账号，本机队列与偏好保留。</p>';
    }
  };

  /* ---------- 设置：只操既有轴，不新造开关 ---------- */
  function pickHTML(o) {
    return '<div class="cell"><span class="cell__ico"><svg aria-hidden="true">' +
      '<use href="#i-' + o.ico + '"/></svg></span>' +
      '<span class="cell__main"><span class="cell__t">' + esc(o.t) + '</span>' +
      '<span class="cell__d">' + esc(o.d) + '</span></span>' +
      '<span class="select__wrap mcell__pick"><select class="select" data-set="' + o.set + '" aria-label="' +
      esc(o.t) + '">' + o.opts.map(function (x) {
        return '<option value="' + x[0] + '"' + (x[0] === o.val ? ' selected' : '') + '>' + esc(x[1]) + '</option>';
      }).join('') + '</select><svg aria-hidden="true"><use href="#i-chevron-down"/></svg></span></div>';
  }
  var DENSITY = [['compact', '紧凑'], ['normal', '标准'], ['roomy', '宽松']];
  var LYMODE = [['karaoke', '逐字'], ['line', '逐行'], ['static', '静态']];
  var WAVEMODE = [['bars', '竖条'], ['line', '波浪线']];
  var BLUR = [['0', '关'], ['32', '柔和'], ['64', '浓郁'], ['96', '极致']];
  PAGES.settings = {
    kick: 'SETTINGS · 设置', title: '设置', unique: true, async: false, reauth: true,
    body: function () {
      var q = qualityOf(state.quality);
      var accName = (D.accents.filter(function (a) { return a.id === state.accent; })[0] || {}).name || '';
      var thName = (D.themes.filter(function (t) { return t.id === state.theme; })[0] || {}).name || '';
      return listHead({
        ico: 'slider', t: '设置', o: '全部存 ' + LS + '，与桌面端互相延续；登录态另存一键。',
        act: btnHTML({ cls: 'btn--quiet', act: 'resetlook', ico: 'refresh', t: '恢复外观默认' })
      }) +
        '<p class="cells__head">播放与音质</p><div class="cells">' +
        pickHTML({ ico: 'signal', t: '播放音质', d: q.note, set: 'quality', val: state.quality,
          opts: D.qualityOptions.map(function (x) { return [x.id, x.name]; }) }) +
        pickHTML({ ico: 'lyrics', t: '歌词模式', d: '逐字需要会员，非会员自动退到逐行', set: 'lymode',
          val: state.lymode, opts: LYMODE }) +
        pickHTML({ ico: 'list', t: '列表密度', d: '影响行高与封面尺寸', set: 'density',
          val: state.density, opts: DENSITY }) +
        pickHTML({ ico: 'waveform', t: '音浪形态', d: '播放面板进度条的可视化', set: 'wave',
          val: state.wave, opts: WAVEMODE }) +
        '</div>' +
        '<p class="cells__head">外观</p><div class="cells">' +
        cellHTML({ ico: 'palette', t: '主题与强调色', d: '6 主题 × 6 强调色', val: thName + ' · ' + accName, act: 'openlook' }) +
        pickHTML({ ico: 'image', t: '背景虚化', d: '播放器底图的模糊强度', set: 'blur', val: String(state.blur), opts: BLUR }) +
        '</div><div class="cells">' +
        switchHTML({ set: 'photo', t: '写真模式', d: '封面满版圆角，否则方图内缩', on: state.photo }) +
        switchHTML({ set: 'fx', t: '光效', d: '强调色辉光与粒子', on: state.fx }) +
        switchHTML({ set: 'motion', t: '减少动效', d: '关闭位移与过渡，直接落位', on: !!state.motion }) +
        '</div>' +
        '<p class="cells__head">内容与离线</p><div class="cells">' +
        cellHTML({ ico: 'folder', t: '下载管理', d: '离线曲目与中断重试', nav: 'dl', badge: dlCount('') || '' }) +
        cellHTML({ ico: 'history', t: '最近播放', d: '本机保留 ' + state.recent.length + ' 条', nav: 'recent',
          danger: false, val: state.recent.length ? '' : '空' }) +
        (signedIn()
          ? cellHTML({ ico: 'shield', t: '账号安全', d: '登录方式、绑定与危险操作', nav: 'security' }) +
            cellHTML({ ico: 'monitor', t: '设备管理', d: '在线 ' + D.devices.filter(devOn).length + ' 台', nav: 'devices' }) +
            cellHTML({ ico: 'crown', t: '会员方案', d: planOf().name + ' · 至 ' + D.user.planUntil, nav: 'plans' })
          : cellHTML({ ico: 'user-plus', t: '立即登录', d: '登录后才能同步收藏、下载与设备', nav: 'login' })) +
        '</div>' +
        '<p class="cells__head">关于</p><div class="cells">' +
        cellHTML({ ico: 'info', t: '关于本机设计稿', d: '版本、令牌与规范板', nav: 'about' }) +
        cellHTML({ ico: 'palette', t: '设计规范板', d: 'showcase.html', href: 'showcase.html' }) +
        cellHTML({ ico: 'list', t: '说明文档', d: 'README.md', href: 'README.md' }) +
        cellHTML({ ico: 'user', t: '登录页设计稿', d: '邮箱验证码登录 / 设备授权', href: 'auth.html' }) +
        '</div>' +
        (signedIn()
          ? '<p class="cells__head">当前会话</p><div class="cells">' +
            cellHTML({ ico: 'logout', t: '退出登录', d: accountText() + ' · ' + methodText(), act: 'signout', danger: true })
            + '</div>'
          : '');
    }
  };

  /* ---------- 会员方案 ---------- */
  PAGES.plans = {
    kick: 'MEMBERSHIP · 会员', title: '会员方案', skel: 3,
    body: function () {
      var cur = planOf();
      return '<p class="mnote">当前方案 ' + esc(cur.name) + '，有效期至 ' + esc(D.user.planUntil) +
        '。切换只改本机 state.plan，支付与权益下发不在本稿范围。</p>' +
        D.plans.map(function (p) {
          var on = p.id === state.plan;
          return '<div class="plan" data-current="' + on + '">' +
            (on ? '<span class="plan__flag badge badge--solid">当前</span>'
              : (p.flag ? '<span class="plan__flag badge badge--accent">' + esc(p.flag) + '</span>' : '')) +
            '<p class="plan__name">' + esc(p.name) + '</p>' +
            '<p class="plan__price"><b>' + esc(p.price) + '</b><span>元 ' + esc(p.unit) + '</span></p>' +
            '<p class="mnote">' + esc(p.blurb) + '</p>' +
            '<ul class="plan__perks">' + p.perks.map(function (x) {
              return '<li><svg aria-hidden="true"><use href="#i-check"/></svg><span>' + esc(x) + '</span></li>';
            }).join('') + '</ul>' +
            (on ? '<button class="btn btn--ghost" type="button" disabled>正在使用</button>'
              : '<button class="btn btn--primary" type="button" data-act="setplan" data-param="' + p.id + '">' +
                '切换到' + esc(p.name) + '</button>') + '</div>';
        }).join('') +
        '<p class="spec-line"><span>到期提醒走通知中心</span><span class="sep">/</span>' +
        '<span>自动续费关</span><span class="sep">/</span><span>发票在桌面端开</span></p>';
    }
  };

  /* ---------- 关于 ---------- */
  PAGES.about = {
    kick: 'ABOUT · 关于', title: '关于', unique: true, async: false,
    body: function () {
      return '<div class="mabout"><div class="mabout__mark">' +
        '<span class="prov" style="--h:202" aria-hidden="true"><svg aria-hidden="true"><use href="#i-disc"/></svg></span>' +
        '<div><p class="h-block">Soforge Music</p>' +
        '<p class="mabout__v">设计稿 v0.9.0 · build 2026.12</p></div></div>' +
        '<p class="mnote">这是一份纯静态高保真设计稿：无框架、无构建、无网络请求，' +
        '播放进度由 requestAnimationFrame 的假时钟推进，所有曲目数据来自 SM_DATA 名册。</p></div>' +
        '<p class="cells__head">设计系统</p><div class="cells">' +
        cellHTML({ ico: 'palette', t: '令牌三层', d: '原始值 → 语义值 → 组件值', val: 'tokens.css' }) +
        cellHTML({ ico: 'moon', t: '主题', d: '6 套，全部走令牌', val: D.themes.length + ' 套' }) +
        cellHTML({ ico: 'sparkle', t: '强调色', d: '6 枚，含对比度校核', val: D.accents.length + ' 枚' }) +
        cellHTML({ ico: 'library', t: '图标', d: '内联 symbol sprite', val: '70 枚' }) +
        cellHTML({ ico: 'ban', t: '第三方依赖', d: '不引任何运行时库', val: '0' }) +
        '</div>' +
        '<p class="cells__head">本页构成</p>' +
        '<p class="mnote">4 段标签（发现 / 乐库 / 队列 / 我的）· 可拖拽播放面板 · 逐字歌词 · ' +
        '双形态音浪 · 壳内登录 · 推送式二级页 13 个 · 外观抽屉。</p>' +
        '<p class="cells__head">入口</p><div class="cells">' +
        cellHTML({ ico: 'palette', t: '设计规范板', d: '令牌、组件、色彩对照', href: 'showcase.html' }) +
        cellHTML({ ico: 'list', t: '说明文档', d: '文件结构与走查清单', href: 'README.md' }) +
        cellHTML({ ico: 'user', t: '登录页设计稿', d: '邮箱验证码登录 / 设备授权 / 隐私', href: 'auth.html' }) +
        cellHTML({ ico: 'disc', t: '桌面端播放器', d: 'index.html', href: 'index.html' }) +
        '</div>' +
        '<p class="mnote">备案号与用户协议链接在真实发行包里由构建注入，本稿按占位处理。</p>';
    }
  };

  /* ============================ 我的 ============================ */
  function statHTML(n, l) {
    return '<span class="stat"><span class="stat__n mono">' + n + '</span>' +
      '<span class="stat__l">' + esc(l) + '</span></span>';
  }
  function renderMe() {
    var host = $('#mMeInner'), u = D.user;
    if (!host) return;
    if (!signedIn()) {
      host.innerHTML =
        '<div class="mguest"><span class="avatar avatar--4" aria-hidden="true">' +
        '<svg style="width:36%;height:36%" aria-hidden="true"><use href="#i-user"/></svg></span>' +
        '<p class="mguest__t">未登录</p>' +
        '<p class="mguest__d">登录后同步播放队列、收藏与歌单。' +
        '未登录时队列、外观与播放偏好只存本机；登录后队列会同步到账号。</p>' +
        '<div class="mguest__act">' +
        '<button class="btn btn--primary" type="button" data-nav="login">' +
        '<svg aria-hidden="true"><use href="#i-user-plus"/></svg><span>立即登录</span></button>' +
        '</div></div>' +
        '<p class="cells__head">登录后可用</p>' +
        groupsHTML([
          { head: '', items: [
            { ico: 'heart', t: '我喜欢的', d: '需要登录', nav: 'liked' },
            { ico: 'list', t: '我的歌单', d: '需要登录', nav: 'mypl' },
            { ico: 'folder', t: '下载管理', d: '需要登录', nav: 'dl' },
            { ico: 'history', t: '最近播放', d: '需要登录', nav: 'recent' }
          ] },
          { head: '偏好', items: [
            { ico: 'slider', t: '设置', nav: 'settings' },
            { ico: 'info', t: '关于', nav: 'about' }
          ] }
        ]);
      return;
    }
    var plan = planOf(), p = u.planUntil;
    var days = Math.round((new Date(p).getTime() - Date.now()) / 86400000);
    host.innerHTML =
      '<div class="mme__head">' +
      '<span class="avatar avatar--4" style="--h:' + u.hue + '" aria-hidden="true">' + esc(u.mono) + '</span>' +
      '<div class="mme__id"><p class="mme__name">' + esc(u.name) +
      '<span class="badge badge--accent"><svg aria-hidden="true"><use href="#i-crown"/></svg>Lv.' +
      u.level + ' ' + esc(u.levelName) + '</span></p>' +
      '<p class="mme__meta">' + esc(u.handle) + '<span class="mdot" aria-hidden="true"></span>' +
      esc(u.uid) + '</p>' +
      '<p class="mme__bio">' + esc(u.bio) + '</p></div>' +
      '<button class="icon-btn" type="button" data-act="editprofile" aria-label="编辑资料">' +
      '<svg aria-hidden="true"><use href="#i-camera"/></svg></button></div>' +

      '<div class="mme__stats">' +
      statHTML(likedList().length, '收藏') + statHTML(u.stats.playlists, '歌单') +
      statHTML(u.stats.albums, '专辑') + statHTML(u.stats.artists, '歌手') +
      statHTML(dlCount('done') || u.stats.downloads, '离线') +
      statHTML((u.weekMinutes / 60).toFixed(1) + 'h', '本周') +
      '</div>' +

      '<div class="plan mme__plan" data-current="true">' +
      '<span class="plan__flag badge badge--solid">' + esc(plan.flag || plan.name) + '</span>' +
      '<p class="plan__name">' + esc(plan.name) + '会员</p>' +
      '<p class="plan__price"><b>' + esc(plan.price) + '</b><span>元 ' + esc(plan.unit) + '</span></p>' +
      '<p class="mme__expire"><svg aria-hidden="true"><use href="#i-clock"/></svg>' +
      '有效期至 ' + esc(p) + ' · ' + (days > 0 ? '剩 ' + days + ' 天' : '已到期') + '</p>' +
      '<button class="btn btn--primary btn--sm" type="button" data-nav="plans">升级母带方案</button>' +
      '</div>' +

      '<div class="mbadges">' + u.badges.map(function (b) {
        return '<span class="badge badge--' + (b.tone || 'accent') + '" title="' + esc(b.note) + '">' +
          '<svg aria-hidden="true"><use href="#i-' + b.icon + '"/></svg>' + esc(b.name) + '</span>';
      }).join('') + '</div>' +
      '<p class="mnote">登录方式 ' + esc(methodText()) + ' · ' + esc(accountText()) + ' · 上次登录 ' +
      new Date(auth.ts || Date.now()).toLocaleDateString('zh-CN') + '</p>' +

      groupsHTML([
        { head: '我的内容', items: [
          { ico: 'heart-fill', t: '我喜欢的', d: '与账号同步', val: likedList().length + ' 首', nav: 'liked' },
          { ico: 'list', t: '我的歌单', d: '自建与订阅', val: D.playlists.length + ' 个', nav: 'mypl' },
          { ico: 'folder', t: '下载管理', d: '离线与中断重试', badge: dlCount('fail') || '', nav: 'dl' },
          { ico: 'history', t: '最近播放', d: '本机记录', nav: 'recent' }
        ] },
        { head: '账号', items: [
          { ico: 'inbox', t: '通知中心', d: '系统与会员提醒', badge: unreadCount() || '', nav: 'notif' },
          { ico: 'shield', t: '账号安全', d: '登录方式与绑定', nav: 'security' },
          { ico: 'monitor', t: '设备管理', d: D.devices.filter(devOn).length + ' 台在线', nav: 'devices' },
          { ico: 'crown', t: '会员方案', d: plan.name + ' · ' + plan.price + ' 元' + plan.unit, nav: 'plans' }
        ] },
        { head: '偏好', items: [
          { ico: 'slider', t: '设置', d: '音质、外观与离线', nav: 'settings' },
          { ico: 'info', t: '关于', d: '版本与规范板', nav: 'about' }
        ] },
        { head: '当前会话', items: [
          { ico: 'logout', t: '退出登录', d: '本机队列与外观偏好保留', act: 'signout', danger: true }
        ] }
      ]);
  }
  function applyAuth() {
    renderMe();
    syncSide();
    var on = signedIn(), n = on ? unreadCount() : 0, bell = $('#mMeBellCount');
    bell.textContent = n;
    bell.hidden = n === 0;
    $('#mMeBell').setAttribute('aria-label',
      on ? (n ? '通知中心，' + n + ' 条未读' : '通知中心') : '通知中心（登录后同步）');
    /* 已打开的账户相关层跟着登录态重绘，不留一份过期数据在栈里 */
    navStack.forEach(function (r) { if (r.def.reauth) paint(r, { instant: true, quiet: true }); });
  }

  /* ============================ 曲目更多操作 ============================ */
  var sheetLayer = null, outLayer = null, sheetOpener = null, subbed = {};

  function openSheet(id, src) {
    var t = trackById(id);
    if (!t) return;
    /* 外观抽屉与本弹层共用 #mBackdrop，同一时刻只能有一个主人，先收干净抽屉 */
    if (look.classList.contains('is-open')) closeLook();
    sheetTrack = id;
    sheetOpener = src || document.activeElement;
    var al = albumOf(t);
    $('#mSheetTitle').textContent = t.title;
    $('#mSheetMeta').textContent = t.artist + ' · ' + al.name + ' · ' + t.spec.codec + ' ' + t.spec.bits + 'bit';
    $('#mSheetArt').src = al.art;
    paintSheet();
    if (!sheet.classList.contains('is-open')) sheetLayer.open();
    syncBg();
  }
  function closeSheet() {
    if (!sheet.classList.contains('is-open')) return;
    var back = sheetOpener;
    sheetLayer.close();
    /* 触发它的那一行可能已被重绘换新节点，兜底回标签页 */
    if (back && !document.contains(back)) $('#mTab-' + state.tab).focus();
  }
  function sheetCells(id) {
    var t = trackById(id), pos = posOf(id), liked = !!state.liked[id], st = state.dl[id];
    var cur = id === track().id;
    var g1 = [
      { ico: 'queue', t: '加入队列末尾', act: 'enqueue', param: id,
        d: pos >= 0 ? '已在队列第 ' + (pos + 1) + ' 位' : '按当前播放顺序续播',
        val: pos >= 0 ? '第 ' + (pos + 1) + ' 位' : '' },
      { ico: 'play', t: '下一首播', act: 'next', param: id, d: '插到当前曲目之后' },
      { ico: liked ? 'heart-fill' : 'heart', t: liked ? '取消收藏' : '收藏到「我喜欢的」', act: 'like', param: id,
        tone: liked ? 'accent' : '', val: liked ? '已收藏' : '' },
      { ico: 'download', t: st === 'done' ? '删除离线文件' : '下载到本机', act: 'download', param: id,
        d: st === 'done' ? t.spec.codec + ' 已缓存，可离线播放'
          : st === 'busy' ? '正在下载，走当前音质方案'
          : qualityOf(state.quality).name + ' · ' + esc(t.spec.codec) + ' ' + t.spec.bits + 'bit',
        tone: st === 'done' ? 'ok' : st === 'fail' ? 'danger' : '' },
      { ico: 'lyrics', t: '查看歌词', act: 'lyric', param: id, d: cur ? '展开播放面板并切到歌词页' : '先播它，再跳到歌词' }
    ];
    if (pos >= 0) {
      g1.push({ ico: 'trash', t: '从队列移除', act: 'remove', param: id,
        d: cur ? '移除后接着播下一首' : '不影响本列表与收藏', danger: true });
    }
    var g2 = [
      { ico: 'share', t: '分享', act: 'share', param: id, d: '复制带时间戳的听歌链接' },
      { ico: 'cast', t: '投到设备', act: 'cast', param: id, d: D.devices.filter(devOn).length + ' 台在线' },
      { ico: 'flag', t: '举报内容', act: 'report', param: id, d: '版权或质量问题，24h 内复核', danger: true }
    ];
    return [g1, g2];
  }
  function paintSheet() {
    if (!sheetTrack) return;
    var gs = sheetCells(sheetTrack);
    $('#mSheetBody').innerHTML =
      '<p class="cells__head">播放与收藏</p><div class="cells">' + gs[0].map(cellHTML).join('') + '</div>' +
      '<p class="cells__head">分享与其他</p><div class="cells">' + gs[1].map(cellHTML).join('') + '</div>' +
      '<p class="mnote">动作直接改内存里的队列与收藏，并写回 ' + LS +
      '；举报与投屏属真实产品的外链能力，本稿给到确认反馈。</p>';
  }

  /* ---------------- 队列 / 播放动作 ---------------- */
  function playList(ids, label) {
    var idx = ids.map(natIdx).filter(function (i) { return i >= 0; });
    if (!idx.length) { toast(label + ' 里还没有可播的曲目', 'queue'); return; }
    state.order = idx.slice();
    state.base = idx.slice();
    state.saved = null;
    state.idx = 0;
    state.time = 0;
    pushRecent(D.tracks[idx[0]].id);
    seek(0);
    setPlaying(true);
    renderQueue(); renderTracks(); renderTrack(true);
    setSheet(true);
    toast('播放全部 · ' + label + '（' + idx.length + ' 首）', 'disc');
  }
  function enqueueTrack(id, head) {
    var n = natIdx(id), pos = posOf(id);
    if (n < 0) return;
    if (pos >= 0 && !head) {
      toast('已在队列第 ' + (pos + 1) + ' 位', 'queue');
      return;
    }
    if (pos >= 0) {
      state.order.splice(pos, 1);
      if (pos < state.idx) state.idx--;
    }
    state.order.splice(head ? state.idx + 1 : state.order.length, 0, n);
    state.base = state.order.slice();
    renderQueue(); renderTracks(); markActive(); save();
    toast((head ? '下一首播 · ' : '已加入队列末尾 · ') + D.tracks[n].title, head ? 'play' : 'queue');
    announce(D.tracks[n].title + (head ? ' 将在下一首播放' : ' 已加入队列'));
  }
  function removeFromQueue(id) {
    var pos = posOf(id);
    if (pos < 0) return false;
    if (state.order.length <= 1) { toast('至少保留一首', 'queue'); return false; }
    var isCurrent = id === track().id, name = D.tracks[state.order[pos]].title;
    state.order.splice(pos, 1);
    state.base = state.base.filter(function (oi) { return D.tracks[oi].id !== id; });
    if (pos < state.idx) state.idx--;
    else if (isCurrent) state.idx = Math.min(state.idx, state.order.length - 1);
    renderQueue(); renderTracks(); renderRecent();
    if (isCurrent) { state.time = 0; seek(0); renderTrack(true); }
    toast('已从队列移除 ' + name, 'trash');
    return true;
  }
  function reorderQueue(from, to) {
    var n = state.order.length;
    if (from === to || from < 0 || to < 0 || from >= n || to >= n) return false;
    var curId = track().id;
    var moved = state.order.splice(from, 1)[0];
    state.order.splice(to, 0, moved);
    state.base = state.order.slice();
    state.idx = Math.max(0, posOf(curId));
    renderQueue(); renderTracks(); markActive(); save();
    return true;
  }
  function toggleLike(id) {
    state.liked[id] = !state.liked[id];
    save();
    if (id === track().id) updateLike();
    renderMe();
    return state.liked[id];
  }

  /* ---------------- 动作总线：弹层与二级页共用 ---------------- */
  function doAct(act, el) {
    var id = el.dataset.param || '';
    var rec = recOf(el);
    switch (act) {
      /* --- 曲目 --- */
      case 'enqueue': enqueueTrack(id, false); paintSheet(); break;
      case 'next': enqueueTrack(id, true); paintSheet(); break;
      case 'like':
        toast(toggleLike(id) ? '已收藏 ' + trackById(id).title : '已取消收藏', 'heart');
        paintSheet();
        break;
      case 'download':
        if (state.dl[id] === 'done') {
          delete state.dl[id]; save(); refresh('dl'); renderMe(); paintSheet();
          toast('已删除离线文件 · 释放缓存', 'trash');
        } else {
          startDownload(id); paintSheet();
        }
        break;
      case 'lyric':
        if (id !== track().id) playTrackById(id);
        closeSheet();
        setSheet(true); setPage(1);
        toast('歌词页 · ' + trackById(id).title, 'lyrics');
        break;
      case 'share': copyShare(id); break;
      case 'cast': toast('已投到 ' + (D.devices.filter(function (d) { return !d.current && devOn(d); })[0] || D.devices[1]).name, 'cast'); break;
      case 'report':
        toast('举报已提交 · 我们会在 24h 内复核', 'flag');
        announce('举报已提交，等待复核');
        break;
      case 'remove':
        if (removeFromQueue(id)) { paintSheet(); }
        break;
      /* --- 歌单 / 专辑 --- */
      case 'plplay': playList(plOf(id).ids, plOf(id).name); break;
      case 'plenq': {
        var add = plOf(id).ids.filter(function (x) { return posOf(x) < 0; });
        if (!add.length) { toast('歌单里的曲目都已在队列', 'queue'); break; }
        add.forEach(function (x) { state.order.push(natIdx(x)); });
        state.base = state.order.slice();
        renderQueue(); renderTracks(); save();
        toast('已加入 ' + add.length + ' 首到队列末尾', 'queue');
        break;
      }
      case 'plsub':
        subbed[id] = !subbed[id];
        refresh('pl');
        toast(subbed[id] ? '已收藏歌单 · ' + plOf(id).name : '已取消收藏歌单', 'heart');
        break;
      case 'albumplay': playList(D.tracks.filter(function (t) { return t.album === id; }).map(function (t) { return t.id; }), D.albums[id].name); break;
      case 'albumdl': {
        var list = D.tracks.filter(function (t) { return t.album === id; });
        if (!signedIn()) { toast('下载需要登录：无损只对会员开放', 'lock'); openPage('login', '', el); break; }
        list.forEach(function (t) { if (state.dl[t.id] !== 'done') state.dl[t.id] = 'busy'; });
        save(); refresh('dl'); renderMe();
        toast('开始缓存全专 · ' + D.albums[id].name + '（' + list.length + ' 首）', 'download');
        setTimeout(function () {
          list.forEach(function (t) { if (state.dl[t.id] === 'busy') state.dl[t.id] = 'done'; });
          save(); refresh('dl'); renderMe();
          toast('全专已就绪 · 断网也能放无损', 'check');
        }, 1800);
        break;
      }
      case 'albumlike':
        subbed['album:' + id] = !subbed['album:' + id];
        refresh('album');
        toast(subbed['album:' + id] ? '已收藏专辑 · ' + D.albums[id].name : '已取消收藏专辑', 'heart');
        break;
      case 'likedplay': playList(likedList().map(function (t) { return t.id; }), '我喜欢的'); break;
      case 'clearrecent':
        state.recent = []; state.history = []; save(); renderRecent();
        refresh('recent'); refresh('me'); renderMe();
        toast('已清空本机播放记录', 'trash');
        break;
      /* --- 通知 --- */
      case 'readall':
        state.notif = D.notifications.map(function (n) { return n.id; });
        save(); applyAuth(); refresh('notif');
        toast('已全部标记为已读', 'check');
        break;
      case 'notify': {
        var n = D.notifications.filter(function (x) { return x.id === id; })[0];
        if (state.notif.indexOf(id) < 0) { state.notif.push(id); save(); applyAuth(); }
        if (n && n.action === '去设备管理') { openPage('devices', '', el); break; }
        refresh('notif');
        toast(n ? '已读 · ' + n.title.slice(0, 12) + '…' : '已读', 'inbox');
        break;
      }
      case 'notiffilter':
        if (rec) { rec.data.only = !rec.data.only; paint(rec, { instant: true, quiet: true }); }
        break;
      /* --- 下载 --- */
      case 'dlretry':
        state.dl[id] = 'busy'; save(); refresh('dl'); renderMe();
        setTimeout(function () { finishDL(id, true); }, 1500);
        toast('重试下载 · ' + trackById(id).title, 'download');
        break;
      case 'dlretryall':
        Object.keys(state.dl).forEach(function (k) {
          if (state.dl[k] !== 'fail') return;
          state.dl[k] = 'busy';
          setTimeout(function () { finishDL(k, true); }, 1500);
        });
        save(); refresh('dl'); renderMe();
        toast('已重新排队', 'download');
        break;
      case 'dlplay':
        if (posOf(id) < 0) { state.order.push(natIdx(id)); state.base = state.order.slice(); renderQueue(); }
        playTrackById(id); setSheet(true);
        toast('离线播放 · 无需网络', 'play');
        break;
      /* --- 设备 / 账号 --- */
      case 'devoff':
        if (state.off.indexOf(id) < 0) state.off.push(id);
        save(); refresh('devices'); renderMe();
        toast('已退出 ' + (D.devices.filter(function (d) { return d.id === id; })[0] || {}).name, 'logout');
        break;
      case 'devon':
        state.off = state.off.filter(function (x) { return x !== id; });
        save(); refresh('devices'); renderMe();
        toast('已重新信任该设备', 'shield');
        break;
      case 'devalloff':
        state.off = D.devices.filter(function (d) { return !d.current; }).map(function (d) { return d.id; });
        save(); refresh('devices'); refresh('security'); renderMe();
        toast('已退出其他 ' + state.off.length + ' 台设备', 'logout');
        break;
      case 'signout':
        if (look.classList.contains('is-open')) closeLook();
        outLayer.open();
        syncBg();
        break;
      case 'setplan':
        state.plan = id; save(); renderMe(); refresh('plans'); refresh('settings'); refresh('dl');
        toast('已切换到' + planOf().name + '方案（演示，不产生扣费）', 'crown');
        break;
      /* --- 登录页内部 --- */
      case 'login-retry':
        if (rec) {
          loginReject(rec, '');
          F.setErr($('[data-field="ml-code"]', rec.node), '');
          var fc = rec.node.querySelector('#ml-otp .otp__cell');
          if (fc) fc.focus();
        }
        break;
      case 'sendcode': {
        var em = $('#ml-email', rec.node);
        var email = em.value.trim();
        if (!F.setErr($('[data-field="ml-email"]', rec.node), F.rules.email(email))) { em.focus(); return; }
        F.setErr($('[data-field="ml-code"]', rec.node), '');
        var sendBtn = el;
        F.remember(sendBtn);
        F.busy(sendBtn, true, '发送中…');
        setTimeout(function () {
          if (navStack.indexOf(rec) < 0) return;
          F.busy(sendBtn, false);
          sendBtn.dataset.idleText = '获取验证码';
          if (rec.data.sendStop) rec.data.sendStop();
          rec.data.sendUntil = Date.now() + 60000;
          rec.data.sendStop = F.countdown(sendBtn, 60, function () { rec.data.sendUntil = 0; });
          var first = rec.node.querySelector('#ml-otp .otp__cell');
          if (first) first.focus();
          toast('验证码已发送 · 60 秒后可重发', 'mail');
        }, 450);
        break;
      }
      /* --- 搜索 --- */
      case 'qclear':
        state.query = '';
        if (rec) { var i = $('#ms-q', rec.node); i.value = ''; i.focus(); paintSearch(rec); }
        break;
      case 'hot':
        state.query = id;
        if (rec) {
          var inp2 = $('#ms-q', rec.node);
          inp2.value = id;
          if (state.history.indexOf(id) < 0) state.history = [id].concat(state.history).slice(0, 6);
          save();
          paintSearch(rec);
          inp2.focus();
        }
        break;
      case 'clearhist':
        state.history = []; save(); if (rec) paintSearch(rec);
        toast('已清空搜索历史', 'trash');
        break;
      case 'byartist':
        state.query = id; state.searchTab = 0;
        if (rec) { var ai = $('#ms-q', rec.node); ai.value = id; paintSearch(rec); }
        toast('按歌手筛选 · ' + id, 'mic');
        break;
      case 'lyrhit': {
        var parts = id.split(':'), lid = parts[0], lt = +parts[1];
        playTrackById(lid);
        seek(lt);
        closePages();
        setSheet(true); setPage(1);
        toast('跳到命中歌词 ' + mmss(lt), 'lyrics');
        break;
      }
      /* --- 外观 --- */
      case 'openlook': openLook(); break;
      case 'resetlook':
        state.fx = true; state.motion = false; state.density = 'normal'; state.lymode = 'karaoke';
        state.wave = 'bars'; state.blur = 64; state.photo = false;
        applyTheme(); renderLyrics(); buildWave(); save(); refresh('settings');
        toast('外观已恢复默认（主题与强调色保留）', 'palette');
        break;
      /* --- 设计稿占位 --- */
      case 'editprofile':
        toast('设计稿占位：资料编辑复用 auth.html 的 .field 形制', 'edit');
        break;
      case 'newpl':
        toast('设计稿占位：新建歌单需要云端写入', 'plus');
        break;
      case 'cancel-acct':
        toast('设计稿占位：注销需邮件确认，本稿不实现删除', 'shield');
        break;
      default:
        toast('设计稿占位：' + act, 'info');
    }
  }

  /* ============================ 提交与偏好写入 ============================ */
  function submitLogin(rec, form) {
    if (!rec || !F) return;
    var btn = form.querySelector('button[type="submit"]');
    loginReject(rec, '');
    var em = $('#ml-email', rec.node);
    var email = em.value.trim();
    var code = rec.data.otp ? rec.data.otp.value() :
      $$('.otp__cell', rec.node).map(function (c) { return c.value; }).join('');
    var terms = $('[data-lterms]', rec.node);
    var bad = 0;
    if (!F.setErr($('[data-field="ml-email"]', rec.node), F.rules.email(email))) bad++;
    if (!F.setErr($('[data-field="ml-code"]', rec.node), F.rules.code(code))) bad++;
    if (!F.setErr($('[data-field="ml-terms"]', rec.node), F.rules.agree(terms && terms.checked))) bad++;
    if (bad) {
      focusFirstBad(rec.node);
      announce('登录表单有 ' + bad + ' 处需要修正');
      return;
    }
    rec.data.busy = true;
    F.remember(btn);
    F.busy(btn, true, '正在登录…');
    setTimeout(function () {
      rec.data.busy = false;
      if (navStack.indexOf(rec) < 0) return;
      F.busy(btn, false);
      if (code === '000000') {
        /* 服务端拒绝态：整页提示 + 字段错误 + 焦点回到验证码 */
        loginReject(rec, '验证码不正确或已过期');
        F.setErr($('[data-field="ml-code"]', rec.node), '验证码不正确或已过期');
        var first = rec.node.querySelector('#ml-otp .otp__cell');
        if (first) first.focus();
        announce('登录失败：验证码不正确或已过期');
        return;
      }
      signIn('email', email, rec);
    }, 900);
  }
  function copyShare(id) {
    var link = 'https://soforge.example/t/' + id + '?t=' + Math.floor(state.time);
    if (navigator.clipboard) navigator.clipboard.writeText(link).catch(function () {});
    toast('链接已复制 · ' + link, 'share');
    announce('分享链接已复制到剪贴板');
  }

  /* 设置页写回既有轴；外观字段仍走 soforge-music-design-v1，与桌面端共享 */
  function applySet(key, value, el) {
    var label = '';
    /* 重绘会替换节点，趁 el 还在栈里先认领它所在的那一层 */
    var owner = el && recOf(el);
    if (key === 'quality') {
      state.quality = value;
      label = '播放音质 · ' + qualityOf(value).name + '（' + qualityOf(value).note + '）';
      save();
      refresh('settings'); refresh('dl');
      toast(label, 'signal');
      announce(label);
      refocusSet(owner, key);
      return;
    }
    if (key === 'density') { state.density = value; label = '列表密度 · ' + value; }
    else if (key === 'lymode') { state.lymode = value; label = '歌词模式 · ' + value; renderLyrics(); }
    else if (key === 'wave') { setWave(value); label = '音浪形态 · ' + value; }
    else if (key === 'blur') { state.blur = +value; label = '背景虚化 · ' + value + '%'; }
    else if (key === 'photo') { state.photo = !state.photo; label = state.photo ? '写真模式（圆角满版）' : '封面模式（方图内缩）'; }
    else if (key === 'fx') { state.fx = !state.fx; label = state.fx ? '光效 开' : '光效 关'; }
    else if (key === 'motion') {
      state.motion = !state.motion;
      label = state.motion ? '已减少动效' : '已恢复动画';
    } else return;
    applyTheme();
    save();
    toast(label, 'palette');
    announce(label);
    /* applyTheme 已经 refresh 过设置页，这里只把焦点还给同一枚控件 */
    var rec = owner;
    if (rec) {
      var again = rec.node.querySelector('[data-set="' + key + '"]');
      if (again) again.focus();
    }
  }

  /* 机身说明栏的登录态读数，走查时一眼能看出当前是哪一态 */
  /* 重绘之后原节点已脱离文档，重新抓一枚同名的回来 */
  function refocusSet(rec, key) {
    if (!rec || !rec.node) return;
    var again = rec.node.querySelector('[data-set="' + key + '"]');
    if (again && again.focus) again.focus();
  }
  function syncSide() {
    $$('[data-auth]').forEach(function (b) {
      var want = b.dataset.auth === 'in';
      b.setAttribute('aria-pressed', String(signedIn() === want));
    });
    var line = $('#mSideAuth');
    if (line) {
      line.textContent = signedIn()
        ? '已登录 · ' + methodText() + ' · ' + accountText()
        : '未登录 · 登录态键 ' + LS_AUTH;
    }
  }


  /* ---------------------------- 绑定 ---------------------------- */
  function bind() {
    bindWave();
    bindSheetDrag();
    bindPageSwipe();
    bindSlider($('#mVol'), 100, function (v) {
      state.volume = v; state.muted = v === 0;
      setSlider($('#mVol'), v, 100);
      $('#mVolVal').textContent = Math.round(v);
      $('#mMute').querySelector('use').setAttribute('href', state.muted ? '#i-mute' : '#i-volume');
      save();
    });
    bindSlider($('#mBlur'), 100, function (v) {
      state.blur = Math.round(v); applyTheme(); save();
    });
    $$('.seg [data-wave]').forEach(function (b) {
      b.addEventListener('click', function () { setWave(b.dataset.wave); });
    });
    $$('.seg [data-lymode]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.lymode = b.dataset.lymode; applyTheme(); renderLyrics(); save();
      });
    });
    $$('.seg [data-density]').forEach(function (b) {
      b.addEventListener('click', function () { state.density = b.dataset.density; applyTheme(); save(); });
    });

    /* 标签栏 */
    $$('.mtab').forEach(function (b, i, all) {
      b.addEventListener('click', function () { setTab(b.dataset.tab); });
      b.addEventListener('keydown', function (e) {
        /* tablist 漫游焦点：方向键环形，Home/End 直落两端 */
        if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].indexOf(e.key) < 0) return;
        var n = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
          : (i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length;
        all[n].focus(); setTab(all[n].dataset.tab); e.preventDefault();
      });
    });

    /* 迷你条 */
    $('#mMini').addEventListener('click', function (e) {
      if (e.target.closest('.mmini__acts')) return;
      setSheet(true);
    });
    $('#mMini').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { setSheet(true); e.preventDefault(); }
    });
    $('#mMiniPlay').addEventListener('click', function (e) { e.stopPropagation(); togglePlay(); });
    $('#mMiniPrev').addEventListener('click', function (e) { e.stopPropagation(); prev(); });
    $('#mMiniNext').addEventListener('click', function (e) { e.stopPropagation(); next(false); });

    /* 传输 */
    $('#mPlay').addEventListener('click', togglePlay);
    $('#mPrev').addEventListener('click', prev);
    $('#mNext').addEventListener('click', function () { next(false); });
    $('#mShuffle').addEventListener('click', function () {
      state.shuffle = !state.shuffle;
      this.setAttribute('aria-pressed', String(state.shuffle));
      this.classList.toggle('is-on', state.shuffle);
      renderQueue(); toast(state.shuffle ? '随机播放 开' : '随机播放 关', 'shuffle'); save();
    });
    $('#mRepeat').addEventListener('click', function () {
      var modes = ['all', 'one', 'off'];
      state.repeat = modes[(modes.indexOf(state.repeat) + 1) % 3];
      var label = { all: '列表循环', one: '单曲循环', off: '不循环' }[state.repeat];
      this.querySelector('use').setAttribute('href', state.repeat === 'one' ? '#i-repeat-one' : '#i-repeat');
      this.classList.toggle('is-on', state.repeat !== 'off');
      this.setAttribute('aria-label', '循环模式：' + label);
      toast(label, 'repeat'); save();
    });
    $('#mLike').addEventListener('click', function () {
      var t = track(); state.liked[t.id] = !state.liked[t.id];
      updateLike(); save();
      toast(state.liked[t.id] ? '已收藏 ' + t.title : '已取消收藏', 'heart');
    });
    $('#mDl').addEventListener('click', function () { startDownload(track().id); });
    $('#mShare').addEventListener('click', function () { copyShare(track().id); });
    $('#mMore').addEventListener('click', function () { openSheet(track().id, this); });
    $('#mMute').addEventListener('click', function () {
      state.muted = !state.muted;
      var v = state.muted ? 0 : Math.max(20, state.volume || 72);
      setSlider($('#mVol'), v, 100);
      $('#mVolVal').textContent = Math.round(v);
      this.querySelector('use').setAttribute('href', state.muted ? '#i-mute' : '#i-volume');
    });
    $('#mWaveToggle').addEventListener('click', function () {
      setWave(state.wave === 'bars' ? 'line' : 'bars');
    });
    $('#mPageNext').addEventListener('click', function () { setPage(state.page ? 0 : 1); });
    $$('.mpager__dot').forEach(function (b) {
      b.addEventListener('click', function () { setPage(+b.dataset.page); });
    });
    $('#mCollapse').addEventListener('click', function () { setSheet(false); });

    /* 歌词点击跳转 */
    $('#mLyric').addEventListener('click', function (e) {
      var p = e.target.closest('.ly-line--full'); if (!p) return;
      var l = track().lyrics[+p.dataset.i];
      if (l) { seek(l.t); toast('跳到 ' + mmss(l.t), 'clock'); }
    });

    /* 队列操作 */
    $('#mQueueClear').addEventListener('click', function () {
      state.saved = state.order.slice(); state.anchor = track();
      state.order = []; state.idx = 0;
      renderQueue(); toast('已清空队列 · 当前曲目继续播完', 'trash');
    });
    $('#mQueueRestore').addEventListener('click', function () {
      state.order = (state.saved || state.base).slice();
      state.saved = null;
      state.idx = Math.max(0, posOf(state.anchor.id));
      renderQueue(); renderTracks(); toast('已恢复演示队列 · ' + state.order.length + ' 首', 'queue');
    });
    $('#mQueueSleep').addEventListener('click', function () {
      toast('睡眠定时：15 / 30 / 45 分钟（设计稿未接计时器）', 'clock');
    });
    $('#mQueueSort').addEventListener('change', function () {
      var v = this.value, cur = track().id;
      if (v === 'default') {
        state.order = state.base.slice();
      } else {
        state.order.sort(function (a, b) {
          var x = D.tracks[a], y = D.tracks[b];
          if (x.id === cur) return -1; if (y.id === cur) return 1;
          if (v === 'quality') return (y.spec.bits - x.spec.bits) || (parseFloat(y.spec.rate) - parseFloat(x.spec.rate));
          return x.dur - y.dur;
        });
      }
      state.idx = Math.max(0, posOf(cur));
      renderQueue(); toast('队列：' + { default: '播放顺序', quality: '按音质', dur: '按时长' }[v], 'list');
    });
    /* 队列拖动排序：整行可拖，拖拽柄上 ↑ / ↓ 是键盘兜底 */
    var queueDragFrom = -1;
    $('#mQueue').addEventListener('dragstart', function (e) {
      var row = e.target.closest && e.target.closest('[data-track]');
      if (!row) return;
      queueDragFrom = posOf(row.dataset.track);
      if (queueDragFrom < 0) return;
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', row.dataset.track);
      }
    });
    $('#mQueue').addEventListener('dragover', function (e) {
      var row = e.target.closest && e.target.closest('[data-track]');
      if (!row || queueDragFrom < 0) return;
      e.preventDefault();
      $$('#mQueue .row.is-drop-target').forEach(function (r) { r.classList.remove('is-drop-target'); });
      row.classList.add('is-drop-target');
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    });
    $('#mQueue').addEventListener('drop', function (e) {
      var row = e.target.closest && e.target.closest('[data-track]');
      if (!row || queueDragFrom < 0) return;
      e.preventDefault();
      var from = queueDragFrom, to = posOf(row.dataset.track);
      queueDragFrom = -1;
      if (to >= 0 && reorderQueue(from, to)) {
        toast('已调整播放顺序 · 第 ' + (to + 1) + ' 位', 'list');
        announce('已调整播放顺序，第 ' + (to + 1) + ' 位');
      } else {
        renderQueue(); markActive();
      }
    });
    $('#mQueue').addEventListener('dragend', function () {
      queueDragFrom = -1;
      $$('#mQueue .row.is-dragging, #mQueue .row.is-drop-target').forEach(function (r) {
        r.classList.remove('is-dragging', 'is-drop-target');
      });
    });
    $('#mQueue').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      var grip = e.target.closest && e.target.closest('.row__grip');
      if (!grip) return;
      var row = grip.closest('[data-track]');
      var from = row ? posOf(row.dataset.track) : -1;
      var to = from + (e.key === 'ArrowUp' ? -1 : 1);
      if (from < 0 || to < 0 || to >= state.order.length) return;
      e.preventDefault(); e.stopPropagation();
      if (reorderQueue(from, to)) {
        toast('已调整播放顺序 · 第 ' + (to + 1) + ' 位', 'list');
        announce('已调整播放顺序，第 ' + (to + 1) + ' 位');
        var grips = $$('#mQueue .row__grip');
        if (grips[to]) grips[to].focus();
      }
    });
    $('#mLibSort').addEventListener('change', function () {
      state.libSort = this.value; renderTracks();
    });

    /* 列表点击：委托到 document，覆盖动态渲染的行 */
    document.addEventListener('click', function (e) {
      /* 行内三枚按钮都嵌在 role=button 的行里，必须先于通用分支截住 */
      if (e.target.closest('.row__x.row__grip')) return;
      var del = e.target.closest('.row__x.del');
      if (del) {
        removeFromQueue(del.closest('[data-track]').dataset.track);
        return;
      }
      var more = e.target.closest('.row__x.more');
      if (more) {
        openSheet(more.dataset.more, more);
        return;
      }
      var nav = e.target.closest('[data-nav]');
      if (nav) {
        var kv = nav.dataset.nav.split(':');
        if (kv[0] === 'back') { closePage(); return; }
        openPage(kv[0], kv[1] || '', nav);
        return;
      }
      var set = e.target.closest('button[data-set]');
      if (set) { applySet(set.dataset.set, null, set); return; }
      var act = e.target.closest('[data-act]');
      if (act) { doAct(act.dataset.act, act); return; }
      var ph = e.target.closest('a[href="#"], a[data-ph]');
      if (ph) {
        /* 拦住 href="#"：设计稿里点占位链接不该把内容滚回顶部 */
        e.preventDefault();
        toast('设计稿占位：' + (ph.dataset.ph || ph.textContent.trim()), 'info');
        return;
      }
      var r = e.target.closest('[data-track]');
      if (r) { playTrackById(r.dataset.track); if (!state.sheet) setSheet(true); return; }
      var al = e.target.closest('[data-album]');
      if (al) { openPage('album', al.dataset.album, al); return; }
      var pl = e.target.closest('[data-pl]');
      if (pl) { openPage('pl', pl.dataset.pl, pl); }
    });
    document.addEventListener('keydown', function (e) {
      var r = e.target.closest && e.target.closest('[data-track]');
      if (r && !e.target.closest('button') && (e.key === 'Enter' || e.key === ' ')) {
        playTrackById(r.dataset.track); setSheet(true); e.preventDefault();
      }
    });

    /* 外观弹层 */
    $('#mLookOpen').addEventListener('click', openLook);
    $('#mLookClose').addEventListener('click', closeLook);
    bd.addEventListener('click', function () {
      if (outDialog.classList.contains('is-open')) outLayer.close();
      else if (sheet.classList.contains('is-open')) sheetLayer.close();
      else closeLook();
    });
    $('#mSwFx').addEventListener('click', function () { state.fx = !state.fx; applyTheme(); save(); });
    $('#mSwMotion').addEventListener('click', function () {
      state.motion = !state.motion; applyTheme(); save();
      toast(state.motion ? '已减少动画' : '已恢复动画', 'sparkle');
    });
    $('#mSwPhoto').addEventListener('click', function () {
      state.photo = !state.photo; applyTheme(); save();
      toast(state.photo ? '写真模式（圆角满版）' : '封面模式（方图内缩）', 'image');
    });

    /* 桌面说明栏跳转 */
    $$('[data-goto]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.dataset.goto;
        if (k === 'look') { setSheet(true); openLook(); }
        else if (k === 'player') setSheet(true);
        else if (k === 'actions') openSheet(track().id, b);
        else if (PAGES[k]) openPage(k, '', b);
        else { setTab(k); setSheet(false); }
      });
    });
    $('#mSearch').addEventListener('click', function () { openPage('search', '', this); });
    $('#mMeBell').addEventListener('click', function () { openPage('notif', '', this); });

    /* 推送层内部的事件都走委托：节点是动态渲染的，逐个绑会漏 */
    pushEl.addEventListener('input', function (e) {
      var q = e.target.closest('[data-q]');
      if (!q) return;
      state.query = q.value;
      var r = recOf(q);
      if (!r) return;
      var c = $('.msearch__clear', r.node);
      if (c) c.hidden = !state.query;
      paintSearch(r);
    });
    pushEl.addEventListener('change', function (e) {
      var sel = e.target.closest('select[data-set]');
      if (sel) applySet(sel.dataset.set, sel.value, sel);
    });
    pushEl.addEventListener('submit', function (e) {
      var f = e.target.closest('[data-lform]');
      if (!f) return;
      e.preventDefault();
      submitLogin(recOf(f), f);
    });
    pushEl.addEventListener('input', function (e) {
      if (!F) return;
      var field = e.target.closest('.field');
      var rec = field && recOf(field);
      if (!rec) return;
      if (e.target.id === 'ml-email') F.setErr(field, F.rules.email(e.target.value.trim()));
      if (e.target.closest('#ml-otp')) {
        var code = rec.data.otp ? rec.data.otp.value() :
          $$('.otp__cell', rec.node).map(function (c) { return c.value; }).join('');
        F.setErr(field, F.rules.code(code));
      }
    });
    pushEl.addEventListener('change', function (e) {
      var t = e.target.closest('[data-lterms]');
      if (t && F) { var tr = recOf(t); if (tr) F.setErr($('[data-field="ml-terms"]', tr.node), ''); }
    });
    pushEl.addEventListener('click', function (e) {
      if (e.target.closest('[data-nav-back]')) { closePage(); return; }
      var st = e.target.closest('[data-stab]');
      if (st) {
        state.searchTab = +st.dataset.stab;
        var sr = recOf(st);
        if (sr) { paintSearch(sr); $$('.tabs__btn', sr.node).forEach(function (b) { b.tabIndex = b === st ? 0 : -1; }); }
        return;
      }
    });
    /* 标签条方向键：搜索分类的 roving tabindex */
    pushEl.addEventListener('keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) < 0) return;
      var bar = e.target.closest('.tabs');
      if (!bar) return;
      var btns = $('.tabs__btn', bar), i = btns.indexOf(document.activeElement);
      if (i < 0) i = 0;
      var n = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1
        : e.key === 'ArrowLeft' ? (i + btns.length - 1) % btns.length : (i + 1) % btns.length;
      e.preventDefault();
      btns[n].click();
      btns[n].focus();
    });

    /* 弹层与确认框：SM_FORM.layer 负责焦点陷阱、Esc 与 data-close */
    if (!F) {
      toast('共享表单件 scripts/forms.js 未加载：登录校验与弹层焦点陷阱不可用', 'alert');
    } else {
      sheetLayer = F.layer(sheet, { onClose: function () { sheetTrack = null; syncBg(); } });
      outLayer = F.layer(outDialog, {
        backdrop: '#mBackdrop',
        onClose: function () { syncBg(); }
      });
      $('#mOutYes').addEventListener('click', function () { outLayer.close(); signOut(); });
      $('#mSheetClose').addEventListener('click', closeSheet);
    }

    /* 机身说明栏：登录态开关（走查用） */
    $$('[data-auth]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.auth === 'in') {
          saveAuth({ signedIn: true, method: 'email', methodLabel: METHOD_LONG.email,
            account: maskAccount(D.user.email), ts: Date.now() });
          applyAuth();
          toast('已置为登录态（走查用）', 'check');
        } else {
          saveAuth({ signedIn: false, method: '', methodLabel: '', account: '', ts: Date.now() });
          closePages();
          applyAuth();
          toast('已置为未登录（走查用）', 'logout');
        }
      });
    });
    $('#mHeroPlay').addEventListener('click', function () {
      var ids = D.tracks.filter(function (t) { return t.album === 'wan'; }).map(function (t) { return t.id; });
      playList(ids, '万妖图录');
    });
    $('#mHeroLike').addEventListener('click', function () {
      var on = this.getAttribute('aria-pressed') !== 'true';
      this.setAttribute('aria-pressed', String(on));
      this.classList.toggle('is-on', on);
      this.querySelector('use').setAttribute('href', on ? '#i-heart-fill' : '#i-heart');
      toast(on ? '已收藏专辑 · 万妖图录' : '已取消收藏', 'heart');
    });

    /* 快捷键 */
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        /* 焦点陷阱自己会收掉弹层，这里只处理壳内的层，顺序由上而下 */
        if (trapped()) return;
        if (look.classList.contains('is-open')) { closeLook(); e.preventDefault(); return; }
        if (navStack.length) { closePage(); e.preventDefault(); return; }
        var typing = e.target.matches && e.target.matches('input, textarea');
        if (typing && e.target.matches('[data-q]') && e.target.value) {
          /* 搜索框里第一下先清词，再按一次才退页 */
          e.target.value = '';
          state.query = '';
          var sr = recOf(e.target);
          if (sr) { paintSearch(sr); var c = $('.msearch__clear', sr.node); if (c) c.hidden = true; }
          return;
        }
        if (state.sheet) { setSheet(false); e.preventDefault(); return; }
        if (state.tab !== 'discover') { setTab('discover'); e.preventDefault(); }
        return;
      }
      if (e.target.matches('input, textarea, select')) return;
      if (e.code === 'Space' && !e.target.closest('.mmini, .mtab, [role=slider]')) {
        togglePlay(); e.preventDefault(); return;
      }
      if (!e.target.closest('[role=slider]')) {
        if (e.key === 'ArrowRight') { next(false); e.preventDefault(); return; }
        if (e.key === 'ArrowLeft') { prev(); e.preventDefault(); return; }
      }
      if (e.key === 'ArrowUp' && !e.target.closest('[role=slider]')) { seek(state.time + 5); e.preventDefault(); return; }
      if (e.key === 'ArrowDown' && !e.target.closest('[role=slider]')) { seek(state.time - 5); e.preventDefault(); return; }
      var k = e.key.toLowerCase();
      if (k === 't') cycleTheme(1);
      if (k === 'w') setWave(state.wave === 'bars' ? 'line' : 'bars');
      if (k === 'h') $('#mLike').click();
      if (k === 's') $('#mShuffle').click();
      if (k === 'r') $('#mRepeat').click();
      if (k === 'm') $('#mMute').click();
      if (k === 'i') { state.photo = !state.photo; applyTheme(); save(); }
      if (k === 'l') { setSheet(true); setPage(1); }
      if (['1', '2', '3', '4'].indexOf(k) >= 0) setTab(TABS[+k - 1]);
    });

    /* 尺寸变化 → 重建音浪（竖条根数按容器宽度重算） */
    var rt;
    window.addEventListener('resize', function () {
      clearTimeout(rt); rt = setTimeout(function () { buildWave(); lastActive = -1; syncLyric(false); statusH(); }, 180);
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
    buildLookUI();
    applyTheme();
    statusH();
    if (!F) announce('共享表单件未加载，登录与弹层的焦点管理退化为浏览器默认行为');
    renderPlaylists(); renderAlbums(); renderTracks(); renderRecent(); renderQueue();
    applyAuth();
    setTab(state.tab); setPage(0);
    appEl.setAttribute('data-sheet', 'closed');
    $('#mMini').setAttribute('aria-expanded', 'false');
    setSlider($('#mVol'), state.volume, 100);
    $('#mVolVal').textContent = Math.round(state.volume);
    $('#mShuffle').setAttribute('aria-pressed', String(state.shuffle));
    $('#mShuffle').classList.toggle('is-on', state.shuffle);
    $('#mRepeat').classList.toggle('is-on', state.repeat !== 'off');
    $('#mMute').querySelector('use').setAttribute('href', state.muted ? '#i-mute' : '#i-volume');
    $('#mHeroLike').setAttribute('aria-pressed', 'false');
    renderTrack(false);
    seek(state.time);
    setPlaying(state.playing);
    tickClock();
    setInterval(tickClock, 15000);
    bind();
    requestAnimationFrame(loop);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
