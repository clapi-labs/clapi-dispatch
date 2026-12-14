import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";

import type { CourierDayTotals } from "../domain/courier-day-report";
import { addDays, bogotaDate, dayStart } from "../domain/week";
import { db } from "./client";
import { assignments, couriers, settings, trips } from "./schema";

/**
 * Reporte del día a los domiciliarios (Finanzas). `auto`: el bot lo manda solo
 * a la 1:00 a. m. `lastSent`: la última jornada ya enviada sola, para no repetirla.
 */
export const COURIER_DAY_REPORT_KEY = "courier_day_report";

/** Se manda a la 1:00 a. m., media hora antes del corte de la jornada (1:30). */
const SEND_BEFORE_CUTOFF_MS = 30 * 60_000;

/** La última jornada que ya toca reportar en `now`: desde la 1:00 a. m., la que está por cerrar. */
function reportableDay(now: Date): string {
  return addDays(bogotaDate(now.getTime() + SEND_BEFORE_CUTOFF_MS), -1);
}

export type CourierDayReportConfig = { auto: boolean; lastSent: string | null };

function normalize(value: unknown): CourierDayReportConfig {
  const saved = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { auto: saved.auto === true, lastSent: typeof saved.lastSent === "string" ? saved.lastSent : null };
}

export async function getCourierDayReportConfig(): Promise<CourierDayReportConfig> {
  const [row] = await db.select().from(settings).where(eq(settings.key, COURIER_DAY_REPORT_KEY));
  return normalize(row?.value);
}

/**
 * Prende o apaga el envío solo. Al prenderlo se da por enviada la jornada
 * anterior: el primero sale al próximo cierre, no apenas se prende.
 */
export async function setCourierDayReportAuto(auto: boolean, now = new Date()): Promise<CourierDayReportConfig> {
  const current = await getCourierDayReportConfig();
  const yesterday = reportableDay(now);
  const value: CourierDayReportConfig = { auto, lastSent: auto && (!current.lastSent || current.lastSent < yesterday) ? yesterday : current.lastSent };
  await db.insert(settings).values({ key: COURIER_DAY_REPORT_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  return value;
}

/**
 * La jornada que toca enviar sola (a la 1:00 a. m.), ya reclamada (UPDATE condicional: dos ticks
 * a la vez no la mandan dos veces). Null si está apagado o ya se envió.
 */
export async function claimCourierDayReport(now = new Date()): Promise<string | null> {
  const day = reportableDay(now);
  const claimed = await db
    .update(settings)
    .set({ value: sql`jsonb_set(${settings.value}, '{lastSent}', to_jsonb(${day}::text))` })
    .where(and(eq(settings.key, COURIER_DAY_REPORT_KEY), sql`(${settings.value}->>'auto')::boolean is true`, sql`coalesce(${settings.value}->>'lastSent', '') < ${day}`))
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
