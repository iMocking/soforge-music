/* 入库：console.js:454-503（vIngest）+ 1079-1111（fill / fill-sample / fill-veto）
   + 1210-1216（提交）+ 821-854（runIngest 状态机）。
   表单草稿与结果卡都存在 live 里，切视图不丢——原稿靠 DOM 常驻，重渲染就没了。 */

import { CTitle, Icon, Note, Panel, SrcMark } from '../components/ui';
import { ResultCard } from '../components/ResultCard';
import { PROVIDERS } from '../data/fixtures';
import { simulateIngest } from '../lib/demo';
import { toast } from '../store/toastBus';
import { backfillTrack, patchLive, setIngestForm, type State } from '../store/console';
import { go } from '../hooks/useView';

const SAMPLE = {
  source: 'audius', id: '3QkRc2Hn8wLd', title: '雪线', artist: 'OPAL', album: '液态深渊',
  duration: 309, artworkUrl: 'https://art.soforge.dev/audius/3QkRc2Hn8wLd.jpg',
  license: 'Open Music License 1.1', attribution: 'via Audius (Open Music License)',
  sourceUrl: 'https://audius.soforge.dev/track/3QkRc2Hn8wLd', previewOnly: false, bitrateKbps: 0, lossless: true,
};

const VETO = {
  source: 'itunes', id: '1490053312', title: 'Ring of Light', artist: 'Aurora Field',
  album: 'Nightline Sessions', duration: 317, previewOnly: true, bitrateKbps: 128, lossless: false,
};

export function IngestView({ state }: { state: State }) {
  const { pref, live, tracks } = state;
  const can = PROVIDERS.filter((p) => p.enabled && p.ingestible).map((p) => p.name);
  const cand = tracks.filter((t) => !t.objectKey);
  const f = live.ingForm;
  const err = live.ingErr;

  const fill = (t: (typeof cand)[number]) => {
    setIngestForm({
      src: t.source,
      id: t.externalId,
      json: JSON.stringify(
        {
          source: t.source, id: t.externalId, title: t.title, artist: t.artist, album: t.album,
          duration: t.duration, artworkUrl: t.artworkUrl, license: t.license, attribution: t.attribution,
          sourceUrl: t.sourceUrl, previewOnly: t.previewOnly, bitrateKbps: t.bitrateKbps, lossless: t.lossless,
        },
        null, 2,
      ),
    });
    patchLive({ ingest: null, ingErr: '' });
    toast('已把候选填进表单，改完再点入库', '');
  };

  const run = () => {
    if (!f.json.trim()) {
      patchLive({ ingErr: '要贴一段曲目 JSON' });
      return;
    }
    patchLive({ ingErr: '', ingestBusy: true });
    setTimeout(() => {
      const out = simulateIngest(f.json, tracks);
      patchLive({ ingestBusy: false, ingest: out.result });
      /* 命中已有行就回填曲库行：侧栏计数与入库列表跟着动（原稿就地改 D.tracks 后只重画侧栏） */
      if (out.backfill) backfillTrack(out.backfill.id, out.backfill.patch);
    }, 900);
  };

  return (
    <>
      <CTitle
        t="入库"
        d="ingest 是唯一把外部音频写进自家桶的入口，强制作许可校验。它是同步请求：一条几十 MB 的音频会占住这次 HTTP 到 10 分钟量级。"
        acts={[{ t: '查看端点契约', icon: 'slider', onClick: () => go('diag', pref.motion) }]}
      />

      <Note icon="info">
        <b>先定条款，再决定 Ingestible()。</b>界面上可点入库的只有许可允许的源：{can.join('、')}。其余源的按钮禁用并写明原因，而不是点了以后回一句「失败」。
      </Note>

      <Panel title="单条入库">
        <div className="cform">
          <div className="cform__row">
            <label className="field">
              <span className="field__label">音源 source</span>
              <span className="select__wrap">
                <select
                  className="select"
                  id="in-source"
                  value={f.src}
                  onChange={(e) => setIngestForm({ src: e.target.value })}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.name} value={p.name} disabled={!p.enabled}>
                      {p.name}
                      {p.enabled ? '' : '（未启用）'}
                    </option>
                  ))}
                </select>
                <Icon n="chevron-down" />
              </span>
              <span className="field__hint">未启用的源在后端会直接 400「音源 %q 未启用」。</span>
            </label>
            <label className="field">
              <span className="field__label">远端 ID（source 内唯一）</span>
              <input
                className="field__input"
                id="in-id"
                placeholder="例：3QkR7mVdLpQw"
                autoComplete="off"
                value={f.id}
                onChange={(e) => setIngestForm({ id: e.target.value })}
              />
              <span className="field__hint">对应请求体里的 id；落库后它会变成 externalId。</span>
            </label>
          </div>

          <label className={'field' + (err ? ' is-invalid' : f.json.trim() ? ' is-valid' : '')}>
            <span className="field__label">完整曲目 JSON（后端按它判许可）</span>
            <textarea
              className="field__input"
              id="in-json"
              rows={6}
              spellCheck={false}
              aria-label="曲目 JSON"
              aria-invalid={!!err}
              value={f.json}
              onChange={(e) => setIngestForm({ json: e.target.value })}
              onKeyDown={(e) => {
                if ((e.target as HTMLElement).id === 'in-json' && (e.ctrlKey || e.metaKey) && e.key === 'Enter') run();
              }}
            />
            <span className="field__err">
              <Icon n="alert" />
              <span>{err}</span>
            </span>
            <span className="field__hint">至少要有 source 与 id；previewOnly 与许可字段决定能不能整段转存。缺字段会 400。</span>
          </label>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn--primary"
              id="in-run"
              aria-busy={live.ingestBusy || undefined}
              disabled={live.ingestBusy}
              onClick={run}
            >
              {live.ingestBusy ? (
                <>
                  <i className="btn__spin" aria-hidden="true" />
                  <span>拉流并写桶…</span>
                </>
              ) : (
                <>
                  <Icon n="download" />
                  入库这一条
                </>
              )}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              data-act="fill-sample"
              onClick={() => {
                setIngestForm({ src: 'audius', id: '3QkRc2Hn8wLd', json: JSON.stringify(SAMPLE, null, 2) });
                patchLive({ ingest: null, ingErr: '' });
              }}
            >
              <Icon n="sparkle" />
              填一段合法示例
            </button>
            <button
              type="button"
              className="btn btn--quiet btn--sm"
              data-act="fill-veto"
              onClick={() => {
                setIngestForm({ src: 'itunes', id: '1490053312', json: JSON.stringify(VETO, null, 2) });
                patchLive({ ingest: null, ingErr: '' });
              }}
            >
              <Icon n="ban" />
              填一段会被拒的（itunes）
            </button>
          </div>

          <div id="in-out">{live.ingest && <ResultCard r={live.ingest} />}</div>
        </div>
      </Panel>

      <Panel title="候选（搜索结果里挑，而不是手抄 ID）">
        <div className="cscroll" style={{ maxHeight: '420px' }}>
          <table className="wt">
            <thead>
              <tr>
                {['曲目', '源', '许可', '入库可行性', '动作'].map((h) => (
                  <th data-static key={h}>
                    <span>{h}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cand.map((t) => {
                const p = PROVIDERS.filter((x) => x.name === t.source)[0];
                const ok = !!(p && p.enabled && p.ingestible);
                return (
                  <tr key={t.id}>
                    <td className="u-main">
                      <b>{t.title}</b>
                      <span>
                        {t.artist} · {t.album}
                      </span>
                    </td>
                    <td>
                      <SrcMark name={t.source} />
                    </td>
                    <td>
                      <span className="u-id">{t.license}</span>
                    </td>
                    <td>
                      {ok ? (
                        <span className="badge badge--ok">
                          <Icon n="check" />
                          允许转存
                        </span>
                      ) : (
                        <span className="badge badge--danger">
                          <Icon n="ban" />
                          {p && p.enabled ? '条款禁止' : '源未启用'}
                        </span>
                      )}
                    </td>
                    <td className="u-ctl">
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        data-act="fill"
                        aria-disabled={!ok || undefined}
                        onClick={() => {
                          /* 原稿把 aria-disabled 一律路由到「后端无端点」的兜底文案，这里按真实拒绝原因说 */
                          if (!ok) {
                            toast((p && p.enabled ? t.title + '：条款禁止整段转存，不能入库' : t.title + '：源 ' + t.source + ' 未启用，不能入库') + ' — 表单不预填', 'bad', 4600);
                            return;
                          }
                          fill(t);
                        }}
                      >
                        <Icon n="download" />
                        填入
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
