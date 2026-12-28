/* ==========================================================================
   SOFORGE MUSIC · Auth
   登录 / 注册 / 找回的流程与状态：外观轴读同一份 localStorage，
   账号会话另存一键（播放器的 save() 不认识它，互不覆盖）。
   ========================================================================== */
(function () {
  'use strict';

  var D = window.SM_DATA, F = window.SM_FORM;
  var $  = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var LS = 'soforge-music-design-v1';
  var LS_AUTH = 'soforge-music-auth-v1';
  var panel = $('#authPanel');

  /* ------------------------ 外观轴（只读+合并写，避免抹掉播放器状态） ------------------------ */
  var axes = { theme: null, accent: 'moonlight', fx: true, motion: null, density: 'normal', wave: 'bars', blur: 64, idx: 0 };
  var stored = {};
  function readLS(key) {
    var raw;
    try { raw = localStorage.getItem(key); } catch (e) { raw = null; }
    if (!raw) return {};
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
  }
  function load() {
    stored = readLS(LS);
    Object.keys(axes).forEach(function (k) {
      if (stored[k] != null) axes[k] = stored[k];
    });
    if (axes.theme == null) {
      axes.theme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'linen' : 'obsidian';
    }
    if (axes.motion == null) {
      axes.motion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
  }
  function saveAxes() {
    var out = {};
    Object.keys(stored).forEach(function (k) { out[k] = stored[k]; });   /* 保留播放器写入的其余键 */
    ['theme', 'accent', 'fx', 'motion', 'density', 'wave', 'blur'].forEach(function (k) { out[k] = axes[k]; });
    try { localStorage.setItem(LS, JSON.stringify(out)); } catch (e) { /* 隐私模式 */ }
  }
  function applyAxes() {
    var root = document.documentElement;
    root.setAttribute('data-theme', axes.theme);
    root.setAttribute('data-accent', axes.accent);
    root.setAttribute('data-fx', axes.fx ? 'on' : 'off');
    root.setAttribute('data-motion', axes.motion ? 'off' : 'on');
    root.setAttribute('data-density', axes.density);
    root.setAttribute('data-wave', axes.wave);
    root.style.setProperty('--art-blur', axes.blur + 'px');
    $$('#swThemes .look__opt').forEach(function (b) {
      b.setAttribute('aria-checked', String(b.dataset.themeId === axes.theme));
      b.tabIndex = b.dataset.themeId === axes.theme ? 0 : -1;
    });
    $$('#swAccents .look__opt').forEach(function (b) {
      b.setAttribute('aria-checked', String(b.dataset.accentId === axes.accent));
      b.tabIndex = b.dataset.accentId === axes.accent ? 0 : -1;
    });
  }

  /* 会话 */
  var session = readLS(LS_AUTH);
  function saveSession(patch) {
    Object.keys(patch).forEach(function (k) { session[k] = patch[k]; });
    try { localStorage.setItem(LS_AUTH, JSON.stringify(session)); } catch (e) {}
  }

  /* ------------------------ 顶栏外观弹层 ------------------------ */
  function buildSw() {
    $('#swThemes').innerHTML = D.themes.map(function (t) {
      return '<button class="look__opt" type="button" role="radio" data-theme-id="' + t.id + '" aria-checked="false">' +
        '<span class="look__sw" aria-hidden="true">' + t.sw.map(function (c) { return '<i style="--c:' + c + '"></i>'; }).join('') + '</span>' +
        '<span class="look__n">' + t.name + '</span><span class="look__e">' + t.en + '</span></button>';
    }).join('');
    $('#swAccents').innerHTML = D.accents.map(function (a) {
      return '<button class="look__opt" type="button" role="radio" data-accent-id="' + a.id + '" aria-checked="false">' +
        '<span class="look__dot" style="--dot:' + a.hsl + '" aria-hidden="true"></span>' +
        '<span class="look__n">' + a.name + '</span></button>';
    }).join('');

    /* 两组都用 radio 的漫游 tabindex：Tab 只停一次，方向键换值 */
    [['#swThemes', 'themeId'], ['#swAccents', 'accentId']].forEach(function (pair) {
      var col = $(pair[0]), key = pair[1];
      function pick(b) {
        if (key === 'themeId') { axes.theme = b.dataset[key]; toast('主题已切换 · ' + nameOf(axes.theme)); }
        else axes.accent = b.dataset[key];
        applyAxes(); saveAxes();
      }
      col.addEventListener('click', function (e) {
        var b = e.target.closest('.look__opt'); if (b) pick(b);
      });
      col.addEventListener('keydown', function (e) {
        var n = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].indexOf(e.key);
        if (n < 0) return;
        var opts = $$('.look__opt', col);
        var i = opts.indexOf(document.activeElement); if (i < 0) i = 0;
        var step = (n === 0 || n === 1) ? -1 : 1;
        e.preventDefault();
        var next = opts[(i + step + opts.length) % opts.length];
        pick(next); next.focus();
      });
    });
  }
  function nameOf(id) {
    var t = D.themes.filter(function (x) { return x.id === id; })[0];
    return t ? t.name : id;
  }

  /* ------------------------ 背景与"现在播放" ------------------------ */
  function paintArt() {
    var t = D.tracks[axes.idx % D.tracks.length];
    var al = D.albums[t.album];
    $('#stageArt').style.backgroundImage = 'url("' + al.art + '")';
    $('#nowArt').src = al.art;
    $('#nowArt').alt = al.name + ' 封面';
    $('#nowTitle').textContent = t.title;
    $('#nowArtist').textContent = t.artist + ' · ' + al.name;
  }

  /* ------------------------ 提示 ------------------------ */
  function toast(msg, icon) {
    var el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = '<svg aria-hidden="true"><use href="#' + (icon || 'i-sparkle') + '"/></svg><span>' + F.esc(msg) + '</span>';
    $('#toastWrap').appendChild(el);
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { el.remove(); }, 260);
    }, 2200);
  }

  /* ------------------------ 模式 / 登录方式 ------------------------ */
  function setMode(mode) {
    panel.setAttribute('data-form', mode);
    $$('.pform').forEach(function (f) { f.hidden = f.dataset.form !== mode; });
    /* 聚焦第一个"看得见"的字段：短信/扫码面板切过时前一个可能已收起 */
    var vis = $$('.pform:not([hidden]) .field__input').filter(function (n) { return n.offsetWidth || n.offsetHeight; });
    if (vis[0]) vis[0].focus();
  }
  function setPane(pane) {
    panel.setAttribute('data-pane', pane);
    $$('.ppane').forEach(function (p) {
      var on = p.dataset.pane === pane;
      p.hidden = !on;
      if (on) p.removeAttribute('aria-hidden'); else p.setAttribute('aria-hidden', 'true');
    });
    $$('.panel__tabs .tabs__btn').forEach(function (b) {
      var on = b.dataset.paneBtn === pane;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    if (pane === 'qr') startQr();
  }
  function bindNav() {
    document.addEventListener('click', function (e) {
      var g = e.target.closest('[data-goto]');
      if (g) { e.preventDefault(); setMode(g.dataset.goto); return; }
      /* 协议 / 页脚等正文不在本稿范围：拦住空锚点，免得把面板滚回顶部 */
      var ph = e.target.closest('a[href="#"]');
      if (ph) {
        e.preventDefault();
        toast('设计稿占位：' + (ph.textContent.trim() || '该页面') + '正文不在本稿范围', 'i-info');
      }
      var t = e.target.closest('[data-pane-btn]');
      if (t) { setPane(t.dataset.paneBtn); t.focus(); }
    });
    $('.panel__tabs').addEventListener('keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) < 0) return;
      var btns = $$('.panel__tabs .tabs__btn');
      var i = btns.indexOf(document.activeElement);
      if (i < 0) i = 0;
      var n = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1
        : e.key === 'ArrowLeft' ? (i + btns.length - 1) % btns.length : (i + 1) % btns.length;
      e.preventDefault();
      setPane(btns[n].dataset.paneBtn);
      btns[n].focus();
    });
  }

  /* ------------------------ 密码可见 / 大写锁定 ------------------------ */
  function bindPw() {
    $$('[data-toggle-pw]').forEach(function (btn) {
      F.remember(btn);
      btn.addEventListener('click', function () {
        var inp = document.getElementById(btn.dataset.togglePw);
        var show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        btn.setAttribute('aria-pressed', String(show));
        btn.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
        btn.querySelector('use').setAttribute('href', show ? '#i-eye-off' : '#i-eye');
        inp.focus();
      });
    });
    $$('#in-pwd-pw, #in-su-pw, #in-rs-pw').forEach(function (inp) {
      var hint = inp.id === 'in-pwd-pw' ? $('#h-pwd-pw') : null;
      function caps(e) {
        if (!hint || typeof e.getModifierState !== 'function') return;
        hint.hidden = !e.getModifierState('CapsLock');
      }
      inp.addEventListener('keyup', caps);
      inp.addEventListener('keydown', caps);
      inp.addEventListener('blur', function () { if (hint) hint.hidden = true; });
    });
  }

  /* ------------------------ 校验 ------------------------ */
  function accountRule(v) {
    if (!v) return '请输入手机号、邮箱或用户 ID';
    if (F.rules.phone(v) && F.rules.email(v) && !/^SF-\d{4}-\d{4}$/.test(v)) return '看不出这是手机号、邮箱还是用户 ID，检查一下格式';
    return '';
  }
  var bind = [
    { input: '#in-pwd-acc', field: '#f-pwd-acc', rule: accountRule, on: 'blur' },
    { input: '#in-pwd-pw', field: '#f-pwd-pw', rule: F.rules.pwd },
    { input: '#in-sms-phone', field: '#f-sms-phone', rule: F.rules.phone },
    { input: '#in-su-name', field: '#f-su-name', rule: F.rules.name },
    { input: '#in-su-phone', field: '#f-su-phone', rule: F.rules.phone },
    { input: '#in-su-pw', field: '#f-su-pw', rule: F.rules.pwd },
    { input: '#in-rs-acc', field: '#f-rs-acc', rule: F.rules.phone },
    { input: '#in-rs-pw', field: '#f-rs-pw', rule: F.rules.pwd }
  ];
  function fieldOf(sel) { var i = $(sel); return i && i.closest('.field'); }
  function checkOne(b) {
    var inp = $(b.input); if (!inp) return true;
    return F.setErr(fieldOf(b.input), b.rule(inp.value.trim()));
  }
  function bindValidate() {
    bind.forEach(function (b) {
      var inp = $(b.input); if (!inp) return;
      inp.addEventListener('blur', function () { if (inp.value.trim()) checkOne(b); });
      inp.addEventListener('input', function () {
        var f = fieldOf(b.input);
        if (f && f.classList.contains('is-invalid')) checkOne(b);
      });
    });
    $$('.otp').forEach(function (root) {
      F.otp(root, { onComplete: function (v) {
        var f = root.closest('.field');
        if (f) F.setErr(f, v.length === 6 ? '' : '验证码是 6 位数字');
      } });
    });
  }
  function checkAll(list) {
    var ok = true;
    list.forEach(function (b) { if (!checkOne(b)) ok = false; });
    if (!ok) focusFirstBad();
    return ok;
  }
  /* 提交失败后把光标送到第一个出错的字段（读屏用户不必重新 Tab 一遍） */
  function focusFirstBad() {
    var bad = $$('.field.is-invalid').filter(function (f) {
      return f.offsetWidth || f.offsetHeight;
    })[0];
    if (!bad) return;
    var t = bad.querySelector('.field__input, .otp__cell, input');
    if (t) t.focus();
  }
  function checkOtp(sel, fieldSel) {
    var root = $(sel), v = $$('.otp__cell', root).map(function (c) { return c.value; }).join('');
    return F.setErr($(fieldSel), /^\d{6}$/.test(v) ? '' : '验证码是 6 位数字');
  }
  function checkTerms(fieldSel, errSel) {
    var box = $(fieldSel), on = box.querySelector('input').checked;
    if (errSel) { $(errSel).querySelector('span').textContent = on ? '' : '请先阅读并同意协议'; }
    box.classList.toggle('is-invalid', !on);
    return on;
  }
  function clearTermsErr(fieldSel) {
    var box = $(fieldSel);
    box.addEventListener('change', function () {
      if (box.querySelector('input').checked) { box.classList.remove('is-invalid'); }
    });
  }

  /* ------------------------ 成功 / 会话 ------------------------
     method 存稳定 id（pwd/sms/qr/signup），中文档位另存 methodLabel：
     三张页面同源共用这个键，比较要用 id，展示要用 label。 */
  var okLayer = null;
  function succeed(id, label, account) {
    saveSession({ signedIn: true, method: id, methodLabel: label, account: account, ts: Date.now() });
    $('#okMethod').textContent = label;
    $('#okAccount').textContent = account || D.user.phone;
    okLayer.open();
  }

  /* ------------------------ 密码登录 ------------------------ */
  function bindSigninPwd() {
    var form = $('#pane-pwd'), btn = $('#btnSigninPwd');
    F.remember(btn);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      $('#err-pwd').hidden = true;
      var okAcc = checkOne(bind[0]), okPw = checkOne(bind[1]);
      var okTerms = checkTerms('#f-terms', '#e-terms');
      if (!okAcc || !okPw || !okTerms) { focusFirstBad(); toast('还有 ' + ((!okAcc) + (!okPw) + (!okTerms)) + ' 项需要处理', 'i-alert'); return; }
      F.busy(btn, true, '正在验证…');
      setTimeout(function () {
        F.busy(btn, false);
        succeed('pwd', '密码登录', mask($('#in-pwd-acc').value.trim()));
      }, 1100);
    });
  }

  /* ------------------------ 短信登录 ------------------------ */
  var stopCode = null;
  function bindSigninSms() {
    var form = $('#pane-sms'), btn = $('#btnSigninSms'), send = $('#btnSendCode');
    F.remember(btn);
    send.addEventListener('click', function () {
      if (!checkOne(bind[2])) return;
      $('#ok-sms').hidden = false;
      stopCode = F.countdown(send, 60);
      /* 隐藏提示还不够：aria-describedby 会连未渲染的节点一起念，引用得一并撤掉 */
      var f = $('#in-sms-phone').closest('.field'), hint = f.querySelector('.field__hint');
      hint.hidden = true;
      $('#in-sms-phone').setAttribute('aria-describedby', 'e-sms-phone');
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var okPhone = checkOne(bind[2]), okCode = checkOtp('#otpSign', '#f-sms-code');
      var okTerms = checkTerms('#f-terms', '#e-terms');
      if (!okPhone || !okCode || !okTerms) { focusFirstBad(); toast('手机号或验证码还没填好', 'i-alert'); return; }
      F.busy(btn, true, '正在验证…');
      setTimeout(function () {
        F.busy(btn, false);
        if (stopCode) stopCode();
        succeed('sms', '短信登录', mask($('#in-sms-phone').value));
      }, 900);
    });
  }

  /* ------------------------ 扫码 ------------------------ */
  var qrTimers = [];
  function startQr() {
    qrTimers.forEach(clearTimeout); qrTimers = [];
    F.qr($('#qrSign'));
    setQr('live');
    qrTimers.push(setTimeout(function () { setQr('expired'); }, 90000));
  }
  function setQr(state) {
    var box = $('#qrSign'), st = $('#qrState');
    box.setAttribute('data-state', state);
    st.setAttribute('data-state', state);
    st.innerHTML = state === 'scanned'
      ? '<svg aria-hidden="true"><use href="#i-check"/></svg>已扫码，请在手机上确认'
      : state === 'expired'
        ? '<svg aria-hidden="true"><use href="#i-alert"/></svg>二维码已过期'
        : '<svg aria-hidden="true"><use href="#i-scan"/></svg>等待扫码';
    $$('.qr-box [data-qr]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.qr === state));
    });
    qrTimers.forEach(clearTimeout); qrTimers = [];
    if (state === 'scanned') {
      qrTimers.push(setTimeout(function () {
        setQr('live');
        succeed('qr', '扫码登录', D.user.phone);
      }, 2400));
    }
    if (state === 'live') {
      qrTimers.push(setTimeout(function () { setQr('expired'); }, 90000));
    }
  }
  function bindQr() {
    $('#qrSign').addEventListener('click', function (e) {
      if (e.target.closest('#btnQrRefresh')) { F.qr($('#qrSign')); setQr('live'); toast('二维码已刷新', 'i-refresh'); }
    });
    $$('.qr-box [data-qr]').forEach(function (b) {
      b.addEventListener('click', function () { setQr(b.dataset.qr); });
    });
  }

  /* ------------------------ 注册 ------------------------ */
  function bindSignup() {
    var form = $('#formSignup'), btn = $('#btnSignup'), pw = $('#in-su-pw');
    F.remember(btn);
    $('#btnSuSend').addEventListener('click', function () {
      if (!checkOne(bind[4])) return;
      F.countdown(this, 60);
    });
    pw.addEventListener('input', function () {
      var s = F.strength(pw.value);
      $('#suStrength').setAttribute('data-level', s.level);
      var t = $('#suStrengthText');
      t.textContent = pw.value ? s.text : '未填写';
      t.setAttribute('data-tone', s.tone);
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var ok = checkAll([bind[3], bind[4], bind[5]]);
      ok = checkOtp('#otpSu', '#f-su-code') && ok;
      ok = checkTerms('#f-su-terms', '#e-su-terms') && ok;
      if (pw.value && F.strength(pw.value).level < 2) {
        F.setErr($('#f-su-pw'), '太弱了，混入数字、符号或大写');
        ok = false;
      }
      if (!ok) { focusFirstBad(); toast('注册信息还有缺项', 'i-alert'); return; }
      F.busy(btn, true, '正在创建…');
      setTimeout(function () {
        F.busy(btn, false);
        succeed('signup', '新账号 · 密码', mask($('#in-su-phone').value));
      }, 1200);
    });
  }

  /* ------------------------ 找回密码 ------------------------ */
  function bindReset() {
    var form = $('#formReset'), step = 1;
    function show(n) {
      step = n;
      $$('[data-step]', form).forEach(function (d) { d.hidden = +d.dataset.step !== n; });
      $$('#resetSteps .steps__n').forEach(function (s, i) {
        s.setAttribute('data-state', i + 1 < n ? 'done' : i + 1 === n ? 'on' : 'todo');
      });
      var f = form.querySelector('[data-step="' + n + '"] input:not([disabled])');
      if (f) f.focus();
    }
    $('#btnRsSend').addEventListener('click', function () {
      if (!checkOne(bind[6])) return;
      F.countdown(this, 60);
    });
    $('#btnRsNext').addEventListener('click', function () {
      var ok = checkOne(bind[6]) && checkOtp('#otpRs', '#f-rs-code');
      if (!ok) { focusFirstBad(); toast('先完成账号验证', 'i-alert'); return; }
      show(2);
    });
    var rs = $('#in-rs-pw');
    rs.addEventListener('input', function () {
      var s = F.strength(rs.value);
      $('#rsStrength').setAttribute('data-level', s.level);
      var t = $('#rsStrengthText');
      t.textContent = rs.value ? s.text : '未填写';
      t.setAttribute('data-tone', s.tone);
    });
    var rsSubmit = form.querySelector('[type="submit"]');
    F.remember(rsSubmit);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (step !== 2) return;
      var ok = checkOne(bind[7]);
      var pw2 = $('#in-rs-pw2');
      var same = pw2.value && pw2.value === rs.value;
      F.setErr($('#f-rs-pw2'), same ? '' : '两次输入的密码不一致');
      ok = ok && same;
      if (!ok) { focusFirstBad(); return; }
      var btn = rsSubmit;
      F.busy(btn, true, '正在保存…');
      setTimeout(function () {
        F.busy(btn, false);
        show(3);
        setTimeout(function () { setMode('signin'); toast('请用新密码登录', 'i-lock'); }, 2600);
      }, 900);
    });
  }

  /* ------------------------ 状态走查条 ------------------------ */
  function bindDemo() {
    $$('.demo-bar [data-state]').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('.demo-bar [data-state]').forEach(function (x) {
          x.setAttribute('aria-pressed', String(x === b));
        });
        setPane('pwd'); setMode('signin');
        var btn = $('#btnSigninPwd');
        $('#err-pwd').hidden = true;
        ['#f-pwd-acc', '#f-pwd-pw'].forEach(function (s) { $(s).classList.remove('is-invalid', 'is-valid'); });
        $('#f-terms').classList.remove('is-invalid');
        if (b.dataset.state === 'invalid') {
          F.setErr($('#f-pwd-acc'), '看不出这是手机号、邮箱还是用户 ID，检查一下格式');
          F.setErr($('#f-pwd-pw'), '密码至少 8 个字符');
          F.setErr($('#f-terms'), '');
          $('#e-terms span').textContent = '请先阅读并同意协议';
          $('#f-terms').classList.add('is-invalid');
          $('#in-pwd-acc').focus();
        } else if (b.dataset.state === 'server') {
          $('#err-pwd').hidden = false;
        } else if (b.dataset.state === 'busy') {
          F.remember(btn); F.busy(btn, true, '正在验证…');
          setTimeout(function () { F.busy(btn, false); }, 1800);
        } else if (b.dataset.state === 'done') {
          succeed('pwd', '密码登录', D.user.phone);
        }
      });
    });
  }

  /* ------------------------ 工具 ------------------------ */
  function mask(v) {
    v = String(v || '').trim();
    if (/^1[3-9]\d{9}$/.test(v)) return v.slice(0, 3) + '****' + v.slice(7);
    if (v.indexOf('@') > 0) return v.slice(0, 1) + '***' + v.slice(v.indexOf('@'));
    return v || D.user.phone;
  }

  /* ------------------------ 外观弹层 ------------------------ */
  function bindLook() {
    var btn = $('#btnLook');
    var lay = F.layer($('#lookMenu'), {
      dismiss: '.look',
      onOpen: function () { btn.setAttribute('aria-expanded', 'true'); },
      onClose: function () { btn.setAttribute('aria-expanded', 'false'); }
    });
    btn.addEventListener('click', function () { lay.toggle(); });
  }

  /* ------------------------ 启动 ------------------------ */
  function init() {
    load();
    buildSw();
    applyAxes();
    paintArt();
    bindLook();
    okLayer = F.layer($('#okDialog'), { backdrop: '#okBackdrop' });
    $('#okGo').addEventListener('click', function () { location.href = 'index.html'; });
    bindNav();
    bindPw();
    bindValidate();
    clearTermsErr('#f-terms');
    clearTermsErr('#f-su-terms');
    bindSigninPwd();
    bindSigninSms();
    bindQr();
    bindSignup();
    bindReset();
    bindDemo();
    setPane('pwd');
    if (session.signedIn) {
      toast('已在本设备登录 · ' + mask(session.account), 'i-check');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
