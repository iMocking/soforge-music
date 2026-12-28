/**
 * 收藏落地的胶水层：把「旧播放器存档里那份 `liked`」一次性搬进 `playlistStore` 的收藏集，
 * 并在播放器页挂载时做一次「探票 + 对齐」。`lib/favoritesGateway.ts` 负责形状与网络，
 * 本文件负责**状态与副作用的落点**，两边都不重复实现判定。
 *
 * ## 为什么必须播种（而不是指望 playlistStore 自己认老形状）
 * `store/playlistStore.ts:686` 的 `sanitizeFavorites()` 确实兼容 `Record<key, boolean>` 老形状，
 * 但它只在**自己的**存档键 `soforge-music-playlists-v1` 的 `merge` 里被调用
 * （`playlistStore.ts:1198` 起），永远看不见 `soforge-music-design-v1` 里的 `state.liked`。
 * 所以老用户点了个赞、升了版，收藏集会是空的——必须显式搬一次。
 *
 * ## 为什么不会复活已取消的收藏
 * 取键走 `playerStore.takeLegacyLikedSeeds()`：**取一次即清空**，而那次 `set()` 会立刻用新的
 * `partialize` 覆写存档（里面已经没有 `liked` 了）。于是旧键最多被搬一次，
 * 用户之后取消的收藏不会在下次刷新被老存档拉回来。
 */
import type { Track } from '../data/music';
import {
  authStateOf,
  favoriteSeedOf,
  favoritesGateway,
  registerFavoriteTracks,
  seedForCatalog,
} from './favoritesGateway';
import type { AuthState } from './favoritesSync';
import { favoriteStatusText, usePlaylistStore, type ToggleFavoriteResult } from '../store/playlistStore';
import { usePlayerStore } from '../store/playerStore';

/* ==========================================================================
   1. 一次性播种
   ========================================================================== */

/**
 * 把旧存档点过赞的键搬进收藏集。返回**真正新增**的键（本来就在收藏里的会被跳过，
 * 免得把 `addedAt` 改到当下、把老收藏顶到列表最前）。
 *
 * 默认自己从 playerStore 取键（取一次即清空）；`opts.keys` 是给单测/调试台的注入口，
 * 因为 `takeLegacyLikedSeeds` 每页面只能兑现一次，第二次调它必然拿到空数组。
 * 播种时票可能还没探过（`auth === null`），那些 `source:id` 的键会先落在 local-only；
 * 后面 `bootstrapFavorites()` 里的 `setAuth('member', { seedFor })` 会把它们 promote 进队。
 */
export function seedLegacyFavorites(opts: { keys?: readonly string[] } = {}): string[] {
  const keys = opts.keys ?? usePlayerStore.getState().takeLegacyLikedSeeds();
  if (!keys.length) return [];
  const catalog = usePlayerStore.getState().tracks;
  const known = new Set(catalog.map((t) => (typeof t?.id === 'string' ? t.id.trim() : '')));
  const seedFor = seedForCatalog(catalog);
  const store = usePlaylistStore.getState();
  const added: string[] = [];
  for (const raw of keys) {
    const key = `${raw ?? ''}`.trim();
    if (!key || store.favorites[key]) continue;
    /* 带冒号的按远端身份收下（云端那行可能还没进当前曲库）；裸键只认曲库里真有的那 8 个，
       旧存档被写坏出来的鬼键（`ghost`）不进收藏集 —— 沿用 wave-1 `sanitizeLiked` 的口径 */
    if (!key.includes(':') && !known.has(key)) continue;
    store.setFavorite(key, true, { seed: seedFor(key) });
    added.push(key);
  }
  return added;
}

/* ==========================================================================
   2. 统一写入口（NowView 的心形按钮与播放器页的 H 键共用）
   ========================================================================== */

export interface FavoriteToggleOutcome extends ToggleFavoriteResult {
  /** 实际写进收藏集的 key */
  key: string;
  /** 一句话同步状态：仅本机 / 等待同步 / 已同步 …（`describePhase` 的产物） */
  status: string;
  /** 这一刻有没有票 */
  auth: AuthState;
}

/**
 * 「收藏 / 取消收藏这一首」的唯一入口。
 *
 * 三个动作按顺序发生，缺一不可：
 * 1. 探票（`authStateOf()`）。若和 store 里记的不一致（刚登录、刚被 401 打过），先 `setAuth`
 *    对齐——否则 `wantPresent` 会按旧格子判定，把有票的 key 白留在 local-only。
 * 2. `toggleFavorite(key, { seed })`：本地立即生效（乐观），远端只进队列。
 *    本地演示曲目拿不到 seed（裸 key），收藏照样记，格子钉在 local-only——**不是失败**。
 * 3. 真排进队了才顺手跑一轮出队——**收藏与取消都要推**（取消是一条 DELETE 任务，不推它就压在队里）；
 *    没票 / 裸 key 的格子仍是 local-only，一个请求都不发。失败静默（状态机自带退避），
 *    收藏动作绝不影响播放。
 */
export function toggleTrackFavorite(track: Track | null | undefined, opts: { now?: number } = {}): FavoriteToggleOutcome | null {
  const key = typeof track?.id === 'string' ? track.id.trim() : '';
  if (!key) return null;
  const store = usePlaylistStore.getState();
  const auth = authStateOf();
  const seed = favoriteSeedOf(track);
  if (store.auth !== auth) {
    store.setAuth(auth, { now: opts.now, seedFor: seedForCatalog(usePlayerStore.getState().tracks) });
  }
  const res = usePlaylistStore.getState().toggleFavorite(key, { seed, now: opts.now });
  if (res.phase === 'pending') queueDrain(opts.now);
  return {
    ...res,
    key,
    auth,
    status: favoriteStatusText(usePlaylistStore.getState(), key),
  };
}

/** 跑一轮队列，任何异常都咽掉：同步是后台的事，不该冒泡到界面 */
export async function drainQuietly(now?: number): Promise<void> {
  try {
    await usePlaylistStore.getState().syncFavorites({ gateway: favoritesGateway(), now });
  } catch {
    /* 状态机已经把失败记进格子（含退避），这里没有要补救的 */
  }
}

/**
 * 后台出队：排成一条串，前一轮没跑完就不会并发打第二条。
 * `App.tsx` 里没有收藏队列的驱动器（那是别人的文件，本轮不动），所以「点了赞要上传」这件事
 * 由本层负责推动；界面只 fire-and-forget，测试用 `awaitPendingSync()` 拿到本轮结束。
 */
let drainChain: Promise<void> = Promise.resolve();

function queueDrain(now?: number): void {
  drainChain = drainChain.then(() => drainQuietly(now));
}

/** 等当前排队的同步全部落地（含失败），只给测试与「手动重试」用 */
export function awaitPendingSync(): Promise<void> {
  return drainChain;
}

/* ==========================================================================
   3. 挂载引导
   ========================================================================== */

export interface FavoritesBootstrapResult {
  auth: AuthState;
  /** 本次真正从旧存档搬过来的键 */
  seeded: string[];
  /** 有没有打这一次对齐请求 */
  reconciled: boolean;
}

/** 每次页面加载只跑一遍：StrictMode 的双挂载与多组件挂载都靠它挡 */
let booted = false;

/** 单测之间复位（同一个 jsdom 里跑多个用例时用） */
export function resetFavoritesBootstrap(): void {
  booted = false;
}

export function favoritesBootstrapped(): boolean {
  return booted;
}

/**
 * 播放器页首次挂载时的一次性接线：登记曲库元数据 → 播种旧收藏 → 探票 → （有票才）对齐。
 *
 * 全程不会抛：`reconcileFavorites` 内部的失败都收敛进状态格子，这里再包一层 `try` 只是防
 * 「后端没起 + fetch 未定义」这类环境级异常。任何情况下都不影响播放。
 */
export async function bootstrapFavorites(opts: { now?: number; reconcile?: boolean; force?: boolean } = {}): Promise<FavoritesBootstrapResult> {
  if (booted && !opts.force) {
    return { auth: usePlaylistStore.getState().auth ?? 'unknown', seeded: [], reconciled: false };
  }
  booted = true;
  const tracks = usePlayerStore.getState().tracks;
  registerFavoriteTracks(tracks);
  const seeded = seedLegacyFavorites();
  const auth = authStateOf();
  usePlaylistStore.getState().setAuth(auth, { now: opts.now, seedFor: seedForCatalog(tracks) });
  let reconciled = false;
  /* 没票不发请求：游客的收藏只落本机，掉票的 401 交给真正有票那一次去判 */
  if (auth === 'member' && opts.reconcile !== false) {
    try {
      /* 播种与 setAuth 之间 `loadCatalog()` 可能已经把真源换掉了，seedFor 按最新那张表算 */
      await usePlaylistStore.getState().reconcileFavorites({
        gateway: favoritesGateway(),
        now: opts.now,
        seedFor: seedForCatalog(usePlayerStore.getState().tracks),
      });
      reconciled = true;
    } catch {
      reconciled = false;
    }
  }
  return { auth, seeded, reconciled };
}
