import { create } from 'zustand';
import type { Track } from '../data/music';
import { albumKey } from '../lib/albumGroups';
import {
  fetchCatalogAlbums,
  fetchCatalogTracks,
  rowToApiTrack,
  type ApiAlbumGroup,
  type ApiTrackRow,
} from '../lib/api';
import {
  backoffMsOf,
  classifyFailure,
  remoteOf,
  toLocalTracks,
  type FailureInfo,
} from '../lib/trackBridge';

/**
 * 音乐库的两个后端读数：入库目录曲目（`GET /api/v1/catalog/tracks`）与专辑聚合
 * （`GET /api/v1/catalog/albums`）。
 *
 * 为什么不塞进 `playerStore`：那边的 `tracks` 是**播放真源**（队列下标指着它），
 * 由 `loadCatalog()` 用实时发现批次（`/trending`）整表替换，且被
 * `playerStore.catalog.test.ts` 按请求条数与曲目 id 锁死。入库目录是同一批曲目的
 * **服务端镜像**（收藏/入库时 upsert 出来的行，字段比实时批次更全，`album` 就是典型），
 * 它是展示用的第二半，不该顶掉真源。两半按远端键 `source:id` 去重合并的口径在
 * `mergeLibraryTracks()`，消费方是 `components/LibraryView.tsx`。
 *
 * 装载策略与 `loadCatalog()` 同形：模块级在飞去重（同一帧两处调用只发一份请求）、
 * `ready` 之后复用、限流按后端 `Retry-After` 退避、失败绝不清空已有读数。
 * 两条半区各自成败——`/catalog/tracks` 成了 `/catalog/albums` 500 时，曲目列表照用，
 * 只是专辑墙回到「派生」口径，界面无须为另一半的失败撒谎。
 */

export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 后端 `store/pageOf` 的上限（`internal/store/library.go`），一次取满一页 */
export const LIBRARY_PAGE_LIMIT = 200;
/** 整张专辑补取时的上限，同一口径 */
const ALBUM_TRACKS_LIMIT = 200;

/** 一条半区的装载状态：`total` 是后端登记数，可能大于一页里的条数 */
export interface LibraryLeg {
  status: LibraryStatus;
  error: FailureInfo | null;
  /** 限流闸门：这个时刻之前不再打这一路 */
  retryAt: number;
  total: number;
}

export interface LibraryLoadResult {
  /** 两条半区都成功（复用已成功的结果也算成功） */
  ok: boolean;
  /** 这一轮一个请求都没发 */
  reused: boolean;
  /** 第一个失败的分类；两条都失败时报曲目那条（界面先说曲目列表） */
  failure: FailureInfo | null;
  tracks: Track[];
  albums: ApiAlbumGroup[];
}

export interface AlbumTracksResult {
  tracks: Track[];
  failure: FailureInfo | null;
}

interface LibrarySlice {
  /** 入库目录的曲目，已换算成界面形状（`rowToApiTrack` → `toLocalTracks`） */
  tracks: Track[];
  /** 入库目录的专辑聚合行 */
  albums: ApiAlbumGroup[];
  tracksLeg: LibraryLeg;
  albumsLeg: LibraryLeg;
  loadedAt: number;
}

interface LibraryActions {
  load: (opts?: { force?: boolean }) => Promise<LibraryLoadResult>;
  refresh: () => Promise<LibraryLoadResult>;
  /** 按「专辑名 + 歌手」把整张专辑的入库曲目取回来（专辑卡在当前合并表里解析不到时用） */
  albumTracks: (name: string, artist: string) => Promise<AlbumTracksResult>;
  reset: () => void;
}

export type LibraryState = LibrarySlice & LibraryActions;

const emptyLeg = (): LibraryLeg => ({ status: 'idle', error: null, retryAt: 0, total: 0 });

export function createInitialLibrary(): LibrarySlice {
  return {
    tracks: [],
    albums: [],
    tracksLeg: emptyLeg(),
    albumsLeg: emptyLeg(),
    loadedAt: 0,
  };
}

/**
 * 在飞的装载（模块级而不是 state）：与 `playerStore` 的 `inflight` 同一个理由——
 * `set({status:'loading'})` 要等 React 提交才可见，靠 state 判重会漏。
 * 这里只有一种请求形状（固定 limit 的第一页），所以不需要签名比较。
 */
let inflight: Promise<LibraryLoadResult> | null = null;

/** 专辑曲目补取的会话缓存：只存成功结果，失败要让下一次点击还能重试 */
const albumCache = new Map<string, Track[]>();
const ALBUM_CACHE_CAP = 40;
const albumInflight = new Map<string, Promise<AlbumTracksResult>>();

/** 行 → 界面曲目：丢掉本地数字主键，只认 `source + externalId`，与实时批次同一种 id */
function rowsToTracks(rows: readonly ApiTrackRow[]): Track[] {
  return toLocalTracks((Array.isArray(rows) ? rows : []).map(rowToApiTrack));
}

/**
 * 合并「入库目录」与「实时批次」两半，供音乐库的曲目列表与专辑派生共用：
 * 入库目录在前（它是稳定身份，且带后端补全的专辑/封面），实时批次里没见过的键跟在后面。
 * 去重键取远端身份 `source:id`；本地夹具（`t1..t8`，无 `remote`）不参与跨源去重，
 * 因为它们的 id 本来就不可能与远端键相撞。
 */
export function mergeLibraryTracks(
  live: readonly Track[],
  library: readonly Track[],
): Track[] {
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const list of [library, live]) {
    for (const track of Array.isArray(list) ? list : []) {
      if (!track || typeof track.id !== 'string' || !track.id) continue;
      const key = remoteOf(track)?.key ?? track.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(track);
    }
  }
  return out;
}

export const useLibraryStore = create<LibraryState>()((set, get) => ({
  ...createInitialLibrary(),

  load: (opts = {}) => {
    if (inflight) return inflight;
    const force = opts.force === true;
    const now = Date.now();
    /* 半区是否需要重新打后端：ready 复用；error 且仍在退避窗口里不打第二下 */
    const needs = (leg: LibraryLeg) =>
      force
        ? true
        : leg.status !== 'ready' && !(leg.status === 'error' && leg.retryAt > now);

    const s = get();
    const wantTracks = needs(s.tracksLeg);
    const wantAlbums = needs(s.albumsLeg);
    if (!wantTracks && !wantAlbums) {
      const failure = s.tracksLeg.error ?? s.albumsLeg.error;
      return Promise.resolve({
        ok: !failure,
        reused: true,
        failure,
        tracks: s.tracks,
        albums: s.albums,
      });
    }

    if (wantTracks) set({ tracksLeg: { ...s.tracksLeg, status: 'loading', error: null } });
    if (wantAlbums) set({ albumsLeg: { ...s.albumsLeg, status: 'loading', error: null } });

    const run = async (): Promise<LibraryLoadResult> => {
      let tracksFailure: FailureInfo | null = null;
      let albumsFailure: FailureInfo | null = null;

      if (wantTracks) {
        try {
          const res = await fetchCatalogTracks({ limit: LIBRARY_PAGE_LIMIT });
          set({
            tracks: rowsToTracks(res.tracks),
            tracksLeg: { status: 'ready', error: null, retryAt: 0, total: res.total },
          });
        } catch (err) {
          tracksFailure = classifyFailure(err);
          set((cur) => ({
            tracksLeg: {
              ...cur.tracksLeg,
              status: 'error',
              error: tracksFailure,
              retryAt: Date.now() + backoffMsOf(err),
            },
          }));
        }
      }

      if (wantAlbums) {
        try {
          const res = await fetchCatalogAlbums({ limit: LIBRARY_PAGE_LIMIT });
          set({
            albums: res.albums,
            albumsLeg: { status: 'ready', error: null, retryAt: 0, total: res.total },
          });
        } catch (err) {
          albumsFailure = classifyFailure(err);
          set((cur) => ({
            albumsLeg: {
              ...cur.albumsLeg,
              status: 'error',
              error: albumsFailure,
              retryAt: Date.now() + backoffMsOf(err),
            },
          }));
        }
      }

      set({ loadedAt: Date.now() });
      const after = get();
      const failure = tracksFailure ?? albumsFailure;
      return {
        ok: !failure,
        reused: false,
        failure,
        tracks: after.tracks,
        albums: after.albums,
      };
    };

    const entry = run();
    inflight = entry;
    /* 完成即摘掉（比较对象身份，不会误伤后来者）；run 自己吞掉两条半区的异常，不会 reject */
    const done = () => {
      if (inflight === entry) inflight = null;
    };
    entry.then(done, done);
    return entry;
  },

  refresh: () => get().load({ force: true }),

  albumTracks: async (name, artist) => {
    const album = typeof name === 'string' ? name.trim() : '';
    if (!album) return { tracks: [], failure: null };
    const singer = typeof artist === 'string' ? artist.trim() : '';
    const key = albumKey(album, singer);
    const cached = albumCache.get(key);
    if (cached) return { tracks: cached, failure: null };
    const pending = albumInflight.get(key);
    if (pending) return pending;

    const run = async (): Promise<AlbumTracksResult> => {
      try {
        const res = await fetchCatalogTracks({
          album,
          ...(singer ? { artist: singer } : {}),
          limit: ALBUM_TRACKS_LIMIT,
        });
        const tracks = rowsToTracks(res.tracks);
        /* 空结果也缓存：后端确实没有这张专辑的行时，反复点同一张卡不该反复打接口 */
        if (tracks.length) {
          albumCache.set(key, tracks);
          while (albumCache.size > ALBUM_CACHE_CAP) {
            const oldest = albumCache.keys().next();
            if (oldest.done) break;
            albumCache.delete(oldest.value);
          }
        }
        return { tracks, failure: null };
      } catch (err) {
        return { tracks: [], failure: classifyFailure(err) };
      } finally {
        albumInflight.delete(key);
      }
    };

    const entry = run();
    albumInflight.set(key, entry);
    return entry;
  },

  reset: () => {
    inflight = null;
    albumCache.clear();
    albumInflight.clear();
    set(createInitialLibrary());
  },
}));

/** 仅供测试复位（模块级缓存在 store 之外，光 setState 清不掉） */
export function resetLibraryStore(): void {
  useLibraryStore.getState().reset();
}
