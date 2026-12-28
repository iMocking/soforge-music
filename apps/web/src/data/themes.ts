export type ThemeId = 'obsidian' | 'abyss' | 'ember' | 'verdant' | 'plasma' | 'linen';
export type AccentId = 'moonlight' | 'jade' | 'amber' | 'vermilion' | 'orchid' | 'glacier';
export type Density = 'compact' | 'normal' | 'roomy';
export type LyricMode = 'karaoke' | 'line' | 'static';
export type WaveMode = 'bars' | 'line';
export type RepeatMode = 'all' | 'one' | 'off';
export type ViewId = 'now' | 'lyrics' | 'queue' | 'library';

export interface PlayerTheme {
  id: ThemeId;
  name: string;
  en: string;
  sw: [string, string, string];
}

export interface Accent {
  id: AccentId;
  name: string;
  hsl: string;
}

export interface ShowcaseTheme {
  id: ThemeId;
  name: string;
  en: string;
  use: string;
  sw: [string, string, string, string];
}

export const THEMES: PlayerTheme[] = [
  { id: 'obsidian', name: '墨夜', en: 'Obsidian', sw: ['#06070a', '#2b323d', '#7fd6e6'] },
  { id: 'abyss', name: '深海', en: 'Abyss', sw: ['#070b1a', '#22305e', '#5aa2ff'] },
  { id: 'ember', name: '暮山', en: 'Ember', sw: ['#0d0a07', '#3a2a17', '#ffb454'] },
  { id: 'verdant', name: '苔原', en: 'Verdant', sw: ['#06100c', '#1d3a2f', '#4ade9d'] },
  { id: 'plasma', name: '霓虹', en: 'Plasma', sw: ['#08060f', '#3a1f57', '#e879f9'] },
  { id: 'linen', name: '素白', en: 'Linen', sw: ['#f4f1ea', '#d8d2c4', '#4f4a3d'] },
];

export const ACCENTS: Accent[] = [
  { id: 'moonlight', name: '月白', hsl: 'hsl(190 88% 58%)' },
  { id: 'jade', name: '翡翠', hsl: 'hsl(158 70% 48%)' },
  { id: 'amber', name: '琥珀', hsl: 'hsl(36 94% 56%)' },
  { id: 'vermilion', name: '朱砂', hsl: 'hsl(6 88% 60%)' },
  { id: 'orchid', name: '幽兰', hsl: 'hsl(276 84% 64%)' },
  { id: 'glacier', name: '冰川', hsl: 'hsl(212 92% 60%)' },
];

export const SHOWCASE_THEMES: ShowcaseTheme[] = [
  {
    id: 'obsidian',
    name: '墨夜',
    en: 'Obsidian',
    use: '默认 · OLED 近黑，冷白光环最贴近原音审美',
    sw: ['#06070a', '#191d26', '#3d4552', '#8fe3f0'],
  },
  {
    id: 'abyss',
    name: '深海',
    en: 'Abyss',
    use: '午夜靛蓝底，适合电子/氛围类内容',
    sw: ['#070b1a', '#141c40', '#31427e', '#7fb4ff'],
  },
  {
    id: 'ember',
    name: '暮山',
    en: 'Ember',
    use: '墨褐 + 琥珀，与国风/水墨封面同调',
    sw: ['#0d0a07', '#241a0f', '#4a3520', '#ffc27a'],
  },
  {
    id: 'verdant',
    name: '苔原',
    en: 'Verdant',
    use: '墨绿底，长时间聆听最省力',
    sw: ['#06100c', '#12281f', '#274a3b', '#7fe0b4'],
  },
  {
    id: 'plasma',
    name: '霓虹',
    en: 'Plasma',
    use: '紫红青，现场感与合成器浪潮',
    sw: ['#08060f', '#20123a', '#4a2470', '#f0a0ff'],
  },
  {
    id: 'linen',
    name: '素白',
    en: 'Linen',
    use: '浅色 · 宣纸墨色，日光环境可用',
    sw: ['#f4f1ea', '#e2dccd', '#b8b0a0', '#4f4a3d'],
  },
];

export const THEME_IDS: ThemeId[] = THEMES.map((t) => t.id);
export const ACCENT_IDS: AccentId[] = ACCENTS.map((a) => a.id);

export function themeName(id: ThemeId): string {
  const t = THEMES.find((x) => x.id === id);
  return t ? t.name : id;
}

export function accentStyle(hsl: string): string {
  return `radial-gradient(circle at 32% 30%, ${hsl}, color-mix(in srgb, ${hsl} 45%, #000))`;
}
