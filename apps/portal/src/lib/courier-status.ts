import type { CourierStatus } from "@/lib/types";

/**
 * Cómo se ve el estado de una moto en todo el portal: Flota (la tarjeta) y el
 * mapa de Viajes. `color` es el mismo tono, como variable de CSS, para lo que
 * se dibuja fuera de Tailwind (los marcadores del mapa).
 */
export const COURIER_STATUS: Record<CourierStatus, { dot: string; label: string; chip: string; color: string }> = {
  available: { dot: "bg-ok", label: "Libre", chip: "bg-ok-soft text-ok", color: "var(--ok)" },
  busy: { dot: "bg-gold", label: "En un viaje", chip: "bg-gold-soft text-gold-ink", color: "var(--gold)" },
  // Rojo: emergencia marcada por la central o novedad que reportó él (accidente, moto varada).
  paused: { dot: "bg-danger", label: "Emergencia", chip: "bg-danger-soft text-danger", color: "var(--danger)" },
  // Gris: recién agregado o desconectado. Se conecta escribiéndole al bot.
  offline: { dot: "bg-ink-3", label: "Desconectado", chip: "bg-sunken text-ink-3", color: "var(--ink-3)" },
};

/** Sin señal de GPS (en turno, pero sin reportar): gris, como en Flota. */
export const NO_SIGNAL = { dot: "bg-ink-3", label: "Sin señal", chip: "bg-sunken text-ink-3", color: "var(--ink-3)" };
