/* 结果卡：console.js:855-866 的 resultHTML 与 620-633 的 probeHTML。
   两层的 data-state 语义不同：入库卡由代码给出（bad/skip/成功），探针卡按状态码推。
   JSON 体与提示文案里的行内标记走 lib/highlight 的节点化等价物，不经 innerHTML。 */

import { Icon } from './ui';
import { inlineMarkup, jsonHighlight } from '../lib/highlight';
import type { IngestResult, ProbeResult } from '../store/console';

function msgTone(kind: string) {
  return kind === 'bad' ? 'danger' : kind === 'skip' ? 'warn' : 'ok';
}

export function ResultCard({ r }: { r: IngestResult }) {
  const body = r.data ? JSON.stringify({ data: r.data }, null, 2) : JSON.stringify({ error: r.msg, code: r.code, details: null }, null, 2);
  return (
    <div className="cresult" data-state={r.kind || ''}>
      <div className="ccode">
        <span className="ccode__http">HTTP {r.http}</span>
        {!!r.code && <span className="ccode__env">code={r.code}</span>}
        <span className={'badge badge--' + msgTone(r.kind)}>{r.msg}</span>
      </div>
      {r.http === 502 && (
        <div className="spec-line">
          <Icon n="alert" />
          <span>注意：codeFor 没有 502 分支，信封里的 code 是 <code>internal_error</code>——按 code 分支会把上游故障当自家 bug（见 AGENTS.md 陷阱）。</span>
        </div>
      )}
      <dl className="cresult__n">
        <dt>请求体</dt>
        <dd className="mono">{String(r.req).slice(0, 240)}</dd>
      </dl>
      <pre className="cjson">{jsonHighlight(body)}</pre>
      {!!r.extra && <div className="field__hint">{r.extra}</div>}
    </div>
  );
}

export function ProbeCard({ p }: { p: ProbeResult }) {
  const cls = p.http >= 500 ? 'bad' : p.http >= 400 ? 'skip' : '';
  return (
    <div className="cresult" data-state={cls}>
      <div className="ccode">
        <span className="verb" data-v={p.m}>{p.m}</span>
        <span className="cprobe__path">{p.path}</span>
        <span className="ccode__http">HTTP {p.http}</span>
        {!!p.code && <span className="ccode__env">code={p.code}</span>}
        <span className="ccode__env">{p.ms} ms</span>
      </div>
      <div className="spec-line">
        {p.reqId ? (
          <>
            X-Request-Id <span className="mono">{p.reqId}</span>
          </>
        ) : (
          '本次未取到 X-Request-Id'
        )}
        {' · '}
        {p.enveloped ? (p.http >= 400 ? '信封走错误分支 {error,code,details}' : '信封走成功分支 {data:…}') : '不套 data 信封（/healthz、/readyz、/tracks/:id/stream）'}
      </div>
      <pre className="cjson">{jsonHighlight(p.body)}</pre>
      {!!p.hint && (
        <div className="cnoapi__why">
          <Icon n="info" />
          <div>{inlineMarkup(p.hint)}</div>
        </div>
      )}
    </div>
  );
}
