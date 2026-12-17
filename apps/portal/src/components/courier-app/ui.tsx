import type { AppTone } from "@dispatch/shared/domain/courier-app";

/** Los colores de cada estado, con texto al lado: el color orienta, nunca es la única señal. */
export const TONE: Record<AppTone, string> = {
  new: "bg-clapi-soft text-clapi",
  info: "bg-courier-soft text-courier-ink",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
};

export function Pill({ tone, children }: { tone: AppTone; children: React.ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-bold ${TONE[tone]}`}>{children}</span>;
}

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-line bg-surface p-4 shadow-sm ${className}`}>{children}</section>;
}

export function Avatar({ name, photo, size = 48 }: { name: string; photo: string | null; size?: number }) {
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  return photo ? (
    // eslint-disable-next-line @next/next/no-img-element -- foto pequeña guardada como data URL
    <img src={photo} alt="" width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
  ) : (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-clapi-soft font-bold text-clapi" style={{ width: size, height: size }} aria-hidden>
      {initials}
    </span>
  );
}

/** Una pregunta antes de lo que avisa a otros o no se deshace. */
export function ConfirmSheet({ text, confirmLabel, cancelLabel = "Cancelar", busy, onConfirm, onCancel }: { text: string; confirmLabel: string; cancelLabel?: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/40" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="mx-auto w-full max-w-md rounded-t-3xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
        <p className="mb-4 text-base font-semibold">{text}</p>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="h-12 flex-1 rounded-xl bg-sunken text-sm font-semibold text-ink-2">
            {cancelLabel}
          </button>
          <button type="button" disabled={busy} onClick={onConfirm} className="h-12 flex-1 rounded-xl bg-clapi text-sm font-semibold text-white disabled:opacity-60">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
