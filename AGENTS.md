# AGENTS.md

面向编码代理的操作约定。产品说明、接口清单、端口表、设计偏离记录都在 `README.md`；实施进度与上线缺口在
`docs/implementation-status.md`。本文件只写从这两份文档和代码里推不出来的东西：确切命令、仓库特有陷阱、权限边界。

## 项目目标（取舍按这个顺序）

- 终局形态是一款能公开上线的免费音乐播放器：`apps/web` 给用户听歌，`apps/console` 给运营管曲库，Go 后端
  （`cmd/api`）聚合音源。做不做某功能，先看它是否让这条链路更接近可上线，而不是看演示效果。
- **许可优先于功能**：只有条款允许转存的音源（`music.providers.*.ingestible`）能把整段音频写进对象存储。
  iTunes / lrclib / meting 只贡献元数据、歌词或 30 秒试听。接新音源先定条款，再决定 `Ingestible()` 返回什么。
- `design/` 是交互与文案的唯一事实来源。不引入 UI 组件库，样式沿用设计稿 CSS；要改行为，先改 `design/` 再落
  `apps/web`，并把偏离写进 README 的「设计迁移说明」「对旧设计稿脚本的有意修正」「界面收敛」三节之一。
- 宁可曲库如实为空并报一次失败，也不让界面显示「正在播放」却无声、或把远端曲库冒充成本地无损。早期那套
  「本地演示集」兜底已随合成资产一起退场（`App.tsx` 与 `hooks/failureNotice.ts` 都按空态口径写，那 8 首只剩
  `src/test/fixtures.ts` 的单测夹具）。失败要说出来，但同类只说一次（`hooks/failureNotice.ts`）。

## 命令

仓库根执行。本机实测：Node v24、npm 11、Go 1.27.1（`go.mod` 声明 `go 1.27`）。

```bash
npm run dev                    # apps/web @ 9001（= config 的 app.webport）
npm run dev:all                # 并行起 cmd/api + apps/web + apps/console（scripts/dev-all.mjs；任一端退出三端一起停；不代跑 docker / -migrate）
npm run test                   # 委托 -w @soforge/web 的 vitest run（单次，非 watch）
npm run typecheck              # tsc --noEmit，只覆盖 web
npm run lint                   # eslint 9 flat config，只覆盖 web
npm run build                  # tsc --noEmit && vite build → apps/web/dist
```

```bash
# 只改一个文件时按文件跑，别整仓（两条都实测过）
npm run test -w @soforge/web -- src/lib/wave.test.ts -t 'hash01 is deterministic'
go test ./internal/music -run TestSnippetTruncates -count=1
```

后端与依赖：

```bash
docker compose up -d            # soforge-pg / soforge-redis / soforge-rustfs，只绑 127.0.0.1
cp .env.example .env            # 本机凭据注入（.env 已 gitignore）
go run ./cmd/api -migrate       # 首次建表或改模型后加一次
go run ./cmd/api                # 日常：默认不动库
go build ./... && go vet ./... && go test ./internal/...
```

控制台端只有 `dev` / `build` / `lint` / `preview` 四个脚本，没有 `typecheck`，也没有 test 脚本：

```bash
npm run dev -w soforge-console    # 真实包名是 soforge-console（不是 @soforge/admin）
npm run dev:console               # 同上一条，dev:all 的 [console] 腿用的就是它
```

它声明的 `oxlint@^1.98` / `typescript@~7.1` / `vite@^8.4` 都没装过：`node_modules/.bin` 里没有 `oxlint`，根上链的是 web 那套（TS 5.9.3、Vite 7.3.8），lock 里只有 `apps/console` 的 workspace 条目而没有它的依赖。所以 `npm run lint -w soforge-console` 现在必失败，`npm run dev -w soforge-console` 照起（实测 `localhost:9003` 回 200，吃根上的 Vite 7）；补齐要跑 `npm install`，那会重写根 lock——先问。`tsc -b` 在 `apps/console` 里目前用根上的 TS 5.9 过（0 诊断）。

## 陷阱

前端条目里的路径都落在 `apps/web/src/` 下（`store/…`、`hooks/…`、`components/…` 是它的子目录；写成
`src/router/routes.tsx` 时也是同一个地方）。

- **`cmd/migration` 和 `cmd/seed` 是空 `func main() {}` 占位。** schema 的真源是
  `internal/store/models.go` + `Store.Migrate()`（`internal/store/store.go:44`，`User` / `Track` /
  `Favorite` / `Playlist` / `PlaylistTrack` / `Queue` / `QueueItem` 七张表），执行入口是 `go run ./cmd/api -migrate`。
  别去那两个目录加迁移逻辑；改模型后要建表也走 `-migrate`（对真库跑 DDL 先问）。
- **端口只有一个来源**：`config/config.yaml`（本机覆盖 `config/config.local.yaml` 不入库），`cmd/api` 与两个
  Vite 工程读同一份。新增端口加 `app.<name>port` 键，且 **yaml 键名必须与 Go `App` 结构体的 tag 同名**
  （`adminport` ↔ `App.AdminPort`）；键名错配不会报错，字段静默是 0，于是代理指向 0 端口。
- **响应信封按状态码分支，不要只信 `code`**：成功 `{"data":…}`，失败 `{"error","code","details"}`，但
  `codeFor` 没有 502 分支，上游音源故障的 `code` 落在 `internal_error`。
- **Track 有两套键名**：上游形制的 `id` 是远端 ID；落库形制的 `id` 是本地主键，远端 ID 挪到 `externalId`，
  封面变 `artworkUrl`。拼 `/tracks/:id/stream` 必须用 `externalId` + `source`，用落库行的 `id` 会 404。
- **加音源的契约**：实现 `music.Provider`（`Name` / `Search` / `Resolve` / `Ingestible` / `Attribution`），
  按需追加 `IngestVeto`（整站条款之外还有单曲级可撤回授权，见 `internal/music/audius.go` 的 `VetoIngest`）；
  注册点是 `internal/music/service.go` 的 `buildProvider`，还得在 `config.yaml` 的 `music.providers` 补块，
  否则 `/sources` 与搜索都看不见它。
- **读整段音频 body 只能用 `httpJSON.StreamClient()`**。`Client()` 带 `music.egress.timeout_seconds` 的整请求
  超时，套在 proxy 中转或入库下载上会让长曲播到一半断掉；流式客户端的寿命由调用方 context 决定。
- 把上游响应片段写进日志前一律过 `snippet()`（折叠 CRLF 防伪造日志行，按 rune 截断防中文乱码）。
- 收藏与歌单的真源是 `store/playlistStore.ts`（独立存档 `soforge-music-playlists-v1`）。`playerStore` 的
  `liked` 字段已退休，只做一次性播种，别再往里写。
- 远端封面一律走 `components/Cover.tsx`（取不到就把 `<img>` 撤出 DOM 换成染色占位，不留破图），失败提示一律走
  `hooks/failureNotice.ts` 去重。不要手写 `<img onerror>`，也不要直接 `toast()`。
- `store/useCatalogAudio.ts` 必须排在 `hooks/usePlayerClock` 之后挂载。同一次 `trackEpoch` 里 effect 按声明顺序
  跑，反过来 src 会被空值覆盖，表现是「有画面没声音」。
- 路由只在 `src/router/routes.tsx` 的 `appRoutes` 加记录（页面静态导入），路径与名字取 `constants.ts` 的
  `ROUTE_PATHS` / `ROUTE_NAMES`，页面标题写 `meta.title`；页面组件不要自己设 `document.title`。
- 测试隔离用 `src/test/utils.tsx` 的 `renderApp(initialPath)`（每次新建 memory router），不要复用浏览器侧的
  `router` 单例。

## 调试路线

- **两个 Vite dev server 只绑 IPv6 回环**：实测 `apps/web` 起在 `[::1]:9001`、`apps/console` 起在 `[::1]:9003`，
  `curl http://127.0.0.1:9001/` 会 connection refused——那是探法错了，不是服务没起。用 `localhost` 或 `[::1]`。
  Go API 相反，监听 `:9000` 全接口（`internal/server/server.go:108`），`127.0.0.1` 打得通。
- API 日志只有 **stdout**：`slog.NewTextHandler(os.Stdout, …)`（`cmd/api/main.go:115`）。`config.yaml` 里的
  `logging.file: logs/soforge_music.log` 没有任何消费者，不会落盘。
- 两个级别开关是**分开的**：slog 只认环境变量 `LOG_LEVEL=DEBUG`；`config.yaml` 的 `logging.level` 只喂 GORM 的
  SQL logger（`internal/store/store.go:20`）。
- 关联：每个响应带 `X-Request-Id`，同值进日志的 `id=` 字段。报障或比对并发请求时给这个值。
- 前端无声问题：控制台读 `window.__soforgeAudio`（`{el, ctx, analyser, state}`）和
  `document.documentElement.dataset` 的 `audio` / `ctxState` 两轴。
- 依赖缺席不等于失败：PG / Redis / RustFS 任一没连上，只有对应接口回 503，搜索与 302 试听照旧；
  看 `/healthz` 的 `deps` 逐项判断，别一上来就改业务代码。

## 边界

需要先问：装或升依赖（改 `package-lock.json` / `go.mod` / `go.sum`）、对真库跑 DDL（`-migrate`）、
`docker compose down -v`、删除远端分支、任何对外发布动作。

永不提交：`.env`、`config/config.local.yaml`（含个人 SMTP 身份与本机端口绑定）、`node_modules`、`dist`。
本地音频资产那条可选缝现在没有产物（`gen:audio` 脚本与 `apps/web/scripts/gen-audio.mjs` 已删除，`.gitignore`
也不再排 `apps/web/src/assets/audio/`）；将来若重新引入合成 mp3，这类几十 MB 的可重放生成物仍按「不入库」处理，
需要时自己把该路径加回 `.gitignore`。

凭据与个人信息只报形制、不报值。日志、文档、测试夹具里不得出现真实 token、口令、个人邮箱、本机绝对路径。
设计稿夹具用 `soforge.dev` 这类虚构域名。

## 提交与推送

- stage 按名点路径，不用 `git add -A` / `git add .`：这个工作树常有多人并行改动，混编文件不提交。
- 历史 append-only：不改写已推送的提交，不 `--force`、不 `commit --amend`。修问题补一个后续提交并点名缺陷。
- 提交前跑改动那一面的门禁（前端 `typecheck`/`lint`/`test`，后端 `build`/`vet`/`test`），把读数写进 message。
- 一条 `git push` 同时落 Gitee 与 GitHub：本地多远程 `all` 挂了两条 `pushurl`，上游是 `all/main`。
  配置配方与 fetch 腿的局限见 README「远程仓库与推送（双仓 `all`）」。
- 本文件的命令或路径失效时，在修代码的同一次改动里更新它；加条目前先问「删掉会不会让代理犯真错」，不会就删。
  产品说明、接口清单、端口表归 README，不要抄到这里。
