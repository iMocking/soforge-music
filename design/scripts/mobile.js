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
    var src = track().wave, seed = 0;
    for (var c = 0; c < track().id.length; c++) seed += track().id.charCodeAt(c);
    host.innerHTML = '';
    waveEls = [];
    var frag = document.createDocumentFragment();
    for (var i = 0; i < n; i++) {
      var v = src[Math.floor(i / n * src.length)];
      var b = document.createElement('span');
      b.className = 'wave__bar';
      b.style.height = (16 + v * 84) + '%';
      b.style.setProperty('--wd', Math.round(1050 + hash01(i, seed) * 1500) + 'ms');
      b.style.setProperty('--wdl', -Math.round(hash01(i, seed + 7) * 2600) + 'ms');
      frag.appendChild(b);
      waveEls.push(b);
    }
    host.appendChild(frag);
    buildWaveLine(w, src);
    paintWave(true);
  }
  function buildWaveLine(w, src) {
    var n = Math.max(36, Math.min(110, Math.round(w / 9)));
    var top = [], bot = [];
    for (var i = 0; i < n; i++) {
      var v = src[Math.floor(i / n * src.length)];
      var x = i / (n - 1) * 1000, a = 7 + v * 41;
      top.push([x, 50 - a]);
      bot.push([x, 50 + a]);
    }
    var d = smoothPath(top) + ' ' + smoothPath(bot.reverse());
    $('#mWavePathIdle').setAttribute('d', d);
    $('#mWavePathPlay').setAttribute('d', d);
  }
  var lastPlayed = -1, lastLineX = -1;
  function paintWave(force) {
    var t = track(), ratio = t.dur ? state.time / t.dur : 0, lx = ratio * 1000;
    if (force || Math.abs(lx - lastLineX) > 0.6) {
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
    $$('[data-track]').forEach(function (r) {
      r.classList.toggle('is-playing', r.dataset.track === track().id);
    });
  }

  /* ---------------------------- 列表 ---------------------------- */
  function rowHTML(t, pos, removable) {
    var al = albumOf(t);
    return '<div class="row" data-track="' + t.id + '" tabindex="0" role="button" ' +
      'aria-label="播放 ' + esc(t.title) + '">' +
      '<div class="row__thumb"><img src="' + al.art + '" alt="" loading="lazy">' +
      '<span class="row__num">' + pad(pos + 1) + '</span>' +
      '<span class="eq row__eq" aria-hidden="true"><i></i><i></i><i></i></span></div>' +
      '<div class="row__main"><div class="row__title">' + esc(t.title) + '</div>' +
      '<div class="row__meta">' + esc(t.artist) + ' · ' + esc(al.name) + ' · ' +
      t.spec.codec + ' ' + t.spec.bits + 'bit</div></div>' +
      '<div class="row__side"><span class="row__dur">' + mmss(t.dur) + '</span>' +
      (removable ? '<button class="row__x del" tabindex="-1" aria-label="从队列移除 ' +
        esc(t.title) + '"><svg><use href="#i-trash"/></svg></button>' : '') +
      '</div></div>';
  }
  function trackById(id) {
    return D.tracks.filter(function (t) { return t.id === id; })[0];
  }
  function renderPlaylists() {
    $('#mPlaylists').innerHTML = D.playlists.map(function (p) {
      return '<button class="mpcard" data-pl="' + p.id + '">' +
        '<span class="mpcard__art"><img src="' + p.art + '" alt="" loading="lazy">' +
        '<span class="mpcard__go"><svg><use href="#i-play"/></svg></span></span>' +
        '<span class="mpcard__n">' + esc(p.name) + '</span>' +
        '<span class="mpcard__m">' + p.count + ' 首</span></button>';
    }).join('');
  }
  function renderRecent() {
    var list = state.recent.map(trackById).filter(Boolean);
    $('#mRecent').innerHTML = list.length
      ? list.map(function (t, i) { return rowHTML(t, i, false); }).join('')
      : '<div class="empty"><svg><use href="#i-clock"/></svg><p>还没有播放记录</p></div>';
  }
  function renderAlbums() {
    var keys = Object.keys(D.albums);
    $('#mAlbumCount').textContent = keys.length + ' 张';
    $('#mAlbums').innerHTML = keys.map(function (k) {
      var al = D.albums[k];
      var n = D.tracks.filter(function (t) { return t.album === al.id; }).length;
      return '<button class="malg mpcard" data-album="' + al.id + '">' +
        '<span class="mpcard__art"><img src="' + al.art + '" alt="《' + esc(al.name) + '》专辑封面" loading="lazy">' +
        '<span class="mpcard__go"><svg><use href="#i-play"/></svg></span></span>' +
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
    lastFocus = document.activeElement;
    look.classList.add('is-open'); bd.classList.add('is-open');
    look.setAttribute('aria-hidden', 'false');
    $('#mLookClose').focus();
  }
  function closeLook() {
    look.classList.remove('is-open'); bd.classList.remove('is-open');
    look.setAttribute('aria-hidden', 'true');
    (lastFocus && lastFocus.focus ? lastFocus : $('#mLookOpen')).focus();
  }

  /* ---------------------------- 提示 ---------------------------- */
  function toast(msg, icon) {
    var el = document.createElement('div');
    el.className = 'toast';
    /* 图标名允许带或不带 i- 前缀，与桌面版调用形制兼容 */
    el.innerHTML = '<svg><use href="#i-' + String(icon || 'sparkle').replace(/^i-/, '') +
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
    requestAnimationFrame(loop);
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
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          var n = (i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length;
          all[n].focus(); setTab(all[n].dataset.tab); e.preventDefault();
        }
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
    $('#mDl').addEventListener('click', function () {
      toast('已开始下载 · ' + track().spec.codec + ' 无损', 'download');
    });
    $('#mShare').addEventListener('click', function () { toast('链接已复制', 'share'); });
    $('#mMore').addEventListener('click', function () {
      toast('更多操作面板不在本稿范围 · 见规范板「本稿已含 / 未含」', 'more');
    });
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
    $('#mLibSort').addEventListener('change', function () {
      state.libSort = this.value; renderTracks();
    });

    /* 列表点击：委托到 document，覆盖动态渲染的行 */
    document.addEventListener('click', function (e) {
      var del = e.target.closest('.row__x.del');
      if (del) {
        e.stopPropagation();
        var row = del.closest('[data-track]'), id = row.dataset.track;
        var pos = posOf(id);
        if (pos < 0) return;
        if (state.order.length <= 1) { toast('至少保留一首', 'queue'); return; }
        var isCurrent = id === track().id;
        var name = D.tracks[state.order[pos]].title;
        state.order.splice(pos, 1);
        state.base = state.base.filter(function (oi) { return D.tracks[oi].id !== id; });
        if (pos < state.idx) state.idx--;
        else if (isCurrent) state.idx = Math.min(state.idx, state.order.length - 1);
        renderQueue(); renderTracks(); renderRecent();
        if (isCurrent) { state.time = 0; seek(0); renderTrack(true); }
        toast('已移除 ' + name, 'trash');
        return;
      }
      var r = e.target.closest('[data-track]');
      if (r) { playTrackById(r.dataset.track); if (!state.sheet) setSheet(true); return; }
      var al = e.target.closest('[data-album]');
      if (al) {
        var first = D.tracks.filter(function (t) { return t.album === al.dataset.album; })[0];
        if (first) { playTrackById(first.id); toast('播放全专 · ' + D.albums[al.dataset.album].name, 'disc'); }
        return;
      }
      var pl = e.target.closest('[data-pl]');
      if (pl) { toast('歌单为演示占位内容', 'list'); }
    });
    document.addEventListener('keydown', function (e) {
      var r = e.target.closest && e.target.closest('[data-track]');
      if (r && (e.key === 'Enter' || e.key === ' ')) { playTrackById(r.dataset.track); setSheet(true); e.preventDefault(); }
    });

    /* 外观弹层 */
    $('#mLookOpen').addEventListener('click', openLook);
    $('#mLookClose').addEventListener('click', closeLook);
    bd.addEventListener('click', closeLook);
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
        else { setTab(k); setSheet(false); }
      });
    });
    $('#mSearch').addEventListener('click', function () {
      toast('搜索页不在本稿范围 · 见规范板「本稿已含 / 未含」', 'search');
    });
    $('#mHeroPlay').addEventListener('click', function () {
      var first = D.tracks.filter(function (t) { return t.album === 'wan'; })[0];
      playTrackById(first.id); setSheet(true); toast('播放全专 · 万妖图录', 'disc');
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
      if (e.target.matches('input, textarea, select')) return;
      if (e.key === 'Escape') {
        if (look.classList.contains('is-open')) { closeLook(); e.preventDefault(); return; }
        if (state.sheet) { setSheet(false); e.preventDefault(); return; }
        if (state.tab !== 'discover') { setTab('discover'); e.preventDefault(); }
        return;
      }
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
      if (['1', '2', '3'].indexOf(k) >= 0) setTab(TABS[+k - 1]);
    });

    /* 尺寸变化 → 重建音浪（竖条根数按容器宽度重算） */
    var rt;
    window.addEventListener('resize', function () {
      clearTimeout(rt); rt = setTimeout(function () { buildWave(); lastActive = -1; syncLyric(false); }, 180);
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
    renderPlaylists(); renderAlbums(); renderTracks(); renderRecent(); renderQueue();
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
