import { X, CheckCircle2, AlertTriangle, AlertCircle, Info } from 'lucide-react';
import { useCockpitStore } from '../store/cockpitStore';

export function ToastStack() {
  const toasts = useCockpitStore((s) => s.toasts);
  const dismissToast = useCockpitStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-[380px] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => {
        const color =
          t.kind === 'ok'
            ? 'var(--signal-ok)'
            : t.kind === 'warn'
              ? 'var(--signal-warn)'
              : t.kind === 'err'
                ? 'var(--signal-err)'
                : 'var(--signal-accent)';
        const Icon =
          t.kind === 'ok'
            ? CheckCircle2
            : t.kind === 'warn'
              ? AlertTriangle
              : t.kind === 'err'
                ? AlertCircle
                : Info;
        return (
          <div
            key={t.id}
            className="toast-enter pointer-events-auto flex items-start gap-2 px-3 py-2 rounded-md text-[12px]"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: `1px solid ${color}`,
              color: 'var(--ink-primary)',
              boxShadow: '0 8px 22px rgba(0,0,0,0.32)',
            }}
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" style={{ color }} />
            <span className="flex-1 min-w-0 break-words">{t.text}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(t.id)}
              className="p-0.5 cursor-pointer"
              style={{ color: 'var(--ink-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
