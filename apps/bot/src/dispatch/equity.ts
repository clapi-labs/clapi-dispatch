import { and, eq, gte, inArray, isNotNull, ne, or, sql } from "drizzle-orm";

import { db, schema } from "@dispatch/shared/db";
import { hasSignal, STILL_NO_SIGNAL_MS } from "@dispatch/shared/domain/gps";
import { bogotaDate, dayStart } from "@dispatch/shared/domain/week";

/**
 * Desde cuándo cuenta la equidad de cada moto (docs/ALGORITMO.md, «La equidad
 * cuenta desde que se conecta»).
 *
 * Comparar los viajes de toda la jornada castigaba a quien madruga: la que
 * entraba a las 5 p. m. llegaba con 0 y recibía todo hasta alcanzarlo. Por eso
 * la moto que se conecta arranca en el promedio de las que ya están: la
 * diferencia es su `equityCredit`, que se suma a sus viajes solo para la
 * equidad (ni «Viajes hoy» ni Finanzas lo ven).
 */

export type EquityCourier = Pick<
  typeof schema.couriers.$inferSelect,
  "id" | "status" | "active" | "shiftEndingAt" | "lat" | "lng" | "locationUpdatedAt" | "locationMoving" | "equityDay" | "equityCredit" | "equityJoinedAt"
>;

export type EquityUpdate = { id: number; equityDay: string; equityCredit: number; equityJoinedAt: Date | null };

const connected = (c: EquityCourier) => c.active && (c.status === "available" || c.status === "busy");

/** Sin reportar por más de esto, ya no está trabajando aunque siga «conectada».
 *  Un corte corto de GPS no cuenta como salir. */
const gone = (c: EquityCourier, now: Date) => !c.locationUpdatedAt || now.getTime() - c.locationUpdatedAt.getTime() >= STILL_NO_SIGNAL_MS;

/**
 * Quién acaba de entrar y quién salió, comparado con lo guardado. Pura.
 *
 * - Entra la que está conectada y con señal: queda con el mayor entre su propia
 *   cuenta de hoy y el promedio de las que ya estaban. Así salir y volver no da
 *   prioridad. Las que entran a la vez reciben el mismo promedio.
 * - Sin nadie antes (la primera del día), queda con su propia cuenta.
 * - Con la jornada nueva (1:30 a. m.) todas vuelven a entrar, desde 0.
 */
export function planEquity(couriers: EquityCourier[], trips: Map<number, number>, day: string, now: Date): EquityUpdate[] {
  const credit = (c: EquityCourier) => (c.equityDay === day ? c.equityCredit : 0);
  const account = (c: EquityCourier) => (trips.get(c.id) ?? 0) + credit(c);
  const joined = (c: EquityCourier) => c.equityDay === day && c.equityJoinedAt !== null;

  const staying = couriers.filter((c) => joined(c) && connected(c) && !gone(c, now));
  const leaving = couriers.filter((c) => joined(c) && !(connected(c) && !gone(c, now)));
  const entering = couriers.filter((c) => !joined(c) && connected(c) && hasSignal(c, now));

  // El mismo grupo con el que se saca la cuota: las que pueden recibir pedidos.
  const receiving = staying.filter((c) => !c.shiftEndingAt);
  const withSignal = receiving.filter((c) => hasSignal(c, now));
  const group = withSignal.length ? withSignal : receiving;
  const average = group.length ? group.reduce((sum, c) => sum + account(c), 0) / group.length : 0;

  return [
    ...leaving.map((c) => ({ id: c.id, equityDay: day, equityCredit: credit(c), equityJoinedAt: null })),
    ...entering.map((c) => ({ id: c.id, equityDay: day, equityCredit: credit(c) + Math.max(0, average - account(c)), equityJoinedAt: now })),
  ];
}

/** Los viajes que le asignaron a cada una desde `since`, sin los cancelados
 *  antes de recogerlos: lo mismo que «Viajes hoy» en Flota. */
export async function tripsSince(ids: number[], since: Date): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ courierId: schema.assignments.courierId, trips: sql<number>`count(*)::int` })
    .from(schema.assignments)
    .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
    .where(
      and(
        inArray(schema.assignments.courierId, ids),
        gte(schema.assignments.assignedAt, since),
        or(ne(schema.trips.status, "cancelled"), isNotNull(schema.assignments.pickedUpAt)),
      ),
    )
    .groupBy(schema.assignments.courierId);
  return new Map(rows.flatMap((r) => (r.courierId === null ? [] : [[r.courierId, r.trips] as const])));
}

/**
 * Anota las entradas y salidas desde la última vez. Se mira el estado y no cada
 * sitio que lo cambia (WhatsApp, la app, Flota, el cuadre): así no se escapa
 * ninguno. Seguro en paralelo: cada fila se cambia solo si sigue como se leyó.
 */
export async function refreshEquity(now = new Date()): Promise<void> {
  const day = bogotaDate(now);
  const couriers = await db
    .select()
    .from(schema.couriers)
    .where(or(inArray(schema.couriers.status, ["available", "busy"]), isNotNull(schema.couriers.equityJoinedAt)));
  // Casi siempre no hay cambios: sin contar los viajes ya se sabe.
  if (!planEquity(couriers, new Map(), day, now).length) return;

  const trips = await tripsSince(couriers.map((c) => c.id), dayStart(day));
  const before = new Map(couriers.map((c) => [c.id, c]));
  for (const { id, ...values } of planEquity(couriers, trips, day, now)) {
    const was = before.get(id)!;
    await db
      .update(schema.couriers)
      .set(values)
      .where(
        and(
          eq(schema.couriers.id, id),
          sql`${schema.couriers.equityDay} is not distinct from ${was.equityDay}::date`,
          was.equityJoinedAt ? isNotNull(schema.couriers.equityJoinedAt) : sql`${schema.couriers.equityJoinedAt} is null`,
        ),
      );
  }
}
