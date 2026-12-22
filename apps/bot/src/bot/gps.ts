import { and, eq, isNull, lt, or } from "drizzle-orm";

import { courierHasAppSession, db, getBotConfig, openTripCondition, schema, type BotConfig } from "@dispatch/shared/db";
import { haversineKm, isBeforePickup, tripPhase } from "@dispatch/shared";

import { notifyPicked } from "@/bot/notify";

/**
 * Lo que dice la ubicación (docs/FLUJO-DOMICILIARIO.md, «GPS con Traccar»). Marca los estados
 * que se pueden saber con solo verlo moverse: que salió, que llegó y que se fue.
 * La entrega no: llegar no prueba que se entregó, ni dice si quedó en
 * portería. Por eso se queda el botón, y si se va sin marcarla sale la alerta.
 * La recogida tampoco a quien usa la app: la marca con «Ya recogí». Solo se le
 * marca sola a quien sigue por WhatsApp, que no tiene ese botón.
 *
 * Cada marca es un UPDATE condicional: dos reportes seguidos no la repiten.
 */

/** Salir exige alejarse un poco más de lo que se pide para llegar: así el rebote
 *  del GPS en el borde del punto no cuenta como llegar y salir. */
const LEAVE_FACTOR = 1.5;
/** Con menos de esto de anticipación, ya se la pudo llevar. */
const READY_MARGIN_MS = 2 * 60_000;

type Point = { lat: number; lng: number };

const meters = (a: Point, b: Point) => haversineKm(a, b) * 1000;

export async function courierForDevice(deviceId: string) {
  const [row] = await db
    .select({ courier: schema.couriers })
    .from(schema.courierProfiles)
    .innerJoin(schema.couriers, eq(schema.couriers.id, schema.courierProfiles.courierId))
    .where(and(eq(schema.courierProfiles.gpsDeviceId, deviceId), eq(schema.couriers.active, true)))
    .limit(1);
  return row?.courier ?? null;
}

/** Guarda la posición y revisa qué cambió en lo que lleva. Un reporte más viejo
 *  que el último (el celular estuvo sin señal y se pone al día) solo se ignora. */
export async function recordPosition(courierId: number, position: Point, at: Date, moving: boolean | null = null) {
  const [updated] = await db
    .update(schema.couriers)
    .set({ lat: position.lat, lng: position.lng, locationUpdatedAt: at, locationMoving: moving })
    .where(and(eq(schema.couriers.id, courierId), or(isNull(schema.couriers.locationUpdatedAt), lt(schema.couriers.locationUpdatedAt, at))))
    .returning({ id: schema.couriers.id });
  if (!updated) return;

  const [config, rows] = await Promise.all([
    getBotConfig(),
    db
      .select({ trip: schema.trips, assignment: schema.assignments })
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(eq(schema.assignments.courierId, courierId), openTripCondition())),
  ]);
  for (const { trip, assignment } of rows) await checkTrip(trip, assignment, position, at, config, moving);
}

type Trip = typeof schema.trips.$inferSelect;
type Assignment = typeof schema.assignments.$inferSelect;

function update(tripId: number, values: Partial<typeof schema.assignments.$inferInsert>, ...conditions: Parameters<typeof and>) {
  return db
    .update(schema.assignments)
    .set(values)
    .where(and(eq(schema.assignments.tripId, tripId), ...conditions))
    .returning({ tripId: schema.assignments.tripId });
}

async function checkTrip(trip: Trip, a: Assignment, position: Point, at: Date, config: BotConfig, moving: boolean | null = null) {
  // Un encargo no tiene recogida que marcar: termina con «Entregado».
  if (trip.kind === "errand") return;
  const phase = tripPhase({ ...a, status: trip.status });
  const arrived = config.gpsArrivalMeters;
  const left = arrived * LEAVE_FACTOR;
  const stayed = (since: Date | null) => since !== null && at.getTime() - since.getTime() >= config.gpsDwellSeconds * 1000;

  if (isBeforePickup(phase) && trip.pickupLocation) {
    const distance = meters(position, trip.pickupLocation);
    if (a.startDistanceM === null) await update(trip.id, { startDistanceM: distance }, isNull(schema.assignments.startDistanceM));
    else if (!a.seenAt && distance <= a.startDistanceM - config.gpsDepartureMeters) await update(trip.id, { seenAt: at }, isNull(schema.assignments.seenAt));

    if (distance <= arrived) {
      if (!a.atPickupAt) await update(trip.id, { atPickupAt: at }, isNull(schema.assignments.atPickupAt));
    } else if (a.atPickupAt && distance > left) {
      // Se fue: si estuvo un rato y la comida ya podía estar lista, se la llevó y
      // necesita la dirección. Si no, solo pasó por ahí.
      const ready = !trip.readyAt || at.getTime() >= trip.readyAt.getTime() - READY_MARGIN_MS;
      if (stayed(a.atPickupAt) && ready) {
        // Con la app la recogida la marca el domiciliario, no el GPS. La hora de llegada se conserva.
        if (a.courierId && (await courierHasAppSession(a.courierId))) return;
        const [marked] = await update(trip.id, { pickedUpAt: at }, isNull(schema.assignments.pickedUpAt));
        // No pudo tocar «Llevo datáfono» ni «Quedé debiendo»: el mensaje 2 le
        // dice cómo declararlo por texto.
        if (marked) await notifyPicked(trip.id, { byGps: true });
      } else {
        await update(trip.id, { atPickupAt: null });
      }
    }
    return;
  }

  // Yendo a la entrega: dónde se queda quieto. La última parada antes de
  // «Entregado» es la puerta real, y con ella aprende el directorio de direcciones.
  if (phase === "carrying" || phase === "at_delivery") await trackStop(trip.id, a, position, at, moving);

  if ((phase === "carrying" || phase === "at_delivery") && trip.deliveryLocation) {
    const distance = meters(position, trip.deliveryLocation);
    if (distance <= arrived) {
      // Volvió al punto: la alerta de que se había ido ya no aplica.
      if (!a.atDeliveryAt || a.leftDeliveryAt) await update(trip.id, { atDeliveryAt: a.atDeliveryAt ?? at, leftDeliveryAt: null });
    } else if (a.atDeliveryAt && !a.leftDeliveryAt && distance > left) {
      if (stayed(a.atDeliveryAt)) await update(trip.id, { leftDeliveryAt: at }, isNull(schema.assignments.leftDeliveryAt));
      else await update(trip.id, { atDeliveryAt: null });
    }
    return;
  }
}

/** Dos reportes a menos de esto son el mismo lugar (el GPS quieto también se mueve unos metros). */
const STOP_RADIUS_M = 25;

/**
 * La parada actual camino a la entrega: si el reporte está quieto y cerca de
 * la anterior, la alarga; si está quieto en otro lugar, empieza otra. Un
 * reporte en movimiento no la toca: la siguiente parada la reemplaza. Sin el
 * dato de movimiento (Traccar viejo), cuenta como quieto si no se alejó.
 */
async function trackStop(tripId: number, a: Assignment, position: Point, at: Date, moving: boolean | null) {
  if (moving === true) return;
  const same = a.deliveryStop && a.deliveryStopLast && meters(position, a.deliveryStop) <= STOP_RADIUS_M;
  if (same) await update(tripId, { deliveryStopLast: at });
  else await update(tripId, { deliveryStop: position, deliveryStopSince: at, deliveryStopLast: at });
}
