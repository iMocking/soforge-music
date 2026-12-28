import { useCallback, useState, type CSSProperties } from 'react';
import { coverSrcOf } from '../lib/coverSrc';
import { hueOf } from '../lib/trackBridge';

/**
 * 远端封面的受控渲染：列表行 / 迷你条 / 黑胶 / 歌词页共用这一个降级口。
 *
 * 为什么需要它（缺陷来自验收侧的浏览器实测）：曲库切到真实音源后 artwork 全是指向第三方内容
 * 节点的绝对 URL。用忠实复刻后端契约的桩服务实测，会撞上两种失败形态——内容节点拒连
 * （`net::ERR_CONNECTION_REFUSED`）与后端没给 artwork。旧代码只兜了后者（不塞空 src）；
 * 前者不会回落到父盒底色：浏览器把 `<img>` 画成破图占位符（alt 为空时是一个小灰框），
 * 于是每一行缩略图、迷你条、唱片中心各留一枚。在线曲库里节点故障是常态，不是边缘情况。
 *
 * 三条口径：
 *  1. **只渲染一个根元素**：可取到的图 ⇒ `<img>`；否则 ⇒ `.cover__ph` 占位层。
 *     占位是条件渲染（元素从 DOM 里撤掉），不是 `display:none`，也不是 `onerror=this.remove()`：
 *     `display:none` 留着节点就等于留着一次已发生的请求与一个可被再次触发的坏 URL；
 *     手工 `remove()` 会把 React 的虚拟树和真实 DOM 掰开，下一次父层重渲染又把破图插回来。
 *  2. **同一实例不重试同一坏 URL**：坏 URL 记在 state 里，重渲染（进度写入、切视图回来）
 *     都不会再为它挂一次 `<img>`；换成新 URL 才重新给一次机会。
 *  3. **降级形态要可解释**：占位色相来自 `lib/trackBridge` 的 `hueOf(seed)`，与专辑面孔
 *     （`albumFaceOf().hue`）同源，所以同一曲目在图片加载成功 / 失败 / 刷新前后都是同一个颜色，
 *     不会出现「换个页面同一张专辑变个色」的漂移。占位是脱流的绝对定位层（见 styles/base.css 的
 *     `.cover__ph`），父盒尺寸早已定死（46 / 40 / 56 / 盘面 100%），因此既不塌陷也不推挤同层内容。
 */

/** 既没给 hue 也没给 seed 时的中性色相（落在冰川蓝附近，不与任何一套 accent 冲突） */
const NEUTRAL_HUE = 212;

function hueOfProp(hue: number | undefined, seed: string | undefined): number {
  const raw =
    hue !== undefined && Number.isFinite(hue)
      ? hue
      : seed && seed.trim()
        ? hueOf(seed.trim())
        : NEUTRAL_HUE;
  return ((Math.round(raw) % 360) + 360) % 360;
}

/** 两层叠色：斜向渐变定基调 + 左上高光，避免读成一坨纯色块；参数只吃 hue ⇒ 同 seed 必同色 */
function ghostPaint(h: number): string {
  const h2 = (h + 34) % 360;
  return `radial-gradient(120% 88% at 22% 16%, hsl(${h} 62% 58% / .50), transparent 60%), linear-gradient(150deg, hsl(${h} 58% 44%) 0%, hsl(${h2} 52% 31%) 62%, hsl(${h2} 46% 23%) 100%)`;
}

export interface CoverProps {
  /** 远端 artwork URL（本地打包产物的同源路径同样接受）；空/非法即走占位 */
  src?: string | null;
  /** 有 meaningful 文本（如专辑封面）⇒ 降级后占位仍带 role="img" + aria-label；空串=纯装饰 */
  alt?: string;
  /** 同时落在 <img> 与占位层上：调用点的后代选择器（`.row__thumb img` 之类）不必改名 */
  className?: string;
  style?: CSSProperties;
  /** 氛围色相种子：优先 `albumFaceOf(track).hue` */
  hue?: number;
  /** 没有现成 hue 时给曲目键（`track.id`），内部走同一个 `hueOf()` */
  seed?: string;
  /** 落在实际渲染出来的那个元素上（img 或占位），保证 `#mbArt` / `#discArt` 这类选择器不断 */
  id?: string;
}

export function Cover({ src, alt = '', className, style, hue, seed, id }: CoverProps) {
  const url = coverSrcOf(src);
  const [badUrl, setBadUrl] = useState<string | null>(null);
  /* 撤图判定是「这张 URL 洗过手」，不是「本组件洗过手」：src 换成新地址时还要再试一次 */
  const showImg = url !== '' && badUrl !== url;
  /* jsdom 不会自然触发图片错误，测试可以 fireEvent.error 也可以直接调 img.onerror(...)，
     两条路都得落到同一个降级上 ⇒ React 侧的 onError 之外再挂一份原生属性句柄。
     依赖 url 让 ref 回调随地址换人：属性句柄永远握着当前那条 src。
     同一个 setState 被两条路各打一次是幂等的，不会多渲染一次。
     记的是元素身上那条 src（事件可能比渲染晚到，届时闭包未必还作数），拿不到才退回本次渲染的 url。 */
  const bind = useCallback(
    (el: HTMLImageElement | null) => {
      if (el) el.onerror = () => setBadUrl(el.getAttribute('src') ?? url);
    },
    [url],
  );

  if (showImg) {
    return (
      <img
        ref={bind}
        id={id}
        className={className}
        src={url}
        alt={alt}
        style={style}
        onError={(ev) => setBadUrl(ev.currentTarget.getAttribute('src') ?? url)}
        data-cover="img"
      />
    );
  }

  const decorative = alt.trim() === '';
  const h = hueOfProp(hue, seed);
  return (
    <span
      id={id}
      className={className ? `cover__ph ${className}` : 'cover__ph'}
      style={{ backgroundImage: ghostPaint(h), ...style }}
      data-cover="ghost"
      data-hue={h}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : alt}
      aria-hidden={decorative ? true : undefined}
    />
  );
}
