import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRACKS, seededPlayerState } from '../test/fixtures';
import {
  DEFAULT_BLUR,
  PERSIST_VERSION,
  STORAGE_KEY,
  allTrackOrder,
  createInitialData,
  legacyLikedKeys,
  migratePersisted,
  sanitizePersisted,
  selectCurrentTrack,
  usePlayerStore,
} from './playerStore';

function resetStore() {
  usePlayerStore.setState({ ...seededPlayerState() });
}

describe('playerStore', () => {
  beforeEach(() => {
    resetStore();
  });

  it('production initial state is an empty remote-only catalog', () => {
    const initial = createInitialData();
    expect(initial.tracks).toEqual([]);
    expect(initial.catalogKind).toBe('empty');
    expect(initial.order).toEqual([]);
    expect(initial.idx).toBe(0);
    expect(initial.playing).toBe(false);
    expect(selectCurrentTrack(initial as never)).toBeNull();
    expect(initial).not.toHaveProperty('liked');
  });

  it('has design defaults', () => {
    const s = usePlayerStore.getState();
    expect(s.view).toBe('now');
    expect(s.playing).toBe(true);
    expect(s.time).toBe(0);
    expect(s.idx).toBe(0);
    expect(s.volume).toBe(72);
    expect(s.muted).toBe(false);
    expect(s.accent).toBe('moonlight');
    expect(s.fx).toBe(true);
    expect(s.density).toBe('normal');
    expect(s.lymode).toBe('karaoke');
    expect(s.wave).toBe('bars');
    expect(s.blur).toBe(8);
    expect(s.repeat).toBe('all');
    expect(s.shuffle).toBe(false);
    expect(s.photo).toBe(true);
    expect(s.showLyric).toBe(true);
    expect(s.theme).toBe('obsidian');
    expect(s.motion).toBe(false);
    expect(s.order).toEqual(allTrackOrder());
    expect(s.order).toHaveLength(8);
    /* 收藏语义已从播放器存档退休（真源在 playlistStore），播放器不再持有 liked */
    expect(s).not.toHaveProperty('liked');
    expect(s).not.toHaveProperty('favoriteRowIds');
    expect(s).not.toHaveProperty('toggleLike');
    expect(s).not.toHaveProperty('toggleFavorite');
    expect(s).not.toHaveProperty('refreshFavorites');
    expect(s.legacyLiked).toEqual([]);
    expect(createInitialData()).not.toHaveProperty('liked');
    expect(selectCurrentTrack(s)?.id).toBe('t1');
  });

  it('next/prev follow queue, repeat and wrap rules', () => {
    const store = usePlayerStore;
    store.getState().next(false);
    expect(store.getState().idx).toBe(1);
    expect(store.getState().time).toBe(0);
    expect(store.getState().playing).toBe(true);

    store.getState().prev();
    expect(store.getState().idx).toBe(0);

    /* time > 4 时上一首回到开头 */
    store.setState({ time: 10 });
    store.getState().prev();
    expect(store.getState().time).toBe(0);
    expect(store.getState().idx).toBe(0);

    /* 手动下一首在末尾仍回第一首（即使 repeat off） */
    store.setState({ idx: 7, repeat: 'off' });
    store.getState().next(false);
    expect(store.getState().idx).toBe(0);
    expect(store.getState().playing).toBe(true);

    /* 自动曲尾：repeat off 暂停并回 0 */
    store.setState({ idx: 7, repeat: 'off', time: 267 });
    store.getState().next(true);
    expect(store.getState().idx).toBe(7);
    expect(store.getState().time).toBe(0);
    expect(store.getState().playing).toBe(false);
    /* 停下不是「原地重播」：别把它顺手改成自动续播 */
    expect(store.getState().replayNonce).toBe(0);

    /* 自动曲尾：repeat all 回第一首 */
    store.setState({ idx: 7, repeat: 'all', playing: true, time: 267 });
    const epochBeforeWrap = store.getState().trackEpoch;
    store.getState().next(true);
    expect(store.getState().idx).toBe(0);
    expect(store.getState().playing).toBe(true);
    /* 真换曲走装载路径（epoch 抖动），不占用原地重播信号 */
    expect(store.getState().trackEpoch).toBeGreaterThan(epochBeforeWrap);
    expect(store.getState().replayNonce).toBe(0);
  });

  it('单曲循环到曲尾是原地重播：同一首、归零、仍在播，且要求重新起播', () => {
    const store = usePlayerStore;
    store.setState({ idx: 3, repeat: 'one', shuffle: true, playing: true, time: 240 });
    const before = store.getState();
    const idBefore = selectCurrentTrack(before)?.id;
    store.getState().next(true);
    const s = store.getState();

    /* 用户可见结果：还是同一首、进度回到 0:00、状态仍是「正在播放」 */
    expect(selectCurrentTrack(s)?.id).toBe(idBefore);
    expect(s.idx).toBe(3);
    expect(s.time).toBe(0);
    expect(s.playing).toBe(true);
    /* 曲目身份没变就不该重刷封面/波形/歌词：epoch 不动，改由 replayNonce 通知音频从头播 */
    expect(s.trackEpoch).toBe(before.trackEpoch);
    expect(s.replayNonce).toBe(before.replayNonce + 1);

    /* 队列只剩一首（清空队列后）同理，不抖 epoch */
    store.setState({
      order: [3],
      idx: 0,
      repeat: 'one',
      shuffle: true,
      playing: true,
      time: 200,
      trackEpoch: 0,
      replayNonce: 0,
    });
    store.getState().next(true);
    expect(store.getState().idx).toBe(0);
    expect(store.getState().time).toBe(0);
    expect(store.getState().playing).toBe(true);
    expect(store.getState().trackEpoch).toBe(0);
    expect(store.getState().replayNonce).toBe(1);

    /* 只剩一首且不循环：到曲尾该停就停 */
    store.setState({ order: [3], idx: 0, repeat: 'off', playing: true, time: 200, replayNonce: 0 });
    store.getState().next(true);
    expect(store.getState().playing).toBe(false);
    expect(store.getState().replayNonce).toBe(0);

    /* 兜底模拟时钟（音源缺席，advance 驱动）也给出同一条重播信号 */
    store.setState({
      order: allTrackOrder(),
      idx: 2,
      repeat: 'one',
      shuffle: false,
      playing: true,
      time: 10_000,
      trackEpoch: 0,
      replayNonce: 0,
    });
    store.getState().advance(0.25);
    expect(store.getState().idx).toBe(2);
    expect(store.getState().time).toBe(0);
    expect(store.getState().trackEpoch).toBe(0);
    expect(store.getState().replayNonce).toBe(1);
  });

  it('repeat one outranks shuffle on auto end; manual next still advances', () => {
    const store = usePlayerStore;
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    store.setState({ idx: 2, repeat: 'one', shuffle: true, time: 235, playing: true });
    store.getState().next(true);
    expect(store.getState().idx).toBe(2);
    expect(store.getState().time).toBe(0);
    expect(store.getState().playing).toBe(true);

    /* 手动下一首在 repeat one 下仍前进 */
    store.getState().next(false);
    expect(store.getState().idx).not.toBe(2);
    rand.mockRestore();
  });

  it('shuffle picks another position from the queue', () => {
    const store = usePlayerStore;
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0);
    store.setState({ idx: 3, shuffle: true });
    store.getState().next(false);
    /* pool = [0,1,2,4,5,6,7]，随机第 0 个 */
    expect(store.getState().idx).toBe(0);
    rand.mockReturnValue(0.999);
    store.getState().next(true);
    expect(store.getState().idx).toBe(7);
    rand.mockRestore();
  });

  it('advance drives clock and auto-advances at track end', () => {
    const store = usePlayerStore;
    store.getState().advance(0.5);
    expect(store.getState().time).toBe(0.5);
    store.getState().advance(0.25);
    expect(store.getState().time).toBe(0.75);

    store.setState({ playing: false, time: 10 });
    store.getState().advance(0.25);
    expect(store.getState().time).toBe(10);

    /* 到曲尾自动切歌 */
    store.setState({ playing: true, idx: 0, time: 251.9, repeat: 'all' });
    store.getState().advance(0.25);
    expect(store.getState().idx).toBe(1);
    expect(store.getState().time).toBe(0);
    expect(usePlayerStore.getState().seekNonce).toBeGreaterThan(0);
  });

  it('seek clamps within track', () => {
    const store = usePlayerStore;
    store.getState().seek(100);
    expect(store.getState().time).toBe(100);
    store.getState().seek(-5);
    expect(store.getState().time).toBe(0);
    store.getState().seek(9999);
    expect(store.getState().time).toBeCloseTo(TRACKS[0].dur - 0.2, 5);
  });

  it('sorts queue by quality with current first and remaps idx', () => {
    const store = usePlayerStore;
    store.setState({ idx: 3 }); // 当前 t4 无人电台 (AAC 16/44.1)
    store.getState().sortQueueByQuality();
    const s = store.getState();
    const ids = s.order.map((i) => TRACKS[i].id);
    expect(ids[0]).toBe('t4');
    /* 当前置顶后其余按 bits 降序、采样率降序（同分保持原顺序） */
    expect(ids.slice(1)).toEqual(['t7', 't1', 't8', 't2', 't5', 't3', 't6']);
    expect(s.idx).toBe(0);
    expect(selectCurrentTrack(s)?.id).toBe('t4');
  });

  it('removes queue items with current/previous index semantics', () => {
    const store = usePlayerStore;
    /* 移除当前之后的曲目：idx 不变 */
    expect(store.getState().removeFromQueue('t3')).toBe('removed');
    expect(store.getState().order).toHaveLength(7);
    expect(store.getState().idx).toBe(0);
    expect(selectCurrentTrack(store.getState())?.id).toBe('t1');

    /* 移除当前之前的曲目：idx 前移 */
    store.setState({ idx: 2, time: 30, playing: false });
    expect(store.getState().removeFromQueue('t2')).toBe('removed');
    expect(store.getState().idx).toBe(1);
    expect(store.getState().time).toBe(30);
    expect(store.getState().playing).toBe(false);
    expect(selectCurrentTrack(store.getState())?.id).toBe('t4');

    /* 移除当前曲目：切到同位置下一首，从头开始，保留播放状态 */
    expect(store.getState().removeFromQueue('t4')).toBe('removed');
    expect(store.getState().idx).toBe(1);
    expect(store.getState().time).toBe(0);
    expect(store.getState().playing).toBe(false);
    expect(selectCurrentTrack(store.getState())?.id).toBe('t5');

    /* 移除当前末尾曲目：切到上一首 */
    const order = store.getState().order;
    const lastPos = order.length - 1;
    store.setState({ idx: lastPos });
    const lastId = TRACKS[order[lastPos]].id;
    const beforeTrackId = TRACKS[order[lastPos - 1]].id;
    expect(store.getState().removeFromQueue(lastId)).toBe('removed');
    expect(store.getState().idx).toBe(lastPos - 1);
    expect(selectCurrentTrack(store.getState())?.id).toBe(beforeTrackId);

    /* 仅剩一首时拒绝删除 */
    store.getState().clearQueue();
    expect(store.getState().order).toHaveLength(1);
    const onlyId = selectCurrentTrack(store.getState())?.id;
    if (!onlyId) throw new Error('夹具队列清空后应当仍留着当前那一首');
    expect(store.getState().removeFromQueue(onlyId)).toBe('last');
    expect(store.getState().order).toHaveLength(1);
    expect(store.getState().removeFromQueue('nope')).toBe('missing');
  });

  it('clearQueue keeps current track as the only item without interrupting playback', () => {
    const store = usePlayerStore;
    store.setState({ idx: 4, time: 42.5, playing: false });
    const curId = selectCurrentTrack(store.getState())?.id;
    store.getState().clearQueue();
    const s = store.getState();
    expect(s.order).toEqual([4]);
    expect(s.idx).toBe(0);
    expect(s.time).toBe(42.5);
    expect(s.playing).toBe(false);
    expect(selectCurrentTrack(s)?.id).toBe(curId);
  });

  it('reorderQueue moves an item and keeps the current track identity and progress', () => {
    const store = usePlayerStore;
    store.setState({ idx: 2, time: 33, playing: false });
    const before = store.getState();
    expect(selectCurrentTrack(before)?.id).toBe('t3');

    /* 把第 1 首 (t1) 拖到第 5 位：当前曲 t3 从下标 2 挪到 1，播放进度/状态与 epoch 不动 */
    expect(store.getState().reorderQueue(0, 4)).toBe(true);
    let s = store.getState();
    expect(s.order.map((i) => s.tracks[i].id)).toEqual(['t2', 't3', 't4', 't5', 't1', 't6', 't7', 't8']);
    expect(s.idx).toBe(1);
    expect(selectCurrentTrack(s)?.id).toBe('t3');
    expect(s.time).toBe(33);
    expect(s.playing).toBe(false);
    expect(s.trackEpoch).toBe(before.trackEpoch);
    expect(s.seekNonce).toBe(before.seekNonce);

    /* 把当前曲拖到队尾：idx 跟到末尾，当前曲身份不变 */
    expect(store.getState().reorderQueue(1, 7)).toBe(true);
    s = store.getState();
    expect(s.order.map((i) => s.tracks[i].id)).toEqual(['t2', 't4', 't5', 't1', 't6', 't7', 't8', 't3']);
    expect(s.idx).toBe(7);
    expect(selectCurrentTrack(s)?.id).toBe('t3');

    /* 原地不动、越界、非整数都是 no-op，不改变队列 */
    const orderBefore = s.order.slice();
    expect(store.getState().reorderQueue(2, 2)).toBe(false);
    expect(store.getState().reorderQueue(-1, 0)).toBe(false);
    expect(store.getState().reorderQueue(0, 8)).toBe(false);
    expect(store.getState().reorderQueue(0.5, 1)).toBe(false);
    expect(store.getState().order).toEqual(orderBefore);
  });

  it('playTrackById appends missing tracks to the queue and returns to now view', () => {
    const store = usePlayerStore;
    store.getState().clearQueue();
    store.setState({ view: 'queue', playing: false });
    store.getState().playTrackById('t3');
    const s = store.getState();
    expect(s.order.map((i) => TRACKS[i].id)).toEqual(['t1', 't3']);
    expect(s.idx).toBe(1);
    expect(s.time).toBe(0);
    expect(s.playing).toBe(true);
    expect(s.view).toBe('now');
    expect(selectCurrentTrack(s)?.id).toBe('t3');
  });

  it('toggles shuffle, repeat, theme, accent and wave', () => {
    const store = usePlayerStore;
    /* 原来的 toggleLike / liked 断言搬到这里改成「成员已不存在」：
       收藏写入唯一入口是 lib/favoritesSeed.ts → playlistStore.setFavorite（见 favoritesSeed 相关用例）
       这里必须绕开类型断言才能读「已删除」的键，所以先退成 unknown 再索引 */
    const retired = store.getState() as unknown as Record<string, unknown>;
    expect(retired.toggleLike).toBeUndefined();
    expect(retired.toggleFavorite).toBeUndefined();
    expect(retired.refreshFavorites).toBeUndefined();
    expect(retired.liked).toBeUndefined();
    expect(retired.favoriteRowIds).toBeUndefined();

    expect(store.getState().toggleShuffle()).toBe(true);
    expect(store.getState().shuffle).toBe(true);

    expect(store.getState().cycleRepeat()).toBe('one');
    expect(store.getState().cycleRepeat()).toBe('off');
    expect(store.getState().cycleRepeat()).toBe('all');

    expect(store.getState().cycleTheme(1)).toBe('abyss');
    expect(store.getState().theme).toBe('abyss');
    store.getState().cycleTheme(-1);
    expect(store.getState().theme).toBe('obsidian');
    store.getState().setTheme('linen');
    expect(store.getState().theme).toBe('linen');

    store.getState().setAccent('jade');
    expect(store.getState().accent).toBe('jade');

    expect(store.getState().toggleWave()).toBe('line');
    expect(store.getState().wave).toBe('line');
    expect(store.getState().toggleWave()).toBe('bars');
  });

  it('keeps mute and volume consistent', () => {
    const store = usePlayerStore;
    store.getState().setVolume(50);
    store.getState().toggleMute();
    expect(store.getState().muted).toBe(true);
    expect(store.getState().volume).toBe(50);
    store.getState().toggleMute();
    expect(store.getState().muted).toBe(false);
    expect(store.getState().volume).toBe(50);

    /* 拖到 0 视为静音，取消静音恢复 72 */
    store.getState().setVolume(0);
    expect(store.getState().muted).toBe(true);
    store.getState().toggleMute();
    expect(store.getState().muted).toBe(false);
    expect(store.getState().volume).toBe(72);

    store.getState().setVolume(30);
    store.getState().adjustVolume(5);
    expect(store.getState().volume).toBe(35);
    store.getState().adjustVolume(-10);
    expect(store.getState().volume).toBe(25);

    /* 静音时调高音量会解除静音 */
    store.getState().toggleMute();
    expect(store.getState().muted).toBe(true);
    store.getState().adjustVolume(5);
    expect(store.getState().muted).toBe(false);
    expect(store.getState().volume).toBe(5);
  });

  it('persists fields without order and includes muted', () => {
    localStorage.clear();
    usePlayerStore.setState({ ...createInitialData() });
    usePlayerStore.getState().setTheme('linen');
    usePlayerStore.getState().setVolume(40);
    usePlayerStore.getState().toggleMute();
    const raw = localStorage.getItem(STORAGE_KEY);
    expect(raw).toBeTruthy();
    const wrapper = JSON.parse(raw as string) as { state: Record<string, unknown> };
    const saved = wrapper.state;
    expect(saved.theme).toBe('linen');
    expect(saved.volume).toBe(40);
    expect(saved.muted).toBe(true);
    /* 收藏退休：播放器存档里既不该有 liked，也不该有播种槽 legacyLiked（内存态、取走即清） */
    expect(saved).not.toHaveProperty('liked');
    expect(saved).not.toHaveProperty('favoriteRowIds');
    expect(saved).not.toHaveProperty('legacyLiked');
    expect(saved).toHaveProperty('photo');
    expect(saved).toHaveProperty('showLyric');
    expect(saved).not.toHaveProperty('order');
    expect(saved).not.toHaveProperty('view');
    expect(saved).not.toHaveProperty('playing');
  });

  it('sanitizes malformed persisted state back to defaults', () => {
    const fallback = createInitialData();
    for (const bad of [null, 'x', 42, [], { theme: 'nope' }]) {
      const cleaned = sanitizePersisted(bad, fallback);
      expect(cleaned.theme).toBe(fallback.theme);
      expect(cleaned.accent).toBe('moonlight');
      expect(cleaned.idx).toBe(0);
      expect(cleaned.volume).toBe(72);
      expect(cleaned.muted).toBe(false);
      expect(cleaned.blur).toBe(8);
      expect(cleaned.legacyLiked).toEqual([]);
    }

    const weird = sanitizePersisted(
      {
        theme: 'unknown',
        accent: 'neon-pink',
        fx: 'yes',
        motion: 1,
        density: 'huge',
        lymode: 'scrolling',
        wave: 'circle',
        blur: NaN,
        volume: 500,
        muted: 'false',
        repeat: 'forever',
        shuffle: 'true',
        idx: 999,
        liked: { t1: false, t2: true, t99: true, t3: 'no', ':a1': true, 'audius:': true },
        photo: null,
        showLyric: 0,
      },
      fallback,
    );
    expect(weird.theme).toBe(fallback.theme);
    expect(weird.accent).toBe('moonlight');
    expect(weird.fx).toBe(true);
    expect(weird.motion).toBe(fallback.motion);
    expect(weird.density).toBe('normal');
    expect(weird.lymode).toBe('karaoke');
    expect(weird.wave).toBe('bars');
    expect(weird.blur).toBe(8);
    expect(weird.volume).toBe(100);
    expect(weird.muted).toBe(false);
    expect(weird.repeat).toBe('all');
    expect(weird.shuffle).toBe(false);
    /* 空曲库 fallback 下越界下标夹到 0；有曲目时才夹到末位 */
    expect(weird.idx).toBe(0);
    expect(sanitizePersisted({ idx: 999 }, seededPlayerState()).idx).toBe(7);
    /* 旧 liked 只留下「曾经为 true 且形状合法」的键给一次性播种；false / 非布尔 / 首尾冒号全丢 */
    expect(weird.legacyLiked).toEqual(['t2', 't99']);
    expect(weird).not.toHaveProperty('liked');
    expect(weird.photo).toBe(true);
    expect(weird.showLyric).toBe(true);

    /* 越界负数 idx 夹到 0 */
    expect(sanitizePersisted({ idx: -9 }, fallback).idx).toBe(0);
    /* 旧存档无 muted 且 volume=0 视为静音 */
    expect(sanitizePersisted({ volume: 0 }, fallback).muted).toBe(true);
    /* 缺失字段保留 fallback */
    expect(sanitizePersisted({ theme: 'linen' }, fallback)).toMatchObject({
      theme: 'linen',
      accent: 'moonlight',
      idx: 0,
      volume: 72,
      photo: true,
      showLyric: true,
      legacyLiked: [],
    });
  });

  it('does not crash on corrupt JSON in localStorage', async () => {
    vi.resetModules();
    localStorage.setItem(STORAGE_KEY, '{not valid json');
    const mod = await import('./playerStore');
    const s = mod.usePlayerStore.getState();
    expect(s.theme).toBe('obsidian');
    expect(s.idx).toBe(0);
    expect(s.order).toEqual([]);
    expect(s.playing).toBe(false);
    expect(s.view).toBe('now');
  });

  it('uses system preferences when there is no stored state', async () => {
    vi.resetModules();
    localStorage.clear();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches:
        query.includes('prefers-color-scheme: light') || query.includes('prefers-reduced-motion: reduce'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      const mod = await import('./playerStore');
      const s = mod.usePlayerStore.getState();
      expect(s.theme).toBe('linen');
      expect(s.motion).toBe(true);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('does not write localStorage for transient clock updates', () => {
    localStorage.clear();
      usePlayerStore.setState({ ...seededPlayerState() });
    usePlayerStore.getState().setTheme('abyss');
    const saved = localStorage.getItem(STORAGE_KEY);
    expect(saved).toBeTruthy();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    usePlayerStore.getState().advance(0.25);
    usePlayerStore.getState().seek(100);
    usePlayerStore.getState().setView('lyrics');
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it('rehydrates valid persisted state with defensive merging', async () => {
    vi.resetModules();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          theme: 'linen',
          accent: 'jade',
          fx: false,
          motion: true,
          density: 'compact',
          lymode: 'line',
          wave: 'line',
          blur: 999,
          volume: 50,
          muted: true,
          repeat: 'weird',
          shuffle: true,
          idx: 99,
          liked: { t1: false, t2: true, ghost: true },
          photo: false,
          showLyric: false,
          order: [7, 6],
          view: 'queue',
        },
        version: 1,
      }),
    );
    const mod = await import('./playerStore');
    const s = mod.usePlayerStore.getState();
    expect(s.theme).toBe('linen');
    expect(s.accent).toBe('jade');
    expect(s.fx).toBe(false);
    expect(s.motion).toBe(true);
    expect(s.density).toBe('compact');
    expect(s.lymode).toBe('line');
    expect(s.wave).toBe('line');
    expect(s.blur).toBe(100);
    expect(s.volume).toBe(50);
    expect(s.muted).toBe(true);
    expect(s.repeat).toBe('all');
    expect(s.shuffle).toBe(true);
    expect(s.idx).toBe(0);
    /* 旧存档的 liked 不再进状态：只把点过赞的键（t2 / ghost，false 的 t1 不算）留给一次性播种 */
    expect((s as unknown as Record<string, unknown>).liked).toBeUndefined();
    expect(s.legacyLiked).toEqual(['t2', 'ghost']);
    /* 取走即清空：同一个键最多播种一次，上个会话取消掉的收藏不会被旧键复活 */
    expect(s.takeLegacyLikedSeeds()).toEqual(['t2', 'ghost']);
    expect(usePlayerStore.getState().legacyLiked).toEqual([]);
    expect(usePlayerStore.getState().takeLegacyLikedSeeds()).toEqual([]);
    /* 取走的那一步顺带触发落盘，旧字段当场从存档消失 */
    const rewritten = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as { state: Record<string, unknown> };
    expect(rewritten.state).not.toHaveProperty('liked');
    expect(rewritten.state).not.toHaveProperty('legacyLiked');
    expect(rewritten.state.theme).toBe('linen');
    expect(s.photo).toBe(false);
    expect(s.showLyric).toBe(false);
    /* order/view 不持久化；初始空曲库下没有队列表，也不自动播放 */
    expect(s.order).toEqual([]);
    expect(s.view).toBe('now');
    expect(s.time).toBe(0);
    expect(s.playing).toBe(false);
  });
});

describe('persist v1 → v2 (poster default blur)', () => {
  /* zustand 5 的 migrate 收到的是内层 state，版本号是第二个入参：
     middleware.mjs 里 options.migrate(deserializedStorageValue.state, deserializedStorageValue.version) */
  it('rewrites the untouched v1 default blur to the poster default', () => {
    expect(migratePersisted({ blur: 64, theme: 'abyss' }, 1)).toEqual({ blur: 8, theme: 'abyss' });
    expect(migratePersisted({ blur: 64 }, 0)).toEqual({ blur: 8 });
  });

  it('keeps a user-tuned blur and untouched fields', () => {
    expect(migratePersisted({ blur: 30, wave: 'line' }, 1)).toEqual({ blur: 30, wave: 'line' });
    for (const blur of [0, 5, 24, 25, 63, 65, 100]) {
      expect(migratePersisted({ blur }, 1)).toEqual({ blur });
    }
    /* 已经是 v2 的快照不再迁移（persist 只在版本不等时调用，这里额外保证幂等） */
    expect(migratePersisted({ blur: 64 }, 2)).toEqual({ blur: 64 });
  });

  it('leaves malformed snapshots to sanitizePersisted', () => {
    for (const bad of [null, undefined, 'x', 42, []]) {
      expect(migratePersisted(bad, 1)).toEqual({});
      expect(sanitizePersisted(migratePersisted(bad, 1), createInitialData()).blur).toBe(DEFAULT_BLUR);
    }
    /* 非数字 blur 原样交给 sanitize 回退默认 */
    expect(migratePersisted({ blur: '64' }, 1)).toEqual({ blur: '64' });
  });

  it('declares persist version 3 and rewrites the envelope after migrating', async () => {
    /* v3 = 存档多带一份曲目身份（currentId）。版本号一升，落盘信封也跟着升到 3——
       老 blob 由 migratePersisted 翻译，不会静默错位，见下面的 v2 → v3 用例。 */
    expect(PERSIST_VERSION).toBe(3);
    vi.resetModules();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { theme: 'ember', blur: 64, volume: 33 }, version: 1 }),
    );
    const mod = await import('./playerStore');
    expect(mod.usePlayerStore.getState().blur).toBe(8);
    expect(mod.usePlayerStore.getState().theme).toBe('ember');
    expect(mod.usePlayerStore.getState().volume).toBe(33);
    /* 迁移后 zustand 立即落盘，信封版本升到当前 PERSIST_VERSION */
    const wrapper = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as {
      state: { blur: number };
      version: number;
    };
    expect(wrapper.version).toBe(PERSIST_VERSION);
    expect(wrapper.state.blur).toBe(8);
  });

  it('preserves a customised v1 blur through real rehydration', async () => {
    vi.resetModules();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { blur: 30 }, version: 1 }));
    const mod = await import('./playerStore');
    expect(mod.usePlayerStore.getState().blur).toBe(30);
  });
});

describe('旧存档 liked 的一次性播种槽（收藏退休）', () => {
  it('legacyLikedKeys 只收「值为 true 且形状合法」的键', () => {
    expect(legacyLikedKeys({ t1: true, t2: false, t3: 'yes', t4: 1, t5: null })).toEqual(['t1']);
    /* 空串、纯空白、首尾冒号的脏键不进收藏（与 isRemoteTrackId 同一套判定） */
    expect(legacyLikedKeys({ '': true, '   ': true, ':a1': true, 'audius:': true })).toEqual([]);
    /* 键会 trim 后入库 */
    expect(legacyLikedKeys({ ' audius:a1 ': true })).toEqual(['audius:a1']);
    /* 非对象一律没有种子 */
    for (const bad of [null, undefined, 'x', 42, []]) {
      expect(legacyLikedKeys(bad)).toEqual([]);
    }
  });

  it('legacyLikedKeys 有条数上限，恶意超大存档不会撑爆内存', () => {
    const raw: Record<string, boolean> = {};
    for (let i = 0; i < 600; i += 1) raw[`audius:a${i}`] = true;
    expect(legacyLikedKeys(raw)).toHaveLength(512);
    expect(legacyLikedKeys(raw, 3)).toEqual(['audius:a0', 'audius:a1', 'audius:a2']);
  });

  it('migratePersisted 会把 liked 带过桥，供 merge 生成播种槽', () => {
    expect(migratePersisted({ blur: 64, liked: { t2: true } }, 1)).toHaveProperty('liked', { t2: true });
    /* 迁移本身不新造 liked 字段 */
    expect(migratePersisted({ blur: 64 }, 1)).not.toHaveProperty('liked');
  });

  it('takeLegacyLikedSeeds 在没有旧存档时是空操作', () => {
    usePlayerStore.setState({ ...createInitialData() });
    expect(usePlayerStore.getState().takeLegacyLikedSeeds()).toEqual([]);
    expect(usePlayerStore.getState().legacyLiked).toEqual([]);
  });
});

describe('playTracks：整张专辑/合集替换队列', () => {
  beforeEach(resetStore);

  it('用传入列表替换队列顺序并从第一首开始播，同时递增 epoch/nonce', () => {
    usePlayerStore.setState({ time: 42, view: 'library' });
    const before = usePlayerStore.getState();
    usePlayerStore.getState().playTracks([TRACKS[4], TRACKS[5]], TRACKS[4].id);
    const s = usePlayerStore.getState();
    expect(s.order.map((i) => s.tracks[i].id)).toEqual(['t5', 't6']);
    expect(s.idx).toBe(0);
    expect(selectCurrentTrack(s)?.id).toBe('t5');
    expect(s.time).toBe(0);
    expect(s.playing).toBe(true);
    expect(s.view).toBe('now');
    expect(s.trackEpoch).toBe(before.trackEpoch + 1);
    expect(s.seekNonce).toBe(before.seekNonce + 1);
  });

  it('startId 选中对应曲目；重复项与空 id 被跳过；真源里没有的曲目并入 tracks', () => {
    const extra = { ...TRACKS[0], id: 'custom-1', title: '额外曲' };
    usePlayerStore.getState().playTracks([TRACKS[6], extra, TRACKS[6], { ...TRACKS[0], id: '' }, TRACKS[1]], 'custom-1');
    const s = usePlayerStore.getState();
    expect(s.order.map((i) => s.tracks[i].id)).toEqual(['t7', 'custom-1', 't2']);
    expect(s.idx).toBe(1);
    expect(selectCurrentTrack(s)?.id).toBe('custom-1');
    expect(s.tracks[s.tracks.length - 1].title).toBe('额外曲');
  });

  it('startId 不在列表里则从第一首开始；空列表与非数组是 no-op', () => {
    const before = usePlayerStore.getState();
    usePlayerStore.getState().playTracks([]);
    expect(usePlayerStore.getState().order).toEqual(before.order);
    expect(usePlayerStore.getState().idx).toBe(before.idx);
    expect(usePlayerStore.getState().trackEpoch).toBe(before.trackEpoch);
    usePlayerStore.getState().playTracks(null as unknown as typeof TRACKS);
    expect(usePlayerStore.getState().trackEpoch).toBe(before.trackEpoch);

    usePlayerStore.getState().playTracks([TRACKS[2], TRACKS[3]], 'not-there');
    const s = usePlayerStore.getState();
    expect(s.idx).toBe(0);
    expect(selectCurrentTrack(s)?.id).toBe('t3');
  });
});

describe('hydratePlayback：还原服务端播放状态', () => {
  beforeEach(resetStore);

  const basePlayback = {
    shuffle: false,
    repeat: 'all' as const,
    playing: true,
    positionSeconds: 0,
    volume: 72,
    muted: false,
  };

  it('应用随机/循环/播放暂停/进度/音量/静音，进度变化推进 seekNonce', () => {
    const before = usePlayerStore.getState();
    usePlayerStore.getState().hydratePlayback({
      shuffle: true,
      repeat: 'one',
      playing: false,
      positionSeconds: 42.5,
      volume: 55,
      muted: true,
    });
    const s = usePlayerStore.getState();
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('one');
    expect(s.playing).toBe(false);
    expect(s.time).toBe(42.5);
    expect(s.volume).toBe(55);
    expect(s.muted).toBe(true);
    expect(s.seekNonce).toBe(before.seekNonce + 1);
    expect(s.trackEpoch).toBe(before.trackEpoch);
    expect(s.idx).toBe(before.idx);
  });

  it('进度按当前曲目时长夹紧（优先 realDur），非有限值与负值归 0', () => {
    usePlayerStore.setState({ realDur: 100, time: 0 });
    usePlayerStore.getState().hydratePlayback({ ...basePlayback, positionSeconds: 130 });
    expect(usePlayerStore.getState().time).toBeCloseTo(99.8, 5);

    usePlayerStore.setState({ realDur: 0, time: 10 });
    const dur = usePlayerStore.getState().tracks[0]!.dur;
    usePlayerStore.getState().hydratePlayback({ ...basePlayback, positionSeconds: dur + 50 });
    expect(usePlayerStore.getState().time).toBeCloseTo(dur - 0.2, 5);

    usePlayerStore.setState({ time: 30 });
    usePlayerStore.getState().hydratePlayback({ ...basePlayback, positionSeconds: Number.NaN });
    expect(usePlayerStore.getState().time).toBe(0);
    usePlayerStore.getState().hydratePlayback({ ...basePlayback, positionSeconds: -5 });
    expect(usePlayerStore.getState().time).toBe(0);
  });

  it('applyPosition=false 只应用离散播放状态，不动进度与 seekNonce', () => {
    usePlayerStore.setState({ time: 50, seekNonce: 7 });
    usePlayerStore.getState().hydratePlayback(
      {
        shuffle: true,
        repeat: 'off',
        playing: false,
        positionSeconds: 0,
        volume: 12,
        muted: false,
      },
      { applyPosition: false },
    );
    const s = usePlayerStore.getState();
    expect(s.shuffle).toBe(true);
    expect(s.repeat).toBe('off');
    expect(s.playing).toBe(false);
    expect(s.volume).toBe(12);
    expect(s.muted).toBe(false);
    expect(s.time).toBe(50);
    expect(s.seekNonce).toBe(7);
  });

  it('进度差小于 0.05s 不推进 seekNonce；音量 0 强制静音；非法字段回落当前值', () => {
    usePlayerStore.setState({ time: 10, seekNonce: 5, repeat: 'off', volume: 40, muted: false });
    usePlayerStore.getState().hydratePlayback({ ...basePlayback, positionSeconds: 10.02 });
    expect(usePlayerStore.getState().seekNonce).toBe(5);
    expect(usePlayerStore.getState().time).toBe(10);

    usePlayerStore.getState().hydratePlayback({ ...basePlayback, volume: 0, muted: false });
    expect(usePlayerStore.getState().volume).toBe(0);
    expect(usePlayerStore.getState().muted).toBe(true);

    usePlayerStore.getState().hydratePlayback({ ...basePlayback, volume: 140.4 });
    expect(usePlayerStore.getState().volume).toBe(100);
    expect(usePlayerStore.getState().muted).toBe(false);

    usePlayerStore.setState({ repeat: 'one' });
    usePlayerStore.getState().hydratePlayback({
      ...basePlayback,
      repeat: 'bogus' as unknown as 'all',
      volume: Number.NaN,
    });
    expect(usePlayerStore.getState().repeat).toBe('one');
    expect(usePlayerStore.getState().volume).toBe(100);
  });
});
