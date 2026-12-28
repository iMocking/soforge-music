/**
 * 后端音源 → 前端曲目形状的桥接层（纯数据换算，无副作用、不发请求、不碰共享状态）。
 *
 * 职责边界：把 `lib/api.ts` 的 `ApiTrack` 与 `/tracks/:id/lyrics` 响应换算成
 * `data/music.ts` 的 `Track` / `LyricLine` / `TrackSpec`，外加 429/不可达的可判定出口。
 * 取数与鉴权仍归 api.ts，队列与封面接线仍归下一轮——这里只负责把落差量清楚并留出接缝。
 *
 * 三个刻意选定的取舍（详细理由见各函数注释与交付报告）：
 *  1. **远端元数据用「扩展接口 + 类型守卫」安置**：`RemoteTrack extends Track` 多带一个
 *     `remote` 字段，`isRemoteTrack()` / `remoteOf()` 取回。不给 `Track` 加字段（既有类型
 *     一字不动 ⇒ 对现存用例零冲击），也不建模块级旁表（Map 会随浏览的曲目无界增长，
 *     还得靠上层记得清理；元数据跟着对象走就没有生命周期问题）。
 *  2. **音质标签宁保守勿虚高**：后端契约里既没有位深也没有采样率，所以桥接层**绝不自动**
 *     产出 `bits >= 24`（NowView 的 Hi-Res 徽标、LibraryView 的 'Hi-Res' 分支对远端曲目
 *     一律不亮），codec 只写「无损 / 有损」这类确实知道的类别，不猜 FLAC / MP3 这种具体
 *     编码名。想让徽标亮起来只有两条路：调用方显式传 `opts.bitDepth`，或将来 ApiTrack
 *     真的带上 bitDepth 字段（specOf 里已按这个顺序取值）。
 *  3. **plainLyrics 不给假时间戳**：`plainToLines()` 只在文本自身带 `[mm:ss.xx]` 时出行，
 *     纯文本一律回 `[]`，正文走 `plainBlocks()` / `lyricsOf().blocks`，由上层以「不可同步的
 *     纯文本」呈现。反例（全部 t=0）会让 `format.lyricIndexAt` 在 0 秒就把**最后**一行判为
 *     当前行、其余全部置灰、卡拉OK 切词与自动滚动一起跳到底部——那是把「没同步」演成
 *     「已经唱完」，比空数组更误导。
 */

import type { LyricLine, Track, TrackSpec } from '../data/music';
import { ApiError, describeApiError, streamUrl, trackKey, type ApiTrack } from './api';
import { hash01, waveSeed } from './wave';

/* ==========================================================================
   占位文案：缺席字段一律给「诚实的中性值」，不编造看起来像数据的东西
   ========================================================================== */

/** 后端没给 album 时的兜底（远端与本地非远端曲目统一走这个中性值） */
export const UNKNOWN_ALBUM = '未知专辑';
export const UNKNOWN_TITLE = '未知曲目';
export const UNKNOWN_ARTIST = '未知歌手';
/** 采样率不在契约里，宁写「未标明」也不按「常见是 44.1kHz」猜 */
export const UNKNOWN_RATE = '未标明';
/**
 * 后端没有播放量字段 ⇒ `plays` 给破折号。
 * 注意 `NowView` 是 `{track.plays} 次播放` 直接拼接，接线时要按 `isRemoteTrack`
 * 换成「来自 {source}」之类的文案，别让它读成「— 次播放」。
 */
export const PLAYS_PLACEHOLDER = '—';
/** 后端 `previewOnly: true` 的条目（iTunes 那类只许 30 秒试听的上游）统一用这一句，
 *  避免同一件事在 Row/NowView/Toast 里出现三种说法。原 `RealCatalog` 孤岛已退役。 */
export const PREVIEW_SUFFIX = '仅试听片段';

/* ==========================================================================
   远端元数据的安置：扩展接口 + 类型守卫
   ========================================================================== */

export interface RemoteMeta {
  /** 原始响应，source / id / detailUrl / attribution / license / previewOnly 都从这里取 */
  api: ApiTrack;
  /** `trackKey(api)`，即 `source:id`，与本地裸 id 不撞车 */
  key: string;
  /** `/api/v1/tracks/:id/stream` 取流地址，接线时直接喂 audioEngine */
  stream: string;
  /**
   * 波形来源：
   *  - `'placeholder'`：由曲目 id 确定性合成的**占位包络**，与真实频谱无关（见 fallbackWave）；
   *  - `'injected'`：上层给的真实采样（将来 AnalyserNode 历史样本走 `opts.wave` 进来）。
   */
  waveSource: 'placeholder' | 'injected';
}

/** 带远端元数据的曲目：结构上是 Track 的超集，任何吃 Track 的地方都能直接吃它 */
export interface RemoteTrack extends Track {
  remote: RemoteMeta;
}

export function isRemoteTrack(track: Track | null | undefined): track is RemoteTrack {
  if (!track || typeof track !== 'object') return false;
  const meta = (track as Partial<RemoteTrack>).remote;
  if (!meta || typeof meta !== 'object') return false;
  /* 认 key/stream 而不是 api.id：脏响应可能没有 id，但桥接层产出的对象一定带这两个字符串 */
  return typeof meta.key === 'string' && typeof meta.stream === 'string' && !!meta.api;
}

/** 取远端元数据；本地曲目（或上层自己造的 Track）返回 undefined */
export function remoteOf(track: Track | null | undefined): RemoteMeta | undefined {
  return isRemoteTrack(track) ? track.remote : undefined;
}

/* ==========================================================================
   1. toLocalTrack
   ========================================================================== */

export interface BridgeOptions extends SpecOptions {
  /** 覆盖本地 id（默认 `source:id`） */
  id?: string;
  /** 覆盖专辑名（默认用后端的 album，缺席给 UNKNOWN_ALBUM） */
  album?: string;
  /** 覆盖播放量文案（上层若从别处拿到了真实播放数） */
  plays?: string;
  /** 已解析好的歌词（`lyricsOf().lines`）；不给就是空数组 ⇒ 上层显示「暂无歌词」 */
  lyrics?: LyricLine[];
  /** 真实波形采样，替换占位包络（将来 AnalyserNode 历史样本从这里注入，waveSource 变 'injected'） */
  wave?: number[];
  /** 覆盖占位波形的采样点数 */
  wavePoints?: number;
}

/**
 * `ApiTrack` → `Track`。
 *
 * 映射：`duration→dur`（非负整数秒，脏值一律 0，绝不让 `mmss` 吐出 NaN）、
 * `title/artist/album` 去空白后透传（空值用上面的诚实兜底）、`liked:false`
 * （收藏态属于 store，桥接层不读全局状态）、`plays` 中性占位、`wave` 见 fallbackWave。
 * 入参对象只读不写，返回全新对象。
 */
export function toLocalTrack(api: ApiTrack, opts: BridgeOptions = {}): Track {
  const safe = api && typeof api === 'object' ? api : ({} as ApiTrack);
  const source = clean(safe.source);
  const externalId = clean(safe.id);
  /* key 恒为远端身份（audioEngine 的 loadedTrackId 用它比对），本地 id 可被 opts 覆盖 */
  const remoteKey = keyOf(safe);
  const id = clean(opts.id) || remoteKey;
  const dur = durationOf(safe.duration);
  const given = Array.isArray(opts.wave) ? sanitizeWave(opts.wave) : null;
  const lyrics = Array.isArray(opts.lyrics) ? opts.lyrics : [];

  /* 记忆化：WaveProgress 的 useMemo 依赖 track.wave 的引用身份，
     每渲染生成新数组会让竖条与路径整批重建。 */
  let cached: number[] | null = given;
  const waveOnce = (): number[] => {
    if (!cached) cached = fallbackWave(id, dur, opts.wavePoints);
    return cached;
  };

  const track: RemoteTrack = {
    id,
    title: clean(safe.title) || UNKNOWN_TITLE,
    artist: clean(safe.artist) || UNKNOWN_ARTIST,
    album: clean(opts.album) || clean(safe.album) || UNKNOWN_ALBUM,
    dur,
    liked: false,
    spec: specOf(safe, opts),
    plays: clean(opts.plays) || PLAYS_PLACEHOLDER,
    lyrics,
    /* getter + 记忆化：没渲染到波形时不必为每条曲目生成上千个点。 */
    get wave(): number[] {
      return waveOnce();
    },
    remote: {
      api: safe,
      key: remoteKey,
      stream: source && externalId ? streamUrl({ source, id: externalId }) : '',
      waveSource: given ? 'injected' : 'placeholder',
    },
  };

  return track;
}

/** 批量换算（trending / search 的列表侧用法） */
export function toLocalTracks(list: ApiTrack[], opts: BridgeOptions = {}): Track[] {
  if (!Array.isArray(list)) return [];
  return list.map((api) => toLocalTrack(api, opts));
}

/** trackKey 的脏值安全版：缺 source 或缺 id 时不至于拼出 `undefined:undefined` */
function keyOf(api: ApiTrack): string {
  const source = clean(api.source);
  const id = clean(api.id);
  if (source && id) return trackKey({ source, id });
  return id || source || UNKNOWN_TITLE;
}

function durationOf(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/* ==========================================================================
   2. spec 推导
   --------------------------------------------------------------------------
   取值表（ApiTrack 里与音质相关的字段只有 bitrateKbps / lossless / previewOnly）：

   | 输入                               | codec  | bits | rate     | extra                    |
   |------------------------------------|--------|------|----------|--------------------------|
   | lossless === true                  | 无损   | 16   | 未标明   | 试听/码率注记             |
   | lossless !== true（false/缺失/脏） | 有损   | 16   | 未标明   | 试听/码率注记             |
   | bitrateKbps 为正有限数             |        |      |          | 追加 `${kbps}kbps`       |
   | previewOnly === true               |        |      |          | 追加 `仅试听片段`（排前） |
   | opts.bitDepth / codec / rate       | 以调用方为准（位深越界回落 16，夹到 32） |

   理由：
   - **bits 恒 16**：契约里没有位深字段。16 是这类音源解码后的实际位宽，既不会点亮
     `spec.bits >= 24` 的 Hi-Res 判定，也不会让 NowView 的「{bits} BIT」芯片出现 0 或 NaN。
   - **codec 用类别而不是编码名**：后端没给容器/编码，写 'FLAC'/'MP3'/'AAC' 都是猜。
     拿到真实编码时由调用方 `opts.codec` 覆盖（例如后续从 /sources 或 HEAD 探测得到）。
   - **rate 留给采样率**：不把 bitrateKbps 塞进 rate，因为 store 的 `sortQueueByQuality`
     用 `parseFloat(spec.rate)` 比较，320kbps 写成 320 会把远端曲目排到 96kHz 本地曲目之前。
     码率放 extra 芯片，排序改用下面的 qualityRankOf。
   ========================================================================== */

export interface SpecOptions {
  /** 显式编码名（'FLAC' / 'MP3' / …）；不给就按无损/有损 */
  codec?: string;
  /** 显式位深；只有这里（或响应真带上 bitDepth）给了 >=24 才可能点亮 Hi-Res */
  bitDepth?: number;
  /** 显式采样率文案（'44.1kHz' / …） */
  rate?: string;
}

export function specOf(api: ApiTrack, opts: SpecOptions = {}): TrackSpec {
  const lossless = api?.lossless === true;
  /* 取值顺序：调用方显式 > 响应里的 bitDepth（当前契约尚未提供，留给将来）> 保守的 16 */
  const declared = opts.bitDepth ?? (api as { bitDepth?: unknown } | null)?.bitDepth;
  return {
    codec: clean(opts.codec) || (lossless ? '无损' : '有损'),
    bits: bitDepthOf(declared),
    rate: clean(opts.rate) || UNKNOWN_RATE,
    extra: specExtraOf(api),
  };
}

function bitDepthOf(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 16;
  return Math.min(32, Math.round(n));
}

function bitrateOf(api: ApiTrack): number | null {
  const raw = api?.bitrateKbps;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

function specExtraOf(api: ApiTrack): string {
  const parts: string[] = [];
  /* 试听优先：能拿到的秒数比码率更能解释「为什么只有 30 秒」 */
  if (api?.previewOnly === true) parts.push(PREVIEW_SUFFIX);
  const kbps = bitrateOf(api);
  if (kbps) parts.push(`${kbps}kbps`);
  return parts.join(' · ');
}

/**
 * 音质标签的唯一诚实口径。`LibraryView.tsx:88` 现在写的是
 * `first.spec.bits >= 24 ? 'Hi-Res' : '无损'`——它没有「有损」分支（因为本地 4 张专辑都是 FLAC），
 * 接线时把那一处换成 `qualityTagOf(first)`，否则 128kbps 的远端曲目会被标成「无损」。
 */
export function qualityTagOf(track: Track): 'Hi-Res' | '无损' | '有损' {
  if (track.spec.bits >= 24) return 'Hi-Res';
  if (track.spec.bits <= 0) return '有损';
  return clean(track.spec.codec) === '有损' ? '有损' : '无损';
}

/**
 * 排序权重（位深优先，其次采样率）。给下一轮的 `sortQueueByQuality` 用：
 * 现有实现 `parseFloat(y.spec.rate)` 遇到「未标明」会得到 NaN，比较器返回 NaN 后顺序不确定。
 */
export function qualityRankOf(track: Track): number {
  const rate = parseFloat(track.spec.rate);
  return (track.spec.bits || 0) * 1000 + (Number.isFinite(rate) ? rate : 0);
}

/* ==========================================================================
   3. 歌词：LRC 解析与「不可同步」的表示法
   ========================================================================== */

/** `[mm:ss]` / `[mm:ss.xx]` / `[mm:ss.xxx]` / `[mm:ss:xx]`；秒位允许进位（[00:60.50] = 60.5s） */
const TIME_TAG = /^(\d{1,3}):(\d{1,3})(?:[.:](\d{1,3}))?$/;
/** 行首的 `[..]` 块，逐个吃掉 */
const LEADING_TAG = /^\[([^\]]*)\]/;
/** 元数据标签（[ar:] [ti:] [al:] [by:] [offset:] [re:] [ve:] …）：键名以字母/# 开头 */
const META_TAG = /^([A-Za-z#][A-Za-z0-9_]*)\s*:\s*(.*)$/;

export interface LrcOptions {
  /** 额外毫秒偏移，与文本里的 `[offset:]` 相加（正值把歌词往后推，符号约定见 applyOffset） */
  offsetMs?: number;
}

/**
 * 标准 LRC 文本 → 升序 `LyricLine[]`。
 *
 * 规则：
 *  - 一行可挂多个时间戳（`[00:01.00][03:23.00]副歌` → 两行同文本）；
 *  - 输入乱序照样按 `t` 升序输出，同 `t` 保持输入顺序（Array#sort 的稳定性由规范保证）；
 *  - 元数据行（`[ar:]` / `[ti:]` / `[by:]` / `[al:]` / `[re:]` / `[ve:]`…）整体丢弃；
 *  - 时间戳齐全但正文为空 → 丢弃（歌词面板里不留空洞）；
 *  - 没有任何时间戳的文本 → `[]`，**不会**把整段当成 0 秒的一行；
 *  - `[offset:±ms]`：文件级生效（先扫完再统一平移，所以写在歌词后面也认），
 *    约定取「加到时间戳上」——`[offset:-1200]` 把每行提前 1.2s，落到负数的行夹到 0。
 *    各家播放器对这个符号的解读并不统一，真机对不齐时只需改 `applyOffset` 一处；
 *  - 时间一律量化到毫秒，避免 `6.27` 之类在浮点减法里带出尾数噪声。
 */
export function parseLrc(text?: string | null, opts: LrcOptions = {}): LyricLine[] {
  const src = typeof text === 'string' ? text : '';
  if (!src.trim()) return [];

  const base = Number.isFinite(opts.offsetMs) ? (opts.offsetMs as number) : 0;
  let offsetMs = base;
  let offsetSeen = false;
  const rows: Array<{ t: number; text: string }> = [];

  for (const rawLine of src.replace(/\r\n?/g, '\n').split('\n')) {
    let rest = rawLine.trim();
    if (!rest) continue;
    const times: number[] = [];

    for (;;) {
      const tag = LEADING_TAG.exec(rest);
      if (!tag) break;
      const inner = tag[1].trim();
      const at = timeOf(inner);
      if (at !== null) {
        times.push(at);
        rest = rest.slice(tag[0].length);
        continue;
      }
      const meta = META_TAG.exec(inner);
      if (meta) {
        if (meta[1].toLowerCase() === 'offset' && !offsetSeen) {
          const v = Number(meta[2].trim());
          if (Number.isFinite(v)) {
            offsetMs += v;
            offsetSeen = true;
          }
        }
        rest = rest.slice(tag[0].length);
        continue;
      }
      break; /* 既不是时间也不是 key:value：剩下的按正文处理，别吞掉 '[' 开头的歌词 */
    }

    if (!times.length) continue;
    const body = rest.trim();
    if (!body) continue;
    for (const t of times) rows.push({ t, text: body });
  }

  if (!rows.length) return [];
  const out = rows.map((r) => ({ t: applyOffset(r.t, offsetMs), text: r.text }));
  out.sort((a, b) => a.t - b.t);
  return out;
}

function timeOf(inner: string): number | null {
  const m = TIME_TAG.exec(inner);
  if (!m) return null;
  const min = Number(m[1]);
  const sec = Number(m[2]);
  const frac = m[3];
  const seconds = min * 60 + sec + (frac ? Number(frac) / 10 ** frac.length : 0);
  return Number.isFinite(seconds) ? seconds : null;
}

function applyOffset(t: number, offsetMs: number): number {
  const next = t + offsetMs / 1000;
  return Math.round(Math.max(0, next) * 1000) / 1000;
}

/**
 * 只有 `plainLyrics` 时的表示法：**空数组 + 单独的文本出口**（取舍见文件头第 3 条）。
 * 唯一的例外是上游把带时间戳的文本塞进了 plainLyrics（实测有源会这么干），那就照 LRC 解析。
 * 要显示正文请用 `plainBlocks()`，别在这里造 `t: 0` 的行。
 */
export function plainToLines(text?: string | null): LyricLine[] {
  return parseLrc(text);
}

/** 纯文本歌词的展示单元：按行切（歌词本就是行式文本），丢空行。
 *  这些行没有时间戳，上层要用静态样式渲染，不要喂给 `lyricIndexAt` 做高亮与自动滚动。 */
export function plainBlocks(text?: string | null): string[] {
  const src = typeof text === 'string' ? text : '';
  return src
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** `/tracks/:id/lyrics` 的 data 载荷（只用到两个歌词字段，多余字段不影响） */
export interface LyricsPayload {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export interface LyricsResult {
  /** 能塞进 `Track.lyrics` 的同步行；空数组 ⇒ 上层显示「暂无歌词」 */
  lines: LyricLine[];
  /** 不可同步的正文；`lines` 为空且这里非空 ⇒ 显示静态文本而不是「暂无歌词」 */
  blocks: string[];
  /** 是否拿到了可同步的歌词（`!synced && blocks.length > 0` 就是「有词不同步」） */
  synced: boolean;
}

export function lyricsOf(payload?: LyricsPayload | null): LyricsResult {
  const synced = parseLrc(payload?.syncedLyrics);
  if (synced.length) return { lines: synced, blocks: [], synced: true };
  const misplaced = parseLrc(payload?.plainLyrics);
  if (misplaced.length) return { lines: misplaced, blocks: [], synced: true };
  return { lines: [], blocks: plainBlocks(payload?.plainLyrics), synced: false };
}

/**
 * 歌词取数地址。后端 `handlers_music.go:81` 只认查询参数（`title` 必填，否则 400），
 * `:id` 仅用于路由与日志。取数客户端 `fetchLyrics()` 与这里的 URL 构造都在 `lib/api.ts`
 * （只有 `request()` 摸得到响应头，也才分得清 404「这首没词」与传输失败），
 * 这里按原名再导出，调用点与用例不受影响。
 */
export { lyricsUrl } from './api';

/* ==========================================================================
   4. 波形回落（占位可视化，不是真实频谱）
   ========================================================================== */

/** 波形占位采样密度（4Hz，同历史包络契约口径） */
export const WAVE_SAMPLE_HZ = 4;
export const WAVE_POINTS_MIN = 64;
export const WAVE_POINTS_MAX = 1024;
/** 时长未知时的默认点数 */
export const WAVE_POINTS_DEFAULT = 128;
/** 下限与历史上合成波形的 0.12 同量级，上限 1 表示整曲归一化到最大值 */
export const WAVE_FLOOR = 0.06;

export function wavePointsFor(dur: number, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.max(2, Math.min(4096, Math.round(override)));
  }
  if (!(dur > 0)) return WAVE_POINTS_DEFAULT;
  return Math.max(WAVE_POINTS_MIN, Math.min(WAVE_POINTS_MAX, Math.round(dur * WAVE_SAMPLE_HZ)));
}

/**
 * 远端曲目的**占位波形**：值域 [WAVE_FLOOR, 1]、峰值归一到 1、长度对齐本地包络量级。
 *
 * 这不是频谱！后端没有振幅包络字段，
 * 这里画的只是「与 id 绑定的形状」，用来让 WaveProgress 不至于空着。
 * 同一 id 任何时候结果逐点相同（没有 Math.random，不会有每帧变一次的抖动），不同 id 明显不同形。
 * **接缝**：拿到真实采样后用 `toLocalTrack(api, { wave })` 注入，`remote.waveSource`
 * 会从 'placeholder' 变 'injected'，上层据此决定要不要显示「实时包络」标注。
 *
 * 种子来源：`waveSeed(id)`（字符求和，与 WaveProgress 传给 buildBars 的是同一个值）
 * 负责逐点抖动，FNV-1a 负责粗包络与段落相位——只用前者会让 'audius:12' 与 'audius:21'
 * 这种同字符集 id 长得一模一样。
 */
export function fallbackWave(id: string, dur: number, points?: number): number[] {
  const n = wavePointsFor(dur, points);
  const grainSeed = waveSeed(id);
  const shapeSeed = seedOf(id);
  const phase = hash01(3, shapeSeed) * Math.PI * 2;
  const raw: number[] = new Array(n);
  let peak = 0;

  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    /* 段落感：慢变正弦出「主歌/副歌」起伏，24 段粗包络避免逐点白噪声 */
    const swell = 0.45 + 0.55 * Math.abs(Math.sin(u * Math.PI * 3.1 + phase));
    const bucket = Math.min(23, Math.floor(u * 24));
    const coarse = 0.7 + 0.3 * hash01(bucket, shapeSeed + 11);
    const grain = 0.72 + 0.28 * hash01(i, grainSeed + 5);
    const v = swell * coarse * grain;
    raw[i] = v;
    if (v > peak) peak = v;
  }

  const top = peak > 0 ? peak : 1;
  return raw.map((v) => Math.min(1, Math.max(WAVE_FLOOR, v / top)));
}

/** 上层注入的真实采样：丢掉非有限值并夹进 [0,1]；有效点太少则回 null（让调用方回落占位波形） */
function sanitizeWave(src: number[]): number[] | null {
  const out: number[] = [];
  for (const v of src) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    out.push(Math.min(1, Math.max(0, v)));
  }
  return out.length >= 2 ? out : null;
}

/** FNV-1a，折进 hash01 能稳定工作的区间（<65536，避免 sin 的大参数把 id 间差异吃掉） */
function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % 65521) + 1;
}

/* ==========================================================================
   封面 / 氛围色：album.art 是打包进 dist 的本图，远端只有远程 artwork
   ========================================================================== */

export interface AlbumFace {
  /** 非远端为 `local:专辑名\0歌手`，远端是 `source:id` */
  id: string;
  name: string;
  /** 非远端与缺席 artwork 的远端都为 undefined ⇒ 上层走 Cover 染色占位 */
  art: string | undefined;
  /** 氛围色相：由专辑/曲目身份确定性派生（0..359） */
  hue: number;
  /** 后端没有年份字段 ⇒ null，接线处要能吞掉 null 别渲染出 'null' */
  year: number | null;
}

/**
 * 专辑面孔唯一查询口：
 * - 远端曲目：专辑名取 track.album，封面取 artwork，id 用远端曲目身份（source:id）；
 * - 非远端曲目（测试夹具等）：不查任何本地专辑表，按专辑名 + 歌手生成稳定的中性面孔
 *   （art undefined、year null、hue 确定性派生）。
 */
export function albumFaceOf(track: Track): AlbumFace {
  const meta = remoteOf(track);
  if (!meta) {
    const name = clean(track.album) || UNKNOWN_ALBUM;
    const id = `local:${name}\u0000${clean(track.artist)}`;
    return { id, name, art: undefined, hue: hueOf(id), year: null };
  }
  return {
    id: meta.key,
    name: clean(track.album) || UNKNOWN_ALBUM,
    art: clean(meta.api.artwork) || undefined,
    hue: hueOf(meta.key),
    year: null,
  };
}

/**
 * 曲目身上有没有「真」专辑名：桥接层给缺席值兜的 `UNKNOWN_ALBUM` 只用于单曲展示，
 * 不能进专辑聚合——把一堆无关曲目绑成一张「未知专辑」假卡，正是后端
 * `internal/store/library.go` 在 `ListCatalogAlbums` 里用 `album <> ''` 明确排除掉的形态。
 * 返回空串表示这首没有可用的专辑身份。
 */
export function realAlbumOf(track: Track | undefined | null): string {
  const name = clean(track?.album);
  return name && name !== UNKNOWN_ALBUM ? name : '';
}

/** 与波形同源的决定性：同一曲目刷新前后氛围色不变 */
export function hueOf(seed: string): number {
  return Math.floor(hash01(7, seedOf(seed)) * 360);
}

/* ==========================================================================
   5. 失败形态：「后端没起」vs「你搜太快了」
   ========================================================================== */

export type FailureKind =
  | 'offline'
  | 'rate-limited'
  | 'not-found'
  | 'bad-request'
  | 'unauthorized'
  | 'forbidden'
  | 'dependency'
  | 'unsupported'
  | 'proxy-config'
  | 'server'
  | 'unknown';

export interface FailureInfo {
  kind: FailureKind;
  /** 后端不可达（含 dev 代理空 body 500）——文案该指向「启动后端」而不是「没结果」 */
  offline: boolean;
  rateLimited: boolean;
  /** 服务端建议的等待毫秒；拿不到就是 null（见 parseRetryAfter 的缺口说明） */
  retryAfterMs: number | null;
  status: number;
  code: string;
  /** 后端原文，适合 tooltip */
  message: string;
  /** 收敛好的一句话，可直接上屏 */
  copy: string;
}

/** 后端按 `security.rateLimit.*PerMinute` 计分钟窗，拿不到 Retry-After 时按一分钟退避 */
export const RATE_LIMIT_BACKOFF_MS = 60_000;

/** code → 形态。键取自 `internal/server/response.go` 的 codeFor() 与 api.ts 自己造的两个码 */
const CODE_KIND: Record<string, FailureKind> = {
  unreachable: 'offline',
  proxy_unreachable: 'offline',
  rate_limited: 'rate-limited',
  not_found: 'not-found',
  bad_request: 'bad-request',
  bad_json: 'proxy-config',
  unauthenticated: 'unauthorized',
  forbidden: 'forbidden',
  dependency_unavailable: 'dependency',
  unsupported: 'unsupported',
  internal_error: 'server',
};

const COPY: Record<FailureKind, string> = {
  offline: '连不上音源服务，先确认后端已启动',
  'rate-limited': '请求太频繁，稍后再试',
  'not-found': '后端没有这条内容',
  'bad-request': '查询条件不完整',
  unauthorized: '需要登录后才能用这条能力',
  forbidden: '当前账号没有这个权限',
  dependency: '音源未启用或暂不可用',
  unsupported: '这个能力后端还没实现',
  'proxy-config': '响应不是合法 JSON，检查 dev 代理是否指向了前端自己',
  server: '后端处理失败',
  unknown: '请求失败',
};

/**
 * 把 `ApiError` 归成上屏可用的形态。判定顺序：不可达 → 限流 → code → 状态码兜底。
 * 不可达排第一是因为 `unreachable` 的 status 是 0；限流排在 code 之前是因为
 * 429 只有「太频繁」一种含义，别让 body 里缺 code 的 429 落到 server。
 */
export function classifyFailure(err: unknown): FailureInfo {
  const status = err instanceof ApiError ? err.status : 0;
  const code = err instanceof ApiError ? clean(err.code) : '';
  const message = err == null ? '' : describeApiError(err);
  const retryAfterMs = readRetryAfter(err);

  let kind: FailureKind | undefined;
  if (code === 'unreachable' || code === 'proxy_unreachable') kind = 'offline';
  else if (status === 429 || code === 'rate_limited') kind = 'rate-limited';
  else kind = CODE_KIND[code];

  if (!kind) {
    /* 非 ApiError 的抛错（React 渲染 bug 之类）不该被说成「后端没起」 */
    if (status === 0) kind = err instanceof ApiError ? 'offline' : 'unknown';
    else if (status >= 500) kind = 'server';
    else if (status === 401) kind = 'unauthorized';
    else if (status === 403) kind = 'forbidden';
    else if (status === 404) kind = 'not-found';
    else if (status === 400) kind = 'bad-request';
    else if (status === 503) kind = 'dependency';
    else if (status === 405 || status === 415 || status === 501) kind = 'unsupported';
    else kind = 'unknown';
  }

  let copy = COPY[kind];
  if (kind === 'rate-limited' && retryAfterMs != null) {
    copy = `${copy}（约 ${Math.max(1, Math.ceil(retryAfterMs / 1000))} 秒后）`;
  }
  return {
    kind,
    offline: kind === 'offline',
    rateLimited: kind === 'rate-limited',
    retryAfterMs,
    status,
    code,
    message: message || copy,
    copy,
  };
}

export function isRateLimited(err: unknown): boolean {
  return classifyFailure(err).rateLimited;
}

/** 与 api.ts 的 isUnreachable 配对：把「后端没起」单独拎出来，别和「没搜到」混成一类 */
export function isOfflineError(err: unknown): boolean {
  return classifyFailure(err).offline;
}

/**
 * `Retry-After` 的只读解析入口（支持 delta-seconds 与 HTTP-date 两种形态）。
 *
 * 实现已上移到 `lib/api.ts`：只有 `request()` 拿得到响应头，两处各留一份解析迟早会漂。
 * 原先记录的缺口也已补上——`ApiError.retryAfterMs` 现在由 `request()` 从 429 的响应头填，
 * 下面 `readRetryAfter` 读的就是它，所以 `classifyFailure().copy` 会带上服务端给的秒数，
 * `backoffMsOf()` 也不再一律按分钟窗兜底。头缺失时仍是 null，那时才用 `RATE_LIMIT_BACKOFF_MS`。
 */
export { parseRetryAfter, retryAfterFromHeaders, type HeaderLike } from './api';

/** 读 ApiError 上的 retry 信息（`request()` 从 429 响应头填）；手工造的错误也认这两个字段名 */
function readRetryAfter(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const bag = err as { retryAfterMs?: unknown; retryAfter?: unknown };
  for (const value of [bag.retryAfterMs, bag.retryAfter]) {
    if (value === undefined || value === null) continue;
    const n = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/**
 * 节流判定的取值口：限流时优先服务端的 Retry-After，拿不到就按分钟窗兜底；
 * 其它失败形态回 0（不该被当成「要等一分钟」）。
 */
export function backoffMsOf(err: unknown, fallback: number = RATE_LIMIT_BACKOFF_MS): number {
  const info = classifyFailure(err);
  if (!info.rateLimited) return 0;
  return info.retryAfterMs ?? Math.max(0, fallback);
}

/* ==========================================================================
   小工具
   ========================================================================== */

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
