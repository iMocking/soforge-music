/* 真实请求：console.js:869-913 的 probe() 与 961-980 的 readDeps()。
   演示态走 lib/demo.ts 的分支表，实连态直接打 pref.base——后端默认 security.allow_origins 为空
   （config.go:58-59 注释：空＝放行所有来源，只该出现在本地开发），所以 dev 下跨源能通，
   不需要额外代理；一旦生产写死白名单，就要把本站加进去或改用 Vite 代理。 */

import { STATS, type Track } from '../data/fixtures';
import { hhmm } from './format';
import { demoResp } from './demo';
import { toast } from '../store/toastBus';
import { patchLive, type Live, type ProbeResult, type Pref, type SourceRow } from '../store/console';

const CORS_HINT =
  '跨源被拒时，把本站地址加进 config.yaml 的 security.allow_origins，或改用 Vite 代理（apps/console 已把 /api 转到 127.0.0.1:9000）。';

function authHeaders(pref: Pref, withBody: boolean): Record<string, string> {
  const heads: Record<string, string> = { Accept: 'application/json' };
  if (withBody) heads['Content-Type'] = 'application/json';
  if (pref.token) heads.Authorization = 'Bearer ' + pref.token;
  return heads;
}

function finishProbe(m: string, path: string, t0: number, http: number, obj: unknown, reqId: string, enveloped: boolean, hint: string) {
  const p: ProbeResult = {
    m,
    path,
    http,
    ms: Date.now() - t0,
    code: (obj && typeof obj === 'object' && 'code' in obj ? (obj as { code?: string }).code : undefined),
    reqId,
    enveloped,
    body: JSON.stringify(obj, null, 2),
    hint: hint || '',
  };
  patchLive({ probe: p });
  return p;
}

/** 探针：演示态延迟 260ms 模拟一次往返，实连态发真请求；两条路都把结果写进 live.probe。 */
export function runProbe(pref: Pref, live: Live, tracks: Track[], method: string, path: string, body?: string) {
  const t0 = Date.now();
  if (pref.mode === 'demo' || !pref.base) {
    setTimeout(() => {
      const r = demoResp(pref, live, tracks, method, path, body);
      const reqId = 'demo-' + Math.floor(Math.random() * 1e6).toString(16);
      finishProbe(method, path, t0, r.http, r.obj, reqId, r.env,
        r.hint
          ? r.hint
          : r.http === 401
            ? '<b>401 = 没带凭据</b>（不是权限不够）。演示模式没设令牌，所以 admin 端点被鉴权层先拦下。'
            : r.env
              ? ''
              : '/healthz 与 /readyz 是裸 JSON，取值路径与信封端点不同。');
    }, 260);
    return;
  }
  fetch(pref.base + path, { method, headers: authHeaders(pref, !!body), body: body || undefined })
    .then((res) =>
      res.text().then((txt) => {
        let obj: unknown;
        try {
          obj = JSON.parse(txt);
        } catch {
          obj = { raw: txt.slice(0, 600) };
        }
        const env = !!(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, 'data'));
        finishProbe(method, path, t0, res.status, env ? (obj as { data: unknown }).data : obj, res.headers.get('X-Request-Id') || '', env,
          res.status === 401
            ? '<b>401 是「没带凭据」</b>，403 才是「带了但 role 不对」。先确认令牌与 admin_emails。'
            : res.status === 403
              ? '<b>403 = RBAC 拒绝</b>：策略只放行 role=admin 打 /api/v1/admin/*（rbac.go:63）。旧令牌里的 role 声明不会因为你刚被提权而变，重新登录。'
              : !env
                ? '这个响应没套 data 信封——/healthz 与 /readyz 是裸 JSON，取值路径不同。'
                : '');
      }))
    .catch((e: Error) => {
      finishProbe(method, path, t0, 0, { error: '浏览器没能打到 ' + pref.base + '：' + e.message, code: 'network' }, '', false, CORS_HINT);
    });
}

/** 顶栏「刷新读数」：三条只读端点各打一次，失败要说清是哪一条。 */
export function readDeps(pref: Pref) {
  const heads = authHeaders(pref, false);
  patchLive({ pending: true });
  Promise.all([
    fetch(pref.base + '/healthz').then((r) => r.json()),
    fetch(pref.base + '/readyz').then((r) => r.json().then((j: { status?: string }) => ({ status: String(j.status ?? ''), _status: r.status }))),
    fetch(pref.base + '/api/v1/stats', { headers: heads }).then((r) => r.json()),
  ])
    .then((res) => {
      patchLive({
        pending: false,
        health: res[0],
        ready: res[1],
        stats: res[2] && (res[2] as { data?: unknown }).data ? (res[2] as { data: Live['stats'] }).data : STATS,
        fetchedAt: new Date(),
        connected: true,
      });
      toast('读数来自 /healthz + /readyz + /stats（' + hhmm(new Date().toISOString()) + '）', '');
      /* 生效清单那句「重读 /sources」要真去读一次；它不参与连通判定，失败只退回夹具名册 */
      if (pref.token) {
        fetch(pref.base + '/api/v1/sources', { headers: heads })
          .then((r) => r.json())
          .then((j) => {
            const list = (j as { data?: { providers?: SourceRow[] } }).data?.providers;
            if (Array.isArray(list) && list.length) patchLive({ sources: list.map((s) => ({ name: String(s.name), ingestible: !!s.ingestible, attribution: String(s.attribution || '') })) });
          })
          .catch(() => toast('/sources 没读到，生效清单退回夹具名册（G-7 只读）', 'warn', 4600));
      }
    })
    .catch((e: Error) => {
      patchLive({ pending: false, connected: false });
      toast('三条端点没打全：' + e.message + '。检查服务是否起着、跨源是否放行', 'bad', 5200);
    });
}

/** 演示态的「重排一次读数」：明确说这不是后端读数（原稿同一条文案）。 */
export function demoRefresh() {
  patchLive({ fetchedAt: new Date(), sources: null });
  toast('演示读数重排了一次；这不是后端读数（切到「实连后端」才会真发请求）', 'warn', 4600);
}

/** 顶栏「刷新读数」（console.js:1015-1020）：实连重读三条只读端点，演示只重排一次并说明来源。 */
export function refreshReadings(pref: Pref) {
  if (pref.mode === 'live') readDeps(pref);
  else demoRefresh();
}
