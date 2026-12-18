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
  return (
    <section className={`rounded-[18px] bg-surface p-4 shadow-[0_1px_3px_rgb(13_11_20/0.05),0_0_0_1px_var(--color-line)] ${className}`}>
      {children}
    </section>
  );
}

export function Avatar({
  name,
  photo,
  size = 40,
  onDark = false,
}: {
  name: string;
  photo: string | null;
  size?: number;
  onDark?: boolean;
}) {
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  const fontSize = Math.max(12, Math.round(size * 0.36));

  return photo ? (
    // eslint-disable-next-line @next/next/no-img-element -- foto pequeña guardada como data URL
    <img
      src={photo}
      alt={name}
      width={size}
      height={size}
      className={`shrink-0 rounded-full object-cover ${onDark ? "ring-2 ring-gold/60" : "ring-2 ring-clapi-soft"}`}
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full font-extrabold tracking-tight ${
        onDark ? "bg-clapi text-white ring-2 ring-gold/60" : "bg-clapi text-white ring-2 ring-clapi-soft"
      }`}
      style={{ width: size, height: size, fontSize }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

/** Una pregunta antes de lo que avisa a otros o no se deshace. */
export function ConfirmSheet({
  text,
  confirmLabel,
  cancelLabel = "Cancelar",
  danger = false,
  busy,
  onConfirm,
  onCancel,
}: {
  text: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-clapi-deep/60 backdrop-blur-[2px]" role="dialog" aria-modal="true" onClick={onCancel}>
      <div
        className="mx-auto w-full max-w-md rounded-t-[24px] bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-line" aria-hidden />
        <p className="mb-5 text-[15px] font-semibold leading-relaxed text-ink">{text}</p>
        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="ease-ui h-12 flex-1 rounded-2xl bg-sunken text-sm font-bold text-ink-2 active:scale-[0.98]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`ease-ui h-12 flex-1 rounded-2xl text-sm font-bold text-white active:scale-[0.98] disabled:opacity-60 ${
              danger ? "bg-danger" : "bg-clapi"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
