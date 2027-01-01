import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notLike } from "drizzle-orm";

import {
  claimControl,
  courierRoute,
  courierUsesApp,
  db,
  disconnectOwing,
  getBotConfig,
  getDemandLevel,
  getReturnDebt,
  getServiceHours,
  hoursFor,
  knownCourierRoute,
  listRestaurants,
  lostGpsCouriers,
  caliClock,
  markReturnDebtsClaimed,
  markReturnDebtsClosingNotified,
  markReturnDebtsReminded,
  newlyIn,
  noteTrips,
  pushNewOrder,
  noticeCourier,
  openGroupOf,
  openReturnDebts,
  openReturnDebtsOfTrip,
  openReturnStops,
  openTripCondition,
  owesDues,
  recordDebtClaim,
  resolveDebtClaimsOfRestaurant,
  returnGroupDebtIds,
  routeReturnDebts,
  schema,
  type CourierRouteStop,
  type ReturnDebtView,
  type ReturnStopView,
} from "@dispatch/shared/db";
import {
  aboardBefore,
  appPingText,
  isBusyDemand,
  returnsDemand,
  courierCancelledText,
  courierRemovedText,
  customerWaitEndsAt,
  debtClaimCourierText,
  debtClaimRestaurantText,
  debtCloseText,
  debtClosingSoonText,
  decideDebtClaim,
  DUES_CLEARED_TEXT,
  DUES_DISCONNECTED_TEXT,
  errandAssignedText,
  errandCreatedText,
  errandElsewhere,
  errandDeliveredText,
  errands,
  goingReminderAt,
  groupDebts,
  haversineKm,
  idlePayText,
  isBeforePickup,
  ceilToFiveMin,
  minutesPastPromise,
  isOpen,
  joinCodes,
  matchRestaurant,
  minutesLeft,
  normalizeName,
  pickupLateAt,
  restaurantCancelledText,
  ROUTE_FACTOR,
  routeChanged,
  routeKey,
  routeMessage,
  sameRestaurant,
  sameTripReturnText,
  traccarConfigMessage,
  tripPhase,
  type ClaimGroupCandidate,
  type DebtClaim,
  type PhaseInput,
  type TripPhase,
  type PickupPromise,
  isForeignPhone,
} from "@dispatch/shared";

import { collectsOnDelivery, debtButton, deliveryButtons, errandButtons, goingButton, pickedButton, pickupButtons, returnedButton } from "@/bot/courier-buttons";
import { say } from "@/bot/messaging";
import { ARRIVING_MIN, confirmedText, courierAssignedText, estimatePickup, expectedPickupAt } from "@/bot/status";
import { conversationForOutbound, recordMessage } from "@/db/queries/conversation";
import { dispatchTrip } from "@/dispatch/engine";
import { env } from "@/env";
import type { SendResult } from "@/services/whatsapp/client";

/**
 * Los avisos que salen cuando un viaje cambia de manos. Viven en el bot (el
 * único que habla con Meta) y los dispara quien cambie el estado: el bot
 * mismo al cerrar un pedido, o el portal por `/api/internal/notify`.
 *
 * Al motorizado se le da la información por partes (docs/FLUJO-DOMICILIARIO.md):
 * primero solo lo necesario para ir a recoger y, al tocar «Recogí», lo necesario
 * para entregar. Tocar un botón no se cobra y el toque queda en su chat, así que
 * solo se le responde cuando hay algo nuevo que decirle.
 *
 * Si tiene que volver al restaurante (se llevó el datáfono, quedó debiendo la
 * comida) lo declara al recoger, y al entregar se le dice cómo cerrarlo
 * (pendientes de regreso, `return_debts`).
 *
 * Con dos o más paradas pendientes, regresos incluidos, cada mensaje empieza
 * con su ruta numerada (`courierSay`). Ningún mensaje sale solo para eso.
 */

type Trip = typeof schema.trips.$inferSelect;

export { collectsOnDelivery, deliveryButtons, parseCourierButton, pickupButtons, type CourierButton } from "@/bot/courier-buttons";

function firstName(name: string | null | undefined) {
  return name?.trim().split(/\s+/)[0] || null;
}

export function cop(n: number) {
  return new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
}

function hour(date: Date) {
  return date.toLocaleTimeString("es-CO", { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZone: "America/Bogota" });
}

async function loadTrip(tripId: number) {
  const [row] = await db
    .select({ trip: schema.trips, assignment: schema.assignments, courier: schema.couriers })
    .from(schema.trips)
    .leftJoin(schema.assignments, eq(schema.assignments.tripId, schema.trips.id))
    .leftJoin(schema.couriers, eq(schema.couriers.id, schema.assignments.courierId))
    .where(eq(schema.trips.id, tripId));
  return row ?? null;
}

/** El hilo del motorizado; se crea si nunca ha escrito, para que su ficha
 *  quede guardada y los avisos posteriores la puedan citar. */
const conversationOf = conversationForOutbound;

type SayOptions = Parameters<typeof say>[3];

/** El aviso en la app, además del WhatsApp: llega aunque su ventana de 24 h esté cerrada. */
const alertCourier = (courierId: number, title: string, text: string, tag: string) => noticeCourier(courierId, title, text, tag);

/**
 * Un mensaje al domiciliario. La ruta va en un mensaje aparte (`sendCourierRoute`).
 *
 * `inApp` es lo que pasa si usa la app con «reemplaza a WhatsApp» (docs/APP-MOTORIZADOS.md):
 * un texto, y en vez del mensaje sale esa línea (sin botones); `null`, y no sale
 * nada porque la app ya se lo muestra; sin él, el mensaje sale igual (cancelaciones,
 * avisos de la central, el cuadre…: lo que no puede perderse).
 */
export async function courierSay(courierId: number | null | undefined, phone: string, text: string, opts?: SayOptions, inApp?: string | null): Promise<SendResult> {
  if (inApp !== undefined && courierId && (await courierUsesApp(courierId))) {
    if (inApp === null) return { ok: true, messageId: null };
    // Con la ventana de 24 h cerrada WhatsApp no entrega la línea: solo dejaría un «no se pudo entregar» en el chat.
    if (!(await whatsappWindowOpen(phone))) return { ok: true, messageId: null };
    const conversation = await conversationOf(phone);
    return say(conversation.id, phone, inApp, { tripId: opts?.tripId });
  }
  const conversation = await conversationOf(phone);
  return say(conversation.id, phone, text, opts);
}

/** WhatsApp solo entrega texto libre dentro de las 24 h del último mensaje de la moto (con margen, como en `broadcast.ts`). */
const WA_OPEN_MS = (23 * 60 + 55) * 60_000;

/** Si WhatsApp todavía deja escribirle texto libre a este número. */
async function whatsappWindowOpen(phone: string): Promise<boolean> {
  if (env.whatsappSimulated) return true;
  const conversation = await conversationOf(phone);
  return conversation.lastInboundAt !== null && Date.now() - conversation.lastInboundAt.getTime() < WA_OPEN_MS;
}

/** La app del domiciliario en el portal; sin el dominio, solo se le dice que la abra. */
const appUrl = () => (env.appHost ? `https://${env.appHost}/m` : "");

/**
 * «🧭 Tu ruta recomendada», en un mensaje aparte (docs/FLUJO-DOMICILIARIO.md,
 * «La ruta»): con dos o más cosas por hacer de lo que ya se le avisó, y otra vez
 * («actualizada») solo si entra una parada nueva o cambia el orden; que avance
 * no la manda. Devuelve si la mandó.
 */
export async function sendCourierRoute(courierId: number): Promise<boolean> {
  const [courier] = await db.select().from(schema.couriers).where(eq(schema.couriers.id, courierId)).limit(1);
  if (!courier) return false;
  const lines = (await knownCourierRoute(courierId)).map((s) => s.line);
  const keys = lines.map(routeKey);
  const sent = courier.routeSentStops ?? null;
  if (lines.length < 2 || errands(lines) < 2) {
    if (sent) await db.update(schema.couriers).set({ routeSentStops: null }).where(eq(schema.couriers.id, courierId));
    return false;
  }
  if (!routeChanged(sent, keys)) return false;
  // «Actualizada» si sigue algo de la anterior; si ya la terminó, es una ruta nueva.
  const text = routeMessage(lines, { updated: !!sent && sent.some((k) => keys.includes(k)) });
  if (!text) return false;
  await db.update(schema.couriers).set({ routeSentStops: keys }).where(eq(schema.couriers.id, courierId));
  await courierSay(courierId, courier.phone, text, undefined, null);
  return true;
}

/** Cuánto se deja de margen al avisar un pedido que espera otra entrega. */
const DEFERRED_LEAD_MS = 5 * 60_000;
const SPEED_KM_PER_MIN = 25 / 60;

/** Las entregas de otros pedidos que la ruta pone antes de recoger este. */
function deliveriesBefore(route: CourierRouteStop[], tripId: number): CourierRouteStop[] {
  const k = route.findIndex((s) => s.tipo === "R" && s.pedido === tripId);
  if (k < 0) return [];
  return route.slice(0, k).filter((s) => (s.tipo === "C" || s.tipo === "W") && s.pedido !== tripId);
}

/** Hasta dónde dos recogidas con el mismo nombre son el mismo local (no otra sede). */
const SAME_PICKUP_KM = 0.15;

/** La ruta ya lo lleva a ese restaurante antes de esta recogida (recoge otro ahí). */
function pickupThereBefore(route: CourierRouteStop[], trip: Trip): boolean {
  const k = route.findIndex((s) => s.tipo === "R" && s.pedido === trip.id);
  const here = { restaurantId: null, restaurantName: trip.originRestaurantName };
  return route.slice(0, Math.max(k, 0)).some(
    (s) =>
      s.tipo === "R" &&
      s.line.tipo === "R" &&
      sameRestaurant({ restaurantId: null, restaurantName: s.line.restaurant }, here) &&
      (!s.point || !trip.pickupLocation || haversineKm(s.point, trip.pickupLocation) <= SAME_PICKUP_KM),
  );
}

/**
 * Si el pedido se le avisa ya o espera (docs/FLUJO-DOMICILIARIO.md, «El pedido
 * en el momento justo»): espera mientras la ruta lo ponga a entregar otro antes
 * de recogerlo, salvo que ya le toque salir para llegar cuando la comida esté
 * lista (5 min de margen, contando el viaje desde la parada anterior). Nunca
 * espera si ya está en ese restaurante o va a recoger otro ahí: escondido en la
 * app, se iba sin saber que también tenía ese.
 */
function shouldWait(route: CourierRouteStop[], trip: Trip, assignment: { atPickupAt: Date | null } | null, now = Date.now()): boolean {
  if (!deliveriesBefore(route, trip.id).length) return false;
  if (!trip.readyAt) return false;
  if (assignment?.atPickupAt || pickupThereBefore(route, trip)) return false;
  const k = route.findIndex((s) => s.tipo === "R" && s.pedido === trip.id);
  const from = route[k - 1]?.point;
  const to = trip.pickupLocation;
  const travelMs = from && to ? ((haversineKm(from, to) * ROUTE_FACTOR) / SPEED_KM_PER_MIN) * 60_000 : 0;
  return now < trip.readyAt.getTime() - travelMs - DEFERRED_LEAD_MS;
}

/** «📌 Después de entregar A-07 tienes otro pedido cerca…»: que no se desconecte ni se aleje. */
export function nextOrderNoteText(codes: string[]) {
  return `📌 Después de entregar ${joinCodes(codes)} tienes otro pedido cerca: te lo mandamos apenas termines. No te desconectes`;
}

/** Lo que tiene pendiente en el restaurante donde recoge este pedido. */
async function returnsAt(courierId: number, trip: Trip): Promise<ReturnStopView[]> {
  const here = { restaurantId: trip.restaurantId, restaurantName: trip.originRestaurantName };
  return ((await openReturnStops([courierId])).get(courierId) ?? []).filter((r) => sameRestaurant(r, here));
}

async function restaurantConversation(conversationId: number | null) {
  if (!conversationId) return null;
  const [c] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  return c ?? null;
}

function formatPhone(phone: string) {
  if (isForeignPhone(phone)) return `+${phone.replace(/\D/g, "")}`; // completo: sin el indicativo no se puede llamar
  const d = phone.replace(/\D/g, "").slice(-10);
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : phone;
}

/** El cobro es entre el restaurante, el cliente y el motorizado: la agencia
 *  no lo exige ni lo liquida. Si el restaurante lo dijo, va informativo. */
function moneyLine(trip: Trip) {
  if (trip.paymentMethod === "transferencia") return "Ya está pagado: al cliente no le cobres.";
  const value = trip.valueToCollect ? ` ${cop(trip.valueToCollect)}` : "";
  if (trip.paymentMethod === "efectivo") return `Cobra en efectivo${value}.`;
  if (trip.paymentMethod === "datafono") return `💳 El cliente paga con tarjeta${value ? `:${value}` : ""}.`;
  return value ? `Valor del pedido:${value}.` : null;
}

/** Lo que cobra él por el domicilio: el precio que aceptó el restaurante, que
 *  es quien se lo paga (docs/INTERVENCION-MANUAL.md, «Ajustes en las cuentas»).
 *  Va aparte del cobro al cliente para que no los confunda. */
function feeLine(trip: Trip) {
  return trip.deliveryFee > 0 ? `💵 *Tu domicilio:* ${cop(trip.deliveryFee)}, te lo paga el restaurante.` : null;
}

/** Una idea por párrafo, separados por una línea en blanco, para leerlo rápido
 *  desde la moto. */
function paragraphs(lines: (string | null | false | undefined)[]) {
  return lines.filter((p): p is string => typeof p === "string" && p.length > 0).join("\n\n");
}

function wazeLink(location: { lat: number; lng: number } | null, address: string) {
  return location ? `https://waze.com/ul?ll=${location.lat},${location.lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(`${address}, Cali`)}&navigate=yes`;
}

function mapsLink(location: { lat: number; lng: number } | null, address: string) {
  return location
    ? `https://www.google.com/maps/dir/?api=1&destination=${location.lat},${location.lng}`
    : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${address}, Cali`)}`;
}

/** La calle y el apartamento, por separado. */
const addressParts = (address: string) => address.split(" · ");

/** Una entrega sin punto en el mapa: la central aprobó la dirección escrita.
 *  No hay enlace de Waze ni GPS en la entrega: se le dice en una línea. */
export const UNLOCATED_DELIVERY_NOTE = "⚠️ *Dirección sin ubicación en el mapa:* la aprobó la central, no hay enlace de Waze. Si tienes dudas, pregúntanos por aquí.";
const unlocated = (trip: Trip) => trip.kind !== "errand" && !trip.deliveryLocation;

/** Mensaje 1: solo para ir a recoger. El cobro va aquí porque tiene que saber
 *  antes de salir si necesita base o datáfono. */
export function pickupTicket(
  trip: Trip,
  courierName?: string | null,
  { sameTrip = null as string | null, returnFirst = null as string | null } = {},
) {
  const first = firstName(courierName);
  const pickup = trip.pickupAddress ? `${trip.originRestaurantName} · ${trip.pickupAddress}` : trip.originRestaurantName;
  return paragraphs([
    `🛵 *${first ? `${first}, tienes` : "Tienes"} un nuevo pedido ${trip.code}*`,
    `*Recoge en:* ${pickup}`,
    returnFirst,
    trip.readyAt && trip.readyAt.getTime() > Date.now() ? `*Está listo a las:* ${hour(trip.readyAt)}` : null,
    trip.deliveryZone && `*Va para:* ${trip.deliveryZone}`,
    feeLine(trip),
    moneyLine(trip),
    trip.paymentMethod === "datafono" && "*Pide el datáfono en el restaurante.*",
    trip.notes && `*Indicaciones:* ${trip.notes}`,
    unlocated(trip) && UNLOCATED_DELIVERY_NOTE,
    sameTrip,
    `*Ruta en Waze:* ${wazeLink(trip.pickupLocation ?? null, trip.pickupAddress ?? trip.originRestaurantName)}`,
    "Toca «Recogí» cuando tengas el pedido: ahí te mando a dónde va. Si te llevas el datáfono del restaurante o quedas debiendo la comida, toca ese botón en vez de «Recogí».",
  ]);
}

/**
 * La ruta lo devuelve a recoger este pedido con comida de otro cliente encima
 * (`aboardBefore`). Es una sugerencia, no una orden: se le dice por qué
 * conviene (mismo restaurante, ya está listo, cuánto se demora el que lleva) y
 * que, si está por entregar, entregue primero.
 */
export function returnFirstText({
  aboard,
  restaurant,
  readyAt,
  minutes,
  now = new Date(),
}: {
  aboard: { code: string; restaurant: string }[];
  restaurant: string;
  readyAt: Date | null;
  minutes: number | null;
  now?: Date;
}): string | null {
  if (!aboard.length) return null;
  const codes = aboard.map((a) => a.code).join(" y ");
  const same = aboard.every((a) => normalizeName(a.restaurant) === normalizeName(restaurant));
  const where = same ? `es del mismo restaurante donde recogiste ${codes}` : `es en ${restaurant}, cerca de tu ruta`;
  const ready = !readyAt || readyAt.getTime() <= now.getTime() ? "ya está listo" : `está listo a las ${hour(readyAt)}`;
  const cost = minutes !== null && minutes >= 0.5 ? `: ${codes} llega unos ${Math.max(1, Math.round(minutes))} min después` : "";
  return [
    `💡 *Sugerencia de ruta:* este pedido ${where} y ${ready}.`,
    `Te conviene devolverte por él y entregar los dos seguidos${cost}.`,
    `Si ya estás por entregar ${codes}, entrégalo primero y luego vienes.`,
  ].join(" ");
}

/** Mensaje 2: lo necesario para entregar, al tocar «Recogí». `byGps`: la
 *  recogida la marcó el GPS, así que no pudo tocar el botón del datáfono o de
 *  la plata: se le dice cómo declararlo. */
export function deliveryTicket(trip: Trip, { byGps = false } = {}) {
  const customer = [trip.customerName, trip.customerPhone && formatPhone(trip.customerPhone)].filter(Boolean).join(" · ");
  return paragraphs([
    `📦 *Perfecto, ahora lleva el pedido ${trip.code}*`,
    `*Entrega en:* ${trip.deliveryAddress}`,
    customer ? `*Cliente:* ${customer}` : null,
    moneyLine(trip),
    trip.notes && `*Indicaciones:* ${trip.notes}`,
    // Solo la calle: la torre y el apto («· Torre 4 apto 302») confunden la búsqueda.
    unlocated(trip) ? UNLOCATED_DELIVERY_NOTE : `*Ruta en Waze:* ${wazeLink(trip.deliveryLocation ?? null, addressParts(trip.deliveryAddress)[0])}`,
    byGps && "¿Te llevaste el datáfono o quedaste debiendo la comida? Escríbeme «llevo datáfono» o «quedé debiendo».",
    "Cuando lo entregues, toca «Entregado» o «En portería».",
  ]);
}

/**
 * Todo el servicio en un solo mensaje (cambio de emergencia del 13/12; el flujo
 * por pasos, con «Recogí» y el mensaje 2, quedó en la rama
 * `flujo/domiciliario-por-pasos`): dónde recoger (solo nombre, dirección y
 * mapa), a dónde llevarlo con Waze y Google Maps, el cliente y el cobro. Un
 * solo toque lo cierra: «Entregado» o, si no hay que cobrar, «En portería».
 */
export function singleTicket(trip: Trip, courierName?: string | null) {
  const first = firstName(courierName);
  const pickup = trip.pickupAddress ? `${trip.originRestaurantName} · ${trip.pickupAddress}` : trip.originRestaurantName;
  const customer = [trip.customerName, trip.customerPhone && formatPhone(trip.customerPhone)].filter(Boolean).join(" · ");
  // Solo la calle: la torre y el apto («· Torre 4 apto 302») confunden la búsqueda.
  const street = addressParts(trip.deliveryAddress)[0];
  return paragraphs([
    `🛵 *${first ? `${first}, tienes` : "Tienes"} un nuevo pedido ${trip.code}*`,
    `*Recoge en:* ${pickup}\n${mapsLink(trip.pickupLocation ?? null, trip.pickupAddress ?? trip.originRestaurantName)}`,
    // Siempre, según lo que dijo el restaurante: así sabe a qué hora llegar.
    !trip.readyAt
      ? "*Está listo:* el restaurante no dijo la hora."
      : trip.readyAt.getTime() > Date.now()
        ? `*Está listo a las:* ${hour(trip.readyAt)}`
        : `*Está listo:* ya, desde las ${hour(trip.readyAt)}.`,
    `*Llévalo a:* ${trip.deliveryAddress}`,
    customer ? `*Cliente:* ${customer}` : null,
    feeLine(trip),
    moneyLine(trip),
    trip.paymentMethod === "datafono" && "*Pide el datáfono en el restaurante.*",
    trip.notes && `*Indicaciones:* ${trip.notes}`,
    unlocated(trip)
      ? UNLOCATED_DELIVERY_NOTE
      : `*Ruta en Waze:* ${wazeLink(trip.deliveryLocation ?? null, street)}\n*Ruta en Google Maps:* ${mapsLink(trip.deliveryLocation ?? null, street)}`,
    "Cuando lo entregues, toca «Entregado» o «En portería».",
  ]);
}

/** WhatsApp no acepta más de 1.024 caracteres en un mensaje con botones: lo
 *  que pidió el restaurante se recorta antes que el resto de la ficha. */
const ERRAND_REQUEST_IN_TICKET = 600;

/**
 * El encargo, en un solo mensaje con un solo botón (docs/FLUJO-DOMICILIARIO.md,
 * «Encargos»): qué pidió el restaurante, tal cual, y a dónde llevarlo, que es el
 * mismo restaurante. Los detalles («es en la de la 25, pide factura») se los
 * da la central por este chat.
 */
export function errandTicket(trip: Trip, courierName?: string | null) {
  const first = firstName(courierName);
  const request = trip.notes?.trim() || "Pregúntale a la central por este chat.";
  const said = request.length > ERRAND_REQUEST_IN_TICKET ? `${request.slice(0, ERRAND_REQUEST_IN_TICKET - 1)}…` : request;
  const elsewhere = errandElsewhere(trip);
  // En otra dirección no va el nombre de quien lo pidió: no es allá.
  const atRequester = trip.deliveryAddress === trip.originRestaurantName ? trip.originRestaurantName : `${trip.originRestaurantName} · ${trip.deliveryAddress}`;
  const place = elsewhere ? trip.deliveryAddress : atRequester;
  return paragraphs([
    `🛍️ *${first ? `${first}, tienes` : "Tienes"} un encargo ${trip.code}*`,
    `*Para:* ${trip.originRestaurantName}`,
    `*Lo que pidió:* ${said}`,
    `*Llévalo a:* ${place}`,
    feeLine(trip),
    `*Ruta en Waze:* ${wazeLink(trip.deliveryLocation ?? null, trip.deliveryAddress)}`,
    elsewhere ? "Cuando lo entregues, toca «Entregado»." : "Cuando lo entregues en el restaurante, toca «Entregado».",
  ]);
}

/** Pasó la espera y el cliente no contestó. */
export function undeliveredText(trip: Trip) {
  return `⏰ El cliente del pedido ${trip.code} no contestó. Devuélvelo a ${trip.originRestaurantName} y toca «Devolví el pedido».`;
}

/** El recordatorio a quien no ha tocado «Voy en camino». */
export function goingReminderText(trip: Pick<Trip, "code" | "originRestaurantName">, courierName: string | null) {
  const name = firstName(courierName);
  return `⏰ ${name ? `${name}, ¿ya` : "¿Ya"} vas por el pedido ${trip.code}? Recoge en ${trip.originRestaurantName}.`;
}

/** El recordatorio a quien no ha recogido y la comida ya debería estar lista. */
export function pickupReminderText(trip: Pick<Trip, "code" | "originRestaurantName">, courierName: string | null) {
  const name = firstName(courierName);
  return `⏰ ${name ? `${name}, el` : "El"} pedido ${trip.code} ya está listo en ${trip.originRestaurantName}. ¿Vas en camino?`;
}

/**
 * El mensaje de la fase en que va, con sus botones: el de asignar y el que se
 * reenvía si pide la ficha otra vez.
 */
export async function sendCourierTicket(
  phone: string,
  trip: Trip,
  courierName: string | null | undefined,
  assignment: Omit<PhaseInput, "status"> & { courierId?: number | null },
  opts: { pushed?: boolean } = {},
): Promise<SendResult> {
  const courierId = assignment.courierId ?? null;
  // A quien usa la app, el aviso ya le llegó al celular (`pushed`): no se gasta el WhatsApp, solo queda anotado
  // en el chat. Si el aviso no sale o no abre el pedido en un rato, lo manda `sendMissedOrderPointers`.
  // El 26/12 se pidió que, además del aviso del celular, les llegue la línea por WhatsApp a quienes tienen la ventana de 24 h
  // abierta (`courierSay` no la manda si está cerrada).
  const ping = (phase: TripPhase) => (opts.pushed && !alsoByWhatsapp() ? null : appPingText(trip, phase, appUrl()));
  const pointer = async (inApp: string | null | undefined) => {
    if (inApp === null && opts.pushed && courierId && (await courierUsesApp(courierId))) await noteAppPing(phone, trip);
    return inApp;
  };
  if (trip.kind === "errand") return courierSay(courierId, phone, errandTicket(trip, courierName), { tripId: trip.id, buttons: errandButtons(trip.id) }, await pointer(ping("unread")));
  const phase = tripPhase({ ...assignment, status: trip.status });
  if (phase === "undelivered") return courierSay(courierId, phone, undeliveredText(trip), { tripId: trip.id, buttons: [returnedButton(trip.id)] }, await pointer(ping(phase)));
  // Un solo mensaje en cualquier fase: ya no hay «Recogí» ni segundo mensaje.
  return courierSay(courierId, phone, singleTicket(trip, courierName), { tripId: trip.id, buttons: deliveryButtons(trip, { waiting: phase === "waiting_customer" }) }, await pointer(ping(phase)));
}

/** Hasta cuándo (02:00 del 27/12, hora de Cali) la línea «Pedido nuevo… ábrelo en la app» sale por WhatsApp aunque el aviso del celular haya salido. Pasada esta hora vuelve a ser solo la app. */
const ALSO_BY_WHATSAPP_UNTIL = Date.UTC(2026, 11, 27, 7, 0);

/** Si todavía vale mandar también por WhatsApp lo que ya avisó la app (solo por hoy, 26/12/2026). */
export function alsoByWhatsapp(now = Date.now()): boolean {
  return alsoOverride ?? now < ALSO_BY_WHATSAPP_UNTIL;
}

let alsoOverride: boolean | null = null;

/** Solo para pruebas: fija si hoy se manda también por WhatsApp (`null`, vuelve a depender de la fecha). */
export function setAlsoByWhatsappForTests(value: boolean | null) {
  alsoOverride = value;
}

/** Con qué empieza lo que queda anotado en el chat cuando el aviso fue solo por la app. */
export const APP_PING_NOTE = "🔔 Aviso en la app";

/** Deja en el chat que a la moto se le avisó por la app (no sale por WhatsApp): así se ve en el portal y se sabe que se le avisó. */
async function noteAppPing(phone: string, trip: Trip) {
  const conversation = await conversationOf(phone);
  await recordMessage(conversation.id, "bot", `${APP_PING_NOTE}: ${trip.kind === "errand" ? "encargo" : "pedido nuevo"} ${trip.code}`, { tripId: trip.id, sent: false });
}

/** Moto asignada: mensaje 1 al motorizado + aviso al restaurante, citando el
 *  mensaje con que pidió ese domicilio. Si se asignó al confirmar
 *  (`atConfirmation`), el aviso es la confirmación con el tiempo (sin él si ya
 *  se le dijo antes de confirmar, `timeShown`, #160); si se
 *  asignó después, el restaurante ya tiene su confirmación y solo se le
 *  dice quién va. */
export async function notifyAssigned(tripId: number, opts: { atConfirmation?: boolean; timeShown?: boolean; promised?: Extract<PickupPromise, { kind: "ok" }> | null; promisedAt?: Date | null } = {}) {
  const row = await loadTrip(tripId);
  if (!row?.courier || !row.assignment) return;
  if (row.trip.kind === "errand") {
    await notifyErrandAssigned(row.trip, row.courier, row.assignment);
    return;
  }
  // Simulador: si la moto es simulada y no tiene número, la toma el número de
  // prueba libre que lleva más tiempo esperando.
  const control = row.courier.simulated ? await claimControl(row.courier.id) : null;
  // Recoge donde quedó debiendo: paga en la misma vuelta, así que la plata
  // entra en su ruta aunque la demanda esté alta (el datáfono ya estaba).
  for (const r of await returnsAt(row.courier.id, row.trip)) if (!r.inRoute) await routeReturnDebts(r.debtIds);
  // En serie (entrega otro antes de recogerlo): se le avisa en el momento justo.
  const route = await courierRoute(row.courier.id);
  if (!control?.taken && shouldWait(route, row.trip, row.assignment)) {
    const codes = deliveriesBefore(route, row.trip.id).flatMap((s) => (s.line.tipo === "B" ? [] : [s.line.code]));
    await courierSay(row.courier.id, row.courier.phone, nextOrderNoteText([...new Set(codes)]), undefined, null);
  } else {
    await sendTicketNow(row.courier, row.trip, row.assignment);
  }
  // Lo tomó ahora: le llega también lo que la moto ya llevaba, en la fase en que va.
  if (control?.taken) {
    const others = await db
      .select({ trip: schema.trips, assignment: schema.assignments })
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(eq(schema.assignments.courierId, row.courier.id), openTripCondition(), ne(schema.trips.id, tripId)))
      .orderBy(schema.assignments.assignedAt);
    for (const other of others) await sendCourierTicket(row.courier.phone, other.trip, row.courier.name, other.assignment);
  }

  const { notifyRestaurantOnAssign } = await getBotConfig();
  const restaurant = opts.atConfirmation || notifyRestaurantOnAssign ? await restaurantConversation(row.trip.conversationId) : null;
  if (restaurant) {
    // Sin el número del domiciliario: el restaurante habla siempre con la agencia.
    const text = opts.atConfirmation
      ? confirmedText(
          row.trip.code,
          opts.timeShown ? null : estimatePickup({ readyAt: row.trip.readyAt, pickup: row.trip.pickupLocation ?? null, courier: row.courier }),
          row.courier.name,
          cop(row.trip.deliveryFee),
          { unlocated: !row.trip.deliveryLocation, address: row.trip.deliveryAddress, promised: opts.timeShown ? (opts.promised ?? null) : null, promisedAt: opts.promisedAt ?? row.trip.promisedPickupAt ?? null },
        )
      : courierAssignedText(
          row.trip.code,
          row.courier.name,
          row.trip.promisedPickupAt
            ? { promisedAt: row.trip.promisedPickupAt, expectedAt: expectedPickupAt({ courier: row.courier, pickup: row.trip.pickupLocation ?? null, readyAt: row.trip.readyAt }) }
            : null,
        );
    await say(restaurant.id, restaurant.phone, text, { replyTo: row.trip.sourceWaMessageId, tripId });
  }
}

/** Le manda el pedido y, si con él tiene dos o más cosas por hacer, la ruta aparte. */
async function sendTicketNow(courier: typeof schema.couriers.$inferSelect, trip: Trip, assignment: typeof schema.assignments.$inferSelect) {
  // Si el tick ya se lo mandó (`sendDeferredTickets`), no va dos veces.
  if (!(await claimNotice(trip.id, courier.id))) return;
  // El aviso de la app va aparte de WhatsApp: llega aunque su ventana de 24 h esté cerrada.
  const pushed = (await pushNewOrder(courier.id, trip)).includes("sent");
  await sendCourierTicket(courier.phone, trip, courier.name, assignment, { pushed });
  await sendCourierRoute(courier.id);
}

/** Marca que se le avisó a esa moto; `false` si ya estaba avisado. */
async function claimNotice(tripId: number, courierId: number, now = new Date()): Promise<boolean> {
  const [claimed] = await db
    .update(schema.assignments)
    .set({ notifiedAt: now })
    .where(and(eq(schema.assignments.tripId, tripId), eq(schema.assignments.courierId, courierId), isNull(schema.assignments.notifiedAt)))
    .returning({ tripId: schema.assignments.tripId });
  return !!claimed;
}

/**
 * Lo corre el tick: los pedidos asignados que esperaban a que el domiciliario
 * terminara otra entrega (`notified_at` nulo) se le mandan cuando ya no tiene
 * entregas antes de esa recogida, o cuando ya le toca salir. Cada uno se
 * reclama con un UPDATE condicional. Devuelve los viajes avisados.
 */
export async function sendDeferredTickets(now = new Date()): Promise<number[]> {
  const rows = await db
    .select({ trip: schema.trips, assignment: schema.assignments, courier: schema.couriers })
    .from(schema.assignments)
    .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
    .innerJoin(schema.couriers, eq(schema.couriers.id, schema.assignments.courierId))
    .where(and(isNull(schema.assignments.notifiedAt), openTripCondition(), eq(schema.trips.kind, "delivery")));
  const sent: number[] = [];
  for (const row of rows) {
    const route = await courierRoute(row.courier.id);
    if (shouldWait(route, row.trip, row.assignment, now.getTime())) continue;
    if (!(await claimNotice(row.trip.id, row.courier.id, now))) continue;
    const pushed = (await pushNewOrder(row.courier.id, row.trip)).includes("sent");
    await sendCourierTicket(row.courier.phone, row.trip, row.courier.name, row.assignment, { pushed });
    await sendCourierRoute(row.courier.id);
    sent.push(row.trip.id);
  }
  return sent;
}

/** Cuánto se espera a que la app abra el pedido antes de mandarle el aviso por WhatsApp. */
export const MISSED_ORDER_AFTER_MS = 90_000;

/**
 * Respaldo del aviso por la app: a quien usa la app y se le avisó solo por ahí, si a los 90 s la app no ha abierto
 * el pedido (no llegó el aviso, o tiene el celular apagado o sin datos), se le manda la línea por WhatsApp, una sola
 * vez. Sin esto, dejar de escribirle por WhatsApp podía dejar un pedido sin que lo supiera. Devuelve los viajes avisados.
 */
export async function sendMissedOrderPointers(now = new Date()): Promise<number[]> {
  const rows = await db
    .select({ trip: schema.trips, assignment: schema.assignments, courier: schema.couriers })
    .from(schema.assignments)
    .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
    .innerJoin(schema.couriers, eq(schema.couriers.id, schema.assignments.courierId))
    .where(
      and(
        openTripCondition(),
        isNotNull(schema.assignments.notifiedAt),
        isNull(schema.assignments.readAt),
        isNull(schema.assignments.seenAt),
        isNull(schema.assignments.atPickupAt),
        isNull(schema.assignments.pickedUpAt),
        lt(schema.assignments.notifiedAt, new Date(now.getTime() - MISSED_ORDER_AFTER_MS)),
        gt(schema.assignments.notifiedAt, new Date(now.getTime() - 20 * 60_000)),
      ),
    );
  const candidates: typeof rows = [];
  for (const r of rows) {
    if (!(await courierUsesApp(r.courier.id))) continue;
    // Fuera de las 24 h la línea no llega: con avisos la app ya lo intentó, y sin ellos no hay otro canal (Flota marca «Sin avisos»).
    if (!(await whatsappWindowOpen(r.courier.phone))) continue;
    // Si ya se le escribió por WhatsApp de este pedido, no se repite.
    const [wa] = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
      .where(and(eq(schema.messages.tripId, r.trip.id), eq(schema.messages.role, "bot"), eq(schema.conversations.phone, r.courier.phone), notLike(schema.messages.text, `${APP_PING_NOTE}%`)))
      .limit(1);
    if (!wa) candidates.push(r);
  }
  const entered = await newlyIn("courier_pointer_fallback", candidates.map((r) => r.trip.id));
  const told: number[] = [];
  for (const r of candidates) {
    if (!entered.has(r.trip.id)) continue;
    const phase = tripPhase({ ...r.assignment, status: r.trip.status });
    const conversation = await conversationOf(r.courier.phone);
    await say(conversation.id, r.courier.phone, appPingText(r.trip, r.trip.kind === "errand" ? "unread" : phase, appUrl()), { tripId: r.trip.id });
    told.push(r.trip.id);
  }
  return told;
}

/** Si a la moto ya se le mandó algo de este pedido: al que espera su turno no se le avisa que se lo quitaron. */
async function courierWasTold(tripId: number, phone: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .where(and(eq(schema.messages.tripId, tripId), eq(schema.messages.role, "bot"), eq(schema.conversations.phone, phone)))
    .limit(1);
  return !!row;
}

/**
 * Un encargo asignado (lo asigna solo la central): al domiciliario, un solo
 * mensaje con el botón «Entregado»; al restaurante, siempre, quién va con su
 * encargo. Nada de regresos ni de lo que la moto ya llevaba: el encargo no
 * tiene paradas.
 */
async function notifyErrandAssigned(trip: Trip, courier: typeof schema.couriers.$inferSelect, assignment: typeof schema.assignments.$inferSelect) {
  await claimNotice(trip.id, courier.id);
  const pushed = (await pushNewOrder(courier.id, trip)).includes("sent");
  await sendCourierTicket(courier.phone, trip, courier.name, assignment, { pushed });
  const restaurant = await restaurantConversation(trip.conversationId);
  if (restaurant) await say(restaurant.id, restaurant.phone, errandAssignedText(trip.code, courier.name), { replyTo: trip.sourceWaMessageId, tripId: trip.id });
}

/** La central creó el encargo desde el panel: el chat ya volvió al bot, y se le
 *  confirma al restaurante con su código. */
export async function notifyErrandCreated(tripId: number) {
  const row = await loadTrip(tripId);
  if (!row || row.trip.kind !== "errand") return;
  const restaurant = await restaurantConversation(row.trip.conversationId);
  if (restaurant) await say(restaurant.id, restaurant.phone, errandCreatedText(row.trip.code), { tripId });
}

/**
 * La central creó el servicio a mano desde el chat (`createManualService`): el
 * chat ya volvió al bot. Es lo mismo que al confirmar un pedido por el chat: se
 * despacha en el acto y, con moto, un solo mensaje con quién va; sin moto, la
 * confirmación sale ya y quién va llega después (`notifyAssigned`). Sin chat
 * del restaurante no hay a quién avisar, y el viaje queda igual en Viajes.
 */
export async function notifyServiceCreated(tripId: number) {
  const row = await loadTrip(tripId);
  if (!row || row.trip.kind === "errand" || !row.trip.conversationId) return;
  if (!row.courier && (await dispatchTrip(tripId))) {
    await notifyAssigned(tripId, { atConfirmation: true });
    return;
  }
  const restaurant = await restaurantConversation(row.trip.conversationId);
  if (!restaurant) return;
  // Si el tick lo asignó justo antes, la confirmación ya dice quién va; el mensaje al domiciliario ya salió.
  const current = row.courier ? row : await loadTrip(tripId);
  const courier = current?.courier ?? null;
  const estimate = estimatePickup({ readyAt: row.trip.readyAt, pickup: row.trip.pickupLocation ?? null, courier, noCourierYet: !courier });
  await say(restaurant.id, restaurant.phone, confirmedText(row.trip.code, estimate, courier?.name ?? null, cop(row.trip.deliveryFee), { unlocated: !row.trip.deliveryLocation, address: row.trip.deliveryAddress }), {
    tripId,
  });
}

/** Tocó «Recogí» (o el GPS lo vio salir con el pedido): mensaje 2, citando el
 *  primero. Al restaurante no se le dice nada: el siguiente aviso es la entrega. */
export async function notifyPicked(_tripId: number, _opts: { byGps?: boolean } = {}) {
  // Con el mensaje único ya tiene la dirección desde que se le asignó: no hay mensaje 2.
}

/**
 * Tocó «Voy en camino». Lo normal es no responder, porque «Recogí» sigue en el
 * mismo mensaje. Solo se le manda aparte si la agencia lo pidió
 * (`pickupButtonAfterGoing`), o si tocó el botón de la ficha anterior, que no lo
 * tenía.
 */
export async function notifyGoing(tripId: number, opts: { old?: boolean } = {}) {
  const { pickupButtonAfterGoing } = await getBotConfig();
  if (!opts.old && !pickupButtonAfterGoing) return;
  const row = await loadTrip(tripId);
  if (!row?.courier) return;
  await courierSay(row.courier.id, row.courier.phone, `Listo 👍 Toca «Recogí» cuando tengas el pedido ${row.trip.code}.`, {
    replyTo: await lastBotMessageAbout(tripId, row.courier.phone),
    tripId,
    buttons: pickupButtons(tripId),
  }, null);
}

/**
 * Lo corre el tick. Una sola vez por asignación, a cada motorizado se le
 * recuerda «Voy en camino» y, si la comida ya debería estar en sus manos,
 * «Recogí». Las horas salen de `domain/phase`, las mismas de la alerta del
 * tablero. Cada recordatorio se reclama con un UPDATE condicional, así que dos
 * ticks a la vez no lo mandan dos veces. Devuelve los viajes recordados.
 */
export async function remindCouriers(): Promise<number[]> {
  // Sus botones («Voy en camino», «Recogí») no existen en el mensaje único.
  return [];
}

/**
 * Lo corre el tick (#36). A la moto conectada que lleva `GPS_LOST_NOTICE_MS`
 * sin mandar ubicación se le escribe una vez que revise Traccar; si vuelve a
 * reportar y la pierde otra vez, se le vuelve a escribir. Si lleva pedidos,
 * además suena en el celular de la central (`courier_gps_lost`). Devuelve a
 * quiénes se les escribió.
 */
export async function noticeLostGps(now = new Date()): Promise<number[]> {
  // Con todo cerrado no hay pedidos que perder: a la moto que olvidó
  // desconectarse no se le escribe de madrugada.
  const [hours, restaurants] = await Promise.all([getServiceHours(now), listRestaurants()]);
  if (!isOpen(now, hoursFor(null, hours)) && !restaurants.some((r) => isOpen(now, hoursFor(r, hours)))) return [];
  const lost = await lostGpsCouriers(now);
  const entered = await newlyIn("courier_gps_lost_whatsapp", lost.map((c) => c.id));
  const told: number[] = [];
  for (const c of lost) {
    if (!entered.has(c.id)) continue;
    const text = lostGpsText(c.name, caliClock(c.lastReport), c.codes.length > 0);
    await alertCourier(c.id, "Sin ubicación", text, "gps");
    await say((await conversationOf(c.phone)).id, c.phone, text);
    told.push(c.id);
  }
  // Y si sigue sin arreglarlo, se le recuerda a los 15, 30 y 60 minutos, diciéndole cuánto lleva.
  // Al que se le acaba de escribir por primera vez no se le repite en el mismo tick.
  for (const minutes of GPS_LOST_REMINDER_MIN) {
    const due = lost.filter((c) => now.getTime() - c.lastReport.getTime() >= minutes * 60_000);
    const reminded = await newlyIn(`courier_gps_lost_${minutes}`, due.map((c) => c.id));
    for (const c of due) {
      if (!reminded.has(c.id) || entered.has(c.id)) continue;
      const text = lostGpsReminderText(c.name, minutes);
      await alertCourier(c.id, "Sigues sin GPS", text, "gps");
      await say((await conversationOf(c.phone)).id, c.phone, text);
      told.push(c.id);
    }
  }
  return told;
}

/** Lo que se le dice al restaurante cuando la moto se va a pasar de la hora que se le prometió. */
export function lateRestaurantText(code: string, courierName: string, promisedAt: Date, expectedAt: Date): string {
  const late = minutesPastPromise(promisedAt, expectedAt);
  return `⏱️ Pedido ${code}: ${courierName} va un poco tarde. Llegará a las ${caliClock(ceilToFiveMin(expectedAt))}, unos ${late} min después de lo que te dijimos (${caliClock(promisedAt)}). Disculpa la demora.`;
}

/**
 * Al restaurante cuyo pedido ya tiene moto y esta se va a pasar de la hora prometida, se le avisa una
 * sola vez, con la hora nueva: la misma que le daría «¿cómo va?» (`expectedPickupAt`). Sin esperar a que
 * pregunte (docs/TIEMPOS-Y-RUTA.md, decisión 6). Solo antes de que la moto llegue, y con el GPS al día.
 * Con la central al frente del chat no se mete. Devuelve los pedidos avisados.
 */
export async function noticeLateRestaurants(now = new Date()): Promise<number[]> {
  const rows = await db
    .select({ trip: schema.trips, assignment: schema.assignments, courier: schema.couriers })
    .from(schema.trips)
    .innerJoin(schema.assignments, eq(schema.assignments.tripId, schema.trips.id))
    .innerJoin(schema.couriers, eq(schema.couriers.id, schema.assignments.courierId))
    .where(and(inArray(schema.trips.status, ["assigned", "en_route"]), eq(schema.trips.kind, "delivery"), isNotNull(schema.trips.promisedPickupAt), isNotNull(schema.trips.conversationId), isNull(schema.assignments.pickedUpAt)));
  const late = rows.flatMap((r) => {
    const phase = tripPhase({ ...r.assignment, status: r.trip.status });
    // Con la moto ya en el restaurante (esperando la comida) o a 2 min o menos, «va un poco tarde» no dice nada
    // (Insane, 18/12: el aviso salió con la moto en la puerta).
    if (!r.trip.promisedPickupAt || !isBeforePickup(phase) || phase === "at_pickup") return [];
    const expectedAt = expectedPickupAt({ courier: r.courier, pickup: r.trip.pickupLocation ?? null, readyAt: r.trip.readyAt, now });
    if (expectedAt && expectedAt.getTime() - now.getTime() <= ARRIVING_MIN * 60_000) return [];
    return expectedAt && minutesPastPromise(r.trip.promisedPickupAt, expectedAt) > 0 ? [{ ...r, promisedAt: r.trip.promisedPickupAt, expectedAt }] : [];
  });
  // Una sola vez por pedido mientras siga yendo tarde: si vuelve a la hora y se atrasa otra vez, se avisa de nuevo.
  const entered = await newlyIn("restaurant_late_notice", late.map((r) => r.trip.id));
  const told: number[] = [];
  for (const r of late) {
    if (!entered.has(r.trip.id)) continue;
    const restaurant = await restaurantConversation(r.trip.conversationId);
    if (!restaurant || restaurant.botPaused) continue;
    await say(restaurant.id, restaurant.phone, lateRestaurantText(r.trip.code, r.courier.name, r.promisedAt, r.expectedAt), { replyTo: r.trip.sourceWaMessageId, tripId: r.trip.id });
    told.push(r.trip.id);
  }
  return told;
}

/** A los cuántos minutos sin GPS se le vuelve a recordar. */
export const GPS_LOST_REMINDER_MIN = [15, 30, 60];

export function lostGpsReminderText(name: string, minutes: number) {
  const first = name.trim().split(/\s+/)[0];
  const lapse = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
  return `📍 ${first}, llevas más de ${lapse} sin ubicación: mientras tanto no te llegan pedidos nuevos. Abre Traccar Client y revisa que esté en *Start*. Si no lo puedes arreglar, escríbele a la central.`;
}

/** Lo que se le dice a la moto que perdió el GPS: qué pasa, qué hacer y por qué importa. */
export function lostGpsText(name: string, since: string, carrying: boolean) {
  const first = name.trim().split(/\s+/)[0];
  const why = carrying
    ? "Sigue con lo que llevas normal, pero mientras no llegue la ubicación no te podemos asignar pedidos nuevos."
    : "Mientras no llegue la ubicación, los pedidos se les asignan a otras motos.";
  return `📍 ${first}, no nos está llegando tu ubicación desde las ${since}. Revisa que Traccar Client esté abierto y en *Start*, y que tengas datos o señal. ${why}`;
}

/**
 * El cliente no contesta: el motorizado espera y la central decide. A la
 * central le llega la alerta urgente al celular (`runPushAlerts`, «Cliente no
 * contesta») y el pedido sale marcado en Viajes; ella habla con el restaurante
 * y, si toca, cancela con «El cliente no recibió el pedido». Al restaurante el
 * bot no le escribe: eso lo hace la central.
 */
export async function notifyCustomerNoAnswer(tripId: number) {
  const row = await loadTrip(tripId);
  if (!row?.courier) return;
  await courierSay(row.courier.id, row.courier.phone, "Listo 👍 Ya le avisamos a la central. Espera ahí: la central te dice qué hacer. Si el cliente sale, marca la entrega.", {
    replyTo: await lastBotMessageAbout(tripId, row.courier.phone),
    tripId,
    buttons: deliveryButtons(row.trip, { waiting: true }),
  }, null);
}

/**
 * El restaurante habló con su cliente: «ya contestó», «ya baja». A la moto se
 * le dice, y si lo estaba esperando la espera vuelve a contar desde ahora: sin
 * esto el tick le mandaba devolver un pedido cuyo cliente ya venía. Devuelve
 * en qué iba el viaje y quién lo lleva; `undelivered` si la espera ya se había
 * cumplido (la moto va de regreso y no se le dice nada). `null` sin moto.
 */
export async function notifyCustomerComing(tripId: number): Promise<{ courierName: string | null; undelivered: boolean } | null> {
  const [row, config] = await Promise.all([loadTrip(tripId), getBotConfig()]);
  if (!row?.courier || !row.assignment) return null;
  const courierName = row.assignment.courierName ?? row.courier.name;
  const phase = tripPhase({ ...row.assignment, status: row.trip.status });
  if (phase === "undelivered") return { courierName, undelivered: true };

  const waiting = phase === "waiting_customer";
  if (waiting) {
    // Condicional: si la espera ya se cerró, no se reabre.
    const [restarted] = await db
      .update(schema.assignments)
      .set({ customerWaitAt: new Date() })
      .where(and(eq(schema.assignments.tripId, tripId), isNull(schema.assignments.undeliveredAt), isNull(schema.assignments.deliveredAt)))
      .returning({ tripId: schema.assignments.tripId });
    if (!restarted) return { courierName, undelivered: true };
  }
  await alertCourier(row.courier.id, `${row.trip.code} ya sale`, "El restaurante habló con el cliente. Espéralo y marca la entrega.", `pedido-${tripId}`);
  await courierSay(
    row.courier.id,
    row.courier.phone,
    `📢 ${row.trip.code}: el restaurante habló con el cliente y ya sale. Espéralo${waiting ? ` (hasta ${config.customerWaitMinutes} minutos más)` : ""} y marca la entrega.`,
    { replyTo: await lastBotMessageAbout(tripId, row.courier.phone), tripId, buttons: deliveryButtons(row.trip, { waiting }) },
  );
  return { courierName, undelivered: false };
}

/** Le quitaron el pedido para dárselo a otra moto. */
export async function notifyUnassigned(tripId: number, courierId: number, { pickedUp = false }: { pickedUp?: boolean } = {}) {
  const [[courier], [trip]] = await Promise.all([
    db.select().from(schema.couriers).where(eq(schema.couriers.id, courierId)).limit(1),
    db.select().from(schema.trips).where(eq(schema.trips.id, tripId)).limit(1),
  ]);
  if (!courier || !trip) return;
  if (!(await courierWasTold(tripId, courier.phone))) return;
  // Ya lo llevaba recogido: la central lo pasó a otra moto y le dice qué hacer con él.
  const text = pickedUp
    ? `📢 El pedido ${trip.code} ya no está a tu nombre: la central lo pasó a otra moto. Si ya lo tienes contigo, espera la indicación de la central`
    : `📢 El pedido ${trip.code} ya no está a tu nombre, no vayas a recogerlo`;
  await alertCourier(courier.id, `${trip.code} quitado`, text, `pedido-${tripId}`);
  await courierSay(courier.id, courier.phone, text, {
    replyTo: await lastBotMessageAbout(tripId, courier.phone),
    tripId,
  });
}

/**
 * El engine le pasó el pedido a otra moto que lo recoge antes (`runReassign`): a la nueva le llega
 * primero, a la anterior se le dice que no vaya y al restaurante quién va ahora y a qué hora.
 */
export async function notifyReassigned({ tripId, from, pickupAt }: { tripId: number; from: number; pickupAt: Date }) {
  // Que falle un aviso no puede dejar a los otros sin el suyo.
  const failed = (who: string) => (error: unknown) => console.error(`[reasignar] no se pudo avisar ${who} del viaje ${tripId}:`, error);
  await notifyAssigned(tripId).catch(failed("a la moto nueva"));
  await notifyUnassigned(tripId, from).catch(failed("a la moto anterior"));
  // Con «avisar quién va» prendido, `notifyAssigned` ya se lo dijo al restaurante.
  if ((await getBotConfig()).notifyRestaurantOnAssign) return;
  const row = await loadTrip(tripId);
  const restaurant = row ? await restaurantConversation(row.trip.conversationId) : null;
  // Con la central al frente del chat no se mete.
  if (!row?.courier || !restaurant || restaurant.botPaused) return;
  await say(restaurant.id, restaurant.phone, reassignedText(row.trip.code, row.courier.name, pickupAt), { replyTo: row.trip.sourceWaMessageId, tripId });
}

export function reassignedText(code: string, courierName: string, pickupAt: Date): string {
  return `🛵 Pedido ${code}: ahora lo recoge ${courierName}, que llega antes: a las ${caliClock(ceilToFiveMin(pickupAt))} aproximadamente.`;
}

/** Lo que el restaurante necesita para avisarle a su cliente: para quién y a
 *  qué apartamento. La agencia nunca le escribe al cliente. */
/**
 * La central canceló el viaje (portal, «Cancelar»). A la moto que lo llevaba
 * siempre se le avisa, citando su ficha; al restaurante, si la central dejó la
 * casilla marcada, con lo que se cobra si se cobra.
 */
export async function notifyCancelled(tripId: number, courierId: number | null, { toRestaurant = true } = {}) {
  const row = await loadTrip(tripId);
  if (!row || row.trip.status !== "cancelled") return;
  const errand = row.trip.kind === "errand";
  const courier = courierId ? (row.courier?.id === courierId ? row.courier : null) : null;
  // Al que el pedido esperaba su turno (no se le había mandado) no se le dice nada.
  if (courier && (row.assignment?.notifiedAt || (await courierWasTold(tripId, courier.phone)))) {
    // Con el pedido recogido queda el pendiente de devolverlo (`cancelTrip`): el
    // botón lo cierra, junto con el datáfono de ese pedido si se lo llevó.
    const debts = await openReturnDebtsOfTrip(tripId);
    const returnDebt = debts.find((d) => d.reason === "pedido");
    const text = courierCancelledText({
      code: row.trip.code,
      errand,
      pickedUp: !!row.assignment?.pickedUpAt,
      charged: row.trip.cancelFee,
      reason: row.trip.cancelReason,
      restaurant: row.trip.originRestaurantName,
      datafono: debts.some((d) => d.reason === "datafono"),
    });
    await alertCourier(courier.id, `${row.trip.code} cancelado`, text, `pedido-${tripId}`);
    await courierSay(courier.id, courier.phone, text, {
      replyTo: await lastBotMessageAbout(tripId, courier.phone),
      tripId,
      ...(returnDebt ? { buttons: [debtButton(returnDebt.id, "pedido")] } : {}),
    });
  }
  const restaurant = toRestaurant ? await restaurantConversation(row.trip.conversationId) : null;
  if (restaurant) {
    await say(restaurant.id, restaurant.phone, restaurantCancelledText({ code: row.trip.code, errand, charged: row.trip.cancelFee, reason: row.trip.cancelReason }), {
      replyTo: row.trip.sourceWaMessageId,
      tripId,
    });
  }
}

function gateText(trip: Trip, at: string) {
  const [street, unit] = addressParts(trip.deliveryAddress);
  const who = [trip.customerName, unit ?? street].filter(Boolean).join(", ");
  return `📦 Pedido ${trip.code} quedó en portería a las ${at} ✅\n\nPara ${who}. Ya puedes avisarle al cliente.`;
}

/**
 * La entrega, sea el motorizado o la central quien la marque: el servicio
 * termina ahí. Al motorizado se le confirma y, si declaró un pendiente con este
 * pedido, se le dice cómo cerrarlo.
 */
export async function notifyDelivered(tripId: number) {
  const [row, config] = await Promise.all([loadTrip(tripId), getBotConfig()]);
  if (!row) return;

  await notifyFinished(tripId);

  // El de portería sale siempre: es el que el restaurante necesita para actuar.
  const gate = row.assignment?.deliveryPlace === "gate";
  const restaurant = gate || config.notifyRestaurantOnDelivery ? await restaurantConversation(row.trip.conversationId) : null;
  if (restaurant) {
    const at = hour(row.assignment?.deliveredAt ?? new Date());
    const text = row.trip.kind === "errand" ? errandDeliveredText(row.trip.code, at) : gate ? gateText(row.trip, at) : `📦 Pedido ${row.trip.code} entregado a las ${at} ✅`;
    await say(restaurant.id, restaurant.phone, text, { replyTo: row.trip.sourceWaMessageId, tripId });
  }
}

/**
 * Terminó el servicio: se le confirma que quedó registrado. No se le dice
 * que quedó libre: puede llevar otro. Si declaró un pendiente con este pedido,
 * ese mensaje sale siempre: «Devuelve
 * el datáfono en …» o «Quedó anotado que le debes a …», con el botón que lo
 * cierra.
 */
export async function notifyFinished(tripId: number, word: "terminado" | "devuelto" = "terminado") {
  const [row, config] = await Promise.all([loadTrip(tripId), getBotConfig()]);
  if (!row?.courier) return;
  const confirm = config.confirmDeliveryToCourier;
  const debts = word === "terminado" ? await openReturnDebtsOfTrip(tripId) : [];
  if (!confirm && !debts.length) return;

  const replyTo = await lastBotMessageAbout(tripId, row.courier.phone);
  const done = `✅ ${row.trip.code} ${word}.`;
  if (!debts.length) {
    await courierSay(row.courier.id, row.courier.phone, done, { replyTo, tripId }, null);
    return;
  }
  // Con demanda baja o normal y libre, la plata no se anota y ya: que aproveche y pase
  // a pagar (entra en su ruta). Así no le llegan dos mensajes seguidos.
  const idle = !isBusyDemand(await getDemandLevel()) && !(await hasOpenTrips(row.courier.id));
  for (const [i, debt] of debts.entries()) {
    const text = idle && debt.reason === "plata" ? await idlePayReminder(debt) : await debtReminder(debt);
    if (!text) continue;
    await courierSay(row.courier.id, row.courier.phone, i === 0 && confirm ? `${done}\n\n${text.text}` : text.text, { replyTo, tripId, buttons: [debtButton(debt.id, debt.reason)] });
    await markReturnDebtsReminded(text.ids);
  }
}

async function hasOpenTrips(courierId: number) {
  const [row] = await db
    .select({ id: schema.trips.id })
    .from(schema.assignments)
    .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
    .where(and(eq(schema.assignments.courierId, courierId), openTripCondition()))
    .limit(1);
  return Boolean(row);
}

/** «Aprovecha: pasa por X a pagar»: la plata de ese grupo entra en su ruta.
 *  `null` si ya estaba (otro tick se adelantó) o ya no hay nada abierto. */
async function idlePayReminder(debt: ReturnDebtView) {
  const group = await openGroupOf(debt);
  if (!group) return null;
  const routed = await routeReturnDebts(group.debts.map((d) => d.id));
  if (!routed.length) return null;
  return { text: idlePayText(group.restaurantName, joinCodes(group.debts.map((d) => d.tripCode))), ids: group.debts.map((d) => d.id) };
}


/**
 * Lo corre el tick. Con demanda baja, al domiciliario que quedó libre y debe
 * plata se le dice una vez «Aprovecha: pasa por X a pagar», y la parada entra
 * en su ruta: si mientras va le asignan un pedido, no se pierde. Con demanda
 * alta la plata nunca genera un regreso. Devuelve los pendientes que avisó.
 */
export async function nudgeIdlePayments(): Promise<number[]> {
  if (isBusyDemand(await getDemandLevel())) return [];
  const idle = await db
    .select({ id: schema.couriers.id, phone: schema.couriers.phone })
    .from(schema.couriers)
    .where(and(eq(schema.couriers.active, true), eq(schema.couriers.status, "available")));
  if (!idle.length) return [];
  const stops = await openReturnStops(idle.map((c) => c.id));
  const nudged: number[] = [];
  for (const courier of idle) {
    for (const stop of (stops.get(courier.id) ?? []).filter((r) => r.reason === "plata" && !r.inRoute)) {
      if (await hasOpenTrips(courier.id)) break;
      const debt = await getReturnDebt(stop.id);
      const text = debt && (await idlePayReminder(debt));
      if (!debt || !text) continue;
      await alertCourier(courier.id, "Pendiente", text.text, `pendiente-${debt.id}`);
      await courierSay(courier.id, courier.phone, text.text, { tripId: debt.tripId, buttons: [debtButton(debt.id, debt.reason)] });
      await markReturnDebtsReminded(text.ids);
      nudged.push(...text.ids);
    }
  }
  return nudged;
}

/** Lo que se le dice para cerrar el grupo de un pendiente: los de ese
 *  restaurante y motivo que ya puede cerrar (un datáfono, solo si su pedido ya
 *  se entregó). `null` si no queda ninguno abierto. */
async function debtReminder(debt: ReturnDebtView, { nudge = false } = {}) {
  const group = await openGroupOf(debt);
  if (!group) return null;
  const ready = group.debts.filter((d) => d.reason === "plata" || d.deliveredAt !== null || d.tripId === null);
  const items = ready.length ? ready : group.debts;
  return { text: debtCloseText(group.reason, group.restaurantName, items.map((d) => d.tripCode), { nudge }), ids: items.map((d) => d.id) };
}

/**
 * «Mandar ya» desde el portal: le escribe al domiciliario que pase por el
 * restaurante a devolver el datáfono o a pagar, con el botón que lo cierra.
 * `false` si el pendiente ya no está abierto.
 */
export async function notifyDebtNudge(debtId: number): Promise<boolean> {
  const debt = await getReturnDebt(debtId);
  if (!debt || debt.resolvedAt) return false;
  const reminder = await debtReminder(debt, { nudge: true });
  if (!reminder) return false;
  // La central pidió que vaya: la plata entra en su ruta.
  if (debt.reason === "plata") await routeReturnDebts(await returnGroupDebtIds(debt.id));
  await alertCourier(debt.courierId, "Central", reminder.text, `pendiente-${debt.id}`);
  await courierSay(debt.courierId, debt.courierPhone, reminder.text, { tripId: debt.tripId, buttons: [debtButton(debt.id, debt.reason)] });
  await markReturnDebtsReminded(reminder.ids);
  await resolveDebtClaimsOfRestaurant({ restaurantId: debt.restaurantId, restaurantName: debt.restaurantName });
  return true;
}

/**
 * Cuando un restaurante reclama su plata o su datáfono, o avisa que ya va a
 * cerrar (#61):
 * - Caso claro (un solo domiciliario tiene un pendiente que coincide, está
 *   conectado, no se le había avisado ya por un reclamo y puede ir): le escribe
 *   al domiciliario, mete el regreso en su ruta y le responde al restaurante
 *   «Ya le avisamos a X, va para allá 🛵».
 * - Cualquier otro caso: registra el reclamo para la central y le responde al
 *   restaurante «La central ya lo está gestionando».
 */
export async function handleRestaurantDebtClaim(
  input: {
    conversationId: number;
    phone: string;
    restaurantId: number | null;
    restaurantName: string;
    claim: DebtClaim;
    replyTo?: string | null;
  },
  now = new Date(),
) {
  const [allDebts, demand] = await Promise.all([openReturnDebts(), getDemandLevel()]);
  const debts = allDebts.filter((d) => sameRestaurant(input, d));
  const groups = groupDebts(debts);
  // Si solo puede ser de un pedido, el reclamo es de ese.
  const claimed = [...new Set(debts.filter((d) => !input.claim.reason || d.reason === input.claim.reason).map((d) => d.tripId))];
  if (claimed.length === 1 && claimed[0] !== null) noteTrips([claimed[0]]);
  const courierIds = [...new Set(groups.map((g) => g.courierId))];
  const couriers = courierIds.length
    ? await db.select().from(schema.couriers).where(inArray(schema.couriers.id, courierIds))
    : [];
  const byCourier = new Map(couriers.map((c) => [c.id, c]));
  const busyByCourier = new Map<number, boolean>();
  for (const id of courierIds) busyByCourier.set(id, await hasOpenTrips(id));

  const candidates: ClaimGroupCandidate[] = groups.map((g) => {
    const c = byCourier.get(g.courierId);
    return {
      courierId: g.courierId,
      courierName: g.debts[0].courierName,
      reason: g.reason,
      since: g.since,
      claimedAt: g.debts.map((d) => d.claimedAt).find((at) => at !== null) ?? null,
      connected: Boolean(c?.active && c.status !== "offline"),
      busy: busyByCourier.get(g.courierId) ?? false,
    };
  });

  const decision = decideDebtClaim(input.claim, candidates, returnsDemand(demand));
  if (decision.kind === "auto") {
    const targetGroups = groups.filter(
      (g) => g.courierId === decision.courierId && (!input.claim.reason || g.reason === input.claim.reason),
    );
    for (const g of targetGroups) {
      const ids = g.debts.map((d) => d.id);
      if (g.reason === "plata") await routeReturnDebts(ids);
      await markReturnDebtsClaimed(ids, now);
      const text = debtClaimCourierText(
        g.reason,
        g.restaurantName,
        g.debts.map((d) => d.tripCode),
        { closing: input.claim.closing, busy: decision.busy },
      );
      await alertCourier(g.courierId, "Te esperan", text, `pendiente-${g.debts[0].id}`);
      await courierSay(g.courierId, g.debts[0].courierPhone, text, {
        tripId: g.debts[0].tripId,
        buttons: [debtButton(g.debts[0].id, g.reason)],
      });
    }
    await say(input.conversationId, input.phone, debtClaimRestaurantText(decision), {
      replyTo: input.replyTo ?? undefined,
    });
    return decision;
  }

  await recordDebtClaim(
    {
      restaurantId: input.restaurantId,
      restaurantName: input.restaurantName,
      conversationId: input.conversationId,
      reason: input.claim.reason,
      closing: input.claim.closing,
      why: decision.why,
    },
    now,
  );
  await say(input.conversationId, input.phone, debtClaimRestaurantText(decision), {
    replyTo: input.replyTo ?? undefined,
  });
  return decision;
}

/**
 * Lo corre el tick: unos minutos antes de la hora límite de cada restaurante
 * (`closingDebtMinutes`), avisa a quien tenga un pendiente con ese restaurante
 * («⏰ X cierra pronto: pasa a devolver el datáfono / a pagar») con las mismas
 * reglas del caso claro (#61).
 */
export async function remindClosingDebts(now = new Date()): Promise<number[]> {
  const [debts, config, hours, restaurants, demand] = await Promise.all([
    openReturnDebts(),
    getBotConfig(),
    getServiceHours(now),
    listRestaurants(),
    getDemandLevel(),
  ]);
  if (!debts.length) return [];

  const groups = groupDebts(debts);
  const courierIds = [...new Set(groups.map((g) => g.courierId))];
  const couriers = await db.select().from(schema.couriers).where(inArray(schema.couriers.id, courierIds));
  const byCourier = new Map(couriers.map((c) => [c.id, c]));
  const byRestId = new Map(restaurants.map((r) => [r.id, r]));

  const notified: number[] = [];
  for (const g of groups) {
    if (g.debts.some((d) => d.closingNotifiedAt !== null || d.claimedAt !== null)) continue;
    const r = (g.restaurantId ? byRestId.get(g.restaurantId) : null) ?? matchRestaurant(g.restaurantName, restaurants);
    const restHours = hoursFor(r ?? null, hours);
    const left = minutesLeft(now, restHours);
    if (left === null || left > config.closingDebtMinutes) continue;

    // Mismas reglas del caso claro para ese restaurante y motivo (con closing = true).
    const peerGroups = groups.filter((p) => p.reason === g.reason && sameRestaurant(g, p));
    const candidates: ClaimGroupCandidate[] = [];
    for (const p of peerGroups) {
      const c = byCourier.get(p.courierId);
      candidates.push({
        courierId: p.courierId,
        courierName: p.debts[0].courierName,
        reason: p.reason,
        since: p.since,
        claimedAt: p.debts.map((d) => d.claimedAt ?? d.closingNotifiedAt).find((at) => at !== null) ?? null,
        connected: Boolean(c?.active && c.status !== "offline"),
        busy: await hasOpenTrips(p.courierId),
      });
    }
    const decision = decideDebtClaim({ reason: g.reason, closing: true }, candidates, returnsDemand(demand));
    if (decision.kind !== "auto" || decision.courierId !== g.courierId) continue;

    const ids = g.debts.map((d) => d.id);
    const claimedIds = await markReturnDebtsClosingNotified(ids, now);
    if (!claimedIds.length) continue;
    if (g.reason === "plata") await routeReturnDebts(ids);
    const text = debtClosingSoonText(
      g.reason,
      g.restaurantName,
      g.debts.map((d) => d.tripCode),
      { busy: decision.busy },
    );
    await alertCourier(g.courierId, "Cierran pronto", text, `pendiente-${g.debts[0].id}`);
    await courierSay(g.courierId, g.debts[0].courierPhone, text, {
      tripId: g.debts[0].tripId,
      buttons: [debtButton(g.debts[0].id, g.reason)],
    });
    notified.push(...claimedIds);
  }
  return notified;
}

/** El último mensaje que el bot le mandó a un número sobre un viaje: para
 *  responder citándolo (la ficha del motorizado, por ejemplo). */
async function lastBotMessageAbout(tripId: number, phone: string) {
  const [row] = await db
    .select({ waMessageId: schema.messages.waMessageId })
    .from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .where(and(eq(schema.messages.tripId, tripId), eq(schema.messages.role, "bot"), eq(schema.conversations.phone, phone)))
    .orderBy(desc(schema.messages.id))
    .limit(1);
  return row?.waMessageId ?? null;
}

/** El restaurante cambió algo de un pedido ya asignado: se le avisa al
 *  motorizado citando su ficha. Sin moto asignada no hay a quién avisar. */
export async function notifyTripUpdated(tripId: number, change: string) {
  const row = await loadTrip(tripId);
  // Al que todavía no se le avisó el pedido, le llega ya con el cambio.
  if (!row?.courier || !row.assignment?.notifiedAt) return;
  await alertCourier(row.courier.id, `${row.trip.code} cambió`, change, `pedido-${tripId}`);
  await courierSay(row.courier.id, row.courier.phone, `📢 ${row.trip.code}: ${change}`, {
    replyTo: await lastBotMessageAbout(tripId, row.courier.phone),
    tripId,
  });
}

/**
 * La central lo quitó de la flota: se le avisa y cómo pedir volver. Si después
 * escribe, `intake.ts` le responde como domiciliario quitado y pasa el chat a
 * la central. Una moto simulada no tiene a quién avisar. Fuera de la ventana de
 * 24 horas WhatsApp no lo deja salir, y no se insiste.
 */
export async function notifyCourierRemoved(courierId: number) {
  const [courier] = await db.select().from(schema.couriers).where(eq(schema.couriers.id, courierId)).limit(1);
  if (!courier || courier.active || courier.simulated) return;
  const conversation = await conversationOf(courier.phone);
  await alertCourier(courier.id, "Sin flota", courierRemovedText(courier.name), "flota");
  await say(conversation.id, courier.phone, courierRemovedText(courier.name));
}

/**
 * Cuadre semanal (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»): al vencer el
 * plazo, las motos conectadas que deben y no llevan nada quedan desconectadas
 * con el aviso. Lo corre el tick; devuelve las que se desconectaron.
 */
export async function disconnectOwingCouriers(now = new Date()): Promise<number[]> {
  const disconnected = await disconnectOwing(now);
  for (const c of disconnected) {
    const conversation = await conversationOf(c.phone);
    await alertCourier(c.id, "Desconectado", DUES_DISCONNECTED_TEXT, "cuadre");
    await say(conversation.id, c.phone, DUES_DISCONNECTED_TEXT);
  }
  return disconnected.map((c) => c.id);
}

/** La central marcó «Pagó» y ya no debe nada: si sigue desconectada, se le dice que puede volver. */
export async function notifyDuesCleared(courierId: number) {
  const [courier] = await db.select().from(schema.couriers).where(eq(schema.couriers.id, courierId)).limit(1);
  if (!courier || !courier.active || courier.simulated || courier.status !== "offline") return;
  if (await owesDues(courierId)) return;
  const conversation = await conversationOf(courier.phone);
  await alertCourier(courier.id, "Cuadre", DUES_CLEARED_TEXT, "cuadre");
  await say(conversation.id, courier.phone, DUES_CLEARED_TEXT);
}

const WA_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Envía al domiciliario la configuración de Traccar Client por WhatsApp (#53):
 * identificador, URL del servidor y ajustes en líneas separadas.
 * WhatsApp solo deja escribir a quien nos escribió en las últimas 24 horas: si
 * no lo ha hecho, devuelve `outside_window` para que el portal lo avise.
 */
export async function notifyCourierGpsConfig(
  courierId: number,
  gpsUrl?: string,
): Promise<{ ok: true } | { ok: false; reason: "not_found" | "no_gps_id" | "no_url" | "outside_window" | "send_failed" }> {
  const [row] = await db
    .select({ courier: schema.couriers, gpsDeviceId: schema.courierProfiles.gpsDeviceId })
    .from(schema.couriers)
    .leftJoin(schema.courierProfiles, eq(schema.courierProfiles.courierId, schema.couriers.id))
    .where(eq(schema.couriers.id, courierId))
    .limit(1);
  if (!row) return { ok: false, reason: "not_found" };
  if (!row.gpsDeviceId) return { ok: false, reason: "no_gps_id" };

  const serverUrl = gpsUrl?.trim() || (env.botHost ? `https://${env.botHost}/api/gps` : "");
  if (!serverUrl) return { ok: false, reason: "no_url" };

  const conversation = await conversationOf(row.courier.phone);
  const inWindow = conversation.lastInboundAt !== null && Date.now() - conversation.lastInboundAt.getTime() < WA_WINDOW_MS;
  if (!env.whatsappSimulated && !inWindow) return { ok: false, reason: "outside_window" };

  const res = await say(conversation.id, row.courier.phone, traccarConfigMessage(row.gpsDeviceId, serverUrl));
  if (res.ok) return { ok: true };
  if (res.reason === "http_error") {
    const code = (res.body as { error?: { code?: number } } | null)?.error?.code;
    if (code === 131047) return { ok: false, reason: "outside_window" };
  }
  return { ok: false, reason: "send_failed" };
}
