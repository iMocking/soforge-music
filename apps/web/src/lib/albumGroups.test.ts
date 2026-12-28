import { describe, expect, it } from 'vitest';
import { TRACKS } from '../test/fixtures';
import type { ApiAlbumGroup } from './api';
import { hueOf, toLocalTrack, UNKNOWN_ALBUM } from './trackBridge';
import { buildAlbumCards, groupTracksByAlbum } from './albumGroups';

function remote(over: Partial<Parameters<typeof toLocalTrack>[0]> = {}) {
  return toLocalTrack({
    source: 'audius',
    id: 'a1',
    title: '远端曲',
    artist: '山风团',
    duration: 120,
    previewOnly: false,
    lossless: false,
    ...over,
  });
}

describe('groupTracksByAlbum', () => {
  it('非远端夹具按专辑名+歌手聚合成四张卡，顺序按首次出现，曲目保持曲库顺序', () => {
    const groups = groupTracksByAlbum(TRACKS);
    expect(groups.map((g) => g.id)).toEqual([
      'local:万妖图录\u0000姜月初',
      'local:午夜频道\u0000霓虹计划',
      'local:旷野信笺\u0000陈屿',
      'local:液态深渊\u0000OPAL',
    ]);
    expect(groups.map((g) => g.name)).toEqual(['万妖图录', '午夜频道', '旷野信笺', '液态深渊']);
    const wan = groups[0];
    expect(wan.artist).toBe('姜月初');
    expect(wan.year).toBeNull();
    expect(wan.art).toBeUndefined();
    expect(wan.tracks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(groups[2].tracks.map((t) => t.id)).toEqual(['t5', 't6']);
  });

  it('远端曲目没有独立专辑表：按专辑名 + 歌手聚合，不用单曲 key 当专辑身份', () => {
    const groups = groupTracksByAlbum([
      remote({ id: 'a1', album: 'Midnight', artist: 'Vector Field' }),
      remote({ id: 'a2', album: 'Folk', artist: 'Vector Field' }),
      remote({ id: 'a3', album: 'Midnight', artist: 'Vector Field', artwork: 'https://cdn/m.jpg' }),
      remote({ id: 'a4', album: 'Midnight', artist: 'Other' }),
    ]);
    expect(groups).toHaveLength(3);
    expect(groups[0].id).toBe('remote:Midnight\u0000Vector Field');
    expect(groups[0].tracks.map((t) => t.id)).toEqual(['audius:a1', 'audius:a3']);
    expect(groups[1].id).toBe('remote:Folk\u0000Vector Field');
    expect(groups[2].id).toBe('remote:Midnight\u0000Other');
    expect(groups[0].year).toBeNull();
  });

  /**
   * 本批推翻的旧口径（原断言逐字留在下面）：
   *   it('专辑名缺席时归入「未知专辑」，不同歌手仍各自成组')
   *   expect(groups.map((g) => g.name)).toEqual([UNKNOWN_ALBUM, UNKNOWN_ALBUM]);
   * 现断言：没有真专辑名的曲目**不进**专辑列表——`design/` 里没有「未知专辑」这个词，
   * 后端 `internal/store/library.go` 的 `ListCatalogAlbums` 也用 `album <> ''` 排掉同一形态；
   * 桥接层的兜底值只服务单曲展示，聚合层不许把互不相干的曲目绑成一张假专辑。
   */
  it('专辑名缺席（含纯空白）的曲目不进专辑列表，只有真专辑名成组', () => {
    const tracks = [
      remote({ id: 'a1', artist: '甲' }),
      remote({ id: 'a2', artist: '乙' }),
      remote({ id: 'a3', album: '   ', artist: '乙' }),
      remote({ id: 'a4', album: '有名字', artist: '乙' }),
    ];
    /* 桥接层仍给单曲兜一个「未知专辑」，被挡掉的是聚合而不是数据 */
    expect(tracks[0].album).toBe(UNKNOWN_ALBUM);
    const groups = groupTracksByAlbum(tracks);
    expect(groups.map((g) => g.name)).toEqual(['有名字']);
    expect(groups[0].tracks.map((t) => t.id)).toEqual(['audius:a4']);
    expect(groupTracksByAlbum(tracks.slice(0, 3))).toEqual([]);
  });

  it('混合曲库：非远端与远端各带前缀独立成组；脏条目与空输入被安全跳过', () => {
    const groups = groupTracksByAlbum([
      null as never,
      { ...TRACKS[0], id: '' },
      TRACKS[0],
      remote({ id: 'a1', album: 'Midnight', artist: 'Vector Field' }),
    ]);
    expect(groups.map((g) => g.id)).toEqual(['local:万妖图录\u0000姜月初', 'remote:Midnight\u0000Vector Field']);
    expect(groups[0].tracks.map((t) => t.id)).toEqual(['t1']);
    expect(groupTracksByAlbum([])).toEqual([]);
    expect(groupTracksByAlbum(null as never)).toEqual([]);
  });
});

describe('buildAlbumCards', () => {
  const midnight = [
    remote({ id: 'a1', album: 'Midnight', artist: 'Vector' }),
    remote({ id: 'a2', album: 'Midnight', artist: 'Vector' }),
  ];

  it('入库目录的专辑排在前面，能解析到曲目的复用派生组并标 both', () => {
    const rows: ApiAlbumGroup[] = [
      { name: 'Discovery', artist: 'Daft Punk', trackCount: 14, artworkUrl: 'https://cdn/d.jpg' },
      { name: 'Midnight', artist: 'Vector', trackCount: 2 },
    ];
    const cards = buildAlbumCards(rows, midnight);
    expect(cards.map((c) => [c.name, c.origin, c.remoteCount])).toEqual([
      ['Discovery', 'catalog', 14],
      ['Midnight', 'both', 2],
    ]);
    /* 纯入库卡没有本地曲目，封面与色相来自后端行；曲目要等点击时按专辑名补取 */
    expect(cards[0].tracks).toEqual([]);
    expect(cards[0].art).toBe('https://cdn/d.jpg');
    expect(cards[0].hue).toBe(hueOf(cards[0].id));
    expect(cards[0].id).toBe('catalog:Discovery\u0000Daft Punk');
    /* both 卡沿用派生组的曲目与身份，顺序与曲目表一致 */
    expect(cards[1].id).toBe('remote:Midnight\u0000Vector');
    expect(cards[1].tracks.map((t) => t.id)).toEqual(['audius:a1', 'audius:a2']);
  });

  it('后端没登记的派生专辑跟在入库卡之后，remoteCount 保持 null', () => {
    const tracks = [...midnight, remote({ id: 'a9', album: 'Folk', artist: 'Vector' })];
    const rows: ApiAlbumGroup[] = [{ name: 'Discovery', artist: 'Daft Punk', trackCount: 14 }];
    const cards = buildAlbumCards(rows, tracks);
    expect(cards.map((c) => [c.name, c.origin, c.remoteCount])).toEqual([
      ['Discovery', 'catalog', 14],
      ['Midnight', 'derived', null],
      ['Folk', 'derived', null],
    ]);
    /* 后端没给封面 ⇒ art 仍是 undefined，交给 Cover 按 hue 染色占位 */
    expect(cards[0].art).toBeUndefined();
  });

  it('脏输入一律收敛：缺 name 的行、重复身份、非正 trackCount、null 入参', () => {
    const rows = [
      { name: '', artist: 'x', trackCount: 5 },
      { name: 'A', artist: 'B', trackCount: 0 },
      { name: 'A', artist: 'B', trackCount: 9 },
      null as never,
    ] as ApiAlbumGroup[];
    const cards = buildAlbumCards(rows, []);
    expect(cards).toHaveLength(1);
    /* 0 首不冒充「0 首」读数，也不吃后面那条重复行的 9 */
    expect(cards[0].remoteCount).toBeNull();
    expect(buildAlbumCards(null, midnight).map((c) => c.origin)).toEqual(['derived']);
    expect(buildAlbumCards(undefined, [])).toEqual([]);
    expect(buildAlbumCards([], null as never)).toEqual([]);
  });

  it('后端行的专辑名带首尾空白时按 trim 后的身份匹配派生组', () => {
    const cards = buildAlbumCards(
      [{ name: '  Midnight ', artist: ' Vector ', trackCount: 7 }],
      midnight,
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].origin).toBe('both');
    expect(cards[0].remoteCount).toBe(7);
  });
});
