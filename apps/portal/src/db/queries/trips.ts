import { and, desc, eq, gte, isNotNull, ne, or, sql } from "drizzle-orm";

import { courierRoutesFor, db, getBotConfig, getEngineConfig, openTripCondition, routeKm, schema, tripChargeHistory, type CourierRouteStop } from "@dispatch/shared/db";
import { isTripOpen, phaseAlertAt, tripBlockage, type DeliveryPlace } from "@dispatch/shared";
import { bogotaDate, dayStart } from "@/lib/week";

export type TripRow = typeof schema.trips.$inferSelect;
export type AssignmentRow = typeof schema.assignments.$inferSelect;

export type TripWithAssignment = TripRow & {
  courierName: string | null;
  courierId: number | null;
  courierPhone: string | null;
  assignedAt: Date | null;
  deliveredAt: Date | null;
  /** Kilómetros del domicilio, los mismos con que se cotizó (por calle con el
   *  interruptor encendido); nulo si falta alguna de las dos ubicaciones. */
  distanceKm: number | null;
  /** Cuándo WhatsApp avisó que leyó el mensaje. */
  readAt: Date | null;
  /** Cuándo el motorizado tocó «Voy en camino». */
  seenAt: Date | null;
  /** Cuándo se le recordó «Voy en camino». */
  seenReminderAt: Date | null;
  /** Cuándo el GPS lo vio llegar a la recogida. */
  atPickupAt: Date | null;
  /** Cuándo tocó «Recogí», o cuándo el GPS lo vio salir de la recogida. */
  pickedUpAt: Date | null;
  /** Cuándo el GPS lo vio llegar a la entrega, y salir sin haberla marcado. */
  atDeliveryAt: Date | null;
  leftDeliveryAt: Date | null;
  /** Avisó que el cliente no contesta, y cuándo pasó a devolver el pedido. */
  customerWaitAt: Date | null;
  undeliveredAt: Date | null;
  /** Cuándo se le recordó que ya estaba listo. */
  pickupReminderAt: Date | null;
  deliveryPlace: DeliveryPlace | null;
  /** La nota que el domiciliario le puso en su app. */
  courierNote: string | null;
  /** Entregó y está volviendo a recogida. */
  returnStartedAt: Date | null;
  finishedAt: Date | null;
  /** Desde cuándo sale en rojo si sigue en esa fase. `null` si no hay nada que
   *  vigilar. */
  alertAt: Date | null;
  /** El bloqueo real que avisa al celular (`tripBlockage`), y desde cuándo;
   *  `null` si el viaje no está atascado. Lo usa el timbre del portal. */
  blockageKind: string | null;
  blockageAt: Date | null;
  /** Con el engine asignando: por qué sigue pendiente, y cuándo se despacha. */
  dispatchNote: string | null;
  dispatchAt: Date | null;
  /** La moto que el engine eligió y espera a que deba salir (`dispatchAt`). */
  dispatchCourierName: string | null;
};

/** Lo que el tablero necesita: los viajes abiertos (sin importar cuándo se
 *  crearon) y los que se movieron en la jornada de hoy (hora de Colombia; hasta la 1:30 a. m. sigue la de ayer) — no toda la historia,
 *  que crece cada día y se pedía completa en cada actualización. El arqueo
 *  saca sus cifras aparte. Con el domiciliario asignado si lo hay: `leftJoin`
 *  porque un viaje recién creado todavía no tiene fila en `assignments`. El
 *  teléfono sale de `couriers`: la asignación solo guarda el nombre. */
export async function listTrips(): Promise<TripWithAssignment[]> {
  return (await loadTrips()).trips;
}

/** Una moto en el mapa de Viajes: en turno y con posición. `next`: hacia dónde
 *  va, el punto de su primera parada (la de su ruta, la misma del WhatsApp). */
export type MapCourier = {
  id: number;
  name: string;
  status: schema.CourierStatus;
  lat: number;
  lng: number;
  locationUpdatedAt: Date | null;
  locationMoving: boolean | null;
  next: { lat: number; lng: number } | null;
};

/**
 * Los viajes y, para el mapa de Viajes, las motos en turno con posición. Va en
 * la misma consulta que los viajes (no en otra que se repita aparte): una
 * lectura liviana de `couriers`, y la ruta de cada una ya la calculó
 * `loadTrips`. Sin foto: pesa, y se pide solo al tocar una moto.
 */
export async function listTripsWithCouriers(): Promise<{ trips: TripWithAssignment[]; couriers: MapCourier[] }> {
  const [{ trips, routes }, rows] = await Promise.all([
    loadTrips(),
    db
      .select({
        id: schema.couriers.id,
        name: schema.couriers.name,
        status: schema.couriers.status,
        lat: schema.couriers.lat,
        lng: schema.couriers.lng,
        locationUpdatedAt: schema.couriers.locationUpdatedAt,
        locationMoving: schema.couriers.locationMoving,
      })
      .from(schema.couriers)
      .where(and(eq(schema.couriers.active, true), ne(schema.couriers.status, "offline"), isNotNull(schema.couriers.lat), isNotNull(schema.couriers.lng))),
  ]);
  const couriers = rows.map((c) => ({
    ...c,
    lat: c.lat!,
    lng: c.lng!,
    next: routes.get(c.id)?.find((s) => s.point)?.point ?? null,
  }));
  return { trips, couriers };
}

async function loadTrips(): Promise<{ trips: TripWithAssignment[]; routes: Map<number, CourierRouteStop[]> }> {
  const [config, { mode }] = await Promise.all([getBotConfig(), getEngineConfig()]);
  const rows = await db
    .select({
      trip: schema.trips,
      courierName: schema.assignments.courierName,
      courierId: schema.assignments.courierId,
      courierPhone: schema.couriers.phone,
      assignedAt: schema.assignments.assignedAt,
      notifiedAt: schema.assignments.notifiedAt,
      deliveredAt: schema.assignments.deliveredAt,
      readAt: schema.assignments.readAt,
      seenAt: schema.assignments.seenAt,
      seenReminderAt: schema.assignments.seenReminderAt,
      atPickupAt: schema.assignments.atPickupAt,
      pickedUpAt: schema.assignments.pickedUpAt,
      atDeliveryAt: schema.assignments.atDeliveryAt,
      leftDeliveryAt: schema.assignments.leftDeliveryAt,
      customerWaitAt: schema.assignments.customerWaitAt,
      undeliveredAt: schema.assignments.undeliveredAt,
      pickupReminderAt: schema.assignments.pickupReminderAt,
      deliveryPlace: schema.assignments.deliveryPlace,
      courierNote: schema.assignments.courierNote,
      returnStartedAt: schema.assignments.returnStartedAt,
      finishedAt: schema.assignments.finishedAt,
      engineReason: schema.engineEvaluations.reason,
      engineDispatchAt: schema.engineEvaluations.dispatchAt,
      // Con la tabla escrita a mano: en la lista del SELECT Drizzle deja las columnas sin tabla.
      engineCourierName: sql<string | null>`(select c.name from couriers c where c.id = engine_evaluations.courier_id)`,
    })
    .from(schema.trips)
    .leftJoin(schema.assignments, eq(schema.assignments.tripId, schema.trips.id))
    .leftJoin(schema.couriers, eq(schema.couriers.id, schema.assignments.courierId))
    .leftJoin(schema.engineEvaluations, eq(schema.engineEvaluations.tripId, schema.trips.id))
    .where(
      or(
        eq(schema.trips.status, "pending"),
        openTripCondition(),
        gte(schema.trips.updatedAt, dayStart(bogotaDate(Date.now()))),
      ),
    )
    .orderBy(desc(schema.trips.createdAt));

  // La primera parada de cada moto, regresos incluidos: si un pedido no es el
  // que sigue, no ir a recogerlo todavía no es una demora.
  const open = rows.filter((r) => r.courierId !== null && isTripOpen({ ...r, status: r.trip.status }));
  const routes = await courierRoutesFor([...new Set(open.map((r) => r.courierId!))]);
  const next = new Map<number, number | undefined>();
  for (const [courierId, stops] of routes) next.set(courierId, stops[0]?.tipo === "B" ? undefined : stops[0]?.pedido);

  // Lo que la central corrigió a mano en lo cobrado (Ajustar valor), para mostrar el rastro.
  const history = await tripChargeHistory(rows.filter((r) => r.trip.status === "delivered" || r.trip.status === "cancelled").map((r) => r.trip.id));
  const adjustmentsOf = (tripId: number) => history.filter((h) => h.tripId === tripId).map(({ tripId: _, ...h }) => h);

  // Un encargo no tiene plazos de domicilio (recoger, entregar): no se pone en rojo ni avisa.
  const watched = (r: (typeof rows)[number]) => r.assignedAt !== null && r.trip.kind === "delivery";
  const blockageOf = (r: (typeof rows)[number]) => (watched(r) ? tripBlockage({ ...r, status: r.trip.status, readyAt: r.trip.readyAt }, config) : null);

  const list = rows.map((r) => ({
    ...r.trip,
    courierName: r.courierName,
    courierId: r.courierId,
    courierPhone: r.courierPhone,
    assignedAt: r.assignedAt,
    deliveredAt: r.deliveredAt,
    // Los km con que se cotizó; en los viajes de antes de guardarlos, la línea recta × 1,3 de siempre.
    distanceKm: r.trip.routeKm ?? (r.trip.pickupLocation && r.trip.deliveryLocation ? routeKm(r.trip.pickupLocation, r.trip.deliveryLocation) : null),
    readAt: r.readAt,
    seenAt: r.seenAt,
    seenReminderAt: r.seenReminderAt,
    atPickupAt: r.atPickupAt,
    pickedUpAt: r.pickedUpAt,
    atDeliveryAt: r.atDeliveryAt,
    leftDeliveryAt: r.leftDeliveryAt,
    customerWaitAt: r.customerWaitAt,
    undeliveredAt: r.undeliveredAt,
    pickupReminderAt: r.pickupReminderAt,
    deliveryPlace: r.deliveryPlace,
    courierNote: r.courierNote,
    returnStartedAt: r.returnStartedAt,
    finishedAt: r.finishedAt,
    alertAt: watched(r) ? phaseAlertAt({ ...r, status: r.trip.status, readyAt: r.trip.readyAt }, config, { notNext: next.get(r.courierId ?? 0) !== r.trip.id }) : null,
    dispatchNote: mode === "auto" && r.trip.status === "pending" ? r.engineReason : null,
    dispatchAt: mode === "auto" && r.trip.status === "pending" ? r.engineDispatchAt : null,
    dispatchCourierName: mode === "auto" && r.trip.status === "pending" && r.engineDispatchAt ? r.engineCourierName : null,
    blockageKind: blockageOf(r)?.kind ?? null,
    blockageAt: blockageOf(r)?.at ?? null,
    chargeAdjustments: adjustmentsOf(r.trip.id),
  }));
  return { trips: list, routes };
}
