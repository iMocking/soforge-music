/* ==========================================================================
   SOFORGE MUSIC · Shared form helpers
   认证 / 账户页共用的行为件：伪二维码、密码强度、验证码分格、倒计时、
   提交中按钮态、对话框焦点陷阱。与 sprite.js 一样先于页面脚本加载。
   ========================================================================== */
window.SM_FORM = (function () {
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  /* 稳定散列：同一个 seed 永远画出同一张码，刷新不会跳 */
  function hash(str, salt) {
    var h = 2166136261 ^ (salt || 0);
    for (var i = 0; i < str.length; i++) {
      h = ((h ^ str.charCodeAt(i)) * 16777619) >>> 0;
    }
    return h >>> 0;
  }
  function rnd(state) {
    state = (state * 1664525 + 1013904223) >>> 0;
    return { s: state, v: (state >>> 8) / 16777216 };
  }

  /* ---------- 伪二维码（21×21，仅视觉形制，不可被扫描） ---------- */
  function qr(el) {
    var N = 21, seed = el.getAttribute('data-seed') || 'soforge', s = hash(seed, 7);
    var cells = [], inFinder = function (r, c) {
      return (r < 8 && c < 8) || (r < 8 && c >= N - 8) || (r >= N - 8 && c < 8);
    };
    var finder = function (r, c) {
      var rr = r >= N - 8 ? r - (N - 7) : r, cc = c >= N - 8 ? c - (N - 7) : c;
      var d = Math.max(Math.abs(rr - 3), Math.abs(cc - 3));
      return d === 3 || d <= 1;
    };
    for (var r = 0; r < N; r++) {
      for (var c = 0; c < N; c++) {
        var on;
        if (inFinder(r, c)) on = finder(r, c);
        else if (r === 6 || c === 6) on = (r + c) % 2 === 0;
        else if (r >= N - 9 && r <= N - 5 && c >= N - 9 && c <= N - 5) {
          var d2 = Math.max(Math.abs(r - (N - 7)), Math.abs(c - (N - 7)));
          on = d2 !== 1;
        } else {
          var st = rnd(s + r * 31 + c * 17); s = st.s;
          on = st.v > 0.52;
        }
        cells.push('<i class="' + (on ? 'on' : 'off') + '"></i>');
      }
    }
    var g = el.querySelector('.qr__grid');
    g.style.gridTemplateColumns = 'repeat(' + N + ', 1fr)';
    g.innerHTML = cells.join('');
    el.setAttribute('data-state', el.getAttribute('data-state') || 'live');
    el.setAttribute('aria-label', '登录二维码（设计稿占位形制，不可扫描）');
  }

  /* ---------- 密码强度 ---------- */
  var STRENGTH = [
    { text: '至少 8 个字符', tone: 'danger' },
    { text: '太弱 · 易被撞库', tone: 'danger' },
    { text: '一般 · 建议加符号', tone: 'warn' },
    { text: '较强', tone: 'accent' },
    { text: '很强', tone: 'ok' }
  ];
  function strength(pw) {
    pw = pw || '';
    if (!pw.length) return { level: 0, text: '未填写', tone: 'muted' };
    var kinds = 0;
    if (/[a-z]/.test(pw)) kinds++;
    if (/[A-Z]/.test(pw)) kinds++;
    if (/\d/.test(pw)) kinds++;
    if (/[^A-Za-z0-9]/.test(pw)) kinds++;
    var lv = 1;
    if (pw.length >= 8 && kinds >= 2) lv = 2;
    if (pw.length >= 10 && kinds >= 3) lv = 3;
    if (pw.length >= 14 && kinds >= 4) lv = 4;
    if (/^(?:\d+|[a-zA-Z]+)$/.test(pw) || /(.)\1{2,}/.test(pw) || /12345|qwerty|password/i.test(pw)) lv = 1;
    var out = STRENGTH[lv];
    return { level: lv, text: out.text, tone: out.tone };
  }

  /* ---------- 验证码分格输入 ---------- */
  function otp(root, opts) {
    opts = opts || {};
    var cells = [].slice.call(root.querySelectorAll('.otp__cell'));
    if (!cells.length) return { value: function () { return ''; } };
    function fire() { if (opts.onComplete) opts.onComplete(cells.map(function (c) { return c.value; }).join('')); }
    cells.forEach(function (c, i) {
      c.addEventListener('input', function () {
        c.value = c.value.replace(/\D/g, '').slice(0, 1);
        if (c.value && i < cells.length - 1) cells[i + 1].focus();
        if (cells.every(function (x) { return x.value; })) fire();
      });
      c.addEventListener('keydown', function (e) {
        if (e.key === 'Backspace' && !c.value && i > 0) { cells[i - 1].focus(); cells[i - 1].value = ''; e.preventDefault(); }
        if (e.key === 'ArrowLeft' && i > 0) { cells[i - 1].focus(); e.preventDefault(); }
        if (e.key === 'ArrowRight' && i < cells.length - 1) { cells[i + 1].focus(); e.preventDefault(); }
      });
      c.addEventListener('focus', function () { c.select(); });
    });
    root.addEventListener('paste', function (e) {
      var txt = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
      if (!txt) return;
      e.preventDefault();
      cells.forEach(function (c, i) { c.value = txt[i] || ''; });
      (cells[Math.min(txt.length, cells.length) - 1] || cells[0]).focus();
      if (txt.length >= cells.length) fire();
    });
    return {
      value: function () { return cells.map(function (c) { return c.value; }).join(''); },
      clear: function () { cells.forEach(function (c) { c.value = ''; }); }
    };
  }

  /* ---------- 发送倒计时 ---------- */
  function countdown(btn, secs, onEnd) {
    var left = secs, idle = btn.dataset.idleText || (btn.dataset.idleText = btn.textContent.trim());
    btn.disabled = true;
    var t = setInterval(tick, 1000);
    tick();
    function tick() {
      if (left <= 0) { stop(); btn.disabled = false; btn.textContent = idle; if (onEnd) onEnd(); return; }
      btn.textContent = left + 's 后重发';
      left--;
    }
    function stop() { clearInterval(t); }
    return stop;
  }

  /* ---------- 提交中：用自转环替换前导图标，宽度接近原样不跳 ---------- */
  function busy(btn, on, text) {
    if (!btn) return;
    if (!btn.dataset.label) btn.dataset.label = btn.textContent.trim();
    if (on) {
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      btn.innerHTML = '<i class="btn__spin" aria-hidden="true"></i><span>' +
        esc(text || btn.dataset.label) + '</span>';
    } else {
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
      btn.innerHTML = '';
      var label = text || btn.dataset.label;
      if (btn.dataset.idleHtml) btn.innerHTML = btn.dataset.idleHtml;
      else btn.appendChild(document.createTextNode(label));
    }
  }
  /* 记住带图标的按钮原始内容，busy(false) 才能还原回原样 */
  function remember(btn) { if (btn && !btn.dataset.idleHtml) btn.dataset.idleHtml = btn.innerHTML; }

  /* ---------- 校验 ---------- */
  var rules = {
    phone: function (v) { return /^1[3-9]\d{9}$/.test(v) ? '' : '请输入 11 位中国大陆手机号'; },
    email: function (v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? '' : '邮箱格式不完整，检查拼写与域名'; },
    code: function (v) { return /^\d{6}$/.test(v) ? '' : '验证码是 6 位数字'; },
    name: function (v) { return v.length >= 2 && v.length <= 20 ? '' : '昵称需 2–20 个字符'; },
    pwd: function (v) { return v.length >= 8 ? '' : '密码至少 8 个字符'; },
    agree: function (v) { return v ? '' : '请先阅读并同意协议'; }
  };
  function setErr(fieldEl, msg) {
    if (!fieldEl) return !msg;
    fieldEl.classList.toggle('is-invalid', !!msg);
    fieldEl.classList.toggle('is-valid', !msg && !!fieldEl.querySelector('.field__input'));
    /* 只写 span：直接命中 .field__err 会把内置的警示图标一起抹掉 */
    var err = fieldEl.querySelector('.field__err span') || fieldEl.querySelector('.field__err');
    if (err) err.textContent = msg || '';
    var input = fieldEl.querySelector('.field__input, input, .otp');
    if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    return !msg;
  }

  /* ---------- 对话框 / 浮层：焦点陷阱 + Esc + 归还焦点 ---------- */
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  function layer(el, opts) {
    opts = opts || {};
    var opener = null, keyHandler = null;
    function focusables() {
      return [].slice.call(el.querySelectorAll(FOCUSABLE)).filter(function (n) {
        return n.offsetWidth || n.offsetHeight || n.getClientRects().length;
      });
    }
    function open() {
      if (el.classList.contains('is-open')) return;
      opener = document.activeElement;
      el.classList.add('is-open');
      el.removeAttribute('hidden');
      if (opts.backdrop) { var bd = document.querySelector(opts.backdrop); if (bd) bd.classList.add('is-open'); }
      var target = el.querySelector('[data-autofocus]') || focusables()[0];
      if (target) target.focus();
      keyHandler = function (e) {
        if (e.key === 'Escape') { if (opts.onClose !== 'none') api.close(); }
        else if (e.key === 'Tab') {
          var f = focusables();
          if (!f.length) return;
          var first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
          else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
        }
      };
      document.addEventListener('keydown', keyHandler);
      if (opts.onOpen) opts.onOpen();
    }
    function close() {
      if (!el.classList.contains('is-open')) return;
      el.classList.remove('is-open');
      if (opts.backdrop) { var bd = document.querySelector(opts.backdrop); if (bd) bd.classList.remove('is-open'); }
      if (keyHandler) document.removeEventListener('keydown', keyHandler);
      /* 只归还给仍然可见的触发元素：面板切换后原焦点可能已随表单收起 */
      if (opener && document.contains(opener) && (opener.offsetWidth || opener.offsetHeight)) opener.focus();
      if (opts.onClose) opts.onClose();
    }
    var api = { open: open, close: close, toggle: function () { el.classList.contains('is-open') ? close() : open(); } };
    el.addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) close();
    });
    if (opts.dismiss) {
      document.addEventListener('click', function (e) {
        if (!el.classList.contains('is-open')) return;
        if (!e.target.closest(opts.dismiss)) close();
      });
    }
    return api;
  }

  return {
    esc: esc, hash: hash, qr: qr, strength: strength, otp: otp,
    countdown: countdown, busy: busy, remember: remember,
    rules: rules, setErr: setErr, layer: layer
  };
})();
