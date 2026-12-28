/* ==========================================================================
   SOFORGE MUSIC · Auth
   邮箱验证码登录的流程与状态：外观轴读同一份 localStorage，账号会话另存一键
   （播放器的 save() 不认识它，互不覆盖）。
   设计稿不连接真实服务：发送验证码、提交、服务端拒绝均为本地模拟；
   验证码填 000000 触发拒绝态，其余 6 位数字视为成功。
   ========================================================================== */
(function () {
  'use strict';

  var D = window.SM_DATA, F = window.SM_FORM;
  var $  = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var LS = 'soforge-music-design-v1';
  var LS_AUTH = 'soforge-music-auth-v1';
  var DEMO_EMAIL = 'listener@soforge.dev';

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

  /* 会话：与桌面端 / 手机端共用 soforge-music-auth-v1，形状保持
     { signedIn, method:'email', methodLabel, account, ts }，读→合并→写。 */
  var session = readLS(LS_AUTH);
  function saveSession(patch) {
    var out = readLS(LS_AUTH);
    Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
    session = out;
    try { localStorage.setItem(LS_AUTH, JSON.stringify(out)); } catch (e) { /* 隐私模式 */ }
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

  /* ------------------------ 占位链接 ------------------------ */
  function bindNav() {
    document.addEventListener('click', function (e) {
      var ph = e.target.closest('a[href="#"]');
      if (!ph) return;
      e.preventDefault();
      toast('设计稿占位：' + (ph.textContent.trim() || '该页面') + '正文不在本稿范围', 'i-info');
    });
  }

  /* ------------------------ 表单状态 ------------------------ */
  var form = $('#pane-email');
  var emailInput = $('#in-email');
  var sendBtn = $('#btnSendCode');
  var otpRoot = $('#otpSign');
  var termsBox = $('#in-terms');
  var submitBtn = $('#btnSignin');
  var fEmail = $('#f-email'), fCode = $('#f-code'), fTerms = $('#f-terms');
  var okBanner = $('#ok-code'), errBanner = $('#err-form');
  var otp = F.otp(otpRoot);
  var stopCode = null;
  var signing = false;
  var demoTimer = null;

  function emailRule(v) {
    return F.rules.email(String(v || '').trim());
  }
  function focusFirstBad() {
    var bad = $$('.field.is-invalid').filter(function (f) { return f.offsetWidth || f.offsetHeight; })[0];
    if (!bad) return;
    var t = bad.querySelector('.field__input, .otp__cell, input');
    if (t) t.focus();
  }
  function clearBanners() {
    okBanner.hidden = true;
    errBanner.hidden = true;
  }
  function showError(title, body, codeMsg) {
    $('#errFormTitle').textContent = title;
    $('#errFormBody').textContent = body;
    errBanner.hidden = false;
    if (codeMsg != null) {
      F.setErr(fCode, codeMsg);
      focusFirstBad();
    }
  }
  function stopCountdown(resetText) {
    if (stopCode) { stopCode(); stopCode = null; }
    if (resetText) {
      sendBtn.disabled = false;
      sendBtn.textContent = '获取验证码';
    }
  }
  function clearFieldState() {
    [fEmail, fCode, fTerms].forEach(function (f) {
      f.classList.remove('is-invalid', 'is-valid');
      var err = f.querySelector('.field__err span');
      if (err) err.textContent = '';
      var input = f.querySelector('.field__input, input, .otp');
      if (input) input.removeAttribute('aria-invalid');
    });
  }
  function resetForm(fillEmail) {
    if (demoTimer) { clearTimeout(demoTimer); demoTimer = null; }
    stopCountdown(true);
    clearBanners();
    clearFieldState();
    emailInput.value = fillEmail ? DEMO_EMAIL : '';
    otp.clear();
    termsBox.checked = false;
    signing = false;
    F.busy(submitBtn, false);
  }

  /* 发送验证码：先校验邮箱；成功态由真实后端决定，设计稿本地模拟 60 秒重发锁 */
  function sendCode() {
    if (sendBtn.disabled || signing) return;
    clearBanners();
    if (!F.setErr(fEmail, emailRule(emailInput.value))) { emailInput.focus(); return; }
    sendBtn.disabled = true;
    F.busy(sendBtn, true, '发送中…');
    setTimeout(function () {
      F.busy(sendBtn, false);
      var email = emailInput.value.trim();
      var masked = mask(email);
      $('#okCodeBody').textContent = '验证码已发送至 ' + masked + '，5 分钟内有效。';
      okBanner.hidden = false;
      stopCode = F.countdown(sendBtn, 60);
      var first = otpRoot.querySelector('.otp__cell');
      if (first) first.focus();
      toast('验证码已发送 · 60 秒后可重发', 'i-mail');
    }, 450);
  }

  function bindForm() {
    sendBtn.addEventListener('click', sendCode);
    emailInput.addEventListener('input', function () {
      if (fEmail.classList.contains('is-invalid')) F.setErr(fEmail, emailRule(this.value));
      if (!okBanner.hidden) okBanner.hidden = true;
    });
    emailInput.addEventListener('blur', function () {
      if (this.value.trim()) F.setErr(fEmail, emailRule(this.value));
    });
    otpRoot.addEventListener('input', function () {
      if (fCode.classList.contains('is-invalid')) {
        F.setErr(fCode, F.rules.code(otp.value()));
      }
    });
    termsBox.addEventListener('change', function () {
      if (termsBox.checked) F.setErr(fTerms, '');
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (signing) return;
      clearBanners();
      var email = emailInput.value.trim();
      var okEmail = F.setErr(fEmail, emailRule(email));
      var code = otp.value();
      var okCode = F.setErr(fCode, F.rules.code(code));
      var okTerms = F.setErr(fTerms, termsBox.checked ? '' : '请先阅读并同意协议');
      if (!okEmail || !okCode || !okTerms) {
        focusFirstBad();
        toast('还有 ' + ((!okEmail) + (!okCode) + (!okTerms)) + ' 项需要处理', 'i-alert');
        return;
      }
      signing = true;
      F.busy(submitBtn, true, '正在登录…');
      setTimeout(function () {
        signing = false;
        F.busy(submitBtn, false);
        if (code === '000000') {
          showError('验证码不正确或已过期', '请检查邮箱里的 6 位验证码，或重新获取后再试（设计稿走查样本：000000）。', '验证码不正确或已过期');
          toast('登录失败 · 验证码不正确或已过期', 'i-alert');
          return;
        }
        succeed('email', '邮箱验证码登录', mask(email));
      }, 900);
    });
  }

  /* ------------------------ 成功 / 会话 ------------------------ */
  var okLayer = null;
  function succeed(id, label, account) {
    saveSession({ signedIn: true, method: id, methodLabel: label, account: account, ts: Date.now() });
    $('#okMethod').textContent = label;
    $('#okAccount').textContent = account;
    okLayer.open();
  }

  /* ------------------------ 状态走查条 ------------------------ */
  function bindDemo() {
    $$('.demo-bar [data-state]').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('.demo-bar [data-state]').forEach(function (x) {
          x.setAttribute('aria-pressed', String(x === b));
        });
        resetForm(false);
        var st = b.dataset.state;
        if (st === 'invalid') {
          emailInput.value = 'not-an-email';
          F.setErr(fEmail, '邮箱格式不完整，检查拼写与域名');
          F.setErr(fCode, '验证码是 6 位数字');
          F.setErr(fTerms, '请先阅读并同意协议');
          emailInput.focus();
        } else if (st === 'sent') {
          emailInput.value = DEMO_EMAIL;
          $('#okCodeBody').textContent = '验证码已发送至 ' + mask(DEMO_EMAIL) + '，5 分钟内有效。';
          okBanner.hidden = false;
          stopCode = F.countdown(sendBtn, 60);
          var first = otpRoot.querySelector('.otp__cell');
          if (first) first.focus();
        } else if (st === 'server') {
          emailInput.value = DEMO_EMAIL;
          showError('验证码不正确或已过期', '请检查邮箱里的 6 位验证码，或重新获取后再试（设计稿走查样本：000000）。', '验证码不正确或已过期');
        } else if (st === 'busy') {
          F.remember(submitBtn);
          F.busy(submitBtn, true, '正在登录…');
          demoTimer = setTimeout(function () { signing = false; F.busy(submitBtn, false); }, 1800);
        } else if (st === 'done') {
          succeed('email', '邮箱验证码登录', mask(DEMO_EMAIL));
        }
      });
    });
  }

  /* ------------------------ 工具 ------------------------ */
  function mask(v) {
    v = String(v || '').trim();
    if (v.indexOf('@') > 0) return v.slice(0, 1) + '***' + v.slice(v.indexOf('@'));
    return v || DEMO_EMAIL;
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
    bindForm();
    bindDemo();
    if (session.signedIn) {
      toast('已在本设备登录 · ' + mask(session.account), 'i-check');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
