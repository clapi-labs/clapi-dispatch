import { addDays, bogotaDate, dayStart, JORNADA_CUTOFF_MS, weekStart } from "./week";

/**
 * Cuadre semanal (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»): cada moto le
 * paga a la agencia su parte de lo que generó de lunes a domingo, y tiene hasta
 * el miércoles siguiente a las 06:00 (hora de Colombia) para hacerlo. Pasado
 * ese plazo sin que la central marque «Pagó», no puede conectarse. La consulta y
 * el registro están en `db/weekly-dues.ts`.
 */

/** Del lunes de la semana al miércoles siguiente: 9 días. */
const DEADLINE_DAYS_AFTER_MONDAY = 9;
const DEADLINE_HOUR = 6;

/** Hasta cuándo hay para cuadrar la semana que contiene `ymd`: el miércoles siguiente, 06:00 de Colombia. */
export function duesDeadline(ymd: string): Date {
  // `dayStart` es la 1:30 a. m. (inicio de la jornada): el plazo sigue contando desde la medianoche.
  return new Date(dayStart(addDays(weekStart(ymd), DEADLINE_DAYS_AFTER_MONDAY)).getTime() - JORNADA_CUTOFF_MS + DEADLINE_HOUR * 3600_000);
}

/** El lunes de la última semana cuyo plazo ya venció en `now`. */
export function lastDueWeek(now: Date): string {
  const previous = addDays(weekStart(bogotaDate(now)), -7);
  return now >= duesDeadline(previous) ? previous : addDays(previous, -7);
}

/** El lunes de la semana siguiente: desde ahí cuenta el cuadre cuando se sube por primera vez. */
export function nextWeekStart(now: Date): string {
  return addDays(weekStart(bogotaDate(now)), 7);
}

/**
 * Cómo va el cuadre de una moto en una semana con lo que generó:
 * `open` la semana no ha terminado, `pending` terminó y aún está en plazo,
 * `overdue` se venció sin pagar, `paid` la central marcó «Pagó».
 */
export type DuesStatus = "open" | "pending" | "overdue" | "paid";

export function duesStatus(week: string, paid: boolean, now: Date): DuesStatus {
  if (paid) return "paid";
  if (now < dayStart(addDays(weekStart(week), 7))) return "open";
  return now < duesDeadline(week) ? "pending" : "overdue";
}

/** Lo que recibe la moto que debe un cuadre al escribir «hola». General a propósito: el detalle lo da la central. */
export const DUES_BLOCKED_TEXT =
  "⚠️ No puedes conectarte todavía: tienes pendiente el cuadre de la semana pasada. Comunícate con la central para cuadrar y vuelve a escribir *activo*.";

/** Lo que recibe la moto conectada que se desconecta sola al vencer el plazo (sin pedidos encima). */
export const DUES_DISCONNECTED_TEXT =
  "⚠️ Quedaste desconectado: tienes pendiente el cuadre de la semana pasada. Comunícate con la central para cuadrar y vuelve a escribir *activo*.";

/** Lo que recibe cuando la central marca que pagó y ya no debe nada. */
export const DUES_CLEARED_TEXT = "✅ Quedaste al día con el cuadre. Prende Traccar Client y escribe *activo* para conectarte.";
