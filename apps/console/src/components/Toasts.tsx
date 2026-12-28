/* 提示条容器：index.html:94 的 #toasts + console.js:89-99 的 toast()。
   用 aria-live 而不是抢焦点；bad 走 role="alert"，其余 status。 */

import { Icon } from './ui';
import { useToasts } from '../store/toastBus';

export function Toasts() {
  const items = useToasts();
  return (
    <div className="toast-wrap" id="toasts" role="status" aria-live="polite" aria-atomic="false">
      {items.map((t) => (
        <div key={t.id} className={'toast' + (t.kind ? ' toast--' + t.kind : '') + (t.isOut ? ' is-out' : '')} role={t.kind === 'bad' ? 'alert' : 'status'}>
          <Icon n={t.kind === 'bad' || t.kind === 'warn' ? 'alert' : 'check'} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}
