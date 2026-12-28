/* 展示原语：DOM 结构与 class 名和 design/console 稿逐一对应——样式层是按这些名字写的，
   名字或层级漂了就等于换了一套视觉。每个组件标注它在原稿里的函数。 */

import type { ReactNode } from 'react';
import { SPRITE_SVG } from './sprite';
import { GAPS, type Gap, type Track } from '../data/fixtures';
import { brkParts, hueFor } from '../lib/format';
import { jumpToGap } from '../hooks/useView';
import { toast } from '../store/toastBus';

/* ico(n, cls) —— console.js:67 */
export function Icon({ n, cls }: { n: string; cls?: string }) {
  return (
    <svg className={cls} aria-hidden="true">
      <use href={'#i-' + n} />
    </svg>
  );
}

/* sprite.js 的注入等价物：挂在文档最前，后续 <use href="#i-…"> 直接引用 */
export function IconSprite() {
  return <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: SPRITE_SVG }} />;
}

/* brk(s) —— console.js:69，改成节点数组 */
export function Brk({ s }: { s: string }) {
  const parts = brkParts(s);
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <wbr />}
        </span>
      ))}
    </>
  );
}

/* srcMark(name) —— console.js:70-73。--h 只喂样式层的色相，不作为唯一识别通道 */
export function SrcMark({ name }: { name: string }) {
  return (
    <span className="src">
      <i style={{ ['--h' as string]: String(hueFor(name)) }} aria-hidden="true">
        {name.slice(0, 1).toUpperCase()}
      </i>
      {name}
    </span>
  );
}

/* stateBadge(t) —— console.js:80-85 */
export function StateBadge({ t }: { t: Track }) {
  if (t.objectKey) return <span className="badge badge--ok"><Icon n="check" />已入库</span>;
  if (t.source === 'meting') return <span className="badge badge--danger"><Icon n="ban" />条款不明</span>;
  if (t.source === 'itunes') return <span className="badge badge--warn"><Icon n="clock" />仅试听</span>;
  return <span className="badge"><Icon n="inbox" />仅镜像</span>;
}

export function gapById(id: string): Gap | undefined {
  return GAPS.filter((x) => x.id === id)[0];
}

/* 没有端点的动作：控件保持可见但禁用，点了给理由与缺口编号（设计稿的诚实性装置） */
export function NeedBtn({ gap, cls, icon, children, title }: { gap: string; cls: string; icon: string; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      className={cls}
      data-act="need"
      data-gap={gap}
      aria-disabled="true"
      title={title}
      onClick={(e) => {
        e.preventDefault();
        needGap(gap);
      }}
    >
      <Icon n={icon} />
      {children}
    </button>
  );
}

export function needGap(gap?: string) {
  /* 原稿同一条文案：先说是什么动作做不了，再指路「能力缺口」，不谎称成功 */
  const g = gap ? gapById(gap) : undefined;
  toast((g ? g.t + '（' + g.id + '）：后端无端点' : '这个动作后端没有端点') + ' — 见「能力缺口」', 'bad', 4600);
}

/* demoChip(gap, label) —— console.js:75-79，点了跳「能力缺口」并定位那条 */
export function DemoChip({ gap, label, motion }: { gap: string; label?: string; motion: string }) {
  const g = gapById(gap);
  return (
    <button
      type="button"
      className="badge badge--warn"
      data-act="gap"
      data-gap={gap}
      title={(g ? g.t : gap) + '（点我去能力缺口）'}
      onClick={() => jumpToGap(gap, motion)}
    >
      <Icon n="alert" />
      {label || '演示数据 · 无端点 ' + gap}
    </button>
  );
}

/* head(t, d, acts) —— console.js:439-446 */
export interface TitleAction {
  t: string;
  icon: string;
  primary?: boolean;
  gap?: string;
  onClick?: () => void;
}

export function CTitle({ t, d, acts }: { t: string; d: ReactNode; acts?: TitleAction[] }) {
  return (
    <div className="ctitle">
      <div>
        <h2 className="ctitle__h">{t}</h2>
        <p className="ctitle__d">{d}</p>
      </div>
      <div className="ctitle__act">
        {(acts || []).map((a) =>
          a.gap ? (
            <NeedBtn key={a.t} gap={a.gap} cls={'btn btn--sm ' + (a.primary ? 'btn--primary' : 'btn--ghost')} icon={a.icon}>
              {a.t}
            </NeedBtn>
          ) : (
            <button key={a.t} type="button" className={'btn btn--sm ' + (a.primary ? 'btn--primary' : 'btn--ghost')} onClick={a.onClick}>
              <Icon n={a.icon} />
              {a.t}
            </button>
          ),
        )}
      </div>
    </div>
  );
}

/* panel(title, extra, inner, flush) —— console.js:447-451 */
export function Panel({ title, extra, children, flush }: { title: string; extra?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <div className={'cpanel' + (flush ? ' cpanel--flush' : '')}>
      <div className="cpanel__head">
        <span className="cpanel__t">{title}</span>
        {extra}
      </div>
      <div className="cpanel__body">{children}</div>
    </div>
  );
}

/* 面板头右侧的「N / M 行」—— tableHTML 里那个 .cpanel__x 不在 panel() 里，单独给 */
export function PanelCount({ children }: { children: ReactNode }) {
  return <span className="cpanel__x">{children}</span>;
}

/* segBtn(group, id, label, n) —— console.js:519-523 的通用形态 */
export function SegBtn({ on, label, n, onClick }: { on: boolean; label: string; n?: number; onClick: () => void }) {
  return (
    <button type="button" className="segmented__btn" data-act="seg" aria-selected={on} onClick={onClick}>
      {label}
      {n != null && <span className="badge badge--tally">{n}</span>}
    </button>
  );
}

/* kpi(l, i, n, sub, tone) —— console.js:333-338。n / sub 在稿子里是 HTML 片段，这里收 ReactNode */
export function Kpi({ label, icon, n, sub, tone }: { label: string; icon: string; n: ReactNode; sub?: ReactNode; tone?: string | null }) {
  const body = (
    <>
      <span className="ckpi__l">
        <Icon n={icon} />
        {label}
      </span>
      <span className="ckpi__n">{n}</span>
      {sub !== undefined && <span className="ckpi__d">{sub}</span>}
    </>
  );
  return (
    <div className="ckpi" data-tone={tone || undefined}>
      {body}
    </div>
  );
}

/* spark(label, data) —— console.js:340-357。端点用定位的 HTML 圆点：画进 svg 会被 preserveAspectRatio=none 拉成椭圆 */
let sparkSeq = 0;
export function Spark({ label, data }: { label: string; data: number[] }) {
  const w = 100;
  const h = 100;
  const pad = 1.8;
  const mx = Math.max(...data);
  const mn = Math.min(...data);
  const id = 'spark-' + ++sparkSeq;
  const pts = data.map((v, i) => [pad + (i / (data.length - 1)) * (w - pad * 2), h - ((v - mn) / (mx - mn || 1)) * (h * 0.82) - h * 0.06]);
  const line = pts.map((p) => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join(' ');
  const area = line + ' ' + (w - pad).toFixed(2) + ',' + h + ' ' + pad.toFixed(2) + ',' + h;
  const last = pts[pts.length - 1];
  return (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-labelledby={id}>
        <title id={id}>
          {label}：最近 {data.length} 天，区间 {mn}–{mx}，最新 {data[data.length - 1]}
        </title>
        <polyline className="area" points={area} />
        <polyline className="line" points={line} vectorEffect="non-scaling-stroke" />
      </svg>
      <i className="cspark__dot" aria-hidden="true" style={{ left: last[0].toFixed(2) + '%', top: last[1].toFixed(2) + '%' }} />
    </>
  );
}

/* .verb —— 请求方法芯片 */
export function Verb({ m }: { m: string }) {
  return <span className="verb" data-v={m}>{m}</span>;
}

export function Empty({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <div className="empty">
      <Icon n={icon} />
      {children}
    </div>
  );
}

/* .cnote / .cnoapi__why 两种补注：一条带图标块，一条纯提示行 */
export function Note({ icon = 'info', children }: { icon?: string; children: ReactNode }) {
  return (
    <div className="cnote">
      <Icon n={icon} />
      <div>{children}</div>
    </div>
  );
}

export function Why({ icon = 'alert', children }: { icon?: string; children: ReactNode }) {
  return (
    <div className="cnoapi__why">
      <Icon n={icon} />
      <div>{children}</div>
    </div>
  );
}

/* .banner（总览 / 用户页顶部的成段说明）——console.js:367、558、562 */
export function Banner({ tone, icon, title, children, act }: { tone: 'warn' | 'danger'; icon: string; title: string; children: ReactNode; act?: ReactNode }) {
  return (
    <div className={'banner banner--' + tone}>
      <Icon n={icon} />
      <div className="banner__body">
        <div className="banner__title">{title}</div>
        {children}
        {act && <div className="banner__act">{act}</div>}
      </div>
    </div>
  );
}
