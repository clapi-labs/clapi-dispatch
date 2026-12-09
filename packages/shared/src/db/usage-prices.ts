import { asc, isNotNull } from "drizzle-orm";

import { expectedPriceKeys, priceUnit } from "../domain/metering";
import { db } from "./client";
import { usageEvents, usagePrices } from "./schema";

/**
 * Los precios con que se calculan los costos (docs/METRICAS-Y-COSTOS.md,
 * «Precios»). Se editan desde el portal, sin desplegar, y nunca se
 * sobrescriben: cambiar uno agrega una versión que vale desde ese momento.
 */

export type PriceView = {
  key: string;
  unit: string;
  /** El vigente; nulo si falta ponerlo. */
  value: number | null;
  /** Todas sus versiones, de la más vieja a la más nueva. */
  history: { value: number; effectiveFrom: Date }[];
};

/** Los precios que hacen falta (también los que faltan) y su historial. */
export async function listUsagePrices(): Promise<PriceView[]> {
  const [rows, categories, models] = await Promise.all([
    db.select().from(usagePrices).orderBy(asc(usagePrices.effectiveFrom), asc(usagePrices.id)),
    db.selectDistinct({ value: usageEvents.category }).from(usageEvents).where(isNotNull(usageEvents.category)),
    db.selectDistinct({ value: usageEvents.model }).from(usageEvents).where(isNotNull(usageEvents.model)),
  ]);
  const used = (list: { value: string | null }[]) => list.flatMap((r) => (r.value ? [r.value] : []));
  const keys = new Set([...expectedPriceKeys({ categories: used(categories), models: used(models) }), ...rows.map((r) => r.key)]);
  return [...keys].flatMap((key) => {
    const unit = priceUnit(key);
    if (!unit) return [];
    const history = rows.filter((r) => r.key === key).map((r) => ({ value: r.value, effectiveFrom: r.effectiveFrom }));
    return [{ key, unit, value: history.at(-1)?.value ?? null, history }];
  });
}

/** Una versión nueva, que vale desde ahora. La hora la pone la base: es la
 *  misma con que se anotan los eventos. */
export async function addUsagePrice(price: { key: string; value: number }, userId: number | null) {
  const [row] = await db
    .insert(usagePrices)
    .values({ ...price, userId })
    .returning();
  return row;
}
