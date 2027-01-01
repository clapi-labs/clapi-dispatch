import {
  hasSignal,
  modeForDemand,
  orderRoute,
  returnsDemand,
  stopsForPhase,
  type DemandLevel,
  type ReturnDebtReason,
  type RouteStop,
  type StopKind,
  type TripPhase,
} from "@dispatch/shared";

/**
 * Arma la petición a `POST /evaluar` (contrato en docs/ALGORITMO.md) con lo
 * que hay en la base. Pura: sin red ni base, para poder probarla sola.
 *
 * La cuota es el promedio de la cuenta del grupo; cada moto arranca en ese
 * promedio al conectarse (dispatch/equity.ts).
 */

type LatLng = { lat: number; lng: number };

export type SnapshotTrip = {
  id: number;
  restaurantId?: number | null;
  pickupLocation: LatLng | null;
  deliveryLocation: LatLng | null;
  readyAt: Date | null;
  /** La hora que se le prometió al restaurante (#161). */
  promisedPickupAt?: Date | null;
  /** Cuándo se confirmó: solo se le reservan motos a los que llegaron antes. */
  createdAt?: Date;
};

/** Un viaje que el motorizado lleva encima: qué le falta depende de la fase. */
export type SnapshotActiveTrip = SnapshotTrip & {
  phase: TripPhase;
  customerWaitEndsAt: Date | null;
  /** Cuándo lo recogió: el engine no le alarga la maleta más allá de `MALETA_MAX_MIN`. */
  pickedUpAt?: Date | null;
};

export type SnapshotCourier = {
  id: number;
  lat: number | null;
  lng: number | null;
  locationUpdatedAt: Date | null;
  locationMoving?: boolean | null;
  /** Con prioridad (administrador de la agencia o moto marcada con «Prioridad», #120): el engine le da `VENTAJA_ADMIN`. */
  priority?: boolean;
  /** Su cuenta para la equidad: los viajes de hoy más con lo que arrancó al conectarse. */
  deliveriesThisShift: number;
  shiftStartedAt: Date | null;
  lastDeliveredAt: Date | null;
  /** Los viajes que lleva, en el orden en que se le asignaron. */
  activeTrips: SnapshotActiveTrip[];
  /** El orden que dejó su última asignación. */
  route: RouteStop[] | null;
  /** El domiciliario ordenó su ruta a mano en la app: el engine mete el pedido nuevo sin mover lo suyo. */
  routeEdited?: boolean;
  /** Sus regresos al restaurante (pendientes abiertos, por grupo). */
  returns?: SnapshotReturn[];
};

/** Un regreso por un pendiente (domain/route.ts). Sin ubicación no se manda. */
export type SnapshotReturn = {
  id: number;
  reason: ReturnDebtReason;
  restaurantId: number | null;
  inRoute: boolean;
  location: LatLng | null;
};

/** `porCalle` (settings.routing_config): los minutos de viaje con los km por
 *  calle de OSRM, los mismos con que se cotiza. Si no, línea recta × 1,3.
 *  `demanda`: el nivel medido en vivo (baja, normal, alta, muy alta; #59):
 *  decide los pesos, las reglas de asignación de cada nivel (`nivel`) y cuándo
 *  se vuelve al restaurante (`demanda`, alta o baja; #60). El algoritmo no
 *  supone regresos: solo cuentan los pendientes que existen. */
export type EngineSettings = { radioKm: number; multipedido: boolean; porCalle?: boolean; demanda: DemandLevel; modo?: "pico" | "normal" | "valle" };

type Parada = {
  tipo: StopKind;
  punto: [number, number];
  /** El viaje; en un regreso (`B`), el pendiente. */
  pedido: number;
  listo_ts?: number;
  /** En `R`, la hora prometida al restaurante: un pedido nuevo no la puede pasar (#161). */
  prometido_ts?: number;
  /** En `C`, cuándo se recogió: lo que va en la maleta no se alarga más allá del tope. */
  recogido_ts?: number;
  motivo?: EngineReason;
  restaurante_id?: number;
};

/** Un pendiente que no va en la ruta (la plata con demanda alta): solo sirve
 *  para la ventaja del mismo restaurante. */
type Pendiente = { pedido: number; motivo: EngineReason; punto: [number, number]; restaurante_id?: number };

/** El engine conoce dos motivos de regreso. Devolver un pedido cancelado va
 *  como el datáfono: siempre en la ruta y sin aplazarse por la plata. */
type EngineReason = "datafono" | "plata";
const engineReason = (reason: ReturnDebtReason): EngineReason => (reason === "plata" ? "plata" : "datafono");

export type EvaluarRequest = {
  ahora: number;
  modo: "pico" | "normal" | "valle";
  /** Para los regresos al restaurante: baja y normal van como baja. */
  demanda: "alta" | "baja";
  /** El nivel de demanda: las reglas con que se asigna en cada uno. */
  nivel: DemandLevel;
  multipedido: boolean;
  radio_km: number;
  pedido: { id: number; restaurante: [number, number]; cliente: [number, number]; listo_ts: number; prometido_ts?: number; restaurante_id?: number };
  motos: {
    id: string;
    lat: number;
    lon: number;
    sin_senal: boolean;
    entregas: number;
    cuota: number;
    disponible_desde_ts: number;
    paradas: Parada[];
    pendientes: Pendiente[];
    admin: boolean;
    /** Ordenó su ruta a mano: no se reordena, solo se inserta el pedido nuevo. */
    orden_fijo?: boolean;
  }[];
  tiempos: "haversine" | "osrm";
  /** Pedidos confirmados con hora prometida que todavía esperan moto (#161). */
  reservas: Reserva[];
};

/** La petición a `POST /reasignar`: la misma foto, más la moto que lo tiene con su ruta completa. */
export type ReasignarRequest = EvaluarRequest & { actual: { id: string; paradas: Parada[] } };

/**
 * ¿Hay otra moto que lo recoja claramente antes? (docs/ALGORITMO.md, «Reasignación»). `null` si falta
 * con qué medirlo: la hora prometida, un punto en el mapa o la moto que lo lleva en la foto.
 */
export function buildReasignarRequest(
  trip: SnapshotTrip,
  courierId: number,
  couriers: SnapshotCourier[],
  now: Date,
  settings: EngineSettings,
  pending: SnapshotTrip[] = [],
): ReasignarRequest | null {
  const current = couriers.find((c) => c.id === courierId);
  if (!current || !trip.promisedPickupAt || !trip.deliveryLocation) return null;
  const built = buildEvaluarRequest(trip, couriers, now, settings, pending);
  if (!built.ok) return null;
  return { ...built.request, actual: { id: String(courierId), paradas: paradasDe(current, current.activeTrips, settings.demanda) } };
}

type Reserva = {
  pedido: number;
  restaurante: [number, number];
  cliente: [number, number];
  listo_ts: number;
  prometido_ts: number;
  restaurante_id?: number;
  /** Llegó después del que se evalúa: no le quita la moto, pero se cuida su promesa. */
  posterior?: boolean;
};

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
const point = ({ lat, lng }: LatLng): [number, number] => [lat, lng];

const restaurantField = (id: number | null | undefined) => (id == null ? {} : { restaurante_id: id });

function paradasDe(c: SnapshotCourier, trips: SnapshotActiveTrip[], level: DemandLevel): Parada[] {
  // Sin ubicación no se puede ubicar en la ruta.
  const located = trips.filter((t) => t.pickupLocation && (t.deliveryLocation || t.phase === "undelivered"));
  const returns = (c.returns ?? []).filter((r) => r.location);
  const stops = orderRoute(
    c.route,
    located.map((t) => ({ id: t.id, stops: stopsForPhase(t.phase) })),
    returns,
    level,
  );
  return stops.map(({ tipo, pedido }): Parada => {
    if (tipo === "B") {
      const r = returns.find((x) => x.id === pedido)!;
      return { tipo, punto: point(r.location!), pedido, motivo: engineReason(r.reason), ...restaurantField(r.restaurantId) };
    }
    const t = located.find((x) => x.id === pedido)!;
    const punto = point(tipo === "C" || tipo === "W" ? t.deliveryLocation! : t.pickupLocation!);
    if (tipo === "R") {
      return {
        tipo,
        punto,
        pedido,
        ...restaurantField(t.restaurantId),
        ...(t.readyAt ? { listo_ts: seconds(t.readyAt) } : {}),
        ...(t.promisedPickupAt ? { prometido_ts: seconds(t.promisedPickupAt) } : {}),
      };
    }
    if (tipo === "W" && t.customerWaitEndsAt) return { tipo, punto, pedido, listo_ts: seconds(t.customerWaitEndsAt) };
    if (tipo === "C" && t.pickedUpAt) return { tipo, punto, pedido, recogido_ts: seconds(t.pickedUpAt) };
    return { tipo, punto, pedido };
  });
}

/** Los regresos que no van en su ruta: el engine los mete si el pedido sale de ese restaurante. */
function pendientesDe(c: SnapshotCourier): Pendiente[] {
  return (c.returns ?? [])
    .filter((r) => !r.inRoute && r.location)
    .map((r) => ({ pedido: r.id, motivo: engineReason(r.reason), punto: point(r.location!), ...restaurantField(r.restaurantId) }));
}

/** Los demás pendientes con hora prometida, con recogida y entrega ubicadas, en
 *  orden de llegada (#161). Los que llegaron después que este van `posterior`:
 *  el engine reserva primero los de antes, y de los de después solo cuida que no
 *  queden tarde. Un pedido que aún no existe (el que se cotiza) va después de todos. */
function reservasDe(pending: SnapshotTrip[], trip: SnapshotTrip, now: Date): Reserva[] {
  const after = (t: SnapshotTrip) => !!trip.createdAt && !!t.createdAt && t.createdAt > trip.createdAt;
  return pending
    .filter((t) => t.id !== trip.id && t.promisedPickupAt && t.pickupLocation && t.deliveryLocation)
    .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0))
    .map((t) => ({
      pedido: t.id,
      restaurante: point(t.pickupLocation!),
      cliente: point(t.deliveryLocation!),
      listo_ts: seconds(t.readyAt ?? now),
      prometido_ts: seconds(t.promisedPickupAt!),
      ...restaurantField(t.restaurantId),
      ...(after(t) ? { posterior: true } : {}),
    }));
}

/**
 * La foto del momento para evaluar `trip`. Ese viaje se quita de la ruta de
 * todas las motos: en modo sombra la cola ya pudo haberlo asignado, y se
 * evalúa como si no.
 */
export function buildEvaluarRequest(
  trip: SnapshotTrip,
  couriers: SnapshotCourier[],
  now: Date,
  settings: EngineSettings,
  /** Los demás pedidos que esperan moto: los que tienen hora prometida se cuidan (#161). */
  pending: SnapshotTrip[] = [],
): { ok: true; request: EvaluarRequest } | { ok: false; missing: string[] } {
  const missing = [!trip.pickupLocation && "ubicación del restaurante", !trip.readyAt && "hora de listo"].filter((m): m is string => Boolean(m));
  if (missing.length || !trip.pickupLocation || !trip.readyAt) return { ok: false, missing };

  // Una entrega sin punto en el mapa (la central aprobó la dirección escrita):
  // se asigna como las demás, pero sola. Sin saber a dónde va no se puede
  // juntar con otros pedidos, así que solo la toma una moto libre, y una moto
  // que lleva una de estas no recibe otro pedido hasta entregarla. Para el
  // engine, el cliente queda en el restaurante: solo cuenta llegar a recoger.
  const unlocated = !trip.deliveryLocation;
  const carriesUnlocated = (c: SnapshotCourier) => c.activeTrips.some((t) => t.id !== trip.id && !t.deliveryLocation && t.phase !== "undelivered");
  const eligible = couriers.filter((c) => !carriesUnlocated(c));

  // Sin reporte en los últimos 30 segundos (domain/gps.ts), el engine la excluye.
  const sinSenal = (c: SnapshotCourier) => !hasSignal(c, now);

  const conSenal = eligible.filter((c) => !sinSenal(c));
  const grupo = conSenal.length ? conSenal : eligible;
  const cuota = grupo.length ? grupo.reduce((sum, c) => sum + c.deliveriesThisShift, 0) / grupo.length : 0;

  return {
    ok: true,
    request: {
      ahora: seconds(now),
      modo: settings.modo ?? modeForDemand(settings.demanda),
      demanda: returnsDemand(settings.demanda),
      nivel: settings.demanda,
      multipedido: settings.multipedido && !unlocated,
      radio_km: settings.radioKm,
      pedido: {
        id: trip.id,
        restaurante: point(trip.pickupLocation),
        cliente: point(trip.deliveryLocation ?? trip.pickupLocation),
        listo_ts: seconds(trip.readyAt),
        ...(trip.promisedPickupAt ? { prometido_ts: seconds(trip.promisedPickupAt) } : {}),
        ...restaurantField(trip.restaurantId),
      },
      motos: eligible.map((c) => {
        const desde = [c.lastDeliveredAt, c.shiftStartedAt].filter((d): d is Date => d !== null);
        return {
          id: String(c.id),
          // Sin posición se manda 0,0: igual queda excluida por `sin_senal`.
          lat: c.lat ?? 0,
          lon: c.lng ?? 0,
          sin_senal: sinSenal(c),
          entregas: c.deliveriesThisShift,
          cuota,
          disponible_desde_ts: desde.length ? Math.max(...desde.map(seconds)) : seconds(now),
          paradas: paradasDe(c, c.activeTrips.filter((t) => t.id !== trip.id), settings.demanda),
          pendientes: pendientesDe(c),
          admin: Boolean(c.priority),
          ...(c.routeEdited ? { orden_fijo: true } : {}),
        };
      }),
      tiempos: settings.porCalle ? "osrm" : "haversine",
      reservas: reservasDe(pending, trip, now),
    },
  };
}
