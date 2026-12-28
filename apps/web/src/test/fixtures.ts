import type { LyricLine, Track } from '../data/music';
import { createInitialData, type PlayerDataState } from '../store/playerStore';

/**
 * 测试专用曲目夹具：8 首确定性曲目（id / 文案 / 歌词 / 规格与旧本地演示集一致）。
 * 生产曲库只来自后端远端结果，不再携带任何本地 mock 曲目；这里只服务单测与组件演示夹具。
 */
const L = (t: number, text: string): LyricLine => ({ t, text });

const RAW_TRACKS: Array<Omit<Track, 'wave'>> = [
  {
    id: 't1',
    title: '云海尽处',
    artist: '姜月初',
    album: '万妖图录',
    dur: 252,
    liked: true,
    spec: { codec: 'FLAC', bits: 24, rate: '96kHz', extra: '空间音频' },
    plays: '1,204万',
    lyrics: [
      L(0, '（前奏 · 古琴与弦乐）'),
      L(14, '我把名字写在雾上'),
      L(21, '风一吹 就散成山岗'),
      L(29, '谁的伞 撑开一整个黄昏'),
      L(37, '把雷声 收进袖口藏'),
      L(46, '走过石桥 走过旧战场'),
      L(55, '碑上字迹 比苔藓还凉'),
      L(64, '若注定 要一个人远行'),
      L(73, '为什么不 把月亮带上'),
      L(84, '云海尽处 有人点灯'),
      L(94, '替我把 长夜照到天明'),
      L(105, '我不怕 万妖都睁眼'),
      L(116, '只怕回头 无人识我名'),
      L(130, '（间奏 · 二胡独白）'),
      L(148, '剑穗磨短了三寸'),
      L(157, '乡音却越拉越长'),
      L(168, '我把故事埋在雪下'),
      L(177, '等春天 替我讲'),
      L(190, '云海尽处 有人点灯'),
      L(201, '替我把 长夜照到天明'),
      L(213, '等我 走完这一段'),
      L(226, '再借一缕 归程的风'),
      L(240, '（尾奏渐弱）'),
    ],
  },
  {
    id: 't2',
    title: '长街灯雨',
    artist: '姜月初',
    album: '万妖图录',
    dur: 214,
    liked: false,
    spec: { codec: 'FLAC', bits: 24, rate: '48kHz', extra: '' },
    plays: '486万',
    lyrics: [
      L(0, '（雨声采样）'),
      L(11, '路灯把影子拉成两条'),
      L(19, '一条留下 一条跟我走'),
      L(28, '积水里 有另一座城'),
      L(37, '灯火通明 却没有人'),
      L(48, '我在第十二级台阶停住'),
      L(58, '听屋檐 数着旧年'),
      L(70, '若想念 有回音'),
      L(80, '这条街 早已震耳欲聋'),
      L(96, '（尾奏）'),
    ],
  },
  {
    id: 't3',
    title: '夜行高速',
    artist: '霓虹计划',
    album: '午夜频道',
    dur: 236,
    liked: true,
    spec: { codec: 'FLAC', bits: 16, rate: '44.1kHz', extra: '' },
    plays: '2,880万',
    lyrics: [
      L(0, '（引擎与合成器渐入）'),
      L(12, '把车窗摇下 让城市退后'),
      L(20, '霓虹在仪表盘 流成一条河'),
      L(29, '我不看导航 也不看时间'),
      L(38, '只跟着低频 一路向南'),
      L(50, '高架上没有别人'),
      L(58, '只有光和引擎声'),
      L(70, '如果天亮之前能到某个尽头'),
      L(82, '我想 那就不要停'),
      L(98, '（鼓点独奏）'),
      L(120, '把昨天摇下 让它退后'),
      L(131, '我在后视镜 里挥了挥手'),
      L(150, '高架上没有别人'),
      L(162, '只有我和这盏灯'),
      L(200, '（渐出）'),
    ],
  },
  {
    id: 't4',
    title: '无人电台',
    artist: '霓虹计划',
    album: '午夜频道',
    dur: 198,
    liked: false,
    spec: { codec: 'AAC', bits: 16, rate: '44.1kHz', extra: '320kbps' },
    plays: '917万',
    lyrics: [
      L(0, '（调频噪声）'),
      L(13, '凌晨三点半 有人在说话'),
      L(22, '说着说着 就变成了歌'),
      L(33, '我没有留言 也没有点歌'),
      L(44, '只是把音量 又调大一点'),
      L(58, '原来深夜里 不止我一个'),
      L(72, '守着一台 不存在的电台'),
      L(160, '（信号消失）'),
    ],
  },
  {
    id: 't5',
    title: '风吹过的镇',
    artist: '陈屿',
    album: '旷野信笺',
    dur: 245,
    liked: false,
    spec: { codec: 'ALAC', bits: 24, rate: '48kHz', extra: '' },
    plays: '603万',
    lyrics: [
      L(0, '（木吉他指弹）'),
      L(15, '镇口的树 又高了一截'),
      L(26, '我寄出的信 没有回信'),
      L(38, '面包房还在六点开门'),
      L(50, '只是老板 换了个人'),
      L(64, '风吹过的镇 什么都留不住'),
      L(78, '除了那条 走熟的路'),
      L(94, '我在异乡学会做菜'),
      L(108, '却学不会 一个人吃饭'),
      L(126, '风吹过的镇 什么都留不住'),
      L(141, '所以我 一直往回走'),
      L(200, '（尾奏）'),
    ],
  },
  {
    id: 't6',
    title: '归途',
    artist: '陈屿',
    album: '旷野信笺',
    dur: 187,
    liked: true,
    spec: { codec: 'FLAC', bits: 16, rate: '44.1kHz', extra: '' },
    plays: '1,552万',
    lyrics: [
      L(0, '（火车况且声）'),
      L(14, '窗外的田 一块块往后'),
      L(25, '像谁在翻 我的童年'),
      L(38, '手机信号 一格一格回来'),
      L(50, '妈妈的消息 停在三天前'),
      L(66, '原来归途 不是路'),
      L(80, '是我终于 肯回头'),
      L(150, '（到站广播）'),
    ],
  },
  {
    id: 't7',
    title: '深潜',
    artist: 'OPAL',
    album: '液态深渊',
    dur: 302,
    liked: false,
    spec: { codec: 'FLAC', bits: 32, rate: '192kHz', extra: 'Dolby Atmos' },
    plays: '328万',
    lyrics: [
      L(0, '（无歌词 · 氛围电子）'),
      L(60, '下潜 一千米'),
      L(96, '光在这里 变成一种回忆'),
      L(140, '压力把心跳 压成节拍器'),
      L(184, '我听见自己 像金属一样响'),
      L(232, '上浮 一千米'),
      L(276, '（呼吸采样收尾）'),
    ],
  },
  {
    id: 't8',
    title: '潮汐锁定',
    artist: 'OPAL',
    album: '液态深渊',
    dur: 268,
    liked: false,
    spec: { codec: 'FLAC', bits: 24, rate: '96kHz', extra: '' },
    plays: '214万',
    lyrics: [
      L(0, '（低频脉冲）'),
      L(24, '永远只把一面 留给对方'),
      L(52, '另一面 藏着所有的山'),
      L(88, '我们被同一种力 拉住'),
      L(124, '却永远 碰不到背面'),
      L(190, '（脉冲消散）'),
    ],
  },
];

/* 确定性伪随机 → 每条曲目稳定的波形振幅（测试专用，128 点） */
export function fixtureWave(seed: string, n = 128): number[] {
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  const out: number[] = [];
  for (let j = 0; j < n; j++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const r = (s >>> 8) / 16777216;
    const env = 0.42 + 0.58 * Math.abs(Math.sin((j / n) * Math.PI * 3.2 + (seed.length % 5)));
    out.push(Math.max(0.12, Math.min(1, (0.35 + r * 0.65) * env)));
  }
  return out;
}

export const TRACKS: Track[] = RAW_TRACKS.map((t) => ({
  ...t,
  wave: fixtureWave(t.id + t.title, 128),
}));

/** 测试用种子状态：本地夹具曲库、全部入队、默认正在播放第一首 */
export function seededPlayerState(): PlayerDataState {
  const base = createInitialData();
  return {
    ...base,
    tracks: TRACKS,
    catalogKind: 'local',
    order: TRACKS.map((_, i) => i),
    idx: 0,
    playing: true,
  };
}
