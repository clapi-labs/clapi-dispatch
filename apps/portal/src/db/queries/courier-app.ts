import { eq } from "drizzle-orm";

import { courierAppTrips, db, knownCourierRoute, osrmRouter, schema } from "@dispatch/shared/db";
import { clock, haversineKm, navigationLinks, revealsCustomer, routeLineText, type TripPhase } from "@dispatch/shared";

/** A cuánto se mide el tiempo por calle: lo mismo que supone el algoritmo (25 km/h). */
const SPEED_KM_H = 25;

export type AppRouteStep = {
  key: string;
  kind: "R" | "C" | "W" | "V" | "B";
  title: string;
  subtitle: string | null;
  point: { lat: number; lng: number } | null;
};

export type AppRoute = {
  position: { lat: number; lng: number } | null;
  steps: AppRouteStep[];
  /** El trazado por calle desde donde está hasta la última parada con punto. */
  path: [number, number][];
  source: "calle" | "linea_recta";
  km: number | null;
  minutes: number | null;
  /** A dónde lo lleva «Abrir en el mapa»: la siguiente parada con punto. */
  next: { label: string; waze: string; maps: string } | null;
};

const lengthKm = (path: [number, number][]) => path.slice(1).reduce((km, p, i) => km + haversineKm({ lat: path[i][0], lng: path[i][1] }, { lat: p[0], lng: p[1] }), 0);

/**
 * La ruta que ve el domiciliario en «Ruta»: sus paradas en orden con el trazado
 * por calle del OSRM propio (línea recta si no responde; nunca llama a Google),
 * los km y los minutos. Lo del cliente (dónde vive) solo aparece desde que
 * tiene el pedido, como en «Pedidos»: antes de recoger, la entrega es solo el barrio.
 */
export async function courierAppRoute(courierId: number): Promise<AppRoute> {
  const [[courier], stops, trips] = await Promise.all([
    db.select({ lat: schema.couriers.lat, lng: schema.couriers.lng }).from(schema.couriers).where(eq(schema.couriers.id, courierId)).limit(1),
    knownCourierRoute(courierId),
    courierAppTrips(courierId),
  ]);
  const phase = new Map<number, TripPhase>(trips.map((t) => [t.id, t.phase]));
  const detail = new Map(trips.map((t) => [t.id, t]));

  const steps = stops.map((s): AppRouteStep => {
    const key = `${s.tipo}:${s.pedido}`;
    const trip = s.tipo === "B" ? null : detail.get(s.pedido);
    const atCustomer = s.tipo === "C" || s.tipo === "W";
    const revealed = !atCustomer || (phase.has(s.pedido) && revealsCustomer(phase.get(s.pedido)!));
    const point = revealed ? s.point : null;
    if (s.line.tipo === "B") return { key, kind: "B", title: routeLineText(s.line), subtitle: null, point };
    if (s.tipo === "R") {
      const ready = clock(trip?.pickup.readyAt);
      return { key, kind: "R", title: `Recoger en ${s.line.restaurant}`, subtitle: [s.line.code, trip?.pickup.address, ready ? `lista ${ready}` : null].filter(Boolean).join(" · "), point };
    }
    if (s.tipo === "C") {
      const where = trip?.delivery.address ?? s.line.zone ?? "el cliente";
      return { key, kind: "C", title: `Entregar en ${where}`, subtitle: s.line.code, point };
    }
    return { key, kind: s.tipo, title: routeLineText(s.line), subtitle: null, point };
  });

  const position = courier?.lat != null && courier.lng != null ? { lat: courier.lat, lng: courier.lng } : null;
  const points = [...(position ? [position] : []), ...steps.flatMap((s) => (s.point ? [s.point] : []))];
  const traced = points.length >= 2 ? await osrmRouter().path(points) : { points: [] as [number, number][], source: "linea_recta" as const };
  const km = traced.points.length >= 2 ? lengthKm(traced.points) : null;

  const target = steps.find((s) => s.point);
  return {
    position,
    steps,
    path: traced.points,
    source: traced.source,
    km: km === null ? null : Math.round(km * 10) / 10,
    minutes: km === null ? null : Math.max(1, Math.round((km / SPEED_KM_H) * 60)),
    next: target?.point ? { label: target.title, ...navigationLinks(target.point, target.title) } : null,
  };
}
