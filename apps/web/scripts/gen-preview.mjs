/**
 * 预览音泳道（preview lane）：合成一段 ~70s 的可播放 WAV + 从同一段 PCM 算出的包络。
 *
 * 目的只有一个：让阶段 2 的播放引擎不必等 8 条 MP3 全部合成完，立刻有真声音驱动界面动画。
 * 因此这里只写 WAV（PCM 16-bit / 44100 Hz / mono），不依赖任何编码器，秒级产出。
 *
 * 产物（且仅有这两个文件归本脚本所有）：
 *   src/assets/audio/t1.wav      —— 音频本体（.wav，不会和阶段 1 的 t1.mp3 撞名）
 *   src/data/audio-preview.ts    —— 由真实 PCM 反算的包络常量
 *
 * 确定性：固定种子 PRNG + 纯 Math 运算 + 固定的事件遍历顺序，跑两次产物 sha256 必须一致。
 * 重新生成：node apps/web/scripts/gen-preview.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAV_OUT = join(HERE, '..', 'src', 'assets', 'audio', 't1.wav');
const TS_OUT = join(HERE, '..', 'src', 'data', 'audio-preview.ts');

/* ------------------------------------------------------------------ *
 * 1. 常量与乐理设定
 * ------------------------------------------------------------------ */

const SR = 44100;
const BPM = 96;
const BEAT = 60 / BPM;          // 0.625s
const EIGHTH = BEAT / 2;        // 0.3125s
const BAR = BEAT * 4;           // 2.5s —— 恰为拍的整数倍，小节线一定落在拍网格上
const TOTAL = 70;               // 目标秒数
const N = SR * TOTAL;           // 3_087_000 样本
const FPS = 4;
const WIN = SR / FPS;           // 11025 样本 / 窗口（0.25s）

/** 段落边界按需求固定；这些秒数全部是 0.25s 包络窗口的整数倍，段能量切得干净 */
const SECTIONS = [
  { t: 0, end: 8, label: 'intro' },
  { t: 8, end: 24, label: 'verse' },
  { t: 24, end: 40, label: 'chorus' },
  { t: 40, end: 52, label: 'bridge' },
  { t: 52, end: 70, label: 'outro' },
];

/** A 小调进行 Am – F – C – G，每小节一个和弦 */
const CHORDS = [
  { pad: [45, 48, 52], arp: [60, 64, 69, 72], sub: 33 }, // Am
  { pad: [41, 45, 48], arp: [57, 60, 65, 69], sub: 29 }, // F
  { pad: [43, 48, 52], arp: [55, 60, 64, 67], sub: 36 }, // C
  { pad: [43, 47, 50], arp: [55, 59, 62, 67], sub: 31 }, // G
];

/** 每小节 8 个八分音符的触发网格：1 = 打。段落之间换网格即换律动。 */
const GROOVES = {
  intro: { kick: [0, 0, 0, 0, 0, 0, 0, 0], snare: [0, 0, 0, 0, 0, 0, 0, 0], hat: [0, 0, 0, 0, 0, 0, 0, 0], bass: [0, 0, 0, 0, 0, 0, 0, 0], arp: [1, 0, 0, 0, 1, 0, 0, 0] },
  verse: { kick: [1, 0, 0, 0, 0, 0, 1, 0], snare: [0, 0, 0, 0, 0, 0, 0, 0], hat: [1, 0, 1, 0, 1, 0, 1, 1], bass: [1, 0, 0, 1, 0, 0, 1, 0], arp: [1, 0, 1, 0, 1, 0, 1, 0] },
  chorus: { kick: [1, 0, 0, 1, 0, 0, 1, 0], snare: [0, 0, 1, 0, 0, 0, 1, 0], hat: [1, 1, 1, 1, 1, 1, 1, 1], bass: [1, 0, 1, 0, 1, 0, 1, 1], arp: [1, 1, 1, 1, 1, 1, 1, 1] },
  bridge: { kick: [0, 0, 0, 0, 0, 0, 0, 0], snare: [0, 0, 0, 0, 0, 0, 0, 0], hat: [0, 0, 0, 0, 0, 0, 0, 0], bass: [0, 0, 0, 0, 0, 0, 0, 0], arp: [1, 1, 1, 1, 1, 1, 1, 1] },
  outro: { kick: [1, 0, 0, 1, 0, 0, 1, 0], snare: [0, 0, 1, 0, 0, 0, 1, 0], hat: [1, 1, 1, 1, 1, 1, 1, 1], bass: [1, 0, 1, 0, 1, 0, 1, 1], arp: [1, 1, 1, 1, 1, 1, 1, 1] },
};

/** 琶音在小节内的和弦音走向 */
const ARP_PAT = [0, 1, 2, 3, 2, 3, 1, 2];
const BASS_STEP = [0, 7, 0, 12];

/* ------------------------------------------------------------------ *
 * 2. 基础设施：PRNG、振荡器、一阶滤波、ADSR
 * ------------------------------------------------------------------ */

/** mulberry32：小而确定性足够的 PRNG。种子来自固定字符串（FNV-1a 散列）。 */
function makeRng(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let a = h >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng('soforge-preview-t1-96bpm-am');

const TAU = Math.PI * 2;
const round3 = (v) => Math.round(v * 1000) / 1000;
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const osc = {
  sine: (p) => Math.sin(p),
  tri: (p) => (2 / Math.PI) * Math.asin(Math.sin(p)),
  saw: (p) => 2 * ((p / TAU) % 1 - Math.floor((p / TAU) % 1) - 0.5),
  square: (p) => (Math.sin(p) >= 0 ? 1 : -1),
};

/** 一阶低通系数；fc 单位 Hz。一阶高通用 y = a*(y + x - xPrev) 形式。 */
const lpAlpha = (fc) => (fc <= 0 ? 1 : 1 - Math.exp(-TAU * Math.min(fc, SR * 0.45) / SR));

/** 噪声缓冲：整段一次抽够复用，避免逐样本穿插调用 PRNG 打乱确定性顺序 */
function noiseBuf(len) {
  const b = new Float64Array(len);
  for (let i = 0; i < len; i++) b[i] = rng() * 2 - 1;
  return b;
}

/** 线性 ADSR，a/d/r 秒、s 保持电平；自动收缩到不超过音符长度 */
function envAt(i, n, a, d, s, r) {
  const as = Math.max(1, Math.min(Math.round(a * SR), Math.floor(n * 0.35)));
  const ds = Math.max(1, Math.min(Math.round(d * SR), Math.floor(n * 0.3)));
  const rs = Math.max(1, Math.min(Math.round(r * SR), Math.floor(n * 0.6)));
  const tail = n - rs;
  if (i < as) return i / as;
  if (i < as + ds) return 1 - (1 - s) * ((i - as) / ds);
  if (i < tail) return s;
  return s * Math.max(0, (n - i) / rs);
}

/* ------------------------------------------------------------------ *
 * 3. 声部：每个函数把一段声音叠加到 bus 上
 * ------------------------------------------------------------------ */

function addKick(bus, t, gain) {
  const n = Math.round(0.34 * SR);
  const off = Math.round(t * SR);
  for (let i = 0; i < n; i++) {
    const g = off + i;
    if (g >= N) break;
    const u = i / SR;
    // 150Hz → 44Hz 指数下滑，经典 808 感
    const f = 44 + 106 * Math.exp(-u * 26);
    bus[g] += gain * Math.exp(-u * 7.5) * Math.sin(TAU * f * u);
  }
  // 5ms 高频点击：给波形一个肉眼可见的起振沿
  const cn = Math.round(0.005 * SR);
  const nz = noiseBuf(cn);
  for (let i = 0; i < cn; i++) {
    const g = off + i;
    if (g >= N) break;
    bus[g] += gain * 0.45 * (1 - i / cn) * nz[i];
  }
}

function addSnare(bus, t, gain) {
  const n = Math.round(0.22 * SR);
  const off = Math.round(t * SR);
  const nz = noiseBuf(n);
  let lpOut = 0;
  let hpPrev = 0;
  let hpPrevX = 0;
  const aHp = lpAlpha(1100);
  const aLp = lpAlpha(6200);
  for (let i = 0; i < n; i++) {
    const g = off + i;
    if (g >= N) break;
    const u = i / SR;
    const x = nz[i];
    hpPrev = aHp * (hpPrev + x - hpPrevX);
    hpPrevX = x;
    lpOut = aLp * x + (1 - aLp) * lpOut;
    const band = lpOut - hpPrev; // 带通噪声
    const tone = osc.tri(TAU * 196 * u) * Math.exp(-u * 20);
    bus[g] += gain * (0.9 * band * Math.exp(-u * 11) + 0.4 * tone);
  }
}

function addHat(bus, t, gain, open) {
  const n = Math.round((open ? 0.17 : 0.045) * SR);
  const off = Math.round(t * SR);
  const nz = noiseBuf(n);
  let h1 = 0;
  let h1x = 0;
  let h2 = 0;
  let h2x = 0;
  const a = lpAlpha(7600);
  for (let i = 0; i < n; i++) {
    const g = off + i;
    if (g >= N) break;
    const x = nz[i];
    h1 = a * (h1 + x - h1x);
    h1x = x;
    h2 = a * (h2 + h1 - h2x);
    h2x = h1;
    bus[g] += gain * h2 * Math.exp(-(i / SR) * (open ? 16 : 60));
  }
}

function addSub(bus, t, dur, midi, gain, cutoff) {
  const n = Math.round(dur * SR);
  const off = Math.round(t * SR);
  const f = midiHz(midi);
  let lp = 0;
  const a = lpAlpha(cutoff);
  for (let i = 0; i < n; i++) {
    const g = off + i;
    if (g >= N) break;
    lp = a * osc.saw(TAU * f * (i / SR)) + (1 - a) * lp;
    bus[g] += gain * lp * envAt(i, n, 0.012, 0.07, 0.78, 0.1);
  }
}

function addArp(bus, t, dur, midi, gain, shape, cutoff) {
  const n = Math.round(dur * SR);
  const off = Math.round(t * SR);
  const f = midiHz(midi);
  let lp = 0;
  const a = lpAlpha(cutoff);
  for (let i = 0; i < n; i++) {
    const g = off + i;
    if (g >= N) break;
    lp = a * osc[shape](TAU * f * (i / SR)) + (1 - a) * lp;
    bus[g] += gain * lp * envAt(i, n, 0.006, 0.09, 0.42, 0.12);
  }
}

/** pad：三和弦三角波 + 微失谐；cutoffFn 让小节内滤波随绝对时间扫动 */
function addPad(bus, t, dur, midis, gain, cutoffFn) {
  const n = Math.round(dur * SR);
  const off = Math.round(t * SR);
  const st = midis.map(() => 0);
  for (let i = 0; i < n; i++) {
    const g = off + i;
    if (g >= N) break;
    const u = i / SR;
    let sum = 0;
    for (let v = 0; v < midis.length; v++) {
      const f = midiHz(midis[v]) * (v === 1 ? 1.0015 : v === 2 ? 0.9985 : 1);
      const shape = osc.tri(TAU * f * u) + 0.22 * osc.tri(TAU * f * 2 * u);
      const a = lpAlpha(cutoffFn(t + u));
      st[v] = a * shape + (1 - a) * st[v];
      sum += st[v];
    }
    bus[g] += (gain / midis.length) * sum * envAt(i, n, 0.5, 0.3, 0.85, 0.5);
  }
}

/* ------------------------------------------------------------------ *
 * 4. 排曲：按段落各自的 8 分网格落点，保证每段都从强拍进
 * ------------------------------------------------------------------ */

const mix = new Float64Array(N);
const arpBus = new Float64Array(N); // 琶音 + pad 共用一条 delay 总线

/** 段落起点吸附到最近的拍点，律动切换不会卡在半个拍上 */
const snapUp = (t) => Math.round(Math.ceil(t / BEAT - 1e-9) * BEAT * 1e6) / 1e6;

/** outro 内部再分四级减法：0 全满 → 4 只剩 pad 尾巴 */
function outroPhase(t) {
  if (t < 58) return 0;
  if (t < 62) return 1;
  if (t < 65) return 2;
  if (t < 68) return 3;
  return 4;
}

function padCutoffFn(label) {
  if (label === 'bridge') return (t) => 480 + 2700 * Math.min(1, Math.max(0, (t - 40) / 11));
  if (label === 'intro') return () => 900;
  if (label === 'chorus') return () => 2000;
  return () => 1500;
}

const sweepCutoff = (t) => 400 + 3300 * Math.min(1, Math.max(0, (t - 40) / 11));
const arpGain = (label, p) => (label === 'intro' ? 0.085 : label === 'chorus' ? 0.17 : p >= 3 ? 0.075 : 0.12);
const padGain = (label, p) => (label === 'intro' ? 0.2 : label === 'chorus' ? 0.17 : p >= 3 ? 0.26 : 0.16);

for (const sec of SECTIONS) {
  const groove = GROOVES[sec.label];
  const start = snapUp(sec.t);
  const steps = Math.floor((sec.end - start) / EIGHTH + 1e-9);

  for (let k = 0; k < steps; k++) {
    const t = start + k * EIGHTH;
    if (t >= TOTAL) break;
    const e = k % 8;
    const chord = CHORDS[Math.floor(t / BAR + 1e-9) % CHORDS.length];
    const p = sec.label === 'outro' ? outroPhase(t) : 0;

    if (groove.kick[e] && p <= 1) addKick(mix, t, 0.95);
    if (groove.snare[e] && p === 0) addSnare(mix, t, 0.5);
    if (groove.hat[e] && p <= 1) addHat(mix, t, p === 0 ? 0.16 : 0.12, e === 7 && sec.label === 'chorus');

    if (groove.bass[e] && p <= 2) {
      addSub(mix, t, EIGHTH * 1.75, chord.sub + BASS_STEP[Math.floor(e / 2)], 0.44, 220);
    }
    if (groove.arp[e] && p <= 3) {
      addArp(
        arpBus,
        t,
        sec.label === 'intro' ? EIGHTH * 3.4 : EIGHTH * 1.6,
        chord.arp[ARP_PAT[e] % chord.arp.length] + (sec.label === 'chorus' && e === 0 ? 12 : 0),
        arpGain(sec.label, p),
        sec.label === 'chorus' ? 'square' : 'tri',
        sec.label === 'bridge' ? sweepCutoff(t) : sec.label === 'chorus' ? 3400 : 2400,
      );
    }
  }

  // pad 沿小节铺满整段（跨段不间断，bridge 的滤波扫动主要靠它听得出来）
  const firstBar = Math.floor(start / BAR + 1e-9);
  const lastBar = Math.floor(Math.max(start, sec.end - 0.001) / BAR + 1e-9);
  for (let b = firstBar; b <= lastBar; b++) {
    const from = Math.max(b * BAR, start);
    const to = Math.min((b + 1) * BAR, sec.end);
    const p = sec.label === 'outro' ? outroPhase(from) : 0;
    if (to - from >= 0.4) {
      addPad(arpBus, from, to - from, CHORDS[b % CHORDS.length].pad, padGain(sec.label, p), padCutoffFn(sec.label));
    }
  }

  // 段落起点不额外补 kick：各段网格都以强拍进，叠加会造成孤立的过载尖峰
}

/* ------------------------------------------------------------------ *
 * 5. 总线效果：delay/feedback + 末端淡出 + 软限幅
 * ------------------------------------------------------------------ */

const D = Math.round(EIGHTH * SR); // 八分音符延迟
const FB = 0.34;
const WET = 0.3;
let dOut = 0;
for (let i = 0; i < N; i++) {
  const delayed = i >= D ? arpBus[i - D] + FB * dOut : 0;
  dOut = delayed;
  mix[i] += WET * delayed;
}

const FADE = Math.round(2 * SR); // 最后 2s 淡出到 0
for (let k = 0; k < FADE; k++) {
  const i = N - FADE + k;
  const x = k / (FADE - 1);
  mix[i] *= (1 - x) * (1 - x) * (3 - 2 * (1 - x)); // smoothstep，收干净不留台阶
}
// smoothstep 末端已近静音，再抹平最后 50ms，保证结尾是数字零而不是 ±1 LSB 残渣
for (let i = N - 1; i >= N - 2205; i--) mix[i] = 0;

let peak = 0;
for (let i = 0; i < N; i++) {
  const v = Math.tanh(mix[i] * 1.15); // 软限幅，不留硬削平的平头
  mix[i] = v;
  const a = Math.abs(v);
  if (a > peak) peak = a;
}
const OUT = 0.85;
const scale = peak > 0 ? OUT / peak : 0;

const pcm = new Int16Array(N);
for (let i = 0; i < N; i++) {
  const v = Math.max(-1, Math.min(1, mix[i] * scale));
  pcm[i] = Math.round(v * 32767);
}

/* ------------------------------------------------------------------ *
 * 6. WAV 封装（44 字节 RIFF 头，小端 Int16，mono / 16-bit / 44100）
 * ------------------------------------------------------------------ */

function encodeWav(samples, sampleRate) {
  const channels = 1;
  const bits = 16;
  const blockAlign = (channels * bits) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  let o = 0;
  const str = (s) => {
    buf.write(s, o, 'latin1');
    o += s.length;
  };
  const u32 = (v) => {
    buf.writeUInt32LE(v >>> 0, o);
    o += 4;
  };
  const u16 = (v) => {
    buf.writeUInt16LE(v & 0xffff, o);
    o += 2;
  };
  str('RIFF');
  u32(36 + dataSize);
  str('WAVE');
  str('fmt ');
  u32(16);
  u16(1); // PCM
  u16(channels);
  u32(sampleRate);
  u32(byteRate);
  u16(blockAlign);
  u16(bits);
  str('data');
  u32(dataSize);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], o + i * 2);
  return buf;
}

const wav = encodeWav(pcm, SR);
mkdirSync(dirname(WAV_OUT), { recursive: true });
writeFileSync(WAV_OUT, wav);

/* ------------------------------------------------------------------ *
 * 7. 从同一段 PCM 反算包络
 * ------------------------------------------------------------------ */

const dur = Math.round((pcm.length / SR) * 100) / 100;
const winCount = Math.round(dur * FPS);

const rawPeaks = new Array(winCount).fill(0);
for (let w = 0; w < winCount; w++) {
  let m = 0;
  const from = w * WIN;
  const to = Math.min(pcm.length, from + WIN);
  for (let i = from; i < to; i++) {
    const a = Math.abs(pcm[i]);
    if (a > m) m = a;
  }
  rawPeaks[w] = m;
}
const maxRaw = Math.max(...rawPeaks) || 1;
const peaks = rawPeaks.map((v) => round3(v / maxRaw)); // 最大值那个窗口恰好归一到 1

const beats = [];
for (let i = 0; i * BEAT < dur - 1e-9; i++) beats.push(round3(i * BEAT));

const sections = SECTIONS.map((s) => {
  const from = Math.round(s.t * FPS);
  const to = Math.round(s.end * FPS);
  let sum = 0;
  let cnt = 0;
  for (let w = from; w < Math.min(to, winCount); w++) {
    sum += peaks[w];
    cnt++;
  }
  return { t: s.t, label: s.label, energy: cnt ? round3(sum / cnt) : 0 };
});

/* ------------------------------------------------------------------ *
 * 8. 写出 audio-preview.ts
 * ------------------------------------------------------------------ */

function fmtNums(arr) {
  const lines = [];
  for (let i = 0; i < arr.length; i += 12) {
    lines.push('  ' + arr.slice(i, i + 12).join(', ') + ',');
  }
  return lines.join('\n');
}

const ts = `/* 自动生成，请勿手改：node apps/web/scripts/gen-preview.mjs */
/* 70 秒 A 小调 96 BPM 预览曲的包络。数值来自 t1.wav 的真实采样，不是伪随机造的。 */
import wav from '../assets/audio/t1.wav';

export interface PreviewEnvelope {
  id: string;
  /** 真实秒数（样本数 / 44100，保留 2 位小数） */
  dur: number;
  /** 包络采样率：每 250ms 一个 peak */
  fps: number;
  /** length === Math.round(dur * fps)，整曲归一化到 max === 1 */
  peaks: number[];
  /** 每拍绝对秒数，96 BPM → 0.625s 等间隔，升序 */
  beats: number[];
  bpm: number;
  sections: Array<{ t: number; label: 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro'; energy: number }>;
}

export const PREVIEW_WAV: string = wav;

export const PREVIEW_ENVELOPE: PreviewEnvelope = {
  id: 't1',
  dur: ${dur.toFixed(2)},
  fps: ${FPS},
  bpm: ${BPM},
  peaks: [
${fmtNums(peaks)}
  ],
  beats: [
${fmtNums(beats)}
  ],
  sections: [
${sections.map((s) => `    { t: ${s.t}, label: '${s.label}', energy: ${s.energy} },`).join('\n')}
  ],
};

export const PREVIEW_AUDIO: { src: string; envelope: PreviewEnvelope } = {
  src: PREVIEW_WAV,
  envelope: PREVIEW_ENVELOPE,
};
`;

writeFileSync(TS_OUT, ts);

console.log(`wav : ${WAV_OUT} (${wav.length} bytes, ${(wav.length / 1048576).toFixed(2)} MiB)`);
console.log(`ts  : ${TS_OUT}`);
console.log(`dur : ${dur}s  samples=${pcm.length}  peaks=${peaks.length}  beats=${beats.length}`);
console.log(`energy: ${sections.map((s) => `${s.label}=${s.energy}`).join('  ')}`);
