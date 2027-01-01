/**
 * El ciclo de vida del viaje: asignarlo a una moto (la que eligió el engine o la
 * central), devolverlo a despacho, entregarlo, cerrarlo sin entregar o
 * cancelarlo. Quién
 * elige la moto en automático es el engine (`apps/bot/src/dispatch/engine.ts`);
 * aquí solo viven las mutaciones.
 *
 * Vive en `shared` porque la usan dos sitios que tienen que coincidir: el bot y
 * el portal. Los "reclamos" son `UPDATE … WHERE estado = X RETURNING`: si dos
 * procesos intentan lo mismo a la vez, solo uno gana la fila.
 */
import { and, eq, inArray, isNull, like, sql } from "drizzle-orm";

import { CANCEL_REQUEST_REASON_PREFIX } from "../domain/cancel-request";
import type { DeliveryPlace, RouteStop } from "../domain/phase";
import { CANCEL_REASONS } from "../domain/trip-cancel";
import { learnFromDelivery } from "./addresses";
import { db } from "./client";
import { getFinanceConfig } from "./finance";
import { assignments, conversations, courierRoutes, couriers, engineEvaluations, returnDebts, trips } from "./schema";
import { assignableByHand, dispatchableCourier } from "./simulator-flag";

/** Para una consulta con `trips`: lo que el motorizado todavía tiene encima.
 *  El servicio termina al entregar: lo que deba volver a llevar al restaurante
 *  es un pendiente aparte (`return_debts`), que no lo deja ocupado. */
export const openTripCondition = () => inArray(trips.status, ["assigned", "en_route"]);

/** Para una consulta con `trips`: solo los domicilios. Los encargos los
 *  coordina la central (db/errands.ts): el engine no los asigna ni los cuenta en
 *  la demanda, y no tienen recordatorios, GPS ni ruta. */
export const deliveryTripCondition = () => eq(trips.kind, "delivery");

/** Para una consulta con `trips`: un encargo. */
export const errandTripCondition = () => eq(trips.kind, "errand");

/** Reclama la moto, si sigue en uno de esos estados y entre las que `allowed`
 *  admite, y deja la asignación. */
async function bindCourier(tripId: number, courierId: number, from: ("available" | "busy")[], now: Date, allowed = dispatchableCourier(), on: Pick<typeof db, "update" | "insert"> = db) {
  const [courier] = await on
    .update(couriers)
    .set({
      status: "busy",
      lastAssignedAt: now,
      deliveriesThisShift: sql`${couriers.deliveriesThisShift} + 1`,
    })
    .where(and(eq(couriers.id, courierId), eq(couriers.active, true), allowed, inArray(couriers.status, from)))
    .returning({ id: couriers.id, name: couriers.name });
  if (!courier) return null;

  await on
    .insert(assignments)
    .values({ tripId, courierId: courier.id, courierName: courier.name, assignedAt: now, dispatchedAt: now })
    .onConflictDoUpdate({
      target: assignments.tripId,
      // Moto nueva: el servicio empieza de cero para ella.
      set: {
        courierId: courier.id,
        courierName: courier.name,
        assignedAt: now,
        dispatchedAt: now,
        notifiedAt: null,
        viaApp: false,
        readAt: null,
        seenAt: null,
        seenReminderAt: null,
        startDistanceM: null,
        atPickupAt: null,
        pickedUpAt: null,
        pickupReminderAt: null,
        atDeliveryAt: null,
        leftDeliveryAt: null,
        customerWaitAt: null,
        undeliveredAt: null,
        deliveredAt: null,
        deliveryPlace: null,
        courierNote: null,
        returnStartedAt: null,
        finishedAt: null,
      },
    });
  return courier;
}

/**
 * Asigna a una moto concreta: la que eligió el engine o la central. Puede estar
 * libre u ocupada, porque la idea es que las motos no queden quietas: el engine
 * ya midió si le cabe. `null` si el viaje ya no estaba pendiente o la moto ya no
 * está disponible; el viaje sigue pendiente.
 *
 * `byHand`: lo asigna la central. En staging, eso incluye las motos reales con
 * GPS (viaje de prueba), que el despacho automático nunca elige.
 */
export async function assignTripTo(
  tripId: number,
  courierId: number,
  { byHand = false }: { byHand?: boolean } = {},
): Promise<{ courierId: number; courierName: string } | null> {
  const now = new Date();
  const [claimedTrip] = await db
    .update(trips)
    .set({ status: "en_route", updatedAt: now })
    .where(and(eq(trips.id, tripId), eq(trips.status, "pending")))
    .returning({ id: trips.id });
  if (!claimedTrip) return null;

  const courier = await bindCourier(tripId, courierId, ["available", "busy"], now, byHand ? assignableByHand() : dispatchableCourier());
  if (courier) return { courierId: courier.id, courierName: courier.name };

  await db.update(trips).set({ status: "pending", updatedAt: now }).where(eq(trips.id, tripId));
  return null;
}

/** El orden de paradas que dejó la última asignación de la moto: es también la ruta sugerida.
 *  Si el domiciliario había cambiado el orden, el engine ya lo respetó al meter el pedido nuevo. */
export async function saveCourierRoute(courierId: number, stops: RouteStop[]) {
  const now = new Date();
  await db
    .insert(courierRoutes)
    .values({ courierId, stops, suggested: stops, updatedAt: now })
    .onConflictDoUpdate({ target: courierRoutes.courierId, set: { stops, suggested: stops, updatedAt: now } });
}

/**
 * Borra la evaluación del engine de un viaje y la deja en el historial
 * (`engine_evaluation_history`), para poder revisar después qué había decidido.
 */
async function archiveEvaluation(tripId: number, because: "devuelto" | "cancelado" | "reasignado") {
  await db.execute(sql`
    with gone as (delete from ${engineEvaluations} where ${engineEvaluations.tripId} = ${tripId} returning *)
    insert into engine_evaluation_history
      (trip_id, status, reason, courier_id, engine_version, request, response, mode, demand, created_at, updated_at, decided_at, archived_because)
    select trip_id, status, reason, courier_id, engine_version, request, response, mode, demand, created_at, updated_at, decided_at, ${because}
    from gone`);
}

/**
 * Le quita el viaje a la moto para que se asigne de nuevo. Solo si todavía no
 * lo recogió, salvo con `force` (la central desde el portal): ya no hay botón
 * «Recogí» y el GPS marca solo la recogida, así que la central siempre tiene que
 * poder reasignar (14/12: unos pedidos no se dejaban pasar a otra moto). Nunca
 * uno ya entregado. Devuelve la moto que lo tenía, para avisarle, y si ya lo
 * llevaba recogido; `null` si ya no se podía.
 */
export async function returnTripToDispatch(tripId: number, { force = false }: { force?: boolean } = {}): Promise<{ courierId: number | null; pickedUp: boolean } | null> {
  const [removed] = await db
    .delete(assignments)
    .where(and(eq(assignments.tripId, tripId), force ? undefined : isNull(assignments.pickedUpAt), isNull(assignments.deliveredAt)))
    .returning({ courierId: assignments.courierId, pickedUpAt: assignments.pickedUpAt });
  if (!removed) return null;

  await db.update(trips).set({ status: "pending", updatedAt: new Date() }).where(and(eq(trips.id, tripId), eq(trips.status, "en_route")));
  // Lo que había decidido el engine ya no vale: que evalúe de nuevo. Queda en el historial.
  await archiveEvaluation(tripId, "devuelto");

  if (removed.courierId) {
    await db
      .update(couriers)
      .set({ deliveriesThisShift: sql`greatest(${couriers.deliveriesThisShift} - 1, 0)` })
      .where(eq(couriers.id, removed.courierId));
    await releaseCourier(removed.courierId);
  }
  return { courierId: removed.courierId, pickedUp: removed.pickedUpAt !== null };
}

/**
 * Pasa el pedido de una moto a otra de una sola vez (docs/ALGORITMO.md, «Reasignación»): nunca queda
 * sin moto en el medio. Solo si lo sigue teniendo `from` y no lo ha recogido; si no, o si la nueva ya
 * no está disponible, no cambia nada y devuelve `false`.
 */
export async function reassignTrip(tripId: number, from: number, to: number): Promise<boolean> {
  const now = new Date();
  class NotAvailable extends Error {}
  try {
    await db.transaction(async (tx) => {
      const [open] = await tx.update(trips).set({ updatedAt: now }).where(and(eq(trips.id, tripId), openTripCondition())).returning({ id: trips.id });
      if (!open) throw new NotAvailable();
      const [removed] = await tx
        .delete(assignments)
        .where(and(eq(assignments.tripId, tripId), eq(assignments.courierId, from), isNull(assignments.pickedUpAt), isNull(assignments.deliveredAt)))
        .returning({ tripId: assignments.tripId });
      if (!removed) throw new NotAvailable();
      // Quien pidió desconectarse termina lo que lleva y no recibe más.
      if (!(await bindCourier(tripId, to, ["available", "busy"], now, and(dispatchableCourier(), isNull(couriers.shiftEndingAt)), tx))) throw new NotAvailable();
      await tx
        .update(couriers)
        .set({ deliveriesThisShift: sql`greatest(${couriers.deliveriesThisShift} - 1, 0)` })
        .where(eq(couriers.id, from));
    });
  } catch (error) {
    if (error instanceof NotAvailable) return false;
    throw error;
  }
  await archiveEvaluation(tripId, "reasignado");
  await releaseCourier(from);
  return true;
}

/** La moto se desconecta: lo que no ha recogido se asigna de nuevo y termina lo
 *  que ya lleva. Devuelve los viajes que le quitó. */
export async function returnUnpickedTrips(courierId: number): Promise<number[]> {
  const rows = await db
    .select({ tripId: assignments.tripId })
    .from(assignments)
    .innerJoin(trips, eq(trips.id, assignments.tripId))
    .where(and(eq(assignments.courierId, courierId), inArray(trips.status, ["assigned", "en_route"]), isNull(assignments.pickedUpAt)));
  const returned: number[] = [];
  for (const { tripId } of rows) if (await returnTripToDispatch(tripId)) returned.push(tripId);
  return returned;
}

/** El cliente nunca contestó y el pedido ya está de vuelta: el viaje se cancela.
 *  La moto ya había salido con el pedido, así que se cobra el domicilio
 *  (`domain/trip-cancel.ts`). */
export async function closeUndeliveredTrip(tripId: number): Promise<boolean> {
  const now = new Date();
  const [trip] = await db
    .update(trips)
    .set({ status: "cancelled", cancelledAt: now, cancelReason: "El cliente no contestó", cancelledBy: "undelivered", cancelFee: sql`nullif(${trips.deliveryFee}, 0)`, updatedAt: now })
    .where(and(eq(trips.id, tripId), eq(trips.status, "en_route")))
    .returning({ id: trips.id });
  if (!trip) return false;
  const [assignment] = await db.update(assignments).set({ finishedAt: now }).where(eq(assignments.tripId, tripId)).returning({ courierId: assignments.courierId });
  if (assignment?.courierId) await releaseCourier(assignment.courierId);
  return true;
}

export type CancelledTrip = {
  code: string;
  kind: "delivery" | "errand";
  /** La moto que lo llevaba, para avisarle; nula si seguía sin moto. */
  courierId: number | null;
  pickedUp: boolean;
  /** Lo que se cobra del domicilio; nulo si no se cobra. */
  charged: number | null;
  /** El pendiente para devolver el pedido al restaurante (lo llevaba recogido). */
  returnDebtId: number | null;
};

/**
 * La central cancela un viaje que sigue abierto (sin moto, asignado o en la
 * calle). Queda el motivo, la hora y lo que se cobra: con `charge` se cobra el
 * domicilio completo, pero solo si alguna moto lo llevaba (sin moto no hay quién
 * lo cobre). La moto queda libre y, si no lo había recogido, ese viaje no le
 * cuenta en el turno. Si el restaurante había pedido cancelarlo por el chat, el
 * chat vuelve al bot. `null` si ya no estaba abierto (otro lo entregó o lo
 * canceló antes). Con `onlyBeforePickup` (lo usa el bot cuando el restaurante
 * pide cancelar), también `null` si la moto ya lo recogió.
 *
 * Con el pedido ya recogido, la moto tiene que devolverlo: queda un pendiente
 * de regreso «pedido», y el «quedé debiendo» de ese pedido se cierra, porque
 * la comida vuelve al restaurante (docs/FLUJO-DOMICILIARIO.md, «Pendientes de
 * regreso»). Un datáfono de ese pedido sigue abierto y se devuelve con él.
 */
export async function cancelTrip(
  tripId: number,
  { reason, charge, onlyBeforePickup = false }: { reason: string; charge: boolean; onlyBeforePickup?: boolean },
): Promise<CancelledTrip | null> {
  const now = new Date();
  const [assignment] = await db.select().from(assignments).where(eq(assignments.tripId, tripId)).limit(1);
  // Lo pidió el restaurante: se lo canceló el bot, o la central con ese motivo.
  const byRestaurant = onlyBeforePickup || reason.trim() === CANCEL_REASONS[0];
  const fee = charge && assignment?.courierId ? sql`nullif(${trips.deliveryFee}, 0)` : null;
  const [trip] = await db
    .update(trips)
    .set({ status: "cancelled", cancelledAt: now, cancelReason: reason.trim() || null, cancelledBy: byRestaurant ? "restaurant" : "central", cancelFee: fee, updatedAt: now })
    .where(
      and(
        eq(trips.id, tripId),
        inArray(trips.status, ["pending", "assigned", "en_route"]),
        // El bot cancela solo lo que la moto todavía no recogió; un encargo, solo
        // si nadie salió a hacerlo. Va en el mismo UPDATE: si la moto marca
        // «recogido» al mismo tiempo, no se cancela y pasa a la central.
        onlyBeforePickup
          ? sql`not exists (select 1 from ${assignments} where ${assignments.tripId} = ${trips.id} and (${assignments.pickedUpAt} is not null or ${trips.kind} = 'errand'))`
          : undefined,
      ),
    )
    .returning({
      code: trips.code,
      kind: trips.kind,
      cancelFee: trips.cancelFee,
      conversationId: trips.conversationId,
      restaurantId: trips.restaurantId,
      restaurantName: trips.originRestaurantName,
    });
  if (!trip) return null;

  await archiveEvaluation(tripId, "cancelado");
  const courierId = assignment?.courierId ?? null;
  const pickedUp = !!assignment?.pickedUpAt;
  if (assignment) {
    await db.update(assignments).set({ finishedAt: now }).where(eq(assignments.tripId, tripId));
    if (courierId && !pickedUp) {
      await db
        .update(couriers)
        .set({ deliveriesThisShift: sql`greatest(${couriers.deliveriesThisShift} - 1, 0)` })
        .where(eq(couriers.id, courierId));
    }
    if (courierId) await releaseCourier(courierId);
  }

  // Ya se hizo lo que pidió: el chat no se queda esperando a la central.
  if (trip.conversationId) {
    await db
      .update(conversations)
      .set({ botPaused: false, escalationReason: null, failedAttempts: 0 })
      .where(
        and(
          eq(conversations.id, trip.conversationId),
          eq(conversations.botPaused, true),
          like(conversations.escalationReason, `${CANCEL_REQUEST_REASON_PREFIX}%`),
          like(conversations.escalationReason, `%${trip.code}%`),
        ),
      );
  }

  let returnDebtId: number | null = null;
  if (courierId && pickedUp && trip.kind === "delivery") {
    await db
      .update(returnDebts)
      .set({ resolvedAt: now, resolvedBy: "central" })
      .where(and(eq(returnDebts.tripId, tripId), eq(returnDebts.reason, "plata"), isNull(returnDebts.resolvedAt)));
    // Directo y no con `declareReturnDebt`: eso cerraría los reclamos del restaurante.
    const [debt] = await db
      .insert(returnDebts)
      .values({ courierId, reason: "pedido", restaurantName: trip.restaurantName, restaurantId: trip.restaurantId, tripId, declaredBy: "central" })
      .onConflictDoNothing()
      .returning({ id: returnDebts.id });
    returnDebtId = debt?.id ?? null;
  }

  return { code: trip.code, kind: trip.kind, courierId, pickedUp, charged: trip.cancelFee, returnDebtId };
}

/** Queda libre, salvo que todavía lleve algo o esté en emergencia. */
async function releaseCourier(courierId: number) {
  const [other] = await db
    .select({ id: trips.id })
    .from(assignments)
    .innerJoin(trips, eq(trips.id, assignments.tripId))
    .where(and(eq(assignments.courierId, courierId), openTripCondition()))
    .limit(1);
  if (other) return;

  // Si pidió desconectarse llevando pedidos, al terminar el último queda desconectado.
  await db
    .update(couriers)
    .set({ status: sql`case when ${couriers.shiftEndingAt} is null then 'available' else 'offline' end`, shiftEndingAt: null })
    .where(and(eq(couriers.id, courierId), eq(couriers.status, "busy")));
}

/**
 * Desconectarse llevando pedidos («desactivado» por WhatsApp, o el interruptor
 * de la app): no recibe más pedidos (el engine no la tiene en cuenta), termina
 * lo que lleva y, al quedar libre, pasa a desconectada sola (`releaseCourier`).
 * Sin pedidos se desconecta en el acto. Devuelve qué pasó.
 */
export async function endShift(courierId: number): Promise<"offline" | "ending"> {
  const [open] = await db
    .select({ id: trips.id })
    .from(assignments)
    .innerJoin(trips, eq(trips.id, assignments.tripId))
    .where(and(eq(assignments.courierId, courierId), openTripCondition()))
    .limit(1);
  if (!open) {
    await db.update(couriers).set({ status: "offline", shiftEndingAt: null }).where(eq(couriers.id, courierId));
    return "offline";
  }
  await db.update(couriers).set({ shiftEndingAt: new Date() }).where(eq(couriers.id, courierId));
  return "ending";
}

/** Se arrepintió de desconectarse antes de terminar: vuelve a recibir pedidos. */
export async function keepShift(courierId: number): Promise<void> {
  await db.update(couriers).set({ shiftEndingAt: null }).where(eq(couriers.id, courierId));
}

/**
 * La entrega: el viaje pasa a entregado con la hora real y el lugar, y el
 * servicio termina ahí. Si no lleva nada más queda libre; los pendientes los
 * asigna el engine en el siguiente tick. Un pendiente de regreso (el datáfono,
 * la plata) no lo deja ocupado. `false` si el viaje ya no estaba en ruta (un
 * doble toque, o el portal y el motorizado marcándolo a la vez): no es un
 * error, ya se hizo. El recargo por datáfono no se toca aquí: lo deja el botón
 * de la app (`setTripDatafono`) o la central al ajustar el valor.
 */
export async function deliverTrip(tripId: number, { place }: { place: DeliveryPlace }): Promise<boolean> {
  const now = new Date();
  const [trip] = await db
    .update(trips)
    .set({
      status: "delivered",
      updatedAt: now,
    })
    .where(and(eq(trips.id, tripId), eq(trips.status, "en_route")))
    .returning({ id: trips.id });
  if (!trip) return false;

  const [assignment] = await db
    .update(assignments)
    .set({ deliveredAt: now, deliveryPlace: place, finishedAt: now })
    .where(eq(assignments.tripId, tripId))
    .returning({ courierId: assignments.courierId });

  if (assignment?.courierId) await releaseCourier(assignment.courierId);
  // Donde paró a entregar enseña el punto de la dirección. Si falla, la entrega igual quedó.
  await learnFromDelivery(tripId, now).catch((error) => console.error("[direcciones] no se pudo aprender de la entrega:", error));
  return true;
}

/**
 * El botón «Datáfono» de la app (docs/APP-MOTORIZADOS.md): lo marca o lo
 * desmarca el domiciliario, al recoger o al entregar, las veces que quiera
 * mientras el servicio siga abierto. Marcado, el viaje lleva el recargo de ese
 * momento (`settings.finance_config`) y Finanzas lo suma al domicilio; sin
 * marcar, no hay recargo. Devuelve el recargo que quedó, o `null` si el viaje
 * ya no está abierto (entregado, cancelado): después solo lo cambia la central
 * con «Ajustar valor».
 */
export async function setTripDatafono(tripId: number, on: boolean): Promise<number | null> {
  const { datafonoSurcharge } = await getFinanceConfig();
  const surcharge = on ? datafonoSurcharge : 0;
  const [trip] = await db
    .update(trips)
    .set({ datafonoSurcharge: surcharge, updatedAt: new Date() })
    .where(and(eq(trips.id, tripId), openTripCondition()))
    .returning({ id: trips.id });
  return trip ? surcharge : null;
}
