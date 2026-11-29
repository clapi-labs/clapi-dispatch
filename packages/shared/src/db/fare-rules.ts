import { asc, eq, sql } from "drizzle-orm";

import { db } from "./client";
import { fareRuleName, MAX_RULE_PRICE, type FareRule } from "../domain/fare";
import { fareRules, restaurants, serviceZones } from "./schema";

// ---------------------------------------------------------------------------
// Reglas de precio: restaurantes → zonas (docs/DIRECCIONES-Y-ZONAS.md,
// «Reglas de precio»)
// ---------------------------------------------------------------------------

/** Una regla con los nombres, para el portal y para cotizar. Los
 *  restaurantes y las zonas que ya no existen no aparecen ni cuentan. */
export type FareRuleView = FareRule & {
  name: string;
  restaurants: { id: number; name: string }[];
  zones: { id: number; name: string }[];
  updatedAt: Date;
};

export type FareRuleInput = { restaurantIds: number[]; zoneIds: number[]; price: number };

const MAX_ITEMS = 500;

function ids(input: unknown): number[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_ITEMS) return null;
  if (!input.every((v) => Number.isInteger(v) && v > 0)) return null;
  return [...new Set(input as number[])];
}

/** La regla lista para guardar, o qué falta. */
export function validateFareRule(input: unknown): { input: FareRuleInput } | { error: string } {
  const body = (input ?? {}) as { restaurantIds?: unknown; zoneIds?: unknown; price?: unknown };
  const restaurantIds = ids(body.restaurantIds);
  if (!restaurantIds) return { error: "Elige al menos un restaurante." };
  const zoneIds = ids(body.zoneIds);
  if (!zoneIds) return { error: "Elige al menos una zona." };
  const price = typeof body.price === "string" ? Number(body.price.replace(/[.\s$]/g, "")) : body.price;
  if (!Number.isInteger(price) || (price as number) <= 0 || (price as number) > MAX_RULE_PRICE) {
    return { error: `El precio va en pesos, de 1 a ${MAX_RULE_PRICE.toLocaleString("es-CO")}.` };
  }
  return { input: { restaurantIds, zoneIds, price: price as number } };
}

async function names() {
  const [rs, zs] = await Promise.all([
    db.select({ id: restaurants.id, name: restaurants.name }).from(restaurants),
    db.select({ id: serviceZones.id, name: serviceZones.name }).from(serviceZones),
  ]);
  return { restaurants: new Map(rs.map((r) => [r.id, r.name])), zones: new Map(zs.map((z) => [z.id, z.name])) };
}

function view(row: typeof fareRules.$inferSelect, known: Awaited<ReturnType<typeof names>>): FareRuleView {
  const pick = (list: number[], map: Map<number, string>) =>
    list.filter((id) => map.has(id)).map((id) => ({ id, name: map.get(id)! })).sort((a, b) => a.name.localeCompare(b.name, "es"));
  const rs = pick(row.restaurantIds, known.restaurants);
  const zs = pick(row.zoneIds, known.zones);
  return {
    id: row.id,
    restaurantIds: rs.map((r) => r.id),
    zoneIds: zs.map((z) => z.id),
    price: row.price,
    name: fareRuleName(rs.map((r) => r.name), zs.map((z) => z.name)),
    restaurants: rs,
    zones: zs,
    updatedAt: row.updatedAt,
  };
}

/** Todas las reglas, la más antigua primero. */
export async function listFareRules(): Promise<FareRuleView[]> {
  const [rows, known] = await Promise.all([db.select().from(fareRules).orderBy(asc(fareRules.id)), names()]);
  return rows.map((row) => view(row, known));
}

/**
 * Crea (`id` null) o cambia una regla. No se guarda si algún restaurante con
 * alguna zona ya está en otra regla: así nunca hay que adivinar cuál manda.
 * Los restaurantes y las zonas tienen que existir.
 */
export async function saveFareRule(
  id: number | null,
  input: FareRuleInput,
  userId: number | null = null,
): Promise<{ rule: FareRuleView } | { error: string; status: 400 | 404 | 409 }> {
  return db.transaction(async (tx) => {
    // Una a la vez: dos guardadas al tiempo no pueden dejar el mismo par en dos reglas.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('fare_rules'))`);
    const known = await names();
    const missingRestaurant = input.restaurantIds.find((r) => !known.restaurants.has(r));
    if (missingRestaurant) return { error: "Uno de los restaurantes ya no existe. Recarga la página.", status: 400 as const };
    const missingZone = input.zoneIds.find((z) => !known.zones.has(z));
    if (missingZone) return { error: "Una de las zonas ya no existe. Recarga la página.", status: 400 as const };

    const others = (await tx.select().from(fareRules)).filter((r) => r.id !== id);
    for (const other of others) {
      const restaurant = input.restaurantIds.find((r) => other.restaurantIds.includes(r));
      const zone = restaurant ? input.zoneIds.find((z) => other.zoneIds.includes(z)) : undefined;
      if (restaurant && zone) {
        const otherName = view(other, known).name;
        return {
          error: `${known.restaurants.get(restaurant)} → ${known.zones.get(zone)} ya tiene precio en otra regla (${otherName}). Quítalo de una de las dos.`,
          status: 409 as const,
        };
      }
    }

    const values = { restaurantIds: input.restaurantIds, zoneIds: input.zoneIds, price: input.price, userId, updatedAt: new Date() };
    const [row] = id === null ? await tx.insert(fareRules).values(values).returning() : await tx.update(fareRules).set(values).where(eq(fareRules.id, id)).returning();
    if (!row) return { error: "Esa regla ya no existe. Recarga la página.", status: 404 as const };
    return { rule: view(row, known) };
  });
}

/** Borra la regla: desde la siguiente cotización vuelve la tabla por km. */
export async function deleteFareRule(id: number): Promise<boolean> {
  const deleted = await db.delete(fareRules).where(eq(fareRules.id, id)).returning({ id: fareRules.id });
  return deleted.length > 0;
}
