/* ==========================================================================
   SOFORGE MUSIC · Console 行为层
   无构建、无依赖：字符串模板 + 根节点事件委托 + hash 路由。
   两条硬规矩：
   1) 界面只说后端真能做的事；没有端点的动作一律 disabled 并给理由与缺口编号。
   2) 演示态（默认）不谎称连通；顶栏那颗灯的颜色必须说清它来自哪一次读数。
   ========================================================================== */
(function () {
  var D = window.SM_CDATA, F = window.SM_FORM, SD = window.SM_DATA;
  var esc = F.esc;
  var root = document.documentElement;
  var PREF_KEY = 'soforge-console-prefs-v1';

  /* ---------- 偏好 ---------- */
  var pref = {
    rail: 'full', pageSize: 20, mode: 'demo', base: 'http://127.0.0.1:9000',
    token: '', showToken: false, autoRefresh: false, sort: { k: 'ingestedAt', d: -1 },
    theme: '', accent: '', density: '', motion: ''
  };
  try { Object.assign(pref, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) { /* 坏了就用默认 */ }
  function save() { try { localStorage.setItem(PREF_KEY, JSON.stringify(pref)); } catch (e) {} }

  /* 后台没显式选过的外观轴，认领播放器页的选择，让三张稿子看起来是同一个产品。
     继承值不写进 pref：pref 只记后台自己的显式选择，否则第一次存盘就把播放器页当时的
     主题冻进后台键，之后在播放器页换肤再也传不过来。 */
  var FROM_PLAYER = (function () {
    var out = { theme: '', accent: '', density: '', motion: '', fx: '' };
    var p;
    try { p = JSON.parse(localStorage.getItem('soforge-music-design-v1') || '{}'); } catch (e) { return out; }
    out.theme = p.theme || ''; out.accent = p.accent || ''; out.density = p.density || '';
    /* 播放器页把 fx/motion 存成布尔（motion 为真＝关掉动效），这里换成 DOM 档位 */
    if (p.fx != null) out.fx = p.fx ? 'on' : 'off';
    if (p.motion != null) out.motion = p.motion ? 'off' : 'on';
    return out;
  })();

  /* 主题轴与播放器/手机版共用同一批 data-* 属性名，切换器写的是同一份语义 */
  var THEME = pref.theme || FROM_PLAYER.theme || root.dataset.theme || 'obsidian';
  var ACCENT = pref.accent || FROM_PLAYER.accent || root.dataset.accent || 'moonlight';
  var DENSITY = pref.density || FROM_PLAYER.density || root.dataset.density || 'normal';
  var MOTION = pref.motion || FROM_PLAYER.motion || root.dataset.motion || 'on';
  function applyPrefs() {
    root.dataset.theme = THEME; root.dataset.accent = ACCENT;
    root.dataset.density = DENSITY; root.dataset.motion = MOTION;
    if (FROM_PLAYER.fx) root.dataset.fx = FROM_PLAYER.fx;
    wrap.dataset.rail = pref.rail === 'min' ? 'min' : 'full';
  }

  /* ---------- 小工具 ---------- */
  function num(n) { return (n == null ? '—' : Number(n).toLocaleString('zh-CN')); }
  function bytes(n) {
    if (!n) return '—';
    var mb = n / 1048576;
    return (mb >= 1000 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(1) + ' MB');
  }
  function ago(iso) {
    if (!iso) return '—';
    var s = (D.now - new Date(iso)) / 1000;
    if (s < 45) return '刚刚';
    if (s < 3600) return Math.round(s / 60) + ' 分钟前';
    if (s < 86400) return Math.round(s / 3600) + ' 小时前';
    if (s < 86400 * 30) return Math.round(s / 86400) + ' 天前';
    return iso.slice(0, 10);
  }
  function hhmm(iso) { return iso ? iso.slice(11, 16) : '—'; }
  function hueFor(str) { var s = 0; for (var i = 0; i < str.length; i++) s = (s * 31 + str.charCodeAt(i)) >>> 0; return s % 360; }
  function ico(n, cls) { return '<svg class="' + (cls || '') + '" aria-hidden="true"><use href="#i-' + n + '"/></svg>'; }
  /* 长路径与对象键在窄列里会连着单词中间断开（internal/se rver/handle），在分隔符后留可断点 */
  function brk(s) { return esc(s).replace(/[\/_.\-]/g, function (c) { return c + '<wbr>'; }); }
  function srcMark(name) {
    return '<span class="src"><i style="--h:' + hueFor(name) + '" aria-hidden="true">' +
      esc(name.slice(0, 1).toUpperCase()) + '</i>' + esc(name) + '</span>';
  }
  /* 「这条数据没有端点」的可见标签——设计稿的诚实性装置 */
  function demoChip(gap, label) {
    var g = D.GAPS.filter(function (x) { return x.id === gap; })[0];
    return '<button class="badge badge--warn" data-act="gap" data-gap="' + gap + '" ' +
      'title="' + esc(g ? g.t : gap) + '">' + ico('alert') + esc(label || ('演示数据 · 无端点 ' + gap)) + '</button>';
  }
  function stateBadge(t) {
    if (t.objectKey) return '<span class="badge badge--ok">' + ico('check') + '已入库</span>';
    if (t.source === 'meting') return '<span class="badge badge--danger">' + ico('ban') + '条款不明</span>';
    if (t.source === 'itunes') return '<span class="badge badge--warn">' + ico('clock') + '仅试听</span>';
    return '<span class="badge">' + ico('inbox') + '仅镜像</span>';
  }

  /* ---------- 提示条（aria-live，3–5s 自动收） ---------- */
  var toastWrap;
  function toast(text, kind, ms) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' toast--' + kind : '');
    el.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
    el.innerHTML = ico(kind === 'bad' ? 'alert' : kind === 'warn' ? 'alert' : 'check') + '<span>' + esc(text) + '</span>';
    toastWrap.appendChild(el);
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { el.remove(); }, 400);
    }, ms || 3800);
  }

  /* ---------- 视图名册 ---------- */
  var VIEWS = [
    { id: 'overview', t: '总览', icon: 'disc', grp: '运营' },
    { id: 'ingest', t: '入库', icon: 'download', grp: '运营' },
    { id: 'library', t: '曲库', icon: 'library', grp: '运营', n: function () { return D.tracks.filter(function (t) { return t.objectKey; }).length; } },
    { id: 'sources', t: '音源', icon: 'globe', grp: '配置' },
    { id: 'users', t: '用户与角色', icon: 'user', grp: '配置' },
    { id: 'diag', t: '请求诊断', icon: 'slider', grp: '排障' },
    { id: 'backlog', t: '能力缺口', icon: 'flag', grp: '排障', n: function () { return D.GAPS.length; } },
    { id: 'settings', t: '外观与连接', icon: 'palette', grp: '排障' }
  ];
  var view = (location.hash || '#/overview').slice(2);
  if (!VIEWS.some(function (v) { return v.id === view; })) view = 'overview';

  /* ---------- 现读状态 ---------- */
  var live = {
    health: D.HEALTH, ready: D.READY, stats: D.STATS, sources: null, connected: false, pending: false,
    fetchedAt: null, probe: null, selected: {}, q: '', filters: { source: 'all', state: 'in', loss: 'all' }, page: 1,
    gapFilter: 'all', jobLog: [], sheetId: null
  };
  function sources() {
    if (live.sources) return live.sources;
    return D.PROVIDERS.map(function (p) { return { name: p.name, ingestible: p.ingestible, attribution: p.attribution }; });
  }

  /* =================== 外壳 =================== */
  var wrap, main, railEl, headEl, lastFocus;

  function renderRail() {
    var groups = {}, order = [];
    VIEWS.forEach(function (v) { if (!groups[v.grp]) { groups[v.grp] = []; order.push(v.grp); } groups[v.grp].push(v); });
    var html = order.map(function (g) {
      return '<div class="crail__grp"><div class="crail__lg">' + esc(g) + '</div>' +
        groups[g].map(function (v) {
          var n = v.n ? v.n() : null;
          return '<a class="cnav" href="#/' + v.id + '"' + (v.id === view ? ' aria-current="page"' : '') + '>' +
            ico(v.icon) + '<span class="crail__txt">' + esc(v.t) + '</span>' +
            (n != null ? '<span class="cnav__n">' + num(n) + '</span>' : '') + '</a>';
        }).join('') + '</div>';
    }).join('');
    return html;
  }

  function healthTone() {
    /* 演示模式绝不把灯点亮成「正常」——那盏灯代表一次真实读数，不是意图。 */
    if (pref.mode !== 'live') return { s: 'warn', t: '演示模式：未向后端发过请求' };
    if (live.pending) return { s: 'ping', t: '三条只读端点在飞，等回包' };
    if (!live.connected) return { s: 'down', t: '实连模式：还没有成功的读数，或 CORS / 服务未起' };
    var deps = live.health.deps || {};
    var bad = Object.keys(deps).filter(function (k) { return !deps[k]; });
    return bad.length ? { s: 'down', t: bad.join('、') + ' 未就绪' } : { s: 'up', t: 'deps 全为 true（含 ' + hhmm(live.health.time || '') + ' 读数）' };
  }

  function renderHead() {
    var h = healthTone();
    var v = VIEWS.filter(function (x) { return x.id === view; })[0];
    var tok = pref.token ? '已带凭据 · ' + pref.token.slice(0, 6) + '…' : '未设凭据（admin 端点会 401）';
    return '<div class="crumbs">' + ico('folder') + '<span>运营后台</span>' + ico('chevron-right') +
      '<b>' + esc(v ? v.t : view) + '</b></div>' +
      '<div class="chead__spacer"></div>' +
      '<span class="envchip" title="读数来源：' + esc(h.t) + '"><i class="dot" data-state="' + h.s + '"></i>' +
      esc(h.s === 'up' ? 'API 正常' : h.s === 'down' ? 'API 降级' : h.s === 'ping' ? '读取中…' : '演示模式') + '</span>' +
      '<span class="envchip" title="演示用的前端与真后端的端口约定，见 config/config.yaml">' + ico('globe') + esc(pref.mode === 'live' ? '实连' : '离线') + ' · 9000</span>' +
      '<button class="btn btn--sm btn--ghost" data-act="refresh">' + ico('refresh') + '刷新读数</button>' +
      '<span class="cmore" id="me-wrap"><button class="envchip envchip--btn" data-act="more-me" aria-haspopup="true" aria-expanded="false">' + ico('shield') +
      'admin<span class="u-sub">' + esc(pref.mode === 'live' ? '实连' : '离线') + '</span>' + ico('chevron-down') + '</button>' +
      '<div class="menu" id="menu-me" role="menu" aria-label="当前会话">' +
      '<div class="menu__head">这次会话</div>' +
      '<div class="menu__item" style="cursor:default">' + ico('shield') + '<span>令牌里的角色 <b>admin</b><br><span class="u-sub">' + esc(tok) + '</span></span></div>' +
      '<div class="menu__sep"></div>' +
      '<button class="menu__item" data-act="goto" data-view="settings">' + ico('palette') + '外观与连接</button>' +
      '<button class="menu__item" data-act="goto" data-view="diag">' + ico('slider') + '请求诊断</button>' +
      '<button class="menu__item" data-act="clear-token">' + ico('logout') + '清除本地令牌</button>' +
      '</div></span>';
  }

  /* =================== 表格引擎 =================== */
  function rows() {
    var f = live.filters;
    return D.tracks.filter(function (t) {
      if (f.source !== 'all' && t.source !== f.source) return false;
      if (f.state === 'in' && !t.objectKey) return false;
      if (f.state === 'out' && t.objectKey) return false;
      if (f.loss === 'yes' && !t.lossless) return false;
      if (f.loss === 'no' && t.lossless) return false;
      if (live.q) {
        var q = live.q.toLowerCase();
        if ((t.title + t.artist + t.album + t.externalId + t.objectKey).toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      var k = pref.sort.k, x = a[k], y = b[k];
      if (x == null && y == null) return 0;
      if (x == null) return 1; if (y == null) return -1;
      if (typeof x === 'string') return pref.sort.d * x.localeCompare(y, 'zh-CN');
      return pref.sort.d * (x - y);
    });
  }
  function pageCount(n) { return Math.max(1, Math.ceil(n / pref.pageSize)); }
  function pageRows() {
    var all = rows();
    if (live.page > pageCount(all.length)) live.page = 1;
    return all.slice((live.page - 1) * pref.pageSize, live.page * pref.pageSize);
  }
  var COLS = [
    { k: 'title', t: '曲目', w: '', sort: true },
    { k: 'album', t: '专辑 / 歌手', sort: true },
    { k: 'source', t: '源', sort: true },
    { k: 'externalId', t: '远端 ID' },
    { k: 'objectKey', t: '入库状态', sort: false },
    { k: 'duration', t: '时长', n: true, sort: true },
    { k: 'bitrateKbps', t: '规格', sort: true },
    { k: 'sizeMB', t: '体积', n: true, sort: true },
    { k: 'playCount', t: '播放', n: true, sort: true },
    { k: 'ingestedAt', t: '入库于', sort: true }
  ];

  function tableHTML(kind) {
    var all = rows(), page = pageRows();
    var sel = Object.keys(live.selected).filter(function (k) { return live.selected[k]; });
    var head = '<th class="u-chk"><span class="check"><input type="checkbox" data-act="pick-page"' +
      (page.length && page.every(function (t) { return live.selected[t.id]; }) ? ' checked' : '') +
      ' aria-label="全选本页 ' + page.length + ' 条（当前筛选结果）"></span></th>' +
      COLS.map(function (c) {
        var on = pref.sort.k === c.k;
        return '<th' + (on ? ' aria-sort="' + (pref.sort.d < 0 ? 'descending' : 'ascending') + '"' : '') +
          (c.sort ? '' : ' data-static') + '>' +
          (c.sort
            ? '<button data-act="sort" data-k="' + c.k + '">' + esc(c.t) + ico('chevron-down') + '</button>'
            : '<span>' + esc(c.t) + '</span>') + '</th>';
      }).join('') +
      '<th class="u-ctl" data-static><span class="visually-hidden">操作</span></th>';
    var body = page.length ? page.map(function (t) {
      return '<tr data-id="' + t.id + '" tabindex="0" aria-selected="' + (!!live.selected[t.id]) + '">' +
        '<td class="u-chk" data-h="选择"><span class="check"><input type="checkbox" data-act="pick" data-id="' + t.id + '"' +
        (live.selected[t.id] ? ' checked' : '') + ' aria-label="选择《' + esc(t.title) + '》"></span></td>' +
        '<td class="u-main" data-h="曲目"><b>' + esc(t.title) + '</b><span>' + esc(t.license) + '</span></td>' +
        '<td class="u-main" data-h="专辑"><b>' + esc(t.album) + '</b><span>' + esc(t.artist) + '</span></td>' +
        '<td data-h="源">' + srcMark(t.source) + '</td>' +
        '<td data-h="远端 ID"><span class="u-id">' + esc(t.externalId) + '</span></td>' +
        '<td data-h="状态">' + stateBadge(t) + '</td>' +
        '<td class="u-num" data-h="时长">' + D.mmss(t.duration) + '</td>' +
        '<td data-h="规格"><span class="spec-line">' + (t.lossless
          ? esc(t.bitDepth + 'bit/' + (t.sampleRate / 1000) + 'kHz')
          : esc(t.bitrateKbps + 'kbps')) + '</span></td>' +
        '<td class="u-num" data-h="体积">' + (t.objectKey ? t.sizeMB.toFixed(1) + ' MB' : '—') + '</td>' +
        '<td class="u-num" data-h="播放">' + num(t.playCount) + '</td>' +
        '<td data-h="入库于"><span class="u-id" title="' + esc(t.ingestedAt || '') + '">' + ago(t.ingestedAt) + '</span></td>' +
        '<td class="u-ctl"><button class="icon-btn icon-btn--sm icon-btn--ghost" data-act="open" data-id="' + t.id + '" ' +
        'aria-label="查看《' + esc(t.title) + '》详情">' + ico('chevron-right') + '</button></td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="' + (COLS.length + 2) + '"><div class="empty">' + ico('search') +
      '<p>这个数据集里没有符合条件的曲目。换个关键词，或清空筛选；另一个数据集在上面的分段里。</p>' +
      '<button class="btn btn--sm btn--ghost" data-act="clear-filters">清空筛选</button></div></td></tr>';

    return '<div class="cpanel">' +
      '<div class="cpanel__head"><span class="cpanel__t">' + esc(kind === 'mirror' ? '未入库镜像' : '已入库音频') + '</span>' +
      (kind === 'mirror' ? demoChip('G-2', '本页取不到 · 由 /catalog/tracks 拼') : '') +
      '<span class="cpanel__x">' + all.length + ' / ' + D.tracks.length + ' 行</span></div>' +
      toolbarHTML() +
      '<div class="cscroll"><table class="wt"><caption>列名在纵向滚动时保持可见；点列名切换排序方向。</caption><thead><tr>' + head + '</tr></thead>' +
      '<tbody>' + body + '</tbody></table></div>' +
      paginatorHTML(all.length) + '</div>' +
      bulkHTML(sel.length, page);
  }

  function toolbarHTML() {
    var f = live.filters;
    function opt(v, cur, label) { return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; }
    var pills = '';
    if (live.q) pills += pill('关键词：' + live.q, 'clear-q');
    if (f.source !== 'all') pills += pill('源：' + f.source, 'clr-source');
    if (f.loss !== 'all') pills += pill('规格：' + (f.loss === 'yes' ? '无损' : '有损'), 'clr-loss');
    function pill(txt, act) {
      return '<span class="cfilt__on">' + esc(txt) + '<button data-act="' + act + '" aria-label="移除筛选 ' + esc(txt) + '">' + ico('close') + '</button></span>';
    }
    return '<div class="ctool">' +
      '<span class="csearch">' + ico('search') +
      '<input id="c-q" type="search" placeholder="搜标题 / 歌手 / 远端 ID / 对象键（本地过滤）" value="' + esc(live.q) + '" aria-label="筛选曲目"></span>' +
      '<label class="cfilt">源<select data-act="f-source" aria-label="按音源筛选">' +
      opt('all', f.source, '全部') + D.PROVIDERS.map(function (p) { return opt(p.name, f.source, p.name); }).join('') + '</select></label>' +
      '<label class="cfilt">规格<select data-act="f-loss" aria-label="按音质规格筛选">' +
      opt('all', f.loss, '全部') + opt('yes', f.loss, '无损') + opt('no', f.loss, '有损') + '</select></label>' +
      pills +
      '<span class="ctool__sp"></span>' +
      '<button class="btn btn--sm btn--ghost" data-act="export">' + ico('download') + '导出 CSV</button>' +
      '<span class="cmore" id="table-wrap"><button class="btn btn--sm btn--ghost" data-act="more-table" aria-haspopup="true" aria-expanded="false">' + ico('more') + '更多</button>' +
      '<div class="menu" id="menu-table" role="menu" aria-label="表格更多操作">' +
      '<div class="menu__head">列与动作</div>' +
      '<button class="menu__item" data-act="refresh">' + ico('refresh') + '重读 admin/tracks</button>' +
      '<button class="menu__item" data-act="pick-page-toggle">' + ico('check') + '全选本页 ' + pageRows().length + ' 条</button>' +
      '<button class="menu__item" data-act="goto" data-view="diag">' + ico('slider') + '看这条请求的原始响应</button>' +
      '<div class="menu__sep"></div>' +
      '<button class="menu__item" data-act="need" data-gap="G-1" aria-disabled="true">' + ico('trash') + '批量下架<span class="badge">G-1</span></button>' +
      '<button class="menu__item" data-act="need" data-gap="G-2" aria-disabled="true">' + ico('history') + '按时间范围取全库<span class="badge">G-2</span></button>' +
      '</div></span></div>';
  }

  function paginatorHTML(total) {
    var pc = pageCount(total), p = live.page;
    var from = total ? (p - 1) * pref.pageSize + 1 : 0;
    var to = Math.min(p * pref.pageSize, total);
    var nums = '';
    for (var i = 1; i <= pc; i++) {
      if (pc > 7 && i > 2 && i < pc - 1 && Math.abs(i - p) > 1) {
        if (i === 3 || i === pc - 2) nums += '<span class="cpage__n">…</span>';
        continue;
      }
      nums += '<button class="cnum" data-act="page" data-n="' + i + '"' + (i === p ? ' aria-current="true"' : '') + '>' + i + '</button>';
    }
    return '<div class="cpage"><span class="cpage__n">第 ' + from + '–' + to +
      ' 条 / 共 ' + total + ' 条（本地切片）</span><span class="cpage__sp"></span>' +
      '<label class="cfilt">每页<select data-act="page-size">' +
      [10, 20, 50, 100].map(function (n) { return '<option value="' + n + '"' + (n === pref.pageSize ? ' selected' : '') + '>' + n + '</option>'; }).join('') +
      '</select></label>' +
      '<button class="cnum" data-act="page" data-n="' + (p - 1) + '"' + (p <= 1 ? ' disabled' : '') + ' aria-label="上一页">‹</button>' +
      nums +
      '<button class="cnum" data-act="page" data-n="' + (p + 1) + '"' + (p >= pc ? ' disabled' : '') + ' aria-label="下一页">›</button></div>';
  }

  function bulkHTML(n, page) {
    return '<div class="cbulk"' + (n ? '' : ' hidden') + ' role="region" aria-label="批量操作">' +
      '<span class="cbulk__n">已选 ' + n + ' 项 / 本页 ' + page.length + ' 条</span>' +
      '<span class="cbulk__sp"></span>' +
      '<span class="cnoapi" style="display:inline-flex;gap:8px;align-items:center">' +
      '<button class="btn btn--sm" data-act="need" data-gap="G-3" aria-disabled="true">' + ico('download') + '批量入库</button>' +
      '<button class="btn btn--sm btn--danger-quiet" data-act="need" data-gap="G-1" aria-disabled="true">' + ico('trash') + '批量下架</button>' +
      '</span>' +
      '<button class="btn btn--sm btn--quiet" data-act="unpick">取消选择</button></div>';
  }

  /* =================== 视图 =================== */
  function kpi(l, i, n, sub, tone) {
    return '<div class="ckpi"' + (tone ? ' data-tone="' + tone + '"' : '') + '>' +
      '<span class="ckpi__l">' + ico(i) + esc(l) + '</span>' +
      '<span class="ckpi__n">' + n + '</span>' +
      '<span class="ckpi__d">' + sub + '</span></div>';
  }
  var sparkSeq = 0;
  function spark(label, data) {
    var w = 100, h = 100, pad = 1.8;
    var mx = Math.max.apply(null, data), mn = Math.min.apply(null, data);
    var id = 'spark-' + (++sparkSeq);
    var pts = data.map(function (v, i) {
      return [pad + i / (data.length - 1) * (w - pad * 2), h - ((v - mn) / ((mx - mn) || 1)) * (h * .82) - h * .06];
    });
    var line = pts.map(function (p) { return p[0].toFixed(2) + ',' + p[1].toFixed(2); }).join(' ');
    var area = line + ' ' + (w - pad).toFixed(2) + ',' + h + ' ' + pad.toFixed(2) + ',' + h;
    var last = pts[pts.length - 1];
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" role="img" aria-labelledby="' + id + '">' +
      '<title id="' + id + '">' + esc(label) + '：最近 ' + data.length + ' 天，区间 ' + mn + '–' + mx + '，最新 ' + data[data.length - 1] + '</title>' +
      '<polyline class="area" points="' + area + '"/>' +
      '<polyline class="line" points="' + line + '" vector-effect="non-scaling-stroke"/>' +
      '</svg>' +
      /* 端点画在 svg 里会被 preserveAspectRatio=none 拉成椭圆，改由定位的 HTML 圆点承担 */
      '<i class="cspark__dot" aria-hidden="true" style="left:' + last[0].toFixed(2) + '%;top:' + last[1].toFixed(2) + '%"></i>';
  }

  function vOverview() {
    var c = live.stats.counts, h = live.health;
    var depKeys = ['postgres', 'redis', 'rustfs', 'login'];
    var depNames = { postgres: 'PostgreSQL', redis: 'Redis', rustfs: 'RustFS 对象存储', login: '认证服务（SMTP）' };
    var ing = c['tracks:audius'] || 0, total = c.tracksTotal || 1;
    var pct = Math.round(ing / total * 100);
    return head('总览', '把三条只读端点的读数拼在一起看：/healthz 说进程活不活，/readyz 说依赖通不通，/stats 说库里有多少。三者互不覆盖。',
      [{ t: '重读三端点', act: 'refresh', icon: 'refresh', primary: true }]) +
      '<div class="banner banner--warn">' + ico('info') +
      '<div class="banner__body"><div class="banner__title">/healthz 只回答「客户端初始化了吗」</div>' +
      'deps 的四个布尔来自构造期注入（server.go:148-158），PG 掉线但连接对象还在时它仍是 up。真要看连通性读 /readyz，它只探 PG 与 Redis，不探 RustFS。</div>' +
      '<div class="banner__act"><button class="btn btn--sm btn--ghost" data-act="probe" data-path="/readyz">探一次 /readyz</button></div></div>' +

      '<div class="ckpis">' +
      kpi('已入库音频', 'check', num(c.ingested) + '<small>条</small>', 'object_key 非空，可直接播自家桶') +
      kpi('曲库镜像', 'library', num(c.tracksTotal) + '<small>条</small>',
        '<span class="ckpi__trend" data-dir="up">+' + pct + '% 入库率</span>') +
      kpi('注册用户', 'user', num(c.users), '含未验证邮箱 ' + D.USERS.filter(function (u) { return !u.emailVerified; }).length + ' 位') +
      kpi('收藏总数', 'heart', num(c.favorites), '') +
      kpi('出站模式', 'globe', esc(live.stats.egress), live.stats.egress === 'proxy' ? '海外源经代理出网' : '国内直连，不中转', live.stats.egress === 'proxy' ? 'warn' : null) +
      kpi('启用音源', 'sparkle', num(h.providers.length), '可入库 ' + sources().filter(function (s) { return s.ingestible; }).length + ' 个') +
      '</div>' +

      '<div class="cchart">' +
      panel('入库量 · 近 30 天', demoChip('G-13'), '<div class="cspark">' + spark('入库量', D.TREND.ingested) + axisLabels(D.TREND.ingested) + '</div>' +
        '<div class="ckpi__d" style="margin-top:8px">后端没有时间序列端点，这条线是演示形状。真要画，得先有按日聚合。</div>') +
      panel('依赖健康', '', '<div class="cdeps">' + depKeys.map(function (k) {
        var ok = h.deps[k];
        return '<div class="cdep" data-ok="' + (ok ? 1 : 0) + '">' + ico(ok ? 'verified' : 'alert') +
          '<span class="cdep__v">' + esc(depNames[k]) + '</span>' +
          '<span class="badge badge--' + (ok ? 'ok' : 'danger') + '">' + (ok ? '已初始化' : '不可用') + '</span>' +
          '<span class="cdep__k" title="/healthz 的 deps.' + k + '">deps.' + k + '</span></div>';
      }).join('') + '</div>' +
        '<div class="cdeps" style="margin-top:12px">' +
        '<div class="cdep" data-ok="1">' + ico('check') + '<span class="cdep__v">/readyz</span><span class="badge badge--ok">' + esc(live.ready.status) + '</span><span class="cdep__k">2s 超时 Ping</span></div>' +
        '</div>') +
      '</div>' +

      '<div class="cchart">' +
      panel('播放量 · 近 30 天', demoChip('G-13'), '<div class="cspark">' + spark('播放量', D.TREND.plays) + axisLabels(D.TREND.plays) + '</div>') +
      panel('新增注册 · 近 30 天', demoChip('G-13'), '<div class="cspark">' + spark('新增注册', D.TREND.users) + axisLabels(D.TREND.users) + '</div>') +
      '</div>' +

      panel('按源分布', '', '<div class="cbullets">' +
        D.PROVIDERS.map(function (p) {
          var n = c['tracks:' + p.name] || 0;
          var w = Math.round(n / total * 100);
          return '<div class="cbullet" data-state="' + (p.enabled ? (p.ingestible ? 'ok' : 'warn') : 'bad') + '">' +
            '<div class="cbullet__t">' + srcMark(p.name) +
            (p.enabled ? '' : '<span class="badge">未启用</span>') +
            (p.ingestible ? '<span class="badge badge--accent">可入库</span>' : '<span class="badge">禁止整段转存</span>') +
            '<b>' + num(n) + '</b></div>' +
            '<div class="cbullet__bar"><i style="width:' + w + '%"></i><u style="left:' + Math.min(100, w + 8) + '%"></u></div>' +
            '</div>';
        }).join('') + '</div>') +

      panel('最近入库作业', demoChip('G-3', '演示 · 无任务表'), jobsTable(D.JOBS));
  }

  function axisLabels(data) {
    return '<div class="spec-line" style="justify-content:space-between;margin-top:6px">' +
      '<span>' + esc(D.DAY_LABELS[0]) + '</span><span>峰值 ' + num(Math.max.apply(null, data)) + '</span>' +
      '<span>' + esc(D.DAY_LABELS[D.DAY_LABELS.length - 1]) + '</span></div>';
  }

  function jobsTable(jobs) {
    var st = { done: ['ok', 'check', '完成'], skip: ['warn', 'clock', '已存在'], fail: ['danger', 'alert', '失败'], run: ['accent', 'refresh', '进行中'] };
    return '<table class="wt"><thead><tr><th data-static><span>作业</span></th><th data-static><span>状态</span></th>' +
      '<th data-static><span>对象键</span></th><th data-static><span>字节</span></th><th data-static><span>耗时</span></th><th data-static><span>说明</span></th></tr></thead><tbody>' +
      jobs.map(function (j) {
        var s = st[j.state];
        return '<tr><td class="u-id">' + esc(j.id) + '<br>' + srcMark(j.src) + '</td>' +
          '<td><span class="badge badge--' + s[0] + '">' + ico(s[1]) + s[2] + '</span></td>' +
          '<td><span class="u-id">' + brk(j.src === 'audius' && j.state === 'done' ? 'audio/' + j.src + '/' + j.ext + '.flac' : '—') + '</span></td>' +
          '<td class="u-num">' + bytes(j.bytes) + '</td>' +
          '<td class="u-num">' + (j.ms ? j.ms + ' ms' : '—') + '</td>' +
          '<td><span class="spec-line">' + esc(j.msg || '—') + (j.http ? ' <span class="u-id">HTTP ' + j.http + (j.code ? ' / code=' + j.code : '') + '</span>' : '') + '</span></td></tr>';
      }).join('') + '</tbody></table>';
  }

  function head(t, d, acts) {
    return '<div class="ctitle"><div><h2 class="ctitle__h">' + esc(t) + '</h2>' +
      '<p class="ctitle__d">' + d + '</p></div>' +
      '<div class="ctitle__act">' + (acts || []).map(function (a) {
        return '<button class="btn btn--sm ' + (a.primary ? 'btn--primary' : 'btn--ghost') + '" data-act="' + a.act + '"' +
          (a.gap ? ' data-gap="' + a.gap + '" aria-disabled="true"' : '') + '>' + ico(a.icon) + esc(a.t) + '</button>';
      }).join('') + '</div></div>';
  }
  function panel(title, extra, inner, flush) {
    return '<div class="cpanel' + (flush ? ' cpanel--flush' : '') + '">' +
      '<div class="cpanel__head"><span class="cpanel__t">' + esc(title) + '</span>' +
      (extra || '') + '</div><div class="cpanel__body">' + inner + '</div></div>';
  }

  /* ---------- 入库 ---------- */
  function vIngest() {
    var can = D.PROVIDERS.filter(function (p) { return p.enabled && p.ingestible; }).map(function (p) { return p.name; });
    var cand = D.tracks.filter(function (t) { return !t.objectKey; });
    return head('入库', 'ingest 是唯一把外部音频写进自家桶的入口，强制作许可校验。它是同步请求：一条几十 MB 的音频会占住这次 HTTP 到 10 分钟量级。',
      [{ t: '查看端点契约', act: 'goto', icon: 'slider', view: 'diag' }]) +
      '<div class="cnote">' + ico('info') + '<div><b>先定条款，再决定 Ingestible()。</b>界面上可点入库的只有许可允许的源：' +
      can.map(esc).join('、') + '。其余源的按钮禁用并写明原因，而不是点了以后回一句「失败」。</div></div>' +

      panel('单条入库', '', '<div class="cform">' +
        '<div class="cform__row">' +
        '<label class="field"><span class="field__label">音源 source</span>' +
        '<span class="select__wrap">' +
        '<select class="select" id="in-source">' +
        D.PROVIDERS.map(function (p) {
          return '<option value="' + p.name + '"' + (p.enabled ? '' : ' disabled') + '>' + esc(p.name) +
            (p.enabled ? '' : '（未启用）') + '</option>';
        }).join('') + '</select>' + ico('chevron-down') + '</span>' +
        '<span class="field__hint">未启用的源在后端会直接 400「音源 %q 未启用」。</span></label>' +
        '<label class="field"><span class="field__label">远端 ID（source 内唯一）</span>' +
        '<input class="field__input" id="in-id" placeholder="例：3QkR7mVdLpQw" autocomplete="off">' +
        '<span class="field__hint">对应请求体里的 id；落库后它会变成 externalId。</span></label>' +
        '</div>' +
        '<label class="field"><span class="field__label">完整曲目 JSON（后端按它判许可）</span>' +
        '<textarea class="field__input" id="in-json" rows="6" spellcheck="false" aria-label="曲目 JSON"></textarea>' +
        '<span class="field__err">' + ico('alert') + '<span></span></span>' +
        '<span class="field__hint">至少要有 source 与 id；previewOnly 与许可字段决定能不能整段转存。缺字段会 400。</span></label>' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<button class="btn btn--primary" id="in-run">' + ico('download') + '入库这一条</button>' +
        '<button class="btn btn--ghost btn--sm" data-act="fill-sample">' + ico('sparkle') + '填一段合法示例</button>' +
        '<button class="btn btn--quiet btn--sm" data-act="fill-veto">' + ico('ban') + '填一段会被拒的（itunes）</button>' +
        '</div>' +
        '<div id="in-out"></div>' +
        '</div>') +

      panel('候选（搜索结果里挑，而不是手抄 ID）', '',
        '<div class="cscroll" style="max-height:420px"><table class="wt"><thead><tr>' +
        ['曲目', '源', '许可', '入库可行性', '动作'].map(function (h, i) {
          return '<th data-static><span>' + h + '</span></th>';
        }).join('') + '</tr></thead><tbody>' +
        cand.map(function (t) {
          var p = D.PROVIDERS.filter(function (x) { return x.name === t.source; })[0];
          var ok = p && p.enabled && p.ingestible;
          return '<tr><td class="u-main"><b>' + esc(t.title) + '</b><span>' + esc(t.artist) + ' · ' + esc(t.album) + '</span></td>' +
            '<td>' + srcMark(t.source) + '</td>' +
            '<td><span class="u-id">' + esc(t.license) + '</span></td>' +
            '<td>' + (ok ? '<span class="badge badge--ok">' + ico('check') + '允许转存</span>'
              : '<span class="badge badge--danger">' + ico('ban') + (p && p.enabled ? '条款禁止' : '源未启用') + '</span>') + '</td>' +
            '<td class="u-ctl"><button class="btn btn--sm btn--ghost" data-act="fill" data-id="' + t.id + '"' +
            (ok ? '' : ' aria-disabled="true"') + '>' + ico('download') + '填入</button></td></tr>';
        }).join('') + '</tbody></table></div>');
  }

  /* ---------- 曲库 ---------- */
  function vLibrary() {
    return head('曲库', 'admin/tracks 只返回 object_key 非空的行，按 ingested_at 倒序，limit 上限 200、没有 offset。因此这里的翻页与排序是本次抓回结果的本地行为，不是服务端游标。',
      [{ t: '重读 admin/tracks', act: 'refresh', icon: 'refresh', primary: true },
       { t: '按时间范围取全库', act: 'need', icon: 'history', gap: 'G-2' }]) +
      '<div class="ctool" role="group" aria-label="数据集">' +
      segBtn('library', 'in', '已入库音频', D.tracks.filter(function (t) { return t.objectKey; }).length) +
      segBtn('library', 'mirror', '未入库镜像', D.tracks.filter(function (t) { return !t.objectKey; }).length) +
      '<span class="ctool__sp"></span>' +
      '<span class="ckbd">' + ico('info') + '镜像行来自 /catalog/tracks，后台没有对应 admin 列表端点</span>' +
      '</div>' +
      tableHTML(live.filters.state === 'in' ? 'in' : 'mirror');
  }
  function segBtn(group, id, label, n) {
    var on = (group === 'library' && live.filters.state === (id === 'mirror' ? 'out' : 'in'));
    return '<button class="segmented__btn" data-act="seg" data-kind="' + id + '" aria-selected="' + on + '">' +
      esc(label) + '<span class="badge badge--tally">' + n + '</span></button>';
  }

  /* ---------- 音源 ---------- */
  function vSources() {
    return head('音源', '配置真源是 config.yaml 的 music.providers 块。/sources 只读地把生效结果报出来；改这里任何一项都要改文件并重启进程。',
      [{ t: '重读 /sources', act: 'refresh', icon: 'refresh', primary: true }]) +
      '<div class="cnote">' + ico('alert') + '<div>没有热更新端点（G-7）。下面的开关是<b>只读状态展示</b>，' +
      '点它会给你可复制的 yaml 片段，而不是假装已生效。</div></div>' +
      '<div class="ckpis">' + D.PROVIDERS.map(function (p) {
        return '<div class="ckpi" data-tone="' + (p.enabled ? (p.ingestible ? '' : 'warn') : 'bad') + '">' +
          '<span class="ckpi__l">' + ico('globe') + esc(p.name) + '</span>' +
          '<span style="display:flex;gap:6px;flex-wrap:wrap;margin:4px 0">' +
          (p.enabled ? '<span class="badge badge--ok">' + ico('check') + '已启用</span>' : '<span class="badge badge--danger">' + ico('ban') + '未启用</span>') +
          (p.ingestible ? '<span class="badge badge--accent">' + ico('download') + '可入库</span>' : '<span class="badge">' + ico('clock') + '仅元数据/试听</span>') +
          '</span>' +
          '<span class="ckpi__d">' + esc(p.role) + ' — ' + esc(p.why) + '</span>' +
          '<span class="cdep__k" style="margin:6px 0 0">' + esc(p.base) + '</span>' +
          '<div style="margin-top:auto;padding-top:10px;display:flex;gap:6px;flex-wrap:wrap">' +
          '<button class="btn btn--sm btn--ghost" data-act="yaml" data-src="' + p.name + '">' + ico('list') + '取 yaml 片段</button>' +
          '<button class="btn btn--sm btn--quiet" data-act="need" data-gap="G-7" aria-disabled="true">' + ico('slider') + '启停</button>' +
          '</div></div>';
      }).join('') + '</div>' +
      panel('生效清单（/sources 原样）', '',
        '<dl class="cdl">' +
        '<dt>providers</dt><dd class="mono">' + sources().map(function (s) { return s.name + ' ingestible=' + s.ingestible; }).join('<br>') + '</dd>' +
        '<dt>lyrics</dt><dd class="mono">' + esc(D.PROVIDERS.filter(function (p) { return p.name === 'lrclib'; }).length ? 'lrclib' : '—') + '</dd>' +
        '<dt>egress</dt><dd class="mono">' + esc(live.stats.egress) + ' · timeout_seconds=15（入库另按 max(该值, 10min)）</dd>' +
        '<dt>attribution</dt><dd class="mono">' + esc(sources().filter(function (s) { return s.attribution; }).map(function (s) { return s.name + ': ' + s.attribution; }).join(' / ') || '—') + '</dd>' +
        '</dl>');
  }

  /* ---------- 用户 ---------- */
  function vUsers() {
    return head('用户与角色', '这块只有一件事能做：POST /api/v1/admin/users/:userId/role。列表、搜索、封禁、令牌吊销都没有端点，下面的表是演示装配。',
      [{ t: '重读（无列表端点）', act: 'need', icon: 'refresh', gap: 'G-4' }]) +
      '<div class="banner banner--danger">' + ico('alert') +
      '<div class="banner__body"><div class="banner__title">改角色不等于改已签发的令牌</div>' +
      'JWT 是 HS256 无状态，TTL 默认 3600s。降级 admin 后，对方手上的旧令牌在这一小时内仍然带着 admin 声明；' +
      'RBAC 读的是 token 里的 role，不是库里的实时值（rbac.go:39）。提升同理要等下次登录。</div></div>' +
      '<div class="banner banner--warn">' + ico('shield') +
      '<div class="banner__body"><div class="banner__title">第一个 admin 从 admin_emails 引导</div>' +
      '新用户落库一律 listener，而改角色本身需要 admin。config 里 admin_emails 默认为空数组时，后台谁都进不去——' +
      '上线前必须填运维邮箱（或临时用 SOFORGE_ADMIN_EMAILS）。</div></div>' +
      panel('用户', demoChip('G-4', '演示数据 · 无用户列表端点'), '<div class="cscroll" style="max-height:none"><table class="wt">' +
        '<thead><tr>' + ['用户', '角色', '邮箱验证', '注册于', '最近登录', '动作'].map(function (h) { return '<th data-static><span>' + h + '</span></th>'; }).join('') + '</tr></thead>' +
        '<tbody>' + D.USERS.map(function (u) {
          return '<tr><td class="u-main"><b>' + esc(u.nickname || '（未命名）') + '</b><span>' + esc(u.email) + '</span></td>' +
            '<td>' + (u.role === 'admin' ? '<span class="badge badge--accent">' + ico('shield') + 'admin</span>' : '<span class="badge">' + ico('user') + 'listener</span>') +
            (u.via ? '<div class="u-id" style="margin-top:3px">经 ' + esc(u.via) + '</div>' : '') + '</td>' +
            '<td>' + (u.emailVerified ? '<span class="badge badge--ok">' + ico('verified') + '已验证</span>' : '<span class="badge badge--warn">' + ico('alert') + '未验证</span>') + '</td>' +
            '<td class="u-id">' + esc(u.createdAt.slice(0, 10)) + '</td>' +
            '<td class="u-id">' + ago(u.lastLoginAt) + '</td>' +
            '<td class="u-ctl"><button class="btn btn--sm btn--ghost" data-act="role" data-id="' + u.id + '">' +
            ico('shield') + (u.role === 'admin' ? '降为 listener' : '提升为 admin') + '</button>' +
            '<button class="btn btn--sm btn--quiet" data-act="need" data-gap="G-5" aria-disabled="true" title="无封禁与吊销端点">' + ico('ban') + '封禁</button></td></tr>';
        }).join('') + '</tbody></table></div>');
  }

  /* ---------- 请求诊断 ---------- */
  function vDiag() {
    return head('请求诊断', '把一次后台请求的形制摊开看：状态码、X-Request-Id、是否套 data 信封、错误 code。响应信封按状态码分支，只看 code 会把 502 误读成 internal_error。',
      [{ t: '跑一次 /healthz', act: 'probe', icon: 'play', path: '/healthz' }]) +
      panel('发一条请求', '', '<div class="cprobe">' +
        '<div class="cprobe__req">' +
        '<label class="cfilt">方法<select id="pb-m">' + ['GET', 'POST', 'DELETE'].map(function (m) { return '<option>' + m + '</option>'; }).join('') + '</select></label>' +
        '<input class="field__input" id="pb-path" style="flex:1 1 320px;height:32px;font-family:var(--f-mono);font-size:12px" value="/api/v1/admin/tracks?limit=20" aria-label="请求路径">' +
        '<input class="field__input" id="pb-body" style="flex:1 1 200px;height:32px;font-family:var(--f-mono);font-size:12px" placeholder="请求体 JSON（GET 留空）" aria-label="请求体 JSON">' +
        '<button class="btn btn--sm btn--primary" id="pb-go" data-act="pb-go">' + ico('play') + '发送</button>' +
        '</div>' +
        '<div class="cform__row" style="gap:8px">' +
        D.API.map(function (a) {
          return '<button class="btn btn--sm btn--ghost" style="justify-content:flex-start;text-align:left" data-act="pick-api" data-i="' + D.API.indexOf(a) + '">' +
            '<span class="verb" data-v="' + a.m + '">' + a.m + '</span><span class="u-id">' + esc(a.p) + '</span></button>';
        }).join('') + '</div>' +
        '<div id="pb-out">' + (live.probe ? probeHTML(live.probe) : '<div class="empty">' + ico('slider') + '<p>还没有发过请求。挑一条上面的端点，或先补上令牌与 API 地址。</p></div>') + '</div>' +
        '</div>') +
      panel('端点真值表', '', '<div class="cscroll" style="max-height:none"><table class="wt"><thead><tr>' +
        ['方法', '路径', '凭据', '信封', '成功返回', '要点', '出处'].map(function (h) { return '<th data-static><span>' + h + '</span></th>'; }).join('') +
        '</tr></thead><tbody>' + D.API.map(function (a, i) {
          return '<tr><td><span class="verb" data-v="' + a.m + '">' + a.m + '</span></td>' +
            '<td><span class="u-id">' + brk(a.p) + '</span><div class="spec-line">' + esc(a.q) + '</div></td>' +
            '<td>' + (a.auth === 'admin' ? '<span class="badge badge--accent">' + ico('shield') + 'admin</span>'
              : a.auth === 'user' ? '<span class="badge">' + ico('user') + '任意登录</span>'
                : '<span class="badge">' + ico('globe') + '公开</span>') + '</td>' +
            '<td>' + (a.env ? '<span class="u-id">{"data":…}</span>' : '<span class="badge badge--warn">' + ico('alert') + '裸 JSON</span>') + '</td>' +
            '<td><span class="u-id">' + esc(a.ok) + '</span></td>' +
            '<td style="white-space:normal;max-width:380px">' + esc(a.note) + '</td>' +
            '<td><span class="u-id">' + brk(a.src) + '</span></td></tr>';
        }).join('') + '</tbody></table></div>') +
      panel('后端日志摘录（stdout，非端点）', demoChip('G-12', '演示摘录 · 无日志查询端点'), logHTML(D.LOGS));
  }
  function logHTML(logs) {
    return '<div class="clog">' + logs.map(function (l) {
      return '<div class="clog__row" data-lv="' + l.lv + '"><span class="clog__t">' + esc(l.t) + '</span>' +
        '<span class="clog__lv">' + esc(l.lv) + '</span><span class="clog__m">' + l.m + '</span></div>';
    }).join('') + '</div>';
  }
  function probeHTML(p) {
    var cls = p.http >= 500 ? 'bad' : p.http >= 400 ? 'skip' : '';
    return '<div class="cresult" data-state="' + cls + '">' +
      '<div class="ccode"><span class="verb" data-v="' + p.m + '">' + p.m + '</span>' +
      '<span class="cprobe__path">' + esc(p.path) + '</span>' +
      '<span class="ccode__http">HTTP ' + p.http + '</span>' +
      (p.code ? '<span class="ccode__env">code=' + esc(p.code) + '</span>' : '') +
      '<span class="ccode__env">' + p.ms + ' ms</span></div>' +
      '<div class="spec-line">' + (p.reqId ? 'X-Request-Id <span class="mono">' + esc(p.reqId) + '</span>' : '本次未取到 X-Request-Id') +
      ' · ' + (p.enveloped ? (p.http >= 400 ? '信封走错误分支 {error,code,details}' : '信封走成功分支 {data:…}') : '不套 data 信封（/healthz、/readyz、/tracks/:id/stream）') + '</div>' +
      '<pre class="cjson">' + highlight(p.body) + '</pre>' +
      (p.hint ? '<div class="cnoapi__why">' + ico('info') + '<div>' + p.hint + '</div></div>' : '') +
      '</div>';
  }

  /* ---------- 能力缺口 ---------- */
  function vBacklog() {
    var f = live.gapFilter;
    var list = D.GAPS.filter(function (g) { return f === 'all' || g.pri === f; });
    var pri = { now: ['现在', 'danger'], next: ['下一步', 'warn'], later: ['以后', ''] };
    return head('能力缺口', '这页是设计稿的诚实性说明：成熟运营后台该有的能力里，哪些今天没有端点。稿子里对应的控件都做成禁用加编号，而不是做成点了没反应的假按钮。',
      [{ t: '导出清单', act: 'export-gaps', icon: 'download' }]) +
      '<div class="ctool" role="group" aria-label="按优先级筛选">' +
      ['all', 'now', 'next', 'later'].map(function (k) {
        return '<button class="segmented__btn" data-act="gap-filter" data-pri="' + k + '" aria-selected="' + (f === k) + '">' +
          (k === 'all' ? '全部 ' + D.GAPS.length : pri[k][0] + ' ' + D.GAPS.filter(function (g) { return g.pri === k; }).length) + '</button>';
      }).join('') + '</div>' +
      '<div class="cgap">' + list.map(function (g) {
        return '<div class="cgap__row" data-pri="' + g.pri + '" id="gap-' + g.id + '">' +
          '<div class="cgap__h">' + ico('flag') + esc(g.t) + '<span class="badge">' + esc(g.area) + '</span></div>' +
          '<div class="cgap__d">' + esc(g.d) + '</div>' +
          '<div class="cgap__e">证据 ' + esc(g.e) + '</div>' +
          '<div class="cgap__e" style="color:var(--accent-text)">建议 ' + esc(g.s) + '</div>' +
          '<div class="cgap__s"><span class="badge badge--' + pri[g.pri][1] + '">' + pri[g.pri][0] + '</span>' +
          '<span class="u-id">' + g.id + '</span></div></div>';
      }).join('') + '</div>';
  }

  /* ---------- 设置 ---------- */
  function vSettings() {
    return head('外观与连接', '外观轴（主题 / 强调色 / 密度 / 动效）与播放器、手机版共用同一批 data-* 属性，在这里改过一次就存这台浏览器；没改过时沿用播放器页当时的选择。连接设置只影响这份设计稿的探针，不会写进任何配置文件。', []) +
      panel('主题', '', '<div class="ckpis">' + SD.themes.map(function (t) {
        return '<button class="ckpi" data-act="theme" data-id="' + t.id + '" aria-pressed="' + (t.id === THEME) + '" style="cursor:pointer;text-align:left">' +
          '<span class="ckpi__l">' + ico(t.id === 'linen' ? 'sun' : 'moon') + esc(t.name) + ' · ' + esc(t.en) + '</span>' +
          '<span style="display:flex;gap:4px;margin-top:6px">' + t.sw.map(function (c) {
            return '<i style="width:34px;height:20px;border-radius:6px;background:' + c + ';border:1px solid var(--line-strong)"></i>';
          }).join('') + '</span></button>';
      }).join('') + '</div>') +
      panel('强调色', '', '<div style="display:flex;gap:10px;flex-wrap:wrap">' + SD.accents.map(function (a) {
        return '<button class="ckpi" data-act="accent" data-id="' + a.id + '" aria-pressed="' + (a.id === ACCENT) + '" ' +
          'style="cursor:pointer;min-width:104px">' +
          '<span style="width:100%;height:22px;border-radius:8px;background:' + a.hsl + '"></span>' +
          '<span class="ckpi__d">' + esc(a.name) + '</span></button>';
      }).join('') + '</div>') +
      panel('密度与动效', '', '<div class="cform__row">' +
        '<label class="cfilt">密度<select data-act="density">' +
        [['normal', '标准（行高 44）'], ['compact', '紧凑（行高 38）'], ['roomy', '宽松（行高 52）']].map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === DENSITY ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></label>' +
        '<label class="cfilt">动效<select data-act="motion">' +
        [['on', '开'], ['reduced', '收敛（只留状态过渡）'], ['off', '关']].map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === MOTION ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></label>' +
        '<button class="switch" role="switch" aria-checked="' + (pref.rail === 'min') + '" data-act="rail">' +
        '<span class="switch__track"><span class="switch__thumb"></span></span><span class="switch__label">侧栏收成图标</span></button>' +
        '</div>') +
      panel('连接', '', '<div class="cform">' +
        '<label class="field"><span class="field__label">模式</span>' +
        '<div class="segmented">' + segMode('demo', '演示数据') + segMode('live', '实连后端') + '</div>' +
        '<span class="field__hint">实连会用浏览器直接打下面的地址；跨源要先把本站加进 config.yaml 的 security.allow_origins，否则请求会被 CORS 拒掉。</span></label>' +
        '<label class="field"><span class="field__label">API 基址</span>' +
        '<input class="field__input mono" id="set-base" value="' + esc(pref.base) + '" spellcheck="false">' +
        '<span class="field__hint">端口只有一个来源：config/config.yaml 的 app.apiport（当前 9000）。</span></label>' +
        '<label class="field field-wrap--tool"><span class="field__label">Bearer 令牌（仅存这台浏览器的 localStorage）</span>' +
        '<div class="field-wrap field-wrap--tool">' + ico('lock', 'field__ico') +
        '<input class="field__input mono" id="set-token" type="' + (pref.showToken ? 'text' : 'password') + '" ' +
        'value="' + esc(pref.token) + '" placeholder="登录接口返回的 token" autocomplete="off" spellcheck="false">' +
        '<button class="field__tool" data-act="peek">' + ico(pref.showToken ? 'eye-off' : 'eye') + '<span class="visually-hidden">' + (pref.showToken ? '隐藏' : '显示') + '令牌</span></button>' +
        '</div>' +
        '<span class="field__hint">admin 端点要求 role=admin；没有令牌时会返回 401「请先登录」而不是 403。</span></label>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn btn--primary btn--sm" data-act="save-conn">' + ico('check') + '保存连接设置</button>' +
        '<button class="btn btn--ghost btn--sm" data-act="clear-token">' + ico('trash') + '清除本地令牌</button>' +
        '</div>' +
        '<div class="cnoapi__why">' + ico('alert') + '<div>「清除本地令牌」不做服务端登出——后端没有 logout 与 refresh 端点（' +
        '<code>G-14</code>），令牌在 TTL 内仍然有效。</div></div>' +
        '</div>');
  }
  function segMode(id, label) {
    return '<button class="segmented__btn" data-act="mode" data-id="' + id + '" aria-selected="' + (pref.mode === id) + '">' + esc(label) + '</button>';
  }

  /* ---------- JSON 高亮（先转义再包 span） ---------- */
  function highlight(s) {
    return esc(String(s))
      .replace(/&quot;([^&]*?)&quot;(\s*:)/g, function (m, k) { return '<span class="k">&quot;' + k + '&quot;</span>'; })
      .replace(/:\s&quot;([^&]*?)&quot;/g, function (m, v) { return ': <span class="s">&quot;' + v + '&quot;</span>'; })
      .replace(/:\s(-?\d+\.?\d*)/g, function (m, v) { return ': <span class="n">' + v + '</span>'; })
      .replace(/:\s(true|false|null)/g, function (m, v) { return ': <span class="b">' + v + '</span>'; });
  }

  /* =================== 渲染 =================== */
  var RENDER = {
    overview: vOverview, ingest: vIngest, library: vLibrary, sources: vSources,
    users: vUsers, diag: vDiag, backlog: vBacklog, settings: vSettings
  };
  function render() {
    applyPrefs();
    railEl.innerHTML = railTop() + renderRail() + railBottom();
    headEl.innerHTML = renderHead();
    main.innerHTML = RENDER[view]();
    [].slice.call(railEl.querySelectorAll('.cnav')).forEach(function (a) {
      a.title = a.querySelector('.crail__txt') ? a.querySelector('.crail__txt').textContent : '';
    });
    wireMeasurables();
  }
  function railTop() {
    return '<div class="crail__brand"><span class="brand__mark">' + ico('waveform') + '</span>' +
      '<span class="brand__txt"><span class="brand__name">Soforge</span>' +
      '<span class="brand__sub">Console</span></span></div>';
  }
  function railBottom() {
    return '<div class="crail__foot">' +
      '<button type="button" class="cnav" data-act="keys">' + ico('info') +
      '<span class="crail__txt">键盘操作 <kbd>?</kbd></span></button>' +
      '<button class="cnav" data-act="rail-toggle">' + ico(pref.rail === 'min' ? 'chevron-right' : 'chevron-left') +
      '<span class="crail__txt">收起侧栏</span></button></div>';
  }

  /* =================== 交互 =================== */
  function rerenderView() { main.innerHTML = RENDER[view](); wireMeasurables(); }

  function openSheet(id) {
    var t = D.tracks.filter(function (x) { return x.id === +id; })[0];
    if (!t) return;
    if (!live.sheetId || !document.getElementById('sheet').classList.contains('is-open')) lastFocus = document.activeElement;
    live.sheetId = t.id;
    var s = document.getElementById('sheet');
    s.querySelector('.sheet__title').textContent = t.title;
    s.querySelector('.sheet__body').innerHTML =
      '<div class="sheet__hd"><div style="min-width:0">' +
      '<span class="u-id">本地 id ' + t.id + ' · ' + esc(t.source) + '/' + esc(t.externalId) + '</span></div>' +
      '<span style="margin-left:auto">' + stateBadge(t) + '</span></div>' +
      '<div class="sheet__group"><div class="sheet__legend">落库行（store.Track）</div>' +
      '<dl class="cdl">' +
      [['source', t.source], ['externalId', t.externalId], ['title', t.title], ['artist', t.artist], ['album', t.album],
       ['duration', t.duration + ' s'], ['artworkUrl', t.artworkUrl], ['license', t.license],
       ['attribution', t.attribution || '—'], ['sourceUrl', t.sourceUrl],
       ['objectKey', t.objectKey || '（空，未转存）'], ['ingestedAt', t.ingestedAt || '—'],
       ['previewOnly', String(t.previewOnly)], ['bitrateKbps', String(t.bitrateKbps)],
       ['lossless', String(t.lossless)], ['playCount', String(t.playCount)],
       ['createdAt', t.createdAt], ['updatedAt', t.updatedAt]].map(function (r) {
        return '<dt>' + esc(r[0]) + '</dt><dd class="mono">' + esc(r[1]) + '</dd>';
      }).join('') + '</dl></div>' +
      '<div class="sheet__group"><div class="sheet__legend">两套键名，别混</div>' +
      '<div class="cnote">' + ico('alert') + '<div>拼流地址要用 <code>externalId</code> + <code>source</code>：' +
      '<code>/api/v1/tracks/' + esc(t.externalId) + '/stream?source=' + esc(t.source) + '</code>。' +
      '用落库主键 ' + t.id + ' 会 404。</div></div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
      '<button class="btn btn--sm btn--ghost" data-act="stream" data-id="' + t.id + '">' + ico('play') + '探一次流模式</button>' +
      '<button class="btn btn--sm btn--quiet" data-act="copy" data-text="' + esc(t.objectKey || t.sourceUrl) + '">' + ico('list') + '复制' + (t.objectKey ? '对象键' : '上游链接') + '</button>' +
      '</div></div>' +
      '<div class="sheet__group"><div class="sheet__legend">原始 JSON</div>' +
      '<pre class="cjson">' + highlight(JSON.stringify(t, null, 2)) + '</pre></div>' +
      '<div class="sheet__group"><div class="sheet__legend">危险动作</div>' +
      '<div class="cnoapi"><button class="btn btn--sm btn--danger-quiet" data-act="need" data-gap="G-1" aria-disabled="true">' + ico('trash') + '下架这条音频</button>' +
      '<div class="cnoapi__why">' + ico('alert') + '<div>没有删除端点，且库里不存字节数，删了也无从对账（<code>G-1</code>、<code>G-9</code>）。' +
      '现在只能人工进桶删对象再手工改 <code>object_key</code>。</div></div></div></div>';
    s.querySelector('.sheet__ft').innerHTML =
      '<button class="btn btn--sm btn--ghost" data-act="prev-row">' + ico('prev') + '上一行</button>' +
      '<button class="btn btn--sm btn--ghost" data-act="next-row">' + ico('next') + '下一行</button>' +
      '<span class="csp"></span>' +
      '<button class="btn btn--sm btn--quiet" data-close>关闭</button>';
    sheet.open();
  }

  /* 焦点陷阱 + Esc 归还：直接复用 forms.js 的 layer */
  var sheet, dialogs = {};
  /* forms.js 的 layer() 假定节点存在、且每次调用都会挂一套 document 监听：
     后台的菜单随视图重渲染，所以这里按节点缓存——缺节点退化成不开合，重复装配直接复用。 */
  function layer(el, opts) {
    if (!el) return { open: function () {}, close: function () {}, toggle: function () {} };
    if (!el.__smLayer) el.__smLayer = F.layer(el, opts);
    return el.__smLayer;
  }
  function ensureLayers() {
    sheet = layer(document.getElementById('sheet'), {
      backdrop: '.backdrop', onClose: function () { if (lastFocus && lastFocus.focus) lastFocus.focus(); }
    });
    dialogs.me = layer(document.getElementById('menu-me'), { dismiss: '#me-wrap' });
    dialogs.table = layer(document.getElementById('menu-table'), { dismiss: '#table-wrap' });
    dialogs.role = layer(document.getElementById('dlg-role'), { backdrop: '.backdrop' });
    dialogs.yaml = layer(document.getElementById('dlg-yaml'), { backdrop: '.backdrop' });
    dialogs.keys = layer(document.getElementById('dlg-keys'), { backdrop: '.backdrop' });
  }
  function wireMeasurables() {
    dialogs.me = layer(document.getElementById('menu-me'), { dismiss: '#me-wrap' });
    dialogs.table = layer(document.getElementById('menu-table'), { dismiss: '#table-wrap' });
  }

  /* ---------- 入库运行（演示：把真状态机跑一遍） ---------- */
  function runIngest(json) {
    var out = document.getElementById('in-out');
    var t;
    try { t = JSON.parse(json); } catch (e) {
      out.innerHTML = resultHTML('bad', 400, 'bad_request', '需要曲目 JSON（至少 source 与 id）', json, e.message);
      return;
    }
    var p = D.PROVIDERS.filter(function (x) { return x.name === t.source; })[0];
    var existing = D.tracks.filter(function (x) { return x.source === t.source && x.externalId === t.id; })[0];
    if (!p || !p.enabled) { out.innerHTML = resultHTML('bad', 400, 'bad_request', '音源 "' + t.source + '" 未启用', json); return; }
    if (!p.ingestible) { out.innerHTML = resultHTML('bad', 403, 'forbidden', '许可判定拒绝对该源整段转存：' + (p.attribution || p.role), json); return; }
    if (existing && existing.objectKey) {
      out.innerHTML = resultHTML('skip', 200, '', '已入库，直接复用现有对象', json,
        { objectKey: existing.objectKey, skipped: '已入库' });
      return;
    }
    var R = D.rnd(t.source + t.id);
    var kb = 1850 + Math.floor(R() * 900);            /* FLAC 实测码率区间，与夹具表同一口径 */
    var size = Math.floor((t.duration || 240) * kb / 8 * 1000);   /* kbps → 字节：÷8 得 KB/s，×1000 换算到 B */
    if (R() < .12) { out.innerHTML = resultHTML('bad', 502, 'internal_error', '取流失败：上游 403（rate limited）', json); return; }
    var key = 'audio/' + t.source + '/' + t.id + '.flac';
    out.innerHTML = resultHTML('', 201, '', '入库完成', json,
      { trackId: existing ? existing.id : 1041 + D.tracks.length, objectKey: key, bytes: size, contentType: 'audio/flac' },
      existing ? '回填了曲库行 #' + existing.id + '（' + existing.title + '）的 object_key 与 ingested_at，侧栏计数和入库列表会跟着动。'
        : '曲库里没有 source + externalId 都对得上的行，真后端会新插一条；夹具不模拟插入，所以侧栏计数不会动。');
    if (existing) {
      existing.objectKey = key;
      /* 时间戳走夹具时钟（D.now）而不是真机时间，否则这一行会比其他读数「更晚」，列表排序就假了 */
      existing.ingestedAt = new Date(D.now.getTime() - 4000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      existing.previewOnly = false;
      /* 只重画侧栏：整页 render() 会把刚生成的结果卡一起抹掉，而计数不动的话这条链路就断在半路 */
      railEl.innerHTML = railTop() + renderRail() + railBottom();
    }
  }
  function resultHTML(kind, http, code, msg, req, data, extra) {
    var body = data ? JSON.stringify({ data: data }, null, 2)
      : JSON.stringify({ error: msg, code: code, details: null }, null, 2);
    return '<div class="cresult" data-state="' + (kind || '') + '">' +
      '<div class="ccode"><span class="ccode__http">HTTP ' + http + '</span>' +
      (code ? '<span class="ccode__env">code=' + esc(code) + '</span>' : '') +
      '<span class="badge badge--' + (kind === 'bad' ? 'danger' : kind === 'skip' ? 'warn' : 'ok') + '">' + esc(msg) + '</span></div>' +
      (http === 502 ? '<div class="spec-line">' + ico('alert') + '注意：codeFor 没有 502 分支，信封里的 code 是 <code>internal_error</code>——按 code 分支会把上游故障当自家 bug（见 AGENTS.md 陷阱）。</div>' : '') +
      '<dl class="cresult__n"><dt>请求体</dt><dd class="mono">' + esc(String(req).slice(0, 240)) + '</dd></dl>' +
      '<pre class="cjson">' + highlight(body) + '</pre>' +
      (extra ? '<div class="field__hint">' + esc(extra) + '</div>' : '') + '</div>';
  }

  /* ---------- 探针 ---------- */
  function probe(method, path, body) {
    var out = document.getElementById('pb-out');
    var t0 = Date.now();
    F.busy(document.getElementById('pb-go'), true, '发送中');
    function finish(http, obj, headers, enveloped, hint) {
      var p = {
        m: method, path: path, http: http, ms: Date.now() - t0, code: obj && obj.code,
        reqId: headers && headers['X-Request-Id'], enveloped: enveloped,
        body: JSON.stringify(obj, null, 2), hint: hint || ''
      };
      live.probe = p;
      F.busy(document.getElementById('pb-go'), false);
      if (out) out.innerHTML = probeHTML(p);
      return p;
    }
    if (pref.mode === 'demo' || !pref.base) {
      setTimeout(function () {
        var r = demoResp(method, path, body);
        finish(r.http, r.obj, { 'X-Request-Id': 'demo-' + Math.floor(Math.random() * 1e6).toString(16) }, r.env,
          r.hint ? r.hint :
          r.http === 401 ? '<b>401 = 没带凭据</b>（不是权限不够）。演示模式没设令牌，所以 admin 端点被鉴权层先拦下。' :
            r.env ? '' : '/healthz 与 /readyz 是裸 JSON，取值路径与信封端点不同。');
      }, 260);
      return;
    }
    fetch(pref.base + path, {
      method: method,
      headers: Object.assign({ 'Accept': 'application/json' },
        body ? { 'Content-Type': 'application/json' } : {},
        pref.token ? { 'Authorization': 'Bearer ' + pref.token } : {}),
      body: body || undefined
    }).then(function (r) {
      return r.text().then(function (txt) {
        var obj; try { obj = JSON.parse(txt); } catch (e) { obj = { raw: txt.slice(0, 600) }; }
        var env = !!(obj && Object.prototype.hasOwnProperty.call(obj, 'data'));
        finish(r.status, env ? obj.data : obj, { 'X-Request-Id': r.headers.get('X-Request-Id') || '' }, env,
          r.status === 401 ? '<b>401 是「没带凭据」</b>，403 才是「带了但 role 不对」。先确认令牌与 admin_emails。' :
            r.status === 403 ? '<b>403 = RBAC 拒绝</b>：策略只放行 role=admin 打 /api/v1/admin/*（rbac.go:63）。旧令牌里的 role 声明不会因为你刚被提权而变，重新登录。' :
              !env ? '这个响应没套 data 信封——/healthz 与 /readyz 是裸 JSON，取值路径不同。' : '');
      });
    }).catch(function (e) {
      finish(0, { error: '浏览器没能打到 ' + esc(pref.base) + '：' + e.message, code: 'network' }, null, false,
        '跨源被拒时，把本站地址加进 config.yaml 的 security.allow_origins，或改用 Vite 代理（apps/console 已把 /api 转到 127.0.0.1:9000）。');
    });
  }
  function demoResp(method, path, body) {
    var bare = /^\/(healthz|readyz)/.test(path) || /^\/api\/v1\/tracks\//.test(path);
    /* 真值表里写的是全路径，匹配前先把 /api/v1 前缀摘掉；否则每条 admin 端点都会落进 404 分支 */
    var api = path.replace(/^\/api\/v1/, '');
    var env = !bare;
    var obj, http = 200, hint302 = '';
    if (api.indexOf('/healthz') === 0) obj = D.HEALTH;
    else if (api.indexOf('/readyz') === 0) obj = D.READY;
    else if (!pref.token) { http = 401; obj = { error: '请先登录', code: 'unauthorized' }; }
    else if (method === 'POST' && api.indexOf('/role') > -1) {
      /* 真后端的规则：role 只认 listener / admin，其余 400（handlers_auth.go:150-160） */
      var want = null;
      try { want = JSON.parse(body || '{}').role; } catch (e) { want = null; }
      if (want !== 'admin' && want !== 'listener') {
        http = 400; obj = { error: 'role 只接受 "admin" 或 "listener"，收到 ' + JSON.stringify(want), code: 'bad_request', details: null };
      } else obj = { updated: true };
    }
    else if (api.indexOf('/admin/tracks') === 0) {
      var lim = (+((path.split('limit=')[1] || '50').split('&')[0])) || 50;
      var clamped = (lim <= 0 || lim > 200);
      if (clamped) lim = 50;
      obj = { tracks: D.tracks.filter(function (t) { return t.objectKey; }).slice(0, lim), total: lim };
      if (clamped) toast('limit 越界已被后端回落成 50（store.go:152）', 'warn', 4600);
    } else if (api.indexOf('/sources') === 0) obj = { providers: sources(), lyrics: ['lrclib'], egress: 'direct' };
    else if (api.indexOf('/stats') === 0) obj = { counts: D.STATS.counts, providers: D.HEALTH.providers, egress: 'direct' };
    else if (api.indexOf('/admin/ingest') === 0) {
      if (method !== 'POST') { http = 405; obj = { error: 'ingest 只接受 POST', code: 'method_not_allowed', details: null }; }
      else {
        /* 形制取自本表 ok 列；完整的许可校验链路在「入库」页演示，这里只回答一次成功 */
        http = 201;
        obj = { trackId: 1041 + D.tracks.length, objectKey: 'audio/audius/3QkRc2Hn8wLd.flac', bytes: 90569216, contentType: 'audio/flac' };
      }
    } else if (api.indexOf('/catalog/tracks') === 0) {
      var mirror = D.tracks.filter(function (t) { return !t.objectKey; });
      obj = { tracks: mirror.slice(0, 20), total: mirror.length };
    } else if (api.indexOf('/search') === 0) {
      obj = { results: [{ source: 'audius', tracks: D.tracks.filter(function (t) { return t.source === 'audius'; }).slice(0, 5) }], errors: [] };
    } else if (api.indexOf('/tracks/') === 0 && api.indexOf('/stream') > 0) {
      http = 302; obj = {};
      hint302 = '<b>没有 JSON 体</b>：这条回 302 或直接把流写出来，<code>Location</code> 指向上游，' +
        '<code>X-Stream-Mode: redirect|proxy|vault</code> 在响应头里。路径参数是 externalId，传落库主键会 404。';
    }
    else { http = 404; obj = { error: '演示模式只模拟 /healthz、/readyz、/api/v1/{sources,stats,search,admin/*} 与 /catalog/tracks；其余端点要切「实连后端」打真服务', code: 'not_found' }; }
    return { http: http, obj: obj, env: env, hint: hint302 };
  }

  /* 实连模式下的总览刷新：三条只读端点各打一次，失败要说清是哪一条 */
  function readDeps() {
    var base = pref.base, heads = { 'Accept': 'application/json' };
    if (pref.token) heads.Authorization = 'Bearer ' + pref.token;
    live.pending = true; render();
    Promise.all([
      fetch(base + '/healthz').then(function (r) { return r.json(); }),
      fetch(base + '/readyz').then(function (r) { return r.json().then(function (j) { j._status = r.status; return j; }); }),
      fetch(base + '/api/v1/stats', { headers: heads }).then(function (r) { return r.json(); })
    ]).then(function (res) {
      live.pending = false;
      live.health = res[0]; live.ready = res[1];
      live.stats = (res[2] && res[2].data) ? res[2].data : D.STATS;
      live.fetchedAt = new Date(); live.connected = true;
      render();
      toast('读数来自 /healthz + /readyz + /stats（' + hhmm(live.fetchedAt.toISOString()) + '）', '');
    }).catch(function (e) {
      live.pending = false; live.connected = false; render();
      toast('三条端点没打全：' + e.message + '。检查服务是否起着、跨源是否放行', 'bad', 5200);
    });
  }

  /* =================== 事件 =================== */
  function go(v) {
    if (v === view) return;
    view = v; location.hash = '#/' + v;
    live.selected = {}; live.page = 1;
    render();
    main.scrollIntoView({ block: 'start', behavior: root.dataset.motion === 'off' ? 'auto' : 'smooth' });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var act = b.dataset.act, id = b.dataset.id;

    if (act === 'goto') { go(b.dataset.view || 'overview'); return; }
    if (act === 'gap') { live.gapFilter = 'all'; go('backlog'); setTimeout(function () { var n = document.getElementById('gap-' + b.dataset.gap); if (n) { n.scrollIntoView({ block: 'center' }); n.style.outline = 'var(--focus-ring)'; } }, 60); return; }
    if (act === 'gap-filter') { live.gapFilter = b.dataset.pri; rerenderView(); return; }
    if (act === 'theme') { THEME = id; pref.theme = id; save0(); render(); return; }
    if (act === 'accent') { ACCENT = id; pref.accent = id; save0(); render(); return; }
    if (act === 'density' || act === 'motion') return;
    if (act === 'rail') { pref.rail = pref.rail === 'min' ? 'full' : 'min'; save(); render(); return; }
    if (act === 'rail-toggle') { pref.rail = pref.rail === 'min' ? 'full' : 'min'; save(); render(); return; }
    if (act === 'mode') { pref.mode = id; save(); rerenderView(); toast(id === 'live' ? '已切到实连：探针会打 ' + pref.base : '已切回演示数据', 'warn'); return; }
    if (act === 'peek') { pref.showToken = !pref.showToken; save(); rerenderView(); return; }
    if (act === 'save-conn') {
      pref.base = (document.getElementById('set-base').value || '').trim();
      pref.token = (document.getElementById('set-token').value || '').trim();
      save(); toast('连接设置已存到这台浏览器（localStorage）', ''); return;
    }
    if (act === 'clear-token') {
      pref.token = ''; save(); rerenderView();
      toast('本地令牌已删除；服务端令牌在 TTL 内仍然有效（G-14）', 'warn', 5000); return;
    }
    if (act === 'refresh') {
      if (pref.mode === 'live') { readDeps(); return; }
      live.fetchedAt = new Date(); live.sources = null;
      toast('演示读数重排了一次；这不是后端读数（切到「实连后端」才会真发请求）', 'warn', 4600);
      render(); return;
    }
    if (act === 'sort') {
      var k = b.dataset.k;
      if (pref.sort.k === k) pref.sort.d = -pref.sort.d; else { pref.sort.k = k; pref.sort.d = k === 'title' ? 1 : -1; }
      save(); rerenderView(); return;
    }
    if (act === 'page') { live.page = +b.dataset.n; rerenderView(); return; }
    if (act === 'seg') { live.filters.state = (b.dataset.kind === 'mirror' ? 'out' : 'in'); live.page = 1; rerenderView(); return; }
    if (act === 'clear-filters' || act === 'clear-q') {
      if (act === 'clear-q') live.q = '';
      else { live.q = ''; live.filters = { source: 'all', state: 'in', loss: 'all' }; }
      live.page = 1; rerenderView(); return;
    }
    if (act === 'clr-source') { live.filters.source = 'all'; rerenderView(); return; }
    if (act === 'clr-loss') { live.filters.loss = 'all'; rerenderView(); return; }
    if (act === 'pick-page-toggle') {
      pageRows().forEach(function (t) { live.selected[t.id] = true; });
      rerenderView(); return;
    }
    if (act === 'pick') {
      live.selected[id] = b.checked;
      if (!b.checked) delete live.selected[id];
      rerenderView(); return;
    }
    if (act === 'pick-page') {
      pageRows().forEach(function (t) { if (b.checked) live.selected[t.id] = true; else delete live.selected[t.id]; });
      rerenderView(); return;
    }
    if (act === 'unpick') { live.selected = {}; rerenderView(); return; }
    if (act === 'open') { openSheet(id); return; }
    if (act === 'next-row' || act === 'prev-row') {
      var all = rows();
      var cur = -1;
      for (var i = 0; i < all.length; i++) if (all[i].id === live.sheetId) cur = i;
      var step = act === 'next-row' ? 1 : -1;
      var next = all[Math.min(all.length - 1, Math.max(0, cur + (cur < 0 ? 0 : step)))];
      if (next) openSheet(next.id);
      return;
    }
    if (act === 'copy') { copy(b.dataset.text, '已复制到剪贴板'); return; }
    if (act === 'export') {
      var csv = ['title,artist,album,source,externalId,objectKey,durationSec,bitrateKbps,lossless,playCount,ingestedAt']
        .concat(rows().map(function (t) {
          return [t.title, t.artist, t.album, t.source, t.externalId, t.objectKey, t.duration, t.bitrateKbps, t.lossless, t.playCount, t.ingestedAt || '']
            .map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(',');
        })).join('\n');
      download('soforge-tracks.csv', csv); toast('导出的是当前筛选后的 ' + rows().length + ' 行（CSV）', ''); return;
    }
    if (act === 'export-gaps') {
      download('soforge-console-gaps.csv', ['id,priority,area,title,evidence,suggested']
        .concat(D.GAPS.map(function (g) { return [g.id, g.pri, g.area, g.t, g.e, g.s].map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','); })).join('\n'));
      toast('缺口清单已导出', ''); return;
    }
    if (act === 'need' || b.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      var g = D.GAPS.filter(function (x) { return x.id === b.dataset.gap; })[0];
      toast((g ? g.t + '（' + g.id + '）：后端无端点' : '这个动作后端没有端点') + ' — 见「能力缺口」', 'bad', 4600);
      return;
    }
    if (act === 'fill') {
      var t = D.tracks.filter(function (x) { return x.id === +id; })[0];
      document.getElementById('in-source').value = t.source;
      document.getElementById('in-id').value = t.externalId;
      document.getElementById('in-json').value = JSON.stringify({
        source: t.source, id: t.externalId, title: t.title, artist: t.artist, album: t.album,
        duration: t.duration, artworkUrl: t.artworkUrl, license: t.license, attribution: t.attribution,
        sourceUrl: t.sourceUrl, previewOnly: t.previewOnly, bitrateKbps: t.bitrateKbps, lossless: t.lossless
      }, null, 2);
      document.getElementById('in-out').innerHTML = '';
      toast('已把候选填进表单，改完再点入库', '');
      return;
    }
    if (act === 'fill-sample') {
      document.getElementById('in-source').value = 'audius';
      document.getElementById('in-id').value = '3QkRc2Hn8wLd';
      document.getElementById('in-json').value = JSON.stringify({
        source: 'audius', id: '3QkRc2Hn8wLd', title: '雪线', artist: 'OPAL', album: '液态深渊',
        duration: 309, artworkUrl: 'https://art.soforge.dev/audius/3QkRc2Hn8wLd.jpg',
        license: 'Open Music License 1.1', attribution: 'via Audius (Open Music License)',
        sourceUrl: 'https://audius.soforge.dev/track/3QkRc2Hn8wLd', previewOnly: false, bitrateKbps: 0, lossless: true
      }, null, 2);
      document.getElementById('in-out').innerHTML = ''; return;
    }
    if (act === 'fill-veto') {
      document.getElementById('in-source').value = 'itunes';
      document.getElementById('in-id').value = '1490053312';
      document.getElementById('in-json').value = JSON.stringify({
        source: 'itunes', id: '1490053312', title: 'Ring of Light', artist: 'Aurora Field',
        album: 'Nightline Sessions', duration: 317, previewOnly: true, bitrateKbps: 128, lossless: false
      }, null, 2);
      document.getElementById('in-out').innerHTML = ''; return;
    }
    if (act === 'probe') { probe('GET', b.dataset.path || '/healthz'); return; }
    if (act === 'pb-go') {
      var pm = document.getElementById('pb-m').value;
      var pp = document.getElementById('pb-path').value.trim();
      var pb = document.getElementById('pb-body').value.trim();
      if (pp.charAt(0) !== '/') { toast('路径要以 / 开头，探针不会替你补 /api/v1', 'bad'); return; }
      if (pb) {
        try { JSON.parse(pb); } catch (e) { toast('请求体不是合法 JSON：' + e.message, 'bad'); return; }
        if (pm === 'GET') { toast('GET 带请求体没有意义，先把方法改成 POST', 'warn'); return; }
      }
      probe(pm, pp, pb || undefined); return;
    }
    if (act === 'pick-api') {
      var a = D.API[+b.dataset.i];
      document.getElementById('pb-m').value = a.m;
      document.getElementById('pb-path').value = a.p.replace('{id}', '1041').replace(':userId', '12').replace(':id', '3QkRc2Hn8wLd');
      document.getElementById('pb-body').value = '';
      toast(a.note, '', 5200); return;
    }
    if (act === 'role') {
      var u = D.USERS.filter(function (x) { return x.id === +id; })[0];
      var next = u.role === 'admin' ? 'listener' : 'admin';
      document.getElementById('dlg-role-body').innerHTML =
        '<p>把 <b>' + esc(u.nickname) + '</b>（' + esc(u.email) + '）的角色改为 <b>' + next + '</b>。</p>' +
        '<div class="cnoapi__why">' + ico('alert') + '<div>写的是库里的 <code>role</code> 列；对方手上已签发的 JWT 不变，' +
        '要等下次登录才生效或失效（<code>G-5</code>）。提升为 admin 后，对方能对整个 <code>/api/v1/admin/*</code> 下任意方法（rbac.go:63）。</div></div>' +
        '<pre class="cjson">' + highlight('POST /api/v1/admin/users/' + u.id + '/role\n{"role":"' + next + '"}') + '</pre>';
      document.getElementById('dlg-role-ok').dataset.id = u.id;
      document.getElementById('dlg-role-ok').dataset.next = next;
      dialogs.role.open(); return;
    }
    if (act === 'role-confirm') {
      var uu = D.USERS.filter(function (x) { return x.id === +b.dataset.id; })[0];
      uu.role = b.dataset.next; dialogs.role.close(); render();
      toast('已将 ' + (uu.nickname || uu.email) + ' 设为 ' + uu.role + '（库值；旧令牌仍有效）', 'warn', 5000); return;
    }
    if (act === 'yaml') {
      var p = D.PROVIDERS.filter(function (x) { return x.name === b.dataset.src; })[0];
      document.getElementById('dlg-yaml-body').innerHTML =
        '<p>把这段放进 <code>config/config.yaml</code> 的 <code>music.providers</code> 下，然后重启 <code>cmd/api</code>。' +
        '没有热更新端点，界面上任何开关都不会替你做这一步（<code>G-7</code>）。</p>' +
        '<pre class="cjson">' + highlight(yamlFor(p)) + '</pre>' +
        '<div class="cnoapi__why">' + ico('info') + '<div>键名必须与 Go <code>App</code>/<code>Providers</code> 结构体 tag 同名；' +
        '写错不会报错，字段静默是零值。新增音源还要在 <code>internal/music/service.go</code> 的 <code>buildProvider</code> 注册，否则 /sources 与搜索都看不见它。</div></div>';
      document.getElementById('dlg-yaml-ok').dataset.text = yamlFor(p);
      dialogs.yaml.open(); return;
    }
    if (act === 'keys') { dialogs.keys.open(); return; }
    if (act === 'stream') {
      var tt = D.tracks.filter(function (x) { return x.id === +id; })[0];
      var mode = tt.objectKey ? 'vault' : (tt.source === 'itunes' ? 'redirect' : 'proxy');
      probe('GET', '/api/v1/tracks/' + tt.externalId + '/stream?source=' + tt.source);
      toast('流模式 ' + mode + '（X-Stream-Mode）：' + (mode === 'vault' ? '读自家桶对象' : mode === 'redirect' ? '302 回上游' : '中转拉流'), '', 4600);
      return;
    }
    if (act === 'more-me') { dialogs.me.toggle(); b.setAttribute('aria-expanded', String((document.getElementById('menu-me') || { classList: { contains: function () { return false; } } }).classList.contains('is-open'))); return; }
    if (act === 'more-table') { dialogs.table.toggle(); b.setAttribute('aria-expanded', String(document.getElementById('menu-table').classList.contains('is-open'))); return; }
  });

  function yamlFor(p) {
    return p.name + ':\n  enabled: ' + (p.enabled ? 'true' : 'false') +
      '\n  base_url: ' + p.base +
      (p.name === 'subsonic' ? '\n  username: ""\n  password: ""' : (p.name === 'audius' ? '\n  api_key: ""' : '')) +
      (p.name === 'meting' ? '\n  platform: netease' : '') +
      '\n  ingestible: ' + (p.ingestible ? 'true' : 'false') +
      (p.attribution ? '\n  attribution: ' + p.attribution : '');
  }
  function save0() { applyPrefs(); save(); }

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el.dataset.act === 'f-source') { live.filters.source = el.value; live.page = 1; rerenderView(); }
    if (el.dataset.act === 'f-loss') { live.filters.loss = el.value; live.page = 1; rerenderView(); }
    if (el.dataset.act === 'page-size') { pref.pageSize = +el.value; live.page = 1; save(); rerenderView(); }
    if (el.dataset.act === 'density') { DENSITY = el.value; pref.density = el.value; applyPrefs(); save(); rerenderView(); }
    if (el.dataset.act === 'motion') { MOTION = el.value; pref.motion = el.value; applyPrefs(); save(); }
  });

  /* 搜索：输入即过滤，防抖到一帧以上，避免每键重建整张表 */
  var tq;
  document.addEventListener('input', function (e) {
    if (e.target.id !== 'c-q') return;
    clearTimeout(tq);
    var v = e.target.value;
    tq = setTimeout(function () { live.q = v.trim(); live.page = 1; rerenderView(); var n = document.getElementById('c-q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 220);
  });

  document.addEventListener('keydown', function (e) {
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (e.key === '/' && !typing) { e.preventDefault(); var q = document.getElementById('c-q'); if (q) q.focus(); else go('library'); return; }
    if (e.key === '?' && !typing) { e.preventDefault(); dialogs.keys.open(); return; }
    if (typing) return;
    if (e.key === '[') { var a = document.querySelector('[data-act="page"][data-n="' + (live.page - 1) + '"]'); if (a && !a.disabled) a.click(); }
    if (e.key === ']') { var b = document.querySelector('[data-act="page"][data-n="' + (live.page + 1) + '"]'); if (b && !b.disabled) b.click(); }
  });

  /* 入库提交（含 Ctrl+Enter） */
  document.addEventListener('click', function (e) {
    if (e.target.closest('#in-run')) {
      var btn = e.target.closest('#in-run');
      var json = document.getElementById('in-json').value;
      var ok = F.setErr(document.querySelector('#in-json').closest('.field'), json.trim() ? '' : '要贴一段曲目 JSON');
      if (!ok) return;
      F.busy(btn, true, '拉流并写桶…');
      setTimeout(function () { F.busy(btn, false, '入库这一条'); runIngest(json); }, 900);
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.target.id === 'in-json' && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { var b = document.getElementById('in-run'); if (b) b.click(); }
  });
  /* 表格行键盘可达：焦点在行上按 Enter 开抽屉 */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.closest && e.target.closest('tr[data-id]') && e.target.tagName !== 'BUTTON') openSheet(e.target.closest('tr[data-id]').dataset.id);
  });

  function copy(text, ok) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(ok || '已复制', ''); }, function () { toast('浏览器拒绝了剪贴板写入，选中内容手工复制', 'bad'); });
    } else toast('这台环境没有剪贴板 API，选中内容手工复制', 'bad');
  }
  function download(name, text) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }

  /* =================== 启动 =================== */
  window.addEventListener('hashchange', function () {
    var v = location.hash.slice(2);
    if (RENDER[v]) { view = v; render(); }
  });

  function boot() {
    wrap = document.getElementById('cwrap');
    railEl = document.getElementById('crail');
    headEl = document.getElementById('chead');
    main = document.getElementById('cmain');
    toastWrap = document.getElementById('toasts');
    applyPrefs();
    render();
    ensureLayers();
    live.fetchedAt = null;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
