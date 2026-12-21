import type { RouteStop } from "./phase";

/**
 * El domiciliario cambia el orden de su ruta en la app (docs/APP-MOTORIZADOS.md,
 * «La ruta sugerida»): el sistema propone, él decide. Aquí, puro: qué órdenes se
 * aceptan, cómo quedan los pedidos que todavía no conoce y a qué hora llegaría a
 * cada parada con el orden que eligió.
 */

const key = (s: RouteStop) => `${s.tipo}:${s.pedido}`;

/** Las paradas que puede mover: recoger, entregar y regresar al restaurante. La espera a un
 *  cliente que no contesta y la devolución del pedido van siempre primero. */
export function isMovable(s: RouteStop): boolean {
  return s.tipo === "R" || s.tipo === "C" || s.tipo === "B";
}

export type ReorderCheck = { ok: true } | { ok: false; reason: "changed" | "deliver_before_pickup" };

/**
 * ¿Sirve este orden? Tiene que traer exactamente las paradas que se pueden mover de la ruta
 * que conoce ahora (si no, la ruta cambió mientras la editaba: un pedido nuevo, uno que se le
 * quitó, uno que ya recogió) y ningún pedido se entrega antes de recogerlo.
 */
export function checkReorder(current: readonly RouteStop[], proposed: readonly RouteStop[]): ReorderCheck {
  const movable = current.filter(isMovable).map(key).sort();
  const asked = proposed.map(key);
  if (new Set(asked).size !== asked.length || movable.length !== asked.length || [...asked].sort().some((k, i) => k !== movable[i])) return { ok: false, reason: "changed" };
  const picked = new Set<number>();
  const pickups = new Set(proposed.filter((s) => s.tipo === "R").map((s) => s.pedido));
  for (const s of proposed) {
    if (s.tipo === "R") picked.add(s.pedido);
    if (s.tipo === "C" && pickups.has(s.pedido) && !picked.has(s.pedido)) return { ok: false, reason: "deliver_before_pickup" };
  }
  return { ok: true };
}

/**
 * El plan que se guarda: lo urgente primero (esperar al cliente, devolver), luego el orden que
 * eligió y, en su lugar de antes, las paradas de los pedidos que todavía no se le avisaron (van
 * detrás de la misma parada que antes; si no tenían ninguna delante, al principio).
 */
export function mergeReorder(plan: readonly RouteStop[], known: readonly RouteStop[], proposed: readonly RouteStop[]): RouteStop[] {
  const knownKeys = new Set(known.map(key));
  const urgent = known.filter((s) => !isMovable(s));
  const result: RouteStop[] = [...urgent, ...proposed];
  let anchor: string | null = null;
  const hidden: { stop: RouteStop; after: string | null }[] = [];
  for (const s of plan) {
    if (knownKeys.has(key(s))) anchor = key(s);
    else hidden.push({ stop: s, after: anchor });
  }
  for (const h of hidden) {
    // Detrás de su ancla y de lo oculto que ya se puso detrás de ella, para no invertir su orden.
    let at = h.after === null ? urgent.length : result.findIndex((s) => key(s) === h.after) + 1;
    while (at < result.length && hidden.some((o) => o.stop === result[at])) at++;
    result.splice(at, 0, h.stop);
  }
  return result;
}

/** «Volver a la sugerida»: el orden del engine con lo que ya no está afuera y, al final, lo que no conocía. */
export function restoreSuggested(suggested: readonly RouteStop[], current: readonly RouteStop[]): RouteStop[] {
  const now = new Set(current.map(key));
  const kept = suggested.filter((s) => now.has(key(s)));
  const keptKeys = new Set(kept.map(key));
  return [...kept, ...current.filter((s) => !keptKeys.has(key(s)))];
}

// ---------------------------------------------------------------------------
// A qué hora llega a cada parada
// ---------------------------------------------------------------------------

/** Lo mismo que supone el engine: 25 km/h y 1 min en cada parada (`VELOCIDAD_KMH`, `T_PARADA_MIN`). */
export const ETA_SPEED_KMH = 25;
export const ETA_STOP_MIN = 1;

/**
 * El tramo por calle de i a j, corrigiendo el error de las vías de un solo sentido: el mapa a
 * veces da una vuelta larga en un sentido (3,1 km) donde de vuelta son 0,5 (20/12, Salsa y Ají
 * → Bochalema). En moto ese rodeo no se hace: si la ida es mucho más larga que la vuelta, se
 * toma la vuelta. Nunca menos que la línea recta.
 */
export function legKm(ida: number, vuelta: number | null, recta: number): number {
  const asymmetric = vuelta !== null && ida > vuelta * 1.5 && ida - vuelta > 0.8;
  return Math.max(asymmetric ? vuelta : ida, recta);
}

export type EtaStop = {
  point: { lat: number; lng: number } | null;
  /** Recoger: la comida no sale antes de esto. */
  readyAt?: Date | null;
  /** Recoger: la hora prometida al restaurante. */
  promisedAt?: Date | null;
};

export type StopEta = {
  /** Cuándo llega; nulo si la parada (o la de antes sin punto) no tiene dónde. */
  arriveAt: Date | null;
  /** Cuánto espera la comida ahí (recoger antes de que esté lista). */
  waitMin: number;
  /** Minutos después de lo prometido al restaurante (positivo: tarde). Nulo sin promesa. */
  lateMin: number | null;
};

/**
 * Las horas de llegada en ese orden. `km(i, j)` da los km entre los puntos `i` y `j`, donde 0 es
 * donde está la moto y `k + 1` la parada `k`; nulo si no se sabe. Sin punto de partida, o una
 * parada sin punto, corta la cuenta desde ahí: no se inventa.
 */
export function routeEtas(stops: readonly EtaStop[], now: Date, start: boolean, km: (i: number, j: number) => number | null): StopEta[] {
  let clock: number | null = start ? now.getTime() : null;
  let from = 0;
  return stops.map((s, k) => {
    const here = k + 1;
    const d = clock !== null && s.point ? km(from, here) : null;
    if (d === null) {
      clock = null;
      return { arriveAt: null, waitMin: 0, lateMin: null };
    }
    const arrive: number = clock! + (d / ETA_SPEED_KMH) * 3_600_000;
    const ready = s.readyAt?.getTime() ?? 0;
    const waitMin = Math.max(0, (ready - arrive) / 60_000);
    clock = Math.max(arrive + ETA_STOP_MIN * 60_000, ready);
    from = here;
    const lateMin = s.promisedAt ? Math.round((arrive - s.promisedAt.getTime()) / 60_000) : null;
    return { arriveAt: new Date(arrive), waitMin, lateMin };
  });
}
