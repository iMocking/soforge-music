/**
 * 登录会话真源：令牌（`lib/api.ts` 的 `soforge.token`）+ 会话摘要（`soforge-music-auth-v1`）。
 *
 * 形状对齐 `design/scripts/auth.js` 的 session：只落 `{signedIn, method, methodLabel, account, ts}`，
 * 其中 `account` 是脱敏后的邮箱（首字 + `***` + 域名），完整邮箱只留在内存态的 `user` 里。
 * 用户数据（`user` / 到期时间）不落盘；刷新页面后凭 token 调 `/me` 复核。
 *
 * 关键取舍：
 * - 只有 `meta` 存在时挂载才调 `/me`：旧版本只存过 token（或单测直接 `setToken`）的会话
 *   没有摘要，按「有票即登录」处理，省一次请求也不改写既有行为；有摘要时由 `/me` 确认
 *   并刷新昵称/邮箱等资料，401/403 才清会话，网络/5xx 只把状态标成 `offline` 不清票。
 * - 任何带票请求得到 401 都由 `onUnauthorized` 统一落这里：清票 + 摘要、降级收藏同步，
 *   本地播放队列、收藏与偏好都保留（退出不清本机数据，只停同步）。
 * - 后端没有注销/刷新端点：退出登录是本地清会话，已发 token 在服务端到期前仍有效。
 */
import { create } from 'zustand';
import {
  ApiError,
  clearToken,
  fetchMe,
  getToken,
  loginWithEmailCode,
  onUnauthorized,
  setToken,
  type ApiUser,
  type LoginResult,
} from '../lib/api';
import {
  favoritesGateway,
  registerFavoriteTracks,
  seedForCatalog,
} from '../lib/favoritesGateway';
import { usePlayerStore } from './playerStore';
import { usePlaylistStore } from './playlistStore';

export const AUTH_STORAGE_KEY = 'soforge-music-auth-v1';
export const AUTH_METHOD_LABEL = '邮箱验证码登录';

export interface AuthSessionMeta {
  signedIn: true;
  method: 'email';
  methodLabel: string;
  account: string;
  ts: number;
}

export type AuthStatus = 'checking' | 'ready' | 'offline';
export type AuthEndedReason = 'logout' | 'expired';

export interface AuthStoreState {
  /** 挂载时已读过本地会话（无论有没有票） */
  hydrated: boolean;
  signedIn: boolean;
  /** `checking` = 正在用 /me 复核；`offline` = 复核没连上但保留会话 */
  status: AuthStatus;
  meta: AuthSessionMeta | null;
  /** 仅内存：完整用户资料（未落盘） */
  user: ApiUser | null;
  expiresAt: string;
  lastEnded: AuthEndedReason | null;
  /** 每次登录/退出/过期递增，排队同步用它判断会话是否已更换 */
  sessionId: number;
}

const initialState: AuthStoreState = {
  hydrated: false,
  signedIn: false,
  status: 'ready',
  meta: null,
  user: null,
  expiresAt: '',
  lastEnded: null,
  sessionId: 0,
};

export const useAuthStore = create<AuthStoreState>(() => ({ ...initialState }));

/** 邮箱脱敏：首字 + `***` + `@域名`；拿不到合法形状就如实返回或退回中性称呼 */
export function maskAccount(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  const at = raw.indexOf('@');
  if (at > 0) return `${raw[0]}***${raw.slice(at)}`;
  return raw || '已登录账号';
}

/** 读会话摘要；损坏/形状不符一律当没有（不把用户的登录态判成有效） */
export function readAuthMeta(): AuthSessionMeta | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSessionMeta> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.signedIn !== true) return null;
    const account = typeof parsed.account === 'string' ? parsed.account.trim() : '';
    if (!account) return null;
    const ts = Number(parsed.ts);
    return {
      signedIn: true,
      method: 'email',
      methodLabel: typeof parsed.methodLabel === 'string' && parsed.methodLabel.trim() ? parsed.methodLabel : AUTH_METHOD_LABEL,
      account,
      ts: Number.isFinite(ts) && ts > 0 ? Math.round(ts) : Date.now(),
    };
  } catch {
    return null;
  }
}

export function writeAuthMeta(meta: AuthSessionMeta | null): void {
  try {
    if (meta) localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(meta));
    else localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    /* 隐私模式下 localStorage 会抛：内存态照常工作即可 */
  }
}

/* ==========================================================================
   收藏同步对齐（登录后 promote + 拉一次云端收藏，退出/过期降级）
   ========================================================================== */

function seedForNow(): (key: string) => ReturnType<ReturnType<typeof seedForCatalog>> {
  return seedForCatalog(usePlayerStore.getState().tracks);
}

function alignFavoritesForMember(now?: number): void {
  const tracks = usePlayerStore.getState().tracks;
  registerFavoriteTracks(tracks);
  const store = usePlaylistStore.getState();
  store.setAuth('member', { now, seedFor: seedForNow() });
  enqueueAuthSideEffect(async () => {
    try {
      await usePlaylistStore.getState().reconcileFavorites({
        gateway: favoritesGateway(),
        now,
        seedFor: seedForNow(),
      });
    } catch {
      /* 失败已收进播放列表状态格子；网络问题不阻断登录 */
    }
  });
}

function demoteFavoritesForGuest(now?: number): void {
  try {
    const store = usePlaylistStore.getState();
    store.setAuth('guest', { now, seedFor: seedForNow() });
  } catch {
    /* 收藏状态机不应影响会话清理 */
  }
}

let sideEffectChain: Promise<void> = Promise.resolve();

function enqueueAuthSideEffect(task: () => Promise<void>): void {
  sideEffectChain = sideEffectChain.then(task, task);
}

/** 等登录后触发的收藏对齐跑完（只给测试/验收用） */
export function awaitAuthSideEffects(): Promise<void> {
  return sideEffectChain;
}

/* ==========================================================================
   会话动作
   ========================================================================== */

let hydrateSeq = 0;
let inflightHydrate: { token: string; promise: Promise<void> } | null = null;

/** 挂载时从 localStorage 恢复会话；有摘要时向 /me 复核，失败按错误类别区分处理 */
export function hydrateAuth(): Promise<void> {
  const token = getToken();
  if (inflightHydrate && inflightHydrate.token === token) return inflightHydrate.promise;
  const seq = ++hydrateSeq;
  const promise = runHydrate(token, seq).finally(() => {
    if (inflightHydrate?.promise === promise) inflightHydrate = null;
  });
  inflightHydrate = { token, promise };
  return promise;
}

async function runHydrate(token: string, seq: number): Promise<void> {
  const meta = readAuthMeta();
  if (!token) {
    if (meta) writeAuthMeta(null);
    useAuthStore.setState((s) => ({
      hydrated: true,
      signedIn: false,
      status: 'ready',
      meta: null,
      user: null,
      expiresAt: '',
      sessionId: s.sessionId + (s.signedIn ? 1 : 0),
    }));
    return;
  }
  if (!meta) {
    /* 旧会话/单测直接 setToken：按有票即登录处理，不冒额外 /me 请求 */
    useAuthStore.setState({
      hydrated: true,
      signedIn: true,
      status: 'ready',
      meta: null,
      user: null,
      expiresAt: '',
    });
    return;
  }
  useAuthStore.setState({
    hydrated: true,
    signedIn: true,
    status: 'checking',
    meta,
    user: null,
    expiresAt: '',
  });
  try {
    const me = await fetchMe();
    if (seq !== hydrateSeq) return;
    if (getToken() !== token || !useAuthStore.getState().signedIn) return;
    const account = me.user.email ? maskAccount(me.user.email) : meta.account;
    const nextMeta: AuthSessionMeta = { ...meta, account };
    writeAuthMeta(nextMeta);
    useAuthStore.setState({ status: 'ready', meta: nextMeta, user: me.user });
  } catch (err) {
    if (seq !== hydrateSeq) return;
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      expireSession('expired');
      return;
    }
    /* 离线/5xx/形状异常：保留会话与票，只标注未复核成功 */
    useAuthStore.setState({ status: 'offline' });
  }
}

/** 会话结束的统一清理：清 token + 摘要，降级收藏同步，保留本机队列/收藏/偏好 */
function endSession(reason: AuthEndedReason): boolean {
  const hadSession = useAuthStore.getState().signedIn || !!getToken() || !!readAuthMeta();
  hydrateSeq++;
  if (inflightHydrate) inflightHydrate = null;
  clearToken();
  writeAuthMeta(null);
  useAuthStore.setState((s) => ({
    hydrated: true,
    signedIn: false,
    status: 'ready',
    meta: null,
    user: null,
    expiresAt: '',
    /* 游客撞 401（本来就没有会话）不算「退出/过期」：沿用已有 lastEnded（通常为 null）、
       不换 sessionId，也不把收藏状态机降级（它本来就在 guest）。
       沿用而不是强制置 null：会话刚过期后并发的第二个 401 不能把 expired 抹掉 */
    lastEnded: hadSession ? reason : s.lastEnded,
    sessionId: hadSession ? s.sessionId + 1 : s.sessionId,
  }));
  if (hadSession) demoteFavoritesForGuest();
  return hadSession;
}

/** 退出登录：后端无注销端点，只清本机会话；本地队列与收藏原样保留，账号停止同步 */
export function logout(): void {
  endSession('logout');
}

/** 过期/被撤销：与退出相同地清会话，但 `lastEnded` 记为 `expired` 供界面区分提示 */
export function expireSession(reason: AuthEndedReason = 'expired'): boolean {
  return endSession(reason);
}

/** 邮箱验证码登录：成功后写 token + 摘要，并异步对齐收藏（不阻塞界面跳转） */
export async function loginWithCode(email: string, code: string): Promise<LoginResult> {
  const result = await loginWithEmailCode(email, code);
  const account = maskAccount(result.user.email || email);
  const meta: AuthSessionMeta = {
    signedIn: true,
    method: 'email',
    methodLabel: AUTH_METHOD_LABEL,
    account,
    ts: Date.now(),
  };
  hydrateSeq++;
  inflightHydrate = null;
  setToken(result.token);
  writeAuthMeta(meta);
  useAuthStore.setState((s) => ({
    hydrated: true,
    signedIn: true,
    status: 'ready',
    meta,
    user: result.user,
    expiresAt: result.expiresAt,
    lastEnded: null,
    sessionId: s.sessionId + 1,
  }));
  alignFavoritesForMember();
  return result;
}

/* 任何需要登录的接口撞上 401 都同步收口：清票 + 摘要，并把收藏同步降成 guest */
onUnauthorized(() => {
  expireSession('expired');
});

/** 单测复位：不算退出登录（不写 lastEnded），可选清掉本地会话键 */
export function resetAuthForTests(opts: { clearStorage?: boolean } = {}): void {
  hydrateSeq++;
  inflightHydrate = null;
  sideEffectChain = Promise.resolve();
  if (opts.clearStorage) {
    clearToken();
    writeAuthMeta(null);
  }
  useAuthStore.setState({ ...initialState });
}

export { setToken };
