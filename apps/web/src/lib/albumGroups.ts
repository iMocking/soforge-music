import type { Track } from '../data/music';
import { albumFaceOf, hueOf, realAlbumOf, remoteOf } from './trackBridge';
import type { ApiAlbumGroup } from './api';

/**
 * 曲库里的一张专辑（由当前曲库实时派生，不再写死本地专辑表）。
 * `tracks` 保持曲库顺序，整张专辑播放直接把它交给 `playTracks()`。
 */
export interface AlbumGroup {
  /** 非远端为 `local:专辑名\0歌手`，远端为 `remote:专辑名\0歌手` */
  id: string;
  name: string;
  artist: string;
  art: string | undefined;
  hue: number;
  year: number | null;
  tracks: Track[];
}

/**
 * 把当前曲库按专辑聚合：
 * - 没有独立专辑表，统一按「专辑名 + 歌手」聚合（远端与测试夹具同口径）；
 * - **没有真专辑名的曲目不进专辑列表**：桥接层给缺席值兜的「未知专辑」只服务单曲展示，
 *   拿它聚合会把一批互不相干的曲目绑成一张假专辑——后端 `internal/store/library.go`
 *   的 `ListCatalogAlbums` 正是用 `album <> ''` 排掉同一形态，两侧口径必须一致；
 * - 顺序按专辑在曲库中首次出现的位置，空 id 的脏条目直接跳过。
 */
export function groupTracksByAlbum(tracks: readonly Track[]): AlbumGroup[] {
  const groups = new Map<string, AlbumGroup>();
  for (const track of Array.isArray(tracks) ? tracks : []) {
    if (!track || typeof track.id !== 'string' || !track.id) continue;
    if (!realAlbumOf(track)) continue;
    const face = albumFaceOf(track);
    const prefix = remoteOf(track) ? 'remote' : 'local';
    const key = `${prefix}:${face.name}\u0000${track.artist}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        id: key,
        name: face.name,
        artist: track.artist,
        art: face.art,
        hue: face.hue,
        year: face.year,
        tracks: [],
      };
      groups.set(key, group);
    }
    group.tracks.push(track);
  }
  return [...groups.values()];
}

/* ==========================================================================
   专辑卡 = 后端入库目录（`GET /api/v1/catalog/albums`）∪ 当前曲库派生
   ========================================================================== */

/** 一张专辑卡的来源，决定「播放全部」要不要回后端补取曲目 */
export type AlbumOrigin = 'catalog' | 'derived' | 'both';

export interface AlbumCard extends AlbumGroup {
  origin: AlbumOrigin;
  /**
   * 入库目录登记的曲目数。当前那一页曲库里解析不到的时候用它显示「N 首」，
   * 并在点击播放时按 `album` + `artist` 回后端把整张专辑取回来；纯派生卡为 null。
   */
  remoteCount: number | null;
}

/** 专辑身份键：专辑名 + 歌手，与后端 `Group("album, artist")` 同口径 */
export function albumKey(name: string, artist: string): string {
  return `${name}\u0000${artist}`;
}

function positiveCount(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 合成音乐库的专辑列表：
 * - 入库目录的专辑排在前面（它们是稳定身份，且带后端登记的曲目数），当前曲库里
 *   能解析到曲目的那几张直接复用派生组的 `tracks`，标成 `both`；
 * - 曲库派生但后端还没登记的专辑跟在后面（远端批次里的真专辑名走这一档）；
 * - 后端行缺封面时按专辑身份确定性派生色相，交给 `Cover` 染色占位，不留破图。
 */
export function buildAlbumCards(
  catalogAlbums: readonly ApiAlbumGroup[] | null | undefined,
  tracks: readonly Track[],
): AlbumCard[] {
  const derived = groupTracksByAlbum(tracks);
  const derivedByKey = new Map<string, AlbumGroup>();
  for (const group of derived) derivedByKey.set(albumKey(group.name, group.artist), group);

  const out: AlbumCard[] = [];
  const taken = new Set<string>();
  for (const row of Array.isArray(catalogAlbums) ? catalogAlbums : []) {
    const name = trimmed(row?.name);
    if (!name) continue;
    const artist = trimmed(row?.artist);
    const key = albumKey(name, artist);
    if (taken.has(key)) continue;
    taken.add(key);
    const local = derivedByKey.get(key);
    if (local) {
      out.push({
        ...local,
        art: local.art ?? (trimmed(row.artworkUrl) || undefined),
        origin: 'both',
        remoteCount: positiveCount(row.trackCount),
      });
      continue;
    }
    const id = `catalog:${key}`;
    out.push({
      id,
      name,
      artist,
      art: trimmed(row.artworkUrl) || undefined,
      hue: hueOf(id),
      year: null,
      tracks: [],
      origin: 'catalog',
      remoteCount: positiveCount(row.trackCount),
    });
  }
  for (const group of derived) {
    const key = albumKey(group.name, group.artist);
    if (taken.has(key)) continue;
    taken.add(key);
    out.push({ ...group, origin: 'derived', remoteCount: null });
  }
  return out;
}
