/**
 * 收藏的「本地优先 + 远端可选同步」叠加层（纯状态机）。
 *
 * 职责边界：只回答一个问题——「这条收藏此刻处于同步生命周期的哪一格，下一步该干什么」。
 * 本地收藏集合本身（谁在收藏里、什么时候加的）归 `store/playlistStore.ts`；网络请求归上层注入的
 * gateway。**本文件刻意不 import `lib/api.ts`**：那边的签名正在被别人改，而且后端能力边界会变
 * （无票、限流、404）。这里只依赖自己声明的结构类型，接线波次做一次映射即可。
 *
 * ## 元素身份：key，不是 Track
 * 所有集合都以 `source:id`（远端，`trackKey()` 的产物）或裸 `t1..t8`（本地演示曲目）为元素。
 * 存整条 Track 会把这份持久化数据焊死在 `Track` 的形状上——`Track` 正在被并行改动，
 * 而且存档里塞满标题/封面/波形既没必要也会把 localStorage 撑爆。要展示时由上层用当前曲库现算。
 * 推论：**没有 `:` 的 key 永远不可能同步**（`isSyncableKey`），它的收藏格就是 `local-only`，
 * 这是设计意图而不是错误态——游客可浏览曲库，而后端收藏三接口都要求 `listener` 登录态。
 *
 * ## 状态机
 * ```
 *   本地写入 ──▶ local-only ──(有票 + 有 seed)──▶ pending ──▶ synced
 *                    ▲                             │
 *                    └──── 掉票(401/403)不浪费请求 ─┤
 *                                    failed ◀──────┤ 网络/5xx/400：指数退避，最多 8 次
 *                                    rate-limited ◀─┘ 429：nextAt = now + Retry-After
 * ```
 * - `local-only`：没票（`auth !== 'member'`）、key 没有音源身份、或还没拿到整条 JSON。
 *   **永不出队**；票到位后被 `promoteSession` 升回 pending，用户动作不丢。
 * - `pending`：等着发。`want` 记的是「远端最终该有还是没有」，同一 key 反复点只在队列里留一格
 *   （后写覆盖前写，省掉「加了又删」的发抖）。
 * - `synced`：远端确认。仍留在表里，因为要记 `rowId`——取消收藏只认那个数字行 id。
 * - `failed`：按 `attempts` 指数退避（2s→5min 封顶）；`SYNC_MAX_ATTEMPTS` 之后 `nextAt` 置
 *   `RETRY_NEVER`，只能靠 `retryNow` 人工唤醒，不再自动打后端。
 * - `rate-limited`：429，`nextAt = now + Retry-After`（后端 `internal/server/helpers.go:76`
 *   只在限流时写这个头）；没头就按一分钟窗，因为限流是按分钟计的。
 *
 * ## 冲突策略（首次同步：登录用户本地 12 条、远端 5 条）
 * **并集 + 删除墓碑**（`planReconcile`）：
 * 1. 远端有、本地没有、且没被墓碑压着 ⇒ 并进本地（远端多出来的通常是用户在别的设备点的赞）。
 * 2. 本地有、远端没有 ⇒ 排队上传；**不**因为「远端没这条」就抹掉本地点赞。
 * 3. 本地明确取消过（墓碑在 TTL 内）但远端还留着 ⇒ 不进本地，反而补一个删除任务，并**用远端行的
 *    数字 id 修补缺失的 `rowId`**（这是 rowId 丢失时的主要回填路径）。
 * 4. 墓碑过期 ⇒ 退化成规则 1（老到看不出用户意图的记录不该永久压制云端）。
 *
 * 为什么不选「远端覆盖本地」：后端 `/stats` 是全局计数、没有设备概念，把云端当唯一真相会在
 * 「离线点了 7 个赞、上线只拉到 5 条」时静默吃掉用户动作。代价是并集可能复活一次
 * 「在设备 A 取消过、但删除任务还没发出去」的收藏——墓碑 TTL 把窗口压到 30 天，而且这个方向上的
 * 错误是「多一首收藏」而不是「少一首收藏」，可恢复、可解释。
 */

/* ==========================================================================
   类型
   ========================================================================== */

/** 有没有票。`unknown` 是「还没探过」，与 `guest` 一样不发写请求，但不会被写进状态机当结论 */
export type AuthState = 'unknown' | 'guest' | 'member';

/** 同步生命周期。`local-only` 不是失败态，是「按设计不该同步」 */
export type SyncPhase = 'local-only' | 'pending' | 'synced' | 'failed' | 'rate-limited';

/** 远端最终应有的状态：`absent` 就是「取消收藏」这件事还没落库 */
export type SyncWant = 'present' | 'absent';

export type SyncFailureKind =
  | 'offline'
  | 'rate-limited'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'bad-request'
  | 'unsupported'
  | 'server'
  | 'unknown';

export interface SyncError {
  kind: SyncFailureKind;
  /** HTTP 状态；拿不到记 0 */
  status: number;
  /** 后端 `response.go` 的 codeFor() 口径；本地造的码也放这个字段 */
  code: string;
  /** 服务端建议等待毫秒，已夹到 [0, RETRY_AFTER_MAX_MS]；没有则 null */
  retryAfterMs: number | null;
  message: string;
}

/**
 * 发给后端的收藏最小载荷。后端 `POST /library/favorites` 收**整条曲目 JSON**
 * （`internal/server/handlers_music.go` 先 ShouldBindJSON 到 `music.Track` 才 upsert 出行），
 * `source` + `id` 必填，其余字段只影响落库行好不好看。除身份两件套外一律可选，
 * 这样上层能把手里任何形状塞进来而不必先补全字段（真正的字段对齐发生在接线波次的适配器里）。
 */
export interface FavoriteSeed {
  source: string;
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
}

/** 远端一行：`id` 是落库的数字主键，`key` 是 `source:externalId`。上层负责换算，本层不认 ApiTrackRow */
export interface FavoriteRemoteRow {
  id: number;
  key: string;
}

/** 注入的同步客户端。默认实现 `createUnavailableGateway()` 永远抛 `unsupported` */
export interface FavoritesGateway {
  list(): Promise<FavoriteRemoteRow[]>;
  /** 成功返回服务端 upsert 出来的数字行 id；拿不到就回 0，删除时会走回填 */
  add(seed: FavoriteSeed): Promise<number>;
  /** 只认数字行 id；404 由 `drainSyncQueue` 当幂等成功消化 */
  remove(rowId: number): Promise<void>;
}

export interface SyncEntry {
  key: string;
  want: SyncWant;
  phase: SyncPhase;
  /** 服务端数字行 id；0 = 未知（删除前需要 `list()` 回填） */
  rowId: number;
  /** 连续失败次数，成功或换意图时清零 */
  attempts: number;
  /** 早于此时刻不出队。`RETRY_NEVER` = 放弃自动重试（仍可 `retryNow`） */
  nextAt: number;
  updatedAt: number;
  /** `want: 'present'` 上传时要发的整条 JSON；缺失 ⇒ 只能停在 local-only */
  seed?: FavoriteSeed;
  error?: SyncError;
}

export interface FavoritesSyncState {
  /** key → 同步格。`synced` 的行也留着，因为要记 `rowId` */
  entries: Record<string, SyncEntry>;
  /** 墓碑：key → 本地决定取消收藏的时刻（毫秒）。见文件头「冲突策略」 */
  tombstones: Record<string, number>;
  /** 最后一次与远端对齐成功的时刻；0 = 从未 */
  lastReconciledAt: number;
}

export interface SyncContext {
  now: number;
  auth: AuthState;
}

/* ==========================================================================
   常量（每一条都是可对外解释的口径，改动要同步测试）
   ========================================================================== */

/** 后端 429 不带 `Retry-After` 时按一分钟窗退避（限流按分钟计） */
export const RATE_LIMIT_BACKOFF_MS = 60_000;
/** `Retry-After` 上限：服务端给 1 小时也不至于把队列冻死 */
export const RETRY_AFTER_MAX_MS = 15 * 60_000;
/** 指数退避起点 */
export const SYNC_BACKOFF_BASE_MS = 2_000;
/** 指数退避封顶 */
export const SYNC_BACKOFF_MAX_MS = 300_000;
/** 自动重试上限，之后只能人工唤醒 */
export const SYNC_MAX_ATTEMPTS = 8;
/** 墓碑保留 30 天，过期不再压制云端 */
export const TOMBSTONE_TTL_MS = 30 * 24 * 3_600_000;
/** 一次出队最多处理多少条，避免长时间霸占主线程 */
export const SYNC_DRAIN_LIMIT = 20;
/** 「永不自动重试」哨兵。刻意不用 `Infinity`：JSON 往返会变成 null，读回来是 NaN */
export const RETRY_NEVER = Number.MAX_SAFE_INTEGER;
/** 同步表条目封顶（净化用）：一个坏 key 刷一次就可能塞进上千条，宁可丢最久没动的 */
export const SYNC_ENTRY_CAP = 512;
/** 墓碑封顶 */
export const TOMBSTONE_CAP = 512;

/* ==========================================================================
   key 身份
   ========================================================================== */

/** key 必须是两段都非空的 `source:id` 才有远端身份。以第一个 `:` 切分（source 是不含冒号的 slug） */
export function splitKey(key: unknown): { source: string; id: string } | null {
  if (typeof key !== 'string') return null;
  const at = key.indexOf(':');
  if (at <= 0 || at >= key.length - 1) return null;
  const source = key.slice(0, at).trim();
  const id = key.slice(at + 1).trim();
  if (!source || !id) return null;
  return { source, id };
}

/** 这条 key 有没有可能被后端接受（本地演示曲目 `t1..t8` 恒为 false） */
export function isSyncableKey(key: unknown): boolean {
  return splitKey(key) !== null;
}

/** 当前上下文下该不该为这条 key 发请求：既要有票，也要有音源身份 */
export function canSync(auth: AuthState, key: string): boolean {
  return auth === 'member' && isSyncableKey(key);
}

/** key → 数字行 id 是否已知（0 = 未知） */
export function rowIdOf(state: FavoritesSyncState, key: string): number {
  const entry = state.entries[key];
  if (!entry) return 0;
  return Number.isInteger(entry.rowId) && entry.rowId > 0 ? entry.rowId : 0;
}

export function phaseOf(state: FavoritesSyncState, key: string): SyncPhase | null {
  const phase = state.entries[key]?.phase;
  return phase ?? null;
}

/** 墓碑是否有效（存在且没过 TTL） */
export function isTombstoned(state: FavoritesSyncState, key: string, now: number): boolean {
  const at = state.tombstones[key];
  return typeof at === 'number' && Number.isFinite(at) && now - at < TOMBSTONE_TTL_MS;
}

/* ==========================================================================
   错误分类（鸭子类型，不依赖 api.ts 的 ApiError）
   ========================================================================== */

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
}

function readNumber(rec: Record<string, unknown> | null, ...keys: string[]): number | null {
  if (!rec) return null;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

function readString(rec: Record<string, unknown> | null, ...keys: string[]): string {
  if (!rec) return '';
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

/** 拿不到状态码的 fetch 失败（断网、代理挂了）统一算 offline。字符串/undefined 不算——那是代码 bug，别骗用户说「连不上后端」 */
function looksOffline(err: unknown, status: number, code: string): boolean {
  if (code === 'unreachable' || code === 'proxy_unreachable' || code === 'network') return true;
  const rec = asRecord(err);
  if (!rec) return false;
  const name = readString(rec, 'name');
  if (name === 'TypeError' || name === 'NetworkError') return true;
  /* 有错误形状却没状态码 ⇒ 请求根本没发出去 / 没回来 */
  if (status === 0) return true;
  const message = readString(rec, 'message').toLowerCase();
  return message.includes('failed to fetch') || message.includes('networkerror') || message.includes('load failed');
}

/**
 * 把任何抛出来的东西收敛成 `SyncError`。认形状不认类型：`{ status, code, retryAfterMs }`
 * 正是 `lib/api.ts` 的 `ApiError` 字段名，但本层不 import 它（那边在改），
 * 所以鸭子类型 + 兜底——将来它换签名这里也不会红。
 */
export function classifySyncError(err: unknown): SyncError {
  const rec = asRecord(err);
  const rawStatus = readNumber(rec, 'status', 'statusCode');
  const status = rawStatus === null ? 0 : Math.trunc(rawStatus);
  const code = readString(rec, 'code');
  const rawRetry = readNumber(rec, 'retryAfterMs');
  const retryAfterMs = rawRetry === null || rawRetry < 0 ? null : Math.min(Math.trunc(rawRetry), RETRY_AFTER_MAX_MS);
  const message = readString(rec, 'message') || (typeof err === 'string' ? err : '') || '未知错误';

  let kind: SyncFailureKind = 'unknown';
  if (status === 429 || code === 'rate_limited') kind = 'rate-limited';
  else if (status === 401 || code === 'unauthenticated') kind = 'unauthorized';
  else if (status === 403 || code === 'forbidden') kind = 'forbidden';
  else if (status === 404 || code === 'not_found') kind = 'not-found';
  else if (status === 400 || status === 409 || code === 'bad_request' || code === 'bad_json') kind = 'bad-request';
  else if (code === 'unsupported') kind = 'unsupported';
  else if (status >= 500 || code === 'internal_error') kind = 'server';
  else if (looksOffline(err, status, code)) kind = 'offline';

  return {
    kind,
    status,
    code: code || (kind === 'offline' ? 'unreachable' : 'unknown'),
    retryAfterMs,
    message: message.slice(0, 240),
  };
}

/** 这类失败值得自动重试吗。400/404/不支持是「重试一万次也一样」，直接放弃定时 */
function isRetryable(kind: SyncFailureKind): boolean {
  return kind === 'offline' || kind === 'rate-limited' || kind === 'server' || kind === 'unknown';
}

export function backoffDelayMs(attempts: number): number {
  const n = Math.max(1, Math.trunc(attempts) || 1);
  return Math.min(SYNC_BACKOFF_MAX_MS, SYNC_BACKOFF_BASE_MS * 2 ** (n - 1));
}

/* ==========================================================================
   状态机构造与转移（全纯函数，返回新对象）
   ========================================================================== */

export function createSyncState(): FavoritesSyncState {
  return { entries: {}, tombstones: {}, lastReconciledAt: 0 };
}

function cloneState(state: FavoritesSyncState): FavoritesSyncState {
  return {
    entries: { ...state.entries },
    tombstones: { ...state.tombstones },
    lastReconciledAt: state.lastReconciledAt,
  };
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export interface IntentOptions {
  now?: number;
  auth?: AuthState;
  seed?: FavoriteSeed;
  /** 已知的数字行 id（`add` 的返回值或 `list` 回填结果） */
  rowId?: number;
}

/**
 * 「这条要收藏」。本地立即生效由调用方负责，本函数只登记远端意图。
 * 幂等：已 `synced` 且 want=present 时再调不会把状态打回 pending（不会重复上传）。
 */
export function wantPresent(state: FavoritesSyncState, key: string, opts: IntentOptions = {}): FavoritesSyncState {
  if (typeof key !== 'string' || !key) return state;
  const now = finiteOr(opts.now, Date.now());
  const auth: AuthState = opts.auth ?? 'unknown';
  const prev = state.entries[key];
  const seed = opts.seed ?? prev?.seed;
  const rowId = finiteOr(opts.rowId, prev?.rowId ?? 0);
  const next = cloneState(state);
  /* 重新收藏压掉墓碑：本地意图优先，否则「取消→再收藏」会被自己的墓碑永久压制 */
  delete next.tombstones[key];
  /* 已在远端就位就别再传一遍；有票但没拿到整条 JSON 时停在 local-only——
     后端收的是曲目对象，空手发过去必然 400，等上层补上 seed（再调一次本函数）才升 pending。 */
  const alreadySynced = prev?.want === 'present' && prev.phase === 'synced';
  const phase: SyncPhase = alreadySynced ? 'synced' : canSync(auth, key) && seed ? 'pending' : 'local-only';
  next.entries[key] = {
    key,
    want: 'present',
    phase,
    rowId,
    attempts: 0,
    nextAt: now,
    updatedAt: now,
    seed,
    error: undefined,
  };
  return next;
}

/**
 * 「这条要取消收藏」。留下墓碑（冲突策略第 3 条靠它），并排队删除。
 * 没有 `rowId` 也照样排队——出队时会先 `list()` 回填（见 `backfillRowId`）。
 */
export function wantAbsent(state: FavoritesSyncState, key: string, opts: IntentOptions = {}): FavoritesSyncState {
  if (typeof key !== 'string' || !key) return state;
  const now = finiteOr(opts.now, Date.now());
  const auth: AuthState = opts.auth ?? 'unknown';
  const prev = state.entries[key];
  const next = cloneState(state);
  next.tombstones[key] = now;
  next.entries[key] = {
    key,
    want: 'absent',
    phase: canSync(auth, key) ? 'pending' : 'local-only',
    rowId: finiteOr(opts.rowId, prev?.rowId ?? 0),
    attempts: 0,
    nextAt: now,
    updatedAt: now,
    seed: opts.seed ?? prev?.seed,
    error: undefined,
  };
  return next;
}

/** 忘掉一条 key 的同步记录（清理用）。不碰墓碑——墓碑靠 TTL 老化 */
export function forgetKey(state: FavoritesSyncState, key: string): FavoritesSyncState {
  if (!state.entries[key]) return state;
  const entries = { ...state.entries };
  delete entries[key];
  return { ...state, entries };
}

/**
 * 票到位（登录成功 / 探到已有票）：攒着的 `local-only` 升回 pending。
 * 没有音源身份的 key 留在 local-only——它不是「等待」，是「按设计不同步」。
 * 收藏意图但拿不到 seed 的也留在 local-only，等上层带 seed 再调 `wantPresent`。
 */
export function promoteSession(
  state: FavoritesSyncState,
  ctx: { now?: number; seedFor?: (key: string) => FavoriteSeed | undefined } = {},
): FavoritesSyncState {
  const now = finiteOr(ctx.now, Date.now());
  let changed = false;
  const entries: Record<string, SyncEntry> = {};
  for (const [key, e] of Object.entries(state.entries)) {
    if (e.phase === 'local-only' && canSync('member', key)) {
      const seed = e.want === 'absent' ? e.seed : e.seed ?? ctx.seedFor?.(key);
      if (e.want === 'present' && !seed) {
        entries[key] = e;
        continue;
      }
      entries[key] = { ...e, phase: 'pending', attempts: 0, nextAt: now, updatedAt: now, seed, error: undefined };
      changed = true;
      continue;
    }
    entries[key] = e;
  }
  return changed ? { ...state, entries } : state;
}

/** 掉票（401/403、登出）：排队中的退回 local-only 攒着，别打后端。`rowId` 与意图都保留 */
export function demoteSession(state: FavoritesSyncState, now?: number): FavoritesSyncState {
  const at = finiteOr(now, Date.now());
  let changed = false;
  const entries: Record<string, SyncEntry> = {};
  for (const [key, e] of Object.entries(state.entries)) {
    if (e.phase === 'pending' || e.phase === 'failed' || e.phase === 'rate-limited') {
      entries[key] = { ...e, phase: 'local-only', attempts: 0, nextAt: at, updatedAt: at };
      changed = true;
      continue;
    }
    entries[key] = e;
  }
  return changed ? { ...state, entries } : state;
}

/** 清掉过期墓碑（30 天）。每次出队与对齐前都会跑一遍，所以不需要外部记着 */
export function pruneTombstones(state: FavoritesSyncState, now?: number): FavoritesSyncState {
  const at = finiteOr(now, Date.now());
  const stale = Object.keys(state.tombstones).filter((k) => at - state.tombstones[k] >= TOMBSTONE_TTL_MS);
  if (!stale.length) return state;
  const tombstones = { ...state.tombstones };
  for (const k of stale) delete tombstones[k];
  return { ...state, tombstones };
}

/** 唤醒：立刻可出队（用户点了「重试同步」） */
export function retryNow(state: FavoritesSyncState, key?: string, opts: { now?: number; auth?: AuthState } = {}): FavoritesSyncState {
  const now = finiteOr(opts.now, Date.now());
  const auth: AuthState = opts.auth ?? 'member';
  let changed = false;
  const entries: Record<string, SyncEntry> = {};
  for (const [k, e] of Object.entries(state.entries)) {
    if ((key === undefined || key === k) && e.phase !== 'local-only' && e.phase !== 'synced') {
      entries[k] = { ...e, phase: canSync(auth, k) ? 'pending' : e.phase, attempts: 0, nextAt: now, updatedAt: now, error: undefined };
      changed = true;
      continue;
    }
    entries[k] = e;
  }
  return changed ? { ...state, entries } : state;
}

/** 到点该出队的条目。`failed`/`rate-limited` 靠 `nextAt` 自己控速；排序（nextAt→key）保证可重复 */
export function dueEntries(state: FavoritesSyncState, ctx: SyncContext, limit = SYNC_DRAIN_LIMIT): SyncEntry[] {
  if (ctx.auth !== 'member') return [];
  const due = Object.values(state.entries).filter(
    (e) =>
      (e.phase === 'pending' || e.phase === 'failed' || e.phase === 'rate-limited') &&
      e.nextAt <= ctx.now &&
      canSync(ctx.auth, e.key),
  );
  due.sort((a, b) => a.nextAt - b.nextAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return due.slice(0, Math.max(0, Math.trunc(limit)));
}

/** 还在排队/失败的条数（徽标用）。`local-only` 不计入——它不需要用户等 */
export function pendingCount(state: FavoritesSyncState): number {
  let n = 0;
  for (const e of Object.values(state.entries)) {
    if (e.phase === 'pending' || e.phase === 'failed' || e.phase === 'rate-limited') n += 1;
  }
  return n;
}

/* ==========================================================================
   出队执行
   ========================================================================== */

export interface DrainOptions {
  now?: number;
  auth?: AuthState;
  limit?: number;
}

export interface DrainResult {
  state: FavoritesSyncState;
  /** 本轮远端确认完成的 key（上传成功与删除成功都算） */
  synced: string[];
  /** 本轮失败但值得重试的 key */
  failed: string[];
  /** 本轮被 429 卡住的 key */
  rateLimited: string[];
  /** 因掉票退回 local-only 的 key */
  parked: string[];
  /** 收到 401/403：上层应当把票清掉 */
  authRevoked: boolean;
  attempts: number;
}

/** 注入 gateway 的「没接线」默认实现：永远失败，让上层一行接上而是不必改状态机 */
export function createUnavailableGateway(): FavoritesGateway {
  const refuse = (): Promise<never> =>
    Promise.reject(Object.assign(new Error('收藏同步未接线（无票或后端不可用）'), { status: 0, code: 'unsupported' }));
  return { list: refuse, add: refuse, remove: refuse };
}

/** 默认 gateway（语义同上，名字更适合「先占个位」的调用点） */
export function defaultGateway(): FavoritesGateway {
  return createUnavailableGateway();
}

/** 从 seed 还原出可发送的载荷；seed 与 key 的身份冲突时判为不可用（防止写到别的曲子上） */
function seedOf(entry: SyncEntry): FavoriteSeed | null {
  const parts = splitKey(entry.key);
  if (!parts) return null;
  const seed = asRecord(entry.seed);
  if (!seed) return null;
  const source = readString(seed, 'source');
  const id = readString(seed, 'id');
  if (source && source !== parts.source) return null;
  if (id && id !== parts.id) return null;
  const out: FavoriteSeed = { source: parts.source, id: parts.id };
  const title = readString(seed, 'title');
  const artist = readString(seed, 'artist');
  const album = readString(seed, 'album');
  const duration = readNumber(seed, 'duration');
  if (title) out.title = title;
  if (artist) out.artist = artist;
  if (album) out.album = album;
  if (duration !== null && duration >= 0) out.duration = Math.round(duration);
  return out;
}

function failEntry(
  state: FavoritesSyncState,
  entry: SyncEntry,
  error: SyncError,
  now: number,
  retryable: boolean,
): FavoritesSyncState {
  const attempts = entry.attempts + 1;
  const giveUp = !retryable || attempts >= SYNC_MAX_ATTEMPTS;
  const delay = error.kind === 'rate-limited' ? error.retryAfterMs ?? RATE_LIMIT_BACKOFF_MS : backoffDelayMs(attempts);
  const phase: SyncPhase = error.kind === 'rate-limited' ? 'rate-limited' : 'failed';
  const nextAt = giveUp ? RETRY_NEVER : now + delay;
  return { ...state, entries: { ...state.entries, [entry.key]: { ...entry, attempts, phase, nextAt, updatedAt: now, error } } };
}

/** 删除成功后清掉条目，但**保留/刷新墓碑**：否则下次对齐会把收藏复活 */
function dropEntry(state: FavoritesSyncState, key: string, now: number): FavoritesSyncState {
  const entries = { ...state.entries };
  delete entries[key];
  return { entries, tombstones: { ...state.tombstones, [key]: now }, lastReconciledAt: state.lastReconciledAt };
}

interface BackfillResult {
  state: FavoritesSyncState;
  rowId: number;
  /** 远端列表里没有这条 ⇒ 删除视为成功（幂等） */
  missing: boolean;
  revoke: boolean;
  error?: SyncError;
}

/** 删除任务的降级路径：`rowId` 缺失时先 `list()` 回填，顺手把整张表的 rowId 补齐 */
async function backfillRowId(
  state: FavoritesSyncState,
  gateway: FavoritesGateway,
  key: string,
  now: number,
): Promise<BackfillResult> {
  let rows: FavoriteRemoteRow[];
  try {
    rows = await gateway.list();
  } catch (err) {
    const info = classifySyncError(err);
    if (info.kind === 'unauthorized' || info.kind === 'forbidden') {
      return { state, rowId: 0, missing: false, revoke: true, error: info };
    }
    if (info.kind === 'not-found') return { state, rowId: 0, missing: true, revoke: false, error: info };
    const e = state.entries[key];
    return { state: e ? failEntry(state, e, info, now, isRetryable(info.kind)) : state, rowId: 0, missing: false, revoke: false, error: info };
  }
  const list = Array.isArray(rows) ? rows : [];
  const entries = { ...state.entries };
  for (const r of list) {
    if (!r || typeof r.key !== 'string' || !Number.isInteger(r.id) || r.id <= 0) continue;
    const e = entries[r.key];
    if (e && !(e.rowId > 0)) entries[r.key] = { ...e, rowId: r.id, updatedAt: now };
  }
  const next: FavoritesSyncState = { ...state, entries };
  const hit = list.find((r) => r && r.key === key && Number.isInteger(r.id) && r.id > 0);
  if (!hit) return { state: next, rowId: 0, missing: true, revoke: false };
  return { state: next, rowId: hit.id, missing: false, revoke: false };
}

type Bucket = 'rate' | 'fail';

interface Outcome {
  state: FavoritesSyncState;
  bucket: Bucket;
  revoke: boolean;
}

/** 统一处理一次失败的尝试：分类 → 落格 → 判断是否掉票 */
function settleFailure(cur: FavoritesSyncState, live: SyncEntry, err: unknown, now: number): Outcome {
  const info = classifySyncError(err);
  if (info.kind === 'unauthorized' || info.kind === 'forbidden') {
    return { state: cur, bucket: 'fail', revoke: true };
  }
  if (info.kind === 'not-found' && live.want === 'absent') {
    /* 远端 404 = 早没了：重复取消、别端已删、行被清理都走这条，幂等成功 */
    return { state: dropEntry(cur, live.key, now), bucket: 'fail', revoke: false };
  }
  return {
    state: failEntry(cur, live, info, now, isRetryable(info.kind)),
    bucket: info.kind === 'rate-limited' ? 'rate' : 'fail',
    revoke: false,
  };
}

/**
 * 跑一轮队列。**只碰 due 的条目**，跑完即返回，节奏由调用方决定（挂载后、登录后、定时器）。
 * 保证：任何异常都被收敛成状态，不外抛、不丢用户动作；掉票立刻停手并把排队项退回 local-only。
 */
export async function drainSyncQueue(
  state: FavoritesSyncState,
  gateway: FavoritesGateway,
  opts: DrainOptions = {},
): Promise<DrainResult> {
  const now = finiteOr(opts.now, Date.now());
  const auth: AuthState = opts.auth ?? 'member';
  const limit = Math.max(0, Math.trunc(opts.limit ?? SYNC_DRAIN_LIMIT));
  let cur = pruneTombstones(state, now);
  const result: DrainResult = {
    state: cur,
    synced: [],
    failed: [],
    rateLimited: [],
    parked: [],
    authRevoked: false,
    attempts: 0,
  };

  /* 没票：一个请求都不发。排队意图留在原地，等 promoteSession */
  if (auth !== 'member') return result;

  const due = dueEntries(cur, { now, auth }, limit);
  for (const item of due) {
    const live = cur.entries[item.key];
    if (!live) continue;
    result.attempts += 1;

    if (live.want === 'present') {
      const seed = seedOf(live);
      if (!seed) {
        /* 拿不到可用载荷 ⇒ 这条永远发不出去。记 unsupported 并停止自动重试，
           别让一个坏 key 每次刷新都去撞 400。 */
        cur = failEntry(cur, live, { kind: 'unsupported', status: 400, code: 'bad_request', retryAfterMs: null, message: '缺少可用的音源身份，未上传' }, now, false);
        result.failed.push(live.key);
        continue;
      }
      try {
        const id = await gateway.add(seed);
        const rowId = Number.isInteger(id) && id > 0 ? id : 0;
        cur = {
          ...cur,
          entries: { ...cur.entries, [live.key]: { ...live, want: 'present', phase: 'synced', rowId, attempts: 0, nextAt: now, updatedAt: now, seed, error: undefined } },
        };
        result.synced.push(live.key);
      } catch (err) {
        const out = settleFailure(cur, live, err, now);
        cur = out.state;
        if (out.revoke) {
          cur = demoteSession(cur, now);
          result.authRevoked = true;
          result.parked = Object.keys(cur.entries).filter((k) => cur.entries[k].phase === 'local-only');
          break;
        }
        (out.bucket === 'rate' ? result.rateLimited : result.failed).push(live.key);
      }
      continue;
    }

    /* want === 'absent'：取消收藏必须有数字行 id，没有就先回填 */
    try {
      let rowId = live.rowId;
      if (!(rowId > 0)) {
        const backfill = await backfillRowId(cur, gateway, live.key, now);
        cur = backfill.state;
        if (backfill.revoke) {
          cur = demoteSession(cur, now);
          result.authRevoked = true;
          result.parked = Object.keys(cur.entries).filter((k) => cur.entries[k].phase === 'local-only');
          break;
        }
        if (backfill.missing) {
          cur = dropEntry(cur, live.key, now);
          result.synced.push(live.key);
          continue;
        }
        if (!(backfill.rowId > 0)) {
          result.failed.push(live.key);
          continue;
        }
        rowId = backfill.rowId;
      }
      await gateway.remove(rowId);
      cur = dropEntry(cur, live.key, now);
      result.synced.push(live.key);
    } catch (err) {
      const out = settleFailure(cur, live, err, now);
      cur = out.state;
      if (out.revoke) {
        cur = demoteSession(cur, now);
        result.authRevoked = true;
        result.parked = Object.keys(cur.entries).filter((k) => cur.entries[k].phase === 'local-only');
        break;
      }
      if (out.state.entries[live.key] === undefined) {
        result.synced.push(live.key);
        continue;
      }
      (out.bucket === 'rate' ? result.rateLimited : result.failed).push(live.key);
    }
  }

  result.state = cur;
  return result;
}

/* ==========================================================================
   首次同步 / 对齐：并集 + 墓碑
   ========================================================================== */

export interface ReconcileInput {
  /** 远端当前收藏行（数字 id + key） */
  remote: FavoriteRemoteRow[];
  /** 本地收藏集合的 key */
  localKeys: Iterable<string>;
  auth?: AuthState;
  now?: number;
  /** 本地要新增上传的 key 的 seed 从哪来（上层从当前曲库取；取不到就停在 local-only） */
  seedFor?: (key: string) => FavoriteSeed | undefined;
}

export interface ReconcilePlan {
  /** 本地应当补上的 key（远端有、本地无、无墓碑）——顺序沿用远端返回顺序 */
  addLocal: string[];
  /** 本地有、远端没有，已排进上传队列的 key */
  queued: string[];
  /** 被墓碑压住、因此**没有**并进本地的远端行（顺带修好了 rowId） */
  tombstoned: string[];
  state: FavoritesSyncState;
}

/**
 * 把「远端列表」与「本地集合」对齐成一个新状态。**纯函数**：只算计划与队列，
 * 改本地收藏集合是调用方的事（返回的 `addLocal` 就是给它用的）。
 */
export function planReconcile(state: FavoritesSyncState, input: ReconcileInput): ReconcilePlan {
  const now = finiteOr(input.now, Date.now());
  const auth: AuthState = input.auth ?? 'member';
  const remote = Array.isArray(input.remote) ? input.remote : [];
  const local = new Set<string>();
  for (const k of input.localKeys) if (typeof k === 'string' && k) local.add(k);

  const plan: ReconcilePlan = { addLocal: [], queued: [], tombstoned: [], state };
  const entries: Record<string, SyncEntry> = { ...state.entries };
  const tombstones = { ...state.tombstones };
  const probe: FavoritesSyncState = { entries, tombstones, lastReconciledAt: 0 };
  const seen = new Set<string>();

  for (const row of remote) {
    if (!row || typeof row.key !== 'string' || !row.key || seen.has(row.key)) continue;
    seen.add(row.key);
    const rowId = Number.isInteger(row.id) && row.id > 0 ? row.id : 0;
    const prev = entries[row.key];
    if (isTombstoned(probe, row.key, now)) {
      /* 规则 3：本地明确取消过。不进本地，补一个删除任务，并用远端行的数字 id 修补 rowId */
      entries[row.key] = {
        key: row.key,
        want: 'absent',
        phase: canSync(auth, row.key) ? 'pending' : 'local-only',
        rowId: rowId > 0 ? rowId : prev?.rowId ?? 0,
        attempts: 0,
        nextAt: now,
        updatedAt: now,
        seed: prev?.seed,
        error: undefined,
      };
      plan.tombstoned.push(row.key);
      continue;
    }
    /* 规则 1：远端有、本地没有 ⇒ 并进本地（union）。同时记下行 id，取消时才发得出 DELETE */
    if (!local.has(row.key)) plan.addLocal.push(row.key);
    entries[row.key] = {
      key: row.key,
      want: 'present',
      phase: 'synced',
      rowId: rowId > 0 ? rowId : prev?.rowId ?? 0,
      attempts: 0,
      nextAt: now,
      updatedAt: now,
      seed: prev?.seed ?? (auth === 'member' ? input.seedFor?.(row.key) : undefined),
      error: undefined,
    };
    delete tombstones[row.key];
  }

  for (const key of local) {
    if (seen.has(key)) continue;
    const prev = entries[key];
    const seed = prev?.seed ?? input.seedFor?.(key);
    if (canSync(auth, key) && seed) {
      /* 规则 2：本地有、远端没有 ⇒ 排队上传，绝不反过来抹掉本地点赞 */
      entries[key] = { key, want: 'present', phase: 'pending', rowId: prev?.rowId ?? 0, attempts: 0, nextAt: now, updatedAt: now, seed };
      plan.queued.push(key);
      continue;
    }
    entries[key] = { key, want: 'present', phase: 'local-only', rowId: prev?.rowId ?? 0, attempts: 0, nextAt: now, updatedAt: now, seed };
  }

  /* 既不在远端也不在本地的条目：只有「还欠一次删除」的留着，其它清掉，防表无界增长 */
  for (const key of Object.keys(entries)) {
    if (local.has(key) || seen.has(key)) continue;
    if (isTombstoned(probe, key, now) && entries[key].want === 'absent') continue;
    delete entries[key];
  }

  plan.state = { entries, tombstones, lastReconciledAt: now };
  return plan;
}

/** 给 UI 的一句话状态，上层不必自己 switch */
export function describePhase(phase: SyncPhase | null, key: string): string {
  if (!phase) return '未同步';
  if (phase === 'local-only') return isSyncableKey(key) ? '仅本机（未登录）' : '仅本机（该曲目无法同步）';
  if (phase === 'pending') return '等待同步';
  if (phase === 'synced') return '已同步';
  if (phase === 'rate-limited') return '限流，稍后重试';
  return '同步失败，可重试';
}

/* ==========================================================================
   存档净化（playlistStore 的 persist 用它）
   ========================================================================== */

const PHASES: readonly SyncPhase[] = ['local-only', 'pending', 'synced', 'failed', 'rate-limited'];
const WANTS: readonly SyncWant[] = ['present', 'absent'];
const FAILURE_KINDS: readonly SyncFailureKind[] = [
  'offline',
  'rate-limited',
  'unauthorized',
  'forbidden',
  'not-found',
  'bad-request',
  'unsupported',
  'server',
  'unknown',
];

function pickIn<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

function pickInt(v: number | null, min: number, max: number, fallback: number): number {
  if (v === null) return fallback;
  const n = Math.trunc(v);
  if (n < min || n > max) return fallback;
  return n;
}

function sanitizeSeed(v: unknown): FavoriteSeed | undefined {
  const rec = asRecord(v);
  if (!rec) return undefined;
  const source = readString(rec, 'source').slice(0, 64);
  const id = readString(rec, 'id').slice(0, 256);
  if (!source || !id) return undefined;
  const seed: FavoriteSeed = { source, id };
  const title = readString(rec, 'title');
  const artist = readString(rec, 'artist');
  const album = readString(rec, 'album');
  const duration = readNumber(rec, 'duration');
  if (title) seed.title = title.slice(0, 200);
  if (artist) seed.artist = artist.slice(0, 120);
  if (album) seed.album = album.slice(0, 120);
  if (duration !== null && duration >= 0) seed.duration = Math.min(86_400, Math.round(duration));
  return seed;
}

function sanitizeError(v: unknown): SyncError | undefined {
  const rec = asRecord(v);
  if (!rec) return undefined;
  const kind = pickIn<SyncFailureKind>(rec.kind, FAILURE_KINDS, 'unknown');
  const rawRetry = readNumber(rec, 'retryAfterMs');
  return {
    kind,
    status: pickInt(readNumber(rec, 'status'), 0, 599, 0),
    code: readString(rec, 'code').slice(0, 48) || 'unknown',
    retryAfterMs: rawRetry === null || rawRetry < 0 ? null : Math.min(Math.trunc(rawRetry), RETRY_AFTER_MAX_MS),
    message: readString(rec, 'message').slice(0, 240),
  };
}

/**
 * 存档净化：坏形状整格丢弃，绝不 throw。非 `source:id` 形状的 key 连 local-only 都不配——
 * 一个非字符串 key 会污染所有集合，直接不认。超封顶按 `updatedAt` 留最新的。
 */
export function sanitizeSyncState(raw: unknown): FavoritesSyncState {
  const rec = asRecord(raw);
  const entries: Record<string, SyncEntry> = {};
  const rawEntries = asRecord(rec?.entries);
  const pairs = rawEntries ? Object.entries(rawEntries) : [];
  const sorted = pairs
    .map(([k, v]) => ({ k, v, at: readNumber(asRecord(v), 'updatedAt') ?? 0 }))
    .sort((a, b) => b.at - a.at);
  for (const { k, v } of sorted.slice(0, SYNC_ENTRY_CAP)) {
    const e = asRecord(v);
    if (!e) continue;
    const want = pickIn<SyncWant>(e.want, WANTS, 'present');
    let phase = pickIn<SyncPhase>(e.phase, PHASES, want === 'absent' ? 'pending' : 'local-only');
    /* 无音源身份的 key 不允许停在 pending：那是「等一个永远发不出的请求」 */
    if (!isSyncableKey(k) && phase !== 'synced') phase = 'local-only';
    const entry: SyncEntry = {
      key: k,
      want,
      phase,
      rowId: pickInt(readNumber(e, 'rowId'), 0, 2 ** 53, 0),
      attempts: pickInt(readNumber(e, 'attempts'), 0, 1_000_000, 0),
      /* nextAt 允许大到 RETRY_NEVER（那是「放弃自动重试」的哨兵，不是脏数据） */
      nextAt: pickInt(readNumber(e, 'nextAt'), 0, RETRY_NEVER, 0),
      updatedAt: pickInt(readNumber(e, 'updatedAt'), 0, RETRY_NEVER, 0),
    };
    const seed = sanitizeSeed(e.seed);
    if (seed) entry.seed = seed;
    const err = sanitizeError(e.error);
    if (err) entry.error = err;
    entries[k] = entry;
  }

  const tombstones: Record<string, number> = {};
  const rawTombs = asRecord(rec?.tombstones);
  if (rawTombs) {
    for (const [k, v] of Object.entries(rawTombs).slice(0, TOMBSTONE_CAP)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) tombstones[k] = Math.trunc(v);
    }
  }

  return {
    entries,
    tombstones,
    lastReconciledAt: pickInt(readNumber(rec, 'lastReconciledAt'), 0, RETRY_NEVER, 0),
  };
}

/** 当前同步表条数（测试用来验证封顶生效） */
export function countEntries(state: FavoritesSyncState): number {
  return Object.keys(state.entries).length;
}
