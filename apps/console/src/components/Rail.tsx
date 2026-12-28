/* 侧栏：console.js:736-747（railTop / railBottom）与 129-142（renderRail）。
   分组顺序按名册首次出现，角标是从状态算出来的活数，不是写死的。 */

import { Icon } from './ui';
import { VIEWS } from '../lib/views';
import { num } from '../lib/format';
import { type State, type ViewId } from '../store/console';

export function Rail({ view, state, onKeys, onRailToggle }: { view: ViewId; state: State; onKeys: () => void; onRailToggle: () => void }) {
  const groups: { grp: string; items: typeof VIEWS }[] = [];
  VIEWS.forEach((v) => {
    const g = groups.filter((x) => x.grp === v.grp)[0];
    if (g) g.items.push(v);
    else groups.push({ grp: v.grp, items: [v] });
  });

  return (
    <>
      <div className="crail__brand">
        <span className="brand__mark">
          <Icon n="waveform" />
        </span>
        <span className="brand__txt">
          <span className="brand__name">Soforge</span>
          <span className="brand__sub">Console</span>
        </span>
      </div>

      {groups.map((g) => (
        <div className="crail__grp" key={g.grp}>
          <div className="crail__lg">{g.grp}</div>
          {g.items.map((v) => {
            const n = v.count ? v.count(state) : null;
            return (
              <a className="cnav" href={'#/' + v.id} aria-current={v.id === view ? 'page' : undefined} title={v.t} key={v.id}>
                <Icon n={v.icon} />
                <span className="crail__txt">{v.t}</span>
                {n != null && <span className="cnav__n">{num(n)}</span>}
              </a>
            );
          })}
        </div>
      ))}

      <div className="crail__foot">
        <button type="button" className="cnav" data-act="keys" title="键盘操作 ?" onClick={onKeys}>
          <Icon n="info" />
          <span className="crail__txt">
            键盘操作 <kbd>?</kbd>
          </span>
        </button>
        <button type="button" className="cnav" data-act="rail-toggle" title="收起侧栏" onClick={onRailToggle}>
          <Icon n={state.pref.rail === 'min' ? 'chevron-right' : 'chevron-left'} />
          <span className="crail__txt">收起侧栏</span>
        </button>
      </div>
    </>
  );
}
