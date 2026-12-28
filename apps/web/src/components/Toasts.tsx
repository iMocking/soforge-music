import { Icon } from './Icon';
import type { ToastItem } from '../hooks/useToasts';

export function Toasts({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div className="toast-wrap" id="toastWrap" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.out ? ' is-out' : ''}`}>
          <Icon name={t.icon} />
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
}
