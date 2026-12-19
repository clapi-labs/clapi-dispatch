import { CANT_DO_MESSAGE, correctedFields, fullAddress, type DeliveryDraft, type Interpretation, type OrderDraft, type TripPhase, type TripUpdate } from "@dispatch/shared";

import { newOrderKey, recordSignal, settleOrderKey, tagTurn } from "@dispatch/shared/db";

import { say } from "@/bot/messaging";
import { saysReadyNow } from "@/bot/ready-now";
import { notifyCustomerComing, notifyTripUpdated } from "@/bot/notify";
import { updateConversation, type Conversation } from "@/db/queries/conversation";
import { getTrip, openTrips, openTripsWithPhase, tripPickedUp, updateTrip, type Trip } from "@/db/queries/trips";

/**
 * Mensajes sobre un pedido que ya se creó: «ya está listo», «se demora 5 más»,
 * «el cliente paga con 50». No abren un pedido nuevo (casos 9 y 12 de
 * docs/CONVERSACIONES-REALES.md): cambian el que corresponde y se avisa al
 * motorizado si ya tiene uno.
 *
 * De qué pedido habla se sabe, en este orden: por el mensaje que citó; si
 * no citó y tiene uno solo abierto, ese; si tiene varios, se le pregunta.
 */

export const PICK_TRIP_PREFIX = "pedido:";

type Context = { conversation: Conversation; phone: string };

/** Lo que el mensaje cambia frente a lo que ya se sabía. `null` si nada. */
export function tripUpdateFrom(fields: Interpretation["entregas"][number], known: DeliveryDraft, at: Date): TripUpdate | null {
  const update: TripUpdate = { desde: at.toISOString() };
  if (fields.listoEnMinutos != null && fields.listoEnMinutos !== known.listoEnMinutos) update.listoEnMinutos = fields.listoEnMinutos;
  if (fields.notas) update.notas = fields.notas;
  if (fields.telefonoCliente && fields.telefonoCliente !== known.telefonoCliente) update.telefonoCliente = fields.telefonoCliente;
  if (fields.nombreCliente && fields.nombreCliente !== known.nombreCliente) update.nombreCliente = fields.nombreCliente;
  if (fields.valorACobrar != null && fields.valorACobrar !== known.valorACobrar) update.valorACobrar = fields.valorACobrar;
  if (fields.metodoPago && fields.metodoPago !== known.metodoPago) update.metodoPago = fields.metodoPago;
  // La torre y el apto que llegan con el viaje ya creado («es la torre 2 apto
  // 301»): sin esto el domiciliario llegaría a la portería sin saber a quién.
  if (fields.detalleDireccion && fields.detalleDireccion !== known.detalleDireccion) update.detalleDireccion = fields.detalleDireccion;
  return Object.keys(update).length > 1 ? update : null;
}

/** Cómo se le cuenta el cambio a cada uno. */
function describe(update: TripUpdate) {
  const parts: string[] = [];
  if (update.detalleDireccion) parts.push(`la entrega es en ${update.detalleDireccion}`);
  if (update.listoEnMinutos != null) parts.push(update.listoEnMinutos === 0 ? "la comida ya está lista" : `la comida está lista en ${update.listoEnMinutos} min`);
  if (update.metodoPago)
    parts.push(update.metodoPago === "efectivo" ? "se cobra en efectivo" : update.metodoPago === "datafono" ? "el cliente paga con tarjeta: pide el datáfono en el restaurante" : "ya está pagado, no se cobra");
  if (update.valorACobrar != null) parts.push(`valor a cobrar ${new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(update.valorACobrar)}`);
  if (update.telefonoCliente || update.nombreCliente) parts.push("datos del cliente actualizados");
  if (update.notas) parts.push(`nota: ${update.notas}`);
  return parts.join(" · ");
}

export async function applyTripUpdate(ctx: Context, trip: Trip, update: TripUpdate) {
  if (update.clienteSale && trip.status !== "delivered" && trip.status !== "cancelled") {
    await applyCustomerComing(ctx, trip);
    return;
  }
  if (trip.status === "delivered" || trip.status === "cancelled") {
    await say(ctx.conversation.id, ctx.phone, `El pedido ${trip.code} ya estaba ${trip.status === "delivered" ? "entregado" : "cancelado"} ✅`, {
      replyTo: trip.sourceWaMessageId,
      tripId: trip.id,
    });
    return;
  }

  // La moto ya tiene la comida: cambiarle la hora de lista no tiene sentido.
  // «Ya está listo» se deja pasar; otro tiempo es que habla de otro pedido o de
  // algo que el bot no entendió: lo ve la central (15/12).
  if (update.listoEnMinutos != null && (await tripPickedUp(trip.id))) {
    if (update.listoEnMinutos === 0) {
      await say(ctx.conversation.id, ctx.phone, `El ${trip.code} ya lo recogió el domiciliario y va para allá 🛵`, { replyTo: trip.sourceWaMessageId, tripId: trip.id });
      return;
    }
    await updateConversation(ctx.conversation.id, {
      botPaused: true,
      escalationReason: `Pidió cambiar la hora de lista del ${trip.code} («${describe(update)}»), que el domiciliario ya recogió.`,
      failedAttempts: 0,
    });
    await say(ctx.conversation.id, ctx.phone, CANT_DO_MESSAGE);
    return;
  }

  const patch: Partial<Trip> = {};
  if (update.listoEnMinutos != null) patch.readyAt = new Date(Date.parse(update.desde) + update.listoEnMinutos * 60_000);
  if (update.notas) patch.notes = [trip.notes, update.notas].filter(Boolean).join(" · ");
  // La calle se queda; la torre y el apto que hubiera se reemplazan.
  if (update.detalleDireccion) patch.deliveryAddress = fullAddress({ direccionEntrega: trip.deliveryAddress.split(" · ")[0], detalleDireccion: update.detalleDireccion });
  if (update.telefonoCliente) patch.customerPhone = update.telefonoCliente;
  if (update.nombreCliente) patch.customerName = update.nombreCliente;
  if (update.valorACobrar != null) patch.valueToCollect = update.valorACobrar;
  if (update.metodoPago) {
    patch.paymentMethod = update.metodoPago;
    patch.requiresCashReturn = update.metodoPago === "efectivo";
  }
  await updateTrip(trip.id, patch);
  const stored = {
    detalleDireccion: trip.deliveryAddress.split(" · ")[1] ?? null,
    telefonoCliente: trip.customerPhone,
    nombreCliente: trip.customerName,
    valorACobrar: trip.valueToCollect,
    metodoPago: trip.paymentMethod,
  };
  if (correctedFields(stored, update).length) await recordSignal("restaurant_correction", { tripId: trip.id });

  const change = describe(update);
  await say(ctx.conversation.id, ctx.phone, `Anotado ✅ ${trip.code}: ${change}`, { replyTo: trip.sourceWaMessageId, tripId: trip.id });
  await notifyTripUpdated(trip.id, change);
}

/**
 * Un cambio sin cita: al único pedido abierto, o se pregunta a cuál. Devuelve
 * `false` si no hay pedidos abiertos (el mensaje sigue como uno nuevo).
 * `among`: los pedidos entre los que se elige, si no son todos los abiertos.
 */
export async function routeTripUpdate(ctx: Context, update: TripUpdate, draft: OrderDraft, among?: Trip[]): Promise<boolean> {
  // Un encargo no se cambia con «ya está listo» o «es la torre 2»: eso es de un domicilio.
  const trips = (among ?? (await openTrips(ctx.conversation.id))).filter((t) => t.kind === "delivery");
  if (trips.length === 0) return false;
  if (trips.length === 1) {
    await applyTripUpdate(ctx, trips[0], update);
    return true;
  }

  // Varios abiertos: se guarda el cambio y se pregunta. Hasta 3 van como
  // botones (el tope de WhatsApp); con más, se le pide citar el pedido.
  // Su costo espera con él hasta saber de qué pedido habla.
  const claveMedicion = newOrderKey();
  tagTurn(claveMedicion);
  await updateConversation(ctx.conversation.id, { draft: { ...draft, actualizacionPendiente: { ...update, claveMedicion } } });
  const list = trips.map((t) => `• ${t.code}: ${t.deliveryAddress}`).join("\n");
  if (trips.length <= 3) {
    await say(ctx.conversation.id, ctx.phone, `¿De cuál pedido hablas? 🤔\n\n${list}`, {
      buttons: trips.map((t) => ({ id: `${PICK_TRIP_PREFIX}${t.id}`, title: t.code })),
    });
  } else {
    await say(ctx.conversation.id, ctx.phone, `¿De cuál pedido hablas? 🤔 Respóndeme citando el mensaje del pedido.\n\n${list}`);
  }
  return true;
}

/** Tocó el botón de uno de los pedidos: se aplica el cambio que esperaba. */
export async function pickTrip(ctx: Context, buttonId: string, draft: OrderDraft) {
  const update = draft.actualizacionPendiente;
  const trip = await getTrip(Number(buttonId.slice(PICK_TRIP_PREFIX.length)));
  await updateConversation(ctx.conversation.id, { draft: { ...draft, actualizacionPendiente: null } });
  if (!update || !trip || trip.conversationId !== ctx.conversation.id) {
    await say(ctx.conversation.id, ctx.phone, "No tengo ningún cambio pendiente 🤔 ¿Me lo repites?");
    return;
  }
  await settleOrderKey(update.claveMedicion, [trip.id]);
  await applyTripUpdate(ctx, trip, update);
}

/**
 * «El cliente ya contestó», «ya baja», «que lo espere»: el restaurante habló
 * con su cliente después de que la moto avisó que no contesta (o mientras va
 * para allá). No es una pregunta ni un pedido: hay que decírselo a la moto.
 *
 * `strong`: habla del cliente sin duda. `weak`: «ya sale», «ya salió», que
 * también es la comida lista; solo cuenta si una moto ya está donde el
 * cliente. Un mensaje con teléfono o dirección (números largos) es otra cosa.
 */
const CUSTOMER_COMING_STRONG = [
  /\bya (?:me |le |nos )?(?:contesto|contestaron|contesta|respondio|respondieron|responde|atendio|cogio|contestaba)\b/,
  /\b(?:cliente|clienta)\b.*\b(?:sale|salio|salia|saldra|saliendo|baja|bajo|bajaba|bajando|recibe|contest\w*|respond\w*|afuera|abajo)\b/,
  /\bya (?:va |viene )?(?:baja|bajo|bajando)\b/,
  /\bya (?:va|viene) a (?:bajar|salir|recibir)\b/,
  /\bque (?:lo |la |le )?(?:espere|aguarde)\b/,
  /\bya (?:hable|hablamos|me comunique|nos comunicamos) con (?:el|la) (?:cliente|clienta|senor|senora)\b/,
];
const CUSTOMER_COMING_WEAK = /\bya (?:sale|salio|va saliendo|esta saliendo|viene saliendo)\b/;
const ABOUT_FOOD = /\b(?:pedido|comida|orden|domi|domicilio|listo|lista|empacad[oa])\b/;
/** «No contesta», «tampoco sale»: lo contrario. */
const NEGATED = /\b(?:no|tampoco|ni)\s+(?:me |le |nos |lo |la )?(?:contest|respond|sal|baj|cog|atiend|atendi|recib)\w*/;

export function customerComing(raw: string | null | undefined): "strong" | "weak" | null {
  if (!raw?.trim() || raw.length > 160) return null;
  const text = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Un teléfono, una dirección: es un pedido o un dato, no un aviso.
  if (/\d{3,}/.test(text) || NEGATED.test(text)) return null;
  if (CUSTOMER_COMING_STRONG.some((p) => p.test(text))) return "strong";
  if (CUSTOMER_COMING_WEAK.test(text) && !ABOUT_FOOD.test(text)) return "weak";
  return null;
}

/** Ya recogido: el cliente le importa a la moto. */
const WITH_CUSTOMER: TripPhase[] = ["carrying", "at_delivery", "waiting_customer", "undelivered"];
/** La moto ya está donde el cliente: solo aquí «ya sale» es el cliente. */
const AT_CUSTOMER: TripPhase[] = ["at_delivery", "waiting_customer", "undelivered"];

/**
 * Le pasa a la moto que el cliente ya sale. De qué pedido: el citado o
 * nombrado; si no, el que espera a un cliente que no contesta; si no, el único
 * que ya va donde el cliente; con varios, se pregunta. Devuelve `false` si no
 * hay a quién decírselo (el mensaje sigue su camino normal).
 */
export async function routeCustomerComing(ctx: Context, text: string, quoted: Trip | null, draft: OrderDraft, at: Date): Promise<boolean> {
  const strength = customerComing(text);
  if (!strength) return false;
  const phases = strength === "strong" ? WITH_CUSTOMER : AT_CUSTOMER;
  const open = (await openTripsWithPhase(ctx.conversation.id)).filter((r) => r.trip.kind === "delivery" && phases.includes(r.phase));
  const update: TripUpdate = { desde: at.toISOString(), clienteSale: true };
  if (quoted) {
    if (!open.some((r) => r.trip.id === quoted.id)) return false;
    await applyCustomerComing(ctx, quoted);
    return true;
  }
  const waiting = open.filter((r) => r.phase === "waiting_customer" || r.phase === "undelivered");
  const candidates = (waiting.length ? waiting : open).map((r) => r.trip);
  return routeTripUpdate(ctx, update, draft, candidates);
}

async function applyCustomerComing(ctx: Context, trip: Trip) {
  const opts = { replyTo: trip.sourceWaMessageId, tripId: trip.id };
  const result = await notifyCustomerComing(trip.id);
  if (!result) {
    // Sin moto todavía: se le deja dicho a la que vaya.
    await applyTripUpdate(ctx, trip, { desde: new Date().toISOString(), notas: "El cliente ya está pendiente" });
    return;
  }
  const courier = result.courierName?.trim().split(/\s+/)[0] || "el domiciliario";
  if (result.undelivered) {
    // Ya se cumplió la espera y la moto va de regreso: si vuelve o no lo decide la central.
    await updateConversation(ctx.conversation.id, {
      botPaused: true,
      escalationReason: `El cliente del ${trip.code} ya contestó, pero ${courier} ya iba de regreso con el pedido. Coordina si vuelve a entregarlo.`,
      failedAttempts: 0,
    });
    await say(ctx.conversation.id, ctx.phone, `${courier} ya iba de regreso con el ${trip.code} porque se cumplió la espera. Le aviso a la central para que lo coordine`, opts);
    return;
  }
  await say(ctx.conversation.id, ctx.phone, `Listo ✅ Le aviso a ${courier} que el cliente ya sale.`, opts);
}

/**
 * «Ya está listo», «K-16 LISTO PARA RECOGER», «Pasar ya»: la comida de un pedido
 * que ya se creó está lista. Se atiende sin el modelo: antes lo leía mal y
 * recibía la lista de pedidos (Súper Deli, 17/12) o «Te transferiré con un
 * asesor» (Los Weros y Delicias de Isa, 18/12). El citado o nombrado; si no, el
 * único abierto; con varios, se pregunta. Devuelve `false` si no hay pedidos
 * abiertos (el mensaje sigue su camino normal).
 */
export async function routeReadyNow(ctx: Context, text: string, quoted: Trip | null, draft: OrderDraft, at: Date): Promise<boolean> {
  if (!saysReadyNow(text)) return false;
  const update: TripUpdate = { desde: at.toISOString(), listoEnMinutos: 0 };
  if (quoted) {
    if (quoted.kind !== "delivery") return false;
    await applyTripUpdate(ctx, quoted, update);
    return true;
  }
  return routeTripUpdate(ctx, update, draft);
}
