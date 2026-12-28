/* 主题与强调色名册：与 design/scripts/data.js:279-296、apps/web/src/data/themes.ts 同一份定义。
   sw 是色卡预览的三段色，hsl 与 tokens.css 里的强调色轴严格对齐。 */

export type ThemeId = 'obsidian' | 'abyss' | 'ember' | 'verdant' | 'plasma' | 'linen';
export type AccentId = 'moonlight' | 'jade' | 'amber' | 'vermilion' | 'orchid' | 'glacier';
export type Density = 'compact' | 'normal' | 'roomy';
/** 后台比播放器页多一档 reduced：只压时长、不禁动效（见 console.css 第 0 层）。 */
export type Motion = 'on' | 'reduced' | 'off';
export type Fx = 'on' | 'off';

export interface ThemeDef {
  id: ThemeId;
  name: string;
  en: string;
  sw: [string, string, string];
}

export interface AccentDef {
  id: AccentId;
  name: string;
  hsl: string;
}

export const THEMES: ThemeDef[] = [
  { id: 'obsidian', name: '墨夜', en: 'Obsidian', sw: ['#06070a', '#2b323d', '#7fd6e6'] },
  { id: 'abyss', name: '深海', en: 'Abyss', sw: ['#070b1a', '#22305e', '#5aa2ff'] },
  { id: 'ember', name: '暮山', en: 'Ember', sw: ['#0d0a07', '#3a2a17', '#ffb454'] },
  { id: 'verdant', name: '苔原', en: 'Verdant', sw: ['#06100c', '#1d3a2f', '#4ade9d'] },
  { id: 'plasma', name: '霓虹', en: 'Plasma', sw: ['#08060f', '#3a1f57', '#e879f9'] },
  { id: 'linen', name: '素白', en: 'Linen', sw: ['#f4f1ea', '#d8d2c4', '#4f4a3d'] },
];

export const ACCENTS: AccentDef[] = [
  { id: 'moonlight', name: '月白', hsl: 'hsl(190 88% 58%)' },
  { id: 'jade', name: '翡翠', hsl: 'hsl(158 70% 48%)' },
  { id: 'amber', name: '琥珀', hsl: 'hsl(36 94% 56%)' },
  { id: 'vermilion', name: '朱砂', hsl: 'hsl(6 88% 60%)' },
  { id: 'orchid', name: '幽兰', hsl: 'hsl(276 84% 64%)' },
  { id: 'glacier', name: '冰川', hsl: 'hsl(212 92% 60%)' },
];


