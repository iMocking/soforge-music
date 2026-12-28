# SoForge Music · 前后端实施进度与落地缺口评估

盘点时间：2026-12-28。盘点方式：静态清点 + 实机探针 + 测试套件复跑，**所有数字都是本轮现测所得**，不照抄 README 与代码注释；与 README 不一致的地方集中记在第八节。

一句话结论：**仓库现在是一个"设计稿完成度极高、后端工程化扎实、但登录链路没接线、曲库授权靠第三方"的播放器 Demo。作为作品它可以演示，作为产品它还缺一次内容侧的立命根本和一轮工程收口。**

## 一、结论速览

| 能力域 | 设计稿 | Go 后端 | Web 前端 | 前后端联动 | 判定 |
| --- | --- | --- | --- | --- | --- |
| 视觉系统 / 主题 / 无障碍 | ●●● | — | ●●● | ●●● | 完成，六主题 × 六强调色 + WCAG 实测有测试锁定 |
| 播放器交互（传输 / 队列 / 歌词 / 音浪） | ●●● | — | ●●● | ●●○ | 完成，且修正了旧稿若干假实现 |
| 真实音频输出 | ○ | — | ●●○ | ●●○ | 真 `<audio>` + 真 WebAudio 图；但出厂素材是本地合成的 96 kbps mp3 |
| 曲库来源 | ○ | ●●○ | ●●○ | ●●○ | 五家 provider 全实现，默认只开 Audius + iTunes；内容本身是第三方 UGC / 30 秒试听 |
| 账号体系 | ●●● | ●●○ | ●○○ | **●○○** | 后端邮箱验证码全链路实测可通；设计稿本轮新增 `design/auth.html`（密码/短信/扫码/注册/找回密码）；**React 侧没有任何登录入口，拿不到 token** |
| 收藏 / 歌单 | ●●○ | ●●○ | ●●● | ●●○ | 前端本地优先已完备；后端只有 favorites，**没有歌单表** |
| 内容组织页（搜索 / 歌手 / 专辑 / 发现） | ●●○ | ●○○ | ○○○ | ○○○ | 后端有 `/search`，前端桥接函数无调用者；页面不存在 |
| 移动端 | ●●● | — | ○○○ | — | `design/mobile.html` + 1,027 行机身逻辑已设计完，代码零实现，端口槽位空着 |
| 桌面端 | ○ | — | ○○○ | — | 无 Electron/Tauri，根脚本指向不存在的 `@soforge/desktop` |
| 工程交付（版本控制 / CI / 部署物 / 迁移） | — | ●○○ | ●○○ | ●○○ | 版本控制本轮已补（双远端首提交）；仍无 CI、无应用 Dockerfile，`cmd/migration` 与 `cmd/seed` 是空壳 |
| 可观测 / 运维 | — | ●●○ | ○○○ | — | slog 结构化日志 + request-id 已有；无 metrics、tracing、告警、备份方案 |

进度百分比如果只按"仓库里写的代码能不能跑起来给人听一首歌"算，大约是 **85%**；如果按"能不能公开上线给真实用户用一个音乐软件"算，大约是 **35%**。差距几乎全部集中在下面第六节。

## 二、盘点口径（可复算）

```bash
# 规模（本轮读数）
find . -name '*.go' -not -path './node_modules/*' | wc -l          # 32 个文件
find . -name '*.go' -not -path './node_modules/*' | xargs wc -l    # 7,353 行
find apps/web/src -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' \) | xargs wc -l  # 25,115 行
find design -type f \( -name '*.html' -o -name '*.js' -o -name '*.css' -o -name '*.md' \) | xargs wc -l  # 9,732 行（12:27 快照，该目录仍在被写入）

# 门禁
go build ./... && go vet ./...      # 均 exit 0
go test ./...                       # 全部 ok（internal/store 无测试文件）
npm run typecheck -w @soforge/web   # exit 0，0 条诊断
npm run lint -w @soforge/web        # exit 0，0 problems
npm run test -w @soforge/web        # Test Files 25 passed / Tests 489 passed / 19.73s
```

接口侧的实机探针见第九节。依赖栈（`soforge-pg` / `soforge-redis` / `soforge-rustfs`）本轮是**真实起着的**（`docker ps` 三个容器均 Up 11 hours / healthy），所以后端读数是现网读数而不是推断。

> **`design/` 在盘点期间被并行写入，本节的行数只属于快照时刻**。首轮普查（约 11:25）读数是 5,479 行；随后连续有改动——新增 `auth.html` 439 行、`styles/auth.css` 251、`scripts/auth.js` 534、`scripts/forms.js` 231，`scripts/app.js` 从 848 涨到 1,925，`styles/mobile.css` 从 450 涨到 699，12:27 现测 **9,732 行**。`apps/` 与 `internal/` 在此期间未变，所以第四、五节关于前端接线与后端接口的结论不受影响；涉及设计稿的行数与"登录界面是否已有设计"的表述已按现态改写。要把设计稿面纳入验收时，需要重取一次读数。

## 三、后端实施情况（Go，7,353 行 / 32 文件）

### 3.1 接口面：17 个端点

注册点集中在 `internal/server/server.go:75-105`，全部经本轮实机验证：

| 端点 | 角色 | 实现 | 本轮实测 |
| --- | --- | --- | --- |
| `GET /healthz` | 公开 | 完成 | 200，`deps` 四项全 true，`providers:["audius","itunes"]` |
| `GET /readyz` | 公开 | 完成 | 200 `{"status":"ready"}` |
| `POST /api/v1/auth/email-code` | 公开 | 完成 | 200 `{sent:true,expiresInSeconds:300}`；60 秒重发锁生效（第二次打回 429 + `retryAfterSeconds:60`） |
| `POST /api/v1/auth/login` | 公开 | 完成 | 200，返回 256 字符 HS256 token，首次登录隐式建号 |
| `GET /api/v1/sources` | 公开 | 完成 | 200，egress/lyrics/providers 齐 |
| `GET /api/v1/search` | 游客 | 完成 | 200，Audius 真结果（含 artwork / license / detailUrl） |
| `GET /api/v1/trending` | 游客 | 完成 | 200，真热榜；**数据质量问题见 3.4** |
| `GET /api/v1/tracks/:id/lyrics` | 游客 | 完成 | 200，lrclib 真返回 `syncedLyrics`（Adele《Hello》整条 LRC） |
| `GET /api/v1/tracks/:id/stream` | 游客 | 完成 | 302 → `api.audius.co/v1/tracks/:id/stream`，`X-Stream-Mode: redirect` |
| `GET /api/v1/me` | listener+ | 完成 | 200，`{favorites, user}`（README 写的是"data = 用户行"，见第八节） |
| `GET /api/v1/stats` | listener+ | 完成 | 200，counts / providers / egress |
| `GET/POST/DELETE /api/v1/library/favorites` | listener+ | 完成 | POST 201 → 落库形制（本地 `id` + `externalId`）；GET 可查；DELETE 可删 |
| `POST /api/v1/admin/ingest` | admin | 实现完整 | 无凭据实测 401；**对象落地成功路径未跑**（需 admin 凭据） |
| `GET /api/v1/admin/tracks` | admin | 实现完整 | **listener token 实测 403 `forbidden`**（角色边界生效的直接证据） |
| `POST /api/v1/admin/users/:userId/role` | admin | 完成 | 未实测（需要第二个 admin） |

响应信封、`code` 映射、`X-Request-Id`、CORS 白名单、三桶限流都与 README 描述一致。**未实测**的只有 admin 三个端点的成功路径（缺 admin 凭据）与 `/admin/ingest` 的对象落地。

### 3.2 账号与鉴权：后端够用，但只是"能登录"

真实的部分：`internal/auth/mailer.go` 是手写 SMTP 客户端（隐式 TLS + STARTTLS + `MinVersion: TLS12`），不是占位；验证码、重发锁、当日配额、尝试次数烧尽在 Redis（`internal/cache/redis.go:31-82`）。当前这台机器因为 `.env` 里 SMTP 留空，走的是 `LogMailer`，验证码进本机日志——这也是本轮能拿到真码的原因。

缺的部分，按上线严重程度排：

1. **没有登出、没有刷新、没有吊销。** token 是纯无状态 HS256，claims 里只有 `{uid,email,role}`，无 `jti`、无黑名单、无服务端会话。改角色或封号后旧 token 在有效期内（默认 3600 秒）照用；用户点"退出"无法真正失效凭据。
2. **单密钥、无轮换。** `security.jwt_secret` 一把定生死，泄露即全量伪造，且没有双密钥过渡机制。
3. **`?token=` 也认**（`internal/server/middleware.go:112-115`）。这是为 `<audio>` / `<img>` 标签留的口子，但它会把凭据写进访问日志与浏览器历史。日志里已经有 `id/method/path/status/ms/ip/ua`，一旦带 token 的 URL 被记录，凭据就进日志了。
4. **限流失败即放行。** Redis 不在或配额 ≤ 0 时是"跳过计数"而不是"拒绝请求"（`helpers.go:64`）。开发期友好，生产期意味着 Redis 故障 = 无限流。
5. 没有跨 IP 的账号锁定，注册/登录也没有人机校验。

### 3.3 数据模型：只有 3 张表

`internal/store/models.go` 全文 66 行，就三个模型：

- `User`（7 字段）
- `Track`（19 字段，`Source + ExternalID` 联合唯一，含 `ObjectKey / IngestedAt / PlayCount`）
- `Favorite`（3 字段，`UserID + TrackID` 联合唯一）

这意味着：**曲库是"外部源的本地镜像"，不是"自有曲库"**。没有 `Playlist` / `PlaylistTrack`、没有 `PlayHistory`、没有 `Album` / `Artist` 实体（只是 `Track` 上的两个字符串列）、没有用户设置、没有歌词表、没有下载任务表。前端 `playlistStore` 的"常听 / 收藏 / 默认"三张系统单和自建歌单全部只在浏览器 `localStorage`（键 `soforge-music-playlists-v1`），换设备即丢。

另外 `cmd/migration/main.go` 与 `cmd/seed/main.go` 各 3 行、内容为 `func main() {}`——**是空壳**。真实建表走 `go run ./cmd/api -migrate` 的 GORM `AutoMigrate`，没有版本化迁移、没有 down 路径、没有回滚方案。三张表现在能糊过去，加第一张关联表时就会开始疼。

### 3.4 音源适配：五家都实现了，可用的是两家

| Provider | 代码状态 | 默认启用 | 能干什么 | 授权 |
| --- | --- | --- | --- | --- |
| `audius.go`（203 行） | 完整 + 独有 `Trending` | ✅ | 全曲搜索 / 热榜 / 取流 | Open Music License 声明，但**逐曲 license 由艺人定** |
| `itunes.go`（98 行） | 完整 | ✅ | 元数据 + 封面最好，**只有 30 秒试听** | 条款禁止缓存 |
| `lrclib.go`（93 行） | 完整（仅歌词） | ✅ | 同步歌词；`Search`/`Resolve` 显式 `ErrUnsupported` | 开放 |
| `subsonic.go`（167 行） | 完整 | ❌ | 自建 Navidrome 是**质量最高的一档**，填凭据即开 | 自持 |
| `meting.go`（158 行） | 完整 | ❌ | 灰色旁路，永不入库 | 高风险 |

聚合搜索是真并发 + 每源独立超时 + `(artist,title)` 去重 + 单源故障降级成 `ProviderStatus.Error`，工程质量不错。

但要看清现实：**默认启用的两家提供不了"一个音乐软件"的曲库。** Audius 是 UGC 平台，本轮 `/trending` 实测返回里出现 `duration: 3529`（59 分钟）、`3334`（55 分钟）的条目——那是 set / mix，不是歌，后端没有时长合理性过滤，这些会直接进前端的播放队列；iTunes 只能给 30 秒试听片段。而搜索结果里大量条目的 `license` 字段实打实写着 `All rights reserved`。

好消息是入库侧有闸：`Audius.VetoIngest`（`audius.go:116-133`）会拒掉 ARR 曲目，`Service.CanIngest`（`service.go:320`）再过"源条款 / 逐曲许可 / 只有试听"三条。坏消息是**取流侧（302 直连上游）不受任何许可判定约束**，播什么完全取决于上游给什么。

### 3.5 对象存储、缓存、RBAC

- **RustFS**：`PutStream / PresignedGet / ObjectKey / EnsureBucket` 四个方法有生产调用者；`Exists`、`GetStream`、`Delete` 目前是死代码（只被测试触达）。取流走"自家桶 → 预签名 302"，带宽不落应用进程，这个选型是对的。**封面没有入库**，仍是直接引用第三方 CDN 地址——本轮前端侧已出现过头图 `ERR_CONNECTION_REFUSED`。
- **Redis**：真进了热路径（验证码 / 限流 / 搜索缓存 TTL 600s / 歌词缓存），不是"配了但没用"。注意 `/trending` 不缓存，`/tracks/:id/lyrics` 不参与限流。
- **Casbin RBAC**：模型写在内存字符串里，`policies` 10 条（游客 4 + listener 5 + admin 1）+ `roleInheritance` 2 条，硬编码于 `rbac.go:35-55`，启动自检断言"admin 能搜、游客不能写收藏"。角色边界只判一次，401（无凭据）与 403（角色不够）分得清——listener 打 admin 路由实测回 `403 forbidden`。刻意的简单，够用。

### 3.6 后端测试

82 个测试函数 / 7 个文件：`auth` 14、`cache` 8、`config` 9、`music` 28、`rbac` 3、`server` 12、`storage` 8，本轮 `go test ./...` 全绿。

用件是纯 Go 的：`glebarez/sqlite` 内存库、`miniredis`、`httptest` 桩 S3（连 AWS chunked encoding 都解了）、每源 `httptest` 上游。`server_test.go` 是 897 行的真端到端（登录流程、RBAC 矩阵、vault/redirect/proxy 三态取流、Range 透传、入库许可闸、限流、CORS、无依赖降级、播放量不重复计）。

覆盖缺口要说清楚：

- **`internal/store` 没有测试文件。** `UpsertTrack`、`ListFavorites` 的 JOIN、`Stats` 只是被 `server`/`auth` 的测试间接穿过，SQL 语义本身（尤其 Postgres 方言差异）没被断过。
- 全部用**内存假件**，意味着"连真 PG / 真 Redis / 真 RustFS 跑得通"这件事没有自动化证据——本轮我手工补了一部分（见第九节），但它不是回归防护。
- `cmd/api` 的装配（`main.go` 172 行，含依赖缺席时的降级决策）无测试。

## 四、前端实施情况（`@soforge/web`，25,115 行）

行数构成：**生产 13,476 / 测试 9,981 / CSS 1,658**。测试占比 40%，这个数字本身说明投入方向。

### 4.1 路由与页面：只有两条

`src/router/routes.tsx:12-38` 声明了 `''` → `PlayerPage`、`showcase` → `ShowcasePage`、`*` → 重定向。`ROUTE_PATHS` 只有 `{player, showcase}`（`src/router/constants.ts:6-9`）。

"正在播放 / 歌词 / 队列 / 音乐库"是页面内的 tab 视图（`ViewId`，`src/data/themes.ts:7`），**不是路由**。所以：没有可分享的深链、浏览器前进后退不参与、首屏之后的一切都无法直达。搜索、歌手页、专辑页、发现页、登录页、个人中心页——**这些路由根本不存在**。

### 4.2 组件完成度

真正做完的：`Stage`（四层背景 + A/B 交叉淡入）、`Dock`（完整传输条 + 队列/库视图迷你条）、`NowView`、`LyricsView`（逐字/逐行/静态三模式 + 远端取词）、`QueueView`（逐条移除 / 清空 / 按音质排序都是真实现）、`TopBar`（tablist + 方向键漫游）、`SettingsSheet`（八条偏好轴 + 快捷键表）、`VinylDisc`、`Cover`（远端图取不到即撤出 DOM 换色相占位，不留破图）、`WaveProgress`（双形态 + 真 seek + ResizeObserver）、`RangeSlider`（ARIA slider）、`Toasts`、规范板两件套。

占位的地方全部是"点了弹 toast"，且 toast 文案诚实：`歌手页为设计稿占位内容`、`专辑页为设计稿占位内容`、`专辑收藏为设计稿占位内容`、`全部曲目页为设计稿占位内容`、`设计稿未包含搜索页 · 见规范板 Roadmap`。下载与分享按钮同样是 toast，不产生真实下载、不写剪贴板。

### 4.3 数据来源矩阵（Demo vs 真源，这一节是判定的核心）

| 界面元素 | 来源 | 判定 |
| --- | --- | --- |
| 曲目列表 / 队列 / 正在播放 | 挂载时 `loadCatalog()` → `GET /trending`（Audius）；失败回落 8 首本地演示集 | **真源，有回落**；回落时界面明说"当前是本地演示集" |
| 音频字节 | 远端走后端同源 `/tracks/:id/stream`；本地 8 首走 `npm run gen:audio` 合成物 | 真流，但远端只有 Audius 的 UGC 全曲 / iTunes 的 30 秒 |
| 封面 | 远端 `artwork`（第三方 CDN）；失败换色相占位 | 真源，**未转存自家桶** |
| 歌词 | 本地曲目用 89 行内置带时间戳文本；远端打 `/tracks/:id/lyrics` → lrclib | 真源，三态（取数中 / 确实没词 / 请求失败）区分清楚 |
| 专辑卡墙 | `ALBUMS` 硬编码 4 条 + 5 张打包图 | **纯演示**；后端根本没有专辑端点 |
| 播放量读数 | 本地夹具里的 `1,204万` | **纯演示**；远端桥接层给 `—` |
| 音质徽标 | 本地夹具写 `24bit / 96kHz` | **假的**。远端曲目因上游不给位深采样率，被保守钉成 16 bit 且不亮 Hi-Res；本地那枚芯片是合成 mp3 的装饰文案 |
| 用户歌单 | `playlistStore` → `localStorage` | 真功能，但**只在本机** |
| 收藏（服务端） | `favoritesGateway` + `favoritesSync` | 代码完备、测试完备、**实际永不触发**（见第五节） |

`src/data/music.ts` 是 8 首虚构曲目（《云海尽处》《长街灯雨》…），`PLAYLISTS` 那 4 条已经是死代码。这套夹具作为设计稿载体是合格的，作为产品数据不是。

### 4.4 音频链路：真的，但内容不是

`audioEngine.ts`（656 行）是货真价实的 WebAudio 图：`MediaElementSource → gain → destination`，`AnalyserNode` 旁路只做测量不回连；`usePlayerClock` 把 `audio.currentTime` 直写 store，只在引擎报 `unsupported` 时才退回 `advance(dt)` 兜底；`useAudioLevels` 优先吃真 FFT。README 里那句"前几版的播放是假的"确实已经被改掉，本轮代码读数以 `currentTime` 为真源为证。

出厂素材是 `apps/web/scripts/gen-audio.mjs` 用振荡器 + ADSR + 噪声 + 混响**本地合成**的 8 条 mp3（现测合计 22,830,336 B ≈ 21.8 MiB；脚本头注写明 96 kbps CBR、lamejs 在该码率会把容器采样率降到 32 kHz）。所以："高保真 / Hi-Res 音乐播放器"这个产品定位，目前在音频字节层面是没有兑现的——**没有无损解码链路（FLAC/APE）、没有 gapless、没有交叉淡入、没有播放倍速、没有真实均衡器面板（界面上那几根"均衡器条"是动画装饰）、没有 `navigator.mediaSession`（所以系统媒体键、锁屏控件、耳机线控全无）**。以上都是本轮 grep 现测零命中。

### 4.5 主题、无障碍、持久化

六主题（obsidian/abyss/ember/verdant/plasma/linen）× 六强调色，切换真落 `html[data-*]` 轴并持久化；`prefers-color-scheme: light` 首访映射到 linen。无障碍做得比大多数同类项目认真：skip-link、`aria-live` 播报、`role=tab/switch/radio/slider` 齐备、`prefers-reduced-motion` 与手动"减少动画"双通道、离屏探针 span 读 computed style 实时算 WCAG 对比度并锁 ≥ 4.5:1。

持久化 `persist` 已到 version 2 带 `migrate`，水合有防御回退。

### 4.6 前端测试（本轮复跑）

25 个测试文件、**489 个测试全绿**，typecheck 与 lint 各 0 诊断。密度最高的几块是 `trackBridge`(61)、`favoritesSync`(47)、`playlistStore`(54)、`api`(27)、`playerStore`(28+25)。

**这里有一个必须点名的反差**：489 个测试里有相当一部分在测"登录后的收藏对齐""401 时清 token 重试""游客期一个请求都不发"——而生产代码里没有任何地方能把 token 放进去。测试覆盖了一条真机上永远走不到的路径。

### 4.7 另外三个"端"：console 已落地，移动端与 PWA 仍无

- `apps/console`：**2026-12-28 由 `design/console/` 整份移植成 React 实现**（此前是原封不动的 `npm create vite` 模板）。`src/` 35 个文件：32 个 `.ts`/`.tsx` 共 4157 行、三份样式层副本 1748 行（`tokens` 383 / `base` 758 / `console` 607，只往末尾追加两处）。八个视图（总览 / 入库 / 曲库 / 音源 / 用户与角色 / 请求诊断 / 能力缺口 / 外观与连接）、抽屉与三个对话框、hash 路由、外部 store、自写焦点环——全部零新增依赖。实连模式自动消费的只有 `/healthz`、`/readyz`、`/api/v1/stats`（设了令牌时多读一条 `/api/v1/sources`），三条 admin 端点要在「请求诊断」里手动发；默认演示模式一条请求都不发，没有端点的动作是 `aria-disabled` + 缺口编号 + 说明提示，不做假成功。仍**没有测试脚本**，类型检查随 `tsc -b`；dev server 实测只绑 `[::1]:9003`。偏离清单见 `apps/console/README.md` 与根 README「对旧设计稿脚本的有意修正」。
- 移动端：根 `package.json` 的 `dev:desktop` / `dev:admin` 指向 `@soforge/desktop` / `@soforge/admin` 两个不存在的 workspace；`config` 里 `mobileport: 9002` / `desktopport: 9004` 是无人监听的空槽位。`apps/` 下只有 `console` 和 `web`。
- PWA：无 `public/`、无 manifest、无 service worker，生产构建是纯静态 SPA（部署需自己配 SPA 回退）。无 i18n，文案硬编码 zh-CN。

## 五、前后端联动实况

| 后端能力 | 前端是否消费 | 后果 |
| --- | --- | --- |
| `GET /trending` | ✅ `loadCatalog()` | 唯一真正的"曲库来源" |
| `GET /tracks/:id/stream` | ✅ `store/audioBind.ts` | 真取流可播 |
| `GET /tracks/:id/lyrics` | ✅ `hooks/useLyrics.ts` | 真同步歌词 |
| `GET/POST/DELETE /library/favorites` | ⚠️ 代码接通，**运行时永不触发** | 见下 |
| `POST /auth/email-code`、`POST /auth/login` | ❌ 全仓零引用 | **没有登录 UI** |
| `GET /search`（桥接函数 `searchTracks` 已存在） | ❌ 只有 api.test 自己调用 | 搜索按钮只弹 toast |
| `GET /sources` | ❌ | 前端无法告知用户音源与条款 |
| `GET /me`、`GET /stats` | ❌ | 无账号态展示 |
| `POST /admin/ingest`、`GET /admin/tracks`、`POST /admin/users/:id/role` | `apps/console` 存在（八视图 + 端点真值表），但三条都是 ❌ 自动接线：只有「请求诊断」探针在实连模式下手动发；入库面板的「入库这一条」两种模式都是本地模拟（稿子行为） | 后台界面不再缺位，写路径仍未接通——`GET /admin/tracks` 返回真列表，但曲库表的「重读」发的是三条只读端点，标题与实发不一致这件事已写进 console 的偏离表 |

**最关键的一条，值得单独说**：`src/lib/api.ts:69` 导出的 `setToken()` 在生产代码里没有任何调用者——本轮 grep 全量确认，只有 `.test.ts` 文件在调它，以及 `api.ts:79` 的 `clearToken()` 内部调了一次空串。也就是说，用户在这个 Web 界面上**没有任何办法登录**，`localStorage['soforge.token']` 永远是空的，`authStateOf()` 永远报未登录，于是收藏云同步的状态机永远停在 `local-only`。后端那套邮箱验证码 + Casbin + favorites 落库是我本轮实测通过的（真拿到 256 字符 token、真 POST 出一条收藏），但前端没有把那扇门推开。

README 在 336 行的表述是"真实登录链路未做端到端验收"——这是保守说法。更准确的现状是：**端到端缺的不是验收，是前端的登录入口本身。**

## 六、距离"可落地的音乐软件"还缺哪些部分

按"不做就上不了线 / 上线后立刻要补 / 体验完善"三档排。每项给"缺什么、为什么卡、动哪里"。

### 6.1 P0-A 内容来源与授权——最硬的那道坎

现在的曲库是"别人家 API 的代理壳"。一个可公开运营的音乐软件必须有**自己能决定生死的内容供给**，现在没有。可选路径按可行性：

1. **接自建 Subsonic/Navidrome（推荐先做，代码已就绪）**：`subsonic.go` 167 行完整实现、`ingestible: true`，只差 `config.yaml` 里填 `enabled/base_url/username/password`。这条路解决"曲库是我自己的、音质可以是 FLAC、不依赖第三方条款"。改动面：配置 + 一轮真机联调 + 前端音源标识。
2. **谈下一档授权（长线圈）**：国内要落地基本绕不开三大/四大厂或聚合方的版权合作；这是商务周期而不是工程量，但它是"能不能公开"的先决条件。
3. **UGC / 独立音乐人直签**：把 Audius 换成"我们自己招募的创作者 + 明确授权书 + 可撤回"，配合已有的 `VetoIngest` 许可闸。
4. **本地文件播放**：音乐软件的基本盘。目前完全缺失（无文件选择、无元数据解析、无封面/歌词本地读取）。改动面：前端 File System Access + 后端上传端点 + `Track` 加 owner 维度。

同时必须补的：**取流侧的许可判定**。现在 ARR 曲目照样能 302 直连播放。建议把 `CanIngest` 拆成 `CanPlay` / `CanIngest` 两级，`/stream` 至少对已知 ARR 的条目拒绝或降级为"仅回链上游"。另外给 `/search`、`/trending` 加时长合理性过滤（本轮实测 55 分钟的 set 混在单曲结果里）。

### 6.2 P0-B 账号体系落地（工程量最小、收益最大的一档）

- 前端登录页：邮箱 + 验证码，把 `POST /auth/email-code` 与 `POST /auth/login` 接上，成功后 `setToken()` + 落用户态。**这一条通了，第五节那三个 ❌ 立刻变 ✅，收藏云同步才真正活过来。** 预计是几天量级而不是几周——后端、状态机、冲突合并、退避全都写好了，界面侧本轮也已在 `design/auth.html` 给完（439 行机身 + `styles/auth.css` 251 + `scripts/auth.js` 534 + `scripts/forms.js` 231 的校验与提交态走查），缺的是把它迁进 React。
- **设计稿与后端能力现在有了落差，要先对齐再动工**：`design/auth.html` 的登录方式给了三条 tab（密码 / 短信 / 扫码）并含注册与找回密码，而 `internal/server/server.go:80-81` 只有邮箱验证码一条——没有密码字段（`store/models.go` 的 `User` 无 `Password`）、没有短信通道、没有扫码轮询端点、没有重置流程。机身文案还写着"登录后解锁 24bit / 192kHz 母带下载"，而后端既无下载端点也无无损链路（见 6.4）。要么把设计收敛到"邮箱验证码"一条先落地，要么后端补齐——别按设计稿的字面去实现一个四条认证链。
- 用户可见的登录态：头像/昵称/退出登录/注销账号（注销是个人信息保护要求的）。
- 会话管理：登出即失效（需要 `jti` 黑名单或 Redis 会话）、token 刷新、JWT 密钥轮换（双密钥并存过渡）。
- 干掉 `?token=` 或把它限定到只读流媒体端点并做短期签名（现在是长效 Bearer 直接进 URL）。
- 限流策略改成"生产环境 Redis 不在则拒绝"，而不是放行。

### 6.3 P0-C 领域模型补齐

后端要加的第一批表，按依赖顺序：`playlist` + `playlist_track`（把前端已有的歌单能力抬到服务端，含封面自定义与排序）、`play_history`（常听单派生、个性化与推荐的地基）、`album` / `artist` 实体（现在只是字符串列，专辑页歌手页无从查起）、`lyrics` 缓存表（现在只进 Redis，600 秒后就没了）、`user_setting`（现在偏好只在浏览器）。

配套必须做：**版本化迁移**。把 `cmd/migration` 从 `func main() {}` 换成 golang-migrate 或 goose，`up/down` 成对，CI 里跑一次真 PG 的迁移。否则表一多，"改字段"就从日常变成事故。

### 6.4 P0-D 音频能力对齐"音乐播放器"这个名字

- 无损链路：FLAC 硬解（Web 侧走 WASM 解码或直连浏览器原生 `audio/flac`）、真实位深采样率读数替换现在写死的 `24bit/96kHz` 芯片。
- `navigator.mediaSession`：媒体键、锁屏控件、耳机线控——这是"音乐软件"和"会响的网页"的分界线，现在 grep 零命中。
- gapless / 交叉淡入、播放倍速、真实 EQ 与音效面板（`SettingsSheet` 现在只有外观轴，没有一条声音轴）。
- 睡眠定时（设计稿手机端的队列页已画了这个位置，但自己承认"仅提示，未接计时器"）。
- 后台播放与断网续播：现在没有 service worker，关页面即停。

### 6.5 P1-E 内容组织页面

设计稿给了四视图，但一个音乐软件真正需要的是可浏览的内容结构。缺：搜索页（后端 `/search` 已就绪，只缺界面）、歌手页 / 专辑页（后端连实体表都没有，见 6.3）、发现页 / 今日推荐（`/trending` 是打底数据，没有策展位）、歌单详情页、个人主页（收藏/历史/创建的歌单）。

这些页面之间需要**路由**，而现在是单页四 tab。建议这轮一起补：给每个视图一个真路径（`/now`、`/lyrics`、`/queue`、`/library`、`/search`、`/artist/:name`…），让深链、前进后退、分享成立。

### 6.6 P1-F 移动端——设计已经付过钱了，代码没接

`design/mobile.html` + `scripts/mobile.js`（1,027 行）+ `styles/mobile.css`（450 行）已经把三标签机身、迷你条 ⇄ 全展开面板拖拽手势、竖向 pager、44px 命中区补齐、横屏与短窗口适配、320–430 六档实测全部做完。React 侧一行都没落。这不是"要不要设计"的问题，是"设计已就位、把 1,027 行 IIFE 逻辑迁进同一套 store"的纯执行工作。`config` 的 9002 槽位与 `dev:mobile` 都还没建。

### 6.7 P0-G 工程交付收口（这一节成本最低，且是其他所有项的前置）

1. **版本控制：本轮已收口（此前为 0）。** 这个目录原先不是 git 仓库（`git rev-parse` 直接 fatal），7,353 行 Go + 25,115 行前端 + 9,732 行设计稿零历史、零分支、零回滚能力。现已在 `main` 上 `git init` 并推首提交到 Gitee + GitHub 双远端。跟踪面为 198 个文件 / 约 23.9 MB：`.gitignore` 额外排掉了可经 `npm run gen:audio` 重放的合成音频（`apps/web/src/assets/audio/`，28 MB）与含个人 SMTP 账号身份的本机覆盖配置 `config/config.local.yaml`（凭据按仓库既有政策走 `.env` 注入）。配套更正：`config/config.yaml` 的 `consoleport` 已改名 `adminport`，否则新克隆没有本机覆盖文件时 Go 侧 `App.AdminPort` 与 console 的 `/api` 代理都会指向 0 端口。
2. **CI**。没有任何 `.github/` / `.gitea/` / `.gitlab-ci.yml` / `Jenkinsfile`。门禁现在只有"本地手跑"：`go build && go vet && go test ./...` 加 `npm run typecheck/lint/test`，两条命令就能串起来，且现在都是绿的，接进去立刻有收益。
3. **应用自身的容器化**。`docker-compose.yml` 只起了依赖（PG/Redis/RustFS），**没有 API 的 Dockerfile**，也没有前端构建产物镜像。现在的启动方式是 `go run ./cmd/api`——这台机器上能跑，不代表能部署。补多阶段 Dockerfile（Go 静态二进制 + 前端 `dist` 交给静态服务器或塞进 Go embed）和一份真正的生产 compose/k8s manifest。
4. **TLS 与域名**。`storage.use_ssl: false`、`public_base_url: ""`，全仓没有任何 HTTPS/TLS 终结。生产形态（反代 + 证书）要写进文档并落 compose。
5. **可观测**。有 slog + request-id，但：`logging.file` 在 `config.go` 里被解析、被合并，**却从未被任何代码使用**（日志只走 stdout TextHandler）；级别是 `TextHandler` 而不是 JSON，采集侧不友好。缺 `/metrics`（Prometheus）、缺上游延迟与失败率（音源挂了只能从请求日志看出来）、缺 tracing、缺错误上报（Sentry 类）、缺 `net/http/pprof`。
6. **备份与容量预案**。PG 无备份配方、RustFS 桶无生命周期策略、无恢复演练。音乐库一旦真入库，音频对象就是主要资产。
7. **`cmd/seed` 补实**，或删掉——留一个 `func main() {}` 在仓库里，读代码的人会以为它有内容。
8. **仓库卫生**：`go test ./...` 现在会走进 `node_modules/flatted/golang/`（因为 node_modules 在 module 目录内）。加 `//go:build` 排除没有意义，正确做法是让 Go 工具链不去扫它（`GOFLAGS` 或把 `node_modules` 移出 module 根的影响范围）。
9. **协作规范**：无 `.editorconfig`、无 prettier、无 husky/lint-staged/commitlint——在没有 git 的前提下这些还没意义，`git init` 之后就补。

### 6.8 P0-H 安全与合规

- **凭据**：`.env` 已被 `.gitignore` 正确忽略，`config/config.yaml` 全是 `your_*` 占位并有 `PlaceholderSecrets` 自检，启动时确实打了两条 WARN（本轮日志可见）——这块是干净的。但 `.env` 里的 `SOFORGE_JWT_SECRET` 已经是一个真实生成的随机串躺在磁盘上，注意别随下一个备份/截图外泄。
- **compose 的开发口令 + `RUSTFS_UNSAFE_BYPASS_DISK_CHECK: "true"`**（compose 第 76 行）必须不进生产。
- **CORS**：`security.allow_origins` 在两个配置文件里**都没设**，留空 = 放行所有来源。这是本机开发该有的形态，上线必须收紧。同理 `rate_limit` 三个桶也没在 YAML 里显式写出，现在吃的是代码默认值——默认值即政策，这个要在 config 里可见。
- **合规四件套缺失**：隐私政策与用户协议、个人信息收集清单（邮箱即 PII）、内容侵权投诉通道（DMCA/通知删除）、以及国内运营的 ICP 备案与网络文化经营许可。音乐类 App 还有版署侧的内容要求。
- **署名与回链**：Audius 的 Open Music License 要求"署名 + 回链"，后端已下发 `attribution` / `detailUrl`，前端也真渲染了 `via Audius` 芯片——**这一条是做对的**，值得保留。
- **没有内容审核**：UGC 源直接进搜索与热榜，意味着敏感文本、封面、歌词会无过滤地进界面（歌词也来自 lrclib 众包）。上线前至少要有举报入口 + 关键词兜底 + 管理端下架能力（现在连下架端点都没有）。

### 6.9 P2 运营与增长

会员/付费（`config.yaml:44-48` 有 stripe/paypal 键，但 `Config` 结构体没有对应字段，**这两块配置静默失效**，Go 代码零命中 payment——也就是说这是个从未接线的装饰）、歌词纠错与时间戳校准工具、下载与离线管理、分享卡片、评论/点赞/关注、跨设备同步冲突策略、推荐（依赖 6.3 的 `play_history`）、歌单协作、歌词翻译、多语言与字体子集化、虚拟列表（现在演示集只有 8 条，真曲库上千条时队列/库视图会先崩）、字体真实授权。

## 七、如果要往前推，建议的顺序

1. ~~`git init` + 首提交~~ —— 本轮已完成（Gitee + GitHub 双远端）。剩下的半天量级工作是**把两条门禁接进 CI**：`go build ./... && go vet ./... && go test ./...` 与 `npm run typecheck/lint/test`。现在仓库里没有任何 `.github/` / `.gitea/` 配置，门禁只活在本机手跑。
2. 前端登录页接 `/auth/*`，把 token 灌进 `api.ts`，让收藏同步第一次在真机上跑通（2–4 天，后端与状态机已就绪）。
3. 开 Subsonic/Navidrome 音源 + 加时长过滤 + 取流许可判定（2–3 天，换来"曲库是我自己的、音质可无损、不靠第三方条款"）。
4. `playlist` / `play_history` / `album` / `artist` 建表 + 版本化迁移落地 + `cmd/migration` 从空壳变真（1 周）。
5. 搜索页 + 专辑/歌手页 + 真路由（1–2 周，依赖第 4 步）。
6. `mediaSession` + 无损读数 + EQ 面板（1 周）。
7. 移动端机身迁移（1–2 周，设计稿已付过成本）。
8. Dockerfile + TLS + 备份预案 + metrics（1 周），同期并行推版权与备案这类商务线。

第 2、3 步是"投入产出比最高"的两步：一个让已有的后端能力真正对用户可见，一个让曲库从演示性质变成可自主供给。第 1 步是零风险但不可跳过的前置。

## 八、文档与现状不一致清单（本轮实测更正）

| # | 位置 | 现状说法 | 实测 |
| --- | --- | --- | --- |
| 1 | `README.md:336` | "真实登录链路未做端到端验收" | 缺的不是验收，是前端登录入口——`setToken()` 生产零调用者，`/auth/*` 前端零引用 |
| 2 | `README.md:163` 接口表 | `GET /me` → `data` = 用户行 | 实际是 `{"data":{"favorites":0,"user":{…}}}`，多包了一层并带 favorites 计数 |
| 3 | `ShowcasePage.tsx:762` | 未含"真实 WebAudio 输出（当前为 rAF 时钟模拟）" | 已过期：`audioEngine.ts` 是真 WebAudio 图，时钟以 `audio.currentTime` 为真源 |
| 4 | `config.yaml:7` | 原写 `consoleport: 9003`，而 Go 侧 `App` 只认 `adminport`（`config.go:42`）→ 基础配置里 `AdminPort` 实为 0，靠 `config.local.yaml` 兜住 | **本轮已修**：改名 `adminport`，并用 readPort 复刻脚本现测两条路径（有/无本机覆盖）都得 9003。注意 `App.AdminPort` 在 Go 里除声明与合并外无消费者（grep 仅 `config.go:42,312`），所以此前 0 值没造成运行故障 |
| 5 | `config.yaml:33-38` / `:44-48` | 有 `postgres:` 与 `payment:` 两块 | `Config` 结构体无对应字段（`config.go:19-27`），`yaml.Unmarshal` 非严格 → 静默丢弃 |
| 6 | `config.yaml:42` | `logging.file: logs/soforge_music.log` | 被解析、被合并（`config.go:343`），但无任何代码使用；日志只到 stdout |
| 7 | `config.yaml:116` / `config.local.yaml` | 基础配置 `auth.admin_emails: []` | `config.local.yaml` 把该键整个删了（现测 diff），引导管理员依赖 `.env` 的 `SOFORGE_ADMIN_EMAILS`，而它在 `.env.example` 里是注释态 |
| 8 | 根 `package.json:22-23` | `dev:desktop` / `dev:admin` | 指向 `@soforge/desktop` / `@soforge/admin`，两个 workspace 均不存在；`apps/console` 的真实包名是 `soforge-console` |
| 9 | `README.md` 目录树 | `apps/web/dist/` 列在树里 | `dist/` 属构建产物且被 `.gitignore` 忽略，不该出现在结构说明中（当前本机确实存在） |
| 10 | `cmd/migration` / `cmd/seed` | 目录树里与 `cmd/api` 并列 | 两个都是 `func main() {}` 空壳（各 3 行） |
| 11 | `design/README.md:8` 与其文件清单 | "同一套令牌与图标精灵下发**两个机身**"，清单只列 `index.html` / `mobile.html` / `showcase.html` + `app.js` / `mobile.js` / `data.js` / `sprite.js` | 本轮全目录 grep `auth` 在 `design/README.md` **零命中**，而目录里已有 `auth.html`（439）、`styles/auth.css`（251）、`scripts/auth.js`（534）、`scripts/forms.js`（231）。认证面已落设计稿但未进清单，"两个机身"也变成三个界面族。属并行写入造成的文档落差，交回该面所有者补 |

## 九、附：本轮实机探针记录

后端在临时端口 9111 起了一个 `cmd/api` 实例（依赖是 compose 里已 Up 11 小时的三个 healthy 容器），逐项验证后已停进程、删除临时二进制与日志，并把探针产生的数据清理干净（`users`/`tracks`/`favorites` 行数回到探针前的 1/1/0）。

```
GET  /healthz                      → 200 {"status":"up","deps":{"postgres":true,"redis":true,"rustfs":true,"login":true}}
GET  /readyz                       → 200 {"status":"ready"}
GET  /api/v1/sources               → 200 egress=direct, lyrics=[lrclib], providers=[audius(ingestible) itunes]
GET  /api/v1/search?q=adele        → 200 Audius 真结果，条目含 license:"All rights reserved"
GET  /api/v1/trending              → 200 真热榜，含 duration 3529 / 3334 的 set 条目（无过滤）
GET  /api/v1/tracks/x/lyrics       → 200 lrclib 完整 syncedLyrics（LRC 时间戳）
GET  /api/v1/tracks/6xNml/stream   → 302 Location: api.audius.co/v1/tracks/6xNml/stream · X-Stream-Mode: redirect
POST /api/v1/auth/email-code       → 200 {sent:true, expiresInSeconds:300}；60 秒内重复 → 429 + retryAfterSeconds:60
POST /api/v1/auth/login            → 200 token(256 字符) + expiresAt；首次登录隐式建号（role=listener）
GET  /api/v1/me                    → 200 {"data":{"favorites":0,"user":{…,"role":"listener"}}}
GET  /api/v1/stats                 → 200 counts{users,favorites,tracks:audius,ingested}
POST /api/v1/library/favorites     → 201 落库形制（本地 id=3 + externalId=6xNml + artworkUrl/objectKey）
DEL  /api/v1/library/favorites/3   → 探针清理
GET  /api/v1/admin/tracks (listener)→ 403 {"code":"forbidden"}
GET  /api/v1/me 无凭据             → 401 {"error":"需要登录后才能访问","code":"unauthenticated"}
POST /api/v1/admin/ingest 无凭据    → 401（带 listener token 时的角色拒绝见上一行）
启动日志                            → 2 条「配置里还有占位值，上线前必须替换」WARN（smtp.username/password）
```

未覆盖：`/admin/ingest` 的对象落地成功路径、`/admin/users/:id/role`、真实 SMTP 投递、`proxy` 与 `vault` 两种 stream mode 的真机读取（后者只在 `server_test.go` 的 httptest 层证过）。
