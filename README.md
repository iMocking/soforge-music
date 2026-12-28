# SoForge Music · 易创免费音乐

设计稿 `design/` 的 React 全家桶实现：沉浸式 Hi-Res 音乐播放器（`/`）与设计规范总览板（`/showcase`），以 npm workspaces monorepo 组织。

前后端实施进度、上线缺口的逐项评估见 [docs/implementation-status.md](docs/implementation-status.md)（2026-12-28 盘点，含本轮实机探针读数与本 README 的更正项）。

[AGENTS.md](AGENTS.md) 是给编码代理的操作约定——确切命令（含聚焦跑与后端起法）、仓库特有陷阱、调试路线、提交与推送边界。人读也无妨：命令与安全边界以那里为准（那份要求随改随修），产品说明、接口清单、端口表仍以本文为准。

## 技术栈

- React 19 + React DOM 19 + React Router 7 data router（`createBrowserRouter` + `RouterProvider`）+ Vue Router 风格集中式路由表（`/` 与 `/showcase`）
- Zustand 5（`persist` 持久化到 `localStorage`：播放器存档 `soforge-music-design-v1`，收藏与歌单另存 `soforge-music-playlists-v1`，两边互不写脏）
- Vite 7 + TypeScript 5.9
- ESLint 9（flat config）+ typescript-eslint 8 + eslint-plugin-react-hooks + eslint-plugin-react-refresh
- Vitest 4 + @testing-library/react 16 + jsdom 26

不引入 UI 组件库，样式沿用设计稿 CSS；声音来自本地合成的免版权 mp3（`npm run gen:audio`，见「真实播放」）。另有 Go 后端（Gin + GORM/PostgreSQL + Redis + RustFS + Casbin + SMTP 验证码登录，入口 `cmd/api`），本机起法见 `docker-compose.yml` 头部；播放器已挂上后端真源（曲库 / 封面 / 歌词 / 收藏，见下节「前端数据对接」），后端缺席或限流时整条链路回落到本地演示集且不阻断播放。旧的中转模块 `RealCatalog` / `useRealCatalog` 已被 `store/audioBind.ts` + `store/useCatalogAudio.ts` 取代并删除。

## monorepo 目录结构

```
.
├── package.json              # 根：npm workspaces + 统一脚本（-w @soforge/web 委托）
├── package-lock.json
├── README.md
├── AGENTS.md                 # 编码代理的操作约定：命令、陷阱、边界（分工见开头）
├── docs/implementation-status.md  # 前后端完成度与上线缺口的逐项盘点
├── docker-compose.yml        # 本机依赖：PG + Redis + RustFS（启动顺序写在文件头部）
├── .env.example              # 凭据注入模板：cp 成 .env，cmd/api 自动读（.gitignore 已忽略 .env）
├── design/                   # 唯一事实来源（未修改）
├── apps/
│   └── web/                  # @soforge/web
│       ├── index.html        # Google Fonts 链接、内联 data SVG favicon、html[data-*] 初始值
│       ├── eslint.config.js
│       ├── vite.config.ts
│       ├── src/
│       │   ├── main.tsx      # 入口：<StrictMode><RouterProvider router={router} /></StrictMode>
│       │   ├── App.tsx       # 根布局（等价 App.vue 的 <RouterView/>：IconSprite + Outlet + 标题同步）
│       │   ├── router/       # Vue Router 风格集中式路由（见下方「路由组织」）
│       │   │   ├── types.ts          # RouteMeta / RouteHandle / AppRouteRecord
│       │   │   ├── constants.ts      # 标题、ROUTE_PATHS、ROUTE_NAMES（纯常量）
│       │   │   ├── routes.tsx        # 唯一路由表 appRoutes（layout + 子路由 + 通配重定向）
│       │   │   ├── adapter.tsx       # 递归适配为 React Router RouteObject[]
│       │   │   ├── useRouteMeta.ts   # 用 useMatches 取最深的 meta.title
│       │   │   ├── index.tsx         # toReactRouterRoutes + createBrowserRouter
│       │   │   └── router.test.tsx   # 路由表 / 适配器 / 标题与重定向测试
│       │   ├── pages/        # PlayerPage / ShowcasePage（+ 测试）
│       │   ├── components/   # TopBar、NowView、LyricsView、QueueView、LibraryView、Dock、
│       │   │                 # WaveProgress、RangeSlider、SettingsSheet、Stage、Toasts、Icon、Row、
│       │   │                 # VinylDisc、Cover（远端封面受控渲染：取不到即换色相占位，不留破图）
│       │   │   └── showcase/ # TokenTable、ShowcaseWaveDemo
│       │   ├── store/        # playerStore（Zustand + persist + 防御式水合 + 曲库真源/退避闸门）、
│       │   │                 # playlistStore（收藏真源 + 常听/收藏/默认三张系统单与用户歌单）、
│       │   │                 # audioBind（真源 → `<audio>` 取流绑定）、useCatalogAudio（远端取流补装）
│       │   ├── data/         # 曲目/专辑/歌单/歌词、主题与强调色常量；audio.ts + envelopes/（生成物）
│       │   ├── lib/          # format（mmss/歌词索引）、wave（散列/平滑路径）、contrast（WCAG）、
│       │   │                 # audioEngine（WebAudio 图单例）、audioAssets（生成物读取缝 + 回落）、
│       │   │                 # api（同源 /api/v1 客户端 + Retry-After 口径）、trackBridge（上游曲目 → 前端形状）、
│       │   │                 # coverSrc（封面 URL 可取性判定）、favoritesSync/Gateway/Seed（本地优先 + 登录后同步）
│       │   ├── hooks/        # usePlayerClock（真实时钟）、useAudioLevels（电平动画）、usePlayerTheme、
│       │   │                 # useToasts、useDiscSpin、useLyrics（取词三态：取数中 / 确实没词 / 请求失败）、
│       │   │                 # failureNotice（失败口径一次性去重：曲库限流 / 取流 MediaError）
│       │   ├── styles/       # tokens.css / base.css / player.css / showcase.css
│       │   ├── assets/art/   # 5 张封面（经 Vite import 哈希）
│       │   ├── assets/audio/ # t1–t8.mp3（npm run gen:audio 生成，免版权）
│       │   └── test/         # setup.ts（matchMedia / ResizeObserver / rAF 等 polyfill）、utils
│       └── dist/             # npm run build 产物
├── config/                   # 运行配置：app.* 端口（cmd/api 与 Vite dev/preview 读同一份，apiport=9000）
├── cmd/ internal/            # Go 后端：cmd/{api,seed,migration} + internal/{config,server,store,cache,storage,auth,music,rbac}
└── vibe_images/              # 参考图（未修改）
```

## 路由组织（Vue Router 风格）

运行时仍使用 React Router 7 的 data router（`createBrowserRouter` + `RouterProvider`），但不写 JSX `<Routes>/<Route>`，而是学习 vue-router 用集中式路由表声明 `path / name / component / meta / redirect / children`：

| 文件 | 职责（对应 Vue Router 概念） |
| --- | --- |
| `src/router/types.ts` | `RouteMeta`（`title` 必填、可扩展）、`RouteHandle`、`AppRouteRecord` |
| `src/router/constants.ts` | `PLAYER_TITLE`、`SHOWCASE_TITLE`、`ROUTE_PATHS`、`ROUTE_NAMES` 等纯常量（不依赖页面，避免循环引用） |
| `src/router/routes.tsx` | 唯一路由表 `appRoutes`：根布局 `{ path: '/', name: 'layout', component: App, children: [...] }`，子路由含 `path/name/component/meta.title`，兜底 `{ path: '*', name: 'not-found', redirect: '/' }` |
| `src/router/adapter.tsx` | 薄适配层 `toReactRouterRoutes()`：把 `name` + `meta` 展开进 `handle`；`path: ''` 叶子转为 `index: true`；有 `children` 递归生成嵌套路由；`redirect` 转为 `<Navigate replace />` |
| `src/router/useRouteMeta.ts` | 用 `useMatches()` 从最深匹配向上找带 `title` 的 `handle` |
| `src/router/index.tsx` | `routes = toReactRouterRoutes(appRoutes)`、`router = createBrowserRouter(routes)`（等价 `createRouter({ history: createWebHistory(), routes })`） |
| `src/App.tsx` | 根布局（等价 `App.vue` 的 `<RouterView/>`）：`<IconSprite />` + `<Outlet />`；用 `useRouteMeta()` + `useEffect` 在 `meta.title` 变化时写入 `document.title` |
| `src/main.tsx` | `<StrictMode><RouterProvider router={router} /></StrictMode>` |

- **新增页面**：创建页面组件 → 在 `appRoutes` 根布局的 `children` 中追加一条 `{ path, name, component, meta: { title } }`（页面直接静态导入，保持首屏同步渲染）；如为多级页面可继续用 `children` 嵌套，其父记录渲染 `<Outlet />`。导航链接使用 `ROUTE_PATHS`，路由名使用 `ROUTE_NAMES`。
- **`meta.title` 生效路径**：`meta` 在 `adapter` 中并入 React Router `handle` → 根布局 `useRouteMeta()` 取最深匹配的 `handle.title` → `useEffect` 更新 `document.title`；因此初始进入、路由切换与未知路由重定向后标题都会自动同步，页面组件不再各自设置标题。
- **`children` / `redirect` 对应关系**：Vue 的嵌套路由与 `<RouterView/>` = React Router 的 `children` + 根布局 `<Outlet />`；Vue 的 `redirect` / `/:pathMatch(.*)*` = 路由记录上的 `redirect` 经适配层生成 `<Navigate to={redirect} replace />`；`path: ''` 子路由 = `index: true` 索引路由。
- **测试隔离**：`src/test/utils.tsx` 的 `renderApp(initialPath)` 每次用 `createMemoryRouter(toReactRouterRoutes(appRoutes), { initialEntries: [initialPath] })` 直接构造，不依赖浏览器 `router` 单例。

## 命令

```bash
npm install          # 安装全部 workspace 依赖（生成/更新根 package-lock.json）
npm run gen:audio    # 本地合成 8 条免版权 mp3 + 振幅包络（详见「真实播放」）
npm run dev          # 启动 Web 开发服务器；端口读自 config/ 的 app.webport（config.local.yaml 优先，当前 9001）
npm run dev:all      # 同时启动 API + Web + Console（scripts/dev-all.mjs；日志带 [api]/[web]/[console] 前缀，Ctrl+C 三端一起退）
npm run dev:console  # 只启动运营后台（apps/console；端口读自 config/ 的 app.adminport，当前 9003，旧键名 consoleport 仍兼容）
npm run start        # 同 dev
npm run build        # tsc --noEmit && vite build（产物在 apps/web/dist）
npm run preview      # 预览生产构建（同一端口）
npm run lint         # ESLint 9 flat config
npm run typecheck    # tsc --noEmit
npm test             # Vitest 单次运行（非 watch）
```

根脚本 `dev/start/build/preview/lint/typecheck/test` 默认委托给 `@soforge/web`；同时也提供显式命名版本 `dev:web / start:web / build:web / preview:web / lint:web / typecheck:web / test:web`，便于后续多应用 workspace 扩展。

访问路径（当前端口 9001）：

- `http://localhost:9001/` 播放器页
- `http://localhost:9001/showcase` 设计规范总览板

生产构建为纯静态资源；部署到静态服务器时请为 `/showcase` 配置 SPA 回退到 `index.html`（`vite preview` 已自带回退）。

## 远程仓库与推送（双仓 `all`）

本仓在 Gitee 与 GitHub 各有一份公开镜像（`iMocking/soforge-music`）。日常推送走多远程 `all`——它挂了两条 `pushurl`，所以**一条 `git push` 同时落两端**：

```bash
git remote add all git@gitee.com:iMocking/soforge-music.git
git remote set-url --add --push all git@gitee.com:iMocking/soforge-music.git
git remote set-url --add --push all git@github.com:iMocking/soforge-music.git
git fetch all && git branch --set-upstream-to=all/main main   # 先 fetch 出 all/main，上游才指得过去
```

配好后 `git remote -v` 应看到 `all` 一行 `(fetch)` 加两行 `(push)`；裸 `git push` 的输出是**每个 URL 一行**（两条都已是最新时打两遍 `Everything up-to-date`）。单端远程 `gitee` / `github` 也保留着，只推一边或排查单边时用显式写法 `git push gitee main`。

三条边界：

- **配置属 `.git/config`，不随克隆传播。** 新克隆需要自己跑上面四行；想让约定生效到别人机器上，得另配 CI 或部署脚本，README 这段只是复现配方。
- **`all` 的 fetch 腿只读 gitee**（`remote.all.url`，git 不支持多 URL 拉取）。`git status` 的 ahead/behind 因此是相对 gitee 说的：GitHub 单边落后、或有人在网页端直接改了 GitHub，这里看不出来。要确认落点用 `git ls-remote github refs/heads/main` 对本地 HEAD，或 `git fetch github`。
- **两条腿按顺序各推一次，单边失败整体退出码非 0，而另一条可能已经推上去了**——两端会短暂分叉。看输出里 `To gitee.com…` / `To github.com…` 哪一段报错来决定重试哪边；重跑 `git push` 时已成功的那条只回 `Everything up-to-date`，不会重复写。

历史保持 append-only：不改写已推送的提交，不 `--force`、不 `commit --amend`。要修前面的问题就补一个后续提交，并在 message 里点名被修的缺陷——两端都已有的提交一旦被改写，就得对两个远端同时强推。

## 后端与接口（`cmd/api`）

依赖（PG / Redis / RustFS）与凭据注入的完整起法写在 `docker-compose.yml` 头部，这里只留端口与接口口径：

```bash
docker compose up -d          # soforge-pg / soforge-redis / soforge-rustfs，一律只绑 127.0.0.1
cp .env.example .env          # 本机凭据（.gitignore 已忽略 .env；模板里就是 compose 的开发口令）
go run ./cmd/api -migrate     # 首次：AutoMigrate 建表 + 准备存储桶
go run ./cmd/api              # 日常：默认不动库
```

### 端口唯一来源是 `config/`

`config.yaml` 是入库的公开基线，`config.local.yaml` 是你的本机覆盖（**不入库**：端口绑定与个人 SMTP 账号身份属本机，需要时自己建一份）、`SOFORGE_*` 再覆盖一次；`cmd/api` 与两个 Vite 工程读同一份，所以全仓没有写死的端口数字。

| 配置键 | 当前值 | 消费者 |
| --- | --- | --- |
| `app.apiport` | 9000 | `cmd/api` 监听口；`apps/web`、`apps/console` 的 dev proxy 把 `/api` 转到 `http://127.0.0.1:9000` |
| `app.webport` | 9001 | `apps/web` 的 Vite dev/preview |
| `app.mobileport` | 9002 | 预留槽位（`apps/` 下暂无 mobile 工程） |
| `app.adminport` | 9003 | `apps/console`（基线 `config.yaml` 与本机覆盖都用 `adminport`，与 Go 侧字段 `App.AdminPort` 同名；`readPort` 按「文件优先、键名其次」遍历，`consoleport` 只作旧本机文件的兼容别名。本机覆盖 `config/config.local.yaml` 不入库，新克隆直接读基线） |
| `app.desktopport` | 9004 | 预留槽位 |
| RustFS | 9010 / 9011 | S3 / 控制台（compose 映射，`storage.endpoint = 127.0.0.1:9010`） |

`.env` 里的 `SOFORGE_API_PORT` 保持注释状态——不设它，端口才归配置文件说了算；Vite 也跟着自动对齐，不必两头改。

Go 侧 `App` 只声明 `apiport` / `webport` / `adminport` 三个字段，`mobileport`、`desktopport` 是给前端工程预留的槽位约定（当前无人监听，谁建工程谁读；`consoleport` 已统一进 `adminport`）；根 `package.json` 里的 `dev:desktop` / `dev:admin` 仍指向 `@soforge/desktop` / `@soforge/admin` 这两个不存在的 workspace 名，`apps/console` 的包名是 `soforge-console`，要跑得 `npm run dev -w soforge-console` 或进目录执行。

### 信封与鉴权

以下形制都是 9000 端口现测所得，不是照抄代码注释。

- 成功：`{"data": …}`；失败：`{"error": "给人看的话", "code": "机器分支用的码", "details": …}`。`code` 由状态码映射：`bad_request` / `unauthenticated` / `forbidden` / `not_found` / `rate_limited` / `dependency_unavailable` / `unsupported` / `internal_error`。注意 `codeFor` 没有 502 分支，所以上游音源故障（HTTP 502）的 `code` 会落在 `internal_error`——按状态码分支而不是按 `code` 分支才区分得开。
- 两个探针是例外：`/healthz`、`/readyz` 不在 `/api/v1` 前缀下，也不套 `data`，直接给扁平对象 `{"status":"up","deps":{"postgres":true,"redis":true,"rustfs":true,"login":true},"providers":["audius","itunes"],"time":"…"}`；`/readyz` 不通时回 503 `{"status":"degraded","unavailable":["postgres"]}`。容器探针只读这几个字段，刻意保持扁平。
- 每个响应都带 `X-Request-Id`（请求没带就地生成，并原样进 `http` 日志的 `id` 字段），报障时给它。
- 凭据：`Authorization: Bearer <token>`。`?token=` 也认（实测 `/me?token=` 与 Bearer 等价），是给 `<audio>`、`<img>` 这类带不了请求头的标签用的。有效期 `security.token_expiration`（默认 3600 秒），登录响应里的 `expiresAt` 就是它。
- 角色边界只在 Casbin 判一次（`internal/rbac/rbac.go`），继承链 `admin ⊇ listener ⊇ guest`，新用户落库一律 `listener`。坏 token 直接 401 + `WWW-Authenticate: Bearer`，不静默降级成游客；缺凭据回 401、角色不够回 403（实测 listener token 打 `/admin/ingest` → `403 forbidden`），前端才分得清「弹登录」还是「没权限」。
- CORS 白名单是 `security.allow_origins`；留空 = 放行所有来源，只该出现在本机开发。命中白名单才回显 Origin 并带 `Allow-Credentials`，且 `Access-Control-Expose-Headers` 只放行 `Content-Length, Content-Range, Accept-Ranges, X-Request-Id, X-Stream-Mode, X-Source-Attribution`——浏览器里 `fetch` 读别的响应头会是空值。
- 依赖缺席不阻断试听：PG / Redis / RustFS 任一没连上，只让对应接口回 `503 dependency_unavailable`，搜索与 302 试听照旧（`/healthz` 的 `deps` 逐项报当前态）。

### 接口清单（除两个探针外，前缀 `/api/v1`）

| 方法 | 路径 | 角色 | 参数 | 说明 |
| --- | --- | --- | --- | --- |
| GET | `/healthz` | 公开 | — | 恒 200 的依赖快照，形制见上；不套 `data` |
| GET | `/readyz` | 公开 | — | readiness，只 ping「声明开启的依赖」，失败 503；不套 `data` |
| POST | `/auth/email-code` | 公开 | `{"email"}` | → `data.{sent:true, expiresInSeconds:300}`；6 位码走 SMTP，SMTP 仍是占位时退回 `LogMailer`，验证码进本机日志（标题里）。重发锁 `auth.resend_lock_seconds`、当日配额 `auth.daily_send_limit`；超频 429，除 `Retry-After` 头还带 `details.retryAfterSeconds`；邮箱格式不合法 400；投递失败 502 |
| POST | `/auth/login` | 公开 | `{"email","code"}` | → `data.{token,expiresAt,user}`；错误不区分「码错」与「邮箱不存在」（一律 401 `unauthenticated`，尝试次数上限 `auth.max_verify_attempts`）；邮箱格式不合法 400；PG / Redis / SMTP 缺席时 503 |
| GET | `/sources` | 公开 | — | → `data.{egress, lyrics:[…], providers:[{name,ingestible,attribution}]}`，即启用音源与其条款 |
| GET | `/search` | 游客起 | `q`（或 `keywords`，必填）、`source`、`limit` | → `data.{query,tracks,providers,cached,fetchMs}`；带 `source` 时只问那一路、返回 `{query,tracks,source}`；Redis 在时按 `search.cache_ttl_seconds` 缓存（`cached` 即命中标志）；单源上游故障 502 |
| GET | `/trending` | 游客起 | `genre`、`limit`（默认 20） | → `data.{tracks,genre}`；Audius 热榜，前端打底数据；audius 未启用回 404；与 `/search` 共用限流桶 |
| GET | `/tracks/:id/lyrics` | 游客起 | `title`（或 `track`，必填否则 400）、`artist`、`album`、`duration` | → `data.{source,track,artist,album?,syncedLyrics?,plainLyrics?,duration}`；lrclib 未命中与真故障一律 404——前端只需处理「这首没歌词」；本接口不限流 |
| GET | `/tracks/:id/stream` | 游客起 | `source`（或 `from`，必填） | `X-Stream-Mode` 三种：`vault`（已入库→预签名 302，带 `X-Link-TTL-Seconds`）、`redirect`（直连上游 302，实测只有 `location`，无 TTL 头）、`proxy`（须带上游凭据/Referer，由我们出站转发，可带 `X-Source-Attribution`） |
| GET | `/me` | listener+ | — | → `data` = 用户行 `{id,email,nickname,role,emailVerified,createdAt,lastLoginAt?}` |
| GET | `/stats` | listener+ | — | → `data.{counts,providers,egress}` |
| GET | `/library/favorites` | listener+ | `limit`（默认 50，超 200 夹到 200） | → `data.{tracks:[落库行],total,limit}` |
| POST | `/library/favorites` | listener+ | Track JSON，`source` + `id` 必填 | 成功 **201**，`data` 是落库行。前端只有「源 + 上游 ID」，落库先 upsert 才拿到本地 ID |
| DELETE | `/library/favorites/:trackId` | listener+ | 本地数字 ID，不是上游 ID | → `data.{removed:<trackId>}`；非数字 400 |
| POST | `/admin/ingest` | admin | Track JSON | 转存到 RustFS 并登记，需 PG + RustFS 均在线；音源还得 `ingestible: true` |
| GET | `/admin/tracks` | admin | `limit`（默认 50） | → `data.{tracks,total}`，已入库曲目 |
| POST | `/admin/users/:userId/role` | admin | `{"role":"listener"｜"admin"}` | 引导管理员用 `auth.admin_emails`（或 `SOFORGE_ADMIN_EMAILS`），否则第一个 admin 永远进不去 |

曲目 JSON 有两套键名，别混用：

- **上游形制**（`/search`、`/trending` 返回，也是 POST 收藏 / 入库的请求体）：`source, id, title, artist, duration`（秒）, `previewOnly, lossless` 恒在，`album?, artwork?, license?, attribution?, bitrateKbps?, detailUrl?` 为 `omitempty`——实测 Audius 热榜项只出现 `source, id, title, artist, duration, artwork, previewOnly, lossless, detailUrl`。
- **落库形制**（收藏列表、`/admin/tracks` 返回）：`id` 变成本地数字主键，上游 ID 挪到 `externalId`，封面是 `artworkUrl`，另有 `sourceUrl, playCount, objectKey?, ingestedAt?, createdAt, updatedAt`。前端拿到的 `id` 已不是能拼进 `/tracks/:id/stream` 的那个值，得用 `externalId` + `source`。

限流按调用方 IP 计，键名 `rl:<bucket>:<ip>`，三个桶：`search 60/min`（`/search` 与 `/trending` 共用）、`stream 300/min`、`auth 20/hour`（发码与登录共用），`security.rate_limit` 可调；超限 429 + `Retry-After`（= 窗口秒数）。Redis 不可用或配额 `<= 0` 时跳过计数而不是拒绝请求。


## 前端数据对接

播放器不再只吃 `src/data/` 里的演示常量，曲库、封面、歌词、收藏都走同源 `/api/v1`（dev/preview 的 Vite 代理与生产同源都成立，端口仍只来自 `config/`）。

- **曲库真源**：挂载时 `loadCatalog()` 拉一次 `/trending`，成功就把 `store.tracks` 整张换成远端曲目（键形如 `audius:<id>`，界面行带 `data-source="remote"`）；在飞请求模块级去重，同帧多次调用只打一下。失败（后端未起 / 429 / 5xx / 断网）时真源留在本地演示 8 首，整页照常可播可交互。429 才进退避闸门，等待时长取服务端的 `Retry-After`；「后端没起」不会被换算成「要等一分钟」。
- **取流**：远端曲目用后端同源地址 `/api/v1/tracks/:id/stream?source=`，绑定唯一出口是 `store/audioBind.ts`，补装由 `store/useCatalogAudio.ts` 负责——它**必须排在 `usePlayerClock` 之后挂载**（同一次 `trackEpoch` 里 effect 按声明顺序跑，反过来会被空 src 覆盖，等于没声音）。
- **跨域静音陷阱**：取流是多跳 302 到境外 CDN，一旦接进 WebAudio 图谱，浏览器就按跨域资源处理媒体元素；`<audio>` 因此常驻 `crossOrigin="anonymous"`，最终源没有 `Access-Control-Allow-Origin` 时拿到的是全零 PCM（有画面没声音）。真机验收同时断言「电平非零」与「`currentSrc` 落在同源 `/stream`」，两个一起才算通。
- **封面**：远端 `artwork` 指向第三方内容节点，节点故障是常态而非边缘情况（实测出现过 `net::ERR_CONNECTION_REFUSED`）。所有封面槽位（列表行 / 迷你条 / 黑胶中心 / 歌词页）统一走 `components/Cover.tsx`：取不到就把 `<img>` **撤出 DOM**，换成按 `hueOf(seed)` 染色的脱流占位层——不是 `display:none`、也不是 `onerror` 手工删节点。同曲目成功/失败/刷新前后同色，布局不塌。
- **品质口径**：`/search`、`/trending` 对 Audius 不返回 `bitrateKbps` / `album`，`lossless` 恒为 `false`，所以远端曲目只报「有损 · 采样率未标明」，绝不亮 Hi-Res / FLAC / 24bit（桥接层把 `spec.bits` 钉成保守的 16）。
- **歌词**：`hooks/useLyrics.ts` 按 `title/artist/album/duration` 打 `/tracks/:id/lyrics`，命中喂 LRC 解析，`404 not_found` 与「请求失败」是两种界面文案（失败绝不被写成「这首没歌词」），限流按 `Retry-After` 退避并提供重试。注意 Go 的 `lyrics` 把「上游未命中」与「真故障」一并回 404（`internal/server/handlers_music.go`），所以后端在位时前端能区分的是离线 / 代理失败，而不是 lrclib 自身的故障。
- **收藏与歌单**：真源是 `store/playlistStore.ts`（独立存档 `soforge-music-playlists-v1`），播放器存档里的 `liked` 字段已退休，旧存档的 `liked` 在首次合并时一次性播种进来。常听 / 收藏 / 默认三张系统单是从状态派生的，只有用户自建歌单落盘。游客期全本地；登录就绪后 `lib/favoritesGateway.ts` + `lib/favoritesSync.ts` 按「本地优先、后台对齐」同步（游客期一次 API 都不打：`/library/favorites` 对未登录是 401）。

## 设计迁移说明

- `design/` 是唯一事实来源：`design/index.html` + `scripts/app.js` + `README.md` 定义播放器行为与文案，`design/showcase.html` 定义规范板 01–09 全部内容，`design/assets/art/` 为封面资源。
- `tokens.css` 原样迁入；`showcase.css` 做两处 SPA 适配；`base.css`、`player.css` 各做一处真实浏览器复核发现的修复：
  1. 原 `body { overflow: auto; }` 会污染播放器页，改为规范板路由容器 `.showcase-route { height: 100%; overflow-y: auto; overflow-x: hidden; }`，并加 `#root { height: 100%; }`（`showcase.css`）。
  2. 规范板 `.stage` 为 fixed 且无 z-index，会整层盖住 `.board`；给 `.board` 加 `position: relative; z-index: 1;`（并把令牌表外层面板改为 `overflow: clip` 以保留圆角又不阻断 sticky 表头）（`showcase.css`）。
  3. 抽屉 `.sheet` 的 `visibility` 若与 `transform` 同时长过渡，打开后的前 360ms 仍为 `visibility: hidden`，导致打开时 `focus()` 关闭按钮失败；现改为入场 `visibility 0s` 立即可见、离场延迟到滑出结束再隐藏（`base.css`）。
  4. ≤1080 单栏堆叠时 `.lyric-preview` 继承 `min-height: 0` 会被固定高的 `.np` 压扁，导致曲目信息与歌词预览上下重叠（原设计在 375×812 实测重叠）；现于该断点设 `min-height: auto`，超出视口时由 `.np` 纵向滚动（`player.css`）。
  5. 全屏歌词改为横向居中：`.lyrics__head` 用 `1fr auto 1fr` 三段栅格让「封面 + 歌名/信息」整块与歌词同轴居中，模式徽标仍靠右；≤560 断点徽标换行到标题块下方一并居中。`.lyrics__inner` 增加 `clamp(16px, 2.2vw, 32px)` 横向内边距，吸收当前行 `transform: scale(1.02)` 造成的滚动溢出（1024 档实测 `scrollWidth` 比 `clientWidth` 大 9px、歌词左右端被裁切）。
- 32 个 SVG symbol 转为 React 组件（`IconSprite` 在根布局 `App` 中渲染一次，`<Icon name="..."/>` 用 `<use href="#i-...">`）。
- 5 张封面通过 Vite `import` 打包为哈希资源，dev 与 build 均可正确显示，不引用 `design/` 相对路径。
- 播放器状态全部收敛到 Zustand（含 `persist`）。持久化字段与原设计稿一致（`theme/accent/fx/motion/density/lymode/wave/blur/volume/repeat/shuffle/idx/liked/photo/showLyric`，额外持久化 `muted` 以修正静音状态）；`order/view/time/playing` 不持久化。水合时对坏 JSON、未知主题/强调色、越界 `idx`、非法/缺失字段、`liked` 合并做防御回退；`idx` 夹到合法范围。
- **背景改为「满版海报」默认（相对设计稿的有意偏离）**：`design/README.md` 第 3 行自称「满版虚化封面背景」，实测 `blur(64px) + saturate(1.25)` 叠加 `.stage__mesh`（opacity .55 / screen）后海报完全不可见。现按用户参考图（封面满版基本清晰、仅歌词列与控制条局部压暗、边缘轻微暗角）改为默认海报态，并保留虚化滑杆的既有能力，形成双态：
  - 新增 `html[data-poster]` 轴，由 `usePlayerTheme` 按阈值写入：`blur <= POSTER_BLUR_MAX_PX`（24，具名常量）为 `on`（满版海报），更大为 `off`（原氛围虚化，观感完全不变）。同一 effect 还写 `html[data-view]`（`now/lyrics/queue`），供歌词中带这类「海报态 × 视图」的分支取用；依赖数组含 `view`，返回播放器页时轴会立即重建。
  - 默认 `blur` 由 64 降到 **8**（`playerStore.ts`），各主题 `--art-blur` 同步下调到 8px（素白 6px）；`html[data-fx="off"]` 的 40px 兜底保持不变（播放器页由内联 `--art-blur` 覆盖）。
  - 海报态处理全部令牌化（`tokens.css` 4b 段 `--poster-*`，几何与强度都是停靠点/alpha 令牌，`base.css` 不写字面量）：封面 `saturate(1.06)` + `brightness(1 - --art-dim * --poster-dim-k)`（`--poster-dim-k` .26，氛围态为 1.25 / `* .45`），`.stage__mesh` 降到 .12（氛围态 .55），原 `.stage__scrim` 抬到 `--poster-veil-op` .46（氛围态 1），并新增 `.stage__poster-scrim` 层——四层渐变：以唱片为焦点的暗角 + 右侧信息/歌词列 + 顶栏条带 + 底部规格行/音浪/控制条，颜色取各主题基调 `--poster-ink`（素白用宣纸色「提亮」而非压暗）；全屏歌词视图另加一条中带（同层 `::before`，只在 `html[data-poster="on"][data-view="lyrics"]` 抬起，不新增绘制元素）。非海报态该层 `display: none` 彻底退出绘制与合成，淡入淡出靠 `transition: display var(--d-slow) allow-discrete` + `@starting-style` 保持连续。`inset: -14%`、`100dvh`、切歌 900ms 交叉淡入淡出与 `prefers-reduced-motion` / `data-motion="off"` 分支均不受影响。
  - 海报态的半透玻璃控件会把次要文字顶穿，故 `.segmented`、`.chip`、`.chip--lossless`、`.play-btn` 在海报态换用实底 `--poster-plate` / `--poster-plate-line`（暗色主题为墨底、素白为纸底），强调色洗色降到 `--poster-accent-wash`。
  - 响应式沿用既有断点，覆写写在 `html[data-poster]`（与主题块同权重且源序在主题块之后，故能盖过 linen 的主题级强度覆写）：≤1080 单栏堆叠后文字铺满中下部、右侧横向渐变失效，`--poster-a-side` 归零并改由顶栏条带（`--poster-top-flat/out` .08→.20）+ 底部大平台（`--poster-bottom-flat/out` 46%→56%）承担，暗角焦点移到上中（`--poster-vig-x/y` 50%/26%）；≤720 底部平台抬到 60%→68%、暗角再淡一档；≤420 顶栏条带更实（.9）。
  - 海报态允许覆写「次要文字」令牌以换取可读性，且只作用于 `html[data-poster="on"]`（氛围态与规范板不变）：各主题给出 `--poster-text-2` / `--poster-text-3`（暗色主题向 `--text` 提亮，素白反向压深），`--accent-text` 换成 `--poster-accent-text`；`--ly-idle` / `--ctl-fg` 本身就是 `var(--text-3/2)`，自动跟随。次要文字另加极轻的 `--poster-text-shadow` 托底，主歌词当前行的 `--ly-glow` 原样保留。
  - `persist` `version` 升到 **2**，新增 `migrate`：zustand 传入的是**内层 state**（`migrate(deserialized.state, deserialized.version)`），仅把 v1 里从未调过滑杆的旧默认 `blur === 64` 改写为 8，用户自定义值原样保留；非对象快照返回 `{}` 交给 `sanitizePersisted` 兜底。迁移后 zustand 立即以 `version: 2` 重新落盘。
  - 可读性由 `contrast.test.ts` 量化锁定：直接从 `tokens.css` 读回出厂值，把海报压暗层按各区等效 alpha 合成到「纯白封面」与「纯黑封面」两端最坏情形，实测六主题在两个文本区的 `--text` / `--poster-text-2` / `--poster-text-3` 均 ≥ 4.5:1；另锁定门控本身（默认 `display: none`、`allow-discrete` + `@starting-style`、歌词中带只在 `data-view="lyrics"`、`--poster-veil-op ≤ .6`）与「渐变停靠点必须引用令牌」，防止以后又散落魔法数。真实浏览器侧另用截图取样复核（1440 obsidian 海报态：`#npTitle` 5.83、`#npArtist` 5.42、`#bitDepth` 10.05、`#tCur` 7.13、`.brand__name` 7.17、`.segmented__btn[aria-selected]` 10.75、`.chip--lossless` 6.96、`#btnPlay` 4.95、全屏歌词当前行 6.49、下一行 5.77，均高于同场景氛围态）。
- 进入 `/showcase` 时复位 `html` 上的播放器偏好轴（`data-fx=on`、`data-motion=on`、`data-density=normal`、`data-wave=bars`、`data-poster=off`，删除 `data-view`），并显式写回 `--art-blur: AMBIENT_BLUR_PX`（64，具名常量）——只删内联会落回出厂 `--art-blur: 8px`，规范板就会带上海报观感；规范板演示的仍是设计稿 `design/README.md` 第 3 行的「满版虚化封面背景」。规范板主题/强调色为本地状态（默认 `obsidian` / `moonlight`）；返回播放器时由播放器页重新应用持久化偏好。
- 规范板对比度表使用离屏探针 span（每次新建）读取当前 `html[data-theme]` / `html[data-accent]` 的 computed style 并用 WCAG 相对亮度公式实时计算，主题/强调色切换后重算。

## 对旧设计稿脚本的有意修正

- **队列移除/清空已真实实现**：旧 `app.js` 只弹演示 toast。现支持逐条移除（移除当前曲目时切到同位置下一首，无则上一首并从头开始、保留播放/暂停状态；移除当前之前曲目时 `idx` 前移；仅剩 1 首时提示「队列至少保留一首曲目」）、清空保留当前曲目为唯一项（不中断播放，提示「已清空队列 · 保留当前播放」）、队列计数与总时长按实际 `order` 重算；`playTrackById` 若曲目不在队列则追加；按音质排序保持当前曲目置顶并重映射 `idx`。
- **键盘冲突修正**：忽略输入框/textarea/select/contenteditable 与 Ctrl/Meta/Alt 组合；焦点在任意 `[role=slider]`（进度/音量/虚化）时方向键归该滑杆；焦点在 `role=tab` 上左右只切 tab；原生 button/a 与自定义 `role=button` 行上的 Space/Enter 走控件原生/本地激活，不被全局 Space 抢走；滑杆上 Space 仍可播放/暂停。
- **静音/音量状态一致**：静音时滑杆显示 0、图标变 `mute`、`aria-label` 变「取消静音」；取消静音恢复此前音量（此前为 0 恢复 72）；拖到 0 视为静音、>0 取消静音；`muted` 持久化，重载后图标/滑杆一致；快捷键 `-`/`=` 仍按设计稿步进；rAF 时钟更新不触发无意义的 `localStorage` 写入（持久化切片未变化时跳过落盘）。
- **波浪线模式 seek 修复**：旧稿命中与气泡坐标一直读取隐藏的 `.wave__bars`，在 `.wave__line` 形态下 rect 宽度为 0 导致永远跳末尾；现按当前可见轨道（bars 或 svg line）的 rect 计算，缺失时回退到 `.wave` 内容盒，两种形态点击/拖拽/键盘均正确。宽度度量为 `.wave` 容器内容宽度（`ResizeObserver` + 窗口 resize），不依赖隐藏元素。
- **单曲循环 + 随机语义修正**：曲尾自动切歌时 `repeat === 'one'` 优先重播当前，不再被 `shuffle` 随机到其它曲目；手动下一首仍前进/末尾回第一首。
- **收藏列表行可播放**：旧稿收藏行 `role=button` 却无点击逻辑；现支持点击与 Enter/Space 播放并回到「正在播放」，且不显示队列移除按钮。
- **规范板遮挡修复**：补 `.board` 层级，避免固定定位的 `.stage` 盖住内容。
- **歌词滚动/预览居中**：当前行变化、seek、切歌、切歌词模式、进入歌词页均触发滚动；预览列在切换歌词开关、窗口尺寸变化后重新居中。
- 其它小修：样式细节（`aria-label`、图标/激活态同步）、toast 卸载时清理定时器、占位链接阻止默认并给提示、收藏/播放等状态播报写入 `aria-live`。
- **视图 tab 可访问名**：≤720 断点 `.segmented__btn span` 被隐藏后，四个视图 tab（正在播放/歌词/队列/音乐库）失去可访问名称（读屏与 `getByRole('tab', {name})` 均无法命中）；现为 tab 按钮补 `aria-label`，图标态与文字态都可命名（`TopBar.tsx`）。

后台（`apps/console`，2026-12-28 由 `design/console/scripts/console.js` 等稿子整份移植）侧的修正——逐项对照表与实测读数在 `apps/console/README.md`：

- **遮罩点击补上标记声明的意图**：`design/console/index.html:32` 给 `.backdrop` 写了 `data-close`，但 `design/scripts/forms.js:149-151` 的 `[data-close]` 监听器装在浮层内部，点遮罩没有任何反应；`App.tsx:130` 给遮罩接上 `onClick` 收起当前浮层，Esc 与浮层内按钮的路径不变。
- **候选行「填入」按真实拒绝原因分句**：稿子把所有 `aria-disabled` 一律路由到「后端无端点」的兜底文案，条款禁止的 itunes / meting 行也说这句；`views/Ingest.tsx` 改说「条款禁止整段转存」或「源未启用」——同一句话盖两种拒绝，会让人去找一个不存在的端点。
- **入库草稿与结果卡搬进 store**：稿子的表单活在 `#in-json` 这个 DOM 节点里、靠 `#in-out` 的 innerHTML 重画保状态，切一次视图就没了；现存在 `live.ingForm` / `live.ingest`，因为 React 重渲染是常态。
- **令牌只报形制不报值**：稿子 `renderHead()` 显示 `token.slice(0,6) + '…'`，而 JWT 前 6 位恒等于 `eyJhbG`，既没用又违反凭据口径；现显示长度并写明「不回显令牌值」。
- **加载 webfont**：稿子不加载字体，`--f-display` 等字体栈落到系统字体；`apps/console/index.html` 按 `apps/web/index.html` 同一批 family 链 Google Fonts——样式层副本写的就是这批字体，不加载等于换了一套视觉。
- **顶栏「刷新读数」抽成 `refreshReadings()`，并说明实发端点**：稿子把 `refresh` 就地分叉成演示/实连两条逻辑（`console.js:1015-1020`），且曲库工具栏按钮标题写「重读 admin/tracks」而实发是 `readDeps()` 那三条只读端点。`/api/v1/admin/tracks` 确实存在（`internal/server/server.go:117` → `handlers_music.go:396`），所以标题照搬稿子文案、实连态补一句「重读」不含该端点、要列表原文去「请求诊断」手动发。
- **保留稿子事件表的键**：源与音质两个 `<select>` 上的 `data-act="f-source"` / `f-loss` 是 `console.js:1183-1184` 的匹配键，掉了等于行为没接上。
- **删掉 Vite 模板残留**：`src/App.css`、`src/index.css`、`src/assets/{react.svg,vite.svg,hero.png}`（`apps/web` 也没有这些，样式层由 `main.tsx` 显式引三份副本）；`public/favicon.svg` 与 `public/icons.svg` 当前无人引用，暂留。
- **样式层的两处落地补充**（`src/styles/console.css` 末尾追加，上游一行未改）：`design/styles/base.css:10-11,22` 的 `html,body{height:100dvh}` + `body{overflow:hidden}` 是给播放器外壳写的，后台 `.crail` 是 `sticky`、`.cbody` 会长过一屏，那几行会把超出一屏的内容裁成永远读不到，这里收回成 `height:auto` / `overflow:visible` 且不动 `.stage`；稿子会发 `toast(text,'bad'|'warn')`，但 `design/` 全目录没有 `.toast--bad` / `.toast--warn` 的规则，于是拒绝和成功长得一模一样，按 `.badge--warn/--danger` 的同一批语义令牌补上边框与图标色。
- **照搬稿子的两处窄档问题没擅自修**：≤900px 表格改堆叠卡片后，`.wt .u-ctl{width:1%}`（`console.css:271`）特异性高于窄档的 `.wt td{width:100%}`（`:559`），用户页动作列被压到约 2px、两枚按钮溢出到 400px 外；「用户与角色」「入库候选」的 `<td>` 没有 `data-h`，堆叠后只剩值没有列名。同一 375 视口下稿子与实现两端同形，留给设计侧决定。

## 界面收敛（相对设计稿的删减）

- **顶栏去掉返回按钮**：设计稿 `#btnBack`（`chevron-left`，`setView('now')`）与真实浏览器返回、Esc 关闭抽屉、视图 tab 三处能力重复，已整段移除；`.topbar` 仍是 `flex + .topbar__spacer`，品牌区/分段器/右侧图标键的左中右对齐不受影响（`TopBar.tsx`）。
- **主播放键去掉进度环**：删除 `.play-btn::after` 的 conic-gradient + radial mask 圆环与 `Dock.tsx` 上的 `--p` 内联值，键体只保留 1.5px 描边与播放/暂停图标切换；进度由音浪（竖条/波浪线）与队列/音乐库视图的 `.minibar__prog` 细条承载，避免同一信息画两遍。规范板「主播放键」条目文案同步改写（`ShowcasePage.tsx`）。唱片 `.np__disc` 的 conic 流光外环是另一回事，保持原样。
- **音浪波浪线改为单线**：`buildWaveLinePath` 不再输出上下镜像的双子路径，而是单条以 `M` 开头、无 `Z` 闭合的 Catmull-Rom 平滑线，绕 `y=50` 中轴符号交替摆动；幅度 `7 + v * 41` 与竖条同源，叠加 `hash01(i, seed)` 派生的 ±12% 确定性抖动（夹到 48 以内，不越出 viewBox），同一输入结果恒定。新增纯函数 `waveLineYAt(src, ratio, width, seed)`（`ratio` clamp 到 [0,1]）供播放头 `#waveHead` 取贴线 y 值，`#waveHeadBar` 竖线保留；规范板演示 `ShowcaseWaveDemo` 复用同一函数，形态与播放器一致（`lib/wave.ts`、`WaveProgress.tsx`、`showcase/ShowcaseWaveDemo.tsx`）。
- **播放头圆点贴线**：`waveLineYAt` 原先取「最近的采样点」，而符号交替使相邻两点分居上下两侧，实测 `#waveHead` 的 cy 离线 5–17 单位（视觉上是圆点飘在波浪线上下）。现与 `buildWaveLinePath` 共用同一组采样点（内部 `linePoints`）和同一份 Catmull-Rom 控制点：按目标 `x = ratio * 1000` 定位所属贝塞尔段，段内 x 单调，二分 24 次反解 `x(t) = targetX` 后取 `y(t)`，坐标再按路径 `toFixed(1)` 的同精度量化，故解析值与 `d` 画出的曲线严格重合（无需 `getPointAtLength`，jsdom 可测）。`ratio` 越界与 `NaN` 一律 clamp 到端点，采样点不足 2 个（宽度非有限）退回中轴 50 不抛错；`#waveHead` 的 cx 与 `#waveHeadBar` 竖线不变。契约由 `wave.test.ts`（按 `d` 字符串还原贝塞尔做独立比对）与 `PlayerPage.test.tsx`（DOM 上 cy 落在曲线纵向带内）双重锁定。

## 真实播放

前几版的「播放」是假的：`usePlayerClock` 每帧把 `dt` 累加进 `store.time`，进度、歌词、音浪都在动，却一声不出。现在**声音、时钟、动画都挂在真实的 `<audio>` 元素上**，累加 `dt` 只作为兜底路径存在。

### 音频从哪来：本地合成的免版权素材

```bash
npm run gen:audio    # → apps/web/scripts/gen-audio.mjs
```

脚本在本地用振荡器 + 鼓点包络合成 8 条 mp3（`apps/web/src/assets/audio/t1–t8.mp3`，约 28 MB）与免版权（不引用任何外部采样/曲目），并从同一次合成的 PCM 里量出振幅包络写入 `src/data/envelopes/t1–t8.ts`（`{ id, dur, fps: 4, peaks, beats, bpm, sections }`，`peaks.length === Math.round(dur * fps)` 且 `max === 1`），`src/data/audio.ts` 再把 id 注册成 `{ src, envelope }`。这 8 条 mp3 **不入库**（`.gitignore` 已排 `apps/web/src/assets/audio/`，约 28 MB 全可再生）：克隆后跑一次 `npm run gen:audio` 即得，清目录或换机器同理重跑；**单测不依赖这些文件是否已生成**。没跑过之前，界面会走 `audioAssets` 的完整回落（波形退回 `makeWave()`、电平退回中性值、时钟退回 `advance(dt)`），不报错但也没声。

播放器侧的唯一入口是 `src/lib/audioAssets.ts`：它用 `import.meta.glob` **懒读**生成物（不做静态 import，避免生成到一半时整个模块链在转换期报错），并把三种可能的包络形态（内联对象 / 外部 id / 干脆没给）统一成 `envelopeOf(id)`。任何一环缺失都完整回落——波形退回 `makeWave()`、电平退回中性值、时钟退回 `advance(dt)`——不会抛错，也不会让界面卡住。

### 音频图

承载声音的元素在根布局里（`App.tsx`），靠 CSS 隐藏而不是 `new Audio()`，这样在 devtools 里能直接看到它：

```html
<audio id="soAudio" preload="auto" aria-hidden="true" tabindex="-1" />
```

```
audioEl(#soAudio) → MediaElementAudioSourceNode → gainNode ─→ audioContext.destination   // 唯一声音出口
                                                     └──────→ analyserNode               // 旁路取电平
```

`analyserNode` 刻意不再连 `destination`，它只是分一路去测量。`audioEngine.ts` 里绕不开的三件事：

- **`createMediaElementSource` 对同一个元素只能调一次**，第二次抛 `InvalidStateError` ⇒ `sourceTried` 保证幂等；建图任何异常都退化为「元素自己出声」（有声无电平），异常绝不冒到播放链路。
- **`AudioContext` 必须在用户手势里创建 / `resume()`**。`ctx.state === 'suspended'` 时元素照样推进 `currentTime` 却一声不出——正是「有进度没声音」的经典坑——所以只有 `resume()` 真的成功（ctx running）才接图，否则让元素直连硬件出声。
- **音量只有一个真源**：`audioEl.volume` / `audioEl.muted`，`gainNode.gain` 固定 1，避免双重衰减。

### 手势与自动播放（为什么第一次点可能还是没声）

浏览器自动播放策略下，页面加载即调用 `play()` 会被拒。处理原则是**宁可显示暂停，也绝不显示「正在播放」却无声**：

- `document` 上的 `pointerdown` / `keydown`（capture + passive）都会尝试 `ensureStarted()`，覆盖鼠标、键盘与触屏用户。
- `play()` 被拒 → `store.playing = false`、`html[data-audio="blocked"]`、一次性 toast「浏览器拦住了自动播放 · 点一下播放键即可出声」；再点一次就真的有声了。
- 状态始终写进 DOM 便于自查：`html[data-audio]`（`idle/ready/blocked/suspended/unsupported`）与 `html[data-ctx-state]`（`running/suspended/none`）。

### 时钟与 seek 的数据流

```
每帧 rAF：  audioEngine.getCurrentTime() → store.setTime()      // 不再 dt 累加
            audioEngine.getDuration()    → store.setRealDur()    // 有限时长优先，未知回落 track.dur
换曲：      trackEpoch → onTrackAudioReady(id, cb) → loadTrack(id, src, envelope) + primeTrack(id, envelope.dur)
拖拽：      store.seekNonce → audioEngine.seek(time)             // ≤10 次/秒节流 + 窗口末尾补写精确值
曲尾：      element 'ended' → store.next(true)                    // 复用 repeat/shuffle 语义
```

`primeTrack(id, durationSec)` 只在元素还报不出时长（元数据未到 / jsdom）时用包络的 `dur` 顶住进度比例与「-剩余」，`loadedmetadata` 一到立刻被元素的真实时长覆盖。音源晚到（懒加载还没解析完）时兜底时钟先走，src 到位后按已走过的进度 `seek` 接上，进度条不会倒回 0。

### 动画吃哪一路电平

`src/hooks/useAudioLevels.ts` 是**全应用唯一的动画 rAF 循环**（引用计数，多组件复用不叠加），每帧把电平写成 CSS 变量供 `calc()` 消费，全程不 `setState`、不触发重渲染：

| CSS 变量 | 来源 | 消费方 |
| --- | --- | --- |
| `--lvl-rms` | AnalyserNode 时域 RMS；无 analyser 时用 `envelope.peaks` 按 `currentTime` 插值 | `.wave__bar` 竖条高度、`.wave__line` 呼吸幅度 |
| `--lvl-low` / `--lvl-mid` / `--lvl-high` | FFT 能量均值，频段 20–160 Hz / 160 Hz–2 kHz / 2–8 kHz | `.eq i` 三根均衡器条 |
| `--lvl-beat` | `envelope.beats` 的拍点相位（缺 `beats` 用 `bpm` 推算，再缺退化为跟随 rms） | 唱片 `.np__disc` / 转盘脉冲、`.row.is-playing` 当前行脉冲 |

`prefers-reduced-motion: reduce`、`html[data-motion="off"]`、`html[data-fx="off"]` 三种情况会把变量冻结为中性值（不是 0，否则均衡器塌成一条线）并停止写样式——**只冻结动画，音频照常播放**。

### 品质口径、署名与许可

Audius 不填 `album` / `bitrateKbps` / `lossless`（`internal/music/audius.go:97` 的 `toTrack`），所以远端曲目没有资格亮「无损 / Hi-Res / 24bit」：界面报「有损 · 未标明」，`trackBridge` 把位深保守取 16（`trackBridge.ts:191`——16 是这类音源解码后的实际位宽，既点不亮 `bits >= 24` 的 Hi-Res 判定，也不会让芯片出现 `0 BIT`／`NaN BIT`）；将来 `ApiTrack` 真带上 `bitDepth`，`specOf` 的取值顺序是「调用方显式 > 响应字段 > 保守 16」，无需再改界面。

**设计稿把不满足条件的徽标留在 DOM 里用 `hidden` 关掉**，而作者侧任何带 `display` 的规则都会吃掉 UA 样式表的 `[hidden]{display:none}`（`.chip` 自己就写 `display: inline-flex`）——于是那枚假 Hi-Res 一直是**可见的**。修复是 `base.css` 末尾一条 `[hidden]:not([hidden="until-found"]) { display: none !important; }`（放过 find-in-page 的 `until-found` 语义）。写 `!important` 还要赢过**后加载**的 `player.css` / `showcase.css`（`.link-btn` / `.play-btn` / `.controls` 的 display 都在 `base.css` 之后）。jsdom 的 `getComputedStyle` 只做朴素「后写先赢」、不实现 `!important`，所以规则排在 `.chip` 之后能让单测测到**盒级** `display: none`；而 player.css 那一族只能在真机验，已由 Playwright 逐个 `.stage` 内插探针确认六个类（`chip` / `a.chip` / `controls` / `link-btn` / `play-btn` / `chip--lossless`）全部 `display:none` 且 0×0。

Audius 走 Open Music License，要求「署名 + 回链」，后端已把 `attribution` 与 `detailUrl` 送到桥接层，此前界面一个字都没渲染。现在 `#npTags` 末尾追加一枚复用 `.chip` 的署名（可见文本 `via Audius`，`.chip` 现有样式会把它显示成大写），`title` 挂完整 `attribution`；`detailUrl` 只放行 `http(s)` 才渲染成 <a target="_blank" rel="noopener noreferrer">，脏值或缺席一律退化为 <span>，不产生空 href。列表行同理给 `.row__meta` 加悬停 `title`。`Row.tsx` 里既有那行 `{via}\n{attribution}` 文本被 120px 的 `overflow:hidden` 裁掉，不构成署名。

**注意后端已替前端修过一个坑**：官方 API 的 `permalink` 实测是 `/artist/slug` 相对路径，Go 的 `absolutePermalink()`（`internal/music/audius.go:88`）把它补成 `https://audius.co/…`，否则回链会打到我们自己的域名（`internal/music/music_test.go:531` 守着这条）。前端因此可以直接把 `detailUrl` 当绝对地址用。

### 失败要说出来，但只说一次

`loadCatalog()` 返回 `{ ok, tracks, reused, failure }`；`failure` 由 `trackBridge.classifyFailure()` 把后端错误信封（`429 rate_limited` / `bad_request` / `not_found` / `unauthenticated` 与 `TypeError: Failed to fetch`）映射成界面可直接朗读的短句，`retryAfterMs` 是后端 `Retry-After` 换算的毫秒数。**口径是数据层的**（后端没几个桶，就不发明五种文案）。

界面在 `hooks/failureNotice.ts` 里消费它：模块级 `Set` 按类别去重（`catalog:<rate-limited|offline|other>`、`stream:<曲目键>:<MediaError.code>`），所以同一次会话里同一类失败只弹一条 toast，换一首或换成解码失败才再说一遍。`App.tsx` 在 `loadCatalog()` 落败时调 `notifyCatalogFailure(res.failure)`，`usePlayerClock` 新增 `onStreamError` 选项把 `<audio>` 的报错交给 `notifyStreamError`。取流那条**不写秒数**——`MediaError` 拿不到任何 HTTP 头，编个数字比不说更糟。

这一条**推翻了原先的「静默降级」设计决策**（旧注释写「后端缺席时静默回落本地演示集，不弹错」）：演示集冒充真曲库、以及界面显示「正在播放」却永远停在 0:00，都比多一枚提示更糟。实测文案：`曲库被限流 · 当前是本地演示集 · 20 秒后可重试`、`取流失败 · 远端音源不可达或被限流 · 稍后重试或换一首`。

### 没声音时怎么查

控制台里（生产构建同样可用，只为调试静音问题而导出）：

```js
window.__soforgeAudio   // { el, ctx, analyser, state }
document.documentElement.dataset   // audio / ctxState 两个轴
```

`el` 为空说明 `#soAudio` 没挂上；`state === 'unsupported'` 多半是没跑 `npm run gen:audio`；`ctxState === 'suspended'` 则是要先有一次真实点击。

## 不在范围 / 演示占位

- **无损解码链路**：曲库、封面、歌词、取流已对接后端真源（见「前端数据对接」），但没有 FLAC/APE 硬解码、DRM 与自建转码——远端音质由上游给出，`/search`、`/trending` 不含位深与采样率，界面因此只报「有损 · 未标明」。本地演示 8 首的时长与包络仍来自 `npm run gen:audio` 的同一次合成。仅在音源资产缺失或浏览器没有 `AudioContext` 时，播放时钟才回落到 `rAF` 模拟（暂停即停、单帧步长封顶 0.25s、后台返回不跳秒）。
- **搜索页**：桥接层已有 `searchTracks()`，但搜索按钮 / `/` 仅 toast「设计稿未包含搜索页 · 见规范板 Roadmap」——设计稿没给界面，不自己造。
- **下载与分享**：仅 toast 占位（「已开始下载 · FLAC 无损」「链接已复制到剪贴板」），不产生真实下载/剪贴板写入。
- **占位内容**：hero 专辑收藏、歌手/专辑/全部链接仍为占位 toast；封面为演示原创图（后端不下发专辑图，`album` 字段 Audius 不填）。
- **未含**：歌手/专辑详情页、歌词编辑与时间戳校准、均衡器/音效面板、歌单拖拽排序与封面自定义、下载与存储管理、虚拟列表、多语言与字体子集化、桌面端多窗口/系统媒体控制。登录后的账号态（会员、跨设备同步收敛冲突策略）已在 `favoritesSync` 侧备好接口口径，但真实登录链路未做端到端验收。
- **已实现但旧稿为演示的增强**：队列逐条移除、清空、收藏行播放、静音/音量/键盘/波浪线 seek/单曲循环+随机语义修正等（见上节）。
- 响应式与安全区沿用设计稿 CSS 断点（≤1080 / ≤900 / ≤720 / ≤420）与 `100dvh` / `env(safe-area-inset-*)`；仓库内未提交浏览器 E2E 工具，交付前已用真实 Chrome 对生产构建的 `/` 与 `/showcase` 做交互与响应式复核（340–1440 共 14 档宽度 × 竖条/波浪线两种形态零横向溢出、路由跳转/刷新/未知路径重定向、主题与对比度重算、抽屉焦点、波形两种形态 seek、持久化等），窄屏布局重叠、抽屉焦点、全屏歌词横向偏移与 tab 可访问名四处问题即由此发现并修复；歌词居中改动另跑了一轮专项复核（340–1440 共 9 档宽度 × 竖条/波浪线两种形态 + 三种歌词模式 + 切歌后，192 项断言全绿）。

## 测试

- `src/lib/*.test.ts`：音浪散列/路径/包络、WCAG 对比度纯函数与离屏探针。
- `src/lib/audioEngine.test.ts`：音频图连接顺序（`source → gain → destination`、gain 旁路进 analyser 且 analyser 不回连）、`createMediaElementSource` 幂等与建图失败退化、ctx 未 running 不接图、`play()` 被拒标 `blocked`、seek 的 ≤10 次/秒节流与元数据前排队、音量/静音以元素为真源、无 `AudioContext` 路径不抛错。
- `src/lib/audioAssets.test.ts`：阶段 1 生成物契约的读取口径——内联包络、外部 id（对象表/数组表/`envelopeOf` 函数三种形态）、`peaks` 非法（空/过短/非数值）视为不可用、`audio.ts` 缺席或内部 mp3 没生成齐时不抛错、`onTrackAudioReady(id, cb)` 的即时/晚到/一次性回调与退订安全。
- `src/hooks/usePlayerClock.test.tsx`：`currentTime` 直接写进 store（元素不动 store 就不动，证明不是累加 `dt`）、`realDur` 接管 `aria-valuemax` 与「-剩余」、`ended → next(true)` 与单曲循环原地重来、`trackEpoch` 换 src / `seekNonce` 写 currentTime 的节流窗口、autoplay 拒绝后 `playing=false` + `data-audio=blocked` + 一次性 toast、无音源资产时回落 `advance(dt)`、音源晚到后接上真时钟、电平每帧写 `--lvl-*` 而不 `setState`。
- `src/hooks/useAudioLevels.test.ts`：无 AnalyserNode 时用包络插值出 `rms/low/mid/high` 与拍点相位、五个变量的值域与「不碰 store」、冻结态（`fx=off` / `motion=off` / `prefers-reduced-motion`）不影响音频状态、暂停后按衰减系数收敛。
- `src/store/playerStore.test.ts`：默认值、切歌/上一首/循环/随机、时钟推进、队列排序/移除/清空、收藏、音量与静音、持久化切片与坏数据水合防御、系统偏好首次读取。
- `src/router/router.test.tsx`：Vue Router 风格路由表（name / meta.title / children / redirect）、适配后的 `handle` / index / `<Navigate replace />`、`/` 与 `/showcase` 的标题与页面渲染、未知路由重定向到播放器且标题正确。
- `src/pages/PlayerPage.test.tsx`：渲染与播报、主题/抽屉焦点归还/Esc/遮罩、快捷键与滑杆/tab/原生按钮冲突、静音音量一致性、歌词状态与逐字/滚动/居中、队列与收藏行交互、库/卡片/占位 toast、双形态波形 seek、toast 生命周期、路由跳转。
- `src/pages/ShowcasePage.test.tsx`：偏好轴复位、01–09 章节与结构、主题/强调色切换触发对比度表重算、演示音浪 96 根竖条与形态切换、返回原型链接。

数据对接一轮新增：

- `src/lib/api.test.ts`：信封拆解、`ApiError` 的 `code`/`retryAfterMs`、`Retry-After` 的秒数与 HTTP-date 两种形态、取词 404 与 5xx 的可区分性、游客收藏接口的 401 处理。
- `src/store/playerStore.catalog.test.ts`：`loadCatalog` 的在飞去重、成功只落一次、429 才进闸门（「后端没起」不被换算成等待时长）、`Retry-After` 窗口内不再打第二下、换曲身份续接（`resumeId`）、`recoverPosition` 的秒→毫秒口径。
- `src/store/audioBind.test.ts` / `store/useCatalogAudio.ts`：远端取流地址绑定、本地演示曲目不被接管、`crossOrigin` 与 `needsStreamBind` 的竞态处理。
- `src/store/playlistStore.test.ts`：常听/收藏/默认三张系统单派生、用户歌单增删改与封顶、旧 `liked` 一次性播种、独立存档键与版本、游客期零 API。
- `src/lib/favoritesSync.test.ts` / `favoritesGateway.test.ts`：本地优先与登录后的对齐顺序、冲突取舍、429/离线时不丢本地态。
- `src/components/NowView.test.tsx`：`[hidden]` 层叠的盒级回归（作者 display 顶不住 UA 隐藏）、`#npHiRes` 对 16-bit 远端曲目不可见、署名芯片 a/span 分流与脏值退化、`aria-label` 包含可见文本。
- `src/hooks/failureNotice.test.tsx`：去重键（`catalog:<原因>` / `stream:<曲目>:<MediaError.code>`）、秒数只吃真实 `Retry-After`（取流那条不编数字）、成功路径一条都不弹、`resetFailureNotices` 后可再说一遍。
- `src/hooks/useLyrics.test.ts`：取数中 / 确实没词 / 请求失败三态互不冒充、`Retry-After` 退避、签名式依赖（修掉过一版渲染风暴）。
- `src/components/Cover.test.tsx`：坏 URL 后 `<img>` 不在树里（`isConnected === false`）、占位色相与 `hueOf` 同源、黑胶旋转层子序不变、`alt` 语义随占位保留。
- `src/components/RemoteFace.test.tsx`：远端面孔（封面/专辑名/时长）不再折算成本地《万妖图录》，取词在飞时说的是「正在取词」。
