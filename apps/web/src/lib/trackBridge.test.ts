import { describe, expect, it } from 'vitest';
import { TRACKS, albumOf } from '../data/music';
import { ENVELOPES } from '../data/envelopes';
import { API_BASE, ApiError, streamUrl, type ApiTrack } from './api';
import { barCountForWidth, buildBars, buildWaveLinePath, waveSeed } from './wave';
import {
  PLAYS_PLACEHOLDER,
  PREVIEW_SUFFIX,
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
  UNKNOWN_RATE,
  UNKNOWN_TITLE,
  WAVE_FLOOR,
  WAVE_POINTS_DEFAULT,
  albumFaceOf,
  backoffMsOf,
  classifyFailure,
  fallbackWave,
  hueOf,
  isOfflineError,
  isRateLimited,
  isRemoteTrack,
  lyricsOf,
  lyricsUrl,
  parseLrc,
  parseRetryAfter,
  plainBlocks,
  plainToLines,
  qualityRankOf,
  qualityTagOf,
  RATE_LIMIT_BACKOFF_MS,
  remoteOf,
  retryAfterFromHeaders,
  specOf,
  toLocalTrack,
  toLocalTracks,
  wavePointsFor,
} from './trackBridge';

/* 契约样例（对 9000 端口的 /search、/trending 实测过形制）：audius 的 duration 是秒、bitrateKbps 常缺席；itunes 源 previewOnly:true */
const AUDIUS: ApiTrack = {
  source: 'audius',
  id: '9OrQaKk',
  title: '夜航',
  artist: '山风团',
  album: '云海',
  duration: 182,
  lossless: false,
  previewOnly: false,
  license: 'CC-BY-4.0',
  attribution: 'Audius',
  detailUrl: 'https://audius.co/9OrQaKk',
};

const ITUNES: ApiTrack = {
  source: 'itunes',
  id: '1440853877',
  title: 'Easy On Me',
  artist: 'Adele',
  duration: 222,
  lossless: false,
  previewOnly: true,
  bitrateKbps: 256,
};

const LOSSY_FLAC: ApiTrack = {
  source: 'meting',
  id: '003aytEf1x',
  title: '长街灯雨',
  artist: '姜月初',
  album: '旷野信笺',
  duration: 214,
  lossless: true,
  previewOnly: false,
  bitrateKbps: 940.6,
};

/* 真实后端回过的 LRC 头部（Easy On Me） */
const LRC = [
  '[00:06.27] Hello, it',
  "[00:11.87] I was wondering if after all these years you'd like to meet",
  '[00:16.00] To go over everything',
].join('\n');

describe('toLocalTrack 字段映射', () => {
  it('duration→dur、title/artist/album 透传、liked 恒 false、plays 给中性值', () => {
    const t = toLocalTrack(AUDIUS);
    expect(t.id).toBe('audius:9OrQaKk');
    expect(t.title).toBe('夜航');
    expect(t.artist).toBe('山风团');
    expect(t.album).toBe('云海');
    expect(t.dur).toBe(182);
    expect(t.liked).toBe(false);
    expect(t.plays).toBe(PLAYS_PLACEHOLDER);
    expect(t.lyrics).toEqual([]);
  });

  it('album 缺席给诚实兜底，不编造专辑名', () => {
    const t = toLocalTrack(ITUNES);
    expect(t.album).toBe(UNKNOWN_ALBUM);
    expect(remoteOf(t)?.api.album).toBeUndefined();
  });

  it('脏 duration 一律收敛成非负整数（mmss 拿不到 NaN）', () => {
    expect(toLocalTrack({ ...AUDIUS, duration: -5 }).dur).toBe(0);
    expect(toLocalTrack({ ...AUDIUS, duration: NaN }).dur).toBe(0);
    expect(toLocalTrack({ ...AUDIUS, duration: Infinity }).dur).toBe(0);
    expect(toLocalTrack({ ...AUDIUS, duration: '187.6' as unknown as number }).dur).toBe(188);
    expect(toLocalTrack({ ...AUDIUS, duration: 90.4 }).dur).toBe(90);
  });

  it('空 title/artist 用中性名占位', () => {
    const t = toLocalTrack({ ...AUDIUS, title: '   ', artist: '' });
    expect(t.title).toBe(UNKNOWN_TITLE);
    expect(t.artist).toBe(UNKNOWN_ARTIST);
  });

  it('source/id/detailUrl/attribution/previewOnly 经 remote 可访问，stream 直接可喂引擎', () => {
    const t = toLocalTrack(AUDIUS);
    const meta = remoteOf(t);
    expect(meta).toBeTruthy();
    expect(meta?.key).toBe('audius:9OrQaKk');
    expect(meta?.api.detailUrl).toBe('https://audius.co/9OrQaKk');
    expect(meta?.api.attribution).toBe('Audius');
    expect(meta?.api.previewOnly).toBe(false);
    expect(meta?.stream).toBe(streamUrl(AUDIUS));
  });

  it('不往 Track 上硬塞字段：多出来的只有 remote 一个键', () => {
    const keys = Object.keys(toLocalTrack(AUDIUS)).sort();
    expect(keys).toEqual([
      'album',
      'artist',
      'dur',
      'id',
      'liked',
      'lyrics',
      'plays',
      'remote',
      'spec',
      'title',
      'wave',
    ]);
    /* 既有类型一字未动：本地曲目不是 RemoteTrack，远端曲目能当 Track 用 */
    expect(isRemoteTrack(TRACKS[0])).toBe(false);
    expect(remoteOf(TRACKS[0])).toBeUndefined();
    expect(albumOf(toLocalTrack(AUDIUS)).id).toBe('wan'); /* 这正是接线时要换成 albumFaceOf 的坑 */
  });

  it('只读入参，不写 api 对象', () => {
    const api: ApiTrack = { ...AUDIUS };
    const snapshot = JSON.stringify(api);
    toLocalTrack(api);
    expect(JSON.stringify(api)).toBe(snapshot);
  });

  it('opts 覆盖 id/album/plays/lyrics，并允许批量换算', () => {
    const lyrics = parseLrc(LRC);
    const t = toLocalTrack(AUDIUS, { id: 'custom-1', album: ' singles ', plays: '来源未提供', lyrics });
    expect(t.id).toBe('custom-1');
    expect(t.album).toBe('singles');
    expect(t.plays).toBe('来源未提供');
    expect(t.lyrics).toBe(lyrics);
    /* 本地 id 可覆盖，但远端身份（key/stream）始终是 source:id，引擎靠它做 no-op 判定 */
    expect(remoteOf(t)?.key).toBe('audius:9OrQaKk');
    expect(remoteOf(t)?.stream).toBe(`${API_BASE}/tracks/9OrQaKk/stream?source=audius`);
    expect(toLocalTracks([AUDIUS, ITUNES]).map((x) => x.id)).toEqual(['audius:9OrQaKk', 'itunes:1440853877']);
    expect(toLocalTracks(null as unknown as ApiTrack[])).toEqual([]);
  });

  it('wave 是记忆化的：同一对象两次读取引用相同，不同对象数值相同', () => {
    const t = toLocalTrack(AUDIUS);
    expect(t.wave).toBe(t.wave);
    expect(toLocalTrack(AUDIUS).wave).toEqual(t.wave);
  });

  it('缺 source 与 id 时不至于拼出 undefined:undefined', () => {
    expect(toLocalTrack({} as ApiTrack).id).toBe(UNKNOWN_TITLE);
    expect(remoteOf(toLocalTrack({} as ApiTrack))?.stream).toBe('');
  });
});

describe('spec 推导：宁可保守也不虚高', () => {
  it('按 lossless 分无损/有损，位深一律 16 ⇒ 远端永不点亮 Hi-Res', () => {
    expect(specOf(AUDIUS)).toEqual({ codec: '有损', bits: 16, rate: UNKNOWN_RATE, extra: '' });
    expect(specOf(LOSSY_FLAC)).toEqual({ codec: '无损', bits: 16, rate: UNKNOWN_RATE, extra: '941kbps' });
    for (const api of [AUDIUS, ITUNES, LOSSY_FLAC]) {
      expect(specOf(api).bits >= 24).toBe(false); /* NowView 的 hiRes 判定 */
    }
  });

  it('lossless 的脏值（字符串/undefined）按有损处理', () => {
    expect(specOf({ ...AUDIUS, lossless: 'true' as unknown as boolean }).codec).toBe('有损');
    expect(specOf({ ...AUDIUS, lossless: undefined as unknown as boolean }).codec).toBe('有损');
  });

  it('previewOnly 注记排在码率之前，码率取整', () => {
    expect(specOf(ITUNES).extra).toBe(`${PREVIEW_SUFFIX} · 256kbps`);
    expect(specOf({ ...ITUNES, previewOnly: false }).extra).toBe('256kbps');
  });

  it('脏码率（0/负/NaN/非数字）不进 extra', () => {
    for (const bad of [0, -1, NaN, Infinity, 'abc' as unknown as number, undefined]) {
      expect(specOf({ ...AUDIUS, bitrateKbps: bad as unknown as number }).extra).toBe('');
    }
  });

  it('显式 bitDepth 是点亮 Hi-Res 的唯一入口，越界值夹到 32', () => {
    expect(specOf(AUDIUS, { bitDepth: 24 }).bits).toBe(24);
    expect(specOf(AUDIUS, { bitDepth: 64 }).bits).toBe(32);
    expect(specOf(AUDIUS, { bitDepth: 0 }).bits).toBe(16);
    expect(specOf(AUDIUS, { bitDepth: NaN }).bits).toBe(16);
    expect(specOf(AUDIUS, { codec: 'MP3', rate: '44.1kHz' })).toMatchObject({ codec: 'MP3', rate: '44.1kHz' });
  });

  it('qualityTagOf 补上 LibraryView 缺的「有损」分支', () => {
    expect(qualityTagOf(toLocalTrack(AUDIUS))).toBe('有损');
    expect(qualityTagOf(toLocalTrack(LOSSY_FLAC))).toBe('无损');
    expect(qualityTagOf({ ...toLocalTrack(AUDIUS), spec: specOf(AUDIUS, { bitDepth: 24 }) })).toBe('Hi-Res');
    expect(qualityTagOf(TRACKS[0])).toBe('Hi-Res'); /* 本地 24bit 的既有表现不变 */
  });

  it('qualityRankOf 不被「未标明」污染成 NaN，且本地高码率仍排在远端有损之前', () => {
    const remote = toLocalTrack(AUDIUS);
    const local = TRACKS[0];
    expect(Number.isFinite(qualityRankOf(remote))).toBe(true);
    expect(qualityRankOf(local) > qualityRankOf(remote)).toBe(true);
  });
});

describe('parseLrc', () => {
  it('解析标准多行 [mm:ss.xx]', () => {
    expect(parseLrc(LRC)).toEqual([
      { t: 6.27, text: 'Hello, it' },
      { t: 11.87, text: "I was wondering if after all these years you'd like to meet" },
      { t: 16, text: 'To go over everything' },
    ]);
  });

  it('一行多时间戳展开成同文本的两行', () => {
    expect(parseLrc('[00:01.00][03:23.00]副歌')).toEqual([
      { t: 1, text: '副歌' },
      { t: 203, text: '副歌' },
    ]);
  });

  it('乱序输入按 t 升序输出，同 t 保持输入顺序', () => {
    const lines = parseLrc('[01:20.00]后\n[00:05.50]中\n[00:05.00]先A\n[00:05.00]先B');
    expect(lines.map((l) => l.text)).toEqual(['先A', '先B', '中', '后']);
    expect(lines.map((l) => l.t)).toEqual([5, 5, 5.5, 80]);
  });

  it('秒位进位与 [mm:ss] / [mm:ss.xxx] 写法', () => {
    expect(parseLrc('[00:60.50]一分')[0].t).toBe(60.5);
    expect(parseLrc('[01:02]无小数')[0].t).toBe(62);
    expect(parseLrc('[00:03.456]毫秒位')[0].t).toBe(3.456);
    expect(parseLrc('[00:03:456]冒号毫秒位')[0].t).toBe(3.456);
    expect(parseLrc('[02:70.00]超一分')[0].t).toBe(190);
  });

  it('时间量化到毫秒，不带来回减法尾数', () => {
    const t = parseLrc('[00:06.27]x')[0].t;
    expect(t).toBe(6.27);
    expect(t * 1000).toBeCloseTo(6270, 6);
  });

  it('[offset:-1200] 把每行提前 1.2 秒，落到负数的夹到 0', () => {
    const lines = parseLrc('[offset:-1200]\n[00:01.00]a\n[00:02.00]b\n[00:05.00]c');
    expect(lines.map((l) => l.t)).toEqual([0, 0.8, 3.8]);
  });

  it('offset 是文件级的：写在歌词后面也生效，且只认第一个', () => {
    expect(parseLrc('[00:01.00]a\n[offset:500]').map((l) => l.t)).toEqual([1.5]);
    const twice = parseLrc('[offset:1000]\n[00:01.00]a\n[offset:9000]');
    expect(twice.map((l) => l.t)).toEqual([2]);
  });

  it('opts.offsetMs 与文本里的 [offset:] 叠加', () => {
    expect(parseLrc('[offset:-100]\n[00:02.00]a', { offsetMs: 300 }).map((l) => l.t)).toEqual([2.2]);
  });

  it('只有元数据行时回 []，不误当成歌词', () => {
    const meta = ['[ti:Easy On Me]', '[ar:Adele]', '[al:30]', '[by:LRCLIB]', '[offset:0]', '[length:04:00]'].join('\n');
    expect(parseLrc(meta)).toEqual([]);
  });

  it('空文本 / 无时间戳文本回 []，不会把整段当成 0 秒的一行', () => {
    expect(parseLrc('')).toEqual([]);
    expect(parseLrc('   \n\n  \t ')).toEqual([]);
    expect(parseLrc(null)).toEqual([]);
    expect(parseLrc(undefined)).toEqual([]);
    expect(parseLrc('没有时间的纯文本\n第二行')).toEqual([]);
  });

  it('时间戳齐全但正文为空的行被丢弃', () => {
    expect(parseLrc('[00:01.00]   \n[00:02.00]有词\n[00:03.00]')).toEqual([{ t: 2, text: '有词' }]);
  });

  it('认 CRLF 与裸 CR', () => {
    expect(parseLrc('[00:01.00]a\r\n[00:02.00]b').map((l) => l.t)).toEqual([1, 2]);
    expect(parseLrc('[00:01.00]a\r[00:02.00]b').map((l) => l.t)).toEqual([1, 2]);
  });

  it('正文里的方括号不被当作标签吞掉', () => {
    expect(parseLrc('[00:01.00]唱 [00:02.00]')).toEqual([{ t: 1, text: '唱 [00:02.00]' }]);
  });

  it('认不出的标签整行跳过，绝不产出 NaN', () => {
    for (const line of ['[weird]正文', '[00:1x]正文', '[]空', '[abc:00:01]']) {
      expect(parseLrc(line)).toEqual([]);
    }
  });

  it('元数据与歌词混排时只留歌词', () => {
    const lines = parseLrc('[ar:Adele]\n[offset:200]\n[00:10.00]第一句\n[00:12.00]第二句');
    expect(lines).toEqual([
      { t: 10.2, text: '第一句' },
      { t: 12.2, text: '第二句' },
    ]);
  });
});

describe('纯文本歌词的表示法（空数组 + 单独的文本出口）', () => {
  it('plainToLines 不给纯文本造假时间戳', () => {
    expect(plainToLines('窗含西岭千秋雪\n门泊东吴万里船')).toEqual([]);
  });

  it('上游把 LRC 塞进 plainLyrics 时照解析（此时它是可同步的）', () => {
    expect(plainToLines('[00:05.00]带时间的正文')).toEqual([{ t: 5, text: '带时间的正文' }]);
  });

  it('plainBlocks 按行切、去空白、吃 CRLF', () => {
    expect(plainBlocks('第一段\n\n第二段  \r\n第三段')).toEqual(['第一段', '第二段', '第三段']);
    expect(plainBlocks('')).toEqual([]);
    expect(plainBlocks(null)).toEqual([]);
  });

  it('lyricsOf：syncedLyrics 优先，命中就不给 blocks', () => {
    const res = lyricsOf({ syncedLyrics: LRC, plainLyrics: '窗含西岭千秋雪' });
    expect(res.synced).toBe(true);
    expect(res.lines).toHaveLength(3);
    expect(res.blocks).toEqual([]);
  });

  it('lyricsOf：只有 plainLyrics 时 lines 空、blocks 非空、synced 假', () => {
    const res = lyricsOf({ plainLyrics: '只有正文没有时间' });
    expect(res).toEqual({ lines: [], blocks: ['只有正文没有时间'], synced: false });
  });

  it('lyricsOf：404/空载荷一律两个都空（上层显示「暂无歌词」）', () => {
    expect(lyricsOf()).toEqual({ lines: [], blocks: [], synced: false });
    expect(lyricsOf({ syncedLyrics: '', plainLyrics: '   ' })).toEqual({ lines: [], blocks: [], synced: false });
  });

  it('把歌词接到曲目上：不同步时 track.lyrics 留空而不是假行', () => {
    const res = lyricsOf({ plainLyrics: '只有纯文本' });
    const t = toLocalTrack(AUDIUS, { lyrics: res.lines });
    expect(t.lyrics).toEqual([]);
    expect(res.blocks.length).toBeGreaterThan(0);
  });
});

describe('lyricsUrl', () => {
  it('带上 title/artist/album/duration 并做 URL 编码', () => {
    const url = lyricsUrl({ ...AUDIUS, title: '夜 航' });
    expect(url.startsWith(`${API_BASE}/tracks/9OrQaKk/lyrics?`)).toBe(true);
    expect(url).toContain('title=%E5%A4%9C+%E8%88%AA');
    expect(url).toContain('artist=%E5%B1%B1%E9%A3%8E%E5%9B%A2');
    expect(url).toContain('album=%E4%BA%91%E6%B5%B7');
    expect(url).toContain('duration=182');
  });

  it('缺席字段不进查询串；后端要的 title 缺失时只留路径', () => {
    expect(lyricsUrl({ id: 'x9', title: '只给标题' })).toBe(`${API_BASE}/tracks/x9/lyrics?title=%E5%8F%AA%E7%BB%99%E6%A0%87%E9%A2%98`);
    expect(lyricsUrl({ id: 'x9' })).toBe(`${API_BASE}/tracks/x9/lyrics`);
  });

  it('id 里的特殊字符被编码，不改写路由形状', () => {
    expect(lyricsUrl({ id: 'a/b?c#1' })).toBe(`${API_BASE}/tracks/a%2Fb%3Fc%231/lyrics`);
  });
});

describe('占位波形（确定性、值域与量级）', () => {
  it('同一 id 每次结果逐点相同（没有每帧都变的随机）', () => {
    const first = fallbackWave('audius:9OrQaKk', 182);
    const second = fallbackWave('audius:9OrQaKk', 182);
    expect(second).toEqual(first);
    expect(first).toEqual(toLocalTrack(AUDIUS).wave);
  });

  it('不同 id 形状明显不同', () => {
    const a = fallbackWave('audius:9OrQaKk', 182);
    const b = fallbackWave('audius:7XkqLm2', 182);
    expect(a).not.toEqual(b);
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    expect(diff / a.length).toBeGreaterThan(0.05);
  });

  it('字符集相同、顺序不同的 id 也不同形（waveSeed 求和不够用，故叠 FNV）', () => {
    expect(fallbackWave('audius:12', 100)).not.toEqual(fallbackWave('audius:21', 100));
  });

  it('长度对齐既有本地曲目的量级：与构建期包络同密度（dur×4Hz），两头夹住', () => {
    expect(wavePointsFor(182)).toBe(728);
    expect(wavePointsFor(10)).toBe(64); /* 下限 */
    expect(wavePointsFor(600)).toBe(1024); /* 上限 */
    expect(wavePointsFor(0)).toBe(WAVE_POINTS_DEFAULT); /* 时长未知对齐 makeWave 的 128 */
    expect(wavePointsFor(182, 8)).toBe(8);

    /* 与 gen-audio.mjs 生成的包络严格同密度，远端与本地在 WaveProgress 上观感一致 */
    const env = ENVELOPES.t1;
    expect(wavePointsFor(env.dur)).toBe(env.peaks.length);
    expect(fallbackWave('audius:9OrQaKk', env.dur)).toHaveLength(env.peaks.length);
  });

  it('值域落在既有 wave 的范围内，峰值归一到 1', () => {
    const w = fallbackWave('itunes:1440853877', 222);
    expect(Math.max(...w)).toBeCloseTo(1, 6);
    expect(Math.min(...w)).toBeGreaterThanOrEqual(WAVE_FLOOR);
    expect(Math.min(...TRACKS[0].wave)).toBeGreaterThan(-0.001);
    expect(Math.max(...TRACKS[0].wave)).toBeLessThanOrEqual(1.001);
  });

  it('能直接喂给 wave.ts（竖条与波浪线的采样源同一形状）', () => {
    const t = toLocalTrack(AUDIUS);
    const seed = waveSeed(t.id);
    const path = buildWaveLinePath(t.wave, 1200, seed);
    expect(path.startsWith('M')).toBe(true);
    expect(path.length).toBeGreaterThan(80);
    const bars = buildBars(t.wave, 1200, seed);
    expect(bars).toHaveLength(barCountForWidth(1200));
    for (const bar of bars) expect(bar.heightPct).toBeGreaterThanOrEqual(16);
  });

  it('真实采样经 opts.wave 注入后 waveSource 变 injected，脏注入回落占位', () => {
    const injected = toLocalTrack(AUDIUS, { wave: [0.1, 0.5, 1.4, NaN, 0.2] });
    expect(injected.wave).toEqual([0.1, 0.5, 1, 0.2]);
    expect(remoteOf(injected)?.waveSource).toBe('injected');

    const tooFew = toLocalTrack(AUDIUS, { wave: [0.5, NaN, undefined as unknown as number] });
    expect(remoteOf(tooFew)?.waveSource).toBe('placeholder');
    expect(tooFew.wave.length).toBe(728);

    expect(remoteOf(toLocalTrack(AUDIUS))?.waveSource).toBe('placeholder');
  });
});

describe('albumFaceOf / hueOf：封面与氛围色的落差出口', () => {
  it('本地曲目与 albumOf 完全一致', () => {
    const face = albumFaceOf(TRACKS[0]);
    expect(face).toEqual({
      id: 'wan',
      name: albumOf(TRACKS[0]).name,
      art: albumOf(TRACKS[0]).art,
      hue: albumOf(TRACKS[0]).hue,
      year: albumOf(TRACKS[0]).year,
    });
  });

  it('远端曲目用 artwork + 专辑原文，不再被折算成《万妖图录》', () => {
    const face = albumFaceOf(toLocalTrack(AUDIUS));
    expect(face.name).toBe('云海');
    expect(face.art).toBeUndefined(); /* AUDIUS 没带 artwork */
    expect(face.year).toBeNull();
    expect(face.id).toBe('audius:9OrQaKk');

    const withArt = albumFaceOf(toLocalTrack({ ...AUDIUS, artwork: ' https://cdn/x.jpg ' }));
    expect(withArt.art).toBe('https://cdn/x.jpg');
  });

  it('hue 落在 0..359 且对同一曲目确定', () => {
    const h = hueOf('audius:9OrQaKk');
    expect(h).toBe(hueOf('audius:9OrQaKk'));
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(360);
    expect(albumFaceOf(toLocalTrack(ITUNES)).hue).toBe(hueOf('itunes:1440853877'));
  });
});

describe('失败形态判定：后端没起 vs 搜太快了', () => {
  it('429 归成 rate-limited，且不算离线', () => {
    const err = new ApiError(429, 'rate_limited', '搜索 请求过于频繁，请 60 秒后再试');
    const info = classifyFailure(err);
    expect(info.kind).toBe('rate-limited');
    expect(info.rateLimited).toBe(true);
    expect(info.offline).toBe(false);
    expect(isRateLimited(err)).toBe(true);
    expect(info.copy).toContain('太频繁');
  });

  it('unreachable / proxy_unreachable 归成离线', () => {
    for (const code of ['unreachable', 'proxy_unreachable']) {
      const err = new ApiError(0, code, '连不上音源服务');
      expect(classifyFailure(err).kind).toBe('offline');
      expect(isOfflineError(err)).toBe(true);
      expect(classifyFailure(err).copy).toContain('后端已启动');
    }
  });

  it('body 没 code 的空 500（同源代理打不通）也算离线，后端自己的 500 算 server', () => {
    expect(classifyFailure(new ApiError(0, 'proxy_unreachable', '')).kind).toBe('offline');
    expect(classifyFailure(new ApiError(500, 'internal_error', 'boom')).kind).toBe('server');
    expect(classifyFailure(new ApiError(503, 'dependency_unavailable', '音源未启用')).kind).toBe('dependency');
  });

  it('其余 code 一一对上，只有状态码时也能归类', () => {
    expect(classifyFailure(new ApiError(404, 'not_found', '没有匹配的歌词')).kind).toBe('not-found');
    expect(classifyFailure(new ApiError(400, 'bad_request', '歌词检索需要 title')).kind).toBe('bad-request');
    expect(classifyFailure(new ApiError(401, 'unauthenticated', '请先登录')).kind).toBe('unauthorized');
    expect(classifyFailure(new ApiError(403, 'forbidden', '没权限')).kind).toBe('forbidden');
    expect(classifyFailure(new ApiError(405, '', '')).kind).toBe('unsupported');
    expect(classifyFailure(new ApiError(404, '', '查不到')).kind).toBe('not-found');
    expect(classifyFailure(new ApiError(200, 'bad_json', '<!doctype html>')).kind).toBe('proxy-config');
  });

  it('非 ApiError 的抛错不冒充「后端没起」，但保留原文', () => {
    const info = classifyFailure(new TypeError('boom'));
    expect(info.kind).toBe('unknown');
    expect(info.offline).toBe(false);
    expect(info.message).toBe('boom');
    expect(classifyFailure(undefined).message).toBe(classifyFailure(undefined).copy);
  });

  it('parseRetryAfter 吃 delta-seconds 与 HTTP-date', () => {
    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    expect(parseRetryAfter('120')).toBe(120_000);
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter(' 45 ')).toBe(45_000);
    expect(parseRetryAfter(new Date(now + 30_000).toUTCString(), now)).toBe(30_000);
    expect(parseRetryAfter(new Date(now - 30_000).toUTCString(), now)).toBe(0);
    expect(parseRetryAfter('not a date')).toBeNull();
    expect(parseRetryAfter('')).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });

  it('retryAfterFromHeaders 接受 Headers / 普通对象 / Response', () => {
    expect(retryAfterFromHeaders(new Headers({ 'Retry-After': '60' }))).toBe(60_000);
    expect(retryAfterFromHeaders({ 'retry-after': '30' })).toBe(30_000);
    expect(retryAfterFromHeaders(new Response('', { status: 429, headers: { 'Retry-After': '15' } }))).toBe(15_000);
    expect(retryAfterFromHeaders(undefined)).toBeNull();
    expect(retryAfterFromHeaders({})).toBeNull();
  });

  it('已知缺口：ApiError 身上没有 Retry-After，只能按分钟窗兜底', () => {
    const err = new ApiError(429, 'rate_limited', '请求过于频繁');
    expect(classifyFailure(err).retryAfterMs).toBeNull();
    expect(backoffMsOf(err)).toBe(RATE_LIMIT_BACKOFF_MS);
    /* api.ts 将来把 retryAfterMs 挂上后，这里会自动改用服务端值，无需改桥接层 */
    const withHint = Object.assign(new ApiError(429, 'rate_limited', '请求过于频繁'), { retryAfterMs: 8_000 });
    expect(classifyFailure(withHint).retryAfterMs).toBe(8_000);
    expect(backoffMsOf(withHint)).toBe(8_000);
    expect(classifyFailure(withHint).copy).toContain('8 秒');
  });

  it('非限流的失败不该被当成「要等一分钟」', () => {
    expect(backoffMsOf(new ApiError(404, 'not_found', '没有匹配的歌词'))).toBe(0);
    expect(backoffMsOf(new ApiError(0, 'unreachable', '连不上'))).toBe(0);
    expect(backoffMsOf(new Error('whatever'))).toBe(0);
  });
});
