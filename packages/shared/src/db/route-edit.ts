import { eq, inArray } from "drizzle-orm";

import { haversineKm } from "../domain/dispatch/haversine";
import type { RouteStop } from "../domain/phase";
import { ROUTE_FACTOR } from "../domain/road-distance";
import { checkReorder, legKm, mergeReorder, restoreSuggested, routeEtas, type StopEta } from "../domain/route-edit";
import { db } from "./client";
import { courierRoute, type CourierRouteStop } from "./courier-route";
import { osrmRouter } from "./quote";
import { courierRoutes, couriers, trips } from "./schema";

/**
 * El domiciliario cambia el orden de su ruta en la app (docs/APP-MOTORIZADOS.md,
 * «La ruta sugerida»). Lo que guarda es el orden que siguen todos: el engine (que
 * mete los pedidos nuevos sin mover lo suyo), Flota, los mensajes y los tiempos.
 */

const key = (s: RouteStop) => `${s.tipo}:${s.pedido}`;
const plain = (s: RouteStop): RouteStop => ({ tipo: s.tipo, pedido: s.pedido });

export type ReorderResult = { ok: true } | { ok: false; reason: "changed" | "deliver_before_pickup" };

/** Guarda el orden que eligió. `proposed`: las paradas que puede mover, en su orden. */
export async function reorderCourierRoute(courierId: number, proposed: RouteStop[]): Promise<ReorderResult> {
  const [full, [saved]] = await Promise.all([courierRoute(courierId), db.select().from(courierRoutes).where(eq(courierRoutes.courierId, courierId)).limit(1)]);
  // La app muestra todos sus pedidos desde que se asignan (también los que a WhatsApp les llegan después):
  // lo que puede mover es la ruta entera.
  const known = full;
  const order = proposed.map(plain);
  const check = checkReorder(known, order);
  if (!check.ok) return check;
  const stops = mergeReorder(full.map(plain), known.map(plain), order);
  const now = new Date();
  await db
    .insert(courierRoutes)
    .values({ courierId, stops, suggested: saved?.suggested ?? saved?.stops ?? full.map(plain), editedAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: courierRoutes.courierId, set: { stops, editedAt: now, updatedAt: now } });
  return { ok: true };
}

/** «Volver a la sugerida»: el orden del engine otra vez. */
export async function restoreSuggestedRoute(courierId: number): Promise<void> {
  const [[saved], full] = await Promise.all([db.select().from(courierRoutes).where(eq(courierRoutes.courierId, courierId)).limit(1), courierRoute(courierId)]);
  if (!saved?.suggested) return;
  const now = new Date();
  await db
    .update(courierRoutes)
    .set({ stops: restoreSuggested(saved.suggested, full.map(plain)), editedAt: null, updatedAt: now })
    .where(eq(courierRoutes.courierId, courierId));
}

/** Si el orden de ahora es el suyo y cuál era el sugerido (las paradas que le quedan, en ese orden). */
export async function routeEditState(courierId: number, current: readonly RouteStop[]): Promise<{ edited: boolean; suggested: RouteStop[] | null }> {
  const [saved] = await db.select().from(courierRoutes).where(eq(courierRoutes.courierId, courierId)).limit(1);
  if (!saved?.editedAt || !saved.suggested) return { edited: false, suggested: null };
  const suggested = restoreSuggested(saved.suggested, current.map(plain));
  const same = suggested.length === current.length && suggested.every((s, i) => key(s) === key(current[i]));
  return { edited: !same, suggested: same ? null : suggested };
}

type LatLng = { lat: number; lng: number };

/**
 * Las distancias por calle se guardan un minuto: la app pregunta cada 4 s y las paradas casi
 * nunca cambian. La moto se redondea a ~100 m (3 decimales): mientras no se mueva más que eso
 * se reutiliza la misma consulta. Sin respuesta de OSRM no se guarda nada.
 */
const TABLE_TTL_MS = 60_000;
const TABLE_MAX = 500;
const tables = new Map<string, { at: number; km: (number | null)[][] }>();

async function cachedTable(points: LatLng[], now: number): Promise<(number | null)[][] | null> {
  const id = points.map((p, i) => (i === 0 ? `${p.lat.toFixed(3)},${p.lng.toFixed(3)}` : `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)).join(";");
  const hit = tables.get(id);
  if (hit && now - hit.at < TABLE_TTL_MS) return hit.km;
  const km = await osrmRouter().table(points);
  if (km) {
    if (tables.size >= TABLE_MAX) tables.delete(tables.keys().next().value!);
    tables.set(id, { at: now, km });
  }
  return km;
}

/**
 * A qué hora llegaría a cada parada en ese orden (por defecto, el de su ruta): por calle con el
 * OSRM propio, corrigiendo las vueltas de las vías de un solo sentido, o en línea recta × 1,3 si
 * no responde. Las recogidas esperan a que la comida esté lista y se comparan con lo prometido.
 * Quien ya cargó la ruta o la posición de la moto (la app, en cada sondeo) las pasa en `loaded`.
 */
export async function courierRouteEtas(
  courierId: number,
  order?: RouteStop[],
  now = new Date(),
  loaded: { known?: CourierRouteStop[]; start?: LatLng | null } = {},
): Promise<{ etas: Map<string, StopEta>; promised: Map<number, Date | null>; source: "calle" | "linea_recta"; endsAt: Date | null }> {
  const known = loaded.known ?? (await courierRoute(courierId));
  const byKey = new Map(known.map((s) => [key(s), s]));
  const stops: CourierRouteStop[] = (order ?? known).flatMap((s) => byKey.get(key(s)) ?? []);
  const tripIds = [...new Set(stops.filter((s) => s.tipo === "R").map((s) => s.pedido))];
  const [start, promised] = await Promise.all([
    loaded.start !== undefined
      ? loaded.start
      : db
          .select({ lat: couriers.lat, lng: couriers.lng })
          .from(couriers)
          .where(eq(couriers.id, courierId))
          .limit(1)
          .then(([me]) => (me && me.lat !== null && me.lng !== null ? { lat: me.lat, lng: me.lng } : null)),
    tripIds.length ? db.select({ id: trips.id, promisedPickupAt: trips.promisedPickupAt, readyAt: trips.readyAt }).from(trips).where(inArray(trips.id, tripIds)) : Promise.resolve([]),
  ]);
  const trip = new Map(promised.map((t) => [t.id, t]));
  const points = [start, ...stops.map((s) => s.point)];
  const located = points.flatMap((p, i) => (p ? [{ p, i }] : []));
  // La moto va primero en la consulta: es el punto que se redondea para reutilizarla.
  const table = located.length >= 2 && start ? await cachedTable(located.map((l) => l.p), now.getTime()) : located.length >= 2 ? await osrmRouter().table(located.map((l) => l.p)) : null;
  const at = new Map(located.map((l, n) => [l.i, n]));
  const km = (i: number, j: number) => {
    const a = points[i];
    const b = points[j];
    if (!a || !b) return null;
    const recta = haversineKm(a, b);
    const ida = table?.[at.get(i)!]?.[at.get(j)!] ?? null;
    if (ida === null) return recta * ROUTE_FACTOR;
    return legKm(ida, table?.[at.get(j)!]?.[at.get(i)!] ?? null, recta);
  };
  const etas = routeEtas(
    stops.map((s) => {
      const t = s.tipo === "R" ? trip.get(s.pedido) : undefined;
      return { point: s.point, readyAt: t?.readyAt ?? null, promisedAt: t?.promisedPickupAt ?? null };
    }),
    now,
    start !== null,
    km,
  );
  const last = etas.at(-1)?.arriveAt ?? null;
  return {
    etas: new Map(stops.map((s, i) => [key(s), etas[i]])),
    promised: new Map(promised.map((t) => [t.id, t.promisedPickupAt])),
    source: table ? "calle" : "linea_recta",
    endsAt: last,
  };
}
