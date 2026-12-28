/* 曲目详情抽屉：console.js:752-794（openSheet）+ 1050-1058（prev/next-row）+ 1160-1166（stream）。
   抽屉挂在视图之外、随 live.sheetId 开合，和稿子一样切视图不重建这层，焦点陷阱才守得住。 */

import { Fragment, useEffect } from 'react';
import { Icon, NeedBtn, StateBadge, Why } from './ui';
import { jsonHighlight } from '../lib/highlight';
import { copyText } from '../lib/io';
import { runProbe } from '../lib/api';
import { toast } from '../store/toastBus';
import { useLayer } from '../hooks/useLayer';
import { filterSortTracks } from '../lib/table';
import { trackById, patchLive, type State } from '../store/console';

export function TrackSheet({ state }: { state: State }) {
  const { pref, live, tracks } = state;
  /* Esc 只改 layer 内部的开合态，抽屉是随 live.sheetId 渲染的，所以 onClose 里要把状态一起清掉：
     否则遮罩（按 live 算 is-open）会留在屏幕上挡住整页。 */
  const layer = useLayer<HTMLElement>({ onClose: () => patchLive({ sheetId: null }) });
  const t = trackById(tracks, live.sheetId);
  const open = layer.open;
  const close = layer.close;

  useEffect(() => {
    if (live.sheetId != null) open();
    else close();
  }, [live.sheetId, open, close]);

  /* 上/下一行走的是曲库当前筛选结果的顺序（稿子同样用 rows()），不是本地 id 的加减 */
  const step = (dir: 1 | -1) => {
    const all = filterSortTracks(tracks, live.q, live.filters, pref.sort);
    let cur = -1;
    all.forEach((x, i) => { if (x.id === live.sheetId) cur = i; });
    const next = all[Math.min(all.length - 1, Math.max(0, cur + (cur < 0 ? 0 : dir)))];
    if (next) patchLive({ sheetId: next.id });
  };

  const stream = () => {
    if (!t) return;
    const mode = t.objectKey ? 'vault' : t.source === 'itunes' ? 'redirect' : 'proxy';
    runProbe(pref, live, tracks, 'GET', '/api/v1/tracks/' + t.externalId + '/stream?source=' + t.source);
    toast('流模式 ' + mode + '（X-Stream-Mode）：' + (mode === 'vault' ? '读自家桶对象' : mode === 'redirect' ? '302 回上游' : '中转拉流'), '', 4600);
  };

  const fields: [string, string][] = t
    ? [
        ['source', String(t.source)],
        ['externalId', String(t.externalId)],
        ['title', String(t.title)],
        ['artist', String(t.artist)],
        ['album', String(t.album)],
        ['duration', t.duration + ' s'],
        ['artworkUrl', String(t.artworkUrl)],
        ['license', String(t.license)],
        ['attribution', t.attribution || '—'],
        ['sourceUrl', String(t.sourceUrl)],
        ['objectKey', t.objectKey || '（空，未转存）'],
        ['ingestedAt', t.ingestedAt || '—'],
        ['previewOnly', String(t.previewOnly)],
        ['bitrateKbps', String(t.bitrateKbps)],
        ['lossless', String(t.lossless)],
        ['playCount', String(t.playCount)],
        ['createdAt', String(t.createdAt)],
        ['updatedAt', String(t.updatedAt)],
      ]
    : [];

  return (
    <aside
      className={'sheet sheet--wide' + (layer.isOpen ? ' is-open' : '')}
      id="sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sheet-title"
      aria-hidden={!layer.isOpen}
      ref={layer.ref}
    >
      <div className="sheet__head">
        <h2 className="sheet__title" id="sheet-title">{t ? t.title : '曲目详情'}</h2>
        <button type="button" className="icon-btn icon-btn--sm" data-close onClick={() => patchLive({ sheetId: null })} style={{ marginLeft: 'auto' }} aria-label="关闭详情抽屉">
          <Icon n="close" />
        </button>
      </div>

      {t && (
        <>
          <div className="sheet__body">
            <div className="sheet__hd">
              <div style={{ minWidth: 0 }}>
                <span className="u-id">
                  本地 id {t.id} · {t.source}/{t.externalId}
                </span>
              </div>
              <span style={{ marginLeft: 'auto' }}>
                <StateBadge t={t} />
              </span>
            </div>

            <div className="sheet__group">
              <div className="sheet__legend">落库行（store.Track）</div>
              <dl className="cdl">
                {fields.map(([k, v]) => (
                  <Fragment key={k}>
                    <dt>{k}</dt>
                    <dd className="mono">{v}</dd>
                  </Fragment>
                ))}
              </dl>
            </div>

            <div className="sheet__group">
              <div className="sheet__legend">两套键名，别混</div>
              <div className="cnote">
                <Icon n="alert" />
                <div>
                  拼流地址要用 <code>externalId</code> + <code>source</code>：
                  <code>/api/v1/tracks/{t.externalId}/stream?source={t.source}</code>。 用落库主键 {t.id} 会 404。
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
                <button type="button" className="btn btn--sm btn--ghost" data-act="stream" onClick={stream}>
                  <Icon n="play" />
                  探一次流模式
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--quiet"
                  data-act="copy"
                  onClick={() => copyText(t.objectKey || t.sourceUrl, '已复制到剪贴板')}
                >
                  <Icon n="list" />
                  复制{t.objectKey ? '对象键' : '上游链接'}
                </button>
              </div>
            </div>

            <div className="sheet__group">
              <div className="sheet__legend">原始 JSON</div>
              <pre className="cjson">{jsonHighlight(JSON.stringify(t, null, 2))}</pre>
            </div>

            <div className="sheet__group">
              <div className="sheet__legend">危险动作</div>
              <div className="cnoapi">
                <NeedBtn gap="G-1" cls="btn btn--sm btn--danger-quiet" icon="trash">下架这条音频</NeedBtn>
                <Why icon="alert">
                  没有删除端点，且库里不存字节数，删了也无从对账（<code>G-1</code>、<code>G-9</code>）。 现在只能人工进桶删对象再手工改 <code>object_key</code>。
                </Why>
              </div>
            </div>
          </div>

          <div className="sheet__ft">
            <button type="button" className="btn btn--sm btn--ghost" data-act="prev-row" onClick={() => step(-1)}>
              <Icon n="prev" />
              上一行
            </button>
            <button type="button" className="btn btn--sm btn--ghost" data-act="next-row" onClick={() => step(1)}>
              <Icon n="next" />
              下一行
            </button>
            <span className="csp" />
            <button type="button" className="btn btn--sm btn--quiet" data-close onClick={() => patchLive({ sheetId: null })}>关闭</button>
          </div>
        </>
      )}
    </aside>
  );
}
