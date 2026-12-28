/* 能力缺口：console.js:636-655（vBacklog）+ 1068-1072（export-gaps）。
   这页是其它页每个禁用控件的落点，编号锚点 id="gap-G-x" 由 DemoChip 的跳转使用。 */

import { CTitle, Icon } from '../components/ui';
import { GAPS } from '../data/fixtures';
import { download, gapsCsv } from '../lib/io';
import { toast } from '../store/toastBus';
import { patchLive, type State } from '../store/console';

const PRI: Record<string, [string, string]> = { now: ['现在', 'danger'], next: ['下一步', 'warn'], later: ['以后', ''] };

export function BacklogView({ state }: { state: State }) {
  const f = state.live.gapFilter;
  const list = GAPS.filter((g) => f === 'all' || g.pri === f);
  return (
    <>
      <CTitle
        t="能力缺口"
        d="这页是设计稿的诚实性说明：成熟运营后台该有的能力里，哪些今天没有端点。稿子里对应的控件都做成禁用加编号，而不是做成点了没反应的假按钮。"
        acts={[
          {
            t: '导出清单',
            icon: 'download',
            onClick: () => {
              download('soforge-console-gaps.csv', gapsCsv());
              toast('缺口清单已导出', '');
            },
          },
        ]}
      />

      <div className="ctool" role="group" aria-label="按优先级筛选">
        {['all', 'now', 'next', 'later'].map((k) => (
          <button
            type="button"
            key={k}
            className="segmented__btn"
            data-act="gap-filter"
            data-pri={k}
            aria-selected={f === k}
            onClick={() => patchLive({ gapFilter: k })}
          >
            {k === 'all' ? '全部 ' + GAPS.length : PRI[k][0] + ' ' + GAPS.filter((g) => g.pri === k).length}
          </button>
        ))}
      </div>

      <div className="cgap">
        {list.map((g) => (
          <div className="cgap__row" data-pri={g.pri} id={'gap-' + g.id} key={g.id}>
            <div className="cgap__h">
              <Icon n="flag" />
              {g.t}
              <span className="badge">{g.area}</span>
            </div>
            <div className="cgap__d">{g.d}</div>
            <div className="cgap__e">证据 {g.e}</div>
            <div className="cgap__e" style={{ color: 'var(--accent-text)' }}>建议 {g.s}</div>
            <div className="cgap__s">
              <span className={'badge badge--' + PRI[g.pri][1]}>{PRI[g.pri][0]}</span>
              <span className="u-id">{g.id}</span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
