import type { RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './Icon';
import { RangeSlider } from './RangeSlider';
import { ACCENTS, THEMES, accentStyle, themeName, type Density, type LyricMode, type WaveMode } from '../data/themes';
import { waveIconName } from '../lib/wave';
import { POSTER_BLUR_MAX_PX } from '../hooks/usePlayerTheme';
import { ROUTE_PATHS } from '../router/constants';
import { usePlayerStore } from '../store/playerStore';
import type { ToastFn } from '../hooks/useToasts';

interface SettingsSheetProps {
  open: boolean;
  onClose: () => void;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  toast: ToastFn;
}

const SHORTCUTS: Array<[string, string]> = [
  ['播放 / 暂停', 'Space'],
  ['上一首 / 下一首', '← →'],
  ['快退 / 快进 5 秒', '↓ ↑'],
  ['音量 ±5', '- ='],
  ['切换主题', 'T'],
  ['音浪：竖条 / 波浪线', 'W'],
  ['收藏当前曲目', 'H'],
  ['跳转视图', '1 2 3 4'],
];

const DENSITY_OPTIONS: Array<{ id: Density; label: string }> = [
  { id: 'compact', label: '紧凑' },
  { id: 'normal', label: '标准' },
  { id: 'roomy', label: '宽松' },
];

const WAVE_OPTIONS: Array<{ id: WaveMode; label: string }> = [
  { id: 'bars', label: '竖条' },
  { id: 'line', label: '波浪线' },
];

const LYMODE_OPTIONS: Array<{ id: LyricMode; label: string }> = [
  { id: 'karaoke', label: '逐字' },
  { id: 'line', label: '逐行' },
  { id: 'static', label: '静态' },
];

export function SettingsSheet({ open, onClose, closeButtonRef, toast }: SettingsSheetProps) {
  const theme = usePlayerStore((s) => s.theme);
  const accent = usePlayerStore((s) => s.accent);
  const fx = usePlayerStore((s) => s.fx);
  const motion = usePlayerStore((s) => s.motion);
  const density = usePlayerStore((s) => s.density);
  const lymode = usePlayerStore((s) => s.lymode);
  const wave = usePlayerStore((s) => s.wave);
  const blur = usePlayerStore((s) => s.blur);

  const setTheme = usePlayerStore((s) => s.setTheme);
  const setAccent = usePlayerStore((s) => s.setAccent);
  const toggleFx = usePlayerStore((s) => s.toggleFx);
  const toggleMotion = usePlayerStore((s) => s.toggleMotion);
  const setDensity = usePlayerStore((s) => s.setDensity);
  const setLymode = usePlayerStore((s) => s.setLymode);
  const setWave = usePlayerStore((s) => s.setWave);
  const setBlur = usePlayerStore((s) => s.setBlur);

  const onThemePick = (id: typeof theme) => {
    setTheme(id);
    toast(`主题已切换 · ${themeName(id)}`);
  };

  const onMotionToggle = () => {
    const next = !motion;
    toggleMotion();
    toast(next ? '已减少动画' : '已恢复动画', 'sparkle');
  };

  const onWavePick = (mode: WaveMode) => {
    setWave(mode);
    toast(mode === 'line' ? '音浪：波浪线' : '音浪：竖条', waveIconName(mode));
  };

  return (
    <aside
      className={`sheet${open ? ' is-open' : ''}`}
      id="sheetSettings"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setTitle"
      aria-hidden={!open}
    >
      <div className="sheet__head">
        <h2 className="sheet__title" id="setTitle">
          外观与体验
        </h2>
        <div className="topbar__spacer" />
        <button
          ref={closeButtonRef}
          className="icon-btn"
          id="btnCloseSettings"
          type="button"
          aria-label="关闭设置"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="sheet__body">
        <div className="sheet__group">
          <p className="sheet__legend">主题 · Themes</p>
          <div className="themes" id="themeGrid" role="radiogroup" aria-label="主题">
            {THEMES.map((t) => (
              <button
                key={t.id}
                className="theme-opt"
                type="button"
                role="radio"
                data-theme={t.id}
                aria-checked={theme === t.id}
                onClick={() => onThemePick(t.id)}
              >
                <span className="theme-opt__sw">
                  {t.sw.map((c) => (
                    <i key={c} style={{ background: c }} />
                  ))}
                </span>
                <span className="theme-opt__check">
                  <Icon name="check" />
                </span>
                <span className="theme-opt__n">{t.name}</span>
                <br />
                <span className="theme-opt__e">{t.en}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="sheet__group">
          <p className="sheet__legend">强调色 · Accent</p>
          <div className="accents" id="accentRow" role="radiogroup" aria-label="强调色">
            {ACCENTS.map((c) => (
              <button
                key={c.id}
                className="accent-dot"
                type="button"
                role="radio"
                data-accent={c.id}
                aria-checked={accent === c.id}
                title={c.name}
                aria-label={`强调色 ${c.name}`}
                style={{ background: accentStyle(c.hsl) }}
                onClick={() => setAccent(c.id)}
              />
            ))}
          </div>
        </div>

        <div className="sheet__group">
          <p className="sheet__legend">视觉强度 · Effects</p>
          <div className="field">
            <div className="field__label">
              <span>背景虚化</span>
              <span className="field__val" id="blurVal">
                {blur}px
              </span>
            </div>
            <RangeSlider
              id="blurSlider"
              label="背景虚化强度"
              value={blur}
              max={100}
              ariaValueText={`${blur}px`}
              onChange={setBlur}
            />
            <p className="field__hint">
              0–{POSTER_BLUR_MAX_PX}px 为满版海报：封面清晰铺满画面，仅歌词列与控制条局部压暗；更大则为氛围虚化，封面融成环境色。
            </p>
          </div>
          <div className="field">
            <div className="field__label">
              <span>光晕与颗粒</span>
            </div>
            <button
              className="switch"
              id="swFx"
              type="button"
              role="switch"
              aria-checked={fx}
              onClick={toggleFx}
            >
              <span className="switch__track">
                <span className="switch__thumb" />
              </span>
              <span className="switch__label">开启氛围光效</span>
            </button>
          </div>
          <div className="field">
            <div className="field__label">
              <span>动效</span>
            </div>
            <button
              className="switch"
              id="swMotion"
              type="button"
              role="switch"
              aria-checked={motion}
              onClick={onMotionToggle}
            >
              <span className="switch__track">
                <span className="switch__thumb" />
              </span>
              <span className="switch__label">减少动画（无障碍）</span>
            </button>
          </div>
        </div>

        <div className="sheet__group">
          <p className="sheet__legend">布局密度 · Density</p>
          <div className="seg" role="group" aria-label="列表密度">
            {DENSITY_OPTIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                data-density={d.id}
                aria-pressed={density === d.id}
                onClick={() => setDensity(d.id)}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sheet__group">
          <p className="sheet__legend">音浪形态 · Waveform</p>
          <div className="seg" role="group" aria-label="音浪形态">
            {WAVE_OPTIONS.map((w) => (
              <button
                key={w.id}
                type="button"
                data-wave={w.id}
                aria-pressed={wave === w.id}
                onClick={() => onWavePick(w.id)}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sheet__group">
          <p className="sheet__legend">歌词显示 · Lyrics</p>
          <div className="seg" role="group" aria-label="歌词模式">
            {LYMODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                data-lymode={m.id}
                aria-pressed={lymode === m.id}
                onClick={() => setLymode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sheet__group">
          <p className="sheet__legend">键盘快捷键 · Shortcuts</p>
          <ul className="shortcuts">
            {SHORTCUTS.map(([label, keys]) => (
              <li key={label}>
                <span>{label}</span>
                <span className="kbd">{keys}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="sheet__group">
          <Link className="btn btn--ghost btn--block" to={ROUTE_PATHS.showcase}>
            <Icon name="sparkle" />
            <span>打开设计规范总览板</span>
          </Link>
        </div>
      </div>
    </aside>
  );
}
