import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";

import { canonicalAddress, type AddressKey } from "../domain/address-key";
import { haversineKm } from "../domain/dispatch/haversine";
import { db } from "./client";
import { addressLookups, addressPointChanges, addresses, addressObservations, assignments, couriers, restaurants, trips, type Address, type AddressLookupOutcome, type AddressReview, type AddressSource } from "./schema";

/**
 * El directorio de direcciones (docs/DIRECCIONES-Y-ZONAS.md, «Directorio de
 * direcciones»). Quien llama arma la clave (`canonicalAddress`) y el
 * municipio; aquí se busca y se guarda por el índice único, sin recorrer nada.
 */

/** Google solo deja guardar sus coordenadas 30 días seguidos. */
export const GOOGLE_POINT_DAYS = 30;

/** Qué punto manda sobre cuál: el de la central sobre todos; el de Google, sobre ninguno. */
const RANK: Record<AddressSource, number> = { google: 1, pin: 2, delivery: 3, central: 4 };

const rankOf = (source: unknown) =>
  sql`(case ${source} when 'central' then 4 when 'delivery' then 3 when 'pin' then 2 when 'google' then 1 else 0 end)`;

export type DirectoryKey = AddressKey & { municipality: string; text: string };

export type DirectoryPoint = {
  location: { lat: number; lng: number };
  source: AddressSource;
  place?: string | null;
  neighborhood?: string | null;
  unit?: boolean;
  byName?: boolean;
};

const googleCutoff = (now: Date) => new Date(now.getTime() - GOOGLE_POINT_DAYS * 24 * 60 * 60_000);

/** ¿El punto de la fila todavía vale? El de Google, solo dentro de sus 30 días. */
export function usablePoint(row: Pick<Address, "location" | "source" | "locatedAt">, now = new Date()): boolean {
  if (!row.location || !row.source) return false;
  if (row.source !== "google") return true;
  return !!row.locatedAt && row.locatedAt > googleCutoff(now);
}

/** La fila de esa dirección, tenga punto o no. */
export async function addressByKey(key: DirectoryKey): Promise<Address | null> {
  const [row] = await db
    .select()
    .from(addresses)
    .where(and(eq(addresses.municipality, key.municipality), eq(addresses.key, key.key)));
  return row ?? null;
}

/** La fila que vale de una dirección: si la central la unió a otra, esa otra. */
async function resolveAlias(row: Address | null): Promise<Address | null> {
  if (!row?.aliasOf) return row;
  const [target] = await db.select().from(addresses).where(eq(addresses.id, row.aliasOf));
  return target ?? row;
}

/** La fila de esa dirección siguiendo su alias, tenga punto o no. */
export async function resolvedAddress(key: DirectoryKey): Promise<Address | null> {
  return resolveAlias(await addressByKey(key));
}

/** La fila de esa dirección con un punto que vale (la de su alias, si tiene), y la cuenta como usada. */
export async function findAddress(key: DirectoryKey, now = new Date()): Promise<Address | null> {
  const row = await resolvedAddress(key);
  if (!row || row.invalidAt || !usablePoint(row, now)) return null;
  await db
    .update(addresses)
    .set({ uses: sql`${addresses.uses} + 1`, lastUsedAt: now })
    .where(eq(addresses.id, row.id));
  return row;
}

/**
 * Guarda el punto de una dirección. Un punto no pisa a otro que manda más
 * (`RANK`): Google no cambia el pin de un restaurante ni el que marcó la
 * central. Devuelve el id de la fila.
 */
export async function rememberAddress(key: DirectoryKey, point: DirectoryPoint, now = new Date()): Promise<number> {
  const values = {
    location: point.location,
    source: point.source,
    locatedAt: now,
    place: point.place ?? null,
    neighborhood: point.neighborhood ?? null,
    unit: point.unit ?? false,
    byName: point.byName ?? false,
    updatedAt: now,
  };
  // Unida a otra por la central: el punto es de esa otra.
  const existing = await addressByKey(key);
  if (existing?.aliasOf) {
    const target = await resolveAlias(existing);
    await db
      .update(addresses)
      .set(values)
      .where(and(eq(addresses.id, target!.id), sql`${rankOf(addresses.source)} <= ${RANK[point.source]}`));
    return target!.id;
  }
  const [row] = await db
    .insert(addresses)
    .values({ municipality: key.municipality, key: key.key, kind: key.kind, text: key.text, ...values })
    .onConflictDoUpdate({
      target: [addresses.municipality, addresses.key],
      set: values,
      setWhere: sql`${rankOf(addresses.source)} <= ${RANK[point.source]}`,
    })
    .returning({ id: addresses.id });
  return row?.id ?? (await addressId(key));
}

/** El id de la fila de esa dirección (la de su alias, si tiene), creándola sin punto si no existe. */
export async function addressId(key: DirectoryKey): Promise<number> {
  const [created] = await db
    .insert(addresses)
    .values({ municipality: key.municipality, key: key.key, kind: key.kind, text: key.text })
    .onConflictDoNothing()
    .returning({ id: addresses.id });
  if (created) return created.id;
  return (await resolvedAddress(key))!.id;
}

/**
 * Borra las coordenadas de Google de más de 30 días (sus condiciones de uso).
 * La fila queda: la dirección, cuántas veces se usó y su historia. Si vuelve
 * a pedirse, se consulta a Google otra vez. Lo corre el tick una vez por hora.
 */
export async function expireGooglePoints(now = new Date()): Promise<number> {
  const rows = await db
    .update(addresses)
    .set({ location: null, source: null, locatedAt: null, place: null, neighborhood: null, updatedAt: now })
    .where(and(eq(addresses.source, "google"), isNotNull(addresses.locatedAt), lt(addresses.locatedAt, googleCutoff(now))))
    .returning({ id: addresses.id });
  return rows.length;
}

/** Una parada a esto o menos del punto lo confirma. */
export const CONFIRM_M = 50;
/** Más lejos que esto, la parada no se usa: entregó en otro lado o marcó tarde. */
export const IGNORE_M = 300;
/** Una parada a más de esto del punto, y lejos del restaurante, es una advertencia seria: va a la central aunque no se use. */
export const FAR_M = 1_000;
/** Una parada a esto o menos del restaurante es donde recogió, no donde entregó: no prueba nada contra el punto. */
export const AT_RESTAURANT_M = 200;
/** Una parada vale si duró al menos esto… */
const STOP_MIN_MS = 60_000;
/** …y terminó a lo más esto antes de marcar «Entregado». */
const STOP_MAX_AGE_MS = 10 * 60_000;

/** Lo pone en «Direcciones» para la central, si no estaba ya ni está marcada inválida. */
export async function markForReview(id: number, reason: AddressReview, now = new Date()): Promise<void> {
  await db
    .update(addresses)
    .set({ review: reason, reviewSince: now, updatedAt: now })
    .where(and(eq(addresses.id, id), isNull(addresses.review), isNull(addresses.invalidAt)));
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export type DeliveryLesson = { outcome: "confirmed" | "review" | "ignored"; distanceM: number | null } | null;

/**
 * Lo que enseña una entrega (docs/DIRECCIONES-Y-ZONAS.md, «Las entregas
 * confirman el punto»). La última parada del domiciliario antes de marcar
 * «Entregado» (duró 60 s o más y terminó en los últimos 10 minutos) se compara
 * con el punto de la dirección:
 *
 * - a 50 m o menos, lo confirma: el punto pasa a ser el de las entregas (la
 *   mediana de todas las que lo confirmaron), nuestro y sin vencimiento. Lo
 *   que marcó la central no se mueve.
 * - entre 50 y 300 m, va a la central («Direcciones»): una parada sola no
 *   cambia un punto.
 * - más lejos, no se usa.
 *
 * Una dirección sin punto (la central dio solo el precio) también va a la
 * central, con la parada como propuesta. Las motos simuladas no enseñan nada.
 */
export async function learnFromDelivery(tripId: number, now = new Date()): Promise<DeliveryLesson> {
  const [row] = await db
    .select({ trip: trips, assignment: assignments, simulated: couriers.simulated })
    .from(trips)
    .innerJoin(assignments, eq(assignments.tripId, trips.id))
    .leftJoin(couriers, eq(couriers.id, assignments.courierId))
    .where(eq(trips.id, tripId));
  if (!row?.trip.addressId || row.simulated) return null;
  const { deliveryStop: stop, deliveryStopSince: since, deliveryStopLast: last } = row.assignment;
  if (!stop || !since || !last) return null;
  if (last.getTime() - since.getTime() < STOP_MIN_MS || now.getTime() - last.getTime() > STOP_MAX_AGE_MS) return null;

  const [address] = await db.select().from(addresses).where(eq(addresses.id, row.trip.addressId));
  if (!address) return null;
  const reference = usablePoint(address, now) ? address.location : row.trip.deliveryLocation;
  const distanceM = reference ? haversineKm(stop, reference) * 1000 : null;
  const outcome = distanceM === null ? "review" : distanceM <= CONFIRM_M ? "confirmed" : distanceM <= IGNORE_M ? "review" : "ignored";
  await db.insert(addressObservations).values({ addressId: address.id, tripId, location: stop, distanceM, outcome, at: now });

  if (outcome === "review") await markForReview(address.id, distanceM === null ? "no_point" : "mismatch", now);
  // Lejos del punto y no en el restaurante: antes se ignoraba sin que nadie la viera, y fue así como un
  // punto fijado a 4 km cobró $15.000 dos veces (Calle 48 # 94-80, 23/12). No cambia el punto: lo mira la central.
  if (outcome === "ignored" && distanceM !== null && distanceM > FAR_M) {
    const pickup = row.trip.pickupLocation;
    const atRestaurant = !!pickup && haversineKm(stop, pickup) * 1000 <= AT_RESTAURANT_M;
    if (!atRestaurant) await markForReview(address.id, "far", now);
  }
  if (outcome === "confirmed" && address.source !== "central") {
    const confirmed = await db
      .select({ location: addressObservations.location })
      .from(addressObservations)
      .where(and(eq(addressObservations.addressId, address.id), eq(addressObservations.outcome, "confirmed")));
    const location = { lat: median(confirmed.map((c) => c.location.lat)), lng: median(confirmed.map((c) => c.location.lng)) };
    // Queda el barrio, el lugar y si es de unidades que ya se sabían; cambia el punto y su fuente.
    await db.update(addresses).set({ location, source: "delivery", locatedAt: now, updatedAt: now }).where(eq(addresses.id, address.id));
  }
  return { outcome, distanceM };
}

/**
 * Pone en «Direcciones» las direcciones cuyas paradas ya contradecían su punto
 * antes de que existiera el motivo «lejos»: paradas ignoradas a más de 1 km del
 * punto de hoy y fuera del restaurante. No cambia ningún punto. Sin `apply`
 * solo cuenta cuáles serían.
 */
export async function flagContradictedAddresses({ apply = false, now = new Date() }: { apply?: boolean; now?: Date } = {}): Promise<{ id: number; text: string; stops: number; meters: number }[]> {
  const rows = await db
    .select({ address: addresses, stop: addressObservations.location, pickup: trips.pickupLocation })
    .from(addressObservations)
    .innerJoin(addresses, eq(addresses.id, addressObservations.addressId))
    .leftJoin(trips, eq(trips.id, addressObservations.tripId))
    .where(and(eq(addressObservations.outcome, "ignored"), isNull(addresses.review), isNull(addresses.invalidAt), isNull(addresses.aliasOf)));
  const byAddress = new Map<number, { text: string; meters: number[] }>();
  for (const { address, stop, pickup } of rows) {
    if (!usablePoint(address, now) || !address.location) continue;
    const meters = haversineKm(stop, address.location) * 1000;
    if (meters <= FAR_M || (pickup && haversineKm(stop, pickup) * 1000 <= AT_RESTAURANT_M)) continue;
    const entry = byAddress.get(address.id) ?? { text: address.text, meters: [] };
    entry.meters.push(meters);
    byAddress.set(address.id, entry);
  }
  const flagged = [...byAddress].map(([id, e]) => ({ id, text: e.text, stops: e.meters.length, meters: Math.round(Math.max(...e.meters)) }));
  if (apply) for (const f of flagged) await markForReview(f.id, "far", now);
  return flagged.sort((a, b) => b.meters - a.meters);
}

// ── La revisión de la central («Direcciones» en el portal) ──

export type ReviewTrip = { id: number; code: string; createdAt: Date; restaurant: string; address: string; location: { lat: number; lng: number } | null };
export type ReviewStop = { location: { lat: number; lng: number }; distanceM: number | null; outcome: string; at: Date; tripCode: string | null };
export type AddressForReview = Pick<
  Address,
  "id" | "text" | "municipality" | "kind" | "review" | "reviewSince" | "uses" | "source" | "place" | "neighborhood"
> & { location: { lat: number; lng: number } | null; trips: ReviewTrip[]; stops: ReviewStop[] };

/** Cuántas direcciones esperan a la central. */
export async function addressReviewCount(): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(addresses)
    .where(and(isNotNull(addresses.review), isNull(addresses.invalidAt)));
  return row?.n ?? 0;
}

/** Las que esperan a la central, las más viejas primero, con sus últimos pedidos y paradas. */
export async function addressesForReview(now = new Date(), limit = 100): Promise<AddressForReview[]> {
  const rows = await db
    .select()
    .from(addresses)
    .where(and(isNotNull(addresses.review), isNull(addresses.invalidAt), isNull(addresses.aliasOf)))
    .orderBy(addresses.reviewSince)
    .limit(limit);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [tripRows, stopRows] = await Promise.all([
    db
      .select({
        id: trips.id,
        addressId: trips.addressId,
        code: trips.code,
        createdAt: trips.createdAt,
        restaurant: sql<string>`coalesce(${restaurants.name}, ${trips.originRestaurantName})`,
        address: trips.deliveryAddress,
        location: trips.deliveryLocation,
      })
      .from(trips)
      .leftJoin(restaurants, eq(restaurants.id, trips.restaurantId))
      .where(inArray(trips.addressId, ids))
      .orderBy(desc(trips.createdAt))
      .limit(limit * 5),
    db
      .select({
        addressId: addressObservations.addressId,
        location: addressObservations.location,
        distanceM: addressObservations.distanceM,
        outcome: addressObservations.outcome,
        at: addressObservations.at,
        tripCode: trips.code,
      })
      .from(addressObservations)
      .leftJoin(trips, eq(trips.id, addressObservations.tripId))
      .where(inArray(addressObservations.addressId, ids))
      .orderBy(desc(addressObservations.at))
      .limit(limit * 10),
  ]);
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    municipality: r.municipality,
    kind: r.kind,
    review: r.review,
    reviewSince: r.reviewSince,
    uses: r.uses,
    source: r.source,
    place: r.place,
    neighborhood: r.neighborhood,
    location: usablePoint(r, now) ? r.location : null,
    trips: tripRows.filter((t) => t.addressId === r.id).slice(0, 5).map(({ addressId: _, ...t }) => t),
    stops: stopRows.filter((o) => o.addressId === r.id).slice(0, 10).map(({ addressId: _, ...o }) => o),
  }));
}

/**
 * Lo que decide la central:
 * - `point`: ese es el punto (el que tenía, una parada de la entrega o uno
 *   marcado en el mapa). Queda como de la central: manda sobre todo y no vence.
 * - `invalid`: no es una dirección válida. El bot no la busca en Google y le
 *   pide al restaurante corregirla.
 * Las dos la sacan de la revisión. `false` si la dirección no existe.
 */
export async function resolveAddressReview(
  id: number,
  decision: { action: "point"; location: { lat: number; lng: number } } | { action: "invalid" },
  now = new Date(),
  userId: number | null = null,
): Promise<boolean> {
  const [before] = await db.select().from(addresses).where(eq(addresses.id, id));
  if (!before) return false;
  const values =
    decision.action === "point"
      ? { location: decision.location, source: "central" as const, locatedAt: now, invalidAt: null }
      : { invalidAt: now };
  await db
    .update(addresses)
    .set({ ...values, review: null, reviewSince: null, updatedAt: now })
    .where(eq(addresses.id, id));
  if (decision.action === "point") {
    await db.insert(addressPointChanges).values({
      addressId: id,
      oldLocation: before.location,
      oldSource: before.source,
      newLocation: decision.location,
      movedM: before.location ? haversineKm(before.location, decision.location) * 1000 : null,
      userId,
      at: now,
    });
  }
  return true;
}

/** Un punto nuevo a más de esto del anterior se confirma antes de guardarlo. */
export const POINT_MOVE_CONFIRM_M = 1_500;

/** A cuántos metros queda un punto nuevo del que tiene la dirección; `null` si no tenía uno vigente o no existe. */
export async function pointMoveMeters(id: number, location: { lat: number; lng: number }, now = new Date()): Promise<number | null> {
  const [row] = await db.select().from(addresses).where(eq(addresses.id, id));
  if (!row || !usablePoint(row, now) || !row.location) return null;
  return haversineKm(row.location, location) * 1000;
}

/**
 * Las direcciones de calle y carrera que los domiciliarios ya confirmaron en la
 * puerta: con ellas se ve si un punto cae donde caen sus vecinas de la malla
 * (`gridDeviation`, domain/grid-check.ts).
 */
export async function gridReferences(): Promise<{ key: string; location: { lat: number; lng: number } }[]> {
  const rows = await db
    .select({ key: addresses.key, location: addresses.location })
    .from(addresses)
    .where(and(eq(addresses.source, "delivery"), eq(addresses.kind, "street"), isNotNull(addresses.location), isNull(addresses.invalidAt)));
  return rows.flatMap((r) => (r.location ? [{ key: r.key, location: r.location }] : []));
}

// ── Alias: la misma dirección escrita de otra forma ──

export type AddressMatch = Pick<Address, "id" | "text" | "municipality" | "kind" | "neighborhood" | "place" | "uses" | "source"> & {
  location: { lat: number; lng: number } | null;
  similarity: number;
};

/**
 * Direcciones parecidas a lo escrito, para unirlas (índice de trigramas sobre
 * la clave): «unidad reserva campestre pance» encuentra «reserva campestre».
 * Solo sugerencias: unir dos direcciones lo decide la central.
 */
export async function searchAddresses(query: string, { excludeId = null, limit = 8, now = new Date() }: { excludeId?: number | null; limit?: number; now?: Date } = {}): Promise<AddressMatch[]> {
  const q = canonicalAddress(query)?.key ?? query.trim().toLowerCase();
  if (q.length < 3) return [];
  const similarity = sql<number>`similarity(${addresses.key}, ${q})`;
  const rows = await db
    .select({ row: addresses, similarity })
    .from(addresses)
    .where(
      and(
        isNull(addresses.aliasOf),
        isNull(addresses.invalidAt),
        excludeId ? ne(addresses.id, excludeId) : undefined,
        or(sql`${addresses.key} % ${q}`, sql`${addresses.key} ilike ${`%${q.replace(/[%_\\]/g, "")}%`}`),
      ),
    )
    .orderBy(desc(similarity), desc(addresses.uses))
    .limit(limit);
  return rows.map(({ row, similarity }) => ({
    id: row.id,
    text: row.text,
    municipality: row.municipality,
    kind: row.kind,
    neighborhood: row.neighborhood,
    place: row.place,
    uses: row.uses,
    source: row.source,
    location: usablePoint(row, now) ? row.location : null,
    similarity: Number(similarity),
  }));
}

/**
 * La central dice que `id` es la misma dirección que `targetId`: `id` queda
 * como alias (se escribe así, pero el punto es el de la otra), sale de la
 * revisión, y sus pedidos, paradas y alias pasan a la otra. `false` si alguna
 * no existe o son la misma.
 */
export async function mergeAddress(id: number, targetId: number, now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [target] = await tx.select().from(addresses).where(eq(addresses.id, targetId));
    const finalId = target?.aliasOf ?? target?.id;
    if (!finalId || finalId === id) return false;
    const moved = await tx
      .update(addresses)
      .set({ aliasOf: finalId, review: null, reviewSince: null, location: null, source: null, locatedAt: null, updatedAt: now })
      .where(eq(addresses.id, id))
      .returning({ id: addresses.id });
    if (!moved.length) return false;
    await tx.update(addresses).set({ aliasOf: finalId, updatedAt: now }).where(eq(addresses.aliasOf, id));
    await tx.update(trips).set({ addressId: finalId }).where(eq(trips.addressId, id));
    await tx.update(addressObservations).set({ addressId: finalId }).where(eq(addressObservations.addressId, id));
    return true;
  });
}

// ── Cómo va aprendiendo ──

/** De dónde salió el punto de una entrega escrita. Si falla, el pedido sigue igual. */
export async function recordAddressLookup(outcome: AddressLookupOutcome, addressId: number | null = null, at = new Date()): Promise<void> {
  await db.insert(addressLookups).values({ outcome, addressId, at });
}

const LOOKUP_RETENTION_DAYS = 180;

/** Borra las consultas de más de 180 días: para la tendencia bastan los últimos meses. */
export async function purgeOldAddressLookups(now = new Date()): Promise<number> {
  const rows = await db
    .delete(addressLookups)
    .where(lt(addressLookups.at, new Date(now.getTime() - LOOKUP_RETENTION_DAYS * 24 * 60 * 60_000)))
    .returning({ id: addressLookups.id });
  return rows.length;
}

export type AddressLearningWeek = {
  /** El lunes de la semana (AAAA-MM-DD, hora de Cali). */
  week: string;
  lookups: number;
  directory: number;
  google: number;
  places: number;
  central: number;
  failed: number;
  confirmed: number;
  mismatched: number;
};

export type AddressLearning = { weeks: AddressLearningWeek[]; confirmedAddresses: number; knownAddresses: number; pending: number };

/** Por semana (la más reciente primero): cuántas entregas salieron del directorio, de Google, de Places o pasaron a la central, y cuántas confirmaron las entregas. */
export async function addressLearning(weeks = 8, now = new Date()): Promise<AddressLearning> {
  const since = new Date(now.getTime() - weeks * 7 * 24 * 60 * 60_000);
  const week = (column: unknown) => sql<string>`to_char(date_trunc('week', ${column} at time zone 'America/Bogota'), 'YYYY-MM-DD')`;
  const [lookupRows, observationRows, [totals], pending] = await Promise.all([
    db
      .select({ week: week(addressLookups.at), outcome: addressLookups.outcome, n: count() })
      .from(addressLookups)
      .where(gte(addressLookups.at, since))
      .groupBy(sql`1`, addressLookups.outcome),
    db
      .select({ week: week(addressObservations.at), outcome: addressObservations.outcome, n: count() })
      .from(addressObservations)
      .where(gte(addressObservations.at, since))
      .groupBy(sql`1`, addressObservations.outcome),
    db
      .select({
        confirmed: sql<number>`count(*) filter (where ${addresses.source} in ('delivery', 'central', 'pin'))`.mapWith(Number),
        known: sql<number>`count(*) filter (where ${addresses.location} is not null and ${addresses.aliasOf} is null)`.mapWith(Number),
      })
      .from(addresses),
    addressReviewCount(),
  ]);
  const byWeek = new Map<string, AddressLearningWeek>();
  const get = (w: string) => {
    let row = byWeek.get(w);
    if (!row) byWeek.set(w, (row = { week: w, lookups: 0, directory: 0, google: 0, places: 0, central: 0, failed: 0, confirmed: 0, mismatched: 0 }));
    return row;
  };
  for (const r of lookupRows) {
    const row = get(r.week);
    row.lookups += r.n;
    if (r.outcome === "not_found") row.central += r.n;
    else row[r.outcome] += r.n;
  }
  for (const r of observationRows) {
    if (r.outcome === "confirmed") get(r.week).confirmed += r.n;
    if (r.outcome === "review") get(r.week).mismatched += r.n;
  }
  return {
    weeks: [...byWeek.values()].sort((a, b) => b.week.localeCompare(a.week)),
    confirmedAddresses: totals?.confirmed ?? 0,
    knownAddresses: totals?.known ?? 0,
    pending,
  };
}
