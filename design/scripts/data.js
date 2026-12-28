/* ==========================================================================
   SOFORGE MUSIC · Mock data
   封面 / 曲目 / 歌词均为演示用原创内容，仅用于设计稿走查。
   ========================================================================== */
window.SM_DATA = (function () {
  var albums = {
    wan:  { id: 'wan',  name: '万妖图录',   artist: '姜月初',   art: 'assets/art/cover-mist.jpg', year: 2026, hue: 205 },
    neon: { id: 'neon', name: '午夜频道',   artist: '霓虹计划', art: 'assets/art/cover-neon.png',  year: 2025, hue: 312 },
    folk: { id: 'folk', name: '旷野信笺',   artist: '陈屿',     art: 'assets/art/cover-folk.png',  year: 2026, hue: 34 },
    abyss:{ id: 'abyss',name: '液态深渊',   artist: 'OPAL',     art: 'assets/art/cover-abyss.png', year: 2025, hue: 168 }
  };

  function L(start, text) { return { t: start, text: text }; }

  var tracks = [
    {
      id: 't1', title: '云海尽处', artist: '姜月初', album: 'wan', dur: 252, liked: true,
      spec: { codec: 'FLAC', bits: 24, rate: '96kHz', extra: '空间音频' },
      plays: '1,204万',
      lyrics: [
        L(0,    '（前奏 · 古琴与弦乐）'),
        L(14,   '我把名字写在雾上'),
        L(21,   '风一吹 就散成山岗'),
        L(29,   '谁的伞 撑开一整个黄昏'),
        L(37,   '把雷声 收进袖口藏'),
        L(46,   '走过石桥 走过旧战场'),
        L(55,   '碑上字迹 比苔藓还凉'),
        L(64,   '若注定 要一个人远行'),
        L(73,   '为什么不 把月亮带上'),
        L(84,   '云海尽处 有人点灯'),
        L(94,   '替我把 长夜照到天明'),
        L(105,  '我不怕 万妖都睁眼'),
        L(116,  '只怕回头 无人识我名'),
        L(130,  '（间奏 · 二胡独白）'),
        L(148,  '剑穗磨短了三寸'),
        L(157,  '乡音却越拉越长'),
        L(168,  '我把故事埋在雪下'),
        L(177,  '等春天 替我讲'),
        L(190,  '云海尽处 有人点灯'),
        L(201,  '替我把 长夜照到天明'),
        L(213,  '等我 走完这一段'),
        L(226,  '再借一缕 归程的风'),
        L(240,  '（尾奏渐弱）')
      ]
    },
    {
      id: 't2', title: '长街灯雨', artist: '姜月初', album: 'wan', dur: 214, liked: false,
      spec: { codec: 'FLAC', bits: 24, rate: '48kHz', extra: '' },
      plays: '486万',
      lyrics: [
        L(0,   '（雨声采样）'),
        L(11,  '路灯把影子拉成两条'),
        L(19,  '一条留下 一条跟我走'),
        L(28,  '积水里 有另一座城'),
        L(37,  '灯火通明 却没有人'),
        L(48,  '我在第十二级台阶停住'),
        L(58,  '听屋檐 数着旧年'),
        L(70,  '若想念 有回音'),
        L(80,  '这条街 早已震耳欲聋'),
        L(96,  '（尾奏）')
      ]
    },
    {
      id: 't3', title: '夜行高速', artist: '霓虹计划', album: 'neon', dur: 236, liked: true,
      spec: { codec: 'FLAC', bits: 16, rate: '44.1kHz', extra: '' },
      plays: '2,880万',
      lyrics: [
        L(0,   '（引擎与合成器渐入）'),
        L(12,  '把车窗摇下 让城市退后'),
        L(20,  '霓虹在仪表盘 流成一条河'),
        L(29,  '我不看导航 也不看时间'),
        L(38,  '只跟着低频 一路向南'),
        L(50,  '高架上没有别人'),
        L(58,  '只有光和引擎声'),
        L(70,  '如果天亮之前能到某个尽头'),
        L(82,  '我想 那就不要停'),
        L(98,  '（鼓点独奏）'),
        L(120, '把昨天摇下 让它退后'),
        L(131, '我在后视镜 里挥了挥手'),
        L(150, '高架上没有别人'),
        L(162, '只有我和这盏灯'),
        L(200, '（渐出）')
      ]
    },
    {
      id: 't4', title: '无人电台', artist: '霓虹计划', album: 'neon', dur: 198, liked: false,
      spec: { codec: 'AAC', bits: 16, rate: '44.1kHz', extra: '320kbps' },
      plays: '917万',
      lyrics: [
        L(0,  '（调频噪声）'),
        L(13, '凌晨三点半 有人在说话'),
        L(22, '说着说着 就变成了歌'),
        L(33, '我没有留言 也没有点歌'),
        L(44, '只是把音量 又调大一点'),
        L(58, '原来深夜里 不止我一个'),
        L(72, '守着一台 不存在的电台'),
        L(160,'（信号消失）')
      ]
    },
    {
      id: 't5', title: '风吹过的镇', artist: '陈屿', album: 'folk', dur: 245, liked: false,
      spec: { codec: 'ALAC', bits: 24, rate: '48kHz', extra: '' },
      plays: '603万',
      lyrics: [
        L(0,  '（木吉他指弹）'),
        L(15, '镇口的树 又高了一截'),
        L(26, '我寄出的信 没有回信'),
        L(38, '面包房还在六点开门'),
        L(50, '只是老板 换了个人'),
        L(64, '风吹过的镇 什么都留不住'),
        L(78, '除了那条 走熟的路'),
        L(94, '我在异乡学会做菜'),
        L(108,'却学不会 一个人吃饭'),
        L(126,'风吹过的镇 什么都留不住'),
        L(141,'所以我 一直往回走'),
        L(200,'（尾奏）')
      ]
    },
    {
      id: 't6', title: '归途', artist: '陈屿', album: 'folk', dur: 187, liked: true,
      spec: { codec: 'FLAC', bits: 16, rate: '44.1kHz', extra: '' },
      plays: '1,552万',
      lyrics: [
        L(0,  '（火车况且声）'),
        L(14, '窗外的田 一块块往后'),
        L(25, '像谁在翻 我的童年'),
        L(38, '手机信号 一格一格回来'),
        L(50, '妈妈的消息 停在三天前'),
        L(66, '原来归途 不是路'),
        L(80, '是我终于 肯回头'),
        L(150,'（到站广播）')
      ]
    },
    {
      id: 't7', title: '深潜', artist: 'OPAL', album: 'abyss', dur: 302, liked: false,
      spec: { codec: 'FLAC', bits: 32, rate: '192kHz', extra: 'Dolby Atmos' },
      plays: '328万',
      lyrics: [
        L(0,   '（无歌词 · 氛围电子）'),
        L(60,  '下潜 一千米'),
        L(96,  '光在这里 变成一种回忆'),
        L(140,'压力把心跳 压成节拍器'),
        L(184,'我听见自己 像金属一样响'),
        L(232,'上浮 一千米'),
        L(276,'（呼吸采样收尾）')
      ]
    },
    {
      id: 't8', title: '潮汐锁定', artist: 'OPAL', album: 'abyss', dur: 268, liked: false,
      spec: { codec: 'FLAC', bits: 24, rate: '96kHz', extra: '' },
      plays: '214万',
      lyrics: [
        L(0,  '（低频脉冲）'),
        L(24, '永远只把一面 留给对方'),
        L(52, '另一面 藏着所有的山'),
        L(88, '我们被同一种力 拉住'),
        L(124,'却永远 碰不到背面'),
        L(190,'（脉冲消散）')
      ]
    }
  ];

  /* 确定性伪随机 → 每条曲目稳定的波形振幅 */
  function wave(seed, n) {
    var s = 0;
    for (var i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
    var out = [];
    for (var j = 0; j < n; j++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      var r = (s >>> 8) / 16777216;
      /* 用包络让波形有"段落感"，避免纯噪声 */
      var env = 0.42 + 0.58 * Math.abs(Math.sin(j / n * Math.PI * 3.2 + (seed.length % 5)));
      out.push(Math.max(0.12, Math.min(1, (0.35 + r * 0.65) * env)));
    }
    return out;
  }
  tracks.forEach(function (t) { t.wave = wave(t.id + t.title, 128); });

  /* 歌单：id/name/count/art 为播放器既有字段，desc/owner/tags/ids 供详情页与个人中心复用 */
  var playlists = [
    { id: 'p1', name: '通勤 · 夜色', count: 42, art: 'assets/art/cover-neon.png',
      owner: 'Soforge 编辑部', desc: '末班地铁与高架专用。低频先行，人声退后，把城市留在车窗外。',
      tags: ['通勤', '电子', '夜'], plays: '18.4万', subs: '2,306', ids: ['t3', 't4', 't8', 't7'], mine: false },
    { id: 'p2', name: '无损 · 国风', count: 118, art: 'assets/art/cover-ink.png',
      owner: '陆知野', desc: '只收 24bit 以上版本。古琴、二胡与弦乐编写，山水留在无损里。',
      tags: ['国风', '无损', '自建'], plays: '4,120', subs: '86', ids: ['t1', 't2', 't5', 't6'], mine: true },
    { id: 'p3', name: '专注 · 深海', count: 65, art: 'assets/art/cover-abyss.png',
      owner: 'Soforge 编辑部', desc: '长工作段落用。氛围电子与水下录音，8 小时连续可播。',
      tags: ['专注', '氛围', '白噪'], plays: '31.2万', subs: '5,874', ids: ['t7', 't8'], mine: false },
    { id: 'p4', name: '周末 · 旷野', count: 31, art: 'assets/art/cover-folk.png',
      owner: '陆知野', desc: '自驾、徒步与菜市场。木吉他、口琴和一点走音的手风琴。',
      tags: ['民谣', '自驾', '自建'], plays: '1,904', subs: '41', ids: ['t5', 't6', 't1'], mine: true }
  ];

  /* ---------- 账户 / 认证 · 演示数据 ----------
     头像用首字 + 确定性渐变（.avatar），不引入占位人像，避免"真假照片"歧义。 */
  var user = {
    name: '陆知野',
    mono: '陆',
    uid: 'SF-2077-4416',
    handle: '@lu_zhiye',
    hue: 202,
    joined: '2023-04-18',
    city: '上海',
    bio: '把夜班地铁的耳机音量交给弦乐。国风与合成器都听，只收无损。',
    level: 12,
    levelName: '深度聆客',
    plan: 'plus',
    planUntil: '2027-03-02',
    phone: '138****6420',
    email: 'l***ye@soforge.dev',
    stats: { playlists: 6, liked: 128, albums: 24, artists: 17, downloads: 46, follows: 32, fans: 1204 },
    weekMinutes: 1268,
    badges: [
      { id: 'b1', icon: 'crown', name: '黑胶会员', tone: 'accent', note: '2027-03-02 到期' },
      { id: 'b2', icon: 'disc', name: '首张实体', tone: 'ok', note: '《万妖图录》签名版' },
      { id: 'b3', icon: 'mic', name: '歌词校对', tone: 'warn', note: '贡献 46 行修订' }
    ]
  };

  var plans = [
    {
      id: 'free', name: '标准', price: '0', unit: '永久',
      blurb: '曲库试听，128kbps 在线播放',
      perks: ['全曲库在线试听', '自建歌单不限量', '每日 3 次歌词逐字对照'],
      state: 'alt'
    },
    {
      id: 'plus', name: '黑胶', price: '15', unit: '/ 月',
      blurb: '无损下载 + 空间音频，主推方案',
      perks: ['FLAC 16/24bit 无损下载', '空间音频与杜比全景声', '离线播放与跨设备续播', '无广告'],
      state: 'current',
      flag: '最受欢迎'
    },
    {
      id: 'hifi', name: '母带', price: '128', unit: '/ 年',
      blurb: '192kHz 母带级 + 家庭组，5 台设备',
      perks: ['最高 32bit / 192kHz 母带', '实体专辑优先购', '家庭组 5 台设备', '每年 2 张数字专辑兑换'],
      state: 'upgrade'
    }
  ];

  var devices = [
    { id: 'd1', name: 'iPhone 15 Pro', kind: 'mobile', icon: 'phone', place: '上海 · 中国移动', last: '当前设备', current: true },
    { id: 'd2', name: 'MacBook Pro 14"', kind: 'desktop', icon: 'monitor', place: '上海 · 家里', last: '12 分钟前' },
    { id: 'd3', name: '车机 · HiCar', kind: 'car', icon: 'globe', place: '杭州 · 移动网络', last: '昨天 21:40' },
    { id: 'd4', name: 'Windows 桌面端', kind: 'desktop', icon: 'monitor', place: '上海 · 公司', last: '3 天前', risk: true }
  ];

  var notifications = [
    { id: 'n1', icon: 'heart-fill', tone: 'accent', title: '姜月初 关注了你', when: '8 分钟前', unread: true },
    { id: 'n2', icon: 'gift', tone: 'ok', title: '黑胶会员续费成功，有效期至 2027-03-02', when: '2 小时前', unread: true },
    { id: 'n3', icon: 'download', tone: '', title: '《液态深渊》已离线就绪（11 首 / 1.4 GB）', when: '昨天 22:16' },
    { id: 'n4', icon: 'alert', tone: 'warn', title: '检测到 Windows 桌面端 3 天前登录', when: '3 天前', action: '去设备管理' }
  ];

  var hotSearches = ['万妖图录', '夜行高速', '无损国风', 'OPAL', '通勤歌单', '空间音频', '归途', '深海白噪'];
  var searchTabs = ['单曲', '歌手', '专辑', '歌单', '歌词'];
  var qualityOptions = [
    { id: 'auto', name: '智能', note: '按网络切换，移动网络省流' },
    { id: 'hq', name: '高品质', note: 'AAC 256kbps' },
    { id: 'sq', name: '无损', note: 'FLAC 16bit / 44.1kHz' },
    { id: 'hi-res', name: '母带', note: 'FLAC 24bit / 192kHz · 仅会员' }
  ];

  /* 第三方登录刻意用首字母块，不放真实品牌 logo（授权与美术一致性） */
  var providers = [
    { id: 'wx', mono: '微', name: '微信', hue: 140 },
    { id: 'qq', mono: 'Q', name: 'QQ', hue: 205 },
    { id: 'wb', mono: '博', name: '微博', hue: 14 },
    { id: 'apple', mono: '', name: 'Apple', hue: 260 }
  ];

  var artists = {
    '姜月初': { id: 'a1', fans: '284万', albums: 3, verified: true, hue: 205,
      bio: '古琴采样 + 弦乐编写，主张把山水留在无损里。' },
    '霓虹计划': { id: 'a2', fans: '511万', albums: 5, verified: true, hue: 312,
      bio: '夜间合成器计划，两张专辑都在凌晨的高速服务区完成母带。' },
    '陈屿': { id: 'a3', fans: '96万', albums: 2, verified: false, hue: 34,
      bio: '木吉他与人声，录音多在老宅堂屋完成。' },
    'OPAL': { id: 'a4', fans: '173万', albums: 4, verified: true, hue: 168,
      bio: '氛围电子与水声采样，现场以模块合成为主。' }
  };

  /* 主题与强调色的名册：三页（播放器 / 手机机身 / 认证页）共用同一份定义，
     sw 是色卡预览的三段色，hsl 与 tokens.css 里的强调色轴严格对齐。 */
  var themes = [
    { id: 'obsidian', name: '墨夜',   en: 'Obsidian', sw: ['#06070a', '#2b323d', '#7fd6e6'] },
    { id: 'abyss',    name: '深海',   en: 'Abyss',    sw: ['#070b1a', '#22305e', '#5aa2ff'] },
    { id: 'ember',    name: '暮山',   en: 'Ember',    sw: ['#0d0a07', '#3a2a17', '#ffb454'] },
    { id: 'verdant',  name: '苔原',   en: 'Verdant',  sw: ['#06100c', '#1d3a2f', '#4ade9d'] },
    { id: 'plasma',   name: '霓虹',   en: 'Plasma',   sw: ['#08060f', '#3a1f57', '#e879f9'] },
    { id: 'linen',    name: '素白',   en: 'Linen',    sw: ['#f4f1ea', '#d8d2c4', '#4f4a3d'] }
  ];
  var accents = [
    { id: 'moonlight', name: '月白', hsl: 'hsl(190 88% 58%)' },
    { id: 'jade',      name: '翡翠', hsl: 'hsl(158 70% 48%)' },
    { id: 'amber',     name: '琥珀', hsl: 'hsl(36 94% 56%)'  },
    { id: 'vermilion', name: '朱砂', hsl: 'hsl(6 88% 60%)'   },
    { id: 'orchid',    name: '幽兰', hsl: 'hsl(276 84% 64%)' },
    { id: 'glacier',   name: '冰川', hsl: 'hsl(212 92% 60%)' }
  ];

  return {
    albums: albums, tracks: tracks, playlists: playlists,
    user: user, plans: plans, devices: devices, notifications: notifications,
    hotSearches: hotSearches, searchTabs: searchTabs, qualityOptions: qualityOptions,
    providers: providers, artists: artists, themes: themes, accents: accents
  };
})();
