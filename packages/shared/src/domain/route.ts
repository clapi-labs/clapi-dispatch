import { isBusyDemand, type DemandLevel } from "./demand";
import { orderStops, type RouteStop, type StopKind } from "./phase";
import { normalizeName } from "./restaurant-identity";
import type { ReturnDebtReason } from "./return-debts";

/**
 * La ruta completa del domiciliario: las paradas de sus pedidos y los regresos
 * al restaurante por un pendiente (docs/FLUJO-DOMICILIARIO.md, «La ruta en los
 * mensajes», y docs/ALGORITMO.md, «Regresos al restaurante»). Lo que no
 * depende de la base: dónde entra un regreso, cuál es del mismo restaurante y
 * cómo se le escribe la ruta.
 */

// ---------------------------------------------------------------------------
// Dónde va un regreso
// ---------------------------------------------------------------------------

/**
 * Un regreso al restaurante: el grupo de pendientes del mismo domiciliario,
 * restaurante y motivo, que se hace en una sola vuelta. `id` es el pendiente
 * más viejo del grupo: con él se guarda la parada `B` en la ruta.
 */
export type ReturnStop = {
  id: number;
  reason: ReturnDebtReason;
  restaurantId: number | null;
  restaurantName: string;
  /** Si va en la ruta: el datáfono y el pedido devuelto siempre; la plata, desde que se le pidió
   *  pasar a pagar (demanda baja con la moto libre, «Mandar ya» o porque
   *  recoge en ese restaurante). */
  inRoute: boolean;
};

/**
 * Las paradas pendientes en orden, regresos incluidos. Lo que el último plan
 * conoce va en su orden (`orderStops`). Un regreso que el plan todavía no
 * conocía entra así:
 *
 * - con demanda baja, apenas entregue lo que lleva encima y antes de la
 *   siguiente recogida (el datáfono lo necesita el restaurante);
 * - con demanda alta, al final.
 *
 * En los dos casos nunca con comida de un cliente a bordo. Es la misma regla
 * que usan los casos del engine (`ubicar_regreso` en apps/engine/casos.py).
 */
export function orderRoute(
  plan: RouteStop[] | null | undefined,
  trips: { id: number; stops: StopKind[] }[],
  returns: Pick<ReturnStop, "id" | "inRoute">[],
  level: DemandLevel,
): RouteStop[] {
  const routed = returns.filter((r) => r.inRoute);
  const all = orderStops(plan, [...trips, ...routed.map((r) => ({ id: r.id, stops: ["B" as StopKind] }))]);
  const known = (s: RouteStop) => plan?.some((p) => p.tipo === s.tipo && p.pedido === s.pedido) ?? false;
  const fresh = all.filter((s) => s.tipo === "B" && !known(s));
  if (isBusyDemand(level) || !fresh.length) return all;

  const route = all.filter((s) => !fresh.includes(s));
  const at = firstEmptyHanded(route);
  return [...route.slice(0, at), ...fresh, ...route.slice(at)];
}

/** La primera posición en que no lleva comida de nadie: lo que ya recogió se
 *  entrega antes. */
function firstEmptyHanded(route: RouteStop[]): number {
  const picks = new Set(route.filter((s) => s.tipo === "R").map((s) => s.pedido));
  const aboard = new Set(route.filter((s) => s.tipo === "C" && !picks.has(s.pedido)).map((s) => s.pedido));
  for (const [i, s] of route.entries()) {
    if (!aboard.size) return i;
    if (s.tipo === "R") aboard.add(s.pedido);
    if (s.tipo === "C") aboard.delete(s.pedido);
  }
  return route.length;
}

/**
 * Los pedidos que ya lleva en la maleta (en la ruta solo queda su entrega) y
 * que entrega después de recoger `tripId`: la ruta lo devuelve a recoger con
 * comida encima. El engine solo lo propone si a ese cliente le cuesta poco
 * (`R_MAX_A_BORDO_MIN`), y al domiciliario se le dice como sugerencia.
 */
export function aboardBefore(route: RouteStop[], tripId: number): number[] {
  const pickup = route.findIndex((s) => s.tipo === "R" && s.pedido === tripId);
  if (pickup < 0) return [];
  const picks = new Set(route.filter((s) => s.tipo === "R").map((s) => s.pedido));
  return route.slice(pickup + 1).filter((s) => s.tipo === "C" && !picks.has(s.pedido)).map((s) => s.pedido);
}

/** El regreso es al restaurante donde recoge: por su id si los dos lo tienen,
 *  si no por el nombre, sin tildes ni mayúsculas. */
export function sameRestaurant(
  a: { restaurantId: number | null; restaurantName: string },
  b: { restaurantId: number | null; restaurantName: string },
): boolean {
  if (a.restaurantId !== null && b.restaurantId !== null) return a.restaurantId === b.restaurantId;
  const name = normalizeName(a.restaurantName);
  return name.length > 0 && name === normalizeName(b.restaurantName);
}

// ---------------------------------------------------------------------------
// Cómo se le escribe
// ---------------------------------------------------------------------------

/** Una parada con lo que hace falta para escribirla. */
export type RouteLine =
  | { tipo: "R" | "C" | "W" | "V"; code: string; restaurant: string; zone: string | null; readyAt?: Date | null }
  | { tipo: "B"; reason: ReturnDebtReason; restaurant: string };

/** «Recoge A-08 en Donde Lucho», «Devuelve el datáfono en Donde Lucho». */
export function routeLineText(line: RouteLine): string {
  if (line.tipo === "B") {
    if (line.reason === "pedido") return `Devuelve el pedido en ${line.restaurant}`;
    return line.reason === "datafono" ? `Devuelve el datáfono en ${line.restaurant}` : `Paga en ${line.restaurant}`;
  }
  const zone = line.zone ? ` (${line.zone})` : "";
  switch (line.tipo) {
    case "R":
      return `Recoge ${line.code} en ${line.restaurant}`;
    case "C":
      return `Entrega ${line.code}${zone}`;
    case "W":
      return `Espera al cliente de ${line.code}${zone}`;
    case "V":
      return `Devuelve ${line.code} en ${line.restaurant}`;
  }
}

/** Cuántas cosas distintas tiene por hacer: cada pedido (recoger y entregar
 *  son uno) y cada regreso. */
export function errands(lines: RouteLine[]): number {
  return new Set(lines.map((l) => (l.tipo === "B" ? `B:${l.reason}:${l.restaurant}` : `T:${l.code}`))).size;
}

/** Lo que identifica una parada, para saber si la ruta cambió: «R:A-08», «B:datafono:La Brasa». */
export function routeKey(line: RouteLine): string {
  return line.tipo === "B" ? `B:${line.reason}:${line.restaurant}` : `${line.tipo}:${line.code}`;
}

/**
 * Si hay que mandarle la ruta otra vez: cuando entra una parada que no tenía o
 * cambia el orden. Que se vayan las que ya hizo (avanza) no la cambia.
 */
export function routeChanged(sent: string[] | null, current: string[]): boolean {
  if (!sent) return true;
  if (current.some((k) => !sent.includes(k))) return true;
  const kept = sent.filter((k) => current.includes(k));
  return kept.some((k, i) => k !== current[i]);
}

const KEYCAPS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];

function hourText(date: Date) {
  return date.toLocaleTimeString("es-CO", { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZone: "America/Bogota" });
}

/** Un paso de la ruta: la acción en negrilla y, en las recogidas, a qué hora está la comida. */
function stepText(line: RouteLine, now: Date): string {
  const text = routeLineText(line);
  if (line.tipo !== "R") return text;
  if (!line.readyAt) return text;
  return line.readyAt.getTime() > now.getTime() ? `${text} · lista a las ${hourText(line.readyAt)}` : `${text} · ya está lista`;
}

/**
 * La ruta recomendada, en un mensaje aparte (docs/FLUJO-DOMICILIARIO.md, «La
 * ruta»): sale cuando tiene dos o más cosas por hacer, regresos incluidos, y
 * otra vez («actualizada») solo cuando cambia. Con un solo pedido el mensaje
 * del pedido ya dice lo mismo: `null`.
 *
 *     🧭 *Tu ruta recomendada*
 *
 *     1️⃣ Entrega A-07 (San Fernando)
 *     ⬇️
 *     2️⃣ Recoge A-08 en Donde Lucho · lista a las 18:28
 *     ⬇️
 *     3️⃣ Entrega A-08 (El Peñón)
 */
export function routeMessage(lines: RouteLine[], { updated = false, now = new Date() }: { updated?: boolean; now?: Date } = {}): string | null {
  if (lines.length < 2 || errands(lines) < 2) return null;
  const steps = lines.map((l, i) => `${KEYCAPS[i] ?? `${i + 1}.`} ${stepText(l, now)}`);
  return [updated ? "🔄 *Tu ruta actualizada*" : "🧭 *Tu ruta recomendada*", "", steps.join("\n⬇️\n"), "", "Hazla en este orden. Si cambia, te la mandamos otra vez."].join("\n");
}

/** «♻️ Aprovecha y devuelve el datáfono en Donde Lucho»: recoge donde tiene un
 *  pendiente y lo hace en la misma vuelta. */
export function sameTripReturnText(reasons: ReturnDebtReason[], restaurant: string): string | null {
  const parts = [reasons.includes("pedido") && "devuelve el pedido", reasons.includes("datafono") && "devuelve el datáfono", reasons.includes("plata") && "paga"].filter(
    (p): p is string => !!p,
  );
  if (!parts.length) return null;
  const what = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
  return `♻️ *Aprovecha y ${what} en ${restaurant}.*`;
}

/** Con demanda baja y la moto libre: que pase a pagar lo que debe. */
export function idlePayText(restaurant: string, codes: string): string {
  return `💵 Aprovecha: pasa por ${restaurant} a pagar${codes ? ` (${codes})` : ""}. Cuando lo hagas, toca «Ya pagué».`;
}
