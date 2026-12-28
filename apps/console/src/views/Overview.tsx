/* 总览：console.js:359-416（vOverview）+ 418-422（axisLabels）。
   三条只读端点的读数拼在一起看，谁的口径写谁的名字：/healthz 只回答客户端初始化没有。 */

import { Banner, CTitle, DemoChip, Icon, Kpi, Panel, Spark, SrcMark } from '../components/ui';
import { JobsTable } from '../components/JobsTable';
import { DAY_LABELS, PROVIDERS, TREND } from '../data/fixtures';
import { num } from '../lib/format';
import { demoRefresh, readDeps, runProbe } from '../lib/api';
import { sources, type State } from '../store/console';

const DEP_KEYS = ['postgres', 'redis', 'rustfs', 'login'];
const DEP_NAMES: Record<string, string> = { postgres: 'PostgreSQL', redis: 'Redis', rustfs: 'RustFS 对象存储', login: '认证服务（SMTP）' };

function AxisLabels({ data }: { data: number[] }) {
  return (
    <div className="spec-line" style={{ justifyContent: 'space-between', marginTop: '6px' }}>
      <span>{DAY_LABELS[0]}</span>
      <span>峰值 {num(Math.max(...data))}</span>
      <span>{DAY_LABELS[DAY_LABELS.length - 1]}</span>
    </div>
  );
}

export function OverviewView({ state }: { state: State }) {
  const { pref, live, users, jobs } = state;
  const c = live.stats.counts;
  const h = live.health;
  const ing = c['tracks:audius'] || 0;
  const total = c.tracksTotal || 1;
  const pct = Math.round((ing / total) * 100);
  const refresh = () => (pref.mode === 'live' ? readDeps(pref) : demoRefresh());

  return (
    <>
      <CTitle
        t="总览"
        d="把三条只读端点的读数拼在一起看：/healthz 说进程活不活，/readyz 说依赖通不通，/stats 说库里有多少。三者互不覆盖。"
        acts={[{ t: '重读三端点', icon: 'refresh', primary: true, onClick: refresh }]}
      />

      <Banner
        tone="warn"
        icon="info"
        title="/healthz 只回答「客户端初始化了吗」"
        act={
          <button type="button" className="btn btn--sm btn--ghost" data-act="probe" data-path="/readyz" onClick={() => runProbe(pref, live, state.tracks, 'GET', '/readyz')}>
            <Icon n="play" />
            探一次 /readyz
          </button>
        }
      >
        deps 的四个布尔来自构造期注入（server.go:148-158），PG 掉线但连接对象还在时它仍是 up。真要看连通性读 /readyz，它只探 PG 与 Redis，不探 RustFS。
      </Banner>

      <div className="ckpis">
        <Kpi label="已入库音频" icon="check" n={<>{num(c.ingested)}<small>条</small></>} sub="object_key 非空，可直接播自家桶" />
        <Kpi
          label="曲库镜像"
          icon="library"
          n={<>{num(c.tracksTotal)}<small>条</small></>}
          sub={
            <span className="ckpi__trend" data-dir="up">
              +{pct}% 入库率
            </span>
          }
        />
        <Kpi label="注册用户" icon="user" n={num(c.users)} sub={'含未验证邮箱 ' + users.filter((u) => !u.emailVerified).length + ' 位'} />
        <Kpi label="收藏总数" icon="heart" n={num(c.favorites)} sub="" />
        <Kpi label="出站模式" icon="globe" n={live.stats.egress} sub={live.stats.egress === 'proxy' ? '海外源经代理出网' : '国内直连，不中转'} tone={live.stats.egress === 'proxy' ? 'warn' : null} />
        <Kpi label="启用音源" icon="sparkle" n={num(h.providers.length)} sub={'可入库 ' + sources(live).filter((s) => s.ingestible).length + ' 个'} />
      </div>

      <div className="cchart">
        <Panel title="入库量 · 近 30 天" extra={<DemoChip gap="G-13" motion={pref.motion} />}>
          <div className="cspark">
            <Spark label="入库量" data={TREND.ingested} />
            <AxisLabels data={TREND.ingested} />
          </div>
          <div className="ckpi__d" style={{ marginTop: '8px' }}>后端没有时间序列端点，这条线是演示形状。真要画，得先有按日聚合。</div>
        </Panel>
        <Panel title="依赖健康">
          <div className="cdeps">
            {DEP_KEYS.map((k) => {
              const ok = !!h.deps[k];
              return (
                <div className="cdep" data-ok={ok ? 1 : 0} key={k}>
                  <Icon n={ok ? 'verified' : 'alert'} />
                  <span className="cdep__v">{DEP_NAMES[k]}</span>
                  <span className={'badge badge--' + (ok ? 'ok' : 'danger')}>{ok ? '已初始化' : '不可用'}</span>
                  <span className="cdep__k" title={'/healthz 的 deps.' + k}>deps.{k}</span>
                </div>
              );
            })}
          </div>
          <div className="cdeps" style={{ marginTop: '12px' }}>
            <div className="cdep" data-ok={1}>
              <Icon n="check" />
              <span className="cdep__v">/readyz</span>
              <span className="badge badge--ok">{live.ready.status}</span>
              <span className="cdep__k">2s 超时 Ping</span>
            </div>
          </div>
        </Panel>
      </div>

      <div className="cchart">
        <Panel title="播放量 · 近 30 天" extra={<DemoChip gap="G-13" motion={pref.motion} />}>
          <div className="cspark">
            <Spark label="播放量" data={TREND.plays} />
            <AxisLabels data={TREND.plays} />
          </div>
        </Panel>
        <Panel title="新增注册 · 近 30 天" extra={<DemoChip gap="G-13" motion={pref.motion} />}>
          <div className="cspark">
            <Spark label="新增注册" data={TREND.users} />
            <AxisLabels data={TREND.users} />
          </div>
        </Panel>
      </div>

      <Panel title="按源分布">
        <div className="cbullets">
          {PROVIDERS.map((p) => {
            const n = c['tracks:' + p.name] || 0;
            const w = Math.round((n / total) * 100);
            return (
              <div className="cbullet" data-state={p.enabled ? (p.ingestible ? 'ok' : 'warn') : 'bad'} key={p.name}>
                <div className="cbullet__t">
                  <SrcMark name={p.name} />
                  {!p.enabled && <span className="badge">未启用</span>}
                  {p.ingestible ? <span className="badge badge--accent">可入库</span> : <span className="badge">禁止整段转存</span>}
                  <b>{num(n)}</b>
                </div>
                <div className="cbullet__bar">
                  <i style={{ width: w + '%' }} />
                  <u style={{ left: Math.min(100, w + 8) + '%' }} />
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel title="最近入库作业" extra={<DemoChip gap="G-3" label="演示 · 无任务表" motion={pref.motion} />}>
        <JobsTable jobs={jobs} />
      </Panel>
    </>
  );
}
