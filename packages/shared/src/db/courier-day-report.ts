import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";

import type { CourierDayTotals } from "../domain/courier-day-report";
import { addDays, bogotaDate, dayStart } from "../domain/week";
import { db } from "./client";
import { assignments, couriers, settings, trips } from "./schema";

/**
 * Reporte del día a los domiciliarios. Sale solo, todos los días, a la hora que
 * tenga guardada la central (por defecto las 12:00 del mediodía, hora de Cali),
 * con la jornada que cerró esa madrugada a la 1:30.
 * `sendAt`: «HH:MM» de Cali. `lastSent`: la última jornada ya enviada, para no repetirla.
 */
export const COURIER_DAY_REPORT_KEY = "courier_day_report";

export const DEFAULT_REPORT_TIME = "12:00";
/** Antes de las 2:00 a. m. la jornada de ayer apenas acaba de cerrar (1:30). */
const EARLIEST_REPORT_MINUTES = 2 * 60;
/** Colombia no tiene horario de verano. */
const BOGOTA_OFFSET_MS = 5 * 3600_000;

export type CourierDayReportConfig = { sendAt: string; lastSent: string | null };

function minutesOf(time: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** «HH:MM» válida para enviar el reporte: de las 02:00 a las 23:59. */
export function validateReportTime(value: unknown): { sendAt: string } | { error: string } {
  if (typeof value !== "string") return { error: "Escribe la hora como HH:MM." };
  const minutes = minutesOf(value);
  if (minutes === null) return { error: "Escribe la hora como HH:MM." };
  if (minutes < EARLIEST_REPORT_MINUTES) return { error: "El reporte sale desde las 2:00 a. m., cuando la jornada ya cerró." };
  return { sendAt: value };
}

function normalize(value: unknown): CourierDayReportConfig {
  const saved = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const sendAt = typeof saved.sendAt === "string" && "sendAt" in validateReportTime(saved.sendAt) ? saved.sendAt : DEFAULT_REPORT_TIME;
  return { sendAt, lastSent: typeof saved.lastSent === "string" ? saved.lastSent : null };
}

export async function getCourierDayReportConfig(): Promise<CourierDayReportConfig> {
  const [row] = await db.select().from(settings).where(eq(settings.key, COURIER_DAY_REPORT_KEY));
  return normalize(row?.value);
}

/** Cambia la hora del reporte; no toca la última jornada enviada. */
export async function setCourierDayReportTime(sendAt: string): Promise<CourierDayReportConfig> {
  await db
    .insert(settings)
    .values({ key: COURIER_DAY_REPORT_KEY, value: { sendAt, lastSent: null } })
    .onConflictDoUpdate({ target: settings.key, set: { value: sql`jsonb_set(coalesce(${settings.value}, '{}'::jsonb), '{sendAt}', to_jsonb(${sendAt}::text))` } });
  return getCourierDayReportConfig();
}

/** La última jornada ya cerrada en `now`: la de ayer, porque la de hoy cierra mañana a la 1:30. */
function reportableDay(now: Date): string {
  return addDays(bogotaDate(now.getTime()), -1);
}

/**
 * La jornada que toca enviar (desde la hora configurada), ya reclamada: el
 * reclamo es un solo INSERT/UPDATE condicional, así que dos ticks a la vez no la
 * mandan dos veces. Null antes de esa hora o si esa jornada ya se envió.
 */
export async function claimCourierDayReport(now = new Date()): Promise<string | null> {
  const { sendAt } = await getCourierDayReportConfig();
  const local = new Date(now.getTime() - BOGOTA_OFFSET_MS);
  if (local.getUTCHours() * 60 + local.getUTCMinutes() < (minutesOf(sendAt) ?? EARLIEST_REPORT_MINUTES)) return null;
  const day = reportableDay(now);
  const claimed = await db
    .insert(settings)
    .values({ key: COURIER_DAY_REPORT_KEY, value: { sendAt, lastSent: day } })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: sql`jsonb_set(coalesce(${settings.value}, '{}'::jsonb), '{lastSent}', to_jsonb(${day}::text))` },
      setWhere: sql`coalesce(${settings.value}->>'lastSent', '') < ${day}`,
    })
    .returning({ key: settings.key });
  return claimed.length ? day : null;
}

/**
 * Lo de cada moto en la jornada `ymd`, como lo cuenta Finanzas: los entregados
 * (domicilio más recargo por datáfono) y los cancelados con cobro. Sin las
 * motos simuladas.
 */
export async function courierDayTotals(ymd: string): Promise<CourierDayTotals[]> {
  const from = dayStart(ymd);
  const to = dayStart(addDays(ymd, 1));
  const cols = { courierId: couriers.id, name: couriers.name, phone: couriers.phone, simulated: couriers.simulated };
  const [delivered, cancelled] = await Promise.all([
    db
      .select({ ...cols, amount: sql<number>`${trips.deliveryFee} + ${trips.datafonoSurcharge}` })
      .from(assignments)
      .innerJoin(trips, eq(trips.id, assignments.tripId))
      .innerJoin(couriers, eq(couriers.id, assignments.courierId))
      .where(and(eq(trips.status, "delivered"), gte(assignments.deliveredAt, from), lt(assignments.deliveredAt, to))),
    db
      .select({ ...cols, amount: sql<number>`${trips.cancelFee}` })
      .from(assignments)
      .innerJoin(trips, eq(trips.id, assignments.tripId))
      .innerJoin(couriers, eq(couriers.id, assignments.courierId))
      .where(and(eq(trips.status, "cancelled"), isNotNull(trips.cancelFee), gte(trips.cancelledAt, from), lt(trips.cancelledAt, to))),
  ]);
  const byCourier = new Map<number, CourierDayTotals>();
  for (const row of [...delivered, ...cancelled]) {
    if (row.simulated) continue;
    const entry = byCourier.get(row.courierId) ?? { courierId: row.courierId, name: row.name, phone: row.phone, trips: 0, earned: 0 };
    entry.trips += 1;
    entry.earned += Number(row.amount) || 0;
    byCourier.set(row.courierId, entry);
  }
  return [...byCourier.values()].sort((a, b) => b.earned - a.earned);
}
