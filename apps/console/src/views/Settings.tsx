/* 外观与连接：console.js:659-710（vSettings / segMode）。
   轴值写进 pref 即生效（App 的 effect 落到 <html> 的 data-*），没显式选过的一律沿用播放器页当时的选择。 */

import { ACCENTS, THEMES } from '../data/themes';
import { CTitle, Icon, Panel, Why } from '../components/ui';
import { appearance, clearToken, patchLive, patchPref, saveConn, setMode, type State } from '../store/console';

/* 文案取稿子原句（console.js:674-682）：密度说行高，动效档位里那一条是后台独有的 reduced */
const DENSITY_OPTS: [string, string][] = [
  ['normal', '标准（行高 44）'],
  ['compact', '紧凑（行高 38）'],
  ['roomy', '宽松（行高 52）'],
];
const MOTION_OPTS: [string, string][] = [
  ['on', '开'],
  ['reduced', '收敛（只留状态过渡）'],
  ['off', '关'],
];

export function SettingsView({ state }: { state: State }) {
  const { pref, live } = state;
  /* 选中态看的是生效值：没显式选过时会继承播放器页，这里必须把继承结果显示成选中 */
  const ap = appearance(pref);
  return (
    <>
      <CTitle
        t="外观与连接"
        d="外观轴（主题 / 强调色 / 密度 / 动效）与播放器、手机版共用同一批 data-* 属性，在这里改过一次就存这台浏览器；没改过时沿用播放器页当时的选择。连接设置只影响这份设计稿的探针，不会写进任何配置文件。"
      />

      <Panel title="主题">
        <div className="ckpis">
          {THEMES.map((t) => (
            <button
              type="button"
              className="ckpi"
              data-act="theme"
              aria-pressed={t.id === ap.theme}
              style={{ cursor: 'pointer', textAlign: 'left' }}
              key={t.id}
              onClick={() => patchPref({ theme: t.id })}
            >
              <span className="ckpi__l">
                <Icon n={t.id === 'linen' ? 'sun' : 'moon'} />
                {t.name} · {t.en}
              </span>
              <span style={{ display: 'flex', gap: '4px', marginTop: '6px' }}>
                {t.sw.map((c) => (
                  <i key={c} style={{ width: '34px', height: '20px', borderRadius: '6px', background: c, border: '1px solid var(--line-strong)' }} />
                ))}
              </span>
            </button>
          ))}
        </div>
      </Panel>

      <Panel title="强调色">
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {ACCENTS.map((a) => (
            <button
              type="button"
              className="ckpi"
              data-act="accent"
              aria-pressed={a.id === ap.accent}
              style={{ cursor: 'pointer', minWidth: '104px' }}
              key={a.id}
              onClick={() => patchPref({ accent: a.id })}
            >
              <span style={{ width: '100%', height: '22px', borderRadius: '8px', background: a.hsl }} />
              <span className="ckpi__d">{a.name}</span>
            </button>
          ))}
        </div>
      </Panel>

      <Panel title="密度与动效">
        <div className="cform__row">
          <label className="cfilt">
            密度
            <select data-act="density" value={ap.density} onChange={(e) => patchPref({ density: e.target.value })}>
              {DENSITY_OPTS.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </label>
          <label className="cfilt">
            动效
            <select data-act="motion" value={ap.motion} onChange={(e) => patchPref({ motion: e.target.value })}>
              {MOTION_OPTS.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="switch"
            role="switch"
            aria-checked={pref.rail === 'min'}
            data-act="rail"
            onClick={() => patchPref({ rail: pref.rail === 'min' ? 'full' : 'min' })}
          >
            <span className="switch__track">
              <span className="switch__thumb" />
            </span>
            <span className="switch__label">侧栏收成图标</span>
          </button>
        </div>
      </Panel>

      <Panel title="连接">
        <div className="cform">
          <label className="field">
            <span className="field__label">模式</span>
            <div className="segmented">
              {([['demo', '演示数据'], ['live', '实连后端']] as const).map(([id, label]) => (
                <button type="button" key={id} className="segmented__btn" data-act="mode" aria-selected={pref.mode === id} onClick={() => setMode(id)}>
                  {label}
                </button>
              ))}
            </div>
            <span className="field__hint">实连会用浏览器直接打下面的地址；跨源要先把本站加进 config.yaml 的 security.allow_origins，否则请求会被 CORS 拒掉。</span>
          </label>

          <label className="field">
            <span className="field__label">API 基址</span>
            <input
              className="field__input mono"
              id="set-base"
              spellCheck={false}
              value={live.connBase}
              onChange={(e) => patchLive({ connBase: e.target.value })}
            />
            <span className="field__hint">端口只有一个来源：config/config.yaml 的 app.apiport（当前 9000）。</span>
          </label>

          <label className="field field-wrap--tool">
            <span className="field__label">Bearer 令牌（仅存这台浏览器的 localStorage）</span>
            <div className="field-wrap field-wrap--tool">
              <Icon n="lock" cls="field__ico" />
              <input
                className="field__input mono"
                id="set-token"
                type={pref.showToken ? 'text' : 'password'}
                placeholder="登录接口返回的 token"
                autoComplete="off"
                spellCheck={false}
                value={live.connToken}
                onChange={(e) => patchLive({ connToken: e.target.value })}
              />
              <button type="button" className="field__tool" data-act="peek" onClick={() => patchPref({ showToken: !pref.showToken })}>
                <Icon n={pref.showToken ? 'eye-off' : 'eye'} />
                <span className="visually-hidden">{pref.showToken ? '隐藏' : '显示'}令牌</span>
              </button>
            </div>
            <span className="field__hint">admin 端点要求 role=admin；没有令牌时会返回 401「请先登录」而不是 403。</span>
          </label>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--primary btn--sm" data-act="save-conn" onClick={saveConn}>
              <Icon n="check" />
              保存连接设置
            </button>
            <button type="button" className="btn btn--ghost btn--sm" data-act="clear-token" onClick={clearToken}>
              <Icon n="trash" />
              清除本地令牌
            </button>
          </div>

          <Why icon="alert">
            「清除本地令牌」不做服务端登出——后端没有 logout 与 refresh 端点（<code>G-14</code>），令牌在 TTL 内仍然有效。
          </Why>
        </div>
      </Panel>
    </>
  );
}
