import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Stage } from '../components/Stage';
import { TokenTable } from '../components/showcase/TokenTable';
import { ShowcaseWaveDemo } from '../components/showcase/ShowcaseWaveDemo';
import { VinylDisc } from '../components/VinylDisc';
import { ACCENTS, SHOWCASE_THEMES, accentStyle, type AccentId, type ThemeId } from '../data/themes';
import { ART } from '../data/music';
import { measureTokens, type ContrastRow } from '../lib/contrast';
import { AMBIENT_BLUR_PX } from '../hooks/usePlayerTheme';
import { ROUTE_PATHS } from '../router/constants';

function Mono({ children }: { children: ReactNode }) {
  return <span style={{ fontFamily: 'var(--f-mono)' }}>{children}</span>;
}

const SPACE_STEPS: Array<[number, string]> = [
  [4, '--sp-1'],
  [8, '--sp-2'],
  [12, '--sp-3'],
  [16, '--sp-4'],
  [24, '--sp-6'],
  [32, '--sp-8'],
  [48, '--sp-12'],
  [64, '--sp-16'],
];

const RADII = ['--r-xs', '--r-sm', '--r-md', '--r-lg', '--r-xl', '--r-full'];

export function ShowcasePage() {
  const [theme, setTheme] = useState<ThemeId>('obsidian');
  const [accent, setAccent] = useState<AccentId>('moonlight');
  const [rows, setRows] = useState<ContrastRow[]>([]);

  /* 进入规范板：复位播放器偏好轴，写入本地主题/强调色后再实测对比度 */
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-fx', 'on');
    root.setAttribute('data-motion', 'on');
    root.setAttribute('data-density', 'normal');
    root.setAttribute('data-wave', 'bars');
    /* 规范板演示的是设计稿的「满版虚化」氛围态：海报轴与视图轴都复位，
       并显式写回氛围档虚化——只删内联会落回出厂 --art-blur: 8px，规范板会带上海报观感 */
    root.dataset.poster = 'off';
    delete root.dataset.view;
    /* 频谱接管标志也要落回：规范板的声波轨道演示用的就是 .wave__bars，
       带著播放器页留下的 1 进来会让那排柱子被隐藏（播放器侧卸载本会交还，这里不依赖顺序） */
    root.dataset.vizLive = '0';
    root.style.setProperty('--art-blur', `${AMBIENT_BLUR_PX}px`);
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-accent', accent);
    setRows(measureTokens(document, window));
  }, [theme, accent]);

  return (
    <>
      <Stage art={ART.mist} active="a" />
      <div className="showcase-route">
        <div className="board">
          <header className="board__hero">
            <div>
              <p className="board__kicker">Design Specification · v1.0 · 2026-12-27</p>
              <h1 className="board__h1">
                Soforge Music
                <br />
                界面设计规范
              </h1>
              <p className="board__lede">
                一套以「专辑封面驱动环境色」的沉浸式播放器视觉系统：封面默认以满版海报铺底（虚化 ≤24px），
                拉大虚化则回到强调色光斑主导的氛围态。三条主线：
                <b>光环唱片</b>承载播放状态，<b>声波轨道</b>承载时间控制，<b>逐字歌词</b>承载内容本身。
                所有颜色、圆角、动效均由语义令牌下发，主题与强调色可正交组合。
              </p>
              <div className="board__meta">
                <span className="chip">6 主题</span>
                <span className="chip">6 强调色</span>
                <span className="chip chip--lossless">Hi-Res 语义</span>
                <span className="chip">WCAG AA 实测</span>
                <span className="chip">4 视图</span>
              </div>
            </div>
            <div>
              <Link className="btn btn--primary board__back" to={ROUTE_PATHS.player}>
                <Icon name="play" />
                <span>打开可交互原型</span>
              </Link>
            </div>
          </header>

          {/* 01 主题 */}
          <section className="sec">
            <p className="sec__no">01 / THEMES</p>
            <h2 className="sec__h">主题系统</h2>
            <p className="sec__d">
              主题只覆写 semantic 层（背景阶、文本阶、玻璃、描边、阴影、遮罩），组件层不含任何字面色值。
              深色主题采用「近黑底 + 提亮强调」，浅色主题反向压暗强调并降低光晕，两套都独立校验过对比度。
              点击卡片即可让本页应用该主题。
            </p>
            <div className="grid3" id="themeCards">
              {SHOWCASE_THEMES.map((t) => (
                <button
                  key={t.id}
                  className="theme-card"
                  type="button"
                  data-t={t.id}
                  aria-current={theme === t.id ? 'true' : 'false'}
                  onClick={() => setTheme(t.id)}
                >
                  <span className="theme-card__strip">
                    {t.sw.map((c) => (
                      <i key={c} style={{ background: c }} />
                    ))}
                  </span>
                  <span className="theme-card__b">
                    <span className="theme-card__n">{t.name}</span>{' '}
                    <span className="theme-card__e">{t.en}</span>
                    <span className="theme-card__u">{t.use}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="panel" style={{ marginTop: 'var(--sp-6)' }}>
              <p className="panel__t">强调色 · 与主题正交</p>
              <div
                className="accents"
                id="accentPick"
                role="radiogroup"
                aria-label="强调色"
                style={{ gap: 'var(--sp-4)' }}
              >
                {ACCENTS.map((c) => (
                  <button
                    key={c.id}
                    className="accent-dot"
                    type="button"
                    role="radio"
                    data-a={c.id}
                    title={c.name}
                    aria-label={`强调色 ${c.name}`}
                    aria-checked={accent === c.id}
                    style={{ background: accentStyle(c.hsl) }}
                    onClick={() => setAccent(c.id)}
                  />
                ))}
              </div>
              <p className="panel__note">
                强调色以 HSL 三分量声明（
                <Mono>--a-h / --a-s / --a-l</Mono>）， 派生出{' '}
                <Mono>accent · accent-hi · accent-lo · accent-wash · accent-line · accent-glow</Mono>。
                浅色主题下 <Mono>--a-l</Mono> 被重映射到 40% 明度，因此同一枚色板在两种底色都可用。
              </p>
            </div>
          </section>

          {/* 02 色彩令牌 */}
          <section className="sec">
            <p className="sec__no">02 / COLOR TOKENS</p>
            <h2 className="sec__h">色彩令牌与实测对比度</h2>
            <p className="sec__d">
              下表数值由脚本从当前主题的 computed style 实时读取并用 WCAG 相对亮度公式计算，切换主题后自动重算。
              正文门槛 4.5:1，大号文本与图形门槛 3:1。
            </p>
            {/* overflow: clip 保留圆角裁切且不形成滚动容器，让表头 sticky 相对 .showcase-route 生效 */}
            <div className="panel" style={{ padding: 0, overflow: 'clip' }}>
              <TokenTable rows={rows} />
            </div>
          </section>

          {/* 03 排版 */}
          <section className="sec">
            <p className="sec__no">03 / TYPOGRAPHY</p>
            <h2 className="sec__h">排版阶梯</h2>
            <p className="sec__d">
              三套字族各司其职：Space Grotesk 承担标题与歌词（几何、有舞台感），Inter 承担正文与控件，
              JetBrains Mono 承担所有技术读数（码率、采样率、时间码）——等宽保证播放时数字跳动不引起布局位移。
              中文回落系统黑体，避免为 CJK 引入超大字体文件。
            </p>
            <div className="panel">
              <div className="type-row">
                <span className="tag">Display / 44 / 700</span>
                <span
                  style={{
                    fontFamily: 'var(--f-display)',
                    fontSize: 44,
                    fontWeight: 700,
                    letterSpacing: '-.02em',
                    lineHeight: 1.1,
                  }}
                >
                  云海尽处
                </span>
              </div>
              <div className="type-row">
                <span className="tag">Title / 32 / 700</span>
                <span
                  style={{
                    fontFamily: 'var(--f-display)',
                    fontSize: 32,
                    fontWeight: 700,
                    lineHeight: 1.15,
                  }}
                >
                  万妖图录 · 原音重制
                </span>
              </div>
              <div className="type-row">
                <span className="tag">Lyric Active / 32</span>
                <span
                  style={{
                    fontFamily: 'var(--f-display)',
                    fontSize: 32,
                    fontWeight: 700,
                    textShadow: 'var(--ly-glow)',
                  }}
                >
                  我不怕 万妖都睁眼
                </span>
              </div>
              <div className="type-row">
                <span className="tag">Lyric Idle / 20</span>
                <span
                  style={{
                    fontFamily: 'var(--f-display)',
                    fontSize: 20,
                    fontWeight: 500,
                    color: 'var(--text-3)',
                  }}
                >
                  剑穗磨短了三寸
                </span>
              </div>
              <div className="type-row">
                <span className="tag">Body / 16 / 400</span>
                <span style={{ fontSize: 16, color: 'var(--text-2)' }}>
                  古琴、二胡与电子低音的混合编制，全专辑 24bit / 96kHz 无损收录。
                </span>
              </div>
              <div className="type-row">
                <span className="tag">Control / 13 / 600</span>
                <span style={{ fontSize: 13, fontWeight: 600 }}>无损下载 · 已收藏 · 播放队列</span>
              </div>
              <div className="type-row">
                <span className="tag">Mono Spec / 12</span>
                <span
                  style={{
                    fontFamily: 'var(--f-mono)',
                    fontSize: 12,
                    color: 'var(--text-3)',
                    letterSpacing: '.04em',
                  }}
                >
                  FLAC 24 bits · 96kHz · 02:34 / -04:12
                </span>
              </div>
              <div className="type-row">
                <span className="tag">Overline / 11</span>
                <span
                  style={{
                    fontFamily: 'var(--f-mono)',
                    fontSize: 11,
                    letterSpacing: '.18em',
                    textTransform: 'uppercase',
                    color: 'var(--text-3)',
                  }}
                >
                  Hi-Res Audio
                </span>
              </div>
              <p className="panel__note">
                行高：标题 1.04–1.15，歌词 1.45，正文 1.6。正文最小 13px，技术读数最小 11px，不使用更小的可读文本。
              </p>
            </div>
          </section>

          {/* 04 尺度 */}
          <section className="sec">
            <p className="sec__no">04 / SCALE</p>
            <h2 className="sec__h">间距 · 圆角 · 动效</h2>
            <div className="grid2">
              <div className="panel">
                <p className="panel__t">间距 · 4pt 基准</p>
                <div id="spaceScale">
                  {SPACE_STEPS.map(([px, token]) => (
                    <div key={token} className="scale-row">
                      <span className="scale-box" style={{ width: `${px * 3}px` }} />
                      <span
                        style={{
                          fontFamily: 'var(--f-mono)',
                          fontSize: 12,
                          color: 'var(--text-2)',
                          width: 52,
                        }}
                      >
                        {px}px
                      </span>
                      <span style={{ fontFamily: 'var(--f-mono)', fontSize: 11, color: 'var(--text-3)' }}>
                        {token}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="panel">
                <p className="panel__t">圆角阶</p>
                <div className="stack-h" style={{ marginBottom: 'var(--sp-4)' }}>
                  {RADII.map((r) => (
                    <span
                      key={r}
                      style={{
                        width: 56,
                        height: 56,
                        borderRadius: `var(${r})`,
                        background: 'var(--accent-wash)',
                        border: '1px solid var(--accent-line)',
                      }}
                    />
                  ))}
                </div>
                <p className="panel__note">
                  6px → 10 → 14 → 20 → 28 → full。唱片与波形条使用圆形，卡片 20，浮层 28，胶囊用于控件。
                </p>
              </div>
              <div className="panel">
                <p className="panel__t">动效时长与缓动</p>
                <table className="tt">
                  <tbody>
                    <tr>
                      <td className="mono">--d-fast 140ms</td>
                      <td>按压、hover 反馈</td>
                    </tr>
                    <tr>
                      <td className="mono">--d-base 220ms</td>
                      <td>状态色、背景切换</td>
                    </tr>
                    <tr>
                      <td className="mono">--d-slow 360ms</td>
                      <td>歌词行、抽屉、视图</td>
                    </tr>
                    <tr>
                      <td className="mono">9s linear</td>
                      <td>唱片流光（仅装饰，可关）</td>
                    </tr>
                    <tr>
                      <td className="mono">ease-out / ease-soft</td>
                      <td>进场；退场更短</td>
                    </tr>
                  </tbody>
                </table>
                <p className="panel__note">只动 transform / opacity，不动宽高与位置，避免波形与歌词引发重排。</p>
              </div>
              <div className="panel">
                <p className="panel__t">层级 (z-index)</p>
                <table className="tt">
                  <tbody>
                    <tr>
                      <td className="mono">0</td>
                      <td>stage 背景层</td>
                    </tr>
                    <tr>
                      <td className="mono">1</td>
                      <td>app 内容</td>
                    </tr>
                    <tr>
                      <td className="mono">35</td>
                      <td>backdrop 遮罩</td>
                    </tr>
                    <tr>
                      <td className="mono">40</td>
                      <td>sheet 抽屉</td>
                    </tr>
                    <tr>
                      <td className="mono">60</td>
                      <td>toast 提示</td>
                    </tr>
                  </tbody>
                </table>
                <p className="panel__note">
                  抽屉遮罩约 55% 黑，浅色主题降为 32% 暖黑，保持前景隔离又不发闷。
                </p>
              </div>
            </div>
          </section>

          {/* 05 组件 */}
          <section className="sec">
            <p className="sec__no">05 / COMPONENTS</p>
            <h2 className="sec__h">组件与状态</h2>
            <div className="grid2">
              <div className="panel">
                <p className="panel__t">按钮</p>
                <div className="stack-h">
                  <button className="btn btn--primary" type="button">
                    <Icon name="play" />
                    <span>主要操作</span>
                  </button>
                  <button className="btn btn--ghost" type="button">
                    <Icon name="download" />
                    <span>次要操作</span>
                  </button>
                  <button className="btn btn--quiet" type="button">
                    文字操作
                  </button>
                  <button
                    className="btn btn--primary"
                    type="button"
                    disabled
                    style={{ opacity: 0.4, cursor: 'not-allowed' }}
                  >
                    禁用
                  </button>
                </div>
                <p className="panel__note">每屏仅一个 primary。禁用态同时降透明度、改光标并保留语义 disabled。</p>
              </div>

              <div className="panel">
                <p className="panel__t">图标按钮 · 常态 / hover / 激活 / 禁用</p>
                <div className="stack-h">
                  <button className="icon-btn" type="button" aria-label="随机">
                    <Icon name="shuffle" />
                  </button>
                  <button className="icon-btn is-on" type="button" aria-label="循环">
                    <Icon name="repeat" />
                  </button>
                  <button className="icon-btn" type="button" aria-label="队列">
                    <Icon name="queue" />
                  </button>
                  <button className="icon-btn icon-btn--ghost" type="button" aria-label="分享">
                    <Icon name="share" />
                  </button>
                  <button className="icon-btn" type="button" disabled aria-label="不可用">
                    <Icon name="clock" />
                  </button>
                </div>
                <p className="panel__note">44×44 命中区，激活态用「着色 + 淡底」双通道，不单靠颜色区分。</p>
              </div>

              <div className="panel">
                <p className="panel__t">主播放键 · 播放/暂停切换</p>
                <div className="stack-h">
                  <button className="play-btn is-playing" type="button" aria-label="暂停">
                    <Icon name="play" className="ico-play" />
                    <Icon name="pause" className="ico-pause" />
                  </button>
                  <button className="play-btn" type="button" aria-label="播放">
                    <Icon name="play" className="ico-play" />
                    <Icon name="pause" className="ico-pause" />
                  </button>
                </div>
                <p className="panel__note">
                  1.5px 描边的圆形键只承载播放/暂停两个图标，按状态切换；进度由音浪与队列、音乐库视图下的
                  minibar 细条承载，避免同一信息画两遍。
                </p>
              </div>

              <div className="panel">
                <p className="panel__t">技术徽标 chip</p>
                <div className="stack-h">
                  <span className="chip chip--lossless">FLAC</span>
                  <span className="chip">24 BIT</span>
                  <span className="chip">96 kHz</span>
                  <span className="chip chip--dot">Dolby Atmos</span>
                  <span className="chip">320kbps</span>
                </div>
                <p className="panel__note">无损用强调色描边+淡底，普通规格用中性底，扫一眼即可分辨音质档位。</p>
              </div>

              <div className="panel">
                <p className="panel__t">开关与滑杆</p>
                <div className="stack" style={{ gap: 'var(--sp-4)' }}>
                  <button className="switch" type="button" role="switch" aria-checked="true">
                    <span className="switch__track">
                      <span className="switch__thumb" />
                    </span>
                    <span className="switch__label">歌词显示</span>
                  </button>
                  <button className="switch" type="button" role="switch" aria-checked="false">
                    <span className="switch__track">
                      <span className="switch__thumb" />
                    </span>
                    <span className="switch__label">写真模式</span>
                  </button>
                  <div className="slider" style={{ '--p': '62%' } as CSSProperties}>
                    <div className="slider__rail">
                      <div className="slider__fill" />
                    </div>
                    <div className="slider__knob" />
                  </div>
                </div>
                <p className="panel__note">
                  滑杆 hover / focus 才显形控制点，拖动时放大；键盘 ←→ 步进 5%，Shift 加速。
                </p>
              </div>

              <div className="panel">
                <p className="panel__t">列表行 · 当前播放 / 悬停</p>
                <div style={{ margin: -8 }}>
                  <div className="row is-playing">
                    <div className="row__thumb">
                      <img src={ART.ink} alt="" />
                      <span className="eq row__eq">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span className="row__num">01</span>
                    </div>
                    <div className="row__main">
                      <div className="row__title">云海尽处</div>
                      <div className="row__meta">姜月初 · 万妖图录 · FLAC 24bit</div>
                    </div>
                    <div className="row__side">
                      <span className="chip">Hi-Res</span>
                      <span className="row__dur">4:12</span>
                    </div>
                  </div>
                  <div className="row">
                    <div className="row__thumb">
                      <img src={ART.neon} alt="" />
                      <span className="eq row__eq">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span className="row__num">02</span>
                      <button className="row__play" type="button">
                        <Icon name="play" />
                      </button>
                    </div>
                    <div className="row__main">
                      <div className="row__title">夜行高速</div>
                      <div className="row__meta">霓虹计划 · 午夜频道 · FLAC 16bit</div>
                    </div>
                    <div className="row__side">
                      <span className="row__dur">3:56</span>
                    </div>
                  </div>
                </div>
                <p className="panel__note">
                  当前行：标题转强调色 + 序号替换为均衡器动效；悬停时序号让位给播放键，减少误触。
                </p>
              </div>
            </div>
          </section>

          {/* 06 签名交互 */}
          <section className="sec">
            <p className="sec__no">06 / SIGNATURE MECHANICS</p>
            <h2 className="sec__h">三个签名元素</h2>
            <div className="grid3">
              <div className="panel">
                <p className="panel__t">① 光环唱片</p>
                <div style={{ display: 'grid', placeItems: 'center', padding: 'var(--sp-4) 0' }}>
                  <div className="disc-halo" style={{ width: 132 }}>
                    {/* 第二处唱片实例：与播放器共用 VinylDisc / useDiscSpin。
                        规范板的演示盘不在 .app.is-paused 子树里，历史上就是一直转的设计稿元素，
                        故 followPlaying={false} 保持原观感；动效开关与 reduced-motion 仍然生效 */}
                    <VinylDisc art={ART.mist} followPlaying={false} />
                  </div>
                </div>
                <p className="panel__note">
                  外环 = 品牌化进度提示；conic 流光 = 播放中；暂停时唱片与流光同时定格，唱臂抬起。
                  「写真」开关把圆碟切成 28px 圆角方形封面，隐藏纹路与唱臂，用于不想被拟物打扰的场景。
                </p>
              </div>
              <div className="panel">
                <p className="panel__t">② 声波轨道 · 两种形态</p>
                <ShowcaseWaveDemo />
                <p className="panel__note">
                  振幅来自曲目指纹，因此同一首歌的波形恒定、可作视觉记忆点；两种形态共用同一条包络。
                  已播段用强调色，游标柱轻微放大并带光晕；悬停显示时间气泡，点击/拖拽即 seek。
                  播放时包络整体做 2.4s 呼吸、竖条各自错相摆动，暂停即定格——但横向不滚动，
                  否则「拖到哪儿就是哪儿」的 slider 语义就废了。非播放视图折叠到 26px，信息不丢、密度让位。
                </p>
              </div>
              <div className="panel">
                <p className="panel__t">③ 逐字歌词</p>
                <div className="stack" style={{ gap: 10, padding: 'var(--sp-2) 0' }}>
                  <p
                    style={{
                      fontFamily: 'var(--f-display)',
                      fontSize: 15,
                      color: 'var(--text-3)',
                      opacity: 0.5,
                    }}
                  >
                    剑穗磨短了三寸
                  </p>
                  <p
                    style={{
                      fontFamily: 'var(--f-display)',
                      fontSize: 22,
                      fontWeight: 700,
                      textShadow: 'var(--ly-glow)',
                    }}
                  >
                    <span style={{ color: 'var(--accent-text)' }}>我不怕</span> 万妖都睁眼
                  </p>
                  <p style={{ fontFamily: 'var(--f-display)', fontSize: 15, color: 'var(--text-3)' }}>
                    只怕回头 无人识我名
                  </p>
                </div>
                <p className="panel__note">
                  当前行放大一档 + 光晕，前后行按距离衰减透明度；逐字模式把当前行拆成字符，
                  按行内时间比例推进着色。可切「逐行 / 静态」以关闭高频动画，配合减少动效开关。
                </p>
              </div>
            </div>
          </section>

          {/* 07 响应式 */}
          <section className="sec">
            <p className="sec__no">07 / RESPONSIVE</p>
            <h2 className="sec__h">断点与布局塌缩</h2>
            <div className="frames">
              <div className="frame">
                <div className="frame__bar">
                  <b>Desktop ≥ 1080</b>
                  <span className="frame__w">2 栏</span>
                </div>
                <div className="frame__box">
                  <div style={{ height: 26 }} />
                  <div style={{ height: 120 }} />
                  <div style={{ height: 16 }} />
                  <div style={{ height: 34 }} />
                </div>
                <p className="panel__note">唱片 42% + 歌词列并排；波形 46px；音量与音质徽标全显示。</p>
              </div>
              <div className="frame">
                <div className="frame__bar">
                  <b>Tablet 720–1080</b>
                  <span className="frame__w">1 栏</span>
                </div>
                <div className="frame__box">
                  <div style={{ height: 26 }} />
                  <div style={{ height: 96 }} />
                  <div style={{ height: 60 }} />
                  <div style={{ height: 34 }} />
                </div>
                <p className="panel__note">
                  上下堆叠，唱片缩到 min(46vw, 264px)，歌词预览限高 20vh；
                  <Mono>align-content: safe center</Mono> 保证溢出时顶部仍可达。
                </p>
              </div>
              <div className="frame">
                <div className="frame__bar">
                  <b>Mobile ≤ 720</b>
                  <span className="frame__w">单列</span>
                </div>
                <div className="frame__box">
                  <div style={{ height: 22 }} />
                  <div style={{ height: 84 }} />
                  <div style={{ height: 24 }} />
                  <div style={{ height: 40 }} />
                </div>
                <p className="panel__note">
                  分段器只留图标（但保留 aria-label），品牌只留图形标，隐藏搜索、音量、音质徽标（
                  <Mono>≤900</Mono> 起）与音浪形态开关，波形 34px，标题降到 24px。
                </p>
              </div>
              <div className="frame">
                <div className="frame__bar">
                  <b>Compact ≤ 420</b>
                  <span className="frame__w">375 校核</span>
                </div>
                <div className="frame__box">
                  <div style={{ height: 20 }} />
                  <div style={{ height: 76 }} />
                  <div style={{ height: 20 }} />
                  <div style={{ height: 38 }} />
                </div>
                <p className="panel__note">
                  快速换肤入口收进设置抽屉，分段器与传输条压缩留白；360 / 375 / 390 / 414 实测零横向溢出（
                  <Mono>scrollWidth == viewport</Mono>），音浪形态改由抽屉与 <Mono>W</Mono> 键切换。
                </p>
              </div>
            </div>
            <p className="sec__d" style={{ marginTop: 'var(--sp-6)' }}>
              外壳用 <Mono>100dvh</Mono>（<Mono>@supports</Mono> 回落 <Mono>100%</Mono>）避开移动端地址栏裁切，
              <Mono>viewport-fit=cover</Mono> + <Mono>env(safe-area-inset-*)</Mono>{' '}
              让顶栏、传输条与抽屉避开刘海和手势条；
              列表行高在「紧凑 / 标准 / 宽松」三档间切换，触摸目标始终 ≥ 44px。校核下限为 340px（传输轨 min-content 实测值），
              340 / 360 / 375 / 390 / 414 / 421 / 719 / 721 / 745 / 760 / 900 / 1024 / 1440 在两种音浪形态下均零横向溢出；320px
              起仍差 20px，未作支持。
            </p>
          </section>

          {/* 08 无障碍 */}
          <section className="sec">
            <p className="sec__no">08 / ACCESSIBILITY</p>
            <h2 className="sec__h">无障碍红线</h2>
            <div className="rule-list">
              <div className="rule">
                <span className="yes">✓</span>
                <span>
                  所有纯图标按钮带 <b>aria-label</b>；视图用 <b>role=tablist/tabpanel</b>，抽屉用{' '}
                  <b>role=dialog + aria-modal</b>。
                </span>
              </div>
              <div className="rule">
                <span className="yes">✓</span>
                <span>
                  波形与滑杆暴露 <b>role=slider</b> 与 <b>aria-valuenow / valuetext</b>，键盘可完整 seek 与调音量。
                </span>
              </div>
              <div className="rule">
                <span className="yes">✓</span>
                <span>
                  曲目切换、播放/暂停、收藏结果写入 <b>aria-live=polite</b> 状态区；toast 不抢焦点。
                </span>
              </div>
              <div className="rule">
                <span className="yes">✓</span>
                <span>
                  焦点环 2px 强调色 + 3px offset，浅深两套都可见；提供 skip-link 直达播放区。
                </span>
              </div>
              <div className="rule">
                <span className="yes">✓</span>
                <span>
                  同时响应 <b>prefers-reduced-motion</b> 与手动「减少动画」开关；唱片旋转、流光、均衡器一并定格。
                </span>
              </div>
              <div className="rule">
                <span className="yes">✓</span>
                <span>
                  音质、循环模式等状态除颜色外另有<b>图标/文字</b>通道，不单靠色彩传达。
                </span>
              </div>
              <div className="rule">
                <span className="no">✗</span>
                <span>不做仅 hover 可用的操作；不把关键控件放进嵌套滚动区。</span>
              </div>
              <div className="rule">
                <span className="no">✗</span>
                <span>不用 emoji 当图标；不混用不同描边粗细的图标；不在组件里写死 hex。</span>
              </div>
            </div>
          </section>

          {/* 09 未覆盖 */}
          <section className="sec">
            <p className="sec__no">09 / SCOPE</p>
            <h2 className="sec__h">本稿已含 / 未含</h2>
            <div className="grid2">
              <div className="panel">
                <p className="panel__t">已含（可交互）</p>
                <p className="panel__note" style={{ margin: 0 }}>
                  正在播放、全屏歌词、播放队列、音乐库四个视图；播放/暂停、上下曲、seek、音量与静音、
                  随机、三种循环、收藏、写真开关、歌词开关、按音质排序、主题与强调色、虚化强度（0–24px 满版海报 / 更大氛围虚化）、
                  动效与密度、歌词模式、音浪形态（竖条 / 波浪线）、键盘快捷键、状态持久化（localStorage）。
                </p>
              </div>
              <div className="panel">
                <p className="panel__t">未含（下一步）</p>
                <p className="panel__note" style={{ margin: 0 }}>
                  搜索与筛选结果页、歌手/专辑详情页、歌词编辑器、均衡器与音效面板、
                  播放列表管理（新建/重命名/拖拽排序）、下载与存储管理、登录与会员、
                  真实 WebAudio 输出（当前为 rAF 时钟模拟）、桌面端多窗口与系统媒体控制集成。
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
