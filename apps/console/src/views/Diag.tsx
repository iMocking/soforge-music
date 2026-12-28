/* 请求诊断：console.js:582-619（vDiag / logHTML）+ 1112-1130（probe / pb-go / pick-api）。
   探针卡是活读数：它显示的是上一次真发过（或演示分支跑出）的那次往返，不是表单里的草稿。 */

import { useEffect, useState } from 'react';
import { Brk, CTitle, DemoChip, Empty, Icon, Panel, Verb } from '../components/ui';
import { ProbeCard } from '../components/ResultCard';
import { inlineMarkup } from '../lib/highlight';
import { API, LOGS } from '../data/fixtures';
import { runProbe } from '../lib/api';
import { toast } from '../store/toastBus';
import { type State } from '../store/console';

const HEADS = ['方法', '路径', '凭据', '信封', '成功返回', '要点', '出处'];
const METHODS = ['GET', 'POST', 'DELETE'];

export function DiagView({ state }: { state: State }) {
  const { pref, live, tracks } = state;
  const [m, setM] = useState('GET');
  const [path, setPath] = useState('/api/v1/admin/tracks?limit=20');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  /* 探针落回 live.probe 即结束，两条模式共用同一条收尾路径（原稿是 finish() 里手动撤 busy） */
  useEffect(() => setBusy(false), [live.probe]);

  const send = () => {
    if (path.charAt(0) !== '/') {
      toast('路径要以 / 开头，探针不会替你补 /api/v1', 'bad');
      return;
    }
    if (body) {
      try {
        JSON.parse(body);
      } catch (e) {
        toast('请求体不是合法 JSON：' + (e instanceof Error ? e.message : String(e)), 'bad');
        return;
      }
      if (m === 'GET') {
        toast('GET 带请求体没有意义，先把方法改成 POST', 'warn');
        return;
      }
    }
    setBusy(true);
    runProbe(pref, live, tracks, m, path, body || undefined);
  };

  return (
    <>
      <CTitle
        t="请求诊断"
        d="把一次后台请求的形制摊开看：状态码、X-Request-Id、是否套 data 信封、错误 code。响应信封按状态码分支，只看 code 会把 502 误读成 internal_error。"
        acts={[{ t: '跑一次 /healthz', icon: 'play', onClick: () => runProbe(pref, live, tracks, 'GET', '/healthz') }]}
      />

      <Panel title="发一条请求">
        <div className="cprobe">
          <div className="cprobe__req">
            <label className="cfilt">
              方法
              <select value={m} onChange={(e) => setM(e.target.value)}>
                {METHODS.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <input
              className="field__input"
              style={{ flex: '1 1 320px', height: '32px', fontFamily: 'var(--f-mono)', fontSize: '12px' }}
              value={path}
              aria-label="请求路径"
              onChange={(e) => setPath(e.target.value)}
            />
            <input
              className="field__input"
              style={{ flex: '1 1 200px', height: '32px', fontFamily: 'var(--f-mono)', fontSize: '12px' }}
              placeholder="请求体 JSON（GET 留空）"
              aria-label="请求体 JSON"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <button type="button" className="btn btn--sm btn--primary" aria-busy={busy || undefined} disabled={busy} onClick={send}>
              {busy ? (
                <>
                  <i className="btn__spin" aria-hidden="true" />
                  <span>发送中</span>
                </>
              ) : (
                <>
                  <Icon n="play" />
                  发送
                </>
              )}
            </button>
          </div>

          <div className="cform__row" style={{ gap: '8px' }}>
            {API.map((a) => (
              <button
                type="button"
                key={a.m + a.p}
                className="btn btn--sm btn--ghost"
                style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                data-act="pick-api"
                onClick={() => {
                  setM(a.m);
                  setPath(a.p.replace('{id}', '1041').replace(':userId', '12').replace(':id', '3QkRc2Hn8wLd'));
                  setBody('');
                  toast(a.note, '', 5200);
                }}
              >
                <Verb m={a.m} />
                <span className="u-id">{a.p}</span>
              </button>
            ))}
          </div>

          <div id="pb-out">
            {live.probe ? (
              <ProbeCard p={live.probe} />
            ) : (
              <Empty icon="slider">
                <p>还没有发过请求。挑一条上面的端点，或先补上令牌与 API 地址。</p>
              </Empty>
            )}
          </div>
        </div>
      </Panel>

      <Panel title="端点真值表">
        <div className="cscroll" style={{ maxHeight: 'none' }}>
          <table className="wt">
            <thead>
              <tr>
                {HEADS.map((h) => (
                  <th data-static key={h}>
                    <span>{h}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {API.map((a) => (
                <tr key={a.m + a.p}>
                  <td>
                    <Verb m={a.m} />
                  </td>
                  <td>
                    <span className="u-id">
                      <Brk s={a.p} />
                    </span>
                    <div className="spec-line">{a.q}</div>
                  </td>
                  <td>
                    {a.auth === 'admin' ? (
                      <span className="badge badge--accent">
                        <Icon n="shield" />
                        admin
                      </span>
                    ) : a.auth === 'user' ? (
                      <span className="badge">
                        <Icon n="user" />
                        任意登录
                      </span>
                    ) : (
                      <span className="badge">
                        <Icon n="globe" />
                        公开
                      </span>
                    )}
                  </td>
                  <td>
                    {a.env ? (
                      <span className="u-id">{'{"data":…}'}</span>
                    ) : (
                      <span className="badge badge--warn">
                        <Icon n="alert" />
                        裸 JSON
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="u-id">{a.ok}</span>
                  </td>
                  <td style={{ whiteSpace: 'normal', maxWidth: '380px' }}>{a.note}</td>
                  <td>
                    <span className="u-id">
                      <Brk s={a.src} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="后端日志摘录（stdout，非端点）" extra={<DemoChip gap="G-12" label="演示摘录 · 无日志查询端点" motion={pref.motion} />}>
        <div className="clog">
          {LOGS.map((l, i) => (
            <div className="clog__row" data-lv={l.lv} key={l.t + i}>
              <span className="clog__t">{l.t}</span>
              <span className="clog__lv">{l.lv}</span>
              <span className="clog__m">{inlineMarkup(l.m)}</span>
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}

