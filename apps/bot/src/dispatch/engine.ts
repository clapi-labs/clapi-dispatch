import { and, asc, eq, inArray, isNull, max } from "drizzle-orm";

import {
  assignTripTo,
  couriersWhoDeclined,
  db,
  deliveryTripCondition,
  dispatchableCourier,
  getBotConfig,
  getDemand,
  getEngineConfig,
  getRoutingConfig,
  openReturnStops,
  openTripCondition,
  owedWeeks,
  returnGroupDebtIds,
  routeReturnDebts,
  saveCourierRoute,
  schema,
  type EngineConfig,
} from "@dispatch/shared/db";
import { customerWaitEndsAt, modeForDemand, tripPhase, type DemandLevel, type DemandMetrics, type RouteStop } from "@dispatch/shared";
import { bogotaDate, dayStart } from "@dispatch/shared/domain/week";

import { buildEvaluarRequest, type SnapshotCourier, type SnapshotTrip } from "@/dispatch/engine-request";
import { refreshEquity, tripsSince } from "@/dispatch/equity";
import { env } from "@/env";

/**
 * El engine (docs/ALGORITMO.md) es el único que asigna en automático, cuando le
 * llega la hora a cada pedido (`settings.engine_config.mode = "auto"`; con
 * `manual` no corre). Si no hay GPS o el engine falla, el pedido sigue
 * esperando con el motivo a la vista, y la central lo puede asignar a mano.
 *
 * Los encargos (`trips.kind = errand`) no pasan por aquí: los asigna solo la
 * central, y la moto que tiene uno queda fuera hasta que lo entregue.
 *
 * Nada de esto envía mensajes: quien llama avisa con los viajes que devuelve.
 */

const ENGINE_TIMEOUT_MS = 3_000;

/** La configuración del engine, el interruptor de km por calle y la demanda
 *  medida en vivo (baja, normal, alta, muy alta; docs/ALGORITMO.md, «Demanda»),
 *  con los números que la decidieron. */
type EngineRunConfig = EngineConfig & {
  porCalle: boolean;
  demanda: DemandLevel;
  modo: "pico" | "normal" | "valle";
  demand: { level: DemandLevel; metrics: DemandMetrics | null };
};

async function engineRunConfig(): Promise<EngineRunConfig> {
  const [engine, routing, demand] = await Promise.all([getEngineConfig(), getRoutingConfig(), getDemand()]);
  return {
    ...engine,
    porCalle: routing.porCalle,
    demanda: demand.level,
    modo: modeForDemand(demand.level),
    demand: { level: demand.level, metrics: demand.metrics },
  };
}

/** En `B`, `pedido` es el pendiente y `motivo` dice a qué vuelve. */
type EngineStop = { tipo: RouteStop["tipo"]; pedido: number | null; motivo?: "datafono" | "plata" };

type EngineResponse = {
  engine_version: string;
  /** Con qué midió los minutos de viaje: `fuente` osrm, haversine o mixta, y
   *  `respaldo` con el motivo si OSRM no respondió. Queda en
   *  engine_evaluations.response. */
  tiempos?: { pedido: string; fuente: string; respaldo: string | null };
  despacho: { despachar_ts: number; faltan_min: number };
  ganador: string | null;
  plan: EngineStop[] | null;
  /** `t_a_min`: minutos hasta que llega al restaurante; `desvio_min` es nulo si está libre. */
  motos: { id: string; elegible: boolean; motivo: string | null; t_a_min?: number; desvio_min?: number | null }[];
  /** Sin ganadora y con todas las motos llenas: en cuánto llegaría la primera que se desocupa. */
  llegada_sin_cupo_min?: number | null;
};

async function callEngine(request: unknown): Promise<EngineResponse> {
  const response = await fetch(`${env.engineUrl}/evaluar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(ENGINE_TIMEOUT_MS),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body?.error ?? ""}`);
  return body as EngineResponse;
}

const EXCLUSION: Record<string, string> = {
  sin_senal: "sin GPS",
  fuera_radio: "lejos",
  cliente_no_contesta: "esperando a un cliente",
  ocupada_sin_multipedido: "ocupadas",
  capacidad: "con el cupo lleno",
  retraso: "retrasarían otro pedido",
  promesa: "llegarían después de lo prometido",
  reserva: "son las únicas que llegan a tiempo a otro pedido prometido",
  desvio: "con mucho desvío",
  comida_espera: "harían esperar la comida",
  en_restaurante: "otra moto ya está en el restaurante",
};

/** "sin GPS: 4, lejos: 1": por qué ninguna moto fue elegible. Lo lee la central. */
function exclusionSummary(motos: EngineResponse["motos"]) {
  const counts = new Map<string, number>();
  for (const m of motos) if (m.motivo) counts.set(m.motivo, (counts.get(m.motivo) ?? 0) + 1);
  return [...counts].map(([motivo, n]) => `${EXCLUSION[motivo] ?? motivo}: ${n}`).join(", ") || "no hay motos conectadas";
}

async function save(tripId: number, values: Partial<typeof schema.engineEvaluations.$inferInsert>) {
  const now = new Date();
  await db
    .insert(schema.engineEvaluations)
    .values({ tripId, ...values, updatedAt: now })
    .onConflictDoUpdate({ target: schema.engineEvaluations.tripId, set: { ...values, updatedAt: now } });
}

/** Las motos conectadas con lo que llevan encima. La que tiene un encargo
 *  abierto no entra: no se le asigna nada hasta que lo entregue. La que debe
 *  el cuadre semanal tampoco (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»):
 *  termina lo que lleva y no recibe más, salvo que la central la haya
 *  conectado igual. */
async function loadCouriers(config: EngineConfig): Promise<SnapshotCourier[]> {
  const [connected, onErrand] = await Promise.all([
    db
      .select()
      .from(schema.couriers)
      // Quien pidió desconectarse (`shift_ending_at`) termina lo que lleva y no recibe más.
      .where(and(eq(schema.couriers.active, true), dispatchableCourier(), inArray(schema.couriers.status, ["available", "busy"]), isNull(schema.couriers.shiftEndingAt))),
    db
      .selectDistinct({ courierId: schema.assignments.courierId })
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(openTripCondition(), eq(schema.trips.kind, "errand"))),
  ]);
  const busyWithErrand = new Set(onErrand.map((r) => r.courierId));
  const owing = await owedWeeks({ ids: connected.map((c) => c.id), honorWaiver: true });
  const couriers = connected.filter((c) => !busyWithErrand.has(c.id) && !owing.has(c.id));
  if (!couriers.length) return [];
  const ids = couriers.map((c) => c.id);

  // La equidad mide la jornada de hoy (hasta la 1:30 a. m. sigue la de ayer):
  // el contador de la moto no vuelve a 0 cada día y el que más días llevaba
  // perdía pedidos frente a los nuevos (13/12).
  const day = bogotaDate(Date.now());
  const today = dayStart(day);
  const [active, delivered, routes, botConfig, returns, tripsToday] = await Promise.all([
    db
      .select({ courierId: schema.assignments.courierId, trip: schema.trips, assignment: schema.assignments })
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(inArray(schema.assignments.courierId, ids), openTripCondition()))
      .orderBy(schema.assignments.assignedAt),
    db
      .select({ courierId: schema.assignments.courierId, last: max(schema.assignments.deliveredAt) })
      .from(schema.assignments)
      .where(inArray(schema.assignments.courierId, ids))
      .groupBy(schema.assignments.courierId),
    db.select().from(schema.courierRoutes).where(inArray(schema.courierRoutes.courierId, ids)),
    getBotConfig(),
    openReturnStops(ids),
    tripsSince(ids, today),
  ]);
  const lastDelivered = new Map(delivered.map((d) => [d.courierId, d.last]));
  const route = new Map(routes.map((r) => [r.courierId, r.stops]));
  const edited = new Set(routes.filter((r) => r.editedAt).map((r) => r.courierId));

  // La que se conectó con las otras ya trabajando arrancó en su promedio (equity.ts).
  const equity = (c: (typeof couriers)[number]) => (config.equidadAlConectarse && c.equityDay === day ? c : null);

  return couriers.map((c) => ({
    id: c.id,
    lat: c.lat,
    lng: c.lng,
    locationUpdatedAt: c.locationUpdatedAt,
    locationMoving: c.locationMoving,
    priority: c.isAdmin || c.isPriority,
    deliveriesThisShift: (tripsToday.get(c.id) ?? 0) + (equity(c)?.equityCredit ?? 0),
    // La espera cuenta desde que se conectó. Sin ese dato, desde que empezó la jornada.
    shiftStartedAt: equity(c)?.equityJoinedAt ?? (c.shiftStartedAt && c.shiftStartedAt > today ? c.shiftStartedAt : today),
    lastDeliveredAt: lastDelivered.get(c.id) ?? null,
    route: route.get(c.id) ?? null,
    routeEdited: edited.has(c.id),
    returns: returns.get(c.id) ?? [],
    activeTrips: active
      .filter((a) => a.courierId === c.id)
      .map((a) => ({
        ...a.trip,
        phase: tripPhase({ ...a.assignment, status: a.trip.status }),
        customerWaitEndsAt: a.assignment.customerWaitAt ? customerWaitEndsAt({ customerWaitAt: a.assignment.customerWaitAt }, botConfig) : null,
        pickedUpAt: a.assignment.pickedUpAt,
      })),
  }));
}

/** Los domicilios que esperan moto (los encargos no: los asigna la central). */
async function loadPending(): Promise<SnapshotTrip[]> {
  // En orden de llegada: el engine los reserva así, el primero primero.
  return db.select().from(schema.trips).where(and(eq(schema.trips.status, "pending"), deliveryTripCondition())).orderBy(asc(schema.trips.createdAt));
}

type Evaluated = { winner: number; faltan: number; plan: EngineStop[] | null } | null;

/** Evalúa un viaje y guarda por qué sigue esperando. `null` si no hay ganadora o
 *  no se pudo evaluar; ahí queda el motivo para quien lo mire. */
async function evaluate(
  trip: typeof schema.trips.$inferSelect,
  previous: number,
  couriers: SnapshotCourier[],
  now: Date,
  config: EngineRunConfig,
  pending: SnapshotTrip[],
): Promise<{ result: Evaluated; common: Partial<typeof schema.engineEvaluations.$inferInsert> }> {
  // Quien canceló este pedido desde la app no lo vuelve a recibir.
  const declined = await couriersWhoDeclined(trip.id);
  const candidates = declined.size ? couriers.filter((c) => !declined.has(c.id)) : couriers;
  const built = buildEvaluarRequest(trip, candidates, now, config, pending);
  // Con qué modo se evaluó y la demanda de ese momento, como queda el resto.
  const asked = { mode: config.modo, demand: config.demand };
  if (!built.ok) {
    await save(trip.id, { ...asked, status: "waiting", reason: `Faltan datos: ${built.missing.join(", ")}` });
    return { result: null, common: {} };
  }

  const evaluations = previous + 1;
  let response: EngineResponse;
  try {
    response = await callEngine(built.request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[engine] falló con el viaje ${trip.id}:`, message);
    await save(trip.id, { ...asked, status: "waiting", reason: `Engine: ${message}`, request: built.request, evaluations });
    return { result: null, common: {} };
  }

  const faltan = response.despacho.faltan_min;
  const winner = response.ganador === null ? null : Number(response.ganador);
  const common = {
    ...asked,
    courierId: winner,
    faltanMin: faltan,
    dispatchAt: new Date(response.despacho.despachar_ts * 1000),
    engineVersion: response.engine_version,
    request: built.request,
    response,
    evaluations,
  };

  if (winner === null) {
    await save(trip.id, { ...common, status: "waiting", reason: `Sin motos elegibles (${exclusionSummary(response.motos)})` });
    return { result: null, common };
  }
  return { result: { winner, faltan, plan: response.plan }, common };
}

/** Evalúa un pedido pendiente y, si ya es hora, se lo asigna a la ganadora y
 *  guarda su ruta. Devuelve si quedó asignado. */
async function assignIfDue(
  trip: typeof schema.trips.$inferSelect,
  previous: number,
  couriers: SnapshotCourier[],
  config: EngineRunConfig,
  pending: SnapshotTrip[],
) {
  const now = new Date();
  const { result, common } = await evaluate(trip, previous, couriers, now, config, pending);
  if (!result) return false;
  if (result.faltan > 0) {
    await save(trip.id, { ...common, status: "waiting", reason: `Se despacha en ${result.faltan} min` });
    return false;
  }

  const assigned = await assignTripTo(trip.id, result.winner);
  if (!assigned) {
    // Otro tick (o la central) se lo llevó mientras se evaluaba: ya está decidido, y quien ganó
    // anotó su decisión. Solo si sigue pendiente se anota por qué espera.
    const [pending] = await db.select({ id: schema.trips.id }).from(schema.trips).where(and(eq(schema.trips.id, trip.id), eq(schema.trips.status, "pending")));
    if (pending) await save(trip.id, { ...common, status: "waiting", reason: "La moto elegida ya no está disponible" });
    return false;
  }
  // El viaje ya tiene moto: lo que sigue es anotar la ruta y la decisión. Si eso falla (la base, por
  // ejemplo) no puede perderse el aviso: se devuelve como asignado igual y quien llama lo avisa.
  try {
    if (result.plan) {
      await saveCourierRoute(result.winner, result.plan.map((s) => ({ tipo: s.tipo, pedido: s.pedido ?? trip.id })));
      // La plata que el engine metió porque recoge en ese restaurante ya va en su
      // ruta: paga en la misma vuelta.
      for (const s of result.plan) if (s.tipo === "B" && s.motivo === "plata" && s.pedido !== null) await routeReturnDebts(await returnGroupDebtIds(s.pedido));
    }
    await save(trip.id, { ...common, status: "decided", reason: null, decidedAt: now });
  } catch (error) {
    console.error(`[engine] el viaje ${trip.id} quedó asignado pero no se pudo anotar la decisión:`, error);
  }
  return true;
}

/** Modo `auto`: los pendientes, el más viejo primero. Tras cada asignación se
 *  vuelve a leer la flota: esa moto ya tiene otra ruta para el siguiente pedido. */
async function runAuto(config: EngineRunConfig): Promise<number[]> {
  const rows = await db
    .select({ trip: schema.trips, evaluation: schema.engineEvaluations })
    .from(schema.trips)
    .leftJoin(schema.engineEvaluations, eq(schema.engineEvaluations.tripId, schema.trips.id))
    // Los encargos los asigna solo la central.
    .where(and(eq(schema.trips.status, "pending"), deliveryTripCondition()))
    .orderBy(asc(schema.trips.createdAt));
  if (!rows.length) return [];

  const assigned: number[] = [];
  let couriers = await loadCouriers(config);
  for (const { trip, evaluation } of rows) {
    // Los que siguen esperando: los que tienen hora prometida no se pueden quedar sin moto (#161).
    const pending = rows.map((r) => r.trip).filter((t) => !assigned.includes(t.id));
    if (await assignIfDue(trip, evaluation?.evaluations ?? 0, couriers, config, pending)) {
      assigned.push(trip.id);
      couriers = await loadCouriers(config);
    }
  }
  return assigned;
}

/** Sin esto se asigna igual, con lo último que se anotó. */
async function refreshEquitySafely() {
  try {
    await refreshEquity();
  } catch (error) {
    console.error("[engine] no se pudo anotar quién se conectó para la equidad:", error);
  }
}

/** Lo corre el tick. Devuelve los viajes que acaban de recibir moto. */
export async function runEngine(): Promise<number[]> {
  if (!env.engineUrl) return [];
  await refreshEquitySafely();
  const config = await engineRunConfig();
  return config.mode === "auto" ? runAuto(config) : [];
}

/** Un pedido recién confirmado: el engine lo despacha en el acto si ya es hora;
 *  si no, queda pendiente y lo toma el tick. En modo `manual` no hace nada: lo
 *  asigna la central. Devuelve si quedó asignado ya. */
export async function dispatchTrip(tripId: number): Promise<boolean> {
  if (!env.engineUrl) return false;
  const [trip] = await db
    .select()
    .from(schema.trips)
    .where(and(eq(schema.trips.id, tripId), eq(schema.trips.status, "pending"), deliveryTripCondition()))
    .limit(1);
  if (!trip) return false;
  try {
    const config = await engineRunConfig();
    if (config.mode !== "auto") return false;
    await refreshEquitySafely();
    return await assignIfDue(trip, 0, await loadCouriers(config), config, await loadPending());
  } catch (error) {
    console.error(`[engine] no se pudo despachar el viaje ${tripId}:`, error);
    return false;
  }
}

/** En cuánto llegaría al restaurante la moto que ganaría un pedido. */
export type SimulatedPickup = { arrivalMin: number; free: boolean };

/**
 * Un pedido que todavía no existe (#160): el engine lo evalúa como si fuera a
 * asignarlo, pero no se asigna ni se guarda nada. Sirve para decirle al
 * restaurante el tiempo antes de confirmar, así que corre aunque el engine
 * esté en modo manual. Nulo si no se puede saber (sin engine, sin motos que
 * puedan tomarlo, o falló): quien llama usa el tiempo de siempre.
 */
export async function simulatePickup(
  order: { restaurantId: number | null; pickup: { lat: number; lng: number }; delivery: { lat: number; lng: number } | null; readyAt: Date },
  now = new Date(),
): Promise<SimulatedPickup | null> {
  if (!env.engineUrl) return null;
  try {
    const config = await engineRunConfig();
    const [couriers, pending] = await Promise.all([loadCouriers(config), loadPending()]);
    const trip = { id: 0, restaurantId: order.restaurantId, pickupLocation: order.pickup, deliveryLocation: order.delivery, readyAt: order.readyAt };
    // Con los pendientes prometidos: el tiempo que se le dice no cuenta con una moto que ya es de otro.
    const built = buildEvaluarRequest(trip, couriers, now, config, pending);
    if (!built.ok) return null;
    const response = await callEngine(built.request);
    const winner = response.motos.find((m) => m.id === response.ganador);
    // Todas llenas (con lo ya prometido): el tiempo es el de la primera que se desocupa, no el de siempre.
    if (!winner && response.llegada_sin_cupo_min != null) return { arrivalMin: response.llegada_sin_cupo_min, free: false };
    if (!winner || winner.t_a_min == null) return null;
    return { arrivalMin: winner.t_a_min, free: winner.desvio_min == null };
  } catch (error) {
    console.error("[engine] no se pudo simular el pedido:", error instanceof Error ? error.message : error);
    return null;
  }
}
