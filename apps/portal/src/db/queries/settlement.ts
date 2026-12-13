import { and, eq, gte, inArray, isNotNull, lt, type SQL } from "drizzle-orm";

import { courierAdjustmentsOfWeek, db, getDuesStart, schema, weekPayments } from "@dispatch/shared/db";
import { duesStatus } from "@dispatch/shared/domain/weekly-dues";

import { AGENCY_RATE, byDay, onDay, summarize, type DeliveredRow } from "@/lib/settlement-calc";
import type { CourierAdjustment, Settlement, SettlementRow } from "@/lib/types";
import { bogotaDate, dayStart, weekRange } from "@/lib/week";

/**
 * El cierre, desde los viajes entregados y los cancelados con cobro (hora de
 * Colombia, lunes a domingo).
 * Solo importan los domicilios: lo que el cliente le paga al restaurante y lo
 * que se le devuelve no es de la agencia.
 *
 * - **Total generado**: la suma de los domicilios (`deliveryFee`) más los
 *   recargos por datáfono (`datafonoSurcharge`).
 * - **Para la agencia**: su porcentaje sobre ese total (`AGENCY_RATE`).
 * - **Por moto**: viajes, lo que generó y la parte de la agencia; en la semana,
 *   además, los ajustes de la central y lo que debe con ellos (`toPay`).
 *
 * Sin filtros es el cierre de hoy (como siempre). Con `semana` (cualquier fecha
 * de esa semana) es el acumulado lunes–domingo más el resumen de cada día; con
 * `dia` además, el detalle de ese día. Los límites de los días los calcula
 * `lib/week.ts`: nunca por la zona del servidor.
 */
export { AGENCY_RATE };

export type SettlementFilter = {
  /** Cualquier fecha `YYYY-MM-DD` de la semana pedida. */
  semana?: string;
  /** Un día `YYYY-MM-DD` dentro de esa semana. */
  dia?: string;
};

/**
 * Lo que cuenta en el cierre entre `from` y `to` (sin `to`, hasta ahora): los
 * entregados, a su hora de entrega, y los cancelados con cobro
 * (`trips.cancel_fee`), a su hora de cancelación y con lo cobrado.
 */
async function chargedBetween(from: Date | SQL, to?: Date): Promise<DeliveredRow[]> {
  const select = {
    courierId: schema.assignments.courierId,
    courierName: schema.assignments.courierName,
    deliveryFee: schema.trips.deliveryFee,
    surcharge: schema.trips.datafonoSurcharge,
    cancelFee: schema.trips.cancelFee,
    deliveredAt: schema.assignments.deliveredAt,
    cancelledAt: schema.trips.cancelledAt,
  };
  const [delivered, cancelled] = await Promise.all([
    db
      .select(select)
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(eq(schema.trips.status, "delivered"), gte(schema.assignments.deliveredAt, from), to ? lt(schema.assignments.deliveredAt, to) : undefined)),
    db
      .select(select)
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(
        and(
          eq(schema.trips.status, "cancelled"),
          isNotNull(schema.trips.cancelFee),
          gte(schema.trips.cancelledAt, from),
          to ? lt(schema.trips.cancelledAt, to) : undefined,
        ),
      ),
  ]);
  return [
    ...delivered.flatMap((r) => (r.deliveredAt ? [{ courierId: r.courierId, courierName: r.courierName, deliveryFee: r.deliveryFee, surcharge: r.surcharge, deliveredAt: r.deliveredAt }] : [])),
    ...cancelled.flatMap((r) => (r.cancelledAt && r.cancelFee ? [{ courierId: r.courierId, courierName: r.courierName, deliveryFee: r.cancelFee, deliveredAt: r.cancelledAt }] : [])),
  ];
}

/**
 * Los ajustes de la central sobre lo que debe cada moto en la semana
 * (docs/INTERVENCION-MANUAL.md, «Ajustes en las cuentas»), y lo que debe con
 * ellos. Una moto con ajustes y sin viajes esa semana sale igual, en cero.
 */
async function withAdjustments(rows: SettlementRow[], week: string): Promise<{ rows: SettlementRow[]; total: number }> {
  const all = await courierAdjustmentsOfWeek(week);
  const byCourier = new Map<number, CourierAdjustment[]>();
  for (const a of all) {
    const list = byCourier.get(a.courierId) ?? [];
    list.push({ id: a.id, amount: a.amount, reason: a.reason, userName: a.userName, createdAt: a.createdAt.toISOString() });
    byCourier.set(a.courierId, list);
  }
  const missing = [...byCourier.keys()].filter((id) => !rows.some((r) => r.courierId === id));
  const names = missing.length
    ? await db.select({ id: schema.couriers.id, name: schema.couriers.name }).from(schema.couriers).where(inArray(schema.couriers.id, missing))
    : [];
  const extended = [...rows, ...names.map((c) => ({ courierId: c.id, courierName: c.name, deliveredCount: 0, earned: 0, agencyShare: 0 }))];
  const total = all.reduce((sum, a) => sum + a.amount, 0);
  return {
    total,
    rows: extended.map((r) => {
      const adjustments = byCourier.get(r.courierId) ?? [];
      return { ...r, adjustments, toPay: r.agencyShare + adjustments.reduce((sum, a) => sum + a.amount, 0) };
    }),
  };
}

/**
 * El cuadre semanal de cada moto en la vista de la semana
 * (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»). Nada antes de la semana en
 * que empezó a contar, ni para los administradores que también salen.
 */
async function withDues(rows: SettlementRow[], week: string, now = new Date()): Promise<SettlementRow[]> {
  if (week < (await getDuesStart(now))) return rows;
  const ids = rows.map((r) => r.courierId).filter((id) => id > 0);
  if (!ids.length) return rows;
  const [admins, paid] = await Promise.all([
    db.select({ id: schema.couriers.id }).from(schema.couriers).where(and(inArray(schema.couriers.id, ids), eq(schema.couriers.isAdmin, true))),
    weekPayments(week, ids),
  ]);
  const exempt = new Set(admins.map((a) => a.id));
  return rows.map((r) => {
    if (r.courierId <= 0 || exempt.has(r.courierId)) return r;
    const paidAt = paid.get(r.courierId) ?? null;
    return { ...r, dues: { status: duesStatus(week, paidAt !== null, now), paidAt: paidAt?.toISOString() ?? null } };
  });
}

export async function getSettlement(filter: SettlementFilter = {}): Promise<Settlement> {
  if (!filter.semana && !filter.dia) {
    // Sin filtros: solo la jornada de hoy (hasta la 1:30 a. m. sigue la de ayer). Sin tope superior, como siempre (algo «de hoy» más tarde sigue siendo de hoy).
    return summarize(await chargedBetween(dayStart(bogotaDate(Date.now()))));
  }

  const anchor = filter.dia ?? filter.semana ?? bogotaDate(Date.now());
  const week = weekRange(filter.semana ?? anchor);
  const rows = await chargedBetween(week.from, week.to);
  const day = filter.dia ?? null;
  const summary = summarize(day ? onDay(rows, day) : rows);
  if (!day) {
    const adjusted = await withAdjustments(summary.couriers, week.start);
    summary.couriers = await withDues(adjusted.rows, week.start);
    summary.adjustmentsTotal = adjusted.total;
  }
  return {
    ...summary,
    week: { start: week.start, end: week.end },
    days: byDay(rows, week.start),
    day,
  };
}
