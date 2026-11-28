/**
 * El horario en que se reciben servicios (docs/BOT.md, «Horario»): una hora de
 * inicio para todos y una hora límite por restaurante, igual todos los días.
 * Las horas son de Cali y se guardan como "HH:MM" en 24 horas.
 *
 * La hora límite puede pasar la medianoche: con inicio a las 10:00 y límite a
 * la 01:30, se recibe de 10:00 a 23:59 y de 00:00 a 01:29.
 */

export type ServiceHours = {
  /** Desde qué hora se reciben servicios, para todos los restaurantes. */
  opensAt: string;
  /** La hora límite de un restaurante que no tiene una propia. */
  defaultDeadline: string;
};

export const DEFAULT_SERVICE_HOURS: ServiceHours = { opensAt: "10:00", defaultDeadline: "23:30" };

/** Minutos antes de la hora límite en que sale el recordatorio. */
export const CLOSING_REMINDER_MINUTES = 10;

/** Desde qué hora (5:00 a. m.) fuera de horario ya es la mañana y no la noche anterior. */
const MORNING_FROM_MINUTES = 5 * 60;

/** Colombia no cambia de hora: Cali siempre es UTC−5. */
const CALI_OFFSET_MINUTES = -5 * 60;
const DAY = 24 * 60;
const MINUTE_MS = 60_000;

/** "HH:MM" (24 horas) a minutos desde la medianoche; null si no es una hora. */
export function parseClock(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** La misma hora, siempre como "HH:MM"; null si no es una hora. */
export function normalizeClock(value: unknown): string | null {
  const minutes = parseClock(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Como se le dice a una persona: "10:00 a. m.", "11:30 p. m.", "12:00 m.". */
export function formatClock(value: string): string {
  const minutes = parseClock(value) ?? 0;
  const h = Math.floor(minutes / 60);
  const mm = String(minutes % 60).padStart(2, "0");
  if (minutes === 12 * 60) return "12:00 m.";
  const suffix = h < 12 ? "a. m." : "p. m.";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${suffix}`;
}

/** Minutos desde la medianoche en Cali. */
function caliMinutes(now: Date) {
  const utc = Math.floor(now.getTime() / MINUTE_MS);
  return (((utc + CALI_OFFSET_MINUTES) % DAY) + DAY) % DAY;
}

/** El último momento en que abrió (la hora de inicio de hoy o, si todavía no
 *  llega, la de ayer). Cada apertura empieza una jornada nueva. */
export function lastOpening(now: Date, opensAt: string): Date {
  return lastClock(now, parseClock(opensAt) ?? 0);
}

/** La última vez que el reloj de Cali marcó esa hora (minutos desde la medianoche). */
function lastClock(now: Date, minutes: number): Date {
  const since = (caliMinutes(now) - minutes + DAY) % DAY;
  const at = new Date(now.getTime() - since * MINUTE_MS);
  at.setUTCSeconds(0, 0);
  return at;
}

/**
 * Cuántos minutos le quedan a la jornada antes de la hora límite, contando
 * desde la apertura. Null si está fuera de horario. Si el límite es igual a
 * la apertura, se recibe todo el día.
 */
export function minutesLeft(now: Date, hours: { opensAt: string; deadline: string }): number | null {
  const open = parseClock(hours.opensAt) ?? 0;
  const close = parseClock(hours.deadline) ?? open;
  const length = (close - open + DAY) % DAY || DAY;
  const elapsed = (caliMinutes(now) - open + DAY) % DAY;
  return elapsed < length ? length - elapsed : null;
}

export function isOpen(now: Date, hours: { opensAt: string; deadline: string }) {
  return minutesLeft(now, hours) !== null;
}

/**
 * El aviso de fuera de horario no se repite en la misma noche: si ya se le dio
 * después de la última apertura, solo vuelve a salir desde la madrugada
 * (`MORNING_FROM_MINUTES`). Quien escribe en la mañana, antes de abrir, lo
 * recibe otra vez («te esperamos hoy») aunque lo haya recibido la noche anterior.
 */
export function closedNoticeDue(now: Date, opensAt: string, lastNoticeAt: Date | null) {
  if (!lastNoticeAt) return true;
  const since = Math.max(lastOpening(now, opensAt).getTime(), lastClock(now, MORNING_FROM_MINUTES).getTime());
  return lastNoticeAt.getTime() < since;
}

/** Lo que responde el bot fuera de horario. Antes de abrir, en la mañana, es
 *  «hoy»; de noche y de madrugada, «mañana». */
export function closedMessage(now: Date, opensAt: string) {
  const morning = caliMinutes(now) >= MORNING_FROM_MINUTES && caliMinutes(now) < (parseClock(opensAt) ?? 0);
  return `A esta hora ya no recibimos servicios para tu restaurante 🙏 Te esperamos ${morning ? "hoy" : "mañana"} desde las ${formatClock(opensAt)}`;
}

/** El recordatorio a quien tiene un pedido a medio armar cerca del cierre. La
 *  hora ya termina en punto («p. m.»), así que no se le pone otro. */
export function closingReminderMessage(deadline: string) {
  return `⏰ Recibimos servicios hasta las ${formatClock(deadline)} Confirma tu pedido antes de esa hora o ya no lo podremos recibir 🙏`;
}

/**
 * El horario propio de una zona de servicio (docs/DIRECCIONES-Y-ZONAS.md,
 * «Horario por zona»). Va dentro del horario del restaurante: el restaurante
 * puede pedir, pero una entrega en esta zona solo se toma de `opensAt` a
 * `closesAt` (puede pasar la medianoche). Sin las dos horas, la zona no tiene
 * horario propio y siempre está abierta.
 */
export type ZoneHours = { opensAt: string | null; closesAt: string | null };

export function hasZoneHours(zone: ZoneHours): zone is { opensAt: string; closesAt: string } {
  return parseClock(zone.opensAt) !== null && parseClock(zone.closesAt) !== null;
}

/** Si una entrega en esta zona se toma ahora. */
export function zoneOpen(now: Date, zone: ZoneHours): boolean {
  return !hasZoneHours(zone) || isOpen(now, { opensAt: zone.opensAt, deadline: zone.closesAt });
}

/** Las dos horas de una zona tal como llegan del portal: las dos o ninguna. */
export function validateZoneHours(opensAt: unknown, closesAt: unknown): ZoneHours | { error: string } {
  const blank = (v: unknown) => v == null || (typeof v === "string" && !v.trim());
  if (blank(opensAt) && blank(closesAt)) return { opensAt: null, closesAt: null };
  const open = normalizeClock(opensAt);
  const close = normalizeClock(closesAt);
  if (!open || !close) return { error: "El horario de la zona necesita las dos horas (desde y hasta), o ninguna" };
  if (open === close) return { error: "La hora de inicio y la de cierre de la zona no pueden ser la misma" };
  return { opensAt: open, closesAt: close };
}

/** Al restaurante, por las entregas en zonas que a esta hora no se atienden. */
export function zoneClosedText(zones: { name: string; opensAt: string; closesAt: string }[]): string | null {
  if (!zones.length) return null;
  const lines = zones.map((z) => `a ${z.name} llegamos de ${formatClock(z.opensAt)} a ${formatClock(z.closesAt)}`);
  const list = lines.length === 1 ? lines[0] : `${lines.slice(0, -1).join(", ")} y ${lines.at(-1)}`;
  // La hora ya termina en punto («p. m.»): no se le pone otro.
  return `Qué pena, a esta hora no puedo tomar ese domicilio 🙏 ${list[0].toUpperCase()}${list.slice(1)}`;
}
