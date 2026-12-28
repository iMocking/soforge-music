/* 三个对话框：index.html:46-91 的骨架 + console.js:1131-1159 的装配。
   开合状态都在 live 里（roleDlg / yamlDlg / keysDlg），所以遮罩、Esc 与切视图的行为能统一由 App 管。 */

import { Fragment, useEffect } from 'react';
import { Icon, Why } from './ui';
import { jsonHighlight } from '../lib/highlight';
import { copyText, yamlFor } from '../lib/io';
import { PROVIDERS } from '../data/fixtures';
import { useLayer } from '../hooks/useLayer';
import { patchLive, setUserRole, type State } from '../store/console';
import { toast } from '../store/toastBus';

function useModal(open: boolean, onClose: () => void) {
  /* 对话框的开合真值在 live 里，layer 自己那一份只是渲染态；Esc 关层时必须回写 live，
     否则遮罩（App 按 live 算 is-open）留着不放行整页交互。 */
  const layer = useLayer<HTMLDivElement>({ onClose });
  const show = layer.open;
  const hide = layer.close;
  useEffect(() => {
    if (open) show();
    else hide();
  }, [open, show, hide]);
  return layer;
}

export function RoleDialog({ state }: { state: State }) {
  const dlg = state.live.roleDlg;
  const shut = () => patchLive({ roleDlg: null });
  const layer = useModal(!!dlg, shut);
  const u = dlg ? state.users.filter((x) => x.id === dlg.id)[0] : undefined;
  const req = dlg ? 'POST /api/v1/admin/users/' + dlg.id + '/role\n{"role":"' + dlg.next + '"}' : '';

  const confirm = () => {
    if (!dlg || !u) return;
    setUserRole(dlg.id, dlg.next === 'admin' ? 'admin' : 'listener');
    shut();
    const after = u.nickname || u.email;
    toast('已将 ' + after + ' 设为 ' + dlg.next + '（库值；旧令牌仍有效）', 'warn', 5000);
  };

  return (
    <div
      className={'dialog' + (layer.isOpen ? ' is-open' : '')}
      id="dlg-role"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dlg-role-t"
      aria-hidden={!layer.isOpen}
      ref={layer.ref}
    >
      <button type="button" className="icon-btn icon-btn--sm dialog__close" data-close onClick={shut} aria-label="取消">
        <Icon n="close" />
      </button>
      <h2 className="dialog__title" id="dlg-role-t">确认变更角色</h2>
      <div className="dialog__body" id="dlg-role-body">
        {dlg && u && (
          <>
            <p>
              把 <b>{u.nickname}</b>（{u.email}）的角色改为 <b>{dlg.next}</b>。
            </p>
            <Why icon="alert">
              写的是库里的 <code>role</code> 列；对方手上已签发的 JWT 不变，要等下次登录才生效或失效（<code>G-5</code>）。提升为 admin 后，对方能对整个 <code>/api/v1/admin/*</code> 下任意方法（rbac.go:63）。
            </Why>
            <pre className="cjson">{jsonHighlight(req)}</pre>
          </>
        )}
      </div>
      <div className="dialog__foot">
        <button type="button" className="btn btn--ghost" data-close onClick={shut}>取消</button>
        <button type="button" className="btn btn--primary" id="dlg-role-ok" data-act="role-confirm" data-autofocus onClick={confirm}>写入库（下次登录生效）</button>
      </div>
    </div>
  );
}

export function YamlDialog({ state }: { state: State }) {
  const name = state.live.yamlDlg;
  const shut = () => patchLive({ yamlDlg: null });
  const layer = useModal(!!name, shut);
  const p = name ? PROVIDERS.filter((x) => x.name === name)[0] : undefined;
  const text = p ? yamlFor(p) : '';

  return (
    <div
      className={'dialog' + (layer.isOpen ? ' is-open' : '')}
      id="dlg-yaml"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dlg-yaml-t"
      aria-hidden={!layer.isOpen}
      ref={layer.ref}
    >
      <button type="button" className="icon-btn icon-btn--sm dialog__close" data-close onClick={shut} aria-label="关闭">
        <Icon n="close" />
      </button>
      <h2 className="dialog__title" id="dlg-yaml-t">配置片段（改文件 + 重启）</h2>
      <div className="dialog__body" id="dlg-yaml-body">
        <p>
          把这段放进 <code>config/config.yaml</code> 的 <code>music.providers</code> 下，然后重启 <code>cmd/api</code>。没有热更新端点，界面上任何开关都不会替你做这一步（<code>G-7</code>）。
        </p>
        <pre className="cjson">{jsonHighlight(text)}</pre>
        <Why icon="info">
          键名必须与 Go <code>App</code>/<code>Providers</code> 结构体 tag 同名；写错不会报错，字段静默是零值。新增音源还要在 <code>internal/music/service.go</code> 的 <code>buildProvider</code> 注册，否则 /sources 与搜索都看不见它。
        </Why>
      </div>
      <div className="dialog__foot">
        <button type="button" className="btn btn--ghost" data-close onClick={shut}>知道了</button>
        <button type="button" className="btn btn--primary" id="dlg-yaml-ok" data-act="copy" data-autofocus onClick={() => copyText(text, '已复制到剪贴板')}>复制这段 yaml</button>
      </div>
    </div>
  );
}

const KEYS: { keys: string[]; plus?: boolean; v: string }[] = [
  { keys: ['/'], v: '聚焦曲库筛选框' },
  { keys: ['[', ']'], v: '上一页 / 下一页' },
  { keys: ['Enter'], v: '打开当前行的详情抽屉' },
  { keys: ['Esc'], v: '关闭抽屉、对话框或菜单' },
  { keys: ['Tab'], v: '在浮层内循环，不会跑到背后的页面' },
  { keys: ['Ctrl', 'Enter'], plus: true, v: '在入库表单里提交' },
  { keys: ['?'], v: '本表' },
];

export function KeysDialog({ state }: { state: State }) {
  const shut = () => patchLive({ keysDlg: false });
  const layer = useModal(state.live.keysDlg, shut);
  return (
    <div
      className={'dialog' + (layer.isOpen ? ' is-open' : '')}
      id="dlg-keys"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dlg-keys-t"
      aria-hidden={!layer.isOpen}
      ref={layer.ref}
    >
      <button type="button" className="icon-btn icon-btn--sm dialog__close" data-close onClick={shut} aria-label="关闭">
        <Icon n="close" />
      </button>
      <h2 className="dialog__title" id="dlg-keys-t">键盘操作</h2>
      <div className="dialog__body">
        <dl className="cdl">
          {KEYS.map((r) => (
            <KeyRow key={r.keys.join('')} keys={r.keys} plus={r.plus} v={r.v} />
          ))}
        </dl>
        <p className="field__hint">
          表格行的选择、排序、筛选都是原生控件，浏览器键盘顺序即视觉顺序；批量条与抽屉的操作没有隐藏手势，全部有可见入口。
        </p>
      </div>
      <div className="dialog__foot">
        <button type="button" className="btn btn--ghost" data-close data-autofocus onClick={shut}>关闭</button>
      </div>
    </div>
  );
}

/* 键位单元：<dt> 里可能有多枚 <kbd>，组合键之间是「+」（稿子写 Ctrl</kbd>+<kbd>Enter），并列键之间是空格 */
function KeyRow({ keys, plus, v }: { keys: string[]; plus?: boolean; v: string }) {
  return (
    <>
      <dt>
        {keys.map((x, i) => (
          <Fragment key={x}>
            {i > 0 ? (plus ? '+' : ' ') : null}
            <kbd>{x}</kbd>
          </Fragment>
        ))}
      </dt>
      <dd>{v}</dd>
    </>
  );
}
