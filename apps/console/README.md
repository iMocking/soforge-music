# soforge-console（运营后台）

把 `design/console/` 这份设计稿整份落地成 React 实现：八个视图（总览 / 入库 / 曲库 / 音源 / 用户与角色 / 请求诊断 / 能力缺口 / 外观与连接）、抽屉与三个对话框、提示条、外观轴开关、演示态与实连态两条数据路。

交互与文案的事实来源仍是 `design/console/`；本包**不改设计**，只移植。真正的偏离写在下面「对旧设计稿脚本的有意修正」一节。

```bash
npm run dev -w soforge-console     # http://localhost:9003（只绑 IPv6 回环，127.0.0.1 会 connection refused）
npm run dev:console                # 同上一条的根别名；`npm run dev:all` 的 [console] 腿用的就是它
npm run build -w soforge-console   # tsc -b && vite build → apps/console/dist
npm run lint -w soforge-console    # 现在必失败：oxlint 没装进 node_modules，见仓库根 AGENTS.md「命令」
```

- 端口唯一来源是 `config/`：`vite.config.ts` 的 `readPort` 按「`config.local.yaml` 优先、`config.yaml` 其次」取 `app.adminport`（旧键名 `consoleport` 仍兼容），并把 `/api` 代理到 `app.apiport`（当前 9000）。`scripts/dev-all.mjs` 里那份是同一规矩的复刻（键名顺序也一致）。
- 后端可选。默认是**演示数据**：一条请求都不发；切到「实连后端」后自动消费的只有 `/healthz`、`/readyz`、`/api/v1/stats` 三条只读端点（设了令牌时再多读一条 `/api/v1/sources`，失败只退回夹具名册并说明），其余 admin 端点要在「请求诊断」里手动发。
- 没有测试脚本，也没有 `typecheck` 脚本；类型检查随 `tsc -b`（`tsconfig.app.json`：`verbatimModuleSyntax` / `erasableSyntaxOnly` / `noUnusedLocals`）一起跑。

## 目录

| 位置 | 内容 | 对应稿子 |
| --- | --- | --- |
| `src/styles/{tokens,base,console}.css` | 三份样式层的副本 | `design/styles/{tokens,base}.css`、`design/console/styles/console.css` |
| `src/data/fixtures.ts` | 演示夹具（曲目、用户、作业、缺口、端点真值表、趋势） | `design/console/scripts/cdata.js` |
| `src/data/themes.ts` | 主题与强调色名册 | `design/scripts/themes.js` 的后台可见部分 |
| `src/components/sprite.ts` | 图标符号表（唯一保留 `dangerouslySetInnerHTML` 的地方，内容是静态串） | `design/scripts/sprite.js` |
| `src/store/console.ts` | 外部 store：`pref`（落盘）+ `live`（运行态）+ `appearance()` 生效值 | `console.js` 的 `pref` / `live` 两个对象 |
| `src/store/toastBus.ts` | 提示条总线 | `console.js:89-99` 的 `toast()` |
| `src/hooks/useLayer.ts` | 焦点环、Esc、开/关层焦点归还 | `design/scripts/forms.js:104-159` 的 `layer()` |
| `src/hooks/useView.ts` | hash 路由、`go()`、`jumpToGap()` | `console.js:983-989、997` |
| `src/lib/*` | 格式化、JSON 高亮、CSV 导出、演示分支表、真实请求 | `console.js` 的 `fmt` / `highlight` / `demoResp` / `probe` / `readDeps` |
| `src/components/*` `src/views/*` | 外壳、顶栏、侧栏、表格、抽屉、对话框与八个视图 | `console.js` 同名渲染函数（每个文件头标了行号） |

零新增依赖：路由是自己订阅 `hashchange`，状态是 `useSyncExternalStore`，焦点陷阱、剪贴板、Blob 下载都用原生。

## 外观轴的继承链

`<html>` 上的 `data-theme|data-accent|data-density|data-motion|data-fx` 与播放器页共用同一批属性名，取值优先级：

1. 后台显式选过（`soforge-console-prefs-v1`）；
2. 沿用播放器页当时的选择（只读 `soforge-music-design-v1`，后台不写它）；
3. `index.html` 上的初值（`obsidian` / `moonlight` / `normal` / `on` / `on`）。

后台多一档中间动效 `reduced`，只在本包出现。动效与密度同时影响 `focus` 环与栅格宽度，`appearance(pref)` 是唯一的生效值出口，别在组件里读原始 `pref.*`。

## 诚实性装置（稿子里最硬的一层，落地时全部保留）

- **没有端点的动作不做成假按钮**：控件可见但 `aria-disabled="true"` + 缺口编号，点了给一句「…（G-x）：后端无端点 — 见「能力缺口」」。
- **演示标签**：`.badge--warn` 的 `data-act="gap"` 芯片点了跳「能力缺口」并把那条描一圈焦点环。
- **那盏灯不代表意图**：`healthTone()` 在演示模式恒为 `warn`，只有实连且 `deps` 全 `true` 才 `up`；三条端点没打全是 `down`，红点 + 「API 降级」+ 把 `Failed to fetch` 原样写进提示。
- **响应信封按状态码分支**：401 与 403 各有各的说明文案，`code=unauthenticated` 不冒充权限问题；502 额外提示 `codeFor` 没有 502 分支。
- **两套 Track 键名**：远端 `id` 与落库 `externalId` 在曲库表和详情里同时可见，避免有人拿落库 `id` 去拼 `/tracks/:id/stream`。

## 对旧设计稿脚本的有意修正

| 处 | 稿子 | 这里 | 为什么 |
| --- | --- | --- | --- |
| 遮罩点击 | `index.html` 给 `.backdrop` 写了 `data-close`，但 `forms.js` 的 `[data-close]` 监听器装在浮层内部，点遮罩没有任何反应 | `App.tsx` 给遮罩接上 `onClick`，收起当前浮层 | 补上标记本身声明的意图；键盘路径（Esc / 浮层内按钮）不变 |
| 候选行「填入」 | `console.js` 把所有 `aria-disabled` 一律路由到「后端无端点」的兜底文案，条款禁止的 itunes/meting 行也说这句 | `views/Ingest.tsx` 按真实原因分句：「条款禁止整段转存」或「源未启用」 | 同一句话盖两种拒绝，会让人去找一个不存在的端点 |
| 入库表单草稿 | 表单活在 `#in-json` 这个 DOM 节点里，靠 `#in-out` 的 innerHTML 重画保状态，切一次视图就没了 | 草稿与结果卡存在 `live.ingForm` / `live.ingest` | React 重渲染是常态，状态必须在 store |
| 令牌回显 | `renderHead()` 显示 `token.slice(0,6) + '…'` | 显示长度并写明「不回显令牌值」 | JWT 前 6 位恒等于 `eyJhbG`，既没用又违反「凭据只报形制、不报值」 |
| 字体 | 稿子不加载 webfont，`--f-display` 等字体栈落到系统字体 | `index.html` 按 `apps/web/index.html` 同一批 family 链 Google Fonts | 副本样式层写的是这批字体，不加载就等于换了一套视觉 |
| 顶栏「刷新读数」 | `console.js:1015-1020` 就地分叉演示/实连两条逻辑 | 抽成 `lib/api.ts` 的 `refreshReadings(pref)` | 总览标题、顶栏、曲库工具栏三处都要同一个语义 |
| 曲库表的重读 | 按钮标题写「重读 admin/tracks」，但 `refresh` 分流（`console.js:1015-1020`）实发的是 `readDeps()` 那三条只读端点 | 标题照搬（它是稿子文案），实连态补一句提示说明「重读」不含 `admin/tracks`，要列表原文去「请求诊断」手动发 | 端点是真的（`server.go:117` → `handlers_music.go:396`），但代码没发它——不补这句就等于默认界面冒充了后端读数 |
| 筛选器的挂载点 | 源与音质两个 `<select>` 带 `data-act="f-source"` / `data-act="f-loss"` | 保留这两个 `data-act` | 它们是稿子事件表（`console.js:1183-1184`）的键，掉了就等于行为没接上 |
| Vite 模板残留 | — | 删掉 `src/App.css`、`src/index.css`、`src/assets/{react.svg,vite.svg,hero.png}` | `apps/web` 也没有这些；样式层由 `main.tsx` 显式引三份副本 |

`public/favicon.svg` 与 `public/icons.svg` 是模板遗留、当前无人引用，先留着没删。

## 样式层的两处落地补充（`src/styles/console.css` 末尾）

副本只往末尾追加，上游一行没改，两处补的都是稿子在自己环境里看不见的问题：

1. **文档滚动**：`base.css` 是给播放器外壳写的（`html,body{height:100dvh}` + `body{overflow:hidden}`）。后台的 `.crail` 是 `position:sticky`、`.cbody` 会长过一屏，那几行会把超出一屏的内容裁成永远读不到。这里只收回外壳假设（`height:auto` / `overflow:visible`），不动 `.stage` 那套。
2. **提示条语气**：`console.js` 会发 `toast(text,'bad'|'warn')`，但 `design/` 全目录没有命中 `.toast--bad` / `.toast--warn` 的规则，于是拒绝和成功长得一模一样。按 `.badge--warn/--danger` 的同一批语义令牌补上边框与图标色。

## 照搬稿子的窄档已知问题（没擅自修）

≤900px 时表格改成堆叠卡片，但两处是稿子本来的样子，实测两端一致，留给设计侧决定：

- `.wt .u-ctl { width: 1% }`（`console.css:271`）特异性高于窄档的 `.wt td { width: 100% }`（`:559`），动作列被压到约 2px，「提升为 admin / 封禁」两枚按钮溢出到 399–406px，靠 `.cscroll` 的横向滚动才够得着。稿子在同一视口同一条媒体查询下是同样的 2px 与 8 枚溢出。
- 「用户与角色」「入库候选」的 `<td>` 没有 `data-h`，窄档的 `td::before { content: attr(data-h) }` 拿不到标签，堆叠后只剩值没有列名；稿子同样只在曲库表给了 `data-h`。

## 本轮实测读数（2026-12-28，验收复现用）

| 项 | 读数 |
| --- | --- |
| `npm run build -w soforge-console` | `tsc -b` 0 诊断；61 modules；`index.html` 1.76 kB / CSS 62.86 kB / JS 337.50 kB（末次跑在改「重读 admin/tracks」提示文案之后，比首轮 337.43 kB 多 70 B） |
| 控制台 error + warn | 0（八个视图轮转、浮层开关、实连与失败路径都跑过之后仍为 0） |
| 图标 | sprite 69 个 symbol，页面引用 0 个未命中 |
| 实连（后端在 9000 起着） | 「刷新读数」→ 灯 `up` + 「API 正常」+ 提示「读数来自 /healthz + /readyz + /stats（14:08）」；诊断发 `GET /api/v1/admin/tracks` → 真 401、`code=unauthenticated`、真 `X-Request-Id`、401 文案 |
| 实连失败（把 base 指到没监听的 9599） | 灯 `down` + 「API 降级」+「三条端点没打全：Failed to fetch。检查服务是否起着、跨源是否放行」，不假装读到过 |
| 入库链路（演示） | 填合法示例 → `HTTP 201` 结果卡 + 候选 8→7 + 曲库该行徽标翻「已入库」（本地 id 1065）；填 itunes 示例 → `HTTP 403 code=forbidden` 且候选数不变 |
| 诊断守卫 | 路径不以 `/` 开头 / GET 带请求体 / 请求体非法 JSON 三条各自的提示，探针卡保持上一次读数不被替换 |
| 缺口跳转 | 总览 4 枚芯片（G-13×3、G-3）→ `#/backlog`，`#gap-G-13` 描上 `var(--focus-ring)`；优先级分段 14 → 3 行（G-1…G-3） |
| 窄档 375px | 八个视图文档横向溢出 0；意外裁切 0（唯一的命中是 `.visually-hidden` 那 1px 的屏读标签「显示令牌」，本来就该裁）。侧栏 60px、面包屑 281px 可见 |
| 窄档双端对拉 | 同一 375 视口下把 `design/console/index.html` 也装进 iframe 量过：用户页动作列同样 2px、同样 8 枚按钮溢出（稿子 right=401/406，本包 399/403），诊断页同样 1 枚 `.spec-line` 溢出（稿子 402，本包 419）——两端同形，属稿子本来的样子 |

> 用内置浏览器量过的一条经验：页面在后台标签里 `document.timeline.currentTime` 停在 0，CSS 过渡与动画会冻在起始帧——量宽度或透明度前先把 `transition` 关掉或让页面可见，否则会得到「折叠后仍是 216px」这种假读数。

## 启动接线（2026-12-28 续）

`npm run dev:all` 现在是三端：`scripts/dev-all.mjs` 加了 `apps/console/package.json` 守卫、`readPort` 改吃键名数组（`['consoleport','adminport']`，与 `vite.config.ts` 同序），并多起一条 `launchNpmScript('console', 'dev:console')`；根 `package.json` 补 `"dev:console": "npm run dev -w soforge-console"`（不能直接传 `-w` 参数串，POSIX 那腿是把整串当一个 arg 的）。实测两跑：

- 单独 `npm run dev:console` → `VITE v7.3.8 ready in 348 ms`，`[::1]:9003` LISTENING，`curl http://localhost:9003/` 回 200。
- 端口被上一轮进程占着时跑 `node scripts/dev-all.mjs` → 四行抬头读数（`API 9000` / `Web 9001` / `Console 9003`）都打出来，`[console]` 腿跑到 `ready in 671 ms`，`[web]` 腿因 `strictPort` 报 `Port 9001 is already in use` 退出，随后 `[dev:all] web 已退出（code=1），停止其余各端`；收摊后 9003 无监听、无残留 `dev-all` / `go run` / `api.exe` 进程（`taskkill /T` 连孙进程一起清）。
- 三腿同时绿的读数要 9000 与 9001 都空着才能拿到；本机那两个端口上有他人 7:16 起的服务，我没动它们，所以那条留给使用者自己跑一遍。

## 未做

- 没有单测与 `test` 脚本（补 vitest 要动依赖边界，先问）。
- 三条 admin 端点（`POST /api/v1/admin/ingest`、`GET /api/v1/admin/tracks`、`POST /api/v1/admin/users/:id/role`）后端都有实现，但本站只在「请求诊断」里手动发；入库面板的「入库这一条」两种模式都是本地模拟（稿子行为，见上面「刷新读数」那条）。要把它接成真请求，得先定令牌从哪来。
