# SoForge Music · 易创免费音乐

设计稿 `design/` 的 React 全家桶实现：沉浸式 Hi-Res 音乐播放器（`/`）、邮箱验证码登录页（`/login`）与设计规范总览板（`/showcase`），以 npm workspaces monorepo 组织。

前后端实施进度、上线缺口的逐项评估见 [docs/implementation-status.md](docs/implementation-status.md)（2026-12-28 盘点，含本轮实机探针读数与本 README 的更正项）。

[AGENTS.md](AGENTS.md) 是给编码代理的操作约定——确切命令（含聚焦跑与后端起法）、仓库特有陷阱、调试路线、提交与推送边界。人读也无妨：命令与安全边界以那里为准（那份要求随改随修），产品说明、接口清单、端口表仍以本文为准。

## 技术栈

- React 19 + React DOM 19 + React Router 7 data router（`createBrowserRouter` + `RouterProvider`）+ Vue Router 风格集中式路由表（`/`、`/login` 与 `/showcase`）
- Zustand 5（`persist` 持久化到 `localStorage`：播放器存档 `soforge-music-design-v1`，收藏与歌单另存 `soforge-music-playlists-v1`，登录会话另存 `soforge-music-auth-v1`，三者互不写脏）
- Vite 7 + TypeScript 5.9
- ESLint 9（flat config）+ typescript-eslint 8 + eslint-plugin-react-hooks + eslint-plugin-react-refresh
- Vitest 4 + @testing-library/react 16 + jsdom 26

不引入 UI 组件库，样式沿用设计稿 CSS；声音来自后端同源取流（`/api/v1/tracks/:id/stream`，见「真实播放」）。另有 Go 后端（Gin + GORM/PostgreSQL + Redis + RustFS + Casbin + SMTP 验证码登录，入口 `cmd/api`），本机起法见 `docker-compose.yml` 头部；播放器已挂上后端真源（曲库 / 封面 / 歌词 / 收藏 / 邮箱验证码登录 / 播放队列同步，见下节「前端数据对接」）；后端缺席或限流时曲库保持为空态——早期那 8 首「本地演示集」已从生产链路退场（现在只是 `src/test/fixtures.ts` 的单测夹具），不回落、不假装在播，失败按类别在界面说一次（`hooks/failureNotice.ts`），登录与队列同步则如实报错并保留本机数据。旧的中转模块 `RealCatalog` / `useRealCatalog` 已被 `store/audioBind.ts` + `store/useCatalogAudio.ts` 取代并删除。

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
├── design/                   # 唯一事实来源（交互与文案，与应用同步演进）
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
│       │   ├── pages/        # PlayerPage / LoginPage / ShowcasePage（+ 测试）
│       │   ├── components/   # TopBar、AccountControl（账户菜单/登录门禁/退出确认）、LoginGateDialog、
│       │   │                 # AuthSuccessDialog、LogoutConfirmDialog、OtpInput、NowView、LyricsView、
│       │   │                 # QueueView、LibraryView、Dock、WaveProgress、RangeSlider、SettingsSheet、Stage、
│       │   │                 # Toasts、Icon、Row、VinylDisc、Cover（远端封面受控渲染：取不到即换色相占位，不留破图）
│       │   │   └── showcase/ # TokenTable、ShowcaseWaveDemo
│       │   ├── store/        # playerStore（Zustand + persist + 防御式水合 + 曲库真源/退避闸门）、
│       │   │                 # playlistStore（收藏真源 + 常听/收藏/默认三张系统单与用户歌单）、
│       │   │                 # authStore（登录会话持久化与 /me 复核）、queueSync（本地队列 ↔ 服务端快照）、
│       │   │                 # libraryStore（后端 /catalog/tracks + /catalog/albums 装载、退避与专辑补取）、
│       │   │                 # audioBind（真源 → `<audio>` 取流绑定）、useCatalogAudio（远端取流补装）
│       │   ├── data/         # music.ts（`Track`/`LyricLine`/`TrackSpec` 类型 + `ART` 封面表，不再附带 mock 曲目表）、themes.ts（主题与强调色常量）
│       │   ├── lib/          # format（mmss/歌词索引）、wave（散列/平滑路径）、contrast（WCAG）、
│       │   │                 # audioEngine（WebAudio 图单例）、audioAssets（生成物读取缝 + 回落）、
│       │   │                 # api（同源 /api/v1 客户端 + Retry-After 口径）、trackBridge（上游曲目 → 前端形状）、
│       │   │                 # authForm（邮箱/验证码/协议校验）、queueSyncLabel（同步状态文案）、
│       │   │                 # placeholderNotice（占位入口统一提示）、coverSrc（封面 URL 可取性判定）、
│       │   │                 # favoritesSync/Gateway/Seed（本地优先 + 登录后同步）、
│       │   │                 # albumGroups（当前曲库 → 专辑聚合，本地与远端都按「专辑名+歌手」；`buildAlbumCards` 再把后端入库专辑与派生组合成专辑墙）
│       │   ├── hooks/        # usePlayerClock（真实时钟）、useAudioLevels（电平动画）、usePlayerTheme、
│       │   │                 # useToasts、useDiscSpin、useLyrics（取词三态：取数中 / 确实没词 / 请求失败）、
│       │   │                 # useEmailCodeForm（验证码发送/登录状态机）、useCountdown、useModalDialog、
│       │   │                 # failureNotice（失败口径一次性去重：曲库 / 取流 / 队列同步）
│       │   ├── styles/       # tokens.css / base.css / player.css / auth.css / showcase.css
│       │   ├── assets/art/   # 5 张封面（经 Vite import 哈希）
│       │   └── test/         # setup.ts（matchMedia / ResizeObserver / rAF 等 polyfill）、utils.tsx（renderApp）、fixtures.ts（8 首单测专用曲目）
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
| `src/router/constants.ts` | `PLAYER_TITLE`、`LOGIN_TITLE`、`SHOWCASE_TITLE`、`ROUTE_PATHS`、`ROUTE_NAMES` 等纯常量（不依赖页面，避免循环引用） |
| `src/router/routes.tsx` | 唯一路由表 `appRoutes`：根布局 `{ path: '/', name: 'layout', component: App, children: [...] }`，子路由含 `path/name/component/meta.title`，兜底 `{ path: '*', name: 'not-found', redirect: '/' }` |
| `src/router/adapter.tsx` | 薄适配层 `toReactRouterRoutes()`：把 `name` + `meta` 展开进 `handle`；`path: ''` 叶子转为 `index: true`；有 `children` 递归生成嵌套路由；`redirect` 转为 `<Navigate replace />` |
| `src/router/useRouteMeta.ts` | 用 `useMatches()` 从最深匹配向上找带 `title` 的 `handle` |
| `src/router/index.tsx` | `routes = toReactRouterRoutes(appRoutes)`、`router = createBrowserRouter(routes)`（等价 `createRouter({ history: createWebHistory(), routes })`） |
| `src/App.tsx` | 根布局（等价 `App.vue` 的 `<RouterView/>`）：`<IconSprite />` + `<Outlet />`；用 `useRouteMeta()` + `useEffect` 在 `meta.title` 变化时写入 `document.title`；同时负责会话恢复（`hydrateAuth`）、队列同步启停与过期一次性提示 |
| `src/main.tsx` | `<StrictMode><RouterProvider router={router} /></StrictMode>` |

- **新增页面**：创建页面组件 → 在 `appRoutes` 根布局的 `children` 中追加一条 `{ path, name, component, meta: { title } }`（页面直接静态导入，保持首屏同步渲染）；如为多级页面可继续用 `children` 嵌套，其父记录渲染 `<Outlet />`。导航链接使用 `ROUTE_PATHS`，路由名使用 `ROUTE_NAMES`。
- **当前路由**：`/`（播放器）、`/login`（邮箱验证码登录页）、`/showcase`（规范板），未知路径重定向 `/`；`/login` 与播放器共用 `playerStore` 的主题/强调色与曲库真源，标题由 `meta.title` 统一写入。
- **`meta.title` 生效路径**：`meta` 在 `adapter` 中并入 React Router `handle` → 根布局 `useRouteMeta()` 取最深匹配的 `handle.title` → `useEffect` 更新 `document.title`；因此初始进入、路由切换与未知路由重定向后标题都会自动同步，页面组件不再各自设置标题。
- **`children` / `redirect` 对应关系**：Vue 的嵌套路由与 `<RouterView/>` = React Router 的 `children` + 根布局 `<Outlet />`；Vue 的 `redirect` / `/:pathMatch(.*)*` = 路由记录上的 `redirect` 经适配层生成 `<Navigate to={redirect} replace />`；`path: ''` 子路由 = `index: true` 索引路由。
- **测试隔离**：`src/test/utils.tsx` 的 `renderApp(initialPath)` 每次用 `createMemoryRouter(toReactRouterRoutes(appRoutes), { initialEntries: [initialPath] })` 直接构造，不依赖浏览器 `router` 单例。

## 命令

```bash
npm install          # 安装全部 workspace 依赖（生成/更新根 package-lock.json）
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

根脚本 `dev/start/build/preview/lint/typecheck/test` 默认委托给 `@soforge/web`；同时也提供显式命名版本 `dev:web / dev:console / start:web / build:web / preview:web / lint:web / typecheck:web / test:web`，便于后续多应用 workspace 扩展。`npm run dev:all` 用 `scripts/dev-all.mjs` 并行启动 `go run ./cmd/api`、`npm run dev:web` 与 `npm run dev:console`（后台 = `apps/console`，真实包名 `soforge-console`）：任一端退出会停掉其余各端（POSIX 杀进程组、Windows `taskkill /T`），避免留下占端口的孤儿进程；两个 Vite 工程都是 `strictPort`，端口被上一轮没清干净的 dev server 占着时那一腿会立刻退出并连带收摊三端。它不代跑 `docker compose up -d`，也不代跑 `-migrate`（首次建表仍需手动执行）。依赖服务未起时 API 仍会启动，仅对应接口回 503。

访问路径（当前端口 9001）：

- `http://localhost:9001/` 播放器页
- `http://localhost:9001/login` 邮箱验证码登录页
- `http://localhost:9001/showcase` 设计规范总览板

生产构建为纯静态资源；部署到静态服务器时请为 `/login`、`/showcase` 配置 SPA 回退到 `index.html`（`vite preview` 已自带回退）。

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
| GET | `/search` | 游客起 | `q`（或 `keywords`，必填）、`source`、`limit` | → `data.{query,tracks,providers,cached,fetchMs}`；带 `source` 时只问那一路、返回 `{query,tracks,source}`；**多路合并时 `limit` 是按应答源数放大的每源额度**（早期把合并结果整体夹到 `limit`，`limit=20` 会被第一源吃满，后一路音源整批丢弃）；Redis 在时按 `search.cache_ttl_seconds` 缓存（`cached` 即命中标志）；单源上游故障 502 |
| GET | `/trending` | 游客起 | `genre`、`limit`（默认 20） | → `data.{tracks,genre}`；Audius 热榜，前端打底数据；audius 未启用回 404；与 `/search` 共用限流桶 |
| GET | `/tracks/:id/lyrics` | 游客起 | `title`（或 `track`，必填否则 400）、`artist`、`album`、`duration` | → `data.{source,track,artist,album?,syncedLyrics?,plainLyrics?,duration}`；lrclib 未命中与真故障一律 404——前端只需处理「这首没歌词」；本接口不限流 |
| GET | `/tracks/:id/stream` | 游客起 | `source`（或 `from`，必填） | `X-Stream-Mode` 三种：`vault`（已入库→预签名 302，带 `X-Link-TTL-Seconds`）、`redirect`（直连上游 302，实测只有 `location`，无 TTL 头）、`proxy`（须带上游凭据/Referer，由我们出站转发，可带 `X-Source-Attribution`） |
| GET | `/me` | listener+ | — | → `data.{user,favorites}`：`user` 为用户行 `{id,email,nickname,role,emailVerified,createdAt,lastLoginAt?}`，`favorites` 为收藏计数 |
| GET | `/stats` | listener+ | — | → `data.{counts,providers,egress}` |
| GET | `/library/favorites` | listener+ | `limit`（默认 50，超 200 夹到 200） | → `data.{tracks:[落库行],total,limit}` |
| POST | `/library/favorites` | listener+ | Track JSON，`source` + `id` 必填 | 成功 **201**，`data` 是落库行。前端只有「源 + 上游 ID」，落库先 upsert 才拿到本地 ID；**(source, external_id) 撞行时按「空值不覆盖」合并元数据**——多数音源只给部分字段（Audius 根本不给 `album`），整行覆写会把之前入库的专辑名/封面抹掉，`/catalog/albums` 的 `album <> ''` 随之丢掉这些曲目 |
| DELETE | `/library/favorites/:trackId` | listener+ | 本地数字 ID，不是上游 ID | → `data.{removed:<trackId>}`；非数字 400 |
| GET | `/catalog/tracks` | 游客起 | `q`、`album`、`artist`、`limit`（默认 50，超 200 夹到 200）、`offset` | → `data.{tracks:[落库行],total,limit,offset}`，按本地 `id` 升序；`q` 对曲名/歌手/专辑做大小写不敏感包含匹配，`album`/`artist` 精确过滤 |
| GET | `/catalog/albums` | 游客起 | 同上 | → `data.{albums:[{name,artist,trackCount,artworkUrl?}],total,limit,offset}`，按 `(专辑名, 歌手)` 聚合、排除空专辑名 |
| GET | `/library/playlists` | listener+ | `limit`（默认 50，超 200 夹到 200） | → `data.{playlists:[摘要],total,limit}`；摘要含 `id,name,description,trackCount,createdAt,updatedAt`，按创建时间倒序 |
| POST | `/library/playlists` | listener+ | `{"name","description"?}` | 歌单名 1–40 字、简介 ≤ 200 字（按 rune）；每人上限 200 张。成功 **201**，`data` = 摘要 |
| GET | `/library/playlists/:id` | listener+ | — | → `data.{playlist:摘要,tracks:[落库行]}`，曲目按加入顺序（`position ASC, id ASC`）；他人的歌单与不存在一律 404 |
| PATCH | `/library/playlists/:id` | listener+ | `{"name"?,"description"?}`，至少一个 | → `data` = 更新后摘要；歌单名不能清空，简介可清空 |
| DELETE | `/library/playlists/:id` | listener+ | — | → `data.{deleted}`，同时删关联行 |
| POST | `/library/playlists/:id/tracks` | listener+ | `{"trackIds"?:[数字]｜"tracks"?:[Track JSON]}`，至少一项非空 | 上游曲目先 upsert 落库；重复项跳过；单张最多 2000 首（超限整批回滚）。成功 **201**，`data.{playlistId,added,total}` |
| PUT | `/library/playlists/:id/tracks` | listener+ | `{"trackIds"?:[数字]｜"tracks"?:[Track JSON]}`，二选一（不能同时传，也不能都缺） | 整体替换歌单曲目并按其顺序展示，空数组表示清空；`tracks` 先 upsert 落库、不可重复；单张最多 2000 首，未知本地 ID 404。→ `data.{playlistId,playlist,total}`，`playlist` 为最新摘要 |
| DELETE | `/library/playlists/:id/tracks/:trackId` | listener+ | 本地数字曲目 ID | → `data.{removed,playlistId}`；曲目不在歌单里 404 |
| GET | `/library/queue` | listener+ | — | → `data.{queue:{trackCount,currentTrackId,updatedAt,shuffle,repeat,playing,positionSeconds,volume,muted},tracks:[落库行]}`；曲目按 `position ASC, id ASC`；未保存过时 `trackCount:0`、`currentTrackId:null`、`updatedAt:null`、`tracks:[]`、播放状态为默认值（`shuffle:false`、`repeat:"all"`、`playing:true`、`positionSeconds:0`、`volume:72`、`muted:false`）；游客 401 |
| PUT | `/library/queue` | listener+ | `{"tracks":[上游曲目],"currentIndex"?:数字｜null}` 或 `{"trackIds":[本地数字],"currentTrackId"?:数字｜null}`，另可带可选播放状态字段 | 整体替换队列：`tracks` 先按 `source+id` upsert 再按数组顺序入队（`currentIndex` 指向本次提交的数组下标），`trackIds` 按本地主键排列；空数组表示清空。最多 2000 首、不可重复；`currentTrackId` 必须属于队列；`currentIndex` 越界/非整数或两种入参混用 400（省略或 `null` 表示无当前曲目）。可选播放状态：`shuffle`(布尔)、`repeat`(`all`/`one`/`off`)、`playing`(布尔)、`positionSeconds`(0..86400 秒，取整到毫秒)、`volume`(0..100 整数)、`muted`(布尔)；省略的字段保留既有快照值（首次保存用 GET 所述默认值），当前曲目变化且未传 `positionSeconds` 时进度归 0，`volume:0` 强制 `muted:true`；非法播放字段 400 且不写库。→ 同 GET 响应形；未知曲目 404 |
| DELETE | `/library/queue` | listener+ | — | 清空队列并清掉当前曲目（保留空快照与 `updatedAt`，`positionSeconds` 归 0、`playing` 置 false，随机/循环/音量/静音偏好保留）→ `data.{cleared:true,removed}`；无快照或重复清空 `removed:0` |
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
- **收藏与歌单**：真源是 `store/playlistStore.ts`（独立存档 `soforge-music-playlists-v1`），播放器存档里的 `liked` 字段已退休，旧存档的 `liked` 在首次合并时一次性播种进来。常听 / 收藏 / 默认三张系统单是从状态派生的，只有用户自建歌单落盘。游客期全本地；登录就绪后 `lib/favoritesGateway.ts` + `lib/favoritesSync.ts` 按「本地优先、后台对齐」同步（游客期一次 API 都不打：`/library/favorites` 对未登录是 401）；自建歌单的本地管理与登录后同步见下条。
- **音乐库列表、专辑与单曲动作**：音乐库「全部曲目」区渲染 `mergeLibraryTracks(catalog, libraryTracks)`——`store/libraryStore.ts` 在挂载时装载后端入库目录（`GET /catalog/tracks` + `GET /catalog/albums`，`limit=200` 即后端 `maxPageLimit`），与 `playerStore.tracks` 的实时批次（`/trending`）按远端键 `source:id` 去重合并：入库镜像在前、实时批次只补没见过的键，`#catalogCount` 报合并后的首数；入库目录超出当前页时另起一行「入库目录共 {total} 首 · 当前列出最近 {N} 首」。专辑卡由 `lib/albumGroups.ts` 的 `buildAlbumCards(catalogAlbums, songs)` 合成——`/catalog/albums` 登记的 `(专辑名, 歌手)` 聚合排在前面（带后端 `trackCount` 与封面），当前曲库能解析到曲目的那几张复用派生组并标 `both`，解析不到的纯入库卡在点击时经 `useLibraryStore.albumTracks(album, artist)` 回 `GET /catalog/tracks?album=&artist=` 补取整张再交给 `playTracks()`（按专辑身份缓存、同键在飞去重，失败不写缓存）。**没有真专辑名的曲目不进专辑列表**：设计稿里没有「未知专辑」这张卡，后端 `ListCatalogAlbums` 也用 `album <> ''` 排掉同一形态，两侧口径必须一致；桥接层的兜底值只服务单曲展示。专辑卡与 hero「播放专辑」、歌单卡统一走 `playTracks()`：把该合集**全部**曲目替换进播放队列，从第一首（或 `startId`）开始播。**入库目录独有的键不在 `/trending` 真源里，`playTrackById` 会静默不动作**，所以行内播放 / 收藏（与正在播放心形同一 `toggleTrackFavorite` 入口）/ 加入队列末尾 / 加入歌单四枚动作一律先查合并表的 `id -> Track` 索引，再用对象入口 `playTrack` / `queueTrack` 把曲目并进真源。两条腿各自计成败：一条失败不清空另一条读数（见「界面收敛」）。`/library/playlists*` 由 `store/playlistSync.ts` 在登录后消费（见下条）；`getQueue()` / `saveQueue()` / `clearQueue()` 由 `store/queueSync.ts` 消费队列读写（`DELETE` 未被界面调用）。
- **歌单管理与同步**：自建歌单卡片右上角新增管理圆钮（`.card__manage`，`aria-label="管理歌单"`），音乐库「全部曲目」与「收藏曲目」行新增「加入歌单」图标钮（`AddToPlaylistDialog`）：可点选已有歌单或新建并加入，重复只提示不重复添加、满 2000 首如实提示。`PlaylistManageDialog` 支持改名、播放全部 / 按行播放、上移下移、移出、清空与删除二次确认；当前曲库解析不到的 key 保留为「不在当前曲库 / 同步时仍会保留」行。登录后 `App` 启停 `store/playlistSync.ts`：启动 `GET /library/playlists?limit=200` 并逐个 `GET /library/playlists/:id` 合并（服务端优先、按 `remoteOwnerId` 做账号隔离、删除墓碑生效）；本地变化防抖 350ms 推送——未绑定歌单 `POST /library/playlists` 建单、改名 `PATCH /library/playlists/:id`、曲目用 `PUT /library/playlists/:id/tracks` 的 `tracks` 路径整表替换（只上传 `source:id` 形制的远端 key，本地演示 key 留本机不上传；缺元数据时给出合法兜底形状），删除带远端绑定的歌单登记墓碑并在同步时 `DELETE /library/playlists/:id`。失败按 429（`Retry-After` 限流）、离线、其他错误分类，15 秒自动重试，失败提示走 `failureNotice` 的 `playlist:<kind>` 去重；音乐库「我的歌单」区状态条（`.pl-sync`，`role=status`，对应设计稿 `#plSync`）显示拉取中 / 保存中 / 已同步 / 离线 / 限流 / 失败与重试按钮，401/403 停同步并保留本机歌单。
- **登录与会话**：`/login` 与播放器顶栏账户入口（`AccountControl` / `LoginGateDialog`）共用 `hooks/useEmailCodeForm`，走真实 `POST /auth/email-code` 与 `POST /auth/login`：发送后 60 秒重发锁（429 按 `Retry-After` 启动倒计时），校验邮箱/6 位验证码/协议，失败按字段错误 + banner + toast 呈现；登录成功写 `store/authStore`（`soforge-music-auth-v1` 只存打码账号摘要，token 单独在 `soforge.token`）并触发收藏对齐与队列同步。带票挂载先乐观恢复、后台 `GET /me` 复核；401/403 由 `expireSession('expired')` 结束会话并弹一次性过期提示（游客撞 401 不写 `lastEnded`、不误报）。退出只清本机会话（后端无注销端点），本机队列/收藏/偏好保留。
- **播放队列**：队列状态与顺序存于 `playerStore`（`tracks` / `order` / `idx`），拖动排序与行首抓手的 `↑` / `↓` 键统一走 `reorderQueue(from, to)`——只重排 `order` 并让 `idx` 跟随当前曲目，当前曲目身份、播放进度、`trackEpoch` 与 `seekNonce` 都不变。登录后 `App` 启停 `store/queueSync.ts`：启动拉取 `GET /library/queue`（服务端有快照时服务端优先还原队列、当前曲目与随机/循环/播放暂停/进度/音量/静音，进度按当前曲目时长夹紧；服务端为空但已有快照时应用播放偏好且不覆盖本机演示曲目进度；服务端无快照时不拿默认值覆盖本机偏好，本地有远端曲目则上传本机队列并用 `pinQueue` 防 `/trending` 刷新重排，仅本地演示队列且本机播放状态非默认时上传空队列快照保存偏好），之后队列成员/顺序/当前曲目或随机/循环/播放暂停/音量/静音变化都防抖 350ms 用 `PUT /library/queue` 的 `tracks` + `currentIndex` + 播放状态字段整体替换；显式 seek 立即排一次防抖同步进度，持续播放时每 5 秒静默补传一次进度（差异不足 1 秒不传、不改状态条相位，失败仍走统一失败流程）；只有带 `source+id` 远端身份的曲目会同步，本地演示曲目留在本机且不会让同步失败。失败按 429（`Retry-After` 限流）、离线、其他错误区分并 15 秒自动重试；`QueueView` 状态条显示拉取中/保存中/已同步/离线/限流/失败与重试按钮，提示走 `failureNotice` 的 `queue:<kind>` 去重；401/403 停同步并保留本机队列，清空队列走 PUT 本地剩余项而非 `DELETE /library/queue`。

## 设计迁移说明

- `design/` 是唯一事实来源：`design/index.html` + `scripts/app.js` + `README.md` 定义播放器行为与文案，`design/showcase.html` 定义规范板 01–09 全部内容，`design/assets/art/` 为封面资源。
- `tokens.css` 原样迁入；`showcase.css` 做两处 SPA 适配；`base.css`、`player.css` 各做一处真实浏览器复核发现的修复：
  1. 原 `body { overflow: auto; }` 会污染播放器页，改为规范板路由容器 `.showcase-route { height: 100%; overflow-y: auto; overflow-x: hidden; }`，并加 `#root { height: 100%; }`（`showcase.css`）。
  2. 规范板 `.stage` 为 fixed 且无 z-index，会整层盖住 `.board`；给 `.board` 加 `position: relative; z-index: 1;`（并把令牌表外层面板改为 `overflow: clip` 以保留圆角又不阻断 sticky 表头）（`showcase.css`）。
  3. 抽屉 `.sheet` 的 `visibility` 若与 `transform` 同时长过渡，打开后的前 360ms 仍为 `visibility: hidden`，导致打开时 `focus()` 关闭按钮失败；现改为入场 `visibility 0s` 立即可见、离场延迟到滑出结束再隐藏（`base.css`）。
  4. ≤1080 单栏堆叠时 `.lyric-preview` 继承 `min-height: 0` 会被固定高的 `.np` 压扁，导致曲目信息与歌词预览上下重叠（原设计在 375×812 实测重叠）；现于该断点设 `min-height: auto`，超出视口时由 `.np` 纵向滚动（`player.css`）。
  5. 全屏歌词改为横向居中：`.lyrics__head` 用 `1fr auto 1fr` 三段栅格让「封面 + 歌名/信息」整块与歌词同轴居中，模式徽标仍靠右；≤560 断点徽标换行到标题块下方一并居中。`.lyrics__inner` 增加 `clamp(16px, 2.2vw, 32px)` 横向内边距，吸收当前行 `transform: scale(1.02)` 造成的滚动溢出（1024 档实测 `scrollWidth` 比 `clientWidth` 大 9px、歌词左右端被裁切）。
- 32 个 SVG symbol 转为 React 组件（`IconSprite` 在根布局 `App` 中渲染一次，`<Icon name="..."/>` 用 `<use href="#i-...">`）。
- 5 张封面与 1 张默认背景（`apps/web/src/assets/art/default-bg.png`，`design/assets/defaut_bg.png` 的入库副本；2848×1600 PNG，3.70 MB 原图未重编码：与 `design/assets/art/cover-mist.jpg` 那行记录的「原图」尺寸与字节数逐项吻合（同一张参考底图的未缩版本），同目录既有封面 0.19–2.06 MB 量级一致，要瘦身可沿用 `design/README.md` 里那条既有 recipe）通过 Vite `import` 打包为哈希资源，dev 与 build 均可正确显示，不引用 `design/` 相对路径。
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
- **频谱律动落码（`design/scripts/viz.js` + `design/styles/viz.css` → `apps/web`）**：算法内核在 `lib/spectrumViz.ts`（搬的是分带之后的五段：AGC / 平滑 / 取色 / 画法 / 降级），宿主是 `components/SpectrumCanvas.tsx`，挂载层副本在 `styles/viz.css`，画布是 `WaveProgress` 里 `.wave__bars` 的兄弟。常量（`absW .82` / `onsetGate 1.2` / `shapeMix 1.0` / `pulseMix .25` / `slowMs 20` / `maxDpr 2`）照 `design/README.md`「频谱可视化」那批配对 A/B 读数抄写，不在落码侧重调。四处有意偏离：
  - **只有一个挂载位**：只落 ★ 默认的 `now`，`dock` / `stage` 两个实验对照位不搬，因此设计稿的 `html[data-viz]` 轴、`?viz=` 直达与 `v` 键开关在这里不存在；接管与否只剩 `html[data-viz-live]` 一根轴，且落码侧**每次都显式写** `0` / `1`（设计稿只在值变化时写，未接管前属性缺席）——这样 `<html>` 上永远读得到「现在是画布还是静态柱」。进入 `/showcase` 的偏好轴复位一并把它写回 `0`（`ShowcasePage.tsx`）。
  - **谱的来源换成引擎真图**：设计稿吃离线 `.spec.bin` 回放或 `synth` 演示谱形；这里只接 `audioEngine.readSpectrum()`（同一个 `<audio>` 的 `createMediaElementSource` 只能调一次，另建一张图等于把声音接走），并复用 `audioEngine` 已有的 12 档对数分带 + `(f/1k)^0.25` 斜率补偿，内核不再实现第二套分带。读不到真谱（没接音频图 / 被策略拦住 / 降级到停画）就把这一行**交还 CSS 静态柱**，行为等于设计稿兜底矩阵里 `viz=off` 那一格——本仓不给一条与音频无关的节奏。
  - **不新建动画循环**：设计稿 viz 自带一条 rAF；这里订阅 `hooks/useAudioLevels`（全应用唯一那条）的 `subscribeLevels` 接缝，逐帧只写 canvas、不 `setState`、不触发重渲染。冻结态那条循环只通知一帧，故另挂一条 store 订阅补 seek / 换曲 / 关炫彩这些「没有新帧也得重画」的唤醒，两者共用同一个 `tick()`；冻结态的静帧去重键带上皮肤、位图尺寸、曲目 id 与播放头那一档。量的是父级 `.wave` 而不是画布自己——没接管时画布是 `display:none`，`getBoundingClientRect()` 恒为 0，用它定尺寸永远起不来。
  - **暂停 / 停止压平成一条平带（本批改口径，取代旧的「暂停回落有真源」）**：内核的静止因子 `restMix`（设计稿 `viz.js` 里叫 `h.restE`）按「有没有在出声」缓动到 1（`P.restRate` 0.16），把柱底从 `minH` 抬到 `restMinH`（行高的 6%）并放开绘制下限（`drawFloor * (1 - restMix)`），于是整排落回同一档等高胶囊——柱高仍吃 `decay`，只是最终躺平。**已播 / 未播分色照旧保留**（放开下限正是为了让这一层分色在平带里仍然读得到）。旧口径是「把 `track.wave` 当静止柱高，暂停时这一行仍是这首歌的波形」，与用户要求的「没在播就该平直」冲突，现改成三条渲染路（CSS 静态柱 `WAVE_REST_BAR_PCT`、波浪线 `WAVE_RIDGE_REST_AMP`、画布 `restMix`）共用同一条静止判据与同一个 6% 档位。没有包络也照样压平，不再拿包络当接管前提；条数仍走 `lib/wave.ts` 的 `barCountForWidth`（`max(56, min(190, round(w/6.4)))`，与那排柱子同一个式子；设计稿机身那档 `6.2 / 44 / 120` 在这里没有对应物——落码只有一张响应式页面），柱色由 `buildPalette()` 现读 CSS 令牌（canvas 不吃 `var()`），只在 `skinKey()` 变化时重解析。**减弱动效是另一根轴**，换个落点：真在出声时摆「这首歌的波形」那张静帧（`poseStill()`，没有下一帧可缓动故 `envMix` 一步到位、`restMix` 归零）；没在出声时把这一行**交还 CSS 静态柱**——挂着接管标志画一条平地，等于让画布与静态柱各说一套。
- **进度条职责从音浪行迁到「进度线」（`design/` 与 `apps/web` 同批改）**：用户指出歌词预览下方、音浪行之上那条线（`.np__right-foot` 的 `border-top`）此前**没有任何功能**，于是 seek 的命中区、滑杆身份与时间气泡一起搬到这一位，音浪那一行只留律动与已播 / 未播底色。两侧共用形制：新元素复用 `base.css` 既有的 `.slider` 基元（`--p` 同时驱动 `.slider__fill` 与 `.slider__knob`），样式只在 `player.css` 里把轨道压成 1px 的 `var(--line)`、滑块缩到 9px、悬停 / 聚焦才加粗到 3px——不悬停时它读起来仍是原来那条分隔线，且因为 18px 的盒高居中生长，加粗不推动上下内容。设计稿侧 `#seekLine` + `bindSeek` / `syncSeek`，Web 侧 `components/SeekLine.tsx` 挂在 `NowView` 的歌词预览与 `.np__right-foot` 之间；`#wave` / `WaveProgress` 的 `role="slider"`、`tabindex`、`aria-valu*`、指针与按键处理、`#waveTip` 一并摘掉。保留 `role="slider"` 是必要的：播放器页的全局快捷键在焦点位于任意 `[role=slider]` 时把方向键让给该滑杆（见「键盘冲突修正」），换身份等于换回「方向键切歌」。竖向代价（内置浏览器 1707×1035，把 `#seekLine` 临时 `display: none` 做 A/B）：传输行与音浪行一位都不动（两态 `foot.top` 732 / `wave.top` 804.8 全等），让出这一截的是歌词预览列 `#lyPreview` 406.9 → 368.9px（−38px ＝ 18px 盒高 + 上方 20px 间隙）；线在 18px 盒里居中、上下各留 20px 间隙，不再像旧那条 `border-top` 一样贴住传输行上沿。三项有意偏离：
  - **手机端不改**：机身页没有这一位，`design/mobile.html` 的 `#mWave` 仍是整行 `role="slider"`，`mobile.css` 的 `.mwave` 保留 `cursor` / `touch-action`；`design/styles/player.css` 的气泡规则因此写成 `.wave__hover-tip, .slider--seek .slider__tip` 两条选择器共用，而 `apps/web` 没有机身那一行，副本只留后一条。
  - **气泡在键盘步进时读播放头**：指针不在轨道上（用键盘走）时气泡必须跟着播放头，否则它会停在上一次鼠标指着的位置撒谎。设计稿用 `document.activeElement === line` 判，Web 侧是声明式的 `hoverQ ?? ratio`（`onPointerLeave` 把 `hoverQ` 清回 null）。
  - **`--p` 取两位小数**：填充宽度与滑块位置吃同一个串，两位足够稳且不会每帧写一个新值。命中比例按**轨道自身**的盒换算（进度线不带内边距，不像音浪行要扣容器内缩），量不到宽度时落 0 而不是猜一个位置。
- **默认背景 + 空态保持完整版式（用户需求，`design/` 与 `apps/web` 同批改）**：播放器那一屏不再有两套布局。
  - **背景**：专辑封面取不到时（远端曲目没有 `artworkUrl`、或还没选曲）背景落回 `design/assets/defaut_bg.png`，且换的是**同一层** `.stage__art` 的 inline 背景图（Web 侧 `PlayerPage.tsx` 的 `album?.art || defaultBgArt`，设计稿侧 `app.js` 的 `al.art || DEFAULT_BG`）——不是另加一层常驻清晰的底，所以虚化滑杆、饱和度 / 压暗与海报压暗层对它同样生效；有封面时行为一字不变。机身页（`design/mobile.html` + `mobile.js`）没有这一位：那页每张卡都带真封面、没有「无封面」分支，只镜像了音浪的静止口径。
  - **版式**：删掉旧的居中大字空态（`.np--empty`），没有当前曲目时也走播放中那套槽位，填诚实文案——`#npTitle`「没有正在播放的曲目」、艺人行「曲库加载后选择一首歌开始播放」、`#npIndex` `00 / 00`、`#npTags`「未加载」、`#npPlays`「未选择曲目」、规格行 `#specCodec`「规格未加载」/ `#specRate`「—」，歌词预览留一行同形制说明；`#npArtist` / `#npAlbum` 在没有真值时不渲染，播放 / 上一首 / 下一首三枚动作键在场但 `disabled`。这与「不假装在播」不冲突：版式在场不等于数据在场，缺数据处照实说「未加载」，`playing` 与 `data-audio` 仍按真实状态写。
  - **音浪行**：这一行在没在出声时读成一条平带（竖条 / 波浪线 / 画布同一条判据，见本节频谱那一路的「暂停 / 停止压平成一条平带」与 `design/README.md`「音浪的静止口径」），无曲目时列数照行宽铺满、不留空行。

## 对旧设计稿脚本的有意修正

- **队列移除/清空已真实实现**：旧 `app.js` 只弹演示 toast。现支持逐条移除（移除当前曲目时切到同位置下一首，无则上一首并从头开始、保留播放/暂停状态；移除当前之前曲目时 `idx` 前移；仅剩 1 首时提示「队列至少保留一首曲目」）、清空保留当前曲目为唯一项（不中断播放，提示「已清空队列 · 保留当前播放」）、队列计数与总时长按实际 `order` 重算；`playTrackById` 若曲目不在队列则追加；按音质排序保持当前曲目置顶并重映射 `idx`。
- **播放队列拖动排序与当前播放标识**：旧设计稿队列只能靠排序控件重排；现桌面端与移动端队列行首新增抓手（`.row__grip`），整行支持 HTML5 拖放、抓手按钮支持 `↑` / `↓` 键调位（越界不动；调位后提示「已调整播放顺序 · 第 N 位」并把焦点留在原抓手的新位置）；当前播放行同时标 `aria-current="true"` 与 `.is-playing`。桌面端 `renderQueue()` 原先误用整库曲目求和，现按真实 `state.order` 统计数量与总时长。Web 端以 `playerStore.reorderQueue(from, to)` 对齐同一语义。
- **键盘冲突修正**：忽略输入框/textarea/select/contenteditable 与 Ctrl/Meta/Alt 组合；焦点在任意 `[role=slider]`（进度/音量/虚化）时方向键归该滑杆；焦点在 `role=tab` 上左右只切 tab；原生 button/a 与自定义 `role=button` 行上的 Space/Enter 走控件原生/本地激活，不被全局 Space 抢走；滑杆上 Space 仍可播放/暂停。
- **静音/音量状态一致**：静音时滑杆显示 0、图标变 `mute`、`aria-label` 变「取消静音」；取消静音恢复此前音量（此前为 0 恢复 72）；拖到 0 视为静音、>0 取消静音；`muted` 持久化，重载后图标/滑杆一致；快捷键 `-`/`=` 仍按设计稿步进；rAF 时钟更新不触发无意义的 `localStorage` 写入（持久化切片未变化时跳过落盘）。
- **波浪线模式 seek 修复**：旧稿命中与气泡坐标一直读取隐藏的 `.wave__bars`，在 `.wave__line` 形态下 rect 宽度为 0 导致永远跳末尾；现按当前可见轨道（bars 或 svg line）的 rect 计算，缺失时回退到 `.wave` 内容盒，两种形态点击/拖拽/键盘均正确。宽度度量为 `.wave` 容器内容宽度（`ResizeObserver` + 窗口 resize），不依赖隐藏元素。
- **单曲循环 + 随机语义修正**：曲尾自动切歌时 `repeat === 'one'` 优先重播当前，不再被 `shuffle` 随机到其它曲目；手动下一首仍前进/末尾回第一首。
- **收藏列表行可播放**：旧稿收藏行 `role=button` 却无点击逻辑；现支持点击与 Enter/Space 播放并回到「正在播放」，且不显示队列移除按钮。
- **专辑 / 歌单 / hero 整张入队**：旧稿 hero `#btnPlayAlbum` 只播单曲或回退 `catalog[0]`；现桌面与移动端的 hero、专辑卡、歌单卡都把该合集**全部曲目**替换进队列再播（`playTracks()` / 设计稿 `playList`），并提示「播放全部 · {合集名}（N 首）」。在线曲库里找不到《万妖图录》时，hero 如实提示并回落到当前曲库第一首。
- **音乐库「全部曲目」区**：`design/index.html` 的`最近播放`下方新增 `#sectCatalog` 区（`#catalogList` 渲染全量曲目、`#catalogCount` 计数），`全部 ›` 改为锚点到该区——不再弹「全部曲目页为设计稿占位内容」。
- **单曲加入队列与收藏口径（桌面行向移动端对齐）**：旧桌面 `rowAction('queue')` 会把已在队列里的曲目挪到末尾，现与移动端 `enqueueTrack` 一致：已在队列时只提示「已在队列第 N 位」且不重排；收藏/取消收藏的提示文案与移动端一致（「已收藏 {歌名}」/「已取消收藏」）。
- **规范板遮挡修复**：补 `.board` 层级，避免固定定位的 `.stage` 盖住内容。
- **歌词滚动/预览居中**：当前行变化、seek、切歌、切歌词模式、进入歌词页均触发滚动；预览列在切换歌词开关、窗口尺寸变化后重新居中。
- 其它小修：样式细节（`aria-label`、图标/激活态同步）、toast 卸载时清理定时器、占位链接阻止默认并给提示、收藏/播放等状态播报写入 `aria-live`。
- **视图 tab 可访问名**：≤720 断点 `.segmented__btn span` 被隐藏后，四个视图 tab（正在播放/歌词/队列/音乐库）失去可访问名称（读屏与 `getByRole('tab', {name})` 均无法命中）；现为 tab 按钮补 `aria-label`，图标态与文字态都可命名（`TopBar.tsx`）。
- **登录表单接真实验证码链路**：设计稿 `auth.js` 是本地模拟且含固定拒绝样本 `000000`；Web 端 `/login` 与播放器登录门禁共用 `useEmailCodeForm`，真实调用 `POST /auth/email-code` 与 `POST /auth/login`。发送失败写邮箱错误并 toast；429 按 `Retry-After` 启动重发倒计时；登录 401 输出设计稿拒绝态（字段错误 + toast），登录页另显示整页错误 banner，门禁按设计稿不显示 banner（非 401 失败才补 `#gate-err`）；提交前三项校验、聚焦首个无效控件并提示待处理项数。登录页成功对话框只在根层条件挂载，避免被 `.auth` 的 `z-index: 1` 层叠上下文压住。
- **账户入口与退出**：顶栏账户按钮未登录点开登录门禁对话框（与 `/login` 同一条真实验证码链路，Portal 到 `body`）；已登录展开账户菜单，焦点管理对齐设计稿 `F.layer`；「外观」打开播放器既有设置抽屉；「我的收藏」显示收藏真源计数；个人中心/收藏页/下载/会员/设备等未实现入口用诚实占位 toast，计数与会员徽标显示 `—` / `未开通`，不伪造数值。退出登录弹 `alertdialog` 二次确认，确认后调 `authStore.logout()` 清本机会话（后端暂无注销端点），本机队列/收藏/偏好保留并 toast「已退出登录」；会话过期另由根布局弹一次性提示，游客撞 401 不误报。
- **模态打开时全局快捷键让位**：登录门禁/设置抽屉等带 `data-modal-layer="true"` 的对话框打开时，播放器页全局 Space/q/t/Esc 不穿透；Esc 只关闭当前对话框并归还焦点，关闭后快捷键恢复。
- **播放队列状态与同步**：设计稿只有本地队列；Web 端在 `QueueView` 队列标题行补充同步状态条（拉取中 / 保存中 / 已同步 / 离线 / 限流 / 失败 + 可重试阶段的「重试」按钮），状态文案集中在 `lib/queueSyncLabel.ts`，失败说明走 `failureNotice` 同会话按类去重；这是为暴露真实同步状态而加的补充 UI，不改动设计稿队列行的既有交互。
- **歌单管理与同步**：设计稿补齐 `#plSync` 同步状态条、`#dlgPlManage` 管理对话框、`#dlgAddPl` 加入歌单对话框与行菜单 `data-row="addpl"`（设计稿只改内存名册、状态条登录后固定演示 `synced`）；Web 端按 `design/README.md`「歌单（音乐库 · 我的歌单）」落地真实交互与 `store/playlistSync.ts` 同步，状态文案集中在 `lib/playlistSyncLabel.ts`，失败说明走 `failureNotice` 的 `playlist:<kind>` 去重，401/403 停表时保留本机歌单且不显示状态条；管理与加入对话框 Portal 到 `body` 并带 `data-modal-layer="true"`，与全局快捷键让位规则一致。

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
- **曲目行动作改为直接按钮**：设计稿桌面行用「更多操作」浮层承载 8 项（加入播放队列 / 下一首播 / 收藏 / 添加到歌单 / 下载到本地 / 查看歌词 / 复制链接 / 举报），其中多数是占位或未接入；Web 音乐库「全部曲目」与「收藏曲目」行在 `.row__side` 直接给出「收藏」「加入队列」与「加入歌单」三枚 `icon-btn--sm`（`Row.tsx` 的 `onToggleLike` / `onQueue` / `onAddToPlaylist`，加入歌单为 `aria-label="加入歌单 {曲名}"`，对应设计稿行菜单的「添加到歌单」），不放其余占位菜单项；播放队列行显示拖拽抓手（`.row__grip`）与移除按钮（`Row.tsx` 的 `onReorder` / `onRemove`），不展示占位菜单项。
- **播放头圆点贴线**：`waveLineYAt` 原先取「最近的采样点」，而符号交替使相邻两点分居上下两侧，实测 `#waveHead` 的 cy 离线 5–17 单位（视觉上是圆点飘在波浪线上下）。现与 `buildWaveLinePath` 共用同一组采样点（内部 `linePoints`）和同一份 Catmull-Rom 控制点：按目标 `x = ratio * 1000` 定位所属贝塞尔段，段内 x 单调，二分 24 次反解 `x(t) = targetX` 后取 `y(t)`，坐标再按路径 `toFixed(1)` 的同精度量化，故解析值与 `d` 画出的曲线严格重合（无需 `getPointAtLength`，jsdom 可测）。`ratio` 越界与 `NaN` 一律 clamp 到端点，采样点不足 2 个（宽度非有限）退回中轴 50 不抛错；`#waveHead` 的 cx 与 `#waveHeadBar` 竖线不变。契约由 `wave.test.ts`（按 `d` 字符串还原贝塞尔做独立比对）与 `PlayerPage.test.tsx`（DOM 上 cy 落在曲线纵向带内）双重锁定。
- **音浪竖条的律动改为吃真实分带频谱（相对设计稿与早期实现的有意修正）**：设计稿 `.wave__bar` 跑 `@keyframes bar-live`（`scaleY(.82)→(1.1)`）并给每条随机周期 `--wd` 与负延迟 `--wdl`，制造「实时音浪」观感但与音频无关；Web 早期把 keyframes 换成电平驱动后仍只喂一路 `--lvl-rms`（另加 `.wave__bar:nth-child(3n)/(4n+1)` 两条分档），而响度归一化的成品里时域 RMS 近乎常数——两者叠加的结果是「几乎不动」。
  现在的驱动是两路真实信号：`audioEngine.readSpectrum()` 把 FFT 按 30 Hz–9 kHz **对数**分成 12 档（`bandEdgesHz`；每档乘 `(f/1k)^0.25` 斜率补偿把低频档从 `getByteFrequencyData` 的饱和区拉出来），`useAudioLevels` 每帧写进 `--lvl-b0…b11`，`.wave__bar` 按位置各吃一档（左→右＝低频→高频，于是底鼓踩在左半排、镲片亮在右半排）并带自己的静态增益 `--lv-amp`（0.55–1，取代 nth-child）；另一路是**低频起振脉冲**（前 4 档正向 z 增量的均值除以固定刻度 `PULSE_REF`）按「低频吃满、高频吃四成」叠到各档——绝对能量被响度归一化压成常数之后，「比本档平时响多少」以及它的帧间增量是剩下的那点节奏信息。
  同时把 `analyser.smoothingTimeConstant` 由 0.78 降到 0.6（按 60fps 每帧读一次，旧值权重 0.78 要走 10 帧≈165 ms 才到目标的 90%，底鼓起振会被滤平；0.6 是 5 帧≈85 ms），律动区间由 `.82–1.1` 改成 `.74–1.16`：电平归零（暂停或音频图没接上）停在 `.74`，比设计稿 rest 的 `.82` 矮一档——让出的这一截就是动态，条高真源仍是振幅包络，压太狠整排会塌，`--lv` 打满正好等于播放头圆点的 `1.16`，故整排高不过播放头。第一版只把 raw 分带能量接进这条刻度，真机复测依旧「一秒挪 0.02」——成品母带响度归一化后每档绝对能量近乎常数（低频档 p05/p50/p95 = 0.24/0.27/0.28），这才改成上面的每档自校准。语义未变——条高真源仍是振幅包络（拖到哪儿就是哪儿），分带只决定「谁跟着哪一段音乐起伏」；音频图没接上且没有本地 `envelope.peaks` 时频带是常数，宁可不抖也不造假节奏。**2026-12-30 追加（静止口径）**：上面「条高真源是振幅包络」只在真在出声时成立——本批起暂停 / 停止 / 没有曲目时整排 `height` 一律换 `WAVE_REST_BAR_PCT`（行高的 6%）压平成同一条带，`--lv` / `--lv-amp` 的逐条绑定照旧写着（起播那一刻不必重排），`is-played` / `is-head` 的分色也保留（这一行仍是唯一的进度反馈）；电平那一路仍归 `transform: scaleY`，于是「躺平」改高度、「起伏」改变换，两者不互相顶。竖条走 React 的 `style` 所以暂停那一帧就已落平，波浪线与画布是缓动落平（见「设计迁移说明」的频谱与默认背景两条）。`--wd`/`--wdl` 仍按同种子写入但已无 CSS 消费者，保留只为与旧稿逐条可比。契约由 `wave.test.ts`（分带纯函数）、`audioEngine.test.ts`（`readSpectrum` 分带与斜率补偿）、`useAudioLevels.test.ts`（12 档变量写入 + 「近乎常数的绝对能量也要起伏」的夹具对照 + 样式接线）、`WaveProgress.test.tsx`（DOM 侧逐条绑定）四层锁定；规范板 `ShowcaseWaveDemo` 一并绑同一套档位，避免它退回总电平后与播放器形态不一致。真机读数（Audius 流、手动逐帧泵送 150 帧 / 1.5 s，采样 12 条代表竖条的 `getComputedStyle().transform`）：单帧位移 p50 0.010 / p95 0.037，任一竖条在 250 ms 窗口内的纵向游走 p50 0.074 / p95 0.126，整排同帧跨度约 0.80–1.01（旧实现量级：一秒 0.02）。
- **登录页不移植走查条**：设计稿 `auth.html` 的 `.demo-bar` 状态走查条与固定样本 `000000` 未迁入 `/login`；页脚改为真实口径（不保存密码、仅在本机保存登录令牌），左侧「曲库读数」用 `playerStore.tracks` 真实长度而非设计稿静态 8,240，服务条款/隐私政策保持占位链接（点击给出占位提示 toast）。
- **歌单卡片管理钮的 DOM 结构**：Web 歌单卡片本体是 `<button class="card">`，HTML 不允许按钮嵌套按钮，故外层包 `.pl-card`、管理圆钮 `.card__manage` 作为同级按钮绝对定位到封面右上角（`calc(var(--sp-3) + 8px)` 对齐设计稿在 `.card__art` 内 top/right 8px 的视觉，并随 `.pl-card:hover` 上移 4px）；`aria-label="管理歌单"`、`title="管理歌单 · {歌单名}"`。`Icon.tsx` 按设计稿 sprite 路径补入 `i-plus` / `i-edit`。
- **歌单真实口径补充**：管理对话框摘要显示真实 `自建歌单 · 共 N 首`（不沿用设计稿 mock 名册的示例差异文案）；加入歌单达到单张上限时提示 `《{歌单名}》已满 2000 首`（设计稿未列）；新建/改名上限与错误文案与设计稿一致。
- **专辑墙不再造「未知专辑」假卡**：设计稿的专辑墙每张都对应一张真专辑，而把没有专辑名的曲目按兜底名聚合，会把一批互不相干的歌绑成一张假专辑（实测 `/trending` 回来的 Audius 批次一条专辑名都没有，整批会塌成一张假专辑）。现由 `groupTracksByAlbum()` 直接跳过没有真专辑名的曲目（与后端 `internal/store/library.go` 的 `album <> ''` 同口径），专辑身份取「专辑名 + 歌手」，入库目录登记的卡排在派生卡之前并显示后端 `trackCount`（解析不到曲目时芯片写「入库 N 首」，两侧都无读数才落「入库目录」）。代价是纯入库卡在点击时才回后端补取整张曲目，补取失败按 `《{专辑名}》补取失败 · {原因}` 说一次、库里确实没有曲目说《{专辑名}》里还没有入库曲目，都不改播放状态。
- **入库目录装载状态是行内状态条、不是 toast**：`/catalog/tracks` 与 `/catalog/albums` 各一条腿，各自在原地显示「入库目录加载中… / 入库专辑加载中…」与「…装载失败 · {原因}」＋一枚 `.pl-sync-retry` 重试钮（`LibraryView.tsx` 的 `LegNotice`，`role=status`）。这里刻意不复用 `hooks/failureNotice.ts` 的 toast 通道：一次挂载最多两条腿，弹两次 toast 会盖住刚装载出来的列表，而设计稿给同步状态留的位置就是列表上方那条状态行（同 `.pl-sync` 的形制）。退避仍按服务端 `Retry-After`，闸门窗口内重复挂载不发第二下。

## 真实播放

前几版的「播放」是假的：`usePlayerClock` 每帧把 `dt` 累加进 `store.time`，进度、歌词、音浪都在动，却一声不出。现在**声音、时钟、动画都挂在真实的 `<audio>` 元素上**，累加 `dt` 只作为兜底路径存在。

### 音频从哪来：后端同源取流

```bash
go run ./cmd/api       # 后端端口读 config 的 app.apiport（当前 9000）；前端一律打同源 /api/v1，dev 期由 Vite 代理转过去
```

音源地址由 `store/audioBind.ts` 算出：`lib/api.ts` 的 `streamUrl()` 产出 `/api/v1/tracks/:id/stream?source=`（键用远端身份 `source` + `externalId`），浏览器按响应头 `X-Stream-Mode` 自己决定跟 302 还是吃 200 转发，前端不区分这几种出口；跨域取流要接 WebAudio，所以 `crossOrigin` 由 `bindTrackAudio()` 在 `node.load()` 之前幂等补写。装载次序是契约：`hooks/usePlayerClock.ts` 先按「可能没有本地资产」调 `audioEngine.loadTrack(id)`，紧接着 `store/useCatalogAudio.ts` 把元素补接到远端取流地址——反过来挂会被那句空 src 覆盖，表现就是「有画面没声音」。

早期那 8 条本地合成 mp3 连同生成脚本 `apps/web/scripts/gen-audio.mjs`、产物目录 `apps/web/src/assets/audio/`、生成物模块 `src/data/audio.ts` 与 `src/data/envelopes/` 都已从本仓删除：根与 `apps/web` 的 `package.json` 里都没有 `gen:audio` 脚本了，`.gitignore` 也不再排那个目录。那 8 首曲目现在只在 `src/test/fixtures.ts` 作为单测夹具保留（生产曲库初始 `tracks: []`，只来自后端远端结果）。

`src/lib/audioAssets.ts` 作为**可选**的本地资产读取缝保留：它用 `import.meta.glob` 懒读 `../data/audio.ts` 与 `../data/envelopes/index.ts`（不做静态 import，这样资产模块缺席或写到一半时 `typecheck` / `build` / `test` 都不会挂），而两个 glob 现在都匹配不到文件 ⇒ 桥恒为空表、`audioAssetsAvailable()` 恒为 `false`（该函数目前只有 `audioAssets.test.ts` 断言它，播放器不读）。将来若重新引入本地资产，只要按文件头注给出的 `TRACK_AUDIO` / `audioOf` / `ENVELOPES` / `envelopeOf` 形状接上，播放器侧不用改代码。仍在用的两个接缝各自回落，都不抛错也不卡界面：`audioSrcOf(id)` 查不到 → 引擎标 `unsupported`、时钟退回 `advance(dt)` 的 rAF 模拟（真音源一到就切回 `currentTime`）；`envelopeOf(id)` 查不到 → 拍点叠加退回按 `bpm`（缺省 120）与 rms 推，浏览器没有分析器时电平退回中性占位值。至于波形，它不读这条缝：竖条与波浪线一律来自 `lib/trackBridge.ts` 的 `fallbackWave()`——按曲目 id 确定性生成的 4Hz 占位采样（`remote.waveSource === 'placeholder'`），那不是频谱。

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
- 状态始终写进 DOM 便于自查：`html[data-audio]`（`idle/ready/blocked/suspended/unsupported`）、`html[data-ctx-state]`（`running/suspended/none`）与 `html[data-viz-live]`（`0` / `1` = 频谱画布有没有接管音浪那一行，见「设计迁移说明」）。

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
| `--lvl-rms` | AnalyserNode 时域 RMS；无 analyser 时用 `envelope.peaks` 按 `currentTime` 插值 | `.wave__breath` 呼吸幅度；`.wave__bar` 的 `--lv` 兜底（无档位映射的 DOM，如首帧之前） |
| `--lvl-low` / `--lvl-mid` / `--lvl-high` | FFT 能量均值，频段 20–160 Hz / 160 Hz–2 kHz / 2–8 kHz | `.eq i` 三根均衡器条、`.wave__breath` |
| `--lvl-beat` | `envelope.beats` 的拍点相位（缺 `beats` 用 `bpm` 推算，再缺退化为跟随 rms） | 唱片 `.np__disc` / 转盘脉冲、`.row.is-playing` 当前行脉冲 |
| `--lvl-b0` … `--lvl-b11` | `audioEngine.readSpectrum()` 的 30 Hz–9 kHz 12 档**对数**分带（每档乘 `(f/1k)^0.25` 斜率补偿）；每档再按本档自己的慢速均值/平均偏差做自校准（AGC，`shape × presence`），并叠一路低频起振脉冲（前 4 档正向 z 增量 × 逐档权重） | `.wave__bar` 逐条律动：建条时按位置写内联 `--lv: var(--lvl-bN)`，左右即低频到高频 |

竖条的律动因此是**两路真实信号**：自校准后的分带能量决定「哪一条跟哪一段音乐起伏」，低频起振决定「踩点那一下的弹起」。
响度归一化的成品里时域 RMS 接近常数（这也是早期版本「几乎不动」的原因），节奏信息主要住在频带的相对起伏与
帧间差分里，所以驱动竖条的不再是 RMS 单标量。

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

`el` 为空说明 `#soAudio` 没挂上；`state === 'unsupported'` 说明这一首压根没有可播的 src——远端曲目是同源取流没绑上（`bindTrackAudio()` 给出 `reason: 'no-stream'` / `'no-element'`，或 `useCatalogAudio()` 没排在 `usePlayerClock()` 之后被空 src 盖掉），非远端曲目是那条可选本地资产缝本来就缺席；`ctxState === 'suspended'` 则是要先有一次真实点击。

## 不在范围 / 演示占位

- **无损解码链路**：曲库、封面、歌词、取流已对接后端真源（见「前端数据对接」），但没有 FLAC/APE 硬解码、DRM 与自建转码——远端音质由上游给出，`/search`、`/trending` 不含位深与采样率，界面因此只报「有损 · 未标明」。早期那 8 首「本地演示集」已随 `gen:audio` 生成脚本一起退场，只在 `src/test/fixtures.ts` 留作单测夹具；生产曲库的时长以后端元素 `duration` 为准（拿不到才回落 `track.dur`），波形是按 id 确定的 `fallbackWave()` 占位采样。仅在音源资产缺失或浏览器没有 `AudioContext` 时，播放时钟才回落到 `rAF` 模拟（暂停即停、单帧步长封顶 0.25s、后台返回不跳秒）。
- **搜索页**：桥接层已有 `searchTracks()`，但搜索按钮 / `/` 仅 toast「设计稿未包含搜索页 · 见规范板 Roadmap」——设计稿没给界面，不自己造。
- **下载与分享**：仅 toast 占位（「已开始下载 · FLAC 无损」「链接已复制到剪贴板」），不产生真实下载/剪贴板写入。
- **占位内容**：hero 专辑收藏、歌手/专辑链接仍为占位 toast；「全部 ›」已指向库内「全部曲目」区，不再是占位；封面为演示原创图（后端不下发专辑图，`album` 字段 Audius 不填）。
- **未含**：歌手/专辑详情页、歌词编辑与时间戳校准、均衡器/音效面板、歌单拖拽排序与封面自定义、下载与存储管理、虚拟列表、多语言与字体子集化、桌面端多窗口/系统媒体控制。邮箱验证码登录、账户菜单、退出与会话过期已接真实 API，播放队列与自建歌单在登录后与服务端同步；会员/设备/下载/个人中心等仍为诚实占位，真实 PG/Redis/SMTP 端到端与浏览器人工验收仍需补做。
- **已实现但旧稿为演示的增强**：队列逐条移除、清空、拖动排序、收藏行播放、静音/音量/键盘/波浪线 seek/单曲循环+随机语义修正等（见上节）。
- 响应式与安全区沿用设计稿 CSS 断点（≤1080 / ≤900 / ≤720 / ≤420）与 `100dvh` / `env(safe-area-inset-*)`；仓库内未提交浏览器 E2E 工具，交付前已用真实 Chrome 对生产构建的 `/` 与 `/showcase` 做交互与响应式复核（340–1440 共 14 档宽度 × 竖条/波浪线两种形态零横向溢出、路由跳转/刷新/未知路径重定向、主题与对比度重算、抽屉焦点、波形两种形态 seek、持久化等），窄屏布局重叠、抽屉焦点、全屏歌词横向偏移与 tab 可访问名四处问题即由此发现并修复；歌词居中改动另跑了一轮专项复核（340–1440 共 9 档宽度 × 竖条/波浪线两种形态 + 三种歌词模式 + 切歌后，192 项断言全绿）。

## 测试

- `src/lib/*.test.ts`：音浪散列/路径/包络、律动分带（`bandEdgesHz` 对数对齐、`bandOfIndex` 连续单调且 12 档全有人接、逐条静态增益可重放）、脊线律动（`ridgeGainAt` 档间连续插值所以线形不露 12 段等高台阶、只改高度不改横坐标、没有电平可吃时退回静态地图、顶到上限夹住、游标沿活曲线取 `y` 与静态地图解得开）、单侧脊线形状（贴基线 `y=92` 且峰只向上、切割线下有死区再陡升、平滑中等包络仍读成「平地 + 稀疏圆头峰」）、WCAG 对比度纯函数与离屏探针。
- `src/lib/audioEngine.test.ts`：音频图连接顺序（`source → gain → destination`、gain 旁路进 analyser 且 analyser 不回连）、`createMediaElementSource` 幂等与建图失败退化、ctx 未 running 不接图、`play()` 被拒标 `blocked`、seek 的 ≤10 次/秒节流与元数据前排队、音量/静音以元素为真源、无 `AudioContext` 路径不抛错、`readSpectrum` 的 12 档对数分带（桩谱逐档不等、平坦谱经 `(f/1k)^0.25` 补偿后高频更响、无 analyser 时返回 `false` 且不写缓冲区）。
- `src/lib/audioAssets.test.ts`：阶段 1 生成物契约的读取口径——内联包络、外部 id（对象表/数组表/`envelopeOf` 函数三种形态）、`peaks` 非法（空/过短/非数值）视为不可用、`audio.ts` 缺席或内部 mp3 没生成齐时不抛错、`onTrackAudioReady(id, cb)` 的即时/晚到/一次性回调与退订安全。
- `src/hooks/usePlayerClock.test.tsx`：`currentTime` 直接写进 store（元素不动 store 就不动，证明不是累加 `dt`）、`realDur` 接管 `aria-valuemax` 与「-剩余」、`ended → next(true)` 与单曲循环原地重来、`trackEpoch` 换 src / `seekNonce` 写 currentTime 的节流窗口、autoplay 拒绝后 `playing=false` + `data-audio=blocked` + 一次性 toast、无音源资产时回落 `advance(dt)`、音源晚到后接上真时钟、电平每帧写 `--lvl-*` 而不 `setState`。
- `src/hooks/useAudioLevels.test.ts`：无 AnalyserNode 时用包络插值出 `rms/low/mid/high` 与拍点相位、五个变量的值域与「不碰 store」、冻结态（`fx=off` / `motion=off` / `prefers-reduced-motion`）不影响音频状态、暂停后按衰减系数收敛；频带通道另有 6 例：`bandsFromLevels` 摊档形状、`pumpLevelFrame` 写满 12 档且各档互不相等、谱面抬升当帧就抬高读数（瞬态没被平滑吃掉）与 `pulseWeight` 的两端权重、每档自校准的夹具对照（±9% 的绝对调制下 raw 极差 <0.05 而输出极差 >0.2；退回旧口径只剩 0.028）、暂停时频带与标量一起衰减、样式侧接线锁（`base.css` 给满 12 档初值、`.wave__bar` 吃 `--lv` 且不再有 nth-child 分档）。
- `src/components/WaveProgress.test.tsx`（14 个测试）：竖条律动的 DOM 侧接线锁——每条 `.wave__bar` 的内联 `--lv` 等于 `var(--lvl-bN)` 且 12 档全有人接、`--lv-amp` 落在 0.55–1、换曲重绑（形状与档位随曲目 id 一起换）；静止口径另锁竖条三例（没有曲目时画等高平带、暂停与停止整排压到 `WAVE_REST_BAR_PCT` 且列数不变、播放中途暂停下一批条由渲染直接给静止档）与波浪线三例（暂停把已播层 / 未播层 / 游标一起压回基线、播放途中切暂停是缓动躺平而非一帧砸平、没有曲目时线形仍是平线而非空 svg）；其余六例锁「逐帧重画只动高度」——首帧之前已播层与未播层同源、吃过电平帧之后已播层被重画而未播层不动、活采样点与静态地图同横坐标同点数、游标贴的是真正画出来的那条活线、React 重渲染不把活曲线打回静态地图且圆点按新位置重新贴线、竖条那一路不吃线形重画。
- `src/store/playerStore.test.ts`：默认值、切歌/上一首/循环/随机、时钟推进、队列排序/移除/清空、`reorderQueue` 拖动重排（保持当前曲目身份与进度）、`playTracks` 整张合集替换队列（去重、并真源、`startId`、空操作）、收藏、音量与静音、持久化切片与坏数据水合防御、系统偏好首次读取。
- `src/lib/albumGroups.test.ts`：专辑聚合（本地按首次出现成组、远端按专辑名+歌手、混编与脏条目跳过）与 `buildAlbumCards` 的入库/派生合成——入库卡排前、同身份复用派生组并标 `both`、缺封面时按身份派生色相、`trackCount` 非正数收敛成 null、纯空白专辑名不进列表（本批推翻的旧断言「未知专辑兜底」逐字留在用例注释里）。
- `src/router/router.test.tsx`：Vue Router 风格路由表（name / meta.title / children / redirect）、适配后的 `handle` / index / `<Navigate replace />`、`/`、`/login` 与 `/showcase` 的标题与页面渲染、未知路由重定向到播放器且标题正确。
- `src/pages/PlayerPage.test.tsx`：渲染与播报、主题/抽屉焦点归还/Esc/遮罩、快捷键与滑杆/tab/原生按钮冲突、静音音量一致性、歌词状态与逐字/滚动/居中、队列与收藏行交互、队列当前行 `aria-current`/拖拽/↑↓ 键调位、库/卡片/占位 toast、整张专辑入队与全部曲目行播放/喜欢/加入队列、进度线 seek 与音浪行只剩底色、toast 生命周期、路由跳转；默认背景与空态版式一组 5 例（无曲目与没封面都落回 `default-bg.png`、有 `artworkUrl` 时不替换、空态槽位逐枚读诚实文案、`.np--empty` 已不存在）。
- `src/pages/ShowcasePage.test.tsx`：偏好轴复位、01–09 章节与结构、主题/强调色切换触发对比度表重算、演示音浪 96 根竖条与形态切换、返回原型链接。

数据对接一轮新增：

- `src/lib/api.test.ts`：信封拆解、`ApiError` 的 `code`/`retryAfterMs`、`Retry-After` 的秒数与 HTTP-date 两种形态、取词 404 与 5xx 的可区分性、游客收藏接口的 401 处理；目录 `/catalog/tracks`、`/catalog/albums` 的过滤分页与空响应收敛；歌单 CRUD/曲目接口以及播放队列 GET/PUT/DELETE 的路径、方法、请求体与参数校验。
- `src/store/playerStore.catalog.test.ts`：`loadCatalog` 的在飞去重、成功只落一次、429 才进闸门（「后端没起」不被换算成等待时长）、`Retry-After` 窗口内不再打第二下、换曲身份续接（`resumeId`）、`recoverPosition` 的秒→毫秒口径。
- `src/store/audioBind.test.ts` / `store/useCatalogAudio.ts`：远端取流地址绑定、本地演示曲目不被接管、`crossOrigin` 与 `needsStreamBind` 的竞态处理。
- `src/store/playlistStore.test.ts`：常听/收藏/默认三张系统单派生、用户歌单增删改与封顶、旧 `liked` 一次性播种、独立存档键与版本、游客期零 API。
- `src/lib/favoritesSync.test.ts` / `favoritesGateway.test.ts`：本地优先与登录后的对齐顺序、冲突取舍、429/离线时不丢本地态。
- `src/components/NowView.test.tsx`：`[hidden]` 层叠的盒级回归（作者 display 顶不住 UA 隐藏）、`#npHiRes` 对 16-bit 远端曲目不可见、署名芯片 a/span 分流与脏值退化、`aria-label` 包含可见文本。
- `src/hooks/failureNotice.test.tsx`：去重键（`catalog:<原因>` / `stream:<曲目>:<MediaError.code>`）、秒数只吃真实 `Retry-After`（取流那条不编数字）、成功路径一条都不弹、`resetFailureNotices` 后可再说一遍。
- `src/hooks/useLyrics.test.ts`：取数中 / 确实没词 / 请求失败三态互不冒充、`Retry-After` 退避、签名式依赖（修掉过一版渲染风暴）。
- `src/components/Cover.test.tsx`：坏 URL 后 `<img>` 不在树里（`isConnected === false`）、占位色相与 `hueOf` 同源、黑胶旋转层子序不变、`alt` 语义随占位保留。
- `src/components/RemoteFace.test.tsx`：远端面孔（封面/专辑名/时长）不再折算成本地《万妖图录》，取词在飞时说的是「正在取词」。

登录与队列同步一轮新增/补齐：

- `src/store/authStore.test.ts`：会话水合（无 token 清理残留摘要、带 token 乐观恢复并 `/me` 复核、401/403 过期、离线保留）、打码账号、登录写 token+摘要+收藏对齐、退出/过期不误清游客态、`lastEnded` 一次性语义。
- `src/store/libraryStore.test.ts`：入库目录两半区的装载契约——落库行必须经 `rowToApiTrack` 换算（取流地址由 `externalId` + `source` 拼出，用数字主键会 404）、`limit=200` 取满后端上限、同帧两处调用只发一份请求、ready 复用零请求、`refresh` 才重打；两条腿独立计成败（专辑 500 不带走曲目读数，下一次只补失败那条）、429 按 `Retry-After` 抬退避闸门且 force 可突破、离线读数一个都不掉且下一次挂载能自愈、脏响应收敛成空数组；`albumTracks` 的查询参数（无歌手时不带 `artist=`）、成功结果缓存与同键在飞去重、失败不写缓存下次仍重试；`mergeLibraryTracks` 的入库优先顺序、跨源同键去重（撞键保留入库镜像的元数据）与脏条目跳过。
- `src/store/queueSync.test.ts`：可同步队列投影（仅远端身份、去重、封顶 2000）、签名稳定性、`parseRemoteQueue` 残缺响应拒绝、启动拉取服务端优先/首次上传本地队列与 `pinQueue`、防抖上传与改回基线取消、429 `Retry-After`/离线/逻辑错误分类与重试、401/403 停同步、代际隔离。
- `src/lib/queueSyncLabel.test.ts`：同步各相位文案与 error 空白原因兜底。
- `src/pages/LoginPage.test.tsx`：登录页外观弹层与主题/强调色共用、校验、60s 倒计时、真实发送/登录链路、429 倒计时、401 拒绝态、成功对话框、占位链接、动态曲库读数与可访问性。
- `src/components/OtpInput.test.tsx` / `AccountControl.test.tsx`：6 格验证码输入的自动前进/粘贴/退格/方向键与无障碍；账户入口未登录门禁、已登录菜单焦点循环/占位项/外观抽屉/退出确认与会话清理。
- `src/pages/PlayerAuthSync.test.tsx`：集成验证模态打开时快捷键让位与 Esc 归还焦点、门禁真实登录后带票 GET/PUT 队列并显示「队列已同步」、退出停同步且保留本机队列、同步状态相位流转与失败说明去重、带票挂载 `/me` 401 一次性过期提示、游客撞 401 不误报。
- `src/lib/api.test.ts` / `src/hooks/failureNotice.test.tsx`：补齐认证客户端（发码/登录/`/me`）、`PUT /library/queue` 的 `tracks`+`currentIndex` 路径与本地校验、队列同步失败文案与 `queue:<kind>` 去重。
- 登录/队列同步一轮收口时读数：`npm run test -w @soforge/web` 33 个测试文件 / 618 个测试通过；`npm run typecheck`、`npm run lint`、`npm run build` 均通过。

歌单管理与同步一轮新增/补齐：

- `src/store/playlistSync.test.ts`（27 个测试）：可同步 key 投影与签名、拉取合并规划（服务端优先 / 创建 / 认领 / 墓碑 / 200 张上限）/ 推送（建单、改名、整表替换、删除墓碑、并发与代际隔离）、失败分类重试、401/403 停表。
- `src/lib/playlistSyncLabel.test.ts`（3 个测试）：歌单同步各相位文案与 error 空白原因兜底。
- `src/components/PlaylistDialogs.test.tsx`（5 个测试）：管理对话框（改名校验、调序/移出、缺失 key 保留、清空/删除二次确认与墓碑、Esc 焦点归还、播放行/播放全部先关对话框）、加入歌单（空态、新建校验、重复提示、点选加入）、同步状态条（仅登录后显示、各相位文案与重试钮）。
- `src/pages/PlayerAuthSync.test.tsx`（7 个测试）：新增登录后歌单同步集成用例——带票拉取、失败离线与一次性 toast、点击重试后导入远端歌单并显示已同步；本地新建歌单 POST 建单 + PUT 曲目回落远端绑定并回到已同步。
- `src/hooks/failureNotice.test.tsx`：补歌单同步失败文案与 `playlist:<kind>` 去重键（与队列/曲库互不干扰）。
- 歌单续作收口时读数：`npm run test -w @soforge/web` 36 个测试文件 / 665 个测试通过；`npm run typecheck`、`npm run lint`、`npm run build` 均通过；`go build ./... && go vet ./... && go test ./internal/...` 全通过；`node --check design/scripts/app.js` 通过。

播放状态同步一轮新增/补齐：

- `src/store/queueSync.test.ts`（47 个测试）：新增播放状态投影/离散签名/快照解析、服务端非空快照还原队列与播放状态（含进度夹紧）、旧服务端缺播放字段保留本机状态、空队列快照应用偏好且不覆盖本机进度、本地非默认偏好上传空快照、随机/循环/暂停/音量/静音防抖合并 PUT、seek 进度同步与微小抖动过滤、每 5 秒静默补传进度与暂停/本地曲目/停止静默、静默补传失败重试、flush 进度阈值。
- `src/lib/api.test.ts` / `src/store/playerStore.test.ts` / `src/pages/PlayerAuthSync.test.tsx`：补齐队列播放状态字段的响应归一化与 PUT 透传/本地校验、`hydratePlayback` 还原（时长夹紧、`applyPosition:false`、`seekNonce` 阈值、音量 0 强制静音与非法字段回落）、集成 PUT 载荷带默认播放状态。
- 全量当前读数：`npm run test -w @soforge/web` 36 个测试文件 / 689 个测试通过；`npm run typecheck`、`npm run lint`、`npm run build` 均通过（build 仅有既有 chunk >500 kB 提示）；`go build ./... && go vet ./... && go test ./internal/... -count=1` 全通过。

频谱律动落码与进度线迁移一轮新增/补齐：

- `src/lib/spectrumViz.test.ts`（28 个测试）：把设计稿 viz 内核按纯函数分六组锁住——取色（`rgb()/rgba()` 与 `--wave-idle` 那种 `color(srgb … / a)` 都解得开、分量 0..1 要放大、alpha 是**乘**进来不是覆盖、解不开退回中性灰而不是画成透明、`buildPalette` 每个令牌只解析一次）、几何（播放头档位对齐设计稿实测锚点 10%/50%/90% → 5/29/52、条宽按 CSS flex 分配而非 `pitch − gap`、柱高夹住越界值、胶囊圆角取条宽与柱高之半、条数仍走 `lib/wave` 那根轴 1036px → 162 根、量不到尺寸就不接管、dpr 双帽先听 `maxDpr` 再听像素预算）、AGC 与冷启动（首帧按本档电平播种不等三秒爬升、恒定谱形不产生脉冲、`onsetGate` 挡掉小幅上浮、读不到谱 `advance` 为假）、平滑与暂停回落（向静止包络交叉淡化而非瞬掉、没包络时按 decay 收敛、后台标签页回来的那一帧整帧丢掉、attack > release）、降级阶梯（连续超帧预算才降档、一帧好帧只回冲一个计数不清零、条数减半 → 停画并交出这一行、换曲 reset 清 AGC 与脉冲）、画法（静档一次画 n 根梳齿、已播 / 未播分两趟且播放头那根再画一次、没有进度时整排按已播着色、bloom 只在低频起来时叠且总和不超过 `bloomGain`）。
- `src/components/SpectrumCanvas.test.tsx`（13 个测试）：接管与交还——读到真谱才接管并按行宽与 `--wave-h` 定画布尺寸；没有音频图、拿不到 2d 上下文、关掉炫彩、波浪线形态四种情形分别不接管或把 `data-viz-live` 落回 `0`（关炫彩那条锁的是「画布被 CSS 撤下而接管标志还留着 ⇒ 这一行两头都没有」），卸载写回 0 并退订；减弱动效接管但只画一张静帧且重复帧不再烧画布，没有静止包络时不接管（平地不是「这首歌的波形」），冻结态下 seek 仍要重画静帧（播放头是这一行剩下的进度反馈）；四条接线锁——`.wave__bars` 与画布互斥、宿主不自起 rAF（帧挂在 `subscribeLevels` 上，见「动画吃哪一路电平」）、`main.tsx` 引 `viz.css` 且排在 `player.css` 之后、画布放在静态柱之前以对齐那一排的左边缘。
- `src/components/SeekLine.test.tsx`（11 个测试）：滑杆身份与读数同源（`role` / `tabindex` / `aria-label` / `aria-valu*` 与 `--p` 全吃 store，`--p` 两位小数）、按下即 seek 且 `audioEngine.seek(…, true)` 在按下与抬手各补一次精确写入（绕开 ≤10 次/秒的节流窗口）、拖动连续 seek 而抬手之后的移动只改气泡、气泡指着哪儿读哪儿且指针离开轨道后回到播放头、轨道量不到宽度落 0 不猜位置、没有当前曲目时不接受操作也不报假读数、`←→` 5 秒（`Shift` 30）/ `↑↓` 5 秒 / `Home` `End` 到两端（`End` 留 1 秒余量，与搬过来之前同口径）、按键 `stopPropagation` 之后冒泡到不了 `document`（播放器页的全局快捷键就挂在那儿，于是不会跟着切歌）；三条接线锁——`WaveProgress.tsx` 源码里没有滑杆属性、没有指针与按键处理、没有 `waveTip`，但 `is-played` / `is-head` / `waveClipRect` 必须留下，`<SeekLine />` 挂在歌词预览与 `.np__right-foot` 之间，`player.css` 里那条 `border-top` 换成 1px 的 `var(--line)` 轨道且 `.wave` 不再声明 `cursor` / `touch-action`。
- 四把锁的反向注入（证明断言是活的而非恒真）：删掉 `SeekLine.tsx` 里 `ArrowRight` 分支的 `ev.stopPropagation()`、给 `WaveProgress.tsx` 的根 `div` 加回 `role="slider"`、给 `.np__right-foot` 加回 `border-top: 1px solid var(--line)`、给 `.wave` 加回 `cursor: pointer; touch-action: none` —— 各恰好 1 条红且对照臂仍绿。注入前先 `cp` 出副本，还原后 `md5sum -c` 三个文件全 OK（工作树常脏且并发，不走 `git checkout --`）。
- 真机读数（内置浏览器：`design/index.html` / `design/mobile.html` 走本地静态服务，`apps/web` 走 9001 dev）：1707×1035 下进度线上下各 20px 间隙，按下 25% ⇒ 设计稿 `aria-valuenow` 63 / `#tCur` 1:03、抬手 75% ⇒ 188 / 3:08；Web 侧按下 25% ⇒ `--p` 25.00%、`aria-valuenow` 882、`#tCur` 14:42，且 `<audio>.currentTime` 同值——这条必须分两次取，React 在同一 tick 里还没刷 DOM，同 tick 读会假报「没跳」。`.np__right-foot` 的 `border-top-width` 与 `padding-top` 均为 0px，轨道静止 1px、悬停 / 聚焦 3px；`#wave` 的 `cursor` / `touch-action` 落回 `auto` 且 `role` / `tabindex` 已不在树上，Web 侧整页 `[role=slider]` 只剩 `seekLine` / `volSlider` / `blurSlider`。播放中 `html[data-viz-live]=1`、`.wave__bars` computed `display: none`，画布 backing 1514×69（CSS 1010×46 @ dpr 1.5）上数到 55,035 个不透明像素、1,190 个亮列——画布真在画。机身页未回归：`#mWave` 仍是 `role="slider"` + `cursor: pointer` + `touch-action: none`，按下 60% ⇒ 150、抬手 80% ⇒ 201，气泡同步 3:21。横向溢出只在 340 档出现 `docOx = 3`（把 `#seekLine` 摘掉是同一元素同一读数，与本轮无关；`design/README.md` 已写明 320–341 档不作支持），裁切清单恒定 1 项 `.play-btn.is-playing`（`scrollWidth` 67 > `clientWidth` 61，各宽度都在）。设计稿页 console error / warn 0；Web 页 3 条 error 全是远端资源加载失败（封面 CDN 一条 502 一条超时、`/api/v1/tracks/:id/lyrics` 一条 404），没有页面异常与 React 警告。
- 本轮收口读数：`npm run test -w @soforge/web` 41 个测试文件 / 780 个测试（751 通过、29 失败）——29 条红的名单与本批改动前那次全量运行逐字相同（双向差 0），增量是 3 个新套件 52 例 + `WaveProgress.test.tsx` 3 → 9 + `wave.test.ts` 13 → 20，本批四个套件合计 61 例全绿；`npm run typecheck` rc=0、`npm run lint` rc=0、`node --check design/scripts/app.js` / `viz.js` / `mobile.js` 全通过。

播放器默认背景与音浪静止口径一轮新增/补齐：

- `src/components/WaveProgress.test.tsx`（9 → 14 个测试）：静止竖条三例——「没有曲目时画一条等高平带」（列数照行宽铺满、整排内联高度恒等于 `WAVE_REST_BAR_PCT`、`--lv` 仍占满 `WAVE_BANDS` 档，起播那刻不用重排）、「暂停与停止把竖条压平」（对照臂先确在播态高度集合 > 1，再证静止档列数不变）、「播放中途暂停：下一批条由渲染直接给静止档」（竖条走 React 的 `style`，不等电平帧补刀）。线形三例——「暂停把线压回基线」（已播层与未播层每个采样点到 `WAVE_RIDGE.base` 的距离 < 0.05、`#waveHead` 的 `cy` 同值，继续泵帧两条 `d` 仍相等）、「播放途中切暂停：缓动躺平」（在播峰值 > 4 单位 ⇒ 暂停首帧落在「比上一帧低、比 1 单位高」这一档（`REST_EASE` 0.18），泵满 60 帧后两条 path 的起伏全 < 0.05）、「没有曲目时线形同样是一条平线（不是空 svg）」。旧的「没有曲目时 0 条」按本批口径推翻，理由写在用例注释里。
- `src/lib/spectrumViz.test.ts`（28 → 30 个测试）：把旧的「向静止包络交叉淡化而非瞬掉」换成静止因子三例——暂停后柱高按 `decay` 落回且 `restMix` 缓动满档（在出声时恒 0；1 帧后 `0 < restMix < 1` 且柱高仍 > 播放值的一半；120 帧后柱高 < 0.01 且 `restMix > 0.999`；恢复播放又落回 < 0.001 并重新起峰）；「静止满档画出来是一排等高胶囊」用假上下文的 `roundRect` 实参做对照臂（在播极差 > 4px ⇒ 静止后极差 < 0.05、根数 > 条数（已播 / 未播分柱仍在）、底高 `=== restMinH * 46`）；「冻结静帧只摆『在出声』那一态」（先在暂停态把 `restMix` 推到满档，`poseStill()` 后归零且柱形回到包络 0.8）。
- `src/components/SpectrumCanvas.test.tsx`（13 → 15 个测试）：冻结态按「有没有在出声」分流——减弱动效且没在出声 ⇒ `html[data-viz-live]="0"` 且一帧不画（交还 CSS 静态柱，平带由那一路压；挂着接管标志画平地等于两头各说一套）；动画态暂停 ⇒ 仍接管（`live="1"`、已烧过画布），否则 CSS 柱子会带着另一套高度插进来。
- `src/pages/PlayerPage.test.tsx`（新增 1 个 describe / 5 例）：`.stage__art.is-on` 的 inline 背景图在无曲目与「本地曲目没封面」两条路径都落回 `default-bg.png`，带 `artworkUrl` 的远端曲目仍是真封面；空态槽位逐枚断言（`#npTitle`「没有正在播放的曲目」、`#npIndex` `00 / 00`、`#specCodec`「规格未加载」、`#specRate`「—」、`#npTags`「未加载」、`#npPlays`「未选择曲目」、`#npArtist` / `#npAlbum` 不在树上、歌词预览说没词、三枚动作键在场且 `disabled`、`.wave__bar` > 0 根）；并锁「不再有两套布局」（`.np--empty` 为 `null`，样式表与组件里已无该档名）。
- `design/` 同批镜像：`scripts/app.js` 新增 `DEFAULT_BG` / `WAVE_REST_PCT` / `REST_EASE` / `REST_EPS` / `RIDGE.restAmp`，`ridgePoints` 收 `amp` 形参、`paintWaveRidge` 按 `state.playing` 缓动 `ridgeAmp`、`buildWave` 记 `dataset.h` 并让 `style.height` 走静止档、`setPlaying` 末尾调新加的 `applyWaveRest()`；`scripts/mobile.js` 镜像同一套（`#mWavePath*` / `#mWaveHead` 前缀），机身页每盘都带封面、没有「无封面」分支故不镜像默认背景；`scripts/viz.js` 加 `restMinH` / `restRate` / `h.restE` 并把绘制下限改成随静止因子收（HUD 多一个 `rest` 读数）；`styles/player.css` 给 `.wave__bar` 的 `height` 加 `--d-slow` 缓动（`transform` 仍不锁，否则律动会被拖糊）；`design/README.md` 新增「音浪的静止口径 / 默认背景 / 空态版式」三条，旧的「暂停回落」「暂停定格」验收读数就地标为改动前对照，另登记「静止口径复测（待跑）」。
- 本轮收口读数：`npm run test -w @soforge/web` 41 个测试文件 / 794 个测试（765 通过、29 失败）。29 条红的名单与 HEAD 副本那次全量运行（把提交树 `checkout-index` 到独立目录、按同一份根 `node_modules/.bin/vitest` 跑，得 780 个测试 / 29 失败）逐字相同、双向差 0，分布 8 个文件（`failureNotice` 7 / `PlayerPage` 6 / `PlayerAuthSync` 6 / `playerStore` 5 / `Cover` 2 / `RemoteFace` 1 / `ShowcasePage` 1 / `playerStore.catalog` 1），属既有基线红、非本批引入。本批四个套件按文件单跑：`spectrumViz` 30/30、`SpectrumCanvas` 15/15、`WaveProgress` 14/14、`wave` 20/20 全绿；`PlayerPage.test.tsx` 6 失败 / 24 通过，新增那组用 `-t '默认背景与空态版式'` 单跑得 5 通过 / 25 skipped / 0 失败。`npm run typecheck` rc=0、`npm run lint` rc=0、`npm run build` rc=0（仅既有 chunk >500 kB 提示），产物 `apps/web/dist/assets/default-bg-DP_a8VtU.png` 被 `index-*.js` 引用；`node --check` 过 `design/scripts/app.js` / `mobile.js` / `viz.js`。
- 未完成项（按实登记，不当已交付）：浏览器侧的静止口径复测本轮没跑——即 `design/README.md`「静止口径复测（待跑）」那条（平带 / 平线的实际观感、六主题下的可读性、窄档 `--wave-h: 34px` 时 6% 档是否仍看得见、暂停落回的缓动在真帧率下是否读成「躺平」而非「断了一下」），只落了单测层判据；默认背景 3.70 MB 原图未重编码（本机没有 sharp / ImageMagick / ffmpeg / PIL，装依赖要先问；同目录既有封面 0.19–2.06 MB，量级一致故先按原图入库）。这张原图的既有缩图配方在 `design/README.md` 文件清单（等比 1600×899 JPEG q88 ⇒ 193,908 B，即 `cover-mist.jpg`），真要瘦身按那条走并同步改 Web 侧的 import 与产物名）。
