/* 曲库表：console.js:218-330（tableHTML / toolbarHTML / paginatorHTML / bulkHTML）
   加上 507-523 的 vLibrary 分段控件。
   结构、class、data-h（窄屏表头替代文案）与 aria-* 全部照搬——样式层就是按这套名字写的。 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CTitle, DemoChip, Icon, NeedBtn, SegBtn, StateBadge, SrcMark } from './ui';
import { download, tracksCsv } from '../lib/io';
import { ago, mmss, num } from '../lib/format';
import { NOW, PROVIDERS } from '../data/fixtures';
import { clampPage, COLS, filterSortTracks, pageCount, sliceRows } from '../lib/table';
import { refreshReadings } from '../lib/api';
import { useLayer } from '../hooks/useLayer';
import { go } from '../hooks/useView';
import { toast } from '../store/toastBus';
import { patchLive, patchPref, type DataState, type SortKey, type State } from '../store/console';

const PAGE_SIZES = [10, 20, 50, 100];

/** 原稿 refreshTracks()：与顶栏同一条 refresh 分流，所以这里补一句说明实发的是哪三条。 */
function refreshTracks(state: State) {
  refreshReadings(state.pref);
  /* /api/v1/admin/tracks 确实存在（server.go:117 / handlers_music.go:396），但稿子把 refresh 接到了
     readDeps() 上，标题里的「重读 admin/tracks」并不发这条——说明文案照实说，不冒充读了列表。 */
  if (state.pref.mode === 'live') toast('「重读」发的是 /healthz + /readyz + /stats，不含 admin/tracks；要列表原文去「请求诊断」发 GET /api/v1/admin/tracks', 'warn', 5600);
}

export function LibraryView({ state }: { state: State }) {
  const { live } = state;
  const mirror = live.filters.state === 'out';
  const seg = (kind: DataState) => patchLive({ filters: { ...live.filters, state: kind }, page: 1 });
  return (
    <>
      <CTitle
        t="曲库"
        d="admin/tracks 只返回 object_key 非空的行，按 ingested_at 倒序，limit 上限 200、没有 offset。因此这里的翻页与排序是本次抓回结果的本地行为，不是服务端游标。"
        acts={[
          { t: '重读 admin/tracks', icon: 'refresh', primary: true, onClick: () => refreshTracks(state) },
          { t: '按时间范围取全库', icon: 'history', gap: 'G-2' },
        ]}
      />
      <div className="ctool" role="group" aria-label="数据集">
        <SegBtn on={!mirror} label="已入库音频" n={state.tracks.filter((t) => t.objectKey).length} onClick={() => seg('in')} />
        <SegBtn on={mirror} label="未入库镜像" n={state.tracks.filter((t) => !t.objectKey).length} onClick={() => seg('out')} />
        <span className="ctool__sp" />
        <span className="ckbd">
          <Icon n="info" />
          镜像行来自 /catalog/tracks，后台没有对应 admin 列表端点
        </span>
      </div>
      <TrackTable kind={mirror ? 'mirror' : 'in'} state={state} />
    </>
  );
}

function TrackTable({ kind, state }: { kind: 'in' | 'mirror'; state: State }) {
  const { pref, live } = state;
  const all = filterSortTracks(state.tracks, live.q, live.filters, pref.sort);
  const total = all.length;
  const page = clampPage(live.page, total, pref.pageSize);
  const rows = sliceRows(all, page, pref.pageSize);
  const picked = Object.keys(live.selected).filter((k) => live.selected[Number(k)]).length;
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const more = useLayer<HTMLDivElement>({ wrapRef });

  const setSort = (k: SortKey) => {
    patchLive({ page: 1 });
    patchPref({ sort: pref.sort.k === k ? { k: pref.sort.k, d: -pref.sort.d } : { k, d: k === 'title' ? 1 : -1 } });
  };

  return (
    <>
      <div className="cpanel">
        <div className="cpanel__head">
          <span className="cpanel__t">{kind === 'mirror' ? '未入库镜像' : '已入库音频'}</span>
          {kind === 'mirror' && <DemoChip gap="G-2" label="本页取不到 · 由 /catalog/tracks 拼" motion={pref.motion} />}
          <span className="cpanel__x">
            {total} / {state.tracks.length} 行
          </span>
        </div>

        <Toolbar state={state} moreLayer={more} moreWrapRef={wrapRef} />

        <div className="cscroll">
          <table className="wt">
            <caption>列名在纵向滚动时保持可见；点列名切换排序方向。</caption>
            <thead>
              <tr>
                <th className="u-chk">
                  <span className="check">
                    <input
                      type="checkbox"
                      data-act="pick-page"
                      checked={rows.length > 0 && rows.every((t) => live.selected[t.id])}
                      onChange={(e) => {
                        const next = { ...live.selected };
                        rows.forEach((t) => {
                          if (e.target.checked) next[t.id] = true;
                          else delete next[t.id];
                        });
                        patchLive({ selected: next });
                      }}
                      aria-label={'全选本页 ' + rows.length + ' 条（当前筛选结果）'}
                    />
                  </span>
                </th>
                {COLS.map((c) => {
                  const on = pref.sort.k === c.k;
                  return (
                    <th key={c.k} aria-sort={on ? (pref.sort.d < 0 ? 'descending' : 'ascending') : undefined} data-static={c.sort ? undefined : ''}>
                      {c.sort ? (
                        <button type="button" data-act="sort" data-k={c.k} onClick={() => setSort(c.k as SortKey)}>
                          {c.t}
                          <Icon n="chevron-down" />
                        </button>
                      ) : (
                        <span>{c.t}</span>
                      )}
                    </th>
                  );
                })}
                <th className="u-ctl" data-static>
                  <span className="visually-hidden">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((t) => (
                  <tr
                    key={t.id}
                    data-id={t.id}
                    tabIndex={0}
                    aria-selected={!!live.selected[t.id]}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') patchLive({ sheetId: t.id });
                    }}
                  >
                    <td className="u-chk" data-h="选择">
                      <span className="check">
                        <input
                          type="checkbox"
                          data-act="pick"
                          data-id={t.id}
                          checked={!!live.selected[t.id]}
                          onChange={(e) => {
                            const next = { ...live.selected };
                            if (e.target.checked) next[t.id] = true;
                            else delete next[t.id];
                            patchLive({ selected: next });
                          }}
                          aria-label={'选择《' + t.title + '》'}
                        />
                      </span>
                    </td>
                    <td className="u-main" data-h="曲目">
                      <b>{t.title}</b>
                      <span>{t.license}</span>
                    </td>
                    <td className="u-main" data-h="专辑">
                      <b>{t.album}</b>
                      <span>{t.artist}</span>
                    </td>
                    <td data-h="源">
                      <SrcMark name={t.source} />
                    </td>
                    <td data-h="远端 ID">
                      <span className="u-id">{t.externalId}</span>
                    </td>
                    <td data-h="状态">
                      <StateBadge t={t} />
                    </td>
                    <td className="u-num" data-h="时长">{mmss(t.duration)}</td>
                    <td data-h="规格">
                      <span className="spec-line">{t.lossless ? t.bitDepth + 'bit/' + t.sampleRate / 1000 + 'kHz' : t.bitrateKbps + 'kbps'}</span>
                    </td>
                    <td className="u-num" data-h="体积">{t.objectKey ? t.sizeMB.toFixed(1) + ' MB' : '—'}</td>
                    <td className="u-num" data-h="播放">{num(t.playCount)}</td>
                    <td data-h="入库于">
                      <span className="u-id" title={t.ingestedAt || ''}>{ago(t.ingestedAt, NOW.getTime())}</span>
                    </td>
                    <td className="u-ctl">
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm icon-btn--ghost"
                        data-act="open"
                        data-id={t.id}
                        aria-label={'查看《' + t.title + '》详情'}
                        onClick={() => patchLive({ sheetId: t.id })}
                      >
                        <Icon n="chevron-right" />
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={COLS.length + 2}>
                    <div className="empty">
                      <Icon n="search" />
                      <p>这个数据集里没有符合条件的曲目。换个关键词，或清空筛选；另一个数据集在上面的分段里。</p>
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        data-act="clear-filters"
                        onClick={() => patchLive({ q: '', filters: { source: 'all', state: live.filters.state, loss: 'all' }, page: 1 })}
                      >
                        清空筛选
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <Paginator state={state} total={total} page={page} />
      </div>

      <Bulk n={picked} pageLen={rows.length} />
    </>
  );
}

function Toolbar({
  state, moreLayer, moreWrapRef,
}: {
  state: State;
  moreLayer: ReturnType<typeof useLayer<HTMLDivElement>>;
  moreWrapRef: RefObject<HTMLSpanElement | null>;
}) {
  const { pref, live } = state;
  const [q, setQ] = useState(live.q);
  const timer = useRef<number | undefined>(undefined);
  /* 切数据集或从别处清过筛选后，输入框跟回已生效的关键词（原稿靠整页 render 拿到） */
  useEffect(() => setQ(live.q), [live.filters.state]);
  const cur = filterSortTracks(state.tracks, live.q, live.filters, pref.sort);
  const pageLen = sliceRows(cur, clampPage(live.page, cur.length, pref.pageSize), pref.pageSize).length;

  const pill = (txt: string, onClear: () => void) => (
    <span className="cfilt__on">
      {txt}
      <button type="button" aria-label={'移除筛选 ' + txt} onClick={onClear}>
        <Icon n="close" />
      </button>
    </span>
  );

  return (
    <div className="ctool">
      <span className="csearch">
        <Icon n="search" />
        <input
          id="c-q"
          type="search"
          placeholder="搜标题 / 歌手 / 远端 ID / 对象键（本地过滤）"
          value={q}
          aria-label="筛选曲目"
          onChange={(e) => {
            const v = e.target.value;
            setQ(v);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => patchLive({ q: v.trim(), page: 1 }), 220);
          }}
        />
      </span>
      <label className="cfilt">
        源
        <select
          data-act="f-source"
          aria-label="按音源筛选"
          value={live.filters.source}
          onChange={(e) => patchLive({ filters: { ...live.filters, source: e.target.value }, page: 1 })}
        >
          <option value="all">全部</option>
          {PROVIDERS.map((p) => (
            <option key={p.name} value={p.name}>{p.name}</option>
          ))}
        </select>
      </label>
      <label className="cfilt">
        规格
        <select
          data-act="f-loss"
          aria-label="按音质规格筛选"
          value={live.filters.loss}
          onChange={(e) => patchLive({ filters: { ...live.filters, loss: e.target.value }, page: 1 })}
        >
          <option value="all">全部</option>
          <option value="yes">无损</option>
          <option value="no">有损</option>
        </select>
      </label>

      {!!live.q && pill('关键词：' + live.q, () => patchLive({ q: '', page: 1 }))}
      {live.filters.source !== 'all' && pill('源：' + live.filters.source, () => patchLive({ filters: { ...live.filters, source: 'all' }, page: 1 }))}
      {live.filters.loss !== 'all' && pill('规格：' + (live.filters.loss === 'yes' ? '无损' : '有损'), () => patchLive({ filters: { ...live.filters, loss: 'all' }, page: 1 }))}

      <span className="ctool__sp" />
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        data-act="export"
        onClick={() => {
          const cur = filterSortTracks(state.tracks, live.q, live.filters, pref.sort);
          download('soforge-tracks.csv', tracksCsv(cur));
          toast('导出的是当前筛选后的 ' + cur.length + ' 行（CSV）', '');
        }}
      >
        <Icon n="download" />
        导出 CSV
      </button>

      <span className="cmore" id="table-wrap" ref={moreWrapRef}>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          data-act="more-table"
          aria-haspopup="true"
          aria-expanded={moreLayer.isOpen}
          onClick={moreLayer.toggle}
        >
          <Icon n="more" />
          更多
        </button>
        <div
          className={'menu' + (moreLayer.isOpen ? ' is-open' : '')}
          id="menu-table"
          role="menu"
          aria-label="表格更多操作"
          aria-hidden={!moreLayer.isOpen}
          ref={moreLayer.ref}
        >
          <div className="menu__head">列与动作</div>
          <button type="button" className="menu__item" data-act="refresh" onClick={() => refreshTracks(state)}>
            <Icon n="refresh" />
            重读 admin/tracks
          </button>
          <button type="button" className="menu__item" data-act="pick-page-toggle" onClick={() => {
            const next = { ...live.selected };
            sliceRows(cur, clampPage(live.page, cur.length, pref.pageSize), pref.pageSize).forEach((t) => { next[t.id] = true; });
            patchLive({ selected: next });
          }}>
            <Icon n="check" />
            全选本页 {pageLen} 条
          </button>
          <button type="button" className="menu__item" data-act="goto" data-view="diag" onClick={() => go('diag', pref.motion)}>
            <Icon n="slider" />
            看这条请求的原始响应
          </button>
          <div className="menu__sep" />
          <NeedBtn gap="G-1" cls="menu__item" icon="trash">批量下架<span className="badge">G-1</span></NeedBtn>
          <NeedBtn gap="G-2" cls="menu__item" icon="history">按时间范围取全库<span className="badge">G-2</span></NeedBtn>
        </div>
      </span>
    </div>
  );
}

function Paginator({ state, total, page }: { state: State; total: number; page: number }) {
  const { pref } = state;
  const pc = pageCount(total, pref.pageSize);
  const from = total ? (page - 1) * pref.pageSize + 1 : 0;
  const to = Math.min(page * pref.pageSize, total);
  const nums: ReactNode[] = [];
  for (let i = 1; i <= pc; i++) {
    if (pc > 7 && i > 2 && i < pc - 1 && Math.abs(i - page) > 1) {
      if (i === 3 || i === pc - 2) nums.push(<span className="cpage__n" key={'e' + i}>…</span>);
      continue;
    }
    nums.push(
      <button type="button" className="cnum" key={i} data-act="page" data-n={i} aria-current={i === page ? 'true' : undefined} onClick={() => patchLive({ page: i })}>
        {i}
      </button>,
    );
  }
  return (
    <div className="cpage">
      <span className="cpage__n">
        第 {from}–{to} 条 / 共 {total} 条（本地切片）
      </span>
      <span className="cpage__sp" />
      <label className="cfilt">
        每页
        <select
          data-act="page-size"
          value={pref.pageSize}
          onChange={(e) => {
            patchPref({ pageSize: Number(e.target.value) });
            patchLive({ page: 1 });
          }}
        >
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
      </label>
      <button type="button" className="cnum" data-act="page" data-n={page - 1} disabled={page <= 1} aria-label="上一页" onClick={() => patchLive({ page: page - 1 })}>‹</button>
      {nums}
      <button type="button" className="cnum" data-act="page" data-n={page + 1} disabled={page >= pc} aria-label="下一页" onClick={() => patchLive({ page: page + 1 })}>›</button>
    </div>
  );
}

function Bulk({ n, pageLen }: { n: number; pageLen: number }) {
  return (
    <div className="cbulk" hidden={!n} role="region" aria-label="批量操作">
      <span className="cbulk__n">
        已选 {n} 项 / 本页 {pageLen} 条
      </span>
      <span className="cbulk__sp" />
      <span className="cnoapi">
        <NeedBtn gap="G-3" cls="btn btn--sm" icon="download">批量入库</NeedBtn>
        <NeedBtn gap="G-1" cls="btn btn--sm btn--danger-quiet" icon="trash">批量下架</NeedBtn>
      </span>
      <button type="button" className="btn btn--sm btn--quiet" data-act="unpick" onClick={() => patchLive({ selected: {} })}>取消选择</button>
    </div>
  );
}
