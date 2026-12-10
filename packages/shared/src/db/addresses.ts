import { and, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";

import type { AddressKey } from "../domain/address-key";
import { haversineKm } from "../domain/dispatch/haversine";
import { db } from "./client";
import { addresses, addressObservations, assignments, couriers, restaurants, trips, type Address, type AddressReview, type AddressSource } from "./schema";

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

/** La fila de esa dirección con un punto que vale, y la cuenta como usada. */
export async function findAddress(key: DirectoryKey, now = new Date()): Promise<Address | null> {
  const row = await addressByKey(key);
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

/** El id de la fila de esa dirección, creándola sin punto si no existe. */
export async function addressId(key: DirectoryKey): Promise<number> {
  const [created] = await db
    .insert(addresses)
    .values({ municipality: key.municipality, key: key.key, kind: key.kind, text: key.text })
    .onConflictDoNothing()
    .returning({ id: addresses.id });
  if (created) return created.id;
  const [row] = await db
    .select({ id: addresses.id })
    .from(addresses)
    .where(and(eq(addresses.municipality, key.municipality), eq(addresses.key, key.key)));
  return row.id;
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
    .where(and(isNotNull(addresses.review), isNull(addresses.invalidAt)))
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
): Promise<boolean> {
  const values =
    decision.action === "point"
      ? { location: decision.location, source: "central" as const, locatedAt: now, invalidAt: null }
      : { invalidAt: now };
  const rows = await db
    .update(addresses)
    .set({ ...values, review: null, reviewSince: null, updatedAt: now })
    .where(eq(addresses.id, id))
    .returning({ id: addresses.id });
  return rows.length > 0;
}
