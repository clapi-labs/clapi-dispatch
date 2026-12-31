import { and, eq } from "drizzle-orm";

import { db, declareReturnDebt, courierRoute, declineTrip, endShift, keepShift, getCourierOnboardingState, getReturnDebt, openTripCondition, owesDues, resolveReturnDebtGroup, returnGroupDebtIds, schema, setTripDatafono } from "@dispatch/shared/db";
import { canDo, debtFree, outOfTurnMessage, routeLineText, tripInTurn, tripPhase, type AppActionId } from "@dispatch/shared";

import { isMine, mark, markDelivered, markNoAnswer, markPicked, markReturned } from "@/bot/courier";
import { isGpsConnectedForOnboarding, needsOnboarding } from "@/bot/courier-onboarding";
import { notifyGoing, notifyPicked } from "@/bot/notify";
import { conversationForOutbound, updateConversation } from "@/db/queries/conversation";

/**
 * Lo que el domiciliario toca en la app (docs/APP-MOTORIZADOS.md): los mismos
 * pasos que los botones de WhatsApp, con el mismo código, para que el
 * restaurante y la central se enteren igual. El portal autentica al
 * domiciliario y le pasa su id por `/api/internal/courier-action`; aquí solo se
 * revisa que el paso aplique a la fase en que va el pedido ahora.
 */

export type CourierAppInput =
  | { action: AppActionId; tripId: number }
  | { action: "debt_done"; debtId: number }
  /** El botón «Datáfono»: marcarlo (`on`) o quitarlo, en cualquier momento mientras el servicio siga abierto. */
  | { action: "datafono"; tripId: number; on: boolean }
  | { action: "shift_on" | "shift_off" };

export type CourierAppResult = { ok: true } | { ok: false; reason: "stale" | "not_mine" | "blocked" | "out_of_turn" | "unknown"; message: string };

const NO_GPS = "Para conectarte necesito tu ubicación: prende Traccar Client y vuelve a intentar.";
const ONBOARDING = "Antes de conectarte tienes que activar tu cuenta: escríbele «hola» a la central por WhatsApp.";
const DUES_BLOCKED = "Tienes pendiente el cuadre de la semana pasada. Comunícate con la central para cuadrar y vuelve a intentarlo.";
const STALE = "Ese paso ya no aplica: el pedido cambió. Revisa la pantalla.";
const DECLINE_PICKED = "No puedes cancelar este pedido porque ya lo recogiste. Ya le avisamos a la central: espera, te contacta por WhatsApp.";

export async function performCourierAppAction(courierId: number, input: CourierAppInput): Promise<CourierAppResult> {
  const [courier] = await db
    .select()
    .from(schema.couriers)
    .where(and(eq(schema.couriers.id, courierId), eq(schema.couriers.active, true)))
    .limit(1);
  if (!courier) return { ok: false, reason: "unknown", message: "Tu cuenta ya no está en la flota." };

  if (input.action === "shift_on" || input.action === "shift_off") return changeShift(courier, input.action === "shift_on");

  if (input.action === "debt_done") {
    const debt = await getReturnDebt(input.debtId);
    if (!debt || debt.courierId !== courierId) return { ok: false, reason: "not_mine", message: "Ese pendiente no es tuyo." };
    if (debt.resolvedAt) return { ok: true };
    // El regreso se hace cuando le toca en su ruta (la puede reordenar en «Ruta»), no antes.
    const route = await courierRoute(courierId);
    if (!debtFree(route, await returnGroupDebtIds(debt.id))) return outOfTurn(route);
    const closed = await resolveReturnDebtGroup(debt.id, { kind: "courier" });
    // El datáfono de un pedido que todavía lleva no se cierra: lo sigue usando.
    return closed.length ? { ok: true } : { ok: false, reason: "stale", message: "Ese datáfono todavía va con un pedido sin entregar." };
  }

  if (!("tripId" in input)) return { ok: false, reason: "unknown", message: "Acción inválida" };
  const { tripId } = input;
  if (!(await isMine(courierId, tripId))) return { ok: false, reason: "not_mine", message: "Ese servicio ya no está a tu nombre." };
  const [row] = await db
    .select({ trip: schema.trips, assignment: schema.assignments })
    .from(schema.assignments)
    .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
    .where(and(eq(schema.assignments.tripId, tripId), eq(schema.assignments.courierId, courierId), openTripCondition()))
    .limit(1);
  // Un segundo toque (o la central ya lo marcó): el servicio ya cambió, no hay nada que hacer.
  if (!row) return { ok: true };
  // El datáfono se marca o se quita cuando quiera, sin esperar su turno en la ruta.
  if (input.action === "datafono") {
    if (row.trip.kind !== "delivery") return { ok: false, reason: "stale", message: STALE };
    return (await setTripDatafono(tripId, input.on)) === null ? { ok: false, reason: "stale", message: STALE } : { ok: true };
  }
  const phase = tripPhase({ ...row.assignment, status: row.trip.status });
  if (!canDo(phase, row.trip.kind, input.action)) return { ok: false, reason: "stale", message: STALE };
  // Cancelar no es un paso de la ruta: se puede en cualquier momento.
  if (input.action === "decline") return decline(courier, row.trip);
  // Solo se marca la primera parada que falta; para hacer otra antes, reordena en «Ruta». Un encargo no tiene paradas.
  if (row.trip.kind === "delivery") {
    const route = await courierRoute(courierId);
    if (!tripInTurn(route, tripId)) return outOfTurn(route);
  }

  switch (input.action) {
    case "going":
      if (await mark(courierId, tripId, "going")) await notifyGoing(tripId);
      break;
    case "picked":
      await markPicked(courierId, tripId);
      break;
    case "picked_datafono":
    case "picked_plata": {
      await declareReturnDebt({
        courierId,
        reason: input.action === "picked_datafono" ? "datafono" : "plata",
        restaurantName: row.trip.originRestaurantName,
        restaurantId: row.trip.restaurantId,
        tripId,
        declaredBy: "courier",
      });
      // Declarar el pendiente cuenta como «Recogí», igual que los botones de WhatsApp.
      if (await mark(courierId, tripId, "picked")) await notifyPicked(tripId);
      break;
    }
    case "delivered":
      await markDelivered(tripId, "customer", { id: courier.id, phone: courier.phone });
      break;
    case "gate":
      await markDelivered(tripId, "gate", { id: courier.id, phone: courier.phone });
      break;
    case "no_answer":
      await markNoAnswer(courierId, tripId);
      break;
    case "returned":
      await markReturned(tripId);
      break;
  }
  // Queda anotado que este servicio se hizo con la app, para comparar sus tiempos con los de WhatsApp.
  await db.update(schema.assignments).set({ viaApp: true }).where(and(eq(schema.assignments.tripId, tripId), eq(schema.assignments.courierId, courierId)));
  return { ok: true };
}

/**
 * «Cancelar pedido»: antes de recoger, el pedido vuelve a despacho y el engine
 * se lo da a otra moto (no a esta). Con el pedido ya recogido no se suelta: su
 * chat pasa a la central, que lo contacta por WhatsApp.
 */
async function decline(courier: typeof schema.couriers.$inferSelect, trip: typeof schema.trips.$inferSelect): Promise<CourierAppResult> {
  const result = await declineTrip(courier.id, trip.id);
  if (result === "returned") return { ok: true };
  if (result === "gone") return { ok: true };
  const conversation = await conversationForOutbound(courier.phone);
  await updateConversation(conversation.id, { botPaused: true, escalationReason: `${courier.name} quiere cancelar el ${trip.code}, pero ya lo recogió` });
  return { ok: false, reason: "blocked", message: DECLINE_PICKED };
}

/** Tocó algo que no es lo que sigue en su ruta: se le dice qué es lo que sigue. */
function outOfTurn(route: Awaited<ReturnType<typeof courierRoute>>): CourierAppResult {
  return { ok: false, reason: "out_of_turn", message: outOfTurnMessage(route[0] ? routeLineText(route[0].line) : null) };
}

/** Conectarse y terminar el turno, con las mismas reglas que escribir «activo» y «desactivado». */
async function changeShift(courier: typeof schema.couriers.$inferSelect, on: boolean): Promise<CourierAppResult> {
  if (!on) {
    if (courier.status === "offline") return { ok: true };
    // En pausa (emergencia) la pone y la quita la central.
    if (courier.status === "paused") return { ok: false, reason: "blocked", message: "La central tiene tu turno en pausa: comunícate con ella." };
    // Con pedidos, termina lo que lleva y no recibe más; sin pedidos, se desconecta ya.
    await endShift(courier.id);
    return { ok: true };
  }

  // Estaba terminando y se arrepintió: sigue en turno.
  if (courier.shiftEndingAt) {
    await keepShift(courier.id);
    return { ok: true };
  }
  if (courier.status !== "offline") return { ok: true };
  if (!courier.simulated && needsOnboarding(courier, await getCourierOnboardingState(courier.id))) return { ok: false, reason: "blocked", message: ONBOARDING };
  if (!courier.isAdmin && (await owesDues(courier.id))) return { ok: false, reason: "blocked", message: DUES_BLOCKED };
  if (!courier.simulated && !isGpsConnectedForOnboarding(courier)) return { ok: false, reason: "blocked", message: NO_GPS };
  await db
    .update(schema.couriers)
    .set({ status: "available" })
    .where(and(eq(schema.couriers.id, courier.id), eq(schema.couriers.status, "offline")));
  return { ok: true };
}
