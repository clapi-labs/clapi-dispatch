import type { AppTone } from "@dispatch/shared/domain/courier-app";
import { useId } from "react";

/** Los colores de cada estado, con texto al lado: el color orienta, nunca es la única señal. */
export const TONE: Record<AppTone, string> = {
  new: "border border-line bg-surface text-clapi",
  info: "border border-line bg-surface text-courier-ink",
  ok: "border border-line bg-surface text-ok",
  warn: "border border-line bg-surface text-warn",
  danger: "border border-line bg-surface text-danger",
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

/** Las franjas del logo de Express Cali: curvas que van del rojo oscuro al vivo sobre negro. `wide` es la portada del perfil. */
export function BrandStripes({ wide = false }: { wide?: boolean }) {
  const id = useId();
  const [w, h] = wide ? [360, 96] : [100, 100];
  const bands = wide
    ? ["M-10 -8 C70 34 190 44 370 20 L370 34 C200 60 70 58 -10 26 Z", "M-10 48 C90 82 220 78 370 50 L370 58 C250 92 150 104 60 104 L-10 104 Z", "M370 70 C320 78 280 88 246 104 L282 104 C310 92 340 84 370 80 Z"]
    : ["M12 -4 C32 24 62 34 104 36 L104 48 C62 48 24 40 -4 20 Z", "M-4 40 C24 56 64 58 104 55 L104 60 C70 66 44 78 14 104 L-4 104 Z", "M104 68 C80 72 58 84 42 104 L54 104 C68 90 86 80 104 77 Z"];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--client)" />
          <stop offset="1" stopColor="color-mix(in srgb, var(--client) 45%, black)" />
        </linearGradient>
      </defs>
      <rect width={w} height={h} fill="#141414" />
      {bands.map((d) => (
        <path key={d} d={d} fill={`url(#${id})`} />
      ))}
    </svg>
  );
}

/** El domiciliario, con los colores de su empresa: negro, blanco y un aro del color del cliente (el rojo de Express Cali). */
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
      className={`shrink-0 rounded-full object-cover ring-2 ring-client ${onDark ? "" : "ring-offset-3 ring-offset-surface"}`}
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full font-extrabold tracking-tight text-white ring-2 ring-client ${
        onDark ? "bg-black" : "bg-black ring-offset-3 ring-offset-surface"
      }`}
      style={{ width: size, height: size, fontSize }}
      aria-hidden
    >
      <BrandStripes />
      <span className="relative [text-shadow:0_1px_3px_rgb(0_0_0/0.55)]">{initials}</span>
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
