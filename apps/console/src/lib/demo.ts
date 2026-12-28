/* 演示态响应：design/console/scripts/console.js:914-958 的 demoResp() 与 821-854 的 runIngest()。
   这里的每个分支都对应上游真会返回的形制（含 codeFor 没有 502 分支这件事），
   所以「点一下会看到什么」在离线模式也是被代码约束的，不是编的。 */

import { HEALTH, NOW, PROVIDERS, READY, STATS, type Provider, type Track } from '../data/fixtures';
import { rnd } from './format';
import { toast } from '../store/toastBus';
import { sources as deriveSources } from '../store/console';
import type { IngestResult, Live, Pref } from '../store/console';

export interface DemoResp {
  http: number;
  obj: unknown;
  env: boolean;
  hint: string;
}

export function demoResp(pref: Pref, live: Live, tracks: Track[], method: string, path: string, body?: string): DemoResp {
  const bare = /^\/(healthz|readyz)/.test(path) || /^\/api\/v1\/tracks\//.test(path);
  /* 真值表里写的是全路径，匹配前先把 /api/v1 前缀摘掉；否则每条 admin 端点都会落进 404 分支 */
  const api = path.replace(/^\/api\/v1/, '');
  const env = !bare;
  let obj: unknown;
  let http = 200;
  let hint302 = '';

  if (api.indexOf('/healthz') === 0) obj = HEALTH;
  else if (api.indexOf('/readyz') === 0) obj = READY;
  else if (!pref.token) {
    http = 401;
    obj = { error: '请先登录', code: 'unauthorized' };
  } else if (method === 'POST' && api.indexOf('/role') > -1) {
    /* 真后端的规则：role 只认 listener / admin，其余 400（handlers_auth.go:150-160） */
    let want: unknown = null;
    try {
      want = JSON.parse(body || '{}').role;
    } catch {
      want = null;
    }
    if (want !== 'admin' && want !== 'listener') {
      http = 400;
      obj = { error: 'role 只接受 "admin" 或 "listener"，收到 ' + JSON.stringify(want), code: 'bad_request', details: null };
    } else obj = { updated: true };
  } else if (api.indexOf('/admin/tracks') === 0) {
    const lim = Number((path.split('limit=')[1] || '50').split('&')[0]) || 50;
    const clamped = lim <= 0 || lim > 200;
    const size = clamped ? 50 : lim;
    obj = { tracks: tracks.filter((t) => t.objectKey).slice(0, size), total: size };
    if (clamped) toast('limit 越界已被后端回落成 50（store.go:152）', 'warn', 4600);
  } else if (api.indexOf('/sources') === 0) {
    obj = { providers: deriveSources(live), lyrics: ['lrclib'], egress: 'direct' };
  } else if (api.indexOf('/stats') === 0) {
    obj = { counts: STATS.counts, providers: HEALTH.providers, egress: 'direct' };
  } else if (api.indexOf('/admin/ingest') === 0) {
    if (method !== 'POST') {
      http = 405;
      obj = { error: 'ingest 只接受 POST', code: 'method_not_allowed', details: null };
    } else {
      /* 形制取自本表 ok 列；完整的许可校验链路在「入库」页演示，这里只回答一次成功 */
      http = 201;
      obj = { trackId: 1041 + tracks.length, objectKey: 'audio/audius/3QkRc2Hn8wLd.flac', bytes: 90569216, contentType: 'audio/flac' };
    }
  } else if (api.indexOf('/catalog/tracks') === 0) {
    const mirror = tracks.filter((t) => !t.objectKey);
    obj = { tracks: mirror.slice(0, 20), total: mirror.length };
  } else if (api.indexOf('/search') === 0) {
    obj = { results: [{ source: 'audius', tracks: tracks.filter((t) => t.source === 'audius').slice(0, 5) }], errors: [] };
  } else if (api.indexOf('/tracks/') === 0 && api.indexOf('/stream') > 0) {
    http = 302;
    obj = {};
    hint302 = '<b>没有 JSON 体</b>：这条回 302 或直接把流写出来，<code>Location</code> 指向上游，' +
      '<code>X-Stream-Mode: redirect|proxy|vault</code> 在响应头里。路径参数是 externalId，传落库主键会 404。';
  } else {
    http = 404;
    obj = { error: '演示模式只模拟 /healthz、/readyz、/api/v1/{sources,stats,search,admin/*} 与 /catalog/tracks；其余端点要切「实连后端」打真服务', code: 'not_found' };
  }
  return { http, obj, env, hint: hint302 };
}

export function providerOf(name: string): Provider | undefined {
  return PROVIDERS.find((p) => p.name === name);
}

export interface IngestOutcome {
  result: IngestResult;
  /** 命中已有行时夹具会回填 object_key / ingested_at（原稿就地改 D.tracks） */
  backfill?: { id: number; patch: Partial<Track> };
}

/** 入库状态机：解析 → 源启用 → 许可 → 已入库复用 → 12% 取流失败 → 201。 */
export function simulateIngest(json: string, tracks: Track[]): IngestOutcome {
  let t: { source?: string; id?: string; duration?: number };
  try {
    t = JSON.parse(json);
  } catch (e) {
    return {
      result: {
        kind: 'bad', http: 400, code: 'bad_request',
        msg: '需要曲目 JSON（至少 source 与 id）', req: json,
        data: e instanceof Error ? e.message : String(e),
      },
    };
  }
  const p = PROVIDERS.find((x) => x.name === t.source);
  const existing = tracks.find((x) => x.source === t.source && x.externalId === t.id);
  if (!p || !p.enabled) {
    return { result: { kind: 'bad', http: 400, code: 'bad_request', msg: '音源 "' + String(t.source) + '" 未启用', req: json } };
  }
  if (!p.ingestible) {
    return {
      result: {
        kind: 'bad', http: 403, code: 'forbidden',
        msg: '许可判定拒绝对该源整段转存：' + (p.attribution || p.role), req: json,
      },
    };
  }
  if (existing && existing.objectKey) {
    return {
      result: {
        kind: 'skip', http: 200, code: '', msg: '已入库，直接复用现有对象', req: json,
        data: { objectKey: existing.objectKey, skipped: '已入库' },
      },
    };
  }
  const R = rnd(String(t.source) + String(t.id));
  const kb = 1850 + Math.floor(R() * 900); /* FLAC 实测码率区间，与夹具表同一口径 */
  const size = Math.floor(((Number(t.duration) || 240) * kb) / 8 * 1000); /* kbps → 字节：÷8 得 KB/s，×1000 换算到 B */
  if (R() < 0.12) {
    return {
      result: {
        kind: 'bad', http: 502, code: 'internal_error',
        msg: '取流失败：上游 403（rate limited）', req: json,
      },
    };
  }
  const key = 'audio/' + String(t.source) + '/' + String(t.id) + '.flac';
  return {
    result: {
      kind: '', http: 201, code: '', msg: '入库完成', req: json,
      data: { trackId: existing ? existing.id : 1041 + tracks.length, objectKey: key, bytes: size, contentType: 'audio/flac' },
      extra: existing
        ? '回填了曲库行 #' + existing.id + '（' + existing.title + '）的 object_key 与 ingested_at，侧栏计数和入库列表会跟着动。'
        : '曲库里没有 source + externalId 都对得上的行，真后端会新插一条；夹具不模拟插入，所以侧栏计数不会动。',
    },
    /* 时间戳走夹具时钟（NOW）而不是真机时间，否则这一行会比其他读数「更晚」，列表排序就假了 */
    backfill: existing
      ? {
        id: existing.id,
        patch: {
          objectKey: key,
          ingestedAt: new Date(NOW.getTime() - 4000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          previewOnly: false,
        },
      }
      : undefined,
  };
}
