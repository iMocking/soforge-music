/* SOFORGE MUSIC · Console 演示数据 —— design/console/scripts/cdata.js 的 TypeScript 移植。
   原则照抄上游：形制取自代码，不取自想象；每条记录都能指回 internal/ 里的出处。
   邮箱一律 soforge.dev 虚构域，不含任何真实凭据。
   数值计算（rnd / mmss / stampISO）逐行对齐，所以刷新后读到的仍是同一份快照。 */

import { mmss, rnd, stampISO } from '../lib/format';

export type Auth = 'none' | 'user' | 'admin';
export type GapPri = 'now' | 'next' | 'later';
export type JobState = 'done' | 'skip' | 'fail' | 'run';
export type LogLevel = 'INFO' | 'WARN' | 'ERR';
export type Role = 'listener' | 'admin';

export interface ApiRow {
  m: 'GET' | 'POST';
  p: string;
  auth: Auth;
  /** 响应是否套 {"data":…} 信封——/healthz 与 /readyz 是裸 JSON，容易漏。 */
  env: boolean;
  area: string;
  q: string;
  ok: string;
  note: string;
  src: string;
}

export interface Gap {
  id: string;
  pri: GapPri;
  area: string;
  t: string;
  d: string;
  e: string;
  s: string;
}

export interface Provider {
  name: string;
  enabled: boolean;
  ingestible: boolean;
  attribution: string;
  base: string;
  role: string;
  why: string;
}

/** 形制与 store.Track 的 json tag 一一对应（internal/store/models.go:20-42）。 */
export interface Track {
  id: number;
  source: string;
  externalId: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  durationText: string;
  artworkUrl: string;
  license: string;
  attribution: string;
  sourceUrl: string;
  objectKey: string;
  ingestedAt: string | null;
  previewOnly: boolean;
  bitrateKbps: number;
  bitDepth: number;
  sampleRate: number;
  lossless: boolean;
  playCount: number;
  sizeMB: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUser {
  id: number;
  email: string;
  nickname: string;
  role: Role;
  emailVerified: boolean;
  createdAt: string;
  lastLoginAt: string;
  via?: string;
}

export interface Job {
  id: string;
  src: string;
  ext: string;
  state: JobState;
  bytes: number;
  ms: number;
  at: string;
  msg?: string;
  http?: number;
  code?: string;
}

export interface LogLine {
  t: string;
  lv: LogLevel;
  /** 原稿在这里内嵌 <em> 标记高亮键名；移植时保留原文，渲染交给 lib/highlight.tsx 解析。 */
  m: string;
}

export interface HealthSnapshot {
  status: string;
  deps: Record<string, boolean>;
  providers: string[];
  time: string;
}

/* ---------- 1. 端点真值表 ----------
   auth: none | user | admin（gated 组的分层见 internal/server/server.go:75-118） */
export const API: ApiRow[] = [
  {
    m: 'POST', p: '/api/v1/admin/ingest', auth: 'admin', env: true, area: 'ingest',
    q: 'body = 完整曲目 JSON（至少 source 与 id）',
    ok: '201 {trackId, objectKey, bytes, contentType}',
    note: '同步请求：超时 max(egress.timeout_seconds, 10min)。许可不过 → 403；取流失败 → 502（但 codeFor 无 502 分支，信封 code 落 internal_error）。',
    src: 'internal/server/handlers_music.go:319-382',
  },
  {
    m: 'GET', p: '/api/v1/admin/tracks', auth: 'admin', env: true, area: 'library',
    q: 'limit（默认 50；≤0 或 >200 都回落 50）',
    ok: '200 {tracks: Track[], total}',
    note: '只返回 object_key <> "" 的行，按 ingested_at DESC。没有 offset，也没有筛选——total 就是本次返回条数，不是库内总数。',
    src: 'internal/store/store.go:151-159',
  },
  {
    m: 'POST', p: '/api/v1/admin/users/:userId/role', auth: 'admin', env: true, area: 'users',
    q: 'body = {"role":"listener"|"admin"}',
    ok: '200 {updated}',
    note: '角色只认两个值，其余 400。改的是库里的 role，已签发的 JWT 不变——对方的 admin 权限要等下次登录才生效或失效。',
    src: 'internal/server/handlers_auth.go:150-160',
  },
  {
    m: 'GET', p: '/api/v1/sources', auth: 'user', env: true, area: 'sources', q: '—',
    ok: '200 {providers:[{name,ingestible,attribution}], lyrics:[string], egress}',
    note: '需要登录（在 gated 组内）。这是后台唯一的音源清单来源，只读。',
    src: 'internal/server/handlers_music.go:405-427',
  },
  {
    m: 'GET', p: '/api/v1/stats', auth: 'user', env: true, area: 'overview', q: '—',
    ok: '200 {counts, providers, egress}',
    note: 'counts 键形如 tracks:audius / users / tracksTotal / favorites / ingested。未连库直接 503。',
    src: 'internal/store/store.go:203-235',
  },
  {
    m: 'GET', p: '/healthz', auth: 'none', env: false, area: 'overview', q: '—',
    ok: '200 {status:"up", deps:{postgres,redis,rustfs,login}, providers, time}',
    note: '裸 JSON，且只反映「客户端是否初始化」，不探活——依赖进程还在但连不上时这里照旧 up。',
    src: 'internal/server/server.go:148-158',
  },
  {
    m: 'GET', p: '/readyz', auth: 'none', env: false, area: 'overview', q: '—',
    ok: '200 {status:"ready"} / 503 {status:"degraded", unavailable:[…]}',
    note: '这条才真做 Ping（2s 超时），只检 PG 与 Redis，不检 RustFS。',
    src: 'internal/server/server.go:160-180',
  },
  {
    m: 'GET', p: '/catalog/tracks', auth: 'none', env: true, area: 'library',
    q: 'q / album / artist / limit / offset', ok: '200 {tracks, total}',
    note: '游客可访问的本地镜像查询，有 offset——后台「未入库镜像」这一档只能靠它拼。',
    src: 'internal/server/handlers_music.go',
  },
  {
    m: 'GET', p: '/api/v1/search', auth: 'user', env: true, area: 'ingest',
    q: 'q / source / limit', ok: '200 {results:[{source,tracks}], errors}',
    note: '入库表单的「先搜再选」就靠它；每源超时 per_provider_timeout_seconds=8。',
    src: 'config/config.yaml:72-75',
  },
  {
    m: 'GET', p: '/api/v1/tracks/:id/stream', auth: 'none', env: false, area: 'library',
    q: 'source', ok: '302 或 200 流；头 X-Stream-Mode: redirect|proxy|vault',
    note: '路径参数是远端 ID（externalId），传落库主键会 404——后台试听按钮必须用它。',
    src: 'README.md「Track 有两套键名」',
  },
];

/* ---------- 2. 能力缺口清单 ----------
   成熟运营后台会做、但这个后端没有端点的事。界面对应控件一律禁用并给理由。 */
export const GAPS: Gap[] = [
  {
    id: 'G-1', pri: 'now', area: 'library', t: '下架 / 删除已入库音频',
    d: 'storage.Delete 已实现但全仓无调用方；对象与曲库行一旦写入，后台没有任何路径能撤。版权方撤回授权时只能人工进桶删。',
    e: 'internal/storage/rustfs.go:134-137（无 caller）',
    s: 'DELETE /api/v1/admin/tracks/:id  → 删对象 + 清 object_key/ingested_at',
  },
  {
    id: 'G-2', pri: 'now', area: 'library', t: '曲库列表筛选与翻页',
    d: 'ListIngested 只吃 limit，无 offset、无 source 过滤、无关键词。后台只能拿到「最近入库的前 200 条」，翻页是本地切片假象。',
    e: 'internal/store/store.go:151-159',
    s: 'GET /api/v1/admin/tracks?limit&offset&source&q&sort',
  },
  {
    id: 'G-3', pri: 'now', area: 'ingest', t: '批量入库与任务队列',
    d: 'ingest 是同步单条请求，没有 job 表、没有进度、没有重试。批量 200 首要串行等 200 次下载，中途关页面即失去全部反馈。',
    e: 'internal/server/handlers_music.go:319-382',
    s: 'POST /api/v1/admin/ingest/batch + GET /api/v1/admin/jobs/:id',
  },
  {
    id: 'G-4', pri: 'next', area: 'users', t: '用户列表 / 搜索 / 详情',
    d: '没有 GET /admin/users。后台只能凭 userId 改角色，无法回答「这个邮箱是谁、注册多久、还有没有活跃」。',
    e: 'internal/server/server.go:115-118（仅三条 admin）',
    s: 'GET /api/v1/admin/users?q&limit&offset',
  },
  {
    id: 'G-5', pri: 'next', area: 'users', t: '封禁与令牌吊销',
    d: 'role 只有 listener/admin 两档，没有禁用位；JWT 无状态且没有吊销表，签发后 TTL 内始终有效。',
    e: 'internal/store/models.go:5-8；无 logout/refresh 端点',
    s: 'POST /api/v1/admin/users/:id/status + jti 黑名单或缩短 TTL',
  },
  {
    id: 'G-6', pri: 'next', area: 'users', t: '管理员自助授予',
    d: 'admin 只在登录时按 auth.admin_emails 播种；该列表默认空数组，第一个管理员必须改配置重启才能进门。',
    e: 'internal/config/config.go:169-181；config/config.yaml:116',
    s: '保留 admin_emails 引导 + 允许 admin 提升已有用户（带审计）',
  },
  {
    id: 'G-7', pri: 'next', area: 'sources', t: '音源开关热更新',
    d: 'enabled / ingestible / base_url 全在 yaml，改动要重启进程。后台只能读 /sources，无法启停或调超时。',
    e: 'internal/config/config.go:45-53',
    s: 'GET/PUT /api/v1/admin/settings/providers（写入运行期覆盖层）',
  },
  {
    id: 'G-8', pri: 'later', area: 'sources', t: '音源健康与配额可见性',
    d: '每源超时与失败只落日志，/sources 不含成功率、延迟、限流状态，排障要在 stdout 里翻。',
    e: 'internal/server/server.go:115（无 metrics 端点）',
    s: 'GET /api/v1/admin/providers/health',
  },
  {
    id: 'G-9', pri: 'next', area: 'storage', t: '对象存储用量与孤儿对象',
    d: '入库只记 bytes 于响应里，库里不存大小；对象写了但登记失败只留一行日志，桶与表无从对账。',
    e: 'internal/server/handlers_music.go:370-377',
    s: 'track.size_bytes 列 + GET /api/v1/admin/storage/audit',
  },
  {
    id: 'G-10', pri: 'later', area: 'quality', t: '音频规格校验',
    d: 'lossless / bitrateKbps 直接抄上游声明，后台没有一次实测；标称 FLAC 实为转码的情况无从发现。',
    e: 'internal/store/models.go:31-33',
    s: '入库后 ffprobe 落库 + GET /api/v1/admin/tracks/:id/probe',
  },
  {
    id: 'G-11', pri: 'later', area: 'quality', t: '歌词匹配质量',
    d: 'lyrics 端点没有来源/置信度/人工校对入口，错词只能等上游改。',
    e: 'internal/music/service.go:101-107',
    s: 'GET /api/v1/admin/lyrics/pending + 校对提交端点',
  },
  {
    id: 'G-12', pri: 'later', area: 'audit', t: '操作审计日志',
    d: '改角色、入库都没有留「谁在什么时候对哪条做了什么」，事后无从追责。',
    e: '全仓无 audit 表（internal/store/models.go 七张表）',
    s: 'admin_audit 表 + GET /api/v1/admin/audit',
  },
  {
    id: 'G-13', pri: 'later', area: 'overview', t: '播放趋势与统计维度',
    d: '/stats 只有总量计数，没有时间序列；play_count 有列但无按日聚合与端点。',
    e: 'internal/store/store.go:203-235',
    s: 'GET /api/v1/admin/stats/series?gran=day',
  },
  {
    id: 'G-14', pri: 'later', area: 'auth', t: '登出与会话管理',
    d: '没有 logout 与 refresh 端点，前端只能删本地令牌；后台「退出」按钮不能声称撤销了服务端会话。',
    e: 'internal/server/server.go（auth 组无此路由）',
    s: 'POST /api/v1/auth/logout + 短 TTL 轮换',
  },
];

/* ---------- 3. 音源（照 config/config.yaml:76-106） ---------- */
export const PROVIDERS: Provider[] = [
  {
    name: 'audius', enabled: true, ingestible: true, attribution: 'via Audius (Open Music License)',
    base: 'https://api.audius.co', role: '长线主源',
    why: 'OML 明确允许转存，是唯一能合法入库的零注册全曲源。',
  },
  {
    name: 'itunes', enabled: true, ingestible: false, attribution: 'provided courtesy of iTunes',
    base: 'https://itunes.apple.com', role: '元数据 / 30s 试听',
    why: '条款禁止缓存整段音频，只贡献封面、专辑与试听直连。',
  },
  { name: 'lrclib', enabled: true, ingestible: false, attribution: '', base: 'https://lrclib.net', role: '歌词', why: '仅歌词源，不参与音频链路。' },
  {
    name: 'subsonic', enabled: false, ingestible: true, attribution: 'self-hosted',
    base: 'https://demo.navidrome.org/rest', role: '自建高质量档',
    why: '默认关；填了自己的实例再开，开启后即可入库。',
  },
  { name: 'meting', enabled: false, ingestible: false, attribution: '', base: 'http://127.0.0.1:8081/api', role: '灰色旁路', why: '条款不明，默认关且永不入库。' },
];

/* ---------- 4. 曲库镜像 ----------
   ingested=true 的行是 GET /admin/tracks 真会返回的；false 的行后台目前取不到，
   由 /catalog/tracks 拼出来，界面上必须标明这一点。
   列序：曲名 艺人 专辑 源 远端ID 是否入库 位深(FLAC)/码率kbps(有损) 编码 */
const SEEDS: [string, string, string, string, string, boolean, number, 'FLAC' | 'MP3' | 'AAC'][] = [
  ['云海尽处', '姜月初', '万妖图录', 'audius', '3QkR7mVdLpQw', true, 24, 'FLAC'],
  ['长街灯雨', '姜月初', '万妖图录', 'audius', '3QkR7mVe2xKd', true, 16, 'FLAC'],
  ['夜行高速', '霓虹计划', '午夜频道', 'audius', '7Bn2YqLt9sRc', true, 16, 'FLAC'],
  ['无人电台', '霓虹计划', '午夜频道', 'audius', '7Bn2YqM4vWpE', true, 24, 'FLAC'],
  ['归途', '陈屿', '旷野信笺', 'audius', '5Xc8VdR1nJmK', true, 16, 'FLAC'],
  ['风吹过的镇', '陈屿', '旷野信笺', 'audius', '5Xc8VdS7pQbT', true, 24, 'FLAC'],
  ['深潜', 'OPAL', '液态深渊', 'audius', '9Lm4KdPz0wYr', true, 24, 'FLAC'],
  ['潮汐锁定', 'OPAL', '液态深渊', 'audius', '9Lm4KeQa3vXs', true, 16, 'FLAC'],
  ['子夜公交', '霓虹计划', '午夜频道', 'audius', '7Bn2YrNc8dFh', true, 160, 'MP3'],
  ['雾中灯塔', '姜月初', '万妖图录', 'audius', '3QkR8nWe5tYk', true, 24, 'FLAC'],
  ['南下', '陈屿', '旷野信笺', 'audius', '5Xc8WbTf2mQp', true, 16, 'FLAC'],
  ['水下呼吸', 'OPAL', '液态深渊', 'audius', '9Lm4LfRb6nJd', true, 24, 'FLAC'],
  ['苔原', 'OPAL', '液态深渊', 'audius', '9Lm4LgSc1kVt', true, 16, 'FLAC'],
  ['十七楼', '霓虹计划', '午夜频道', 'audius', '7Bn2ZpTg4hMn', true, 16, 'FLAC'],
  ['旧战场', '姜月初', '万妖图录', 'audius', '3QkR9oXf8rLw', true, 24, 'FLAC'],
  ['灶糖', '陈屿', '旷野信笺', 'audius', '5Xc8XcUg3pKs', true, 16, 'FLAC'],
  ['信天游', '陈屿', '旷野信笺', 'audius', '5Xc8XdVh9qJr', true, 24, 'FLAC'],
  ['玻璃海', 'OPAL', '液态深渊', 'audius', '9Lm4MhTd2wGq', true, 16, 'FLAC'],
  ['末班地铁', '霓虹计划', '午夜频道', 'audius', '7Bn3AqUh5sFp', true, 16, 'FLAC'],
  ['点灯', '姜月初', '万妖图录', 'audius', '3QkRapYg6tHn', true, 24, 'FLAC'],
  ['将雪', '陈屿', '旷野信笺', 'audius', '5Xc8YeWi4rDm', true, 16, 'FLAC'],
  ['声呐', 'OPAL', '液态深渊', 'audius', '9Lm5NiXj7qCk', true, 24, 'FLAC'],
  ['副驾', '霓虹计划', '午夜频道', 'audius', '7Bn3BrXj2pBl', true, 16, 'FLAC'],
  ['山影', '姜月初', '万妖图录', 'audius', '3QkRbqYk9mAg', true, 16, 'FLAC'],
  /* 以下未入库。前两条是 audius：条款允许转存、也拿得到整段流，只是还没人点过入库，
     所以入库页的候选表里有可点的行，而不是整页禁用。 */
  ['雪线', 'OPAL', '液态深渊', 'audius', '3QkRc2Hn8wLd', false, 24, 'FLAC'],
  ['晚风过境', '霓虹计划', '午夜频道', 'audius', '5Xc8ZfYj7tWn', false, 16, 'FLAC'],
  /* 其余来自 itunes / meting 的元数据镜像，条款不允许整段转存 */
  ['Ring of Light', 'Aurora Field', 'Nightline Sessions', 'itunes', '1490053312', false, 128, 'AAC'],
  ['Slow Static', 'Aurora Field', 'Nightline Sessions', 'itunes', '1490053318', false, 128, 'AAC'],
  ['Kerosene Sky', 'Vela Nine', 'Low Orbit', 'itunes', '1583220977', false, 256, 'AAC'],
  ['Low Orbit (Reprise)', 'Vela Nine', 'Low Orbit', 'itunes', '1583220981', false, 256, 'AAC'],
  ['寒山', '陆知野', '拓片', 'meting', 'NET-441207', false, 320, 'MP3'],
  ['拓片 II', '陆知野', '拓片', 'meting', 'NET-441212', false, 320, 'MP3'],
];

/** 夹具基准时刻：所有「多久以前」都以它为准，保证读数可复现。 */
export const NOW = new Date('2026-12-28T02:10:00Z');

/** FLAC 按位深/采样率取常见实测中值（不是奈奎斯特上限）。 */
const FLAC_KBPS: Record<string, number> = {
  '16-44100': 820, '16-48000': 900, '16-96000': 1750,
  '24-44100': 1350, '24-48000': 1500, '24-96000': 2450,
};

function buildTracks(): Track[] {
  return SEEDS.map((r, i) => {
    const [title, artist, album, source, ext, done, bit, codec] = r;
    const R = rnd(source + ext);
    const dur = 168 + Math.floor(R() * 160);
    const lossless = codec === 'FLAC';
    const rate = lossless ? [44100, 48000, 96000][Math.floor(R() * 3)] : 44100;
    const kbps = lossless ? 0 : bit;
    const days = Math.floor(R() * 46);
    const ing = new Date(NOW.getTime() - (days * 86400 + Math.floor(R() * 42000)) * 1000);
    const created = new Date(ing.getTime() - Math.floor(R() * 9 * 86400000));
    const plays = Math.floor(R() * (done ? 4200 : 30));
    /* 体积 = 时长 × 码率 ÷ 8 */
    const mb = (dur * (lossless ? (FLAC_KBPS[bit + '-' + rate] || 1200) : kbps)) / 8 / 1024;
    const ext2 = lossless ? 'flac' : codec === 'AAC' ? 'm4a' : 'mp3';
    const prov = PROVIDERS.filter((p) => p.name === source)[0];
    return {
      id: 1041 + i,
      source,
      externalId: ext,
      title,
      artist,
      album,
      duration: dur,
      durationText: mmss(dur),
      artworkUrl: 'https://art.soforge.dev/' + source + '/' + ext + '.jpg',
      license: source === 'audius' ? 'Open Music License 1.1' : source === 'itunes' ? 'Apple Terms (preview only)' : '不明（第三方聚合）',
      attribution: prov ? prov.attribution : '',
      sourceUrl: 'https://' + source + '.soforge.dev/track/' + ext,
      objectKey: done ? 'audio/' + source + '/' + ext + '.' + ext2 : '',
      ingestedAt: done ? stampISO(ing) : null,
      /* previewOnly 跟的是源条款（能不能整段取流），不是本行的入库状态 */
      previewOnly: !(prov && prov.ingestible),
      bitrateKbps: kbps,
      bitDepth: lossless ? bit : 16,
      sampleRate: rate,
      lossless,
      playCount: plays,
      sizeMB: Math.round(mb * 100) / 100,
      createdAt: stampISO(created),
      updatedAt: stampISO(done ? ing : created),
    };
  });
}

export const TRACKS: Track[] = buildTracks();

/* ---------- 5. /healthz 与 /readyz 快照 ---------- */
export const HEALTH: HealthSnapshot = {
  status: 'up',
  deps: { postgres: true, redis: true, rustfs: true, login: true },
  providers: ['audius', 'itunes', 'lrclib'],
  time: '2026-12-28T02:09:41Z',
};
export const READY = { status: 'ready' };

/* ---------- 6. /stats 快照（键形制与 store.Stats 一致） ---------- */
export const STATS = {
  counts: {
    'tracks:audius': 1284, 'tracks:itunes': 396, 'tracks:lrclib': 0,
    users: 218, tracksTotal: 1680, favorites: 1904, ingested: 1284,
  } as Record<string, number>,
  providers: ['audius', 'itunes', 'lrclib'],
  egress: 'direct',
};

/* ---------- 7. 用户（形制同 store.User） ---------- */
export const USERS: AdminUser[] = [
  {
    id: 1, email: 'ops@soforge.dev', nickname: '库务 · 宋', role: 'admin', emailVerified: true,
    createdAt: '2025-11-04T06:12:00Z', lastLoginAt: '2026-12-28T01:55:12Z', via: 'admin_emails',
  },
  {
    id: 7, email: 'ingest@soforge.dev', nickname: '入库值守', role: 'admin', emailVerified: true,
    createdAt: '2026-03-19T09:40:00Z', lastLoginAt: '2026-12-27T14:02:31Z', via: 'setUserRole',
  },
  { id: 12, email: 'lu_zhiye@soforge.dev', nickname: '陆知野', role: 'listener', emailVerified: true, createdAt: '2023-04-18T11:20:00Z', lastLoginAt: '2026-12-28T00:41:07Z' },
  { id: 38, email: 'chenyu@soforge.dev', nickname: '陈屿', role: 'listener', emailVerified: true, createdAt: '2026-01-07T03:11:00Z', lastLoginAt: '2026-12-26T22:18:44Z' },
  { id: 51, email: 'opal@soforge.dev', nickname: 'OPAL', role: 'listener', emailVerified: false, createdAt: '2026-05-22T08:02:00Z', lastLoginAt: '2026-12-20T13:09:52Z' },
  { id: 66, email: 'nightline@soforge.dev', nickname: '霓虹计划', role: 'listener', emailVerified: true, createdAt: '2026-06-02T12:45:00Z', lastLoginAt: '2026-12-25T09:33:10Z' },
  { id: 88, email: 'qa@soforge.dev', nickname: '走查号', role: 'listener', emailVerified: true, createdAt: '2026-11-11T01:01:00Z', lastLoginAt: '2026-12-27T05:44:19Z' },
  { id: 97, email: 'fresh@soforge.dev', nickname: '新用户', role: 'listener', emailVerified: false, createdAt: '2026-12-27T23:58:41Z', lastLoginAt: '2026-12-27T23:58:41Z' },
];

/* ---------- 8. 入库作业（演示：后端没有 job 表，见 G-3） ---------- */
export const JOBS: Job[] = [
  { id: 'J-2207', src: 'audius', ext: '3QkR7mVdLpQw', state: 'done', bytes: 48213402, ms: 7412, at: '01:41:08' },
  { id: 'J-2206', src: 'audius', ext: '9Lm4MhTd2wGq', state: 'done', bytes: 39884216, ms: 6180, at: '01:40:52' },
  { id: 'J-2205', src: 'audius', ext: '7Bn3AqUh5sFp', state: 'skip', bytes: 0, ms: 210, at: '01:40:44', msg: '已入库（object_key 非空）' },
  { id: 'J-2204', src: 'itunes', ext: '1490053312', state: 'fail', bytes: 0, ms: 180, at: '01:39:12', http: 403, msg: '许可判定拒绝对该源整段转存' },
  { id: 'J-2203', src: 'audius', ext: '5Xc8XdVh9qJr', state: 'fail', bytes: 0, ms: 15022, at: '01:37:50', http: 502, msg: '取流失败：上游 403', code: 'internal_error' },
  { id: 'J-2202', src: 'audius', ext: '3QkRbqYk9mAg', state: 'run', bytes: 0, ms: 0, at: '—' },
];

/* ---------- 9. 日志摘录（措辞照 handlers_music.go 的 slog 文案） ---------- */
export const LOGS: LogLine[] = [
  { t: '01:41:08', lv: 'INFO', m: '入库完成 <em>key</em>=audio/audius/3QkR7mVdLpQw.flac <em>bytes</em>=48213402 <em>source</em>=audius <em>id</em>=3QkR7mVdLpQw' },
  { t: '01:39:12', lv: 'WARN', m: 'ingest 拒绝 <em>source</em>=itunes <em>id</em>=1490053312 <em>err</em>=许可判定拒绝整段转存' },
  { t: '01:37:50', lv: 'ERR', m: '取流失败 <em>source</em>=audius <em>id</em>=5Xc8XdVh9qJr <em>err</em>=上游 403：rate limited' },
  { t: '01:30:04', lv: 'INFO', m: '角色变更 <em>uid</em>=7 <em>role</em>=admin <em>by</em>=1' },
  { t: '01:22:41', lv: 'WARN', m: '对象已写入但数据库登记失败 <em>key</em>=audio/audius/9Lm4KeQa3vXs.flac <em>trackID</em>=1048 <em>err</em>=context deadline exceeded' },
  { t: '01:10:00', lv: 'INFO', m: 'search <em>q</em>=潮汐锁定 <em>sources</em>=3 <em>ok</em>=2 <em>ms</em>=742' },
  { t: '00:58:31', lv: 'ERR', m: 'smtp 发送失败 <em>to</em>=*** <em>err</em>=550 quota exceeded' },
];

/* ---------- 10. 趋势（演示：后端无时间序列，见 G-13） ---------- */
function series(seed: string, n: number, base: number, jitter: number, trend: number): number[] {
  const R = rnd(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.max(0, Math.round(base + trend * i + (R() - 0.5) * jitter)));
  return out;
}

const DAYS = 30;
export const TREND = {
  ingested: series('ing', DAYS, 8, 12, 1.15),
  plays: series('play', DAYS, 640, 420, 12),
  users: series('usr', DAYS, 4, 6, 0.42),
};

/** 30 天窗口的日期标签，倒推到「今天」 */
export const DAY_LABELS: string[] = (() => {
  const out: string[] = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(NOW.getTime() - i * 86400000);
    out.push(d.getUTCMonth() + 1 + '/' + d.getUTCDate());
  }
  return out;
})();
