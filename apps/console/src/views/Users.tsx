/* 用户与角色：console.js:555-579（vUsers）。
   这块只有一件事能做（POST /admin/users/:userId/role），两条 banner 说的是它的两个后果。 */

import { Banner, CTitle, DemoChip, Icon, NeedBtn, Panel } from '../components/ui';
import { NOW } from '../data/fixtures';
import { ago } from '../lib/format';
import { patchLive, type State } from '../store/console';

const HEADS = ['用户', '角色', '邮箱验证', '注册于', '最近登录', '动作'];

export function UsersView({ state }: { state: State }) {
  const { pref, users } = state;
  return (
    <>
      <CTitle
        t="用户与角色"
        d="这块只有一件事能做：POST /api/v1/admin/users/:userId/role。列表、搜索、封禁、令牌吊销都没有端点，下面的表是演示装配。"
        acts={[{ t: '重读（无列表端点）', icon: 'refresh', gap: 'G-4' }]}
      />

      <Banner tone="danger" icon="alert" title="改角色不等于改已签发的令牌">
        JWT 是 HS256 无状态，TTL 默认 3600s。降级 admin 后，对方手上的旧令牌在这一小时内仍然带着 admin 声明； RBAC 读的是 token 里的 role，不是库里的实时值（rbac.go:39）。提升同理要等下次登录。
      </Banner>
      <Banner tone="warn" icon="shield" title="第一个 admin 从 admin_emails 引导">
        新用户落库一律 listener，而改角色本身需要 admin。config 里 admin_emails 默认为空数组时，后台谁都进不去——上线前必须填运维邮箱（或临时用 SOFORGE_ADMIN_EMAILS）。
      </Banner>

      <Panel title="用户" extra={<DemoChip gap="G-4" label="演示数据 · 无用户列表端点" motion={pref.motion} />}>
        <div className="cscroll" style={{ maxHeight: 'none' }}>
          <table className="wt">
            <thead>
              <tr>
                {HEADS.map((h) => (
                  <th data-static key={h}>
                    <span>{h}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="u-main">
                    <b>{u.nickname || '（未命名）'}</b>
                    <span>{u.email}</span>
                  </td>
                  <td>
                    {u.role === 'admin' ? (
                      <span className="badge badge--accent">
                        <Icon n="shield" />
                        admin
                      </span>
                    ) : (
                      <span className="badge">
                        <Icon n="user" />
                        listener
                      </span>
                    )}
                    {u.via && (
                      <div className="u-id" style={{ marginTop: '3px' }}>
                        经 {u.via}
                      </div>
                    )}
                  </td>
                  <td>
                    {u.emailVerified ? (
                      <span className="badge badge--ok">
                        <Icon n="verified" />
                        已验证
                      </span>
                    ) : (
                      <span className="badge badge--warn">
                        <Icon n="alert" />
                        未验证
                      </span>
                    )}
                  </td>
                  <td className="u-id">{u.createdAt.slice(0, 10)}</td>
                  <td className="u-id">{ago(u.lastLoginAt, NOW.getTime())}</td>
                  <td className="u-ctl">
                    <button
                      type="button"
                      className="btn btn--sm btn--ghost"
                      data-act="role"
                      onClick={() => patchLive({ roleDlg: { id: u.id, next: u.role === 'admin' ? 'listener' : 'admin' } })}
                    >
                      <Icon n="shield" />
                      {u.role === 'admin' ? '降为 listener' : '提升为 admin'}
                    </button>
                    <NeedBtn gap="G-5" cls="btn btn--sm btn--quiet" icon="ban" title="无封禁与吊销端点">封禁</NeedBtn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
