import { and, asc, eq, inArray } from "drizzle-orm";

import { db } from "./client";
import { courierAdjustments, settings, tripChargeAdjustments, trips, users, type TripChargeField } from "./schema";

/**
 * Ajustes en las cuentas (docs/INTERVENCION-MANUAL.md, «Ajustes en las
 * cuentas»): el recargo por datáfono, corregir lo cobrado de un viaje y los
 * ajustes libres de una moto en una semana. Finanzas los lee de aquí.
 */

export const FINANCE_CONFIG_KEY = "finance_config";

export type FinanceConfig = {
  /** Lo que el restaurante le paga de más a la moto cuando el cliente paga con datáfono. 0 = sin recargo. */
  datafonoSurcharge: number;
};

export const DEFAULT_FINANCE_CONFIG: FinanceConfig = { datafonoSurcharge: 1000 };

/** Un valor en pesos que la central puede escribir: entero, de 0 a 1.000.000. */
export function validPesos(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : null;
}

export function normalizeFinanceConfig(value: unknown): FinanceConfig {
  const saved = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { datafonoSurcharge: validPesos(saved.datafonoSurcharge) ?? DEFAULT_FINANCE_CONFIG.datafonoSurcharge };
}

export async function getFinanceConfig(): Promise<FinanceConfig> {
  const [row] = await db.select().from(settings).where(eq(settings.key, FINANCE_CONFIG_KEY));
  return normalizeFinanceConfig(row?.value);
}

/** Aplica a las entregas desde ahora; las ya entregadas conservan el suyo. */
export async function saveFinanceConfig(config: FinanceConfig) {
  await db
    .insert(settings)
    .values({ key: FINANCE_CONFIG_KEY, value: config })
    .onConflictDoUpdate({ target: settings.key, set: { value: config } });
}

// ---------------------------------------------------------------------------
// Corregir lo cobrado de un viaje
// ---------------------------------------------------------------------------

const COLUMN = {
  domicilio: "deliveryFee",
  recargo: "datafonoSurcharge",
  cobro_cancelacion: "cancelFee",
} as const satisfies Record<TripChargeField, keyof typeof trips.$inferSelect>;

export type TripChargeChange = Partial<Record<TripChargeField, number>>;

/**
 * «Ajustar valor» en Viajes: cambia el domicilio, el recargo por datáfono o lo
 * cobrado al cancelar, y deja una fila por valor cambiado con el de antes y el
 * motivo. Lo que no cambia no se anota. `null` si el viaje no existe.
 */
export async function adjustTripCharge(tripId: number, change: TripChargeChange, reason: string, userId: number | null) {
  return db.transaction(async (tx) => {
    const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).for("update");
    if (!trip) return null;
    const patch: Partial<typeof trips.$inferInsert> = {};
    const log: (typeof tripChargeAdjustments.$inferInsert)[] = [];
    for (const field of Object.keys(change) as TripChargeField[]) {
      const after = change[field];
      if (after === undefined) continue;
      const before = trip[COLUMN[field]] ?? 0;
      if (before === after) continue;
      patch[COLUMN[field]] = after;
      log.push({ tripId, field, before, after, reason, userId });
    }
    if (log.length) {
      await tx.update(trips).set({ ...patch, updatedAt: new Date() }).where(eq(trips.id, tripId));
      await tx.insert(tripChargeAdjustments).values(log);
    }
    return { changed: log.length };
  });
}

/** El rastro de lo corregido en esos viajes, del más viejo al más nuevo. */
export async function tripChargeHistory(tripIds: number[]) {
  if (!tripIds.length) return [];
  return db
    .select({
      tripId: tripChargeAdjustments.tripId,
      field: tripChargeAdjustments.field,
      before: tripChargeAdjustments.before,
      after: tripChargeAdjustments.after,
      reason: tripChargeAdjustments.reason,
      userName: users.name,
      createdAt: tripChargeAdjustments.createdAt,
    })
    .from(tripChargeAdjustments)
    .leftJoin(users, eq(users.id, tripChargeAdjustments.userId))
    .where(inArray(tripChargeAdjustments.tripId, tripIds))
    .orderBy(asc(tripChargeAdjustments.id));
}

// ---------------------------------------------------------------------------
// Ajustes libres de una moto en una semana
// ---------------------------------------------------------------------------

export async function addCourierAdjustment(input: { courierId: number; weekStart: string; amount: number; reason: string; userId: number | null }) {
  const [row] = await db.insert(courierAdjustments).values(input).returning();
  return row;
}

export async function deleteCourierAdjustment(id: number) {
  const [row] = await db.delete(courierAdjustments).where(eq(courierAdjustments.id, id)).returning({ id: courierAdjustments.id });
  return Boolean(row);
}

/** Los ajustes de esa semana (lunes), de todas las motos o de las pedidas. */
export async function courierAdjustmentsOfWeek(weekStart: string, courierIds?: number[]) {
  return db
    .select({
      id: courierAdjustments.id,
      courierId: courierAdjustments.courierId,
      amount: courierAdjustments.amount,
      reason: courierAdjustments.reason,
      userName: users.name,
      createdAt: courierAdjustments.createdAt,
    })
    .from(courierAdjustments)
    .leftJoin(users, eq(users.id, courierAdjustments.userId))
    .where(and(eq(courierAdjustments.weekStart, weekStart), courierIds ? inArray(courierAdjustments.courierId, courierIds) : undefined))
    .orderBy(asc(courierAdjustments.id));
}
