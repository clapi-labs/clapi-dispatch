import { and, eq, isNotNull, lt, sql } from "drizzle-orm";

import type { AddressKey } from "../domain/address-key";
import { db } from "./client";
import { addresses, type Address, type AddressSource } from "./schema";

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

/** La fila de esa dirección con un punto que vale, y la cuenta como usada. */
export async function findAddress(key: DirectoryKey, now = new Date()): Promise<Address | null> {
  const [row] = await db
    .select()
    .from(addresses)
    .where(and(eq(addresses.municipality, key.municipality), eq(addresses.key, key.key)));
  if (!row || !usablePoint(row, now)) return null;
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
