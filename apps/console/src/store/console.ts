/* 控制台状态：一个不引依赖的外部 store（useSyncExternalStore + 整块替换），
   对应 design/console/scripts/console.js 里的 pref / live / D.tracks / D.USERS 四组可变量。
   原稿靠「改对象 + 手动 render()」同步，React 侧改成不可变快照 + 订阅，视图只读不算状态。 */

import { useSyncExternalStore } from 'react';
import {
  HEALTH, JOBS, PROVIDERS, READY, STATS, TRACKS, USERS,
  type AdminUser, type HealthSnapshot, type Job, type Track,
} from '../data/fixtures';
import { hhmm } from '../lib/format';
import { toast } from './toastBus';

export const PREF_KEY = 'soforge-console-prefs-v1';
/** 播放器页的外观存档：后台没显式选过轴时认领它。 */
export const PLAYER_KEY = 'soforge-music-design-v1';

export type ViewId = 'overview' | 'ingest' | 'library' | 'sources' | 'users' | 'diag' | 'backlog' | 'settings';
export type SortKey = 'title' | 'album' | 'source' | 'externalId' | 'duration' | 'bitrateKbps' | 'sizeMB' | 'playCount' | 'ingestedAt';
export type Mode = 'demo' | 'live';
export type RailMode = 'full' | 'min';
export type DataState = 'in' | 'out';

export interface Pref {
  rail: RailMode;
  pageSize: number;
  mode: Mode;
  base: string;
  token: string;
  showToken: boolean;
  sort: { k: SortKey; d: number };
  /** 空串 = 后台没显式选过，落回播放器页 / HTML 默认值 */
  theme: string;
  accent: string;
  density: string;
  motion: string;
}

export interface SourceRow {
  name: string;
  ingestible: boolean;
  attribution: string;
}

export interface ProbeResult {
  m: string;
  path: string;
  http: number;
  ms: number;
  code?: string;
  reqId?: string;
  enveloped: boolean;
  body: string;
  hint: string;
}

/** 入库结果卡：resultHTML 的输入，data 存在即走 {"data":…} 形制。 */
export interface IngestResult {
  kind: '' | 'bad' | 'skip';
  http: number;
  code: string;
  msg: string;
  req: string;
  data?: unknown;
  extra?: string;
}

export interface Live {
  health: HealthSnapshot;
  ready: { status: string; _status?: number };
  stats: { counts: Record<string, number>; providers: string[]; egress: string };
  sources: SourceRow[] | null;
  connected: boolean;
  pending: boolean;
  fetchedAt: Date | null;
  probe: ProbeResult | null;
  selected: Record<number, boolean>;
  q: string;
  filters: { source: string; state: DataState; loss: string };
  page: number;
  gapFilter: string;
  sheetId: number | null;
  ingest: IngestResult | null;
  /** 入库按钮的提交中态（对应原稿 F.busy） */
  ingestBusy: boolean;
  /** 入库表单草稿：原稿写在内联 DOM 上，整页 render 会丢，这里存进状态以便切视图回来还能看到同一条 */
  ingForm: { src: string; id: string; json: string };
  /** 入库 JSON 字段的校验文案（对应 F.setErr 的 msg） */
  ingErr: string;
  /** 改角色确认框的目标（原稿把 id/next 写在按钮 data-* 上） */
  roleDlg: { id: number; next: string } | null;
  /** 取 yaml 片段对话框的音源名 */
  yamlDlg: string | null;
  /** 键盘操作说明对话框 */
  keysDlg: boolean;
  /** 设置页两个输入框的草稿：只有「保存连接设置」才写回 pref，与原稿的「输入不等于生效」一致 */
  connBase: string;
  connToken: string;
}

export interface State {
  pref: Pref;
  live: Live;
  tracks: Track[];
  users: AdminUser[];
  jobs: Job[];
}

const DEFAULT_PREF: Pref = {
  rail: 'full', pageSize: 20, mode: 'demo', base: 'http://127.0.0.1:9000',
  token: '', showToken: false, sort: { k: 'ingestedAt', d: -1 },
  theme: '', accent: '', density: '', motion: '',
};

function readPref(): Pref {
  let pref: Pref = { ...DEFAULT_PREF };
  try {
    Object.assign(pref, JSON.parse(localStorage.getItem(PREF_KEY) || '{}'));
  } catch {
    /* 坏了就用默认 */
  }
  /* localStorage 里的脏值不能把界面带崩：越界项退回默认 */
  if (pref.rail !== 'min') pref.rail = 'full';
  if (pref.mode !== 'live') pref.mode = 'demo';
  if (![10, 20, 50, 100].includes(pref.pageSize)) pref.pageSize = DEFAULT_PREF.pageSize;
  if (pref.sort?.k == null) pref.sort = { ...DEFAULT_PREF.sort };
  pref.showToken = !!pref.showToken;
  pref.base = typeof pref.base === 'string' ? pref.base : DEFAULT_PREF.base;
  pref.token = typeof pref.token === 'string' ? pref.token : '';
  return pref;
}

/** 播放器页存档只读不写：继承值不进 pref，否则第一次存盘就把当时的主题冻进后台键。 */
export const FROM_PLAYER: { theme: string; accent: string; density: string; motion: string; fx: string } = (() => {
  const out = { theme: '', accent: '', density: '', motion: '', fx: '' };
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(localStorage.getItem(PLAYER_KEY) || '{}');
  } catch {
    return out;
  }
  out.theme = typeof p.theme === 'string' ? p.theme : '';
  out.accent = typeof p.accent === 'string' ? p.accent : '';
  out.density = typeof p.density === 'string' ? p.density : '';
  /* 播放器页把 fx/motion 存成布尔（motion 为真＝关掉动效），这里换成 DOM 档位 */
  if (p.fx != null) out.fx = p.fx ? 'on' : 'off';
  if (p.motion != null) out.motion = p.motion ? 'off' : 'on';
  return out;
})();

/** HTML 标记上的初值（index.html 的 data-* 轴），优先级最低。 */
const HTML_DEFAULT = {
  theme: document.documentElement.dataset.theme || 'obsidian',
  accent: document.documentElement.dataset.accent || 'moonlight',
  density: document.documentElement.dataset.density || 'normal',
  motion: document.documentElement.dataset.motion || 'on',
};

function initialLive(pref: Pref): Live {
  return {
    health: HEALTH, ready: READY, stats: STATS, sources: null,
    connected: false, pending: false, fetchedAt: null, probe: null,
    selected: {}, q: '', filters: { source: 'all', state: 'in', loss: 'all' }, page: 1,
    gapFilter: 'all', sheetId: null, ingest: null, ingestBusy: false,
    ingForm: { src: 'audius', id: '', json: '' }, ingErr: '',
    roleDlg: null, yamlDlg: null, keysDlg: false,
    connBase: pref.base, connToken: pref.token,
  };
}

let state: State = (() => {
  const pref = readPref();
  return { pref, live: initialLive(pref), tracks: TRACKS.map((t) => ({ ...t })), users: USERS.map((u) => ({ ...u })), jobs: JOBS.map((j) => ({ ...j })) };
})();

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function persist() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(state.pref));
  } catch {
    /* 无痕模式写不进去，不影响本次会话 */
  }
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getState(): State {
  return state;
}

export function useConsole(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}

/** patch 只做浅合并；pref 与 live 都整块换新对象，避免就地改动漏掉通知。 */
export function setState(patch: Partial<State>, opts: { save?: boolean } = {}) {
  state = { ...state, ...patch };
  if (opts.save) persist();
  emit();
}

export function patchPref(patch: Partial<Pref>, opts: { save?: boolean } = {}) {
  setState({ pref: { ...state.pref, ...patch } }, { save: opts.save !== false });
}

export function patchLive(patch: Partial<Live>) {
  setState({ live: { ...state.live, ...patch } });
}

/** 入库表单草稿：可同时带一条要清的校验文案（改了输入就把上一次的报错撤掉，与原稿一致）。 */
export function setIngestForm(patch: Partial<Live['ingForm']>, also: Partial<Live> = {}) {
  patchLive({ ingForm: { ...state.live.ingForm, ...patch }, ingErr: '', ...also });
}

/* ---------- 生效外观 ---------- */

export interface Appearance {
  theme: string;
  accent: string;
  density: string;
  motion: string;
  fx: string;
}

export function appearance(pref: Pref): Appearance {
  return {
    theme: pref.theme || FROM_PLAYER.theme || HTML_DEFAULT.theme,
    accent: pref.accent || FROM_PLAYER.accent || HTML_DEFAULT.accent,
    density: pref.density || FROM_PLAYER.density || HTML_DEFAULT.density,
    motion: pref.motion || FROM_PLAYER.motion || HTML_DEFAULT.motion,
    fx: FROM_PLAYER.fx,
  };
}

/* ---------- 派生读数 ---------- */

/** 音源清单：/sources 成功过就用真回包，否则退回夹具名册（原稿 sources() 的语义）。 */
export function sources(live: Live): SourceRow[] {
  if (live.sources) return live.sources;
  return PROVIDERS.map((p) => ({ name: p.name, ingestible: p.ingestible, attribution: p.attribution }));
}

export function trackById(tracks: Track[], id: number | null | undefined): Track | undefined {
  return tracks.find((t) => t.id === Number(id));
}

export function backfillTrack(id: number, patch: Partial<Track>) {
  setState({ tracks: state.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
}

export function setUserRole(id: number, role: AdminUser['role']) {
  setState({ users: state.users.map((u) => (u.id === id ? { ...u, role } : u)) });
}

/* ---------- 顶栏那颗灯 ---------- */

export type HealthState = 'warn' | 'ping' | 'down' | 'up';

export interface HealthTone {
  s: HealthState;
  t: string;
  label: string;
}

/** 演示模式绝不把灯点亮成「正常」——那盏灯代表一次真实读数，不是意图。 */
export function healthTone(pref: Pref, live: Live): HealthTone {
  if (pref.mode !== 'live') return { s: 'warn', t: '演示模式：未向后端发过请求', label: '演示模式' };
  if (live.pending) return { s: 'ping', t: '三条只读端点在飞，等回包', label: '读取中…' };
  if (!live.connected) return { s: 'down', t: '实连模式：还没有成功的读数，或 CORS / 服务未起', label: 'API 降级' };
  const deps = live.health.deps || {};
  const bad = Object.keys(deps).filter((k) => !deps[k]);
  if (bad.length) return { s: 'down', t: bad.join('、') + ' 未就绪', label: 'API 降级' };
  return { s: 'up', t: 'deps 全为 true（含 ' + hhmm(live.health.time || '') + ' 读数）', label: 'API 正常' };
}

/* ---------- 连接设置 ---------- */

export function saveConn() {
  patchPref({ base: state.live.connBase.trim(), token: state.live.connToken.trim() });
  patchLive({ connBase: state.live.connBase.trim(), connToken: state.live.connToken.trim() });
  toast('连接设置已存到这台浏览器（localStorage）', '');
}

export function clearToken() {
  patchPref({ token: '' });
  patchLive({ connToken: '' });
  toast('本地令牌已删除；服务端令牌在 TTL 内仍然有效（G-14）', 'warn', 5000);
}

export function setMode(mode: Mode) {
  patchPref({ mode });
  toast(mode === 'live' ? '已切到实连：探针会打 ' + state.pref.base : '已切回演示数据', 'warn');
}
