/* 顶栏：console.js:154-175（renderHead）。
   那盏灯的语义是设计稿最硬的一条：演示模式永不点亮成「正常」，颜色之外还有文字与呼吸动画两条通道。 */

import { useRef } from 'react';
import { Icon } from './ui';
import { useLayer } from '../hooks/useLayer';
import { healthTone, type State, type ViewId } from '../store/console';
import { viewTitle } from '../lib/views';

export function TopBar({
  state, view, onRefresh, onGoto, onClearToken,
}: {
  state: State;
  view: ViewId;
  onRefresh: () => void;
  onGoto: (v: ViewId) => void;
  onClearToken: () => void;
}) {
  const { pref, live } = state;
  const h = healthTone(pref, live);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const me = useLayer<HTMLDivElement>({ wrapRef });
  /* 只报形制：原稿回显令牌前 6 位，而 JWT 的前 6 位恒等于 'eyJhbG'——既没用又是不该出现的值，
     改成「长度 + 不回显」，见 apps/console/README.md 的有意修正。 */
  const tok = pref.token ? '已带凭据 · ' + pref.token.length + ' 位（不回显令牌值）' : '未设凭据（admin 端点会 401）';

  return (
    <>
      <div className="crumbs">
        <Icon n="folder" />
        <span>运营后台</span>
        <Icon n="chevron-right" />
        <b>{viewTitle(view)}</b>
      </div>
      <div className="chead__spacer" />

      <span className="envchip" title={'读数来源：' + h.t}>
        <i className="dot" data-state={h.s} />
        {h.label}
      </span>
      <span className="envchip" title="演示用的前端与真后端的端口约定，见 config/config.yaml">
        <Icon n="globe" />
        {pref.mode === 'live' ? '实连' : '离线'} · 9000
      </span>

      <button type="button" className="btn btn--sm btn--ghost" data-act="refresh" onClick={onRefresh}>
        <Icon n="refresh" />
        刷新读数
      </button>

      <span className="cmore" id="me-wrap" ref={wrapRef}>
        <button
          type="button"
          className="envchip envchip--btn"
          data-act="more-me"
          aria-haspopup="true"
          aria-expanded={me.isOpen}
          onClick={me.toggle}
        >
          <Icon n="shield" />
          admin
          <span className="u-sub">{pref.mode === 'live' ? '实连' : '离线'}</span>
          <Icon n="chevron-down" />
        </button>
        <div className={'menu' + (me.isOpen ? ' is-open' : '')} id="menu-me" role="menu" aria-label="当前会话" aria-hidden={!me.isOpen} ref={me.ref}>
          <div className="menu__head">这次会话</div>
          <div className="menu__item" style={{ cursor: 'default' }}>
            <Icon n="shield" />
            <span>
              令牌里的角色 <b>admin</b>
              <br />
              <span className="u-sub">{tok}</span>
            </span>
          </div>
          <div className="menu__sep" />
          <button type="button" className="menu__item" data-act="goto" data-view="settings" onClick={() => onGoto('settings')}>
            <Icon n="palette" />
            外观与连接
          </button>
          <button type="button" className="menu__item" data-act="goto" data-view="diag" onClick={() => onGoto('diag')}>
            <Icon n="slider" />
            请求诊断
          </button>
          <button
            type="button"
            className="menu__item"
            data-act="clear-token"
            onClick={() => {
              me.close();
              onClearToken();
            }}
          >
            <Icon n="logout" />
            清除本地令牌
          </button>
        </div>
      </span>
    </>
  );
}
