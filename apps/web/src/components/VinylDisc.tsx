import { useRef, type CSSProperties } from 'react';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { useDiscSpin } from '../hooks/useDiscSpin';

/**
 * 黑胶唱片：外层 `.disc` 只负责圆形裁剪 / 底色 / 阴影（静态绘制），
 * 内层 `.disc__spin` 承载「封面 + 纹路 + 中心标贴」这一张纹理并由 WAAPI 旋转
 * （见 hooks/useDiscSpin.ts 的分层理由）。
 *
 * 中心标贴 `.disc__label` 是唱片中心的厂牌贴纸，画的就是顶栏那枚品牌标志
 * （accent → accent-2 渐变底 + `#i-waveform`）。它**必须留在旋转层内部**：
 * 波形符号是非对称图形，跟唱片一起转才看得出在转——这正是它存在的目的，
 * 所以早先「同心圆轴标转不转视觉等价 → 挂旋转层外」的结论对它已不成立。
 * 代价可以忽略：它是纯静态绘制（无 animation、无 filter），只是被父层 rotate
 * 带着走的一块纹理，不会把 `.disc__spin` 的合成层打回主线程。
 * DOM 序排在 `.disc__grooves` 之后 → 同层的 overlay 混色只作用于封面，不会把标贴洗白。
 *
 * 封面走 Cover：远端 artwork 缺席，或给了 URL 但那个内容节点连不上（验收侧实测过
 * `net::ERR_CONNECTION_REFUSED`）时，旋转层的第一个槽位由「按 hue 派生的盘面占位」顶上，
 * 而不是留一枚破图。占位与 `<img>` 同为旋转层的首个子元素、同为静态绘制（CSS 只给它 opacity），因此
 *   · 绘制序仍是 [封面, .disc__grooves, .disc__label]，
 *   · `.disc__spin` 的 WAAPI 动画与 will-change 不受影响，
 *   · 撤下封面也不会让旋转层塌掉（它是 inset:0 的绝对定位盒）。
 *
 * 播放器与规范板共用这一个组件，旋转逻辑只有一份。
 */
export interface VinylDiscProps {
  /** 封面 URL；本地打包产物是同源路径。缺席 / 取不到 ⇒ 画色相占位盘，不再是空 src */
  art?: string | null;
  alt?: string;
  /** 外层 .disc 的 id（播放器需要 #disc 供既有选择器/测试定位） */
  id?: string;
  /** 封面槽位的 id（播放器为 #discArt）：图与占位共用，选择器不因降级而断 */
  imgId?: string;
  /** 追加在外层 .disc 上的类名 */
  className?: string;
  style?: CSSProperties;
  /** true：跟随 store.playing 定格（播放器）；false：演示盘恒定旋转（规范板） */
  followPlaying?: boolean;
  /** 盘面占位的氛围色相（一般来自 albumFaceOf(track).hue） */
  hue?: number;
  /** 没有现成 hue 时的种子（曲目键），与 hueOf() 同源 */
  seed?: string;
}

export function VinylDisc({
  art,
  alt = '',
  id,
  imgId,
  className,
  style,
  followPlaying = true,
  hue,
  seed,
}: VinylDiscProps) {
  const spinRef = useRef<HTMLDivElement>(null);
  useDiscSpin(spinRef, { followPlaying });

  return (
    <div className={className ? `disc ${className}` : 'disc'} id={id} style={style}>
      <div className="disc__spin" ref={spinRef}>
        {/* 旋转层的第一个子元素 = 封面槽位（图 / 占位二选一，见组件头的绘制序说明） */}
        <Cover id={imgId} src={art} alt={alt} hue={hue} seed={seed} />
        <span className="disc__grooves" />
        {/* 厂牌标贴在旋转层内 → 随唱片一起转（结构前提，勿移出） */}
        <span className="disc__label" aria-hidden="true">
          <Icon name="waveform" />
        </span>
      </div>
    </div>
  );
}
