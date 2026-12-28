# Soforge Music · 运营后台（console）设计稿

`apps/console` 的运营工作台交互稿：8 个视图、一套探针、一份能力缺口清单。美术与令牌完全沿用播放器那套
（`../styles/tokens.css` + `../styles/base.css` + `../scripts/sprite.js` + `../scripts/forms.js` 按相对路径引用，
没有复制第二份），所以三张播放器页面和这份后台在任何主题/强调色/密度下都是同一个产品。

无构建、无框架、无外部依赖；唯一网络请求是 Google Fonts，字体栈后面接了系统中文字体，断网字面会变但版式不塌。

## 打开方式

直接双击 `index.html` 即可（`file://` 实测可用：localStorage 可写、侧栏 8 个视图切换正常、控制台 0 error/0 warn）。
想在 `http://` 下看（实连后端探针更顺）：

```bash
cd design && npx serve .        # 然后开 http://localhost:3000/console/index.html
```

| 文件 | 行数 | 作用 |
| --- | --- | --- |
| `index.html` | 102 | 骨架：侧栏容器、顶栏、`#toasts` 常驻 live region、四个静态弹层（详情抽屉 / 角色确认 / 配置片段 / 键盘索引） |
| `styles/console.css` | 584 | 后台第四层令牌（`--c-*`）、表格/卡片/图表/日志/缺口清单、断点 1180 / 1100 / 900 / 640 |
| `scripts/cdata.js` | 324 | 夹具：10 条端点真值表、14 条能力缺口、5 个音源、32 行曲库镜像、health/readyz 快照 |
| `scripts/console.js` | 1257 | 视图渲染、排序分页筛选、入库闭环、请求探针（演示/实连）、外观轴与持久化、键盘与焦点管理 |

## 界面名册

| 视图 | 依赖的真端点 | 界面上被禁用并标号的部分 |
| --- | --- | --- |
| 总览 | `/api/v1/stats`、`/healthz`、`/readyz` | 播放趋势 G-13 |
| 入库 | `POST /api/v1/admin/ingest`、`/api/v1/search` | 批量入库与队列 G-3 |
| 曲库 | `GET /api/v1/admin/tracks`、`/catalog/tracks`、`/api/v1/tracks/:id/stream` | 下架/删除 G-1、筛选与翻页 G-2、存储用量 G-9、规格校验 G-10 |
| 音源 | `/api/v1/sources` | 热更新开关 G-7、音源健康与配额 G-8 |
| 用户与角色 | `POST /api/v1/admin/users/:userId/role` | 用户列表/搜索/详情 G-4、封禁与令牌吊销 G-5、自助授予 G-6、审计 G-12 |
| 请求诊断 | 上述全部（探针） | — |
| 能力缺口 | — | 本页就是清单本体 |
| 外观与连接 | — | — |

## 为什么很多控件是禁用的

后端目前只有三条 admin 端点。设计稿的原则是**不把没有接口的能力画成能用**：

- 禁用控件带 `aria-disabled` + 缺口编号（G-1…G-14），点开缺口视图能看到每条的现在/下一步/以后分级与理由。
- 演示模式（默认）下健康点**永远不会绿**——它显示「演示模式」而不是伪造 `up`，读数来源在顶栏 chip 的
  `title` 里写清楚。
- 信封按状态码分支：成功 `{data:…}`，失败 `{error,code,details}`；`codeFor` 没有 502 分支，所以上游音源
  故障在真后端会落 `internal_error`——探针原样显示这个落差，不替后端圆场。
- `/healthz` 与 `/readyz` 是裸 JSON、不套信封；界面标「不套 data 信封」而不是假装套了。
- Track 有两套键名：试听按钮拼 `/tracks/:id/stream` 用 `externalId` + `source`，用落库主键会 404；
  真值表与探针提示里都点名了这一点。

## 外观轴的优先级链

```
后台显式选择（pref.*，存 soforge-console-prefs-v1）
  > 播放器页当时的选择（读 soforge-music-design-v1，只读不写回）
    > index.html 的默认 data-* 属性
```

继承值**不写进 `pref`**：`pref` 只记后台自己的显式选择。否则第一次存盘就把播放器页当时的主题冻进后台键，
之后在播放器页换肤再也传不过来（实测：刚继承完时 `localStorage.getItem('soforge-console-prefs-v1') === null`）。

动效三档：`开` / `收敛（只留状态过渡）` / `关`。`收敛` 是后台独有的中间档（`tokens.css` 没有这一档，落在
`console.css`）：过渡时长收紧到 80/120/160ms 并停掉会一直呼吸的状态点，但**保留转圈与骨架微光**——它们承载
「在忙」的语义，关掉反而丢信息。`关` 才是 `tokens.css` 的一刀切。系统级 `prefers-reduced-motion` 由
`tokens.css` 独立处理，与这一档无关。

## 有意的尺寸偏离

后台按桌面鼠标键盘设计，不走触屏 44×44 红线：

- `--c-row-h: 44px`（标准档）：表格行本身够高，整行可点开抽屉。
- `--c-ctl-h: 32px`：筛选器、按钮、输入框的视觉高度。命中的补偿放在具体控件上，例如对话框关闭钮视觉 34
  但 `.dialog__close::before { inset: -6px }` 把命中区补到 44×44（右上角无相邻控件，外扩安全）。
- 密度档 38 / 44 / 52 只改行高与控件高，不改字阶；对比度在三档下共用同一批颜色令牌。
- 640 以下顶栏折行：顶栏芯片与按钮都按内容宽度撑开且不肯让位，不折行会把整页顶出 63px 横向滚动，
  并把面包屑挤到 0 宽（页面标题消失）。

## 键盘与可达性

`/` 聚焦搜索 · `?` 打开键盘索引 · `[` `]` 翻页 · `Tab` 在层内成环 · `Escape` 关闭并把焦点交还触发元素 ·
表格行可聚焦，`Enter` 开抽屉 · 入库编辑区 `Ctrl/Cmd+Enter` 提交。输入控件内不劫持按键（`/`、`?`、`[`、`]`
都先判 `INPUT|TEXTAREA|SELECT`）。

提示走常驻 `#toasts`（`role="status" aria-live="polite"`），错误 toast 额外 `role="alert"`；不抢焦点。
弹层静态标记写死 `aria-hidden="true"`，`forms.js` 的 `layer()` 现在在开合时切换该属性（交还不了焦点时先
`blur()`，避免把仍持有焦点的子树标成隐藏——那是 ARIA 违规）。播放器页的 `mkLayer` 内部就是调 `F.layer`
（`../scripts/app.js:1003`），所以这一处改动同时修好 `index.html` 的设置抽屉——实测开层 `false`、
`Escape` 后回 `true` 且焦点回 `#btnSettings`。

## 夹具口径

- 时钟：`NOW = 2026-12-28T02:10:00Z`，所有「N 天前」由它推；入库回填的时间戳也走这个时钟（`NOW − 4s`），
  不用真机时间，否则那一行会比其他读数更晚、列表排序就假了。
- 随机：`rnd(seed)` 是一次 LCG，种子取 `source + externalId`，所以同一份稿子每次打开读数一致，改动种子才会变。
- 体积 = 时长 × 码率 ÷ 8：有损用源给的 kbps（128 / 160 / 256 / 320），FLAC 按位深+采样率取常见实测中值
  （820–2450kbps，不是奈奎斯特上限）。实测区间 4.95–92.41 MB。
- 32 行里 24 行已入库（`objectKey` 非空，对应 `GET /admin/tracks` 真会返回的），8 行只是元数据镜像
  （`/catalog/tracks` 拼出来的，界面标明）。
- 域名全是虚构的 `soforge.dev` / `art.soforge.dev`；令牌只显示形制（前 6 字符 + `…`）不显示值。

## 实测读数（首版打磨轮）

除标注「前轮」外，均为该轮在 `http://127.0.0.1:5531/console/index.html` 上的浏览器实测。

| 项 | 读数 |
| --- | --- |
| 控制台 error + warn | 0（`file://` 与 `http://` 两种加载各一次） |
| 视图渲染 | 8 个视图全部出内容；缺口视图 14 行、曲库第一页 20 行 |
| 375px 无横滚 | 8 个视图逐个 `documentElement.scrollWidth === 375`；曲库深层扫描 `.cmain` 内溢出元素 0 个，表格转卡片式（`table` 计算样式 `display: block`） |
| 顶栏折行（改前） | `scrollWidth 438 > clientWidth 375`，`.chead` 内容宽 378，面包屑实测 0 宽 |
| 外观轴持久化 | 主题/强调色/密度/动效改后刷新保留；未显式改过时继承播放器页选择，且继承后后台键仍为 `null` |
| 健康点三态 | `warn（演示模式）→ ping（三条只读端点在飞）→ down/up（实连读数）`，chip 文字与 `title` 同步 |
| 入库闭环 | 跑一次入库：结果卡 201 + 夹具行 `objectKey`/`ingestedAt`/`previewOnly` 同步变更 + 侧栏计数 24 → 25（只重画侧栏，不清结果卡） |
| 真值表探针 | 演示模式 10 条端点全有合理响应：`201` / `200`×8 / `302`；改角色传非 `admin\|listener` 得 400；未知路径 404 且列出被模拟的集合 |
| 角色变更 | 焦点进层、行内角色翻转、`aria-live` 播报、关闭后焦点回触发钮 |
| toast 生命周期 | 生成 1 个节点 → 3.8s 打 `is-out` → 4.2s 移除；5.2s 后容器子节点数 0 |
| 快捷键 | `/` 聚焦 `#c-q`；`?` 打开索引层（`visibility: visible` + 焦点落层内）；`Escape` 关层且焦点回 `BUTTON`；`]` 页码 1→2、`[` 2→1 |
| 弹层 `aria-hidden` | 关闭 `true` → 打开 `false` → `Escape` 回 `true`；后台详情抽屉、键盘索引层、播放器设置抽屉三处都验，焦点均回触发件 |
| 表头/单元格列数（前轮） | 曲库 12/12 一致 |
| 对比度（前轮） | 36 组主题×强调色 × 24 组前景/背景 = 864 次测量，0 失败，最低 5.40:1 |

## 改掉的问题（首版打磨轮）

- 顶栏在 ≤640px 把整页顶出横向滚动并挤没页面标题 → 新增 640 档折行。
- 弹层开合期间 `aria-hidden` 恒为 `true`（共享件 `forms.js` 的 `layer()`）→ 开合切换该属性；三张播放器页面同时受益。
- 探针「发送」按钮没有事件处理器（主操作是死标记）→ 补处理器 + 请求体字段 + 路径/方法校验。
- 演示模式下每条 `/api/v1/...` 都落 404（真值表写全路径，分支匹配没摘前缀）→ 先摘 `/api/v1` 再匹配。
- 入库结果声称回填曲库行却没改夹具、侧栏计数不动 → 补对应夹具行 + 分支文案 + 只重画侧栏。
- 入库时间戳写死 `2026-12-28T02:11:30Z` 冒充审核时刻 → 改走夹具时钟。
- 体积公式算错（FLAC 差约 7.5×、有损差约 60×）→ 换成码率表 ÷8。
- `motion=reduced` 是没有 CSS 消费者的死值，且文案声称跟随系统 → 补该档样式并改写标签。
- 「读取中」状态点没有生产者（`healthTone()` 只返回 warn/down/up）→ 接 `live.pending`，并去掉没有对应 CSS 的
  `dot--*` 类名。
- 一条 audius MP3 种子把位深 `16` 当码率用，界面渲染成「16kbps / 0.6 MB」→ 改 160kbps，并在 `SEEDS`
  上方写清列序（第 7 列按编码语义复用）。

## 图标对齐与美术收敛轮

### 实测读数

| 项 | 读数 |
| --- | --- |
| 后台 8 视图 sprite 图标普查 | 可见枚数 40 / 39 / 71 / 44 / 53 / 34 / 32 / 28（按界面名册序）；非方形 0 处、与同行文字中线偏移 >2.5px 0 处；尺寸只落在 12 / 13 / 14 / 16 / 17 / 18 / 19 / 34 整数档 |
| 同父相邻图标 | 逐视图扫「同一父元素里 ≥2 枚 sprite 图标」，尺寸差 >1px 的组合 0 个 |
| 播放器四页 | `index.html` 22 枚、`mobile.html` 25、`auth.html` 8、`showcase.html` 12，非方形与偏移均 0（`mobile.html` 的 21px 是 `.mtab` 底部导航档，不是漂移） |
| 控制台 error + warn | 后台 8 视图轮转后 0；播放器四页各 0 |
| 375px 档（`window.open` 弹窗，`clientWidth` 362） | 8 视图 `scrollWidth === 362`；被 `overflow:hidden` 裁掉的元素 0 个（改前 overview 10 / users 8 / diag 13），余下溢出都在 `overflow-x:auto` 容器内可滚到 |
| 双端美术同源（计算样式对拉） | 徽标 11px / `r999` / h22 / `rgba(54,211,242,.14)` 配 `rgb(130,228,247)`、品牌块 34×34 / r11 / 同一 150° 渐变与 24px 光晕、`body` 同一字体栈与 `rgb(6,7,10)` 底 `rgb(242,245,248)` 字、主按钮同一 `rgb(54,211,242)` + `r999` + 同款光晕，播放器页与后台页逐字相同；差异只在控件高 40px/13px ↔ 34px/12px，属「有意的尺寸偏离」 |
| 诊断页空态高度 | `.cprobe` 372 = 请求行 34 + 端点行 118 + 空态 196 + 两道 gap，`min-height:0`；196 来自共享件 `.empty` 的 `padding:64px 20px`，与播放器空态同档，不改 |

### 改掉的问题

- **sprite 图标在弹性行里被压扁**：依赖行 16px 圆环实测 13.7px、徽标 13px 实测 8.9px（宽≠高）。
  改在共享件 `../styles/base.css` 加一条 `svg:has(use) { flex:none }`，两端所有图标行一次修好；
  折线与柱状图不受影响（它们的 `<svg>` 里没有 `<use>`）。
- **顶栏「admin 实连」芯片、键盘提示行的图标没有 CSS 命中尺寸**，浏览器按 300×150 兜底 →
  补 `.envchip svg{13px}`、`.ckbd svg{12px}`（`.ckbd` 整条规则此前被误删，一并恢复）。
- **9 枚精灵图形的几何中心不在 (12,12)**（播放三角偏右、歌词四行偏下、wifi / 铃铛 / 礼物偏上、
  cast 偏下、edit 偏右上、queue 偏左上、sparkle 偏右）→ 整组 `translate` 校正，不重写 path
  （改坐标会把描边顶出 viewBox）。离群名单从 17 枚降到 10 枚，余下是刻意不对称的图形
  （prev / next / shuffle / volume 等）。
- **入库表单的「音源 source」用 `field-wrap--ico` 套 select**：箭头画在 label 里、选中的文字压到箭头下面 →
  换成播放器那套 `.select__wrap`（`padding-right:40px` + 绝对定位箭头），并删掉与可见 label 重复的 `aria-label`。
- **趋势图端点画在 `<svg>` 里**，被 `preserveAspectRatio="none"` 拉成椭圆 → 改由定位的 HTML 圆点
  `.cspark__dot` 承担；顺手删掉 `.cspark` 上没用的 `overflow:visible` 与 5 条无消费者的选择器。
- **依赖健康行在 375 下整块顶出面板**：`.cdeps` 的 `auto` 列按最宽行的 max-content 定尺（实测溢出 53px），
  而 `.cpanel` 是 `overflow:hidden`，尾巴直接看不见 → 轨道改 `minmax(0,1fr)`、行加 `min-width:0`、
  `.cdep__v` 允许省略号。
- **面板头不折行**：长标题 + 说明徽标在 375 被 `.cpanel{overflow:hidden}` 裁掉（诊断页的
  「演示摘录 · 无日志查询端点」）→ `.cpanel__head` 改 `flex-wrap:wrap` 并加 `row-gap`，桌面单行观感不变。
- **窄列里长路径连着单词中间断行**（`internal/se rver/handle rs_music.go`）→ 新增 `brk()`：转义后在
  `/ _ . -` 之后补 `<wbr>`，用在出处、路径、objectKey 三处；配 `.wt .u-id { overflow-wrap:anywhere }`。
- **外观页两个 select 的箭头飘在框外**：网格把 `.cfilt` 拉到整列宽，而箭头贴的是 `.cfilt` 右缘，
  离 select 框几百像素 → `.cform__row > .cfilt { justify-self:start }`；「模式」分段控件在 `field` 里
  铺成一条只有两格有内容的空胶囊 → `.cform .segmented { width:max-content }`。
- **次要文字借了日志表的时间戳类名**：顶栏芯片与菜单项里的补注用 `.clog__t`（与日志表语义无关）→
  换中性类 `.u-sub`，日志表那处真用法保留。
- **曲库卡片动作行不齐**：音源卡的「取 yaml 片段 / 启停」跟着正文高度浮动 → 动作行 `margin-top:auto`，
  同一行的卡片按钮底边对齐。

## 未证 / 已知局限

- 上一轮记的三条环境局限（**没有截图**、**按键只能合成派发**、**不可见标签页里 transition 终值会冻住**）
  是当时 Browser 面板不可见造成的；本轮面板可见，`screenshot()` 已能出图，影像凭据与真实按键复测
  不再有那条限制。历史读数按原样留在上一节，不追改。
- 375 档的读数是 `window.open` 弹窗里取的（`clientWidth` 362 而非 375，弹窗被竖向滚动条占掉 13px）；
  跨窗口只能改 hash 不能 `pushState`，所以视图切换走 hash。
- 实连模式要真后端与 CORS 放行；PG / Redis / RustFS 任一缺席时对应接口 503 属预期，界面按 `/healthz` 的
  `deps` 逐项说明，不整体伪装成健康。
- 这份稿子已于 2026-12-28 落地成 `apps/console` 的 React 实现（`npm run dev -w soforge-console`，端口取
  `config` 的 `app.adminport`，默认 9003）；本文件仍只讲稿子，`design/README.md` 由播放器那一面维护。
  落地侧对稿子的九处有意修正、两处样式层补充与窄档继承来的两处已知问题，记在 `apps/console/README.md`
  与根 `README.md`「对旧设计稿脚本的有意修正」。
