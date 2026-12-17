import { and, eq, gte, lt, sql } from "drizzle-orm";

import { promiseReport, type PromiseReport } from "../domain/promise-report";
import { db } from "./client";
import { assignments, trips } from "./schema";

/**
 * Lo prometido contra lo real de los domicilios entregados entre `from` y `to`
 * (#163; el cálculo está en `domain/promise-report.ts`). La llegada al
 * restaurante es «Llegué»; si no lo marcó, «Recogí». Cuántos llevaba la moto
 * al recoger: sus asignaciones abiertas en ese momento, contando esta.
 */
export async function getPromiseReport(from: Date, to: Date): Promise<PromiseReport> {
  const rows = await db
    .select({
      code: trips.code,
      createdAt: trips.createdAt,
      promisedMin: trips.promisedPickupMin,
      promisedAt: trips.promisedPickupAt,
      estimatedMin: trips.estimatedPickupMin,
      arrivedAt: sql<Date | null>`coalesce(${assignments.atPickupAt}, ${assignments.pickedUpAt})`.mapWith((v) => (v ? new Date(v) : null)),
      pickedUpAt: assignments.pickedUpAt,
      deliveredAt: assignments.deliveredAt,
      viaApp: assignments.viaApp,
      loadAtPickup: sql<number | null>`case when ${assignments.pickedUpAt} is null then null else (
        select count(*)::int from assignments other
        where other.courier_id = ${assignments.courierId}
          and other.assigned_at <= ${assignments.pickedUpAt}
          and coalesce(other.delivered_at, other.finished_at, other.undelivered_at, now()) > ${assignments.pickedUpAt}
      ) end`,
    })
    .from(trips)
    .innerJoin(assignments, eq(assignments.tripId, trips.id))
    .where(and(eq(trips.status, "delivered"), eq(trips.kind, "delivery"), gte(assignments.deliveredAt, from), lt(assignments.deliveredAt, to)));
  return promiseReport(rows);
}
