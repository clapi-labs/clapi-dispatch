/**
 * El horario en que se reciben servicios (docs/BOT.md, «Horario»): una hora de
 * inicio para todos y una hora límite por restaurante. Puede cambiar según el
 * día de la semana (`ServiceSchedule`); el resto del código trabaja con el
 * horario del momento (`ServiceHours`, ver `hoursAt`).
 * Las horas son de Cali y se guardan como "HH:MM" en 24 horas.
 *
 * La hora límite puede pasar la medianoche: con inicio a las 10:00 y límite a
 * la 01:30, se recibe de 10:00 a 23:59 y de 00:00 a 01:29.
 */

import { parseYmd, weekdayIndex } from "./week";

export type ServiceHours = {
  /** Desde qué hora se reciben servicios, para todos los restaurantes. */
  opensAt: string;
  /** La hora límite de un restaurante que no tiene una propia. */
  defaultDeadline: string;
};

export const DEFAULT_SERVICE_HOURS: ServiceHours = { opensAt: "10:00", defaultDeadline: "23:30" };

/**
 * El horario que rige ahora (`hoursAt`). `closed`: no hay una jornada abierta
 * (fuera de horario, o un día sin servicio) y `opensAt` es el de la próxima
 * apertura, que cae el día `reopens.date`.
 */
export type ServiceHoursNow = ServiceHours & { closed?: boolean; reopens?: { date: string; opensAt: string } };

/** El horario de unos días de la semana (0 = lunes … 6 = domingo, como en `domain/week.ts`). */
export type DaySchedule = ServiceHours & { days: number[] };

/**
 * Una fecha con horario especial (1 de enero, 24 de diciembre…): vale en vez
 * del horario de ese día de la semana. `yearly`: se repite cada año en esa fecha.
 * `notified`: cuándo y a cuántos restaurantes se les avisó (botón de la central).
 */
export type SpecialDate = ServiceHours & {
  /** `YYYY-MM-DD`. */
  date: string;
  yearly?: boolean;
  /** Para qué es («Navidad»); sale en el aviso a los restaurantes. */
  label?: string;
  /** Ese día no hay servicio (1 de enero): las horas no cuentan. */
  closed?: boolean;
  notified?: { at: string; sent: number; skipped: number };
};

/**
 * El horario guardado: el general y, aparte, los días que tienen el suyo
 * («martes y jueves de tal a tal hora y el resto de tal a tal») y las fechas
 * especiales. Manda la fecha especial, luego el día de la semana y, si no hay,
 * el general. El día es el de calendario en que abre: lo que pasa después de
 * la medianoche sigue el horario del día que abrió.
 */
export type ServiceSchedule = ServiceHours & { byDay: DaySchedule[]; special: SpecialDate[] };

/** Lo mismo con los grupos opcionales: lo que reciben las funciones que solo leen el horario. */
export type ScheduleInput = ServiceHours & { byDay?: DaySchedule[]; special?: SpecialDate[] };

export const DEFAULT_SERVICE_SCHEDULE: ServiceSchedule = { ...DEFAULT_SERVICE_HOURS, byDay: [], special: [] };

const SPECIAL_LABEL_MAX = 60;

const MONTH_NAMES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"] as const;

const WEEKDAY_NAMES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] as const;

/** Minutos antes de la hora límite en que sale el recordatorio. */
export const CLOSING_REMINDER_MINUTES = 10;

/** Desde qué hora (05:00) fuera de horario ya es la mañana y no la noche anterior. */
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

/** Como se le dice a una persona, en 24 horas: "10:00", "23:30", "01:30". */
export function formatClock(value: string): string {
  const minutes = parseClock(value) ?? 0;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Minutos desde la medianoche en Cali. */
function caliMinutes(now: Date) {
  const utc = Math.floor(now.getTime() / MINUTE_MS);
  return (((utc + CALI_OFFSET_MINUTES) % DAY) + DAY) % DAY;
}

/** `YYYY-MM-DD` del día que lleva ese número de días desde 1970-01-01. */
function ymdOfDayNumber(n: number): string {
  return new Date(n * DAY * MINUTE_MS).toISOString().slice(0, 10);
}

/** El horario de un día de la semana (0 = lunes … 6 = domingo). */
export function hoursOnDay(schedule: ScheduleInput, weekday: number): ServiceHours {
  const group = schedule.byDay?.find((g) => g.days.includes(weekday));
  return { opensAt: group?.opensAt ?? schedule.opensAt, defaultDeadline: group?.defaultDeadline ?? schedule.defaultDeadline };
}

/** ¿Esta fecha especial cae en ese día (`YYYY-MM-DD`)? */
export function matchesDate(special: Pick<SpecialDate, "date" | "yearly">, ymd: string): boolean {
  return special.date === ymd || (!!special.yearly && special.date.slice(5) === ymd.slice(5));
}

/** La fecha especial de un día, si la hay. Una fecha exacta le gana a una que se repite cada año. */
export function specialOn(schedule: ScheduleInput, ymd: string): SpecialDate | null {
  const matches = (schedule.special ?? []).filter((s) => matchesDate(s, ymd));
  return matches.find((s) => s.date === ymd) ?? matches[0] ?? null;
}

/** ¿Ese día (`YYYY-MM-DD`) no hay servicio, por una fecha especial? */
export function closedOnDate(schedule: ScheduleInput, ymd: string): boolean {
  return !!specialOn(schedule, ymd)?.closed;
}

/**
 * El horario de un día de calendario (`YYYY-MM-DD`): el de su fecha especial, si
 * la tiene, o el de su día de la semana (también el de un día sin servicio:
 * `closedOnDate` dice si abre).
 */
export function hoursOnDate(schedule: ScheduleInput, ymd: string): ServiceHours {
  const special = specialOn(schedule, ymd);
  return special && !special.closed ? { opensAt: special.opensAt, defaultDeadline: special.defaultDeadline } : hoursOnDay(schedule, weekdayIndex(ymd));
}

/** Cuánto dura la jornada de un horario, en minutos (igual inicio y límite: todo el día). */
function lengthOf(hours: ServiceHours) {
  const open = parseClock(hours.opensAt) ?? 0;
  return ((parseClock(hours.defaultDeadline) ?? open) - open + DAY) % DAY || DAY;
}

/**
 * El horario que rige en este momento: el de la jornada en curso (la de hoy si
 * ya abrió o, antes de abrir, la de ayer mientras no pasen 24 horas desde que
 * abrió). Si esa jornada ya pasó su hora límite por defecto, `reopens` dice
 * cuándo es la próxima apertura (un restaurante con una hora límite propia
 * puede seguir abierto). Si no hay ninguna jornada (fuera de horario, o un día
 * sin servicio), rige el de la próxima apertura, con `closed`.
 */
export function hoursAt(schedule: ScheduleInput, now: Date): ServiceHoursNow {
  const utc = Math.floor(now.getTime() / MINUTE_MS);
  const dayNumber = Math.floor((utc + CALI_OFFSET_MINUTES) / DAY);
  const minutes = caliMinutes(now);
  const ymd = (offset: number) => ymdOfDayNumber(dayNumber + offset);
  const opens = (hours: ServiceHours) => parseClock(hours.opensAt) ?? 0;
  const todayOpen = !closedOnDate(schedule, ymd(0));
  const today = hoursOnDate(schedule, ymd(0));
  const yesterday = hoursOnDate(schedule, ymd(-1));

  const current =
    todayOpen && minutes >= opens(today)
      ? { hours: today, elapsed: minutes - opens(today) }
      : !closedOnDate(schedule, ymd(-1)) && minutes < opens(yesterday)
        ? { hours: yesterday, elapsed: minutes + DAY - opens(yesterday) }
        : null;
  if (current && current.elapsed < lengthOf(current.hours)) return current.hours;

  // La próxima apertura: hoy si todavía no abre y hay servicio; si no, el siguiente día con servicio (tope de un año).
  let offset = todayOpen && minutes < opens(today) ? 0 : 1;
  while (offset < 366 && closedOnDate(schedule, ymd(offset))) offset++;
  const next = hoursOnDate(schedule, ymd(offset));
  const reopens = { date: ymd(offset), opensAt: next.opensAt };
  return current ? { ...current.hours, reopens } : { ...next, closed: true, reopens };
}

/** Las fechas especiales válidas, por fecha: lo inválido y las fechas repetidas se descartan. */
function normalizeSpecial(raw: unknown, fallback: ServiceHours): SpecialDate[] {
  const out: SpecialDate[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const s = (item ?? {}) as Record<string, unknown>;
    const closed = s.closed === true;
    const opensAt = normalizeClock(s.opensAt) ?? (closed ? fallback.opensAt : null);
    const defaultDeadline = normalizeClock(s.defaultDeadline) ?? (closed ? fallback.defaultDeadline : null);
    const date = typeof s.date === "string" && parseYmd(s.date) ? s.date : null;
    if (!opensAt || !defaultDeadline || !date) continue;
    const yearly = s.yearly === true;
    if (out.some((o) => o.date === date && !!o.yearly === yearly)) continue;
    const label = typeof s.label === "string" ? s.label.trim().slice(0, SPECIAL_LABEL_MAX) : "";
    const n = (s.notified ?? null) as Record<string, unknown> | null;
    const notified =
      n && typeof n.at === "string" && Number.isFinite(Date.parse(n.at)) && Number.isInteger(n.sent) && Number.isInteger(n.skipped)
        ? { at: n.at, sent: n.sent as number, skipped: n.skipped as number }
        : undefined;
    out.push({ date, opensAt, defaultDeadline, ...(closed ? { closed } : {}), ...(yearly ? { yearly } : {}), ...(label ? { label } : {}), ...(notified ? { notified } : {}) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Lo que llega del portal o de la base, ya limpio: lo inválido se descarta. */
export function normalizeSchedule(value: unknown): ServiceSchedule {
  const saved = (value ?? {}) as Partial<Record<keyof ServiceSchedule, unknown>>;
  const byDay: DaySchedule[] = [];
  const taken = new Set<number>();
  for (const raw of Array.isArray(saved.byDay) ? saved.byDay : []) {
    const group = (raw ?? {}) as Record<string, unknown>;
    const opensAt = normalizeClock(group.opensAt);
    const defaultDeadline = normalizeClock(group.defaultDeadline);
    const days = (Array.isArray(group.days) ? group.days : []).filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6 && !taken.has(d));
    if (!opensAt || !defaultDeadline || !days.length) continue;
    days.forEach((d) => taken.add(d));
    byDay.push({ days: [...new Set(days)].sort((a, b) => a - b), opensAt, defaultDeadline });
  }
  const general = {
    opensAt: normalizeClock(saved.opensAt) ?? DEFAULT_SERVICE_HOURS.opensAt,
    defaultDeadline: normalizeClock(saved.defaultDeadline) ?? DEFAULT_SERVICE_HOURS.defaultDeadline,
  };
  return { ...general, byDay, special: normalizeSpecial(saved.special, general) };
}

/** Revisa el horario que manda el portal; a diferencia de `normalizeSchedule`, avisa qué está mal. */
export function validateSchedule(body: unknown): { schedule: ServiceSchedule } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!normalizeClock(b.opensAt)) return { error: "La hora de inicio no es válida" };
  if (!normalizeClock(b.defaultDeadline)) return { error: "La hora límite no es válida" };
  if (b.byDay !== undefined && !Array.isArray(b.byDay)) return { error: "Los horarios por día no son válidos" };
  const groups = (b.byDay ?? []) as unknown[];
  const taken = new Set<number>();
  for (const raw of groups) {
    const group = (raw ?? {}) as Record<string, unknown>;
    const days = Array.isArray(group.days) ? group.days : [];
    if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return { error: "Cada horario por día necesita al menos un día" };
    if (!normalizeClock(group.opensAt) || !normalizeClock(group.defaultDeadline)) return { error: "Cada horario por día necesita su hora de inicio y su hora límite" };
    for (const d of days as number[]) {
      if (taken.has(d)) return { error: `${capitalize(WEEKDAY_NAMES[d])} está en dos horarios: déjalo en uno solo` };
      taken.add(d);
    }
  }
  if (b.special !== undefined && !Array.isArray(b.special)) return { error: "Las fechas especiales no son válidas" };
  const dates = new Set<string>();
  for (const raw of (b.special ?? []) as unknown[]) {
    const item = (raw ?? {}) as Record<string, unknown>;
    if (typeof item.date !== "string" || !parseYmd(item.date)) return { error: "Cada fecha especial necesita una fecha válida" };
    if (item.closed !== true && (!normalizeClock(item.opensAt) || !normalizeClock(item.defaultDeadline))) return { error: "Cada fecha especial necesita su hora de inicio y su hora límite, o marcarse sin servicio" };
    const key = `${item.date}|${item.yearly === true}`;
    if (dates.has(key)) return { error: `El ${item.date} está dos veces en las fechas especiales` };
    dates.add(key);
  }
  return { schedule: normalizeSchedule(body) };
}

const capitalize = (text: string) => text[0].toUpperCase() + text.slice(1);

/**
 * La fecha en que cae esa fecha especial: la suya, o la próxima en que se repite
 * (`today` y después) si es de cada año.
 */
export function nextOccurrence(special: Pick<SpecialDate, "date" | "yearly">, today: string): string {
  if (!special.yearly) return special.date;
  const year = Number(today.slice(0, 4));
  const monthDay = special.date.slice(5);
  for (const y of [year, year + 1]) {
    const candidate = `${y}-${monthDay}`;
    if (parseYmd(candidate) && candidate >= today) return candidate;
  }
  return special.date;
}

/** «jueves 24 de diciembre». */
export function describeDate(ymd: string): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  return `${WEEKDAY_NAMES[weekdayIndex(ymd)]} ${p.d} de ${MONTH_NAMES[p.m - 1]}`;
}

/** El aviso a los restaurantes por un horario especial, para el día `ymd` en que cae. */
export function specialDateNotice(special: SpecialDate, ymd: string): string {
  const why = special.label ? ` por ${special.label}` : "";
  if (special.closed) return `📅 Horario especial${why}: el ${describeDate(ymd)} no recibimos servicios. ¡Gracias por entender!`;
  return `📅 Horario especial${why}: el ${describeDate(ymd)} recibimos servicios de ${formatClock(special.opensAt)} a ${formatClock(special.defaultDeadline)}. ¡Te esperamos!`;
}

/** Los días de un horario, dichos como se leen: «lunes a jueves», «martes y jueves», «sábado». */
export function describeDays(days: number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const names = sorted.map((d) => WEEKDAY_NAMES[d]);
  if (sorted.length === 1) return names[0];
  const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (consecutive && sorted.length >= 3) return `${names[0]} a ${names.at(-1)}`;
  return `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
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
export function minutesLeft(now: Date, hours: { opensAt: string; deadline: string; closed?: boolean }): number | null {
  if (hours.closed) return null;
  const open = parseClock(hours.opensAt) ?? 0;
  const close = parseClock(hours.deadline) ?? open;
  const length = (close - open + DAY) % DAY || DAY;
  const elapsed = (caliMinutes(now) - open + DAY) % DAY;
  return elapsed < length ? length - elapsed : null;
}

export function isOpen(now: Date, hours: { opensAt: string; deadline: string; closed?: boolean }) {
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
 *  «hoy»; de noche y de madrugada, «mañana». Si no se abre hasta dentro de dos
 *  días o más (un día sin servicio), se dice la fecha. */
export function closedMessage(now: Date, opensAt: string, reopens?: { date: string; opensAt: string }) {
  const clock = reopens?.opensAt ?? opensAt;
  const dayNumber = Math.floor((Math.floor(now.getTime() / MINUTE_MS) + CALI_OFFSET_MINUTES) / DAY);
  if (reopens && reopens.date > ymdOfDayNumber(dayNumber + 1)) {
    return `A esta hora ya no recibimos servicios. Te esperamos el ${describeDate(reopens.date)} desde las ${formatClock(clock)}.`;
  }
  const morning = caliMinutes(now) >= MORNING_FROM_MINUTES && caliMinutes(now) < (parseClock(clock) ?? 0) && (!reopens || reopens.date === ymdOfDayNumber(dayNumber));
  return `A esta hora ya no recibimos servicios. Te esperamos ${morning ? "hoy" : "mañana"} desde las ${formatClock(clock)}.`;
}

/** El recordatorio a quien tiene un pedido a medio armar cerca del cierre. */
export function closingReminderMessage(deadline: string) {
  return `⏰ Recibimos servicios hasta las ${formatClock(deadline)}. Confirma tu pedido antes de esa hora o ya no lo podremos recibir`;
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
  return `Qué pena, a esta hora no puedo tomar ese domicilio. ${list[0].toUpperCase()}${list.slice(1)}.`;
}
