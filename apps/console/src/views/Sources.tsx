/* 音源：console.js:526-552（vSources）。
   这一页的诚实性装置最密：开关是只读展示，点它给 yaml 片段 + 重启指引，不假装生效。 */

import { Fragment } from 'react';
import { CTitle, Icon, NeedBtn, Note, Panel } from '../components/ui';
import { PROVIDERS } from '../data/fixtures';
import { demoRefresh, readDeps } from '../lib/api';
import { patchLive, sources, type State } from '../store/console';

export function SourcesView({ state }: { state: State }) {
  const { pref, live } = state;
  const list = sources(live);
  const attribution = list.filter((s) => s.attribution).map((s) => s.name + ': ' + s.attribution).join(' / ') || '—';

  return (
    <>
      <CTitle
        t="音源"
        d="配置真源是 config.yaml 的 music.providers 块。/sources 只读地把生效结果报出来；改这里任何一项都要改文件并重启进程。"
        acts={[{ t: '重读 /sources', icon: 'refresh', primary: true, onClick: () => (pref.mode === 'live' ? readDeps(pref) : demoRefresh()) }]}
      />
      <Note icon="alert">
        没有热更新端点（G-7）。下面的开关是<b>只读状态展示</b>，点它会给你可复制的 yaml 片段，而不是假装已生效。
      </Note>

      <div className="ckpis">
        {PROVIDERS.map((p) => (
          <div className="ckpi" data-tone={p.enabled ? (p.ingestible ? '' : 'warn') : 'bad'} key={p.name}>
            <span className="ckpi__l">
              <Icon n="globe" />
              {p.name}
            </span>
            <span style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', margin: '4px 0' }}>
              {p.enabled ? (
                <span className="badge badge--ok">
                  <Icon n="check" />
                  已启用
                </span>
              ) : (
                <span className="badge badge--danger">
                  <Icon n="ban" />
                  未启用
                </span>
              )}
              {p.ingestible ? (
                <span className="badge badge--accent">
                  <Icon n="download" />
                  可入库
                </span>
              ) : (
                <span className="badge">
                  <Icon n="clock" />
                  仅元数据/试听
                </span>
              )}
            </span>
            <span className="ckpi__d">
              {p.role} — {p.why}
            </span>
            <span className="cdep__k" style={{ margin: '6px 0 0' }}>{p.base}</span>
            <div style={{ marginTop: 'auto', paddingTop: '10px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn--sm btn--ghost" data-act="yaml" onClick={() => patchLive({ yamlDlg: p.name })}>
                <Icon n="list" />
                取 yaml 片段
              </button>
              <NeedBtn gap="G-7" cls="btn btn--sm btn--quiet" icon="slider">启停</NeedBtn>
            </div>
          </div>
        ))}
      </div>

      <Panel title="生效清单（/sources 原样）">
        <dl className="cdl">
          <dt>providers</dt>
          <dd className="mono">
            {list.map((s, i) => (
              <Fragment key={s.name}>
                {i > 0 && <br />}
                {s.name + ' ingestible=' + s.ingestible}
              </Fragment>
            ))}
          </dd>
          <dt>lyrics</dt>
          <dd className="mono">{PROVIDERS.filter((p) => p.name === 'lrclib').length ? 'lrclib' : '—'}</dd>
          <dt>egress</dt>
          <dd className="mono">{live.stats.egress} · timeout_seconds=15（入库另按 max(该值, 10min)）</dd>
          <dt>attribution</dt>
          <dd className="mono">{attribution}</dd>
        </dl>
      </Panel>
    </>
  );
}
