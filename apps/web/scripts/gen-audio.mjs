/**
 * gen-audio.mjs —— 阶段 1：纯 Node 本地合成免版权器乐曲
 *   1) apps/web/src/assets/audio/tN.mp3     —— 44.1kHz/16bit/立体声 PCM 合成 → 96kbps CBR MP3
 *      注意：lamejs 在 ≤96kbps 时会按 lowpass 规则把容器采样率降到 32kHz（时长不变，
 *      帧头解析见 inspectMp3 的输出列），保留 44.1kHz 需要 ≥112kbps，会超 26MiB 预算。
 *   2) apps/web/src/data/envelopes/tN.ts    —— 构建期预计算的振幅包络 / 拍点 / 段落
 *   3) apps/web/src/data/envelopes/index.ts —— 汇总导出
 *
 * 约定
 *  - dur 与 lyrics[].t 的唯一真值是 src/data/music.ts：脚本用正则读回并断言，绝不复制副本；
 *  - 合成器是自带的极简软件合成器（正弦/三角/锯齿近似振荡器 + ADSR + 白噪声 + 一阶低通 +
 *    梳状混响 + 乒乓延迟 + 母带滤波扫动），不引第三方音频库，也不依赖 ffmpeg / lame CLI / python；
 *  - 段落动力学对齐该曲目 lyrics[] 时间戳：括号行是纯器乐段，其余是人声段（主旋律线代替人声），
 *    副歌能量明显高于主歌/前奏，段落交界处加/减声部、加花、噪声上升、滤波扫动；
 *  - 种子来自曲目 id 的 mulberry32 PRNG + 固定处理顺序 ⇒ 确定性：重跑必须字节级一致。
 *
 * 用法：node scripts/gen-audio.mjs [t1 t3 ...]     不带参数 = 全部 8 条
 *      GEN_AUDIO_KBPS=80 node scripts/gen-audio.mjs   覆盖码率（默认 96）
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import lame from '@breezystack/lamejs';

/* ================================================================ 常量 */

const SR = 44100; // 合成采样率
const FPS = 4; // 包络窗口率：4fps → 250ms
const KBPS = Number(process.env.GEN_AUDIO_KBPS || 96); // CBR 目标码率
const BLOCK = 1152; // MPEG1 Layer III 每帧 1152 采样
const TARGET_PEAK = 0.98; // 归一化峰值，留余量防削顶
const TAU = Math.PI * 2;
const SUB = 64; // 滤波器系数更新粒度（样本）

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..');
const MUSIC_TS = path.join(WEB, 'src', 'data', 'music.ts');
const AUDIO_DIR = path.join(WEB, 'src', 'assets', 'audio');
const ENV_DIR = path.join(WEB, 'src', 'data', 'envelopes');

/** 只用于告警：music.ts 改了 dur 时以 music.ts 为准，但要让人看见漂移 */
const DOC_DUR = { t1: 252, t2: 214, t3: 236, t4: 198, t5: 245, t6: 187, t7: 302, t8: 268 };

/* ================================================================ 确定性随机 */

function hash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

class Rand {
  constructor(seed) {
    this.a = (typeof seed === 'string' ? hash32(seed) : seed >>> 0) || 1;
  }
  u() {
    this.a = (this.a + 0x6d2b79f5) >>> 0;
    let t = this.a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  rr(a, b) { return a + (b - a) * this.u(); }
  ri(a, b) { return a + Math.floor(this.u() * (b - a + 1)); }
  pick(arr) { return arr[Math.min(arr.length - 1, Math.floor(this.u() * arr.length))]; }
  chance(p) { return this.u() < p; }
  /** 对称分布噪声，均值 0 */
  n() { return this.u() * 2 - 1; }
}

/* ================================================================ music.ts 解析 */

const isInstrumental = (text) => /^[（(]/.test(String(text).trim());

export function parseMusic(file) {
  let src;
  try {
    src = readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(`读不到 ${file}：${e.message}`);
  }
  const idMatches = [...src.matchAll(/^\s{2,}id:\s*'(t\d+)'/gm)];
  if (idMatches.length === 0) throw new Error('music.ts 没匹配到任何曲目 id，正则需要同步更新');

  const tracks = [];
  for (let i = 0; i < idMatches.length; i++) {
    const from = idMatches[i].index;
    const to = i + 1 < idMatches.length ? idMatches[i + 1].index : src.length;
    const body = src.slice(from, to);
    const id = idMatches[i][1];

    const dm = body.match(/\bdur:\s*(\d+)/);
    if (!dm) throw new Error(`${id}: 读不到 dur 字段`);

    const tm = body.match(/\btitle:\s*'([^']*)'/);
    const lm = body.match(/\blyrics:\s*\[([\s\S]*?)\n\s*\],/);
    if (!lm) throw new Error(`${id}: 读不到 lyrics 数组`);
    const lines = [...lm[1].matchAll(/L\(\s*([\d.]+)\s*,\s*'((?:[^']|\\')*)'\s*\)/g)].map((m) => ({
      t: Number(m[1]),
      text: m[2].replace(/\\'/g, "'"),
    }));
    if (lines.length === 0) throw new Error(`${id}: lyrics 里没解析到任何 L(t,'…') 行`);

    tracks.push({ id, dur: Number(dm[1]), title: tm ? tm[1] : id, lines });
  }
  validateTracks(tracks);
  return tracks;
}

function validateTracks(tracks) {
  if (tracks.length !== 8) throw new Error(`期望 8 条曲目，实际解析到 ${tracks.length} 条`);
  const seen = new Set();
  for (const t of tracks) {
    if (seen.has(t.id)) throw new Error(`${t.id}: 重复 id`);
    seen.add(t.id);
    if (!Number.isInteger(t.dur) || t.dur < 60) throw new Error(`${t.id}: dur=${t.dur} 不合理（需要 ≥60 的整数秒）`);
    if (t.lines[0].t !== 0) throw new Error(`${t.id}: 第一条歌词必须从 0s 开始，实际 ${t.lines[0].t}`);
    for (let i = 1; i < t.lines.length; i++) {
      if (!(t.lines[i].t > t.lines[i - 1].t)) {
        throw new Error(`${t.id}: 歌词时间戳第 ${i} 行未严格递增（${t.lines[i - 1].t} → ${t.lines[i].t}）`);
      }
    }
    if (t.lines[t.lines.length - 1].t >= t.dur) throw new Error(`${t.id}: 末条歌词 ${t.lines[t.lines.length - 1].t}s 超出 dur=${t.dur}s`);
    if (!isInstrumental(t.lines[0].text)) console.warn(`! ${t.id}: 第 0 行不是括号器乐行「${t.lines[0].text}」`);
    if (DOC_DUR[t.id] !== t.dur) console.warn(`! ${t.id}: music.ts dur=${t.dur} 与文档 ${DOC_DUR[t.id]} 不一致，以 music.ts 为准`);
  }
}

/* ================================================================ 风格设定 */

const NOTE_IDX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function midiOf(name) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`非法音名 ${name}`);
  return 12 * (Number(m[3]) + 1) + NOTE_IDX[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}
const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

const SCALES = {
  pentGong: [0, 2, 4, 7, 9], // 宫调式五声（大调五声）
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
};

/** 调内音级（可为负 / 超界）→ 相对主音半音数 */
function degSemi(scale, deg) {
  const n = scale.length;
  const oct = Math.floor(deg / n);
  return scale[((deg % n) + n) % n] + 12 * oct;
}

const STYLE = {
  // t1 国风氛围：古琴拨弦 + 弦乐垫 + 长音，72bpm，D 宫调式五声
  t1: {
    bpm: 72, root: 'D3', scale: 'pentGong', prog: [0, 3, 1, 4], stack: [0, 2, 3],
    pluck: 'guqin', arp: false, lead: 'xiao', pad: 0.55, bass: 'soft', drums: 'none', perc: 'bell',
    bed: { type: 'air', amp: 0.009 }, reverb: 0.32, delay: 0.13,
    energy: { intro: 0.28, verse: 0.6, chorus: 1.0, bridge: 0.5, outro: 0.22 },
    cutoff: { intro: 1400, verse: 4000, chorus: 8200, bridge: 2200, outro: 1200 },
    melRange: [8, 24], leadOct: 1,
  },
  // t2 雨夜钢琴：66bpm，A 小调
  t2: {
    bpm: 66, root: 'A2', scale: 'minor', prog: [0, 5, 2, 6], stack: [0, 2, 4],
    pluck: 'piano', arp: false, lead: 'soft', pad: 0.36, bass: 'soft', drums: 'none', perc: 'shaker',
    bed: { type: 'rain', amp: 0.03 }, reverb: 0.34, delay: 0.1,
    energy: { intro: 0.26, verse: 0.58, chorus: 1.0, bridge: 0.44, outro: 0.2 },
    cutoff: { intro: 2400, verse: 4400, chorus: 7600, bridge: 2400, outro: 1900 },
    melRange: [7, 21], leadOct: 1,
  },
  // t3 synthwave：108bpm，F# 小调，锯齿 bass + arpeggio + 鼓组
  t3: {
    bpm: 108, root: 'F#2', scale: 'minor', prog: [0, 5, 2, 6], stack: [0, 2, 4],
    pluck: null, arp: 'sixteenth', lead: 'saw', pad: 0.44, bass: 'saw', drums: 'synth', perc: 'none',
    bed: { type: 'air', amp: 0.006 }, reverb: 0.18, delay: 0.22,
    energy: { intro: 0.32, verse: 0.74, chorus: 1.0, bridge: 0.7, outro: 0.28 },
    cutoff: { intro: 800, verse: 3200, chorus: 9500, bridge: 2200, outro: 700 },
    melRange: [12, 26], leadOct: 2,
  },
  // t4 lo-fi radio：80bpm，C 大调七和弦，Rhodes + 黑胶噪声 + 轻鼓
  t4: {
    bpm: 80, root: 'C3', scale: 'major', prog: [0, 5, 3, 4], stack: [0, 2, 4, 6],
    pluck: 'rhodes', arp: false, lead: 'soft', pad: 0.3, bass: 'soft', drums: 'lofi', perc: 'none',
    bed: { type: 'vinyl', amp: 0.022 }, reverb: 0.26, delay: 0.14,
    energy: { intro: 0.3, verse: 0.64, chorus: 1.0, bridge: 0.54, outro: 0.26 },
    cutoff: { intro: 2000, verse: 4200, chorus: 7000, bridge: 2800, outro: 1700 },
    melRange: [9, 22], leadOct: 1,
  },
  // t5 民谣指弹：88bpm，G 大调，木吉他分解 + 手鼓
  t5: {
    bpm: 88, root: 'G2', scale: 'major', prog: [0, 4, 5, 3], stack: [0, 2, 4],
    pluck: 'guitar', arp: 'fingerpick', lead: 'soft', pad: 0.14, bass: 'soft', drums: 'none', perc: 'frame',
    bed: { type: 'air', amp: 0.005 }, reverb: 0.24, delay: 0.1,
    energy: { intro: 0.34, verse: 0.66, chorus: 1.0, bridge: 0.56, outro: 0.28 },
    cutoff: { intro: 2600, verse: 5000, chorus: 8200, bridge: 3200, outro: 2200 },
    melRange: [9, 22], leadOct: 1,
  },
  // t6 温暖原声：92bpm，D 大调，pad + pluck + 火车低频脉冲
  t6: {
    bpm: 92, root: 'D3', scale: 'major', prog: [0, 4, 5, 3], stack: [0, 2, 4],
    pluck: 'guitar', arp: 'eighth', lead: 'soft', pad: 0.48, bass: 'soft', drums: 'soft', perc: 'shaker',
    bed: { type: 'train', amp: 0.03 }, reverb: 0.28, delay: 0.12,
    energy: { intro: 0.32, verse: 0.64, chorus: 1.0, bridge: 0.56, outro: 0.26 },
    cutoff: { intro: 1700, verse: 4400, chorus: 8000, bridge: 2900, outro: 1500 },
    melRange: [9, 23], leadOct: 1,
  },
  // t7 ambient techno：100bpm，C 小调，sub pulse + 长 pad + 稀疏 hat
  t7: {
    bpm: 100, root: 'C2', scale: 'minor', prog: [0, 5, 2, 6], stack: [0, 2, 4],
    pluck: null, arp: false, lead: 'saw', pad: 0.6, bass: 'sub', drums: 'sparse', perc: 'hat',
    bed: { type: 'air', amp: 0.013 }, reverb: 0.38, delay: 0.24,
    energy: { intro: 0.34, verse: 0.66, chorus: 1.0, bridge: 0.72, outro: 0.24 },
    cutoff: { intro: 700, verse: 1900, chorus: 5400, bridge: 2400, outro: 600 },
    melRange: [12, 24], leadOct: 2,
  },
  // t8 低频脉冲氛围：90bpm，E 小调，sub sine pulse + 谐波 pad
  t8: {
    bpm: 90, root: 'E2', scale: 'minor', prog: [0, 5, 2, 6], stack: [0, 2, 4],
    pluck: null, arp: false, lead: 'soft', pad: 0.56, bass: 'sub', drums: 'none', perc: 'hat',
    bed: { type: 'air', amp: 0.011 }, reverb: 0.4, delay: 0.22,
    energy: { intro: 0.34, verse: 0.62, chorus: 1.0, bridge: 0.66, outro: 0.22 },
    cutoff: { intro: 560, verse: 1600, chorus: 4600, bridge: 2000, outro: 500 },
    melRange: [12, 22], leadOct: 2,
  },
};

for (const [id, s] of Object.entries(STYLE)) {
  s.rootMidi = midiOf(s.root);
  s.scaleArr = SCALES[s.scale];
  if (!s.scaleArr) throw new Error(`${id}: 未知音阶 ${s.scale}`);
  // 尾奏要"安静但存在"：不能掉到副歌的 1/10（播放器包络会像断流）。
  s.energy.outro = Math.max(s.energy.outro, s.energy.verse * 0.5);
  if (!Number.isFinite(s.pad) || s.pad <= 0) s.pad = 0.44;
  // pad 是唯一的持续声部，amp 系数过小会让只有 pad 的段落（前奏/尾奏）接近静音。
  s.padGain = 2.6;
}

const PLUCK_VOICES = {
  guqin: { harm: [1, 0.46, 0.24, 0.12, 0.06], tau: 1.9, atk: 0.006, lp0: 5200, lp1: 900, lptau: 0.85, inh: 0.35 },
  piano: { harm: [1, 0.52, 0.3, 0.17, 0.09, 0.05], tau: 2.8, atk: 0.003, lp0: 7200, lp1: 1700, lptau: 1.5, inh: 0.7 },
  rhodes: { harm: [1, 0.34, 0.13, 0.06], tau: 2.2, atk: 0.004, lp0: 4200, lp1: 700, lptau: 1.1, inh: 0.2 },
  guitar: { harm: [1, 0.56, 0.34, 0.2, 0.11], tau: 1.5, atk: 0.005, lp0: 4600, lp1: 620, lptau: 0.7, inh: 0.45 },
};

const DRUM_PATTERNS = {
  none: { kick: [], snare: [], hat: [], open: [] },
  soft: { kick: [0], snare: [], hat: [0, 1, 2, 3], open: [] },
  synth: { kick: [0, 2], snare: [1, 3], hat: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], open: [3.5] },
  lofi: { kick: [0, 2.5], snare: [1, 3], hat: [0, 0.5, 1, 1.5, 2, 2.5, 3], open: [] },
  sparse: { kick: [0], snare: [], hat: [0.5, 1.5, 2.5, 3.5], open: [2.5] },
};
const DRUM_LEVEL = { intro: 0, verse: 0.7, chorus: 1, bridge: 0.85, outro: 0.2 };

const RHYTHMS = {
  verse: [[1, 1, 0.5, 0.5, 1, 1], [1, 0.5, 0.5, 1, 1, 1], [1.5, 0.5, 1, 1, 1], [1, 1, 1, 0.5, 0.5, 1]],
  chorus: [[1, 1, 1, 1, 1, 1], [2, 1, 1, 1, 1], [1, 0.5, 0.5, 1, 2], [1, 1, 0.5, 0.5, 2]],
  bridge: [[2, 2], [1, 1, 2], [3, 1]],
};

/* ================================================================ 段落计划 */

/** 编排计划：[起始歌词行下标, label]。下标越界即报错，避免与 music.ts 悄悄漂移。 */
const SECTION_PLAN = {
  t1: [[0, 'intro'], [1, 'verse'], [5, 'verse'], [9, 'chorus'], [13, 'bridge'], [14, 'verse'], [18, 'chorus'], [22, 'outro']],
  t2: [[0, 'intro'], [1, 'verse'], [5, 'verse'], [7, 'chorus'], [9, 'outro']],
  t3: [[0, 'intro'], [1, 'verse'], [5, 'chorus'], [9, 'bridge'], [10, 'verse'], [12, 'chorus'], [14, 'outro']],
  t4: [[0, 'intro'], [1, 'verse'], [3, 'verse'], [5, 'chorus'], [7, 'outro']],
  t5: [[0, 'intro'], [1, 'verse'], [5, 'chorus'], [7, 'verse'], [9, 'chorus'], [11, 'outro']],
  t6: [[0, 'intro'], [1, 'verse'], [5, 'chorus'], [7, 'outro']],
  t7: [[0, 'intro'], [1, 'verse'], [3, 'chorus'], [5, 'verse'], [6, 'outro']],
  t8: [[0, 'intro'], [1, 'verse'], [3, 'chorus'], [5, 'outro']],
};

const LABELS = new Set(['intro', 'verse', 'chorus', 'bridge', 'outro']);

function buildSections(track, cfg) {
  const plan = SECTION_PLAN[track.id];
  if (!plan) throw new Error(`${track.id}: SECTION_PLAN 缺少该 id`);
  if (plan[0][1] !== 'intro' || plan[0][0] !== 0) throw new Error(`${track.id}: 计划必须以 0 号行的 intro 开头`);
  for (let i = 0; i < plan.length; i++) {
    const [idx, label] = plan[i];
    if (!LABELS.has(label)) throw new Error(`${track.id}: 非法 label ${label}`);
    if (i > 0 && idx <= plan[i - 1][0]) throw new Error(`${track.id}: 计划行下标必须严格递增`);
    if (idx >= track.lines.length) throw new Error(`${track.id}: 计划引用第 ${idx} 行，但歌词只有 ${track.lines.length} 行（music.ts 改过了？）`);
  }
  const last = plan[plan.length - 1];
  if (last[1] !== 'outro') throw new Error(`${track.id}: 计划最后一段必须是 outro`);
  if (!isInstrumental(track.lines[last[0]].text)) throw new Error(`${track.id}: outro 必须落在器乐行上，实际「${track.lines[last[0]].text}」`);

  const secs = plan.map(([idx, label]) => ({ t: track.lines[idx].t, idx, label }));
  for (let i = 0; i < secs.length; i++) secs[i].end = i + 1 < secs.length ? secs[i + 1].t : track.dur;

  // 歌词间距过大时长段落会让能量一条直线，自动切一段 bridge 出来（bar 对齐）
  const bar = (60 / cfg.bpm) * 4;
  const out = [];
  for (const s of secs) {
    const len = s.end - s.t;
    if (len > 64 && s.label !== 'intro' && s.label !== 'outro') {
      const cut = s.t + bar * Math.max(4, Math.floor(60 / bar));
      if (s.end - cut > 12) {
        out.push({ ...s, end: cut });
        out.push({ t: cut, end: s.end, idx: s.idx, label: 'bridge', auto: true });
        continue;
      }
    }
    out.push(s);
  }
  return out;
}

/* ================================================================ 事件生成 */

function buildEvents(track, sections, cfg) {
  const rnd = new Rand(`${track.id}|arr`);
  const beat = 60 / cfg.bpm;
  const bar = beat * 4;

  // 合成用的段落边界量化到小节（上报的 sections 仍用歌词时间）
  const qSecs = sections.map((s) => ({ label: s.label, t: Math.round(s.t / bar) * bar, idx: s.idx }));
  for (let i = 0; i < qSecs.length; i++) {
    qSecs[i].t = Math.max(qSecs[i - 1] ? qSecs[i - 1].t + bar : 0, qSecs[i].t);
    qSecs[i].end = i + 1 < qSecs.length ? qSecs[i + 1].t : track.dur;
    // 歌词行落在同一个小节里时，保证段落至少占一小节
    if (qSecs[i].end <= qSecs[i].t) qSecs[i].end = Math.min(track.dur, qSecs[i].t + bar);
  }
  const secAt = (t) => {
    for (let i = qSecs.length - 1; i >= 0; i--) if (t >= qSecs[i].t - 1e-9) return qSecs[i];
    return qSecs[0];
  };
  const events = [];
  const add = (e) => { if (e.t < track.dur && (e.amp ?? 1) > 0) events.push(e); };

  /* --- 歌词行（人声替代）：每个非括号行挂到它所属段落 --- */
  const lineJobs = [];
  sections.forEach((s, si) => {
    const lines = track.lines.filter((l, li) => li >= s.idx && li < (si + 1 < sections.length ? sections[si + 1].idx : track.lines.length) && !isInstrumental(l.text));
    if (lines.length) lineJobs.push({ sec: s, lines, si });
  });

  const nBars = Math.ceil(track.dur / bar);
  for (let B = 0; B < nBars; B++) {
    const t0 = B * bar;
    if (t0 >= track.dur) break;
    const sec = secAt(t0);
    const barInSec = Math.max(0, Math.round((t0 - sec.t) / bar));
    const energy = cfg.energy[sec.label];
    const root = cfg.prog[barInSec % cfg.prog.length];
    const chord = cfg.stack.map((o) => root + o);
    const f = (semi, oct = 0) => hz(cfg.rootMidi + degSemi(cfg.scaleArr, semi) + 12 * oct);
    const lastBar = t0 + bar >= sec.end - 1e-6 || B === nBars - 1;

    /* 和声垫：全曲的持续声部，幅度留底，否则"只有 pad"的段落（前奏/尾奏）会接近静音 */
    if (cfg.pad > 0) {
      const padAmp = Math.max(cfg.pad, 0.3) * cfg.padGain * energy;
      chord.forEach((cd, i) => {
        add({
          v: 'pad', t: t0, d: bar * 1.05, f: f(cd, 1),
          amp: padAmp * (i === 0 ? 0.17 : 0.13),
          pan: rnd.rr(-0.55, 0.55), cut: 700 + 2400 * energy, lfo: rnd.rr(0.05, 0.16),
        });
      });
    }

    /* 低音 */
    if (cfg.bass !== 'sub' && energy > 0.3) {
      const pats = { saw: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], soft: [0, 2, 3.5] };
      const pat = pats[cfg.bass] ?? pats.soft;
      for (const p of pat) {
        add({
          v: 'bass', t: t0 + p * beat, d: beat * (cfg.bass === 'saw' ? 0.44 : 0.62),
          f: f(root, -1), amp: (p === 0 ? 0.26 : 0.19) * energy, saw: cfg.bass === 'saw',
          pan: 0, cut: cfg.bass === 'saw' ? 300 + 700 * energy : 300,
        });
      }
    }
    /* sub 脉冲（ambient / 低频氛围） */
    if (cfg.bass === 'sub') {
      for (let p = 0; p < 4; p++) {
        const acc = p === 0 ? 1 : p === 2 ? 0.8 : 0.45;
        add({ v: 'sub', t: t0 + p * beat, d: beat * 0.72, f: f(root, -1), amp: 0.3 * energy * acc, pan: 0, cut: 150 + 60 * energy });
      }
    }

    /* 拨弦织体 */
    if (cfg.pluck && energy > 0.28) {
      if (cfg.arp) {
        const steps = cfg.arp === 'sixteenth' ? 16 : 8;
        const shape = cfg.arp === 'sixteenth' ? [0, 2, 1, 3, 0, 2, 3, 1] : [0, 2, 1, 2, 3, 2, 1, 2];
        const gate = (bar / steps) * (cfg.arp === 'sixteenth' ? 1.6 : 2.6);
        for (let k = 0; k < steps; k++) {
          if (cfg.arp === 'sixteenth' && sec.label === 'verse' && k % 2) continue; // 主歌减半，副歌铺满
          const cd = chord[shape[k % shape.length] % chord.length];
          add({
            v: 'pluck', style: cfg.pluck, t: t0 + (k * bar) / steps, d: gate, f: f(cd, cfg.arp === 'sixteenth' ? 2 : 2),
            amp: (cfg.arp === 'sixteenth' ? 0.075 : 0.1) * (0.55 + 0.45 * energy), pan: rnd.rr(-0.45, 0.45),
          });
        }
      } else {
        const hits = sec.label === 'intro' ? [0, 2] : [0, 1.5, 2, 3.5];
        for (const p of hits) {
          for (const cd of chord) {
            add({
              v: 'pluck', style: cfg.pluck, t: t0 + p * beat, d: bar * 0.7, f: f(cd, 1),
              amp: (p === 0 ? 0.11 : 0.07) * (0.4 + 0.6 * energy), pan: rnd.rr(-0.35, 0.35),
            });
          }
        }
      }
    }

    /* 鼓组进出 */
    const dl = DRUM_LEVEL[sec.label] * (cfg.drums === 'none' ? 0 : 1);
    if (dl > 0) {
      const patt = DRUM_PATTERNS[cfg.drums] ?? DRUM_PATTERNS.none;
      const swing = cfg.drums === 'lofi' ? beat * 0.035 : 0;
      for (const p of patt.kick) add({ v: 'kick', t: t0 + p * beat, d: 0.4, amp: 0.62 * dl, pan: 0 });
      for (const p of patt.snare) add({ v: 'snare', t: t0 + p * beat + swing, d: 0.3, amp: 0.34 * dl, pan: rnd.rr(-0.14, 0.14) });
      for (const p of patt.hat) add({ v: 'hat', t: t0 + p * beat + (p % 1 ? swing : 0), d: 0.12, amp: (p % 1 ? 0.06 : 0.1) * dl, pan: rnd.rr(-0.3, 0.3) });
      for (const p of patt.open) if (energy > 0.7) add({ v: 'hat', t: t0 + p * beat, d: 0.4, amp: 0.075 * dl, pan: 0.22, open: true });
    }

    /* 特色打击 */
    if (cfg.perc === 'bell' && sec.label === 'chorus') {
      add({ v: 'perc', kind: 'bell', t: t0, d: 1.8, f: f(root, 3), amp: 0.075 * energy, pan: 0.12 });
    }
    if (cfg.perc === 'frame' && sec.label !== 'intro') {
      add({ v: 'perc', kind: 'frame', t: t0, d: 0.34, f: 190, amp: 0.2 * energy, pan: -0.1 });
      if (sec.label === 'chorus') add({ v: 'perc', kind: 'frame', t: t0 + 2.75 * beat, d: 0.28, f: 240, amp: 0.15 * energy, pan: 0.16 });
      for (let p = 0.5; p < 4; p += 1) add({ v: 'perc', kind: 'shaker', t: t0 + p * beat, d: 0.1, amp: (p % 2 ? 0.045 : 0.035) * energy, pan: p % 2 ? 0.3 : -0.3 });
    }
    if (cfg.perc === 'shaker' && energy > 0.5) {
      for (let p = 0; p < 8; p++) add({ v: 'perc', kind: 'shaker', t: t0 + p * 0.5 * beat, d: 0.09, amp: (p % 2 ? 0.028 : 0.048) * energy, pan: p % 2 ? 0.32 : -0.32 });
    }
    if (cfg.perc === 'hat' && energy > 0.7 && cfg.drums === 'none') {
      for (let p = 1; p < 8; p += 2) add({ v: 'hat', t: t0 + p * 0.5 * beat, d: 0.16, amp: 0.055 * energy, pan: 0.25 });
    }

    /* 段落交界：上升噪声 + 鼓加花 + 尾端滤波扫动 */
    if (lastBar && t0 + bar < track.dur - 1) {
      const nxt = secAt(t0 + bar);
      const rising = ['chorus', 'bridge'].includes(nxt.label) && nxt.label !== sec.label;
      if (rising) {
        add({ v: 'swell', t: t0 + bar * 0.25, d: bar * 0.75, amp: 0.1, pan: 0 });
        if (cfg.drums !== 'none') for (let k = 0; k < 6; k++) add({ v: 'snare', t: t0 + bar - 0.75 * beat + k * beat * 0.125, d: 0.16, amp: 0.09 + k * 0.028, pan: rnd.rr(-0.3, 0.3) });
        if (cfg.perc === 'bell') add({ v: 'perc', kind: 'frame', t: t0 + 3.5 * beat, d: 0.2, f: 300, amp: 0.1, pan: 0 });
      }
    }
  }

  /* --- 主旋律线（替代人声），逐条歌词行 --- */
  for (const job of lineJobs) {
    const sec = job.sec;
    const q = qSecs.find((x) => x.idx === sec.idx) ?? qSecs[qSecs.length - 1];
    const energy = cfg.energy[sec.label];
    if (energy <= 0.3) continue;
    job.lines.forEach((line, k) => {
      const t0 = Math.max(q.t, line.t);
      const nextLine = job.lines[k + 1];
      const t1 = Math.min(q.end, nextLine ? nextLine.t : q.end);
      if (t1 - t0 < beat * 1.4) return;
      // 同 label 的动机种子一致 ⇒ 副歌回归时旋律真的回归
      const mRnd = new Rand(`${track.id}|${sec.label === 'chorus' ? 'hook' : sec.label + k}|${k}`);
      const notes = makePhrase({ rnd: mRnd, cfg, label: sec.label, t0, t1, beat, bar, energy, chordOfBar: (tt) => {
        const s = secAt(tt);
        const b = Math.max(0, Math.round((tt - s.t) / bar));
        return cfg.prog[b % cfg.prog.length];
      } });
      for (const nn of notes) {
        const base = cfg.rootMidi + degSemi(cfg.scaleArr, nn.deg) + 12 * cfg.leadOct;
        add({
          v: 'lead', style: cfg.lead, t: nn.t, d: nn.d, f: hz(base),
          amp: nn.a * (0.2 + 0.16 * energy), pan: 0, cut: 1500 + 5200 * energy,
          vibr: cfg.lead === 'saw' ? 0 : 5.2, vibDepth: cfg.lead === 'saw' ? 0 : 0.005 + 0.004 * energy,
          glide: nn.glide,
        });
        if (sec.label === 'chorus') {
          add({ v: 'lead', style: cfg.lead, t: nn.t, d: nn.d, f: hz(base + 12), amp: nn.a * 0.075, pan: 0.28, cut: 5200, vibr: 0, vibDepth: 0, glide: false });
          add({ v: 'lead', style: cfg.lead, t: nn.t, d: nn.d, f: hz(base - 12), amp: nn.a * 0.05, pan: -0.28, cut: 2200, vibr: 0, vibDepth: 0, glide: false });
        }
      }
    });
  }

  /* --- 器乐段（前奏/间奏/尾奏）的填空动机 --- */
  for (const q of qSecs) {
    if (q.label !== 'intro' && q.label !== 'bridge' && q.label !== 'outro') continue;
    const iRnd = new Rand(`${track.id}|fill|${q.label}|${q.t.toFixed(2)}`);
    const nb = Math.max(1, Math.round((q.end - q.t) / bar));
    const energy = cfg.energy[q.label];
    for (let b = 0; b < nb; b++) {
      const tt = q.t + b * bar + (iRnd.chance(0.6) ? beat * iRnd.ri(0, 3) : 0);
      const deg = iRnd.pick([0, 2, 4, 5, 7]);
      if (cfg.pluck) add({ v: 'pluck', style: cfg.pluck, t: tt, d: bar * 0.9, f: hz(cfg.rootMidi + degSemi(cfg.scaleArr, deg) + 24), amp: 0.11 * (0.4 + 0.6 * energy), pan: iRnd.rr(-0.5, 0.5) });
      else add({ v: 'pad', t: tt, d: bar * 1.5, f: hz(cfg.rootMidi + degSemi(cfg.scaleArr, deg) + 24), amp: 0.08 * energy, pan: iRnd.rr(-0.4, 0.4), cut: 1500 + 1800 * energy, lfo: 0.1 });
    }
  }

  /* --- 收尾长音 --- */
  const tail = track.dur - 6;
  const rootDeg = cfg.prog[0];
  for (const o of cfg.stack) {
    add({ v: 'pad', t: Math.max(0, tail), d: 6, f: hz(cfg.rootMidi + degSemi(cfg.scaleArr, rootDeg + o) + 12), amp: 0.075, pan: 0, cut: 1400, lfo: 0.07 });
  }
  add({ v: 'sub', t: Math.max(0, tail), d: 5, f: hz(cfg.rootMidi + degSemi(cfg.scaleArr, rootDeg) - 12), amp: 0.14, pan: 0, cut: 110 });

  events.sort((a, b) => a.t - b.t || a.v.localeCompare(b.v));
  return { events, qSecs, beat, bar };
}

function makePhrase({ rnd, cfg, label, t0, t1, beat, bar, energy, chordOfBar }) {
  const tmpl = rnd.pick(RHYTHMS[label] ?? RHYTHMS.verse);
  const notes = [];
  const span = t1 - t0;
  let pos = 0; // 以拍为单位
  let deg = label === 'chorus' ? rnd.pick([2, 4, 7]) : rnd.pick([2, 4, 5, 7]);
  const lo = cfg.melRange[0];
  const hi = cfg.melRange[1];
  let guard = 0;
  while (pos * beat < span - beat * 0.4 && notes.length < 16 && guard++ < 40) {
    let len = tmpl[notes.length % tmpl.length];
    if (pos + len > span / beat + 0.01) len = Math.max(0.5, span / beat - pos);
    if (len <= 0) break;
    const strong = Math.abs(pos % 2) < 1e-9;
    deg += rnd.pick([-2, -1, -1, 0, 1, 1, 2]);
    if (deg < lo) deg = lo + (lo - deg);
    if (deg > hi) deg = hi - (deg - hi);
    if (strong) {
      // 强拍吸附到当前和弦内音
      const root = chordOfBar(t0 + pos * beat);
      const tones = cfg.stack.map((o) => root + o);
      let best = deg, bd = 99;
      for (const tn of tones) {
        for (const oct of [-7, 0, 7]) {
          const cand = tn + oct;
          const d2 = Math.abs(cand - deg);
          if (d2 < bd) { bd = d2; best = cand; }
        }
      }
      deg = best;
    }
    const t = t0 + pos * beat;
    const d = Math.min(Math.max(beat * 0.16, len * beat * (strong ? 0.94 : 0.8)), t1 - t);
    notes.push({
      t,
      d,
      deg,
      a: (strong ? 1 : 0.84) * (0.86 + 0.14 * energy) * (notes.length === 0 ? 1.04 : 1),
      glide: rnd.chance(label === 'chorus' ? 0.1 : 0.2),
    });
    pos += len;
    void bar;
  }
  if (notes.length) {
    const ln = notes[notes.length - 1];
    if (rnd.chance(0.55)) ln.deg = chordOfBar(ln.t) + (cfg.stack[2] ?? 4);
    ln.d = Math.min(t1 - ln.t, ln.d * 1.5);
    ln.a *= 1.05;
  }
  return notes;
}

/* ================================================================ 音色渲染 */

const lpCoef = (fc) => Math.min(0.95, 1 - Math.exp((-TAU * Math.min(Math.max(fc, 20), SR * 0.45)) / SR));

function renderVoice(L, R, ev, n, rnd) {
  const i0 = Math.max(0, Math.floor(ev.t * SR));
  if (i0 >= n) return;
  const i1 = Math.min(n, Math.ceil((ev.t + ev.d) * SR));
  if (i1 <= i0) return;
  const pan = Math.max(-1, Math.min(1, ev.pan ?? 0));
  const gl = Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = Math.sin(((pan + 1) * Math.PI) / 4);
  const amp = ev.amp ?? 0.1;

  switch (ev.v) {
    /* ---- 拨弦：多谐波 + 每谐波更快衰减 + 落下的低通（古琴/钢琴/Rhodes/木吉他） ---- */
    case 'pluck': {
      const P = PLUCK_VOICES[ev.style] ?? PLUCK_VOICES.guitar;
      const tau = Math.max(0.08, Math.min(P.tau, ev.d * 0.95));
      const kDec = Math.exp(-1 / (tau * SR));
      const atk = P.atk;
      const nh = P.harm.length;
      const ph = new Float64Array(nh);
      const dec = new Float64Array(nh);
      const ampH = new Float64Array(nh);
      for (let h = 0; h < nh; h++) {
        ph[h] = rnd.rr(0, TAU);
        dec[h] = 1;
        ampH[h] = P.harm[h];
      }
      let y1 = 0, y2 = 0, a1 = lpCoef(P.lp0), a2 = lpCoef(P.lp0 * 0.6);
      const step = Math.min(SUB, i1 - i0);
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR;
        if ((i - i0) % SUB === 0) {
          const fc = P.lp1 + (P.lp0 - P.lp1) * Math.exp(-t / P.lptau);
          a1 = lpCoef(fc);
          a2 = lpCoef(fc * 0.6);
        }
        const a = t < atk ? t / atk : 1;
        let s = 0;
        for (let h = 0; h < nh; h++) {
          ph[h] += TAU * ev.f * (h + 1) * (1 + P.inh * 0.0008 * (h + 1) * (h + 1)) / SR;
          if (ph[h] > TAU) ph[h] -= TAU;
          s += ampH[h] * dec[h] * Math.sin(ph[h]);
          dec[h] *= h === 0 ? kDec : kDec * kDec * (1 - 0.04 * h);
        }
        y1 += a1 * (s - y1);
        y2 += a2 * (y1 - y2);
        const v = a * y2 * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      void step;
      break;
    }

    /* ---- 长音垫：双失谐振荡器 + 慢 LFO 驱动低通 ---- */
    case 'pad': {
      const atk = Math.min(1.1, ev.d * 0.35);
      const rel = Math.min(2.6, Math.max(0.4, ev.d * 0.8));
      let ph1 = rnd.rr(0, TAU), ph2 = rnd.rr(0, TAU);
      let y1 = 0, y2 = 0, a = lpCoef(ev.cut ?? 1200);
      const d1 = 1.006, d2 = 0.9955;
      const stop = Math.min(n, Math.ceil((ev.t + ev.d + rel) * SR));
      for (let i = i0; i < stop; i++) {
        const t = (i - i0) / SR;
        if (t >= ev.d + rel) break;
        let env = t < atk ? t / atk : t > ev.d ? 1 - (t - ev.d) / rel : 1;
        if (env < 0) env = 0;
        env = env * env * (3 - 2 * env);
        if ((i - i0) % SUB === 0) {
          const lfo = 0.72 + 0.28 * Math.sin(TAU * (ev.lfo ?? 0.1) * t + 1.1);
          a = lpCoef((ev.cut ?? 1200) * lfo);
        }
        ph1 += TAU * ev.f * d1 / SR;
        ph2 += TAU * ev.f * d2 / SR;
        if (ph1 > TAU) { ph1 -= TAU; ph2 -= TAU; }
        const s = 0.5 * (Math.sin(ph1) + 0.3 * Math.sin(2 * ph1)) + 0.5 * (Math.sin(ph2) + 0.3 * Math.sin(2 * ph2));
        y1 += a * (s - y1);
        y2 += a * (y1 - y2);
        const v = env * y2 * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }

    /* ---- 主奏（人声替代）：三角/锯齿近似 + 颤音 + 起音滑音 ---- */
    case 'lead': {
      const atk = 0.05;
      const rel = 0.18;
      const saw = ev.style === 'saw';
      let ph = rnd.rr(0, TAU), ph2 = rnd.rr(0, TAU);
      let y1 = 0, y2 = 0, a = lpCoef(ev.cut ?? 4000);
      const stop = Math.min(n, Math.ceil((ev.t + ev.d + rel) * SR));
      for (let i = i0; i < stop; i++) {
        const t = (i - i0) / SR;
        if (t >= ev.d + rel) break;
        let env = t < atk ? t / atk : t > ev.d ? 1 - (t - ev.d) / rel : 1;
        if (env < 0) env = 0;
        env = Math.pow(env, 0.75);
        const vib = 1 + (ev.vibDepth ?? 0) * Math.sin(TAU * (ev.vibr ?? 5) * Math.max(0, t - 0.1));
        const fr = ev.f * vib * (ev.glide ? 1 + 0.018 * Math.exp(-t / 0.07) : 1);
        ph += TAU * fr / SR;
        if (ph > TAU) ph -= TAU;
        ph2 += TAU * fr * 1.004 / SR;
        if (ph2 > TAU) ph2 -= TAU;
        if ((i - i0) % SUB === 0) a = lpCoef(ev.cut ?? 4000);
        const s = saw
          ? Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.33 * Math.sin(3 * ph) + 0.22 * Math.sin(4 * ph)
          : Math.sin(ph) + 0.2 * Math.sin(ph2) + 0.16 * Math.sin(2 * ph) + 0.06 * Math.sin(3 * ph);
        y1 += a * (s - y1);
        y2 += a * (y1 - y2);
        const v = env * y2 * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }

    /* ---- 低音 ---- */
    case 'bass': {
      const atk = 0.006;
      const rel = 0.06;
      let ph = rnd.rr(0, TAU);
      let y1 = 0, a = lpCoef(ev.cut ?? 320);
      const stop = Math.min(n, Math.ceil((ev.t + ev.d + rel) * SR));
      for (let i = i0; i < stop; i++) {
        const t = (i - i0) / SR;
        if (t >= ev.d + rel) break;
        let env = t < atk ? t / atk : t > ev.d ? 1 - (t - ev.d) / rel : 1;
        if (env < 0) env = 0;
        ph += TAU * ev.f / SR;
        if (ph > TAU) ph -= TAU;
        if ((i - i0) % SUB === 0) a = lpCoef(ev.cut ?? 320);
        const s = ev.saw
          ? Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.33 * Math.sin(3 * ph)
          : Math.sin(ph) + 0.2 * Math.sin(2 * ph);
        y1 += a * (s - y1);
        const v = env * y1 * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }

    /* ---- 次低频脉冲 ---- */
    case 'sub': {
      let ph = 0;
      let y1 = 0, a = lpCoef(ev.cut ?? 150);
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR;
        if (t > ev.d) break;
        const env = (t < 0.012 ? t / 0.012 : 1) * Math.pow(Math.max(0, 1 - t / ev.d), 2.2);
        ph += TAU * ev.f * (1 + 0.3 * Math.exp(-t / 0.05)) / SR;
        if ((i - i0) % SUB === 0) a = lpCoef(ev.cut ?? 150);
        y1 += a * (Math.sin(ph) - y1);
        const v = env * y1 * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }

    /* ---- 鼓 ---- */
    case 'kick': {
      let ph = 0;
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR;
        if (t > ev.d) break;
        const env = Math.pow(Math.max(0, 1 - t / ev.d), 2.8);
        ph += TAU * (42 + 96 * Math.exp(-t / 0.026)) / SR;
        if (ph > TAU) ph -= TAU;
        const click = t < 0.005 ? ((0.005 - t) / 0.005) * 0.3 : 0;
        const v = (env * Math.sin(ph) + click * rnd.n()) * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }
    case 'snare': {
      let bp = 0, lp = 0, y1 = 0, y2 = 0;
      const aBp = lpCoef(2400);
      const aLp = lpCoef(800);
      const aLp2 = lpCoef(210);
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR;
        if (t > ev.d) break;
        const env = Math.pow(Math.max(0, 1 - t / ev.d), 2.4);
        const x = rnd.n();
        y1 += aBp * (x - y1);
        y2 += aLp * (y1 - y2);
        bp = y1 - y2;
        lp += aLp2 * (x - lp);
        const v = (bp * 0.85 + Math.sin(TAU * 184 * t) * Math.exp(-t / 0.05) * 0.35 + lp * 0.2) * env * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }
    case 'hat': {
      const dur = ev.open ? 0.42 : 0.07;
      let y1 = 0, y2 = 0;
      const a1 = lpCoef(9000);
      const a2 = lpCoef(6200);
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR;
        if (t > dur) break;
        const env = Math.pow(Math.max(0, 1 - t / dur), ev.open ? 1.7 : 2.8);
        const x = rnd.n();
        y1 += a1 * (x - y1);
        y2 += a2 * (y1 - y2);
        const v = (y1 - y2) * env * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }
    case 'perc': {
      if (ev.kind === 'bell') {
        const mults = [1, 2.76, 5.4];
        const ph = [0, 0, 0];
        const taus = [0.8, 0.5, 0.3];
        for (let i = i0; i < i1; i++) {
          const t = (i - i0) / SR;
          if (t > ev.d) break;
          let s = 0;
          for (let h = 0; h < 3; h++) {
            ph[h] += TAU * ev.f * mults[h] / SR;
            if (ph[h] > TAU) ph[h] -= TAU;
            s += Math.exp(-t / taus[h]) * Math.sin(ph[h]) / (h + 1.7);
          }
          const v = (t < 0.004 ? t / 0.004 : 1) * s * amp;
          L[i] += v * gl;
          R[i] += v * gr;
        }
      } else if (ev.kind === 'frame') {
        let y1 = 0, y2 = 0;
        const a1 = lpCoef(560);
        const a2 = lpCoef(300);
        for (let i = i0; i < i1; i++) {
          const t = (i - i0) / SR;
          const dd = ev.d * 1.5;
          if (t > dd) break;
          const env = Math.pow(Math.max(0, 1 - t / dd), 2.4);
          const x = rnd.n();
          y1 += a1 * (x - y1);
          y2 += a2 * (y1 - y2);
          const v = ((y1 - y2) * 0.8 + Math.sin(TAU * (ev.f ?? 200) * t) * Math.exp(-t / 0.07) * 0.6) * env * amp;
          L[i] += v * gl;
          R[i] += v * gr;
        }
      } else {
        let y1 = 0, y2 = 0;
        const a1 = lpCoef(8200);
        const a2 = lpCoef(5600);
        for (let i = i0; i < i1; i++) {
          const t = (i - i0) / SR;
          if (t > ev.d) break;
          const env = Math.pow(Math.max(0, 1 - t / ev.d), 3);
          const x = rnd.n();
          y1 += a1 * (x - y1);
          y2 += a2 * (y1 - y2);
          const v = (y1 - y2) * env * amp;
          L[i] += v * gl;
          R[i] += v * gr;
        }
      }
      break;
    }

    /* ---- 段落交界的噪声上升 ---- */
    case 'swell': {
      let y1 = 0, y2 = 0;
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR;
        if (t > ev.d) break;
        const p = t / ev.d;
        if ((i - i0) % SUB === 0) {
          var c1 = lpCoef(500 + 8000 * p * p);
          var c2 = lpCoef(1200 + 7000 * p);
        }
        y1 += c1 * (rnd.n() - y1);
        y2 += c2 * (y1 - y2);
        const v = (y1 - y2 * 0.35) * p * p * amp;
        L[i] += v * gl;
        R[i] += v * gr;
      }
      break;
    }

    default:
      throw new Error(`${ev.v}: 未实现的音源`);
  }
}

/* ================================================================ 噪声床 */

function renderBed(L, R, n, track, sections, cfg, beat) {
  const bed = cfg.bed;
  if (!bed || bed.amp <= 0) return;
  const rnd = new Rand(`${track.id}|bed`);
  const secAt = (t) => {
    for (let i = sections.length - 1; i >= 0; i--) if (t >= sections[i].t - 1e-9) return sections[i];
    return sections[0];
  };
  const gainAt = (t) => {
    const e = cfg.energy[secAt(t).label];
    switch (bed.type) {
      case 'rain': return bed.amp * (1.2 - 0.5 * e);
      case 'vinyl': return bed.amp * (1.05 - 0.3 * e);
      case 'train': return bed.amp * (0.7 + 0.5 * e);
      default: return bed.amp * (0.55 + 0.65 * e);
    }
  };
  const aRain = lpCoef(2400);
  const aVin = lpCoef(330);
  const aHiss = lpCoef(5200);
  const aTrain1 = lpCoef(95);
  const aTrain2 = lpCoef(160);
  const aAir = lpCoef(1200);
  let lpA = 0, lpB = 0, lpC = 0, lpD = 0;
  let crackle = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const g = gainAt(t);
    const x = rnd.n();
    const y = rnd.n();
    let vl = 0, vr = 0;
    switch (bed.type) {
      case 'rain': {
        lpA += aRain * (x - lpA);
        lpB += aRain * (y - lpB);
        vl = (x - lpA) * 0.8;
        vr = (y - lpB) * 0.8;
        if (rnd.chance(1 / 6200)) {
          const f0 = rnd.rr(1500, 4200);
          const amp = rnd.rr(0.05, 0.14);
          const len = Math.min(400, n - i);
          for (let k = 0; k < len; k++) {
            const tt = k / SR;
            const d = Math.exp(-tt / 0.018) * amp;
            L[i + k] += Math.sin(TAU * f0 * tt) * d;
            R[i + k] += Math.sin(TAU * f0 * 1.02 * tt + 1) * d * 0.8;
          }
        }
        break;
      }
      case 'vinyl': {
        lpC += aVin * (y - lpC);
        lpA += aHiss * (x - lpA);
        const wob = 0.86 + 0.14 * Math.sin(TAU * 0.42 * t + 0.7);
        vl = ((x - lpA) * 0.55 + lpC * 0.4) * wob;
        vr = ((y - lpA) * 0.5 + lpC * 0.42) * wob;
        if (i > 0) {
          crackle -= 1 / SR;
          if (crackle <= 0 && rnd.chance(0.3)) {
            crackle = rnd.rr(0.02, 0.3);
            const a = rnd.rr(0.02, 0.1);
            const len = Math.min(70, n - i);
            for (let k = 0; k < len; k++) {
              const tt = k / SR;
              const d = Math.exp(-tt / 0.0035) * a;
              L[i + k] += rnd.n() * d;
              R[i + k] += rnd.n() * d;
            }
          }
        }
        break;
      }
      case 'train': {
        lpA += aTrain1 * (x - lpA);
        lpB += aTrain1 * (y - lpB);
        lpC += aTrain2 * (x - lpC);
        const ph01 = (t / (beat * 0.5)) % 1;
        const clack = Math.exp(-ph01 / 0.1) + Math.exp(-(((ph01 + 0.5) % 1)) / 0.13) * 0.5;
        vl = (lpA * 1.7 + lpC * 0.5) * (0.5 + 0.5 * clack);
        vr = (lpB * 1.6 + lpC * 0.4) * (0.55 + 0.45 * clack);
        break;
      }
      default: {
        const lfo = 0.7 + 0.3 * Math.sin(TAU * 0.06 * t);
        lpA += aAir * (x - lpA);
        lpB += aAir * (y - lpB);
        vl = lpA * lfo;
        vr = lpB * lfo * 0.96;
        break;
      }
    }
    L[i] += vl * g;
    R[i] += vr * g;
  }
}

/* ================================================================ 母带处理 */

function applyMasterLP(L, R, n, sections, cfg, bar) {
  const pts = [];
  for (const s of sections) {
    const target = cfg.cutoff[s.label];
    pts.push([s.t, target * 0.4]);
    pts.push([Math.min(s.t + bar * 1.5, s.end - 0.05), target]);
  }
  pts.push([n / SR, cfg.cutoff[sections[sections.length - 1].label]]);
  pts.sort((a, b) => a[0] - b[0]);
  let y1L = 0, y1R = 0, y2L = 0, y2R = 0;
  let a1 = lpCoef(pts[0][1]);
  let a2 = lpCoef(pts[0][1] * 0.8);
  let k = 0;
  const win = 64;
  for (let i = 0; i < n; i += win) {
    const t = i / SR;
    while (k + 2 < pts.length && pts[k + 1][0] <= t) k++;
    const pa = pts[k];
    const pb = pts[k + 1];
    const u = Math.min(1, Math.max(0, (t - pa[0]) / Math.max(1e-6, pb[0] - pa[0])));
    const cut = Math.exp(Math.log(Math.max(60, pa[1])) * (1 - u) + Math.log(Math.max(60, pb[1])) * u);
    a1 = lpCoef(cut);
    a2 = lpCoef(cut * 0.8);
    const end = Math.min(n, i + win);
    for (let j = i; j < end; j++) {
      y1L += a1 * (L[j] - y1L);
      y2L += a2 * (y1L - y2L);
      y1R += a1 * (R[j] - y1R);
      y2R += a2 * (y1R - y2R);
      L[j] = y2L;
      R[j] = y2R;
    }
  }
}

function applySpace(L, R, n, cfg, beat) {
  if (cfg.reverb > 0) {
    const times = [0.0573, 0.1129, 0.1731, 0.2453];
    const fbs = [0.78, 0.72, 0.68, 0.62];
    const damp = lpCoef(5200);
    for (let c = 0; c < times.length; c++) {
      const dt = Math.round(times[c] * SR);
      const dL = new Float32Array(dt);
      const dR = new Float32Array(dt);
      const fb = fbs[c];
      const wet = cfg.reverb * (0.34 - c * 0.06);
      let ip = 0, lpL = 0, lpR = 0;
      for (let i = 0; i < n; i++) {
        const sl = L[i];
        const sr = R[i];
        lpL += damp * (dL[ip] - lpL);
        lpR += damp * (dR[ip] - lpR);
        const ol = sl + lpL * fb;
        const or = sr + lpR * fb;
        dL[ip] = ol;
        dR[ip] = or;
        L[i] = sl + (ol - sl) * wet;
        R[i] = sr + (or - sr) * wet;
        if (++ip >= dt) ip = 0;
      }
    }
  }
  if (cfg.delay > 0) {
    const dt = Math.max(1, Math.round(beat * 0.75 * SR));
    const bL = new Float32Array(dt);
    const bR = new Float32Array(dt);
    const damp = lpCoef(3400);
    const fb = 0.42;
    const wet = cfg.delay;
    let ip = 0, lL = 0, lR = 0;
    for (let i = 0; i < n; i++) {
      const tL = bL[ip];
      const tR = bR[ip];
      lL += damp * (tL - lL);
      lR += damp * (tR - lR);
      bL[ip] = R[i] + lL * fb;
      bR[ip] = L[i] + lR * fb;
      L[i] += tL * wet * 0.6;
      R[i] += tR * wet * 0.6;
      if (++ip >= dt) ip = 0;
    }
  }
}

function normalize(L, R, n) {
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = L[i] < 0 ? -L[i] : L[i];
    if (a > max) max = a;
    const b = R[i] < 0 ? -R[i] : R[i];
    if (b > max) max = b;
  }
  if (!(max > 0)) throw new Error('渲染结果为静音');
  const g = TARGET_PEAK / max;
  for (let i = 0; i < n; i++) {
    let x = L[i] * g;
    let y = R[i] * g;
    x = x > 1 ? 1 : x < -1 ? -1 : x / (1 + 0.2 * Math.abs(x));
    y = y > 1 ? 1 : y < -1 ? -1 : y / (1 + 0.2 * Math.abs(y));
    L[i] = x;
    R[i] = y;
  }
  return max;
}

/* ================================================================ 包络 */

function buildPeaks(L, R, n, windows) {
  const w = Math.floor(n / windows);
  if (w * windows !== n) throw new Error(`窗口无法整除：n=${n}, windows=${windows}`);
  const raw = new Float64Array(windows);
  let max = 0;
  for (let k = 0; k < windows; k++) {
    let m = 0;
    for (let i = k * w, e = i + w; i < e; i++) {
      const a = L[i] < 0 ? -L[i] : L[i];
      if (a > m) m = a;
      const b = R[i] < 0 ? -R[i] : R[i];
      if (b > m) m = b;
    }
    raw[k] = m;
    if (m > max) max = m;
  }
  if (!(max > 0)) throw new Error('peaks 全零');
  const peaks = new Array(windows);
  for (let k = 0; k < windows; k++) peaks[k] = Math.round((raw[k] / max) * 1000) / 1000;
  return peaks;
}

const r3 = (x) => Math.round(x * 1000) / 1000;

function buildEnvelope(track, sections, peaks, cfg) {
  const dur = track.dur;
  const wins = Math.round(dur * FPS);
  const secOut = sections.map((s, i) => {
    const a = Math.floor(s.t * FPS);
    const b = i + 1 < sections.length ? Math.floor(sections[i + 1].t * FPS) : wins;
    let sum = 0, c = 0;
    for (let k = a; k < b; k++) { sum += peaks[k]; c++; }
    return { t: r3(s.t), label: s.label, energy: c ? r3(sum / c) : 0 };
  });
  const beat = 60 / cfg.bpm;
  const beats = [];
  for (let i = 0; ; i++) {
    const t = r3(i * beat);
    if (!(t < dur)) break;
    if (beats.length === 0 || t > beats[beats.length - 1]) beats.push(t);
  }
  return { id: track.id, dur, fps: FPS, peaks, beats, bpm: cfg.bpm, sections: secOut };
}

function assertEnvelope(env, peaks) {
  const { id, dur, fps, beats } = env;
  const expect = Math.round(dur * fps);
  if (peaks.length !== expect) throw new Error(`${id}: peaks.length=${peaks.length} ≠ round(dur*fps)=${expect}`);
  let mx = -1;
  for (const v of peaks) {
    if (!(v >= 0 && v <= 1)) throw new Error(`${id}: peaks 越界值 ${v}`);
    if (v > mx) mx = v;
  }
  if (mx !== 1) throw new Error(`${id}: peaks 归一化后 max=${mx} ≠ 1`);
  if (!beats.length) throw new Error(`${id}: beats 为空`);
  if (beats[0] !== 0) throw new Error(`${id}: beats[0]=${beats[0]} ≠ 0`);
  for (let i = 1; i < beats.length; i++) if (!(beats[i] > beats[i - 1])) throw new Error(`${id}: beats 第 ${i} 项非严格递增`);
  if (beats[beats.length - 1] >= dur) throw new Error(`${id}: beats 末项 ${beats[beats.length - 1]} ≥ dur=${dur}`);
  if (env.sections[0].label !== 'intro') throw new Error(`${id}: sections[0] 不是 intro`);
  if (!env.sections.some((s) => s.label === 'chorus')) throw new Error(`${id}: 没有副歌段`);
  for (let i = 1; i < env.sections.length; i++) {
    if (!(env.sections[i].t > env.sections[i - 1].t)) throw new Error(`${id}: sections 时间未递增`);
  }
  for (const s of env.sections) if (s.t < 0 || s.t >= dur) throw new Error(`${id}: section.t=${s.t} 越界`);
}

/* ================================================================ MP3 */

const BR_MPEG1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR_MPEG2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATE_ROWS = [[44100, 48000, 32000], [22050, 24000, 16000], [11025, 12000, 8000]];

function encodeMp3(L, R, n) {
  const enc = new lame.Mp3Encoder(2, SR, KBPS);
  const chunks = [];
  const bL = new Int16Array(BLOCK);
  const bR = new Int16Array(BLOCK);
  const frames = Math.ceil(n / BLOCK);
  for (let f = 0; f < frames; f++) {
    const s0 = f * BLOCK;
    const len = Math.min(BLOCK, n - s0);
    for (let k = 0; k < len; k++) {
      bL[k] = clamp16(L[s0 + k]);
      bR[k] = clamp16(R[s0 + k]);
    }
    for (let k = len; k < BLOCK; k++) { bL[k] = 0; bR[k] = 0; }
    const buf = enc.encodeBuffer(bL, bR);
    if (buf.length) chunks.push(Buffer.from(buf));
  }
  const tail = enc.flush();
  if (tail.length) chunks.push(Buffer.from(tail));
  return Buffer.concat(chunks);
}
const clamp16 = (x) => Math.max(-32767, Math.min(32767, Math.round(x * 32767)));

/** 逐帧解析头部（不依赖外部二进制）：返回帧数、真实时长、容器参数、Xing/Info 情况 */
function inspectMp3(buf) {
  let p = 0;
  let frames = 0;
  let first = null;
  let xing = null;
  let rateSeen = 0;
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff || (buf[p + 1] & 0xe0) !== 0xe0) { p++; continue; }
    const b1 = buf[p + 1];
    const b2 = buf[p + 2];
    const b3 = buf[p + 3];
    const verBits = (b1 >> 3) & 3; // 3=MPEG1 2=MPEG2 0=MPEG2.5
    const layer = (b1 >> 1) & 3; // 1=Layer III
    const brIdx = (b2 >> 4) & 15;
    const srIdx = (b2 >> 2) & 3;
    const pad = (b2 >> 1) & 1;
    if (layer !== 1 || srIdx === 3 || brIdx === 0 || brIdx === 15) { p++; continue; }
    const row = verBits === 3 ? 0 : verBits === 2 ? 1 : 2;
    const rate = RATE_ROWS[row][srIdx];
    const bitrate = (verBits === 3 ? BR_MPEG1 : BR_MPEG2)[brIdx] * 1000;
    const spf = verBits === 3 ? 1152 : 576;
    const flen = Math.floor((spf / 8) * (bitrate / rate)) + pad;
    if (flen < 24 || p + flen > buf.length) { p++; continue; }
    if (!first) {
      first = { verBits, brIdx, srIdx, rate, bitrate, spf, flen, mode: (b3 >> 6) & 3, crc: !(b1 & 1) };
      const ascii = buf.slice(p, Math.min(buf.length, p + 128)).toString('latin1');
      const m = /(Xing|Info|LAME|VBRR).{0,3}/.exec(ascii);
      if (m) xing = { tag: m[1].trim(), at: p + m.index };
    } else if (rate !== first.rate) {
      rateSeen = rate;
    }
    frames++;
    p += flen;
  }
  if (!first) throw new Error('mp3 里没解析到任何 MPEG Layer III 帧头');
  return { frames, first, xing, bytes: buf.length, tail: p, seconds: (frames * first.spf) / first.rate, oddRate: rateSeen };
}

/* ================================================================ 生成 TS 模块 */

function fmtNums(nums, perLine) {
  const lines = [];
  for (let i = 0; i < nums.length; i += perLine) {
    const part = nums.slice(i, i + perLine).map((v) => (Number.isInteger(v) && perLine > 20 ? String(v) : v.toFixed(3))).join(', ');
    lines.push('  ' + part);
  }
  return lines.join(',\n');
}

function emitEnvelopeTS(env) {
  const secs = env.sections.map((s) => `    { t: ${s.t.toFixed(3)}, label: '${s.label}', energy: ${s.energy.toFixed(3)} },`).join('\n');
  const body = `// 由 scripts/gen-audio.mjs 自动生成，请勿手改：数值来自本曲目合成出来的 PCM。
import type { TrackEnvelope } from './types';

const envelope: TrackEnvelope = {
  id: '${env.id}',
  dur: ${env.dur},
  fps: ${env.fps},
  peaks: [
${fmtNums(env.peaks, 14)}
  ],
  beats: [
${fmtNums(env.beats, 14)}
  ],
  bpm: ${env.bpm},
  sections: [
${secs}
  ],
};

export default envelope;
`;
  writeFileSync(path.join(ENV_DIR, `${env.id}.ts`), body, 'utf8');
}

/** 包络类型契约（与阶段 2 的 lib/audioAssets.ts 结构等价）。生成器自己写，保证从零可重建。 */
function emitTypes() {
  const body = `/**
 * 构建期预计算的振幅包络契约（数值由 scripts/gen-audio.mjs 从合成 PCM 里量出来）。
 * 改字段要同步改生成器；阶段 2 的 src/lib/audioAssets.ts 有一份结构等价的声明。
 */

export type SectionLabel = 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro';

export interface TrackEnvelopeSection {
  /** 段落起点（秒），对齐 data/music.ts 的歌词行时间戳 */
  t: number;
  label: SectionLabel;
  /** 该段 peaks 的平均值，0..1 */
  energy: number;
}

export interface TrackEnvelope {
  /** 曲目 id，如 't1' */
  id: string;
  /** 曲目秒数，与 data/music.ts 的 dur 一致 */
  dur: number;
  /** 包络采样率（Hz），固定 4 ⇒ 每 250ms 一个 peak */
  fps: number;
  /** length === Math.round(dur * fps)，0..1，整曲归一化到 max === 1 */
  peaks: number[];
  /** 每一拍的绝对秒数，严格升序，全部落在 [0, dur) */
  beats: number[];
  bpm: number;
  sections: TrackEnvelopeSection[];
}
`;
  writeFileSync(path.join(ENV_DIR, 'types.ts'), body, 'utf8');
}

function emitIndex() {
  const ids = readdirSync(ENV_DIR)
    .filter((f) => /^t\d\.ts$/.test(f))
    .map((f) => f.replace(/\.ts$/, ''))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  if (ids.length !== 8) console.warn(`! envelopes 目录里只有 ${ids.length} 条曲目，index 将只包含这些`);
  const body = `// 由 scripts/gen-audio.mjs 自动生成，请勿手改。
import type { TrackEnvelope } from './types';

${ids.map((id) => `import ${id} from './${id}';`).join('\n')}

export type { TrackEnvelope };

/** id → 构建期预计算的振幅包络 */
export const ENVELOPES: Record<string, TrackEnvelope> = {
${ids.map((id) => `  ${id},`).join('\n')}
};

export function envelopeOf(id: string): TrackEnvelope | undefined {
  return ENVELOPES[id];
}
`;
  writeFileSync(path.join(ENV_DIR, 'index.ts'), body, 'utf8');
  return ids;
}

/* ================================================================ 主流程 */

/** 渲染一条曲目的最终 PCM（已归一化）+ 包络所需数据。不写盘，便于复用与自检。 */
export function renderTrackPcm(track) {
  const cfg = STYLE[track.id];
  if (!cfg) throw new Error(`${track.id}: STYLE 缺少该 id`);
  const sections = buildSections(track, cfg);
  const n = track.dur * SR;
  const L = new Float32Array(n);
  const R = new Float32Array(n);

  const built = buildEvents(track, sections, cfg);
  const t0 = Date.now();
  const rnd = new Rand(`${track.id}|voice`);
  for (const ev of built.events) renderVoice(L, R, ev, n, rnd);
  const synthMs = Date.now() - t0;

  renderBed(L, R, n, track, sections, cfg, built.beat);
  applyMasterLP(L, R, n, sections, cfg, built.bar);
  applySpace(L, R, n, cfg, built.beat);
  normalize(L, R, n);

  const windows = Math.round(track.dur * FPS);
  const peaks = buildPeaks(L, R, n, windows);
  if (process.env.GEN_DEBUG) {
    console.log(`  [dbg ${track.id}] secPeaks:`, sections.map((s) => {
      const a = Math.floor(s.t * FPS);
      const b = Math.min(peaks.length, Math.ceil(s.end * FPS));
      const sl = peaks.slice(a, b);
      return `${s.label}@${s.t.toFixed(1)}=${(sl.reduce((x, y) => x + y, 0) / Math.max(1, sl.length)).toFixed(3)}`;
    }).join(' '));
  }
  return { cfg, sections, L, R, n, peaks, events: built.events.length, synthMs };
}

function processTrack(track) {
  const { cfg, sections, L, R, n, peaks, events, synthMs } = renderTrackPcm(track);
  const env = buildEnvelope(track, sections, peaks, cfg);
  assertEnvelope(env, peaks);

  const te = Date.now();
  const mp3 = encodeMp3(L, R, n);
  const encMs = Date.now() - te;
  const mp3Path = path.join(AUDIO_DIR, `${track.id}.mp3`);
  writeFileSync(mp3Path, mp3);

  // 读回磁盘上的字节再解析帧头，确认真实时长
  const info = inspectMp3(readFileSync(mp3Path));
  const drift = info.seconds - track.dur;
  if (Math.abs(drift) > 0.1) {
    throw new Error(`${track.id}: mp3 解码时长 ${info.seconds.toFixed(3)}s 与 music.ts dur=${track.dur}s 偏差 ${drift.toFixed(3)}s（>0.1s）`);
  }
  if (info.tail !== mp3.length) console.warn(`! ${track.id}: 帧链末端 ${info.tail} ≠ 文件长度 ${mp3.length}（尾部 ${mp3.length - info.tail} 字节）`);

  emitEnvelopeTS(env);

  const mean = (label) => {
    const list = env.sections.filter((s) => s.label === label);
    return list.length ? list.reduce((a, s) => a + s.energy, 0) / list.length : 0;
  };
  const eIntro = mean('intro');
  const eVerse = mean('verse');
  const eChorus = mean('chorus');
  const eOutro = mean('outro');
  if (!(eChorus > eIntro * 1.35)) {
    throw new Error(`${track.id}: 副歌均值 ${eChorus.toFixed(3)} 未明显高于前奏 ${eIntro.toFixed(3)}（比值 ${(eChorus / Math.max(1e-9, eIntro)).toFixed(2)}）`);
  }
  // 连续接近静音 = 某件乐器整段没响（历史上是 ADSR 起音把整条事件吃掉了）。稀疏尾音的零星窗口不算。
  let run = 0;
  let worst = 0;
  for (const p of env.peaks) {
    run = p < 0.02 ? run + 1 : 0;
    if (run > worst) worst = run;
  }
  if (worst >= 8) throw new Error(`${track.id}: 连续 ${worst} 个 250ms 窗 <0.02（${(worst / FPS).toFixed(1)}s 近乎静音）`);
  for (const s of env.sections) {
    if (s.energy < 0.045) throw new Error(`${track.id}: ${s.label}@${s.t.toFixed(1)}s 段均值 ${s.energy.toFixed(3)} 过低`);
  }

  return {
    track, cfg, env, info, drift,
    bytes: mp3.length,
    sha: createHash('sha256').update(mp3).digest('hex'),
    envSha: createHash('sha256').update(readFileSync(path.join(ENV_DIR, `${track.id}.ts`))).digest('hex'),
    events,
    synthMs, encMs,
    e: { intro: eIntro, verse: eVerse, chorus: eChorus, outro: eOutro },
  };
}

function main() {
  const args = process.argv.slice(2).filter((a) => /^t\d$/.test(a));
  const tracks = parseMusic(MUSIC_TS).filter((t) => !args.length || args.includes(t.id));
  mkdirSync(AUDIO_DIR, { recursive: true });
  mkdirSync(ENV_DIR, { recursive: true });

  console.log(`\n合成 ${tracks.length} 条：SR=${SR} · 16bit · stereo · ${KBPS}kbps CBR · peaks@${FPS}fps(250ms)`);
  console.log('| id | 曲名 | dur | mp3 bytes | peaks | beats | bpm | 前奏 | 主歌 | 副歌 | 尾奏 | 副/前 | 帧数 | 容器 | 解码时长 | 偏差 | Xing | sha256 |');
  console.log('| - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - |');

  const rows = [];
  for (const track of tracks) {
    const r = processTrack(track);
    rows.push(r);
    console.log(
      `| ${r.track.id} | ${r.track.title} | ${r.track.dur} | ${r.bytes} | ${r.env.peaks.length} | ${r.env.beats.length} | ${r.cfg.bpm} | ` +
      `${r.e.intro.toFixed(3)} | ${r.e.verse.toFixed(3)} | ${r.e.chorus.toFixed(3)} | ${r.e.outro.toFixed(3)} | ${(r.e.chorus / r.e.intro).toFixed(2)}× | ` +
      `${r.info.frames} | ${r.info.first.rate}Hz/${r.info.first.bitrate / 1000}k | ${r.info.seconds.toFixed(3)}s | ${r.drift >= 0 ? '+' : ''}${r.drift.toFixed(3)}s | ` +
      `${r.info.xing ? r.info.xing.tag + '@' + r.info.xing.at : '无'} | ${r.sha.slice(0, 12)} |`,
    );
  }
  emitTypes();
  const ids = emitIndex();

  const total = rows.reduce((a, r) => a + r.bytes, 0);
  const ms = rows.reduce((a, r) => a + r.synthMs + r.encMs, 0);
  console.log(`\nenvelopes/index.ts → ${ids.join(', ')}`);
  console.log(`音频合计 ${total} bytes = ${(total / 1024 / 1024).toFixed(2)} MiB / ${(total / 1e6).toFixed(2)} MB（预算 26 MiB）`);
  console.log(`耗时：合成+编码 ${ms} ms`);
  if (total > 26 * 1024 * 1024) console.warn('! 超过 26MiB，用 GEN_AUDIO_KBPS=80 重跑');

  if (rows.length === 8) {
    let all = '';
    for (const r of rows) all += r.sha + r.envSha;
    console.log(`全部产物指纹 sha256 ${createHash('sha256').update(all).digest('hex')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
