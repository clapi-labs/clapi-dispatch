import {
  CANCEL_REASONS,
  CANT_DO_MESSAGE,
  OTHER_DAY_APART_NOTE,
  OTHER_DAY_MESSAGE,
  OTHER_DAY_QUOTE_NOTE,
  mentionsAnotherDay,
  otherDayReason,
  CANCEL_ASK_PREFIX,
  CANCEL_CONFIRM_PREFIX,
  CANCEL_KEEP_PREFIX,
  cancelAskText,
  cancelKeptText,
  cancelReason,
  cancelReceivedText,
  confirmsCancel,
  keepsOrder,
  ERRAND_RECEIVED_MESSAGE,
  ESCALATION_MESSAGE,
  MAX_CLARIFICATION_ATTEMPTS,
  closedMessage,
  type ServiceHoursNow,
  closedNoticeDue,
  correctedFields,
  countFields,
  doorFromReply,
  fullerDoor,
  parseClientCard,
  looksLikeCancelRequest,
  parseClientName,
  dropLastOf,
  PIN_ADDRESS,
  haversineKm,
  DRAFT_DROPPED_TEXT,
  deliveryLabel,
  foldPieces,
  foldTicket,
  emptyDelivery,
  emptyDraft,
  errandReason,
  fullAddress,
  canonicalAddress,
  isOpen,
  saysNotAUnit,
  zoneClosedText,
  isAbandonedSummary,
  SUMMARY_REMINDER_MS,
  looksLikeNewOrderText,
  isStaleDraft,
  looksLikeDropDraft,
  mergeTripFields,
  missingFields,
  namedAsDestination,
  normalizeDraft,
  normalizeName,
  notServedPlaceText,
  onlyOneOf,
  parseDebtClaim,
  pickAlternative,
  placeOnly,
  removeDeliveries,
  separateDoor,
  pickupPromise,
  promiseGotMuchWorse,
  promiseGotWorse,
  servedPlaceText,
  shouldStaySilentAfterQuote,
  type DeliveryDraft,
  type DoubtfulField,
  type Interpretation,
  type OrderDraft,
  type OrderFieldKey,
  type FareSplit,
  type RoadSource,
  isForeignPhone,
  isUsablePhone,
} from "@dispatch/shared";
import {
  cancelTrip,
  db,
  detachTurn,
  findRestaurantByPhone,
  getBotConfig,
  getBusinessState,
  getServiceHours,
  hoursFor,
  linkRestaurantPhone,
  listServiceZones,
  meterTurn,
  newOrderKey,
  noteInferredTrips,
  noteTrips,
  quoteByDistance,
  recordSignal,
  recordDemandRejection,
  saveRestaurant,
  schema,
  type BotConfig,
  type Restaurant,
  type ServiceZone,
} from "@dispatch/shared/db";

import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { closedZoneAt, coverageAt, coverageQueryReason, nearEdgeText, noServiceText, unitZoneAt } from "@/bot/coverage";
import {
  IDENTITY_QUESTION,
  IDENTITY_TEXT,
  asksHowItWorks,
  asksWhoIAm,
  dayGreeting,
  firstOfDay,
  helpText,
  isBareGreeting,
  isBareThanks,
  isPlainYes,
  onlyAsksWhoIAm,
  stillOnOrderText,
  sure,
} from "@/bot/greeting";
import { greetingPending, inGreetingTurn, say } from "@/bot/messaging";
import { dispatchTrip, simulatePickup } from "@/dispatch/engine";
import { handleRestaurantDebtClaim, notifyAssigned, notifyCancelled } from "@/bot/notify";
import { recognizeRestaurant } from "@/bot/restaurant-identity";
import { farFromGrid, flagAddress, invalidAddress, knownAddress, noteLookup, rememberGeocode } from "@/bot/address-directory";
import { COURIER_MESSAGE_TEXT, COURIER_PHONE_TEXT, HELP_REQUEST_TEXT, WAIT_A_MOMENT_TEXT, asksCourierMessage, asksCourierPhone, asksForHelp, courierMessageReason, courierPhoneReason, helpRequestReason, looksLikeAutoReply, saysWaitAMoment } from "@/bot/side-messages";
import { pinAddress } from "@/bot/turns";
import { FREED_OFFER_INTRO, FULL_TEXT, PROMISE_CHANGED_INTRO, STATUS_TRIP_PREFIX, answerStatus, confirmedText, estimatePickup, freedExpiredText, looksLikeDelayComplaint, looksLikeTimeObjection, promiseText, timeExplanationText } from "@/bot/status";
import { PICK_TRIP_PREFIX, applyTripUpdate, customerComing, pickTrip, routeCustomerComing, routeReadyNow, routeTripUpdate, tripUpdateFrom } from "@/bot/trip-updates";
import { claimDraft, saveExtraction, updateConversation, type Conversation } from "@/db/queries/conversation";
import { createTrip, getTrip, knownDelivery, knownUnitNear, openTrips, quotedOwnOrder, readyAtOf, tripFromCodeInText, tripFromQuote, tripPickedUp, type Trip } from "@/db/queries/trips";
import { geocodeAddress, type GeocodeOutcome } from "@/services/google/geocode";
import { mapsLinkIn } from "@/services/google/maps-link";
import { interpretMessage, parseDelivery } from "@/services/openai/extract";

import { carriesAddress, citedDeliveryIndex, isLiveCitation } from "./cited-order";
import { isBareListo, isJustQuestionMark, saysReadyNow } from "./ready-now";
import { downloadImage, type DownloadedImage } from "@/services/whatsapp/client";
import type { IncomingMessage, TurnPin } from "@/services/whatsapp/types";

/** El texto dice en cuánto está lista la comida: «en 10», «15 minutos», «20 Mon»,
 *  «ya está listo», «ya sale», «pueden venir», «a las 7:40», «media hora». */
const READY_TIME =
  /(?<![\p{L}\p{N}])(?:\d{1,3}\s*(?:min|mins|minuto|minutos|mon|m)(?![\p{L}])|en\s*\d{1,3}(?![\d.,]*\d{3})|ya\s+(?:est[aá]|sale|sali[oó]|list[oa]|lo\s+pueden)|list[oa]s?|pueden\s+(?:venir|pasar|recoger)|a\s+las\s+\d|media\s+hora|una\s+hora|\d+\s*horas?|de\s+una|inmediato|ahora\s+mismo)(?![\p{L}])/iu;

export function mentionsReadyTime(text: string): boolean {
  return READY_TIME.test(text);
}

/**
 * En cuánto está lista, según lo que escribió el restaurante junto a la foto:
 * «Listo» es 0, «en 10» o «lista en 5 minutos» es ese número (el menor, si da
 * un rango), «media hora» 30. `undefined` si da una hora («a las 7:40»): esa
 * la calcula el modelo con la hora actual. Lo del ticket no cuenta: con
 * «Listo» el modelo tomaba la «Entrega estimada» de DiDi y anotaba «lista en
 * 35 min» (A-10 y A-34, 10/12).
 */
export function readyFromCaption(text: string): number | undefined {
  const t = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  if (/\ba\s+las\s+\d/.test(t)) return undefined;
  const minutes = [...t.matchAll(/(?<![\d.,])(\d{1,3})\s*(?:min|mins|minuto|minutos|mon|m)(?![a-z])|\ben\s*(\d{1,3})(?![\d.,]*\d)/g)].map((m) => Number(m[1] ?? m[2]));
  const hours = [...t.matchAll(/(?<![\d.,])(\d)\s*horas?\b/g)].map((m) => Number(m[1]) * 60);
  if (/\bmedia\s+hora\b/.test(t)) hours.push(30);
  else if (/\buna\s+hora\b/.test(t)) hours.push(60);
  const all = [...minutes, ...hours];
  if (all.length) return Math.min(...all);
  return mentionsReadyTime(text) ? 0 : undefined;
}

/** Desiste sin tener nada armado: no hay nada que borrar. */
const NOTHING_TO_DROP_TEXT = "Listo 👍 Cuando necesites un domi, aquí estoy.";

/** «No aplica»: la salida que el bot mismo ofrece, vale siempre que se pidan la torre y el apto. */
const NOT_APPLICABLE = /^\s*no\s+aplica\b/i;
/** «No hay», «no tiene», «no aplica»: a la pregunta por la torre y el apto. */
const BARE_NO = /^\s*(?:no\s+(?:hay|tiene|aplica|lleva)|ninguno|ninguna)\s*[.!]*\s*$/i;
/** Solo la puerta: «1-202», «T1-202», «3-1106», «C202», «Portería 3». */
const DOOR_ANSWER = /^\s*(?:(?:(?:t|torre|bloque|bl|int|interior)\.?\s*)?[a-z]?\d{1,3}[a-z]?\s*[-–]\s*[a-z]?\d{2,4}[a-z]?|[a-z]\d{2,4}|(?:en\s+)?porter[ií]a(?:\s+\d{1,2})?)\s*\.?\s*$/i;
/** La puerta con sus palabras (12/12: el bot volvía a pedir torre y apto): «apto 202 torre c»,
 *  «Torre 3 apto 1102», «casa 14», «piso 2», «casa primer piso», «interior 5». */
const DOOR_PART = String.raw`(?:(?:torre|t|bloque|bl|apto|apartamento|apt|ap|casa|piso|interior|int|edificio|edif|local)(?![a-z])\.?\s*(?:n[°º.o]?\s*)?#?\s*(?:[a-z]?\d{1,4}[a-z]?|[a-z])(?![a-z])|(?:casa\s+)?(?:primer|segundo|tercer|cuarto|1er|2do|3er|\d)\w*\s+piso)`;
const DOOR_WORDS = new RegExp(String.raw`^\s*(?:en\s+)?(?:la\s+|el\s+)?${DOOR_PART}(?:\s*[,y-]?\s*${DOOR_PART}){0,2}\s*\.?\s*$`, "i");
/** Un número solo («502»): es la puerta solo si es lo único que falta. */
const DOOR_NUMBER = /^\s*\d{3,4}\s*$/;

/** La dirección de una entrega que llegó como enlace de Maps sin nombre de lugar. */
const MAPS_LINK_ADDRESS = "Ubicación de Google Maps";

/**
 * La conversación con el restaurante (docs/BOT.md, «El flujo»):
 *
 *   dirección(es) → cotización con botón → confirmación (botón o escrita)
 *                 → se piden los datos que falten → un viaje por entrega → despacho
 *
 * Un pedido puede traer varias entregas (caso 4: «5 cada uno»): se cotizan
 * en un solo mensaje, se confirman juntas y cada una sale en su propio viaje.
 *
 * El modelo interpreta cada mensaje; el código decide en qué etapa va el
 * pedido y qué se responde. El borrador vive en `conversations.draft` y
 * sobrevive entre mensajes.
 */

export const CONFIRM_BUTTON_ID = "confirmar";
export const IDENTITY_YES_BUTTON_ID = "identidad_si";
export const IDENTITY_NO_BUTTON_ID = "identidad_no";
/** «No aplica» a la pregunta por la torre y el apartamento: no es un conjunto. */
export const NOT_A_UNIT_BUTTON_ID = "no_es_unidad";
/** «La 1» o «La 2» del ticket con dos direcciones: `direccion:<entrega>:<1|2>`. */
export const ALT_ADDRESS_PREFIX = "direccion:";

/** Cómo se nombra cada dato que falta, en el orden en que se pide: la
 *  pregunta se arma con estos en una frase natural (`missingQuestion`). */
const FIELD_PHRASE: Record<OrderFieldKey, string> = {
  origenRestaurante: "la dirección de recogida",
  direccionEntrega: "la dirección de entrega",
  nombreCliente: "el nombre del cliente",
  telefonoCliente: "el teléfono del cliente",
  detalleDireccion: "la torre y el apartamento",
  valorACobrar: "cuánto se le cobra al cliente",
  metodoPago: "cómo paga el cliente",
  listoEnMinutos: "en cuánto tiempo está listo",
  notas: "las indicaciones",
};
const FIELD_ORDER = Object.keys(FIELD_PHRASE) as OrderFieldKey[];

/** Los datos de un pedido en viñetas, los que pide la agencia (`requiredFields`). */
function orderDataList(config: BotConfig, restaurant: Restaurant | null): string {
  const wants = (k: OrderFieldKey) => config.requiredFields.includes(k);
  const lines = [
    !restaurant && "El nombre y la dirección de tu restaurante",
    wants("direccionEntrega") && "La dirección de entrega (con torre y apartamento si es un conjunto)",
    wants("nombreCliente") && wants("telefonoCliente")
      ? "El nombre y el teléfono del cliente"
      : wants("nombreCliente")
        ? "El nombre del cliente"
        : // Sin exigir el nombre se pide igual, si lo tiene: le sirve al domiciliario.
          wants("telefonoCliente") && "El teléfono del cliente (y su nombre, si lo tienes)",
    wants("valorACobrar") && "Cuánto se le cobra al cliente",
    wants("metodoPago") && "Cómo paga el cliente",
    wants("listoEnMinutos") && "En cuánto tiempo está listo",
  ].filter((l): l is string => !!l);
  return lines.map((l) => `• ${l}`).join("\n");
}

/** Cómo se hace un pedido, si lo preguntan. */
function howToText(config: BotConfig, restaurant: Restaurant | null): string {
  return `Para hacer un pedido envíame:\n${orderDataList(config, restaurant)}\n\nSi solo quieres cotizar, envíame la dirección y te digo cuánto cuesta 🛵`;
}

/** «a, b y c». */
function listEs(items: string[]) {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
}

/** Lo que falta de una entrega, dicho como se habla: «el nombre y el teléfono
 *  del cliente y en cuánto tiempo está listo». */
function missingPhrase(keys: OrderFieldKey[]) {
  const sorted = [...new Set(keys)].sort((a, b) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b));
  const both = sorted.includes("nombreCliente") && sorted.includes("telefonoCliente");
  const parts = sorted
    .filter((k) => !(both && k === "telefonoCliente"))
    .map((k) => (both && k === "nombreCliente" ? "el nombre y el teléfono del cliente" : FIELD_PHRASE[k]));
  return listEs(parts);
}

const TECHNICAL_ERROR_MESSAGE =
  "Tuve un problema técnico leyendo tu mensaje. No se perdió nada de lo que ya me diste. ¿Me lo reenvías en un momento?";

function cop(n: number) {
  return new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
}

type Context = {
  conversation: Conversation;
  message: IncomingMessage;
  restaurant: Restaurant | null;
};

async function save(ctx: Context, draft: OrderDraft | null, failedAttempts = 0) {
  const stamped = draft ? { ...draft, actualizadoEn: ctx.message.timestamp.toISOString() } : null;
  await updateConversation(ctx.conversation.id, { draft: stamped, failedAttempts });
}

/** Google caído: el borrador se guarda (el asesor lo ve en el portal) y la
 *  conversación pasa a la central. */
/** El mensaje del turno con los datos del pedido: la foto, o el texto con la
 *  dirección, no el saludo que llegó antes en la misma ráfaga. */
/** Las cifras de una dirección, para saber si dos escrituras son la misma. */
/** Señaló un mensaje que no trae los datos de un pedido (un saludo, un aviso): no se adivina cuál es. */
const NOT_AN_ORDER_TEXT = "No veo los datos de un pedido en el mensaje que señalaste 🤔 Señala el mensaje con la dirección o mándame los datos otra vez y te lo armo.";

function dataMessageId(message: IncomingMessage): string {
  return (message.kind === "text" && message.dataMessageId) || message.waMessageId;
}

/**
 * A qué mensaje responde el bot: al que trae los datos del pedido, solo en la
 * primera respuesta (la que contesta ese mensaje). Después la conversación
 * sigue seguida y citar siempre el mismo mensaje cansa.
 */
function originQuote(ctx: Context, draft: OrderDraft): string | null {
  const { message } = ctx;
  const thisTurn = new Set([message.waMessageId, dataMessageId(message), ...(message.kind === "text" ? (message.imageMessageIds ?? []) : [])]);
  return draft.mensajeOrigen && thisTurn.has(draft.mensajeOrigen) ? draft.mensajeOrigen : null;
}

/** ¿La dirección trae barrio (o es un lugar con nombre)? Una calle con su placa sola no. */
function hasNeighborhood(d: DeliveryDraft): boolean {
  const address = d.direccionEntrega ?? "";
  if (d.barrio?.trim()) return true;
  if (address.split(",").filter((part) => part.trim()).length > 1) return true;
  // Una vía con su placa («Calle 70 # 12C-34», «dg 14h2 # 30-11», «Cra 40B1 # 12A-34»): la clave de calles
  // no entiende todas (diagonales, «40B1»), así que también se mira por cómo se escribe.
  if (canonicalAddress(address)?.kind === "street") return false;
  return !(STREET_WORD.test(address) && /#|\d\s*[-–]\s*\d/.test(address));
}

const STREET_WORD = /^\s*(?:calle|cll?|carrera|cra|cr|kr|kra|diagonal|diag|dg|transversal|trans|tv|trv|avenida|av|autopista|v[ií]a)\b/iu;

async function escalateLocationDown(ctx: Context, draft: OrderDraft) {
  await updateConversation(ctx.conversation.id, {
    botPaused: true,
    escalationReason: "No se pudo ubicar la dirección: Google no respondió o no está configurado.",
    draft,
    failedAttempts: 0,
  });
  await say(ctx.conversation.id, ctx.message.phone, LOCATION_DOWN_MESSAGE, { replyTo: originQuote(ctx, draft) });
}

/** Algo no cuadra con quién escribe: lo resuelve la central. El borrador se
 *  guarda, para retomar el pedido cuando el bot vuelva a este chat. */
async function escalateIdentity(ctx: Context, draft: OrderDraft, reason: string) {
  await updateConversation(ctx.conversation.id, { botPaused: true, escalationReason: reason, draft, failedAttempts: 0 });
  await say(ctx.conversation.id, ctx.message.phone, ESCALATION_MESSAGE);
}

/**
 * Fuera de horario (docs/BOT.md, «Horario»): el pedido no se recibe, lo que
 * estuviera a medio armar se descarta y el chat no pasa a la central. El aviso
 * sale una vez por cierre; si sigue escribiendo esa noche, no se repite.
 */
async function closedForOrders(ctx: Context, hours: ServiceHoursNow, now: Date) {
  const { opensAt } = hours;
  const due = closedNoticeDue(now, opensAt, ctx.conversation.closedNoticeAt);
  await updateConversation(ctx.conversation.id, { draft: null, failedAttempts: 0, ...(due ? { closedNoticeAt: now } : {}) });
  if (due) await say(ctx.conversation.id, ctx.message.phone, closedMessage(now, opensAt, hours.reopens));
}

/**
 * Pide cancelar un pedido ya creado. Nunca se cancela de inmediato: con un solo
 * pedido de por medio se le pregunta con dos botones («Sí, cancelar» y «No,
 * mantenerlo»), igual que se le pide confirmar los datos antes de pedir la moto
 * (un «el cliente quiere cancelar» o un «no cancelar» seguido no debe dejar el
 * pedido cancelado). Al confirmar corre `cancelConfirmed`. Sin decir cuál y con
 * varios abiertos, pasa a la central, que ve todos en el motivo. El borrador que
 * hubiera se conserva.
 */
async function cancelRequested(ctx: Context, quoted: Trip | null) {
  const { conversation, message } = ctx;
  if (quoted && (quoted.status === "delivered" || quoted.status === "cancelled")) {
    await say(conversation.id, message.phone, `El pedido ${quoted.code} ya estaba ${quoted.status === "delivered" ? "entregado" : "cancelado"} ✅`, {
      replyTo: quoted.sourceWaMessageId,
      tripId: quoted.id,
    });
    return;
  }
  const trips = quoted ? [quoted] : await openTrips(conversation.id);
  if (!trips.length) {
    await say(conversation.id, message.phone, "No tienes pedidos en curso para cancelar 🤔");
    return;
  }
  if (trips.length === 1) {
    const [trip] = trips;
    await say(conversation.id, message.phone, cancelAskText(trip.code, await tripPickedUp(trip.id)), {
      replyTo: trip.sourceWaMessageId,
      tripId: trip.id,
      buttons: [
        { id: `${CANCEL_CONFIRM_PREFIX}${trip.id}`, title: "Sí, cancelar" },
        { id: `${CANCEL_KEEP_PREFIX}${trip.id}`, title: "No, mantenerlo" },
      ],
    });
    return;
  }
  await escalateCancel(ctx, trips);
}

/** El chat pasa a la central con los pedidos que pidió cancelar en el motivo. */
async function escalateCancel(ctx: Context, trips: Trip[]) {
  const { conversation, message } = ctx;
  noteTrips(trips.map((t) => t.id));
  const codes = trips.map((t) => t.code);
  await updateConversation(conversation.id, { botPaused: true, escalationReason: cancelReason(codes), failedAttempts: 0 });
  await say(conversation.id, message.phone, cancelReceivedText(codes), trips.length === 1 ? { replyTo: trips[0].sourceWaMessageId, tripId: trips[0].id } : undefined);
}

/**
 * Confirmó la cancelación. Si la moto todavía no lo recogió, el bot lo cancela
 * (sin cobro, la regla de la agencia), le avisa a la moto que no vaya y se lo
 * confirma al restaurante. Si ya lo recogió, hay que coordinar la devolución y
 * el cobro: el chat pasa a la central.
 */
async function cancelConfirmed(ctx: Context, trip: Trip) {
  const cancelled = await cancelTrip(trip.id, { reason: CANCEL_REASONS[0], charge: false, onlyBeforePickup: true });
  if (cancelled) {
    await notifyCancelled(trip.id, cancelled.courierId);
    return;
  }
  await escalateCancel(ctx, [trip]);
}

/**
 * Respondió la pregunta de cancelar, con el botón (`cancelar:<viaje>` o
 * `mantener:<viaje>`) o escribiendo «sí» / «no». Si el pedido ya no está abierto
 * (se entregó o se canceló mientras tanto), se le dice cómo quedó.
 */
async function answerCancel(ctx: Context, trip: Trip | null, confirms: boolean) {
  const { conversation, message } = ctx;
  if (!trip || trip.conversationId !== conversation.id) {
    await say(conversation.id, message.phone, "No encuentro ese pedido 🤔 ¿Me dices el código?");
    return;
  }
  const options = { replyTo: trip.sourceWaMessageId, tripId: trip.id };
  if (trip.status === "delivered" || trip.status === "cancelled") {
    await say(conversation.id, message.phone, `El pedido ${trip.code} ya estaba ${trip.status === "delivered" ? "entregado" : "cancelado"} ✅`, options);
    return;
  }
  if (!confirms) {
    await say(conversation.id, message.phone, cancelKeptText(trip.code), options);
    return;
  }
  await cancelConfirmed(ctx, trip);
}

/** El pedido por el que el bot acaba de preguntar si cancelar, si esa pregunta
 *  fue lo último que dijo (para leer un «sí» o un «no» escrito). */
async function pendingCancelTrip(conversationId: number): Promise<Trip | null> {
  const [last] = await db
    .select({ text: schema.messages.text, tripId: schema.messages.tripId })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "bot")))
    .orderBy(desc(schema.messages.createdAt), desc(schema.messages.id))
    .limit(1);
  if (!last?.tripId || !last.text?.startsWith(CANCEL_ASK_PREFIX)) return null;
  return getTrip(last.tripId);
}

/** El último mensaje del bot en el chat fue este texto. */
async function lastBotSaid(conversationId: number, text: string) {
  const [last] = await db
    .select({ text: schema.messages.text })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "bot")))
    .orderBy(desc(schema.messages.createdAt), desc(schema.messages.id))
    .limit(1);
  return last?.text === text;
}

/** Lo último que dijo el bot fue un precio: «Ya no lo quiero» habla de esa cotización. */
async function lastBotQuoted(conversationId: number) {
  const [last] = await db
    .select({ text: schema.messages.text })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "bot")))
    .orderBy(desc(schema.messages.createdAt), desc(schema.messages.id))
    .limit(1);
  return !!last?.text && QUOTE_SAID.test(last.text);
}
const QUOTE_SAID = /Serían \$|Serían \d+ domicilios|el domicilio vale \$|Los domicilios quedan así/;

/** «Ya no lo quiero», «olvídalo»: habla de una sola cosa. «Ya no los quiero», «nada», «todo»: de todo. */
const DROPS_EVERYTHING = /\b(los|las|todo|todos|todas|nada|ninguno|ninguna|pedido|pedidos)\b/i;

/** Dice que la dirección de un pedido ya creado cambia: «cambia la dirección», «mejor a…», «me equivoqué». */
const ADDRESS_CHANGE = /\b(cambi\w*|corrig\w*|correg\w*|modific\w*|actualiz\w*|mejor|en vez|en lugar|equivoc\w*|error|otra direcci[oó]n|nueva direcci[oó]n|no es (?:la|el|a))\b/i;
const saysAddressChange = (text: string) => ADDRESS_CHANGE.test(text);

/** Lo que el bot no puede hacer solo: lo dice y pasa el chat a la central. */
async function cantDo(ctx: Context, reason: string) {
  await updateConversation(ctx.conversation.id, { botPaused: true, escalationReason: reason, draft: null, failedAttempts: 0 });
  await say(ctx.conversation.id, ctx.message.phone, CANT_DO_MESSAGE);
}

async function escalate(ctx: Context, reason: string) {
  await updateConversation(ctx.conversation.id, { botPaused: true, escalationReason: reason, draft: null, failedAttempts: 0 });
  await say(ctx.conversation.id, ctx.message.phone, ESCALATION_MESSAGE);
}

/** Un mensaje que no aportó nada suma un intento; al tope, pasa a un asesor.
 *  Devuelve `false` si ya escaló. */
async function countAttempt(ctx: Context, draft: OrderDraft, progressed: boolean, reason: string, corrected = false) {
  // Se le va a preguntar lo mismo, o pasa a la central. Corregir un dato no
  // suma datos, pero sí cambia lo que se le responde.
  if (!progressed && !corrected) await recordSignal("repeat_question");
  // Corregir un dato (el teléfono que se leyó mal de la foto) es avanzar: no acerca a la central.
  const attempts = progressed || corrected ? 0 : ctx.conversation.failedAttempts + 1;
  if (attempts >= MAX_CLARIFICATION_ATTEMPTS) {
    await escalate(ctx, reason);
    return false;
  }
  await save(ctx, draft, attempts);
  return true;
}

function formatPhone(phone: string) {
  if (isForeignPhone(phone)) return `+${phone.replace(/\D/g, "")}`; // completo: sin el indicativo no se puede llamar
  const d = phone.replace(/\D/g, "").slice(-10);
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : phone;
}

/**
 * Lo que el bot entendió de una entrega, para que el restaurante lo revise
 * antes de pedir la moto. Lo dudoso va con ❓.
 */
export function readBack(d: DeliveryDraft) {
  const doubt = (...keys: DoubtfulField[]) => (keys.some((k) => d.dudas?.includes(k)) ? " ❓" : "");
  const customer = [
    d.nombreCliente && `${d.nombreCliente}${doubt("nombreCliente")}`,
    d.telefonoCliente && `📞 ${formatPhone(d.telefonoCliente)}${doubt("telefonoCliente")}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const ready =
    d.listoEnMinutos == null ? null : `⏱️ ${d.listoEnMinutos === 0 ? "Ya está lista" : `Lista en ${d.listoEnMinutos} min`}${doubt("listoEnMinutos")}`;
  return [
    `📍 ${fullAddress(d)}${doubt("direccionEntrega", "detalleDireccion")}`,
    d.lugarEnMapa ? `🗺️ En el mapa: ${d.lugarEnMapa}` : null,
    customer ? `👤 ${customer}` : null,
    ready,
    d.notas ? `📝 Para el domiciliario: ${d.notas}${doubt("notas")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/** El resumen de todas las entregas, para revisar. */
export function readBackAll(deliveries: DeliveryDraft[], fromImage: boolean) {
  const intro = fromImage ? "Por favor confírmame los datos de la imagen:" : "Por favor confírmame los datos:";
  const body = deliveries.length === 1 ? readBack(deliveries[0]) : deliveries.map((d, i) => `*${i + 1}.* ${readBack(d)}`).join("\n\n");
  const legend = deliveries.some((d) => d.dudas?.length) ? "\n❓ = no estoy seguro de ese dato." : "";
  return `${intro}\n\n${body}${legend}`;
}

/**
 * El nombre y la dirección de un restaurante nuevo, a partir de lo que dijo
 * («Pizza Nona, Calle 10 # 5-20, San Fernando») y su nombre de WhatsApp. Si
 * lo primero que escribió es su nombre, se separa de la dirección; si no, el
 * nombre es el de WhatsApp (o, sin él, la primera parte de lo que escribió).
 */
export function splitPickup(said: string, profileName: string | null): { name: string; address: string } {
  const parts = said.split(",").map((p) => p.trim()).filter(Boolean);
  const first = parts[0] ?? said.trim();
  const looksLikeAddress = /\d|^(calle|cl|carrera|cra|kr|cr|avenida|av|diagonal|dg|transversal|tv)\b/i.test(first);
  const profile = profileName?.trim() || null;
  if (parts.length > 1 && !looksLikeAddress) return { name: profile ?? first, address: parts.slice(1).join(", ") };
  return { name: profile ?? first, address: said.trim() };
}

/** Sin ubicación no hay precio, y Google no respondió (o no está
 *  configurado): no es culpa del restaurante, lo resuelve una persona. */
const LOCATION_DOWN_MESSAGE = "No puedo ubicar direcciones en este momento. Ya le paso tu pedido a la central.";

/**
 * La primera entrega del mensaje que trae algo distinto de lo que ya se
 * sabía en la misma posición: es lo que cambiaría un pedido ya creado.
 */
function changedDelivery(fields: Interpretation, known: OrderDraft) {
  for (let i = 0; i < fields.entregas.length; i++) {
    const incoming = fields.entregas[i];
    const before = known.entregas[i] ?? emptyDelivery();
    // Las dudas del modelo no son un dato del pedido: no cuentan como cambio.
    const differs = (Object.keys(incoming) as (keyof typeof incoming)[]).some((k) => k !== "dudas" && incoming[k] != null && incoming[k] !== before[k]);
    if (differs) return { incoming, before };
  }
  return null;
}

/**
 * Lo que falta para pedir la moto, como una pregunta normal: «¿En cuánto
 * tiempo está listo el pedido?», «¿Me pasas el nombre y el teléfono del
 * cliente y en cuánto tiempo está listo?». Con varias entregas, una línea por
 * cada una que le falte algo. La torre y el apto se piden si es un conjunto
 * (`missingFields`). `again`: ya se le había pedido y su mensaje no lo trajo
 * («ahí están los datos»), así que se le dice qué no se encontró. `null` si no
 * falta nada.
 */
function dataRequest(quoted: DeliveryDraft[], config: BotConfig, restaurant: Restaurant | null, draft: OrderDraft, again = false) {
  const missingOrigin = !restaurant && !draft.origenRestaurante;
  const missing = quoted.map((d) => ({ d, keys: missingFields(d, config.requiredFields) as OrderFieldKey[] })).filter((m) => m.keys.length);
  if (!missingOrigin && !missing.length) return null;
  const origin = missingOrigin ? FIELD_PHRASE.origenRestaurante : null;

  if (missing.length <= 1) {
    const keys = missing[0]?.keys ?? [];
    const what = listEs([origin, keys.length ? missingPhrase(keys) : null].filter((x): x is string => !!x));
    const phone = missing[0]?.d.telefonoCliente;
    // Va antes del «No encuentro…»: el teléfono sí llegó, y repetirlo no le dice cómo arreglarlo.
    if (!origin && keys.length === 1 && keys[0] === "telefonoCliente" && phone) {
      const digits = phone.replace(/\D/g, "").length;
      const abroad = digits > 10 ? " Si es de otro país, escríbelo con el + y el indicativo." : "";
      return `El teléfono ${phone} tiene ${digits} dígitos 🤔 ¿Me lo pasas completo?${abroad}`;
    }
    if (again) return `No encuentro ${what} en lo que me enviaste. ¿Me ${keys.length + (origin ? 1 : 0) > 1 ? "los" : "lo"} dices?`;
    if (!origin && keys.length === 1 && keys[0] === "listoEnMinutos") return "¿En cuánto tiempo está listo el pedido?";
    return `Para pedir la moto, ¿me pasas ${what}?`;
  }
  const lines = missing.map((m) => `• ${deliveryLabel(m.d)}: ${missingPhrase(m.keys)}`);
  const head = again ? "Todavía me falta:" : `Para pedir ${quoted.length === 1 ? "la moto" : "las motos"} me falta:`;
  return [head, origin ? `• ${origin}` : null, ...lines].filter(Boolean).join("\n");
}

/** Se piden la torre y el apto: por qué, y cómo salir si no es un conjunto
 *  (13/12: «casa 13», «es una casa» no salían y la central creaba el pedido a mano). */
function unitHint(quoted: DeliveryDraft[], config: BotConfig): string | null {
  const pending = quoted.filter((d) => missingFields(d, config.requiredFields).includes("detalleDireccion"));
  if (!pending.length) return null;
  const named = pending.every((d) => d.esConjunto);
  return named
    ? "🏢 Para un conjunto o edificio necesito la torre y el apartamento (o el número de casa) para pedir la moto. Si no aplica, toca *No aplica* y sigo con el pedido."
    : "🏢 Esa dirección parece de un conjunto o edificio. Si lo es, necesito la torre y el apartamento (o el número de casa) para pedir la moto. Si no es un conjunto, toca *No aplica* y sigo con el pedido.";
}

/** El pedido completo tal como se le mostró para confirmar: si cambia algo,
 *  se le vuelve a mostrar antes de pedir la moto. */
function summaryOf(quoted: DeliveryDraft[]) {
  return `${readBackAll(quoted, false)}\n${quoted.map((d) => d.cotizacion?.precio).join(",")}`;
}

/** Lo que cuesta una entrega: la tabla por km desde la recogida más el ajuste
 *  de la zona de la entrega, o la regla de precio de ese restaurante a esa
 *  zona; `precio` null si la tabla por km está vacía. */
async function quoteDelivery(pickup: { lat: number; lng: number }, delivery: { lat: number; lng: number }, zones: ServiceZone[], restaurantId: number | null) {
  const quote = await quoteByDistance(pickup, delivery, { zones, restaurantId });
  const b = quote.breakdown;
  return {
    precio: quote.price,
    km: quote.km,
    fuente: quote.source,
    routable: quote.routable,
    desglose: b ? { tabla: b.table, ajuste: b.adjustment, zona: b.zone?.name ?? null, regla: b.rule ? { nombre: b.rule.name, precio: b.rule.price } : null } : null,
  };
}

/**
 * La respuesta con el precio. Mientras falten datos: el precio y el formato
 * con lo que falta, sin botón (confirmar sin los datos no pide ninguna moto).
 * Con el pedido completo: lo que se entendió, el precio y el botón para
 * confirmar; `summary` es lo que se le mostró (`summaryOf`). `withPrice`
 * false: ya se le dio ese precio, así que solo se pide lo que falta.
 */
/**
 * En cuánto llegaría el domiciliario (#160), simulando el pedido en el engine
 * sin asignarlo. Con varias entregas, la recogida es la misma: se mide con la
 * primera. Nulo si no se puede calcular: al confirmar va el tiempo de siempre.
 */
async function pickupTiming(restaurant: Restaurant | null, pickup: { lat: number; lng: number }, quoted: DeliveryDraft[], now: Date) {
  const first = quoted[0];
  const readyAt = readyAtOf(first, now.getTime()) ?? now;
  const simulated = await simulatePickup({ restaurantId: restaurant?.id ?? null, pickup, delivery: first.ubicacionEntrega ?? null, readyAt }, now);
  if (!simulated) return null;
  const readyInMin = (readyAt.getTime() - now.getTime()) / 60_000;
  return { arrivalMin: simulated.arrivalMin, readyInMin, promise: pickupPromise({ arrivalMin: simulated.arrivalMin, free: simulated.free, readyInMin }) };
}

/** Ninguna moto llega en 40 min (#160): el pedido no se recibe. El borrador
 *  se queda, sin resumen y marcado: el tick se lo ofrece apenas alcance una
 *  moto (`offerFreedCapacity`), o lo cotiza otra vez si vuelve a escribir. */
async function rejectForDemand(ctx: Context, draft: OrderDraft, restaurant: Restaurant | null, arrivalMin: number, retryMin: number) {
  draft.resumenMostrado = null;
  draft.tiempoMostrado = null;
  draft.rechazoDemanda = ctx.message.timestamp.toISOString();
  await save(ctx, draft);
  await recordDemandRejection({ conversationId: ctx.conversation.id, restaurantId: restaurant?.id ?? null, arrivalMin, retryMin });
  await say(ctx.conversation.id, ctx.message.phone, FULL_TEXT, { replyTo: originQuote(ctx, draft) });
}

/** Cuánto se le sigue buscando moto a un pedido que no se recibió por demanda. */
export const FREED_OFFER_WINDOW_MS = 30 * 60_000;

/**
 * El restaurante dejó el resumen a la vista y no lo confirmó: pasados
 * `SUMMARY_REMINDER_MS`, un recordatorio con el botón de confirmar, una sola vez por resumen
 * (Corner, 18/12: dos pedidos quedaron sin confirmar y se perdieron). Si en vez de confirmar
 * manda otro pedido, el anterior se descarta y se le dice (`respond`). Cada aviso se reclama con
 * un UPDATE condicional sobre el mismo borrador. Devuelve los chats a los que se les escribió.
 */
export async function remindUnconfirmed(now = new Date()): Promise<number[]> {
  if ((await getBusinessState()).paused) return [];
  const rows = await db
    .select()
    .from(schema.conversations)
    .where(
      and(
        eq(schema.conversations.botPaused, false),
        sql`${schema.conversations.draft}->>'etapa' = 'cotizado'`,
        isNotNull(sql`${schema.conversations.draft}->>'resumenMostrado'`),
        sql`${schema.conversations.draft}->>'recordatorioConfirmar' is null`,
        sql`${schema.conversations.draft}->>'actualizadoEn' is not null`,
        sql`(${schema.conversations.draft}->>'actualizadoEn')::timestamptz < ${new Date(now.getTime() - SUMMARY_REMINDER_MS)}`,
        // Pasada la media hora ya no tiene sentido: el borrador vence a la hora.
        sql`(${schema.conversations.draft}->>'actualizadoEn')::timestamptz > ${new Date(now.getTime() - 30 * 60_000)}`,
      ),
    );
  const told: number[] = [];
  for (const conversation of rows) {
    const draft = conversation.draft as OrderDraft;
    if (draft.consultaAsesor || draft.preguntaIdentidad || draft.rechazoDemanda || draft.actualizacionPendiente) continue;
    const quoted = draft.entregas.filter((d) => d.cotizacion);
    if (!quoted.length) continue;
    const [claimed] = await db
      .update(schema.conversations)
      .set({ draft: { ...draft, recordatorioConfirmar: now.toISOString() } })
      .where(
        and(
          eq(schema.conversations.id, conversation.id),
          eq(schema.conversations.botPaused, false),
          sql`${schema.conversations.draft}->>'recordatorioConfirmar' is null`,
          sql`${schema.conversations.draft}->>'actualizadoEn' = ${draft.actualizadoEn}`,
        ),
      )
      .returning({ id: schema.conversations.id });
    if (!claimed) continue;
    const several = quoted.length > 1;
    const what = several ? `los ${quoted.length} pedidos` : `el pedido a ${deliveryLabel(quoted[0])}`;
    await say(conversation.id, conversation.phone, `⏳ Te falta confirmar ${what}. Toca el botón para pedir la moto; si ya no va, no pasa nada: no lo pido.`, {
      replyTo: draft.mensajeOrigen ?? null,
      buttons: [{ id: CONFIRM_BUTTON_ID, title: several ? `Confirmar los ${quoted.length}` : "Confirmar servicio" }],
    });
    told.push(conversation.id);
  }
  return told;
}

/**
 * Lo corre el tick cada minuto: a los pedidos que no se recibieron por falta
 * de motos (`rechazoDemanda`), del más viejo al más nuevo, se les calcula otra
 * vez el tiempo. Al primero que ya alcanza una moto se le ofrece con el
 * resumen y el botón de confirmar; uno por vuelta, para no ofrecerle la misma
 * moto a varios (al confirmar se calcula otra vez, igual que siempre). Pasada
 * la ventana sin moto, se le dice una vez que siga escribiendo si lo necesita.
 * Cada aviso se reclama con un UPDATE condicional. Devuelve los chats a los
 * que se les escribió.
 */
export async function offerFreedCapacity(now = new Date()): Promise<number[]> {
  if ((await getBusinessState()).paused) return [];
  const rows = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.botPaused, false), isNotNull(sql`${schema.conversations.draft}->>'rechazoDemanda'`)));
  const waiting = rows
    .map((c) => ({ conversation: c, draft: c.draft as OrderDraft, at: Date.parse((c.draft as OrderDraft).rechazoDemanda ?? "") }))
    .filter((r) => Number.isFinite(r.at) && !r.draft.resumenMostrado)
    .sort((a, b) => a.at - b.at);

  /** Deja el borrador como `next` solo si nadie lo tocó desde que se leyó. */
  const claim = async (id: number, from: OrderDraft, next: OrderDraft) => {
    const [row] = await db
      .update(schema.conversations)
      .set({ draft: next })
      .where(and(eq(schema.conversations.id, id), eq(schema.conversations.botPaused, false), sql`${schema.conversations.draft}->>'rechazoDemanda' = ${from.rechazoDemanda}`))
      .returning({ id: schema.conversations.id });
    return !!row;
  };

  const told: number[] = [];
  let offered = false;
  for (const { conversation, draft, at } of waiting) {
    const quoted = draft.entregas.filter((d) => d.cotizacion);
    if (now.getTime() - at > FREED_OFFER_WINDOW_MS || !quoted.length) {
      if (!(await claim(conversation.id, draft, { ...draft, rechazoDemanda: null }))) continue;
      if (quoted.length) {
        await say(conversation.id, conversation.phone, freedExpiredText(deliveryLabel(quoted[0])), { replyTo: draft.mensajeOrigen ?? null });
        told.push(conversation.id);
      }
      continue;
    }
    if (offered) continue;
    const restaurant = await findRestaurantByPhone(conversation.phone);
    const pickup = restaurant?.knownPickupLocation ?? draft.ubicacionRecogida ?? null;
    if (!pickup) continue;
    const config = await getBotConfig();
    const timing = await pickupTiming(restaurant, pickup, quoted, now);
    if (!timing || timing.promise.kind === "full") continue;
    const shownAt = new Date(now.getTime() + timing.promise.minutes * 60_000);
    const pickupLine = promiseText(timing.promise, { at: shownAt, readyInMin: timing.readyInMin });
    const reply = quoteMessage(draft, { config, restaurant, intro: FREED_OFFER_INTRO, pickupLine });
    if (!reply.summary) continue;
    const next: OrderDraft = {
      ...draft,
      rechazoDemanda: null,
      etapa: "cotizado",
      resumenMostrado: reply.summary,
      tiempoMostrado: timing.promise,
      horaMostrada: shownAt.toISOString(),
      actualizadoEn: now.toISOString(),
    };
    if (!(await claim(conversation.id, draft, next))) continue;
    offered = true;
    await say(conversation.id, conversation.phone, reply.text, { replyTo: draft.mensajeOrigen ?? null, buttons: reply.buttons });
    told.push(conversation.id);
  }
  return told;
}

export function quoteMessage(
  draft: OrderDraft,
  opts: {
    config: BotConfig;
    restaurant: Restaurant | null;
    fromImage?: boolean;
    coverageNote?: string;
    intro?: string;
    withPrice?: boolean;
    again?: boolean;
    /** En cuánto llega el domiciliario (#160): va con el resumen, antes de confirmar. */
    pickupLine?: string;
  },
): { text: string; buttons?: { id: string; title: string }[]; summary?: string } {
  const quoted = draft.entregas.filter((d) => d.cotizacion);
  const total = quoted.reduce((sum, d) => sum + d.cotizacion!.precio, 0);
  const list = quoted.map((d) => `• ${deliveryLabel(d)}: ${cop(d.cotizacion!.precio)}`).join("\n");
  const join = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join("\n\n");
  const several = quoted.length > 1;

  const request = dataRequest(quoted, opts.config, opts.restaurant, draft, opts.again);
  if (request) {
    // De una foto, primero lo que se leyó: que el restaurante vea que se entendió.
    const read = opts.fromImage && opts.withPrice !== false ? readBackAll(quoted, true) : null;
    const price = several
      ? `${draft.soloPrecio ? "Los domicilios quedan así" : `Serían ${quoted.length} domicilios`} 🛵\n${list}\nTotal: ${cop(total)}`
      : draft.soloPrecio
        ? `Hasta ${deliveryLabel(quoted[0])} el domicilio vale ${cop(total)} 🛵`
        : `Serían ${cop(total)} hasta ${deliveryLabel(quoted[0])} 🛵`;
    // Para otro día no se piden los datos de la moto: lo programa la central si lo pide.
    const scheduled = draft.otroDia && draft.soloPrecio ? OTHER_DAY_QUOTE_NOTE : null;
    const hint = scheduled ? null : unitHint(quoted, opts.config);
    return {
      text: join([opts.intro, read, opts.withPrice === false ? null : price, scheduled ?? request, hint, opts.coverageNote]),
      ...(hint ? { buttons: [{ id: NOT_A_UNIT_BUTTON_ID, title: "No aplica" }] } : {}),
    };
  }

  const price = several ? `Serían ${quoted.length} domicilios 🛵\n${list}\nTotal: ${cop(total)}` : `Serían ${cop(total)} 🛵`;
  // Sin «¿Confirmo el servicio?»: el botón ya lo pregunta.
  return {
    text: join([opts.intro, readBackAll(quoted, !!opts.fromImage), [price, opts.pickupLine, "Si algo no es, escríbeme el dato correcto."].filter(Boolean).join("\n"), opts.coverageNote]),
    buttons: [{ id: CONFIRM_BUTTON_ID, title: several ? `Confirmar los ${quoted.length}` : "Confirmar servicio" }],
    summary: summaryOf(quoted),
  };
}

/** Empieza así el motivo de una conversación pausada porque el bot le
 *  preguntó una dirección a la central: el portal la reconoce por esto. */
export const ADVISOR_QUERY_REASON = "Consulta de dirección:";

/**
 * El mapa no ubicó una o más direcciones, no respondió, o no pudo medir el
 * domicilio por calle: en vez de insistirle al restaurante, el bot le pregunta
 * a la central si la dirección es válida y cuánto vale. El borrador se
 * conserva; mientras el asesor responde en el portal, el bot no contesta en
 * ese chat. La respuesta la aplica `advisor.ts`.
 */
type AdvisorWhy = "down" | "not_found" | "no_route" | "far";

async function askAdvisor(ctx: Context, draft: OrderDraft, pending: DeliveryDraft[], why: AdvisorWhy) {
  const list = pending.map((d) => `«${fullAddress(d)}»`).join(" y ");
  const reason =
    why === "down" ? "el mapa no respondió" : why === "no_route" ? "no puedo medirla por calle" : why === "far" ? "el mapa la ubicó lejos de donde caen las direcciones parecidas" : "no la encuentro en el mapa";
  const escalationReason = `${ADVISOR_QUERY_REASON} ${reason}. ¿Es válida ${list} y cuánto vale el domicilio?`;
  draft.consultaAsesor = { entregas: pending.map((d) => draft.entregas.indexOf(d)), desde: new Date().toISOString(), razon: escalationReason };
  await updateConversation(ctx.conversation.id, { botPaused: true, escalationReason, draft, failedAttempts: 0 });
  const text =
    why === "down"
      ? `No puedo ubicar direcciones en este momento. Ya le pregunto a la central cuánto vale el domicilio a ${list}. Te aviso en un momento.`
      : why === "far"
        ? `Voy a confirmar con la central dónde queda ${list} 🗺️ y cuánto vale el domicilio. Te aviso en un momento.`
        : why === "no_route"
        ? `No puedo medir el domicilio a ${list} por calle. Ya le pregunto a la central cuánto vale. Te aviso en un momento.`
        : `No logro ubicar ${list} en el mapa 🗺️ Ya le pregunto a la central si la dirección está bien y cuánto vale el domicilio. Te aviso en un momento`;
  await say(ctx.conversation.id, ctx.message.phone, text, { replyTo: originQuote(ctx, draft) });
}

type NearEdge = { delivery: DeliveryDraft; zone: string; meters: number; precio: number; km: number; fuente: RoadSource; desglose: FareSplit | null };

/**
 * Entregas fuera de las zonas de servicio pero cerca del borde (docs/
 * DIRECCIONES-Y-ZONAS.md, «Zonas de servicio en el bot»): el bot no decide
 * solo, le pregunta a la central si se hacen. Como en la consulta de
 * dirección, el borrador se conserva y el bot no contesta en ese chat hasta
 * que la central responde en el portal (`advisor.ts`). `note`: lo que se le
 * diga antes al restaurante (las entregas sin servicio).
 */
async function askCoverage(ctx: Context, draft: OrderDraft, near: NearEdge[], note: string) {
  const escalationReason = coverageQueryReason(near.map((n) => ({ address: fullAddress(n.delivery), zone: n.zone, meters: n.meters })));
  draft.consultaAsesor = {
    entregas: near.map((n) => draft.entregas.indexOf(n.delivery)),
    desde: new Date().toISOString(),
    motivo: "cobertura",
    cobertura: near.map((n) => ({ indice: draft.entregas.indexOf(n.delivery), zona: n.zone, metros: n.meters, precio: n.precio, km: n.km, fuente: n.fuente, desglose: n.desglose })),
    razon: escalationReason,
  };
  await updateConversation(ctx.conversation.id, { botPaused: true, escalationReason, draft, failedAttempts: 0 });
  const text = [note, nearEdgeText(near.map((n) => deliveryLabel(n.delivery)))].filter(Boolean).join("\n\n");
  await say(ctx.conversation.id, ctx.message.phone, text, { replyTo: originQuote(ctx, draft) });
}

/** Dos pines a menos de esto son el mismo sitio (el celular no manda dos veces exactamente igual). */
const SAME_PIN_KM = 0.005;

/**
 * ¿El pin ya es una entrega del borrador? El restaurante lo manda repetido
 * (29/12: tres veces seguidas, y salieron tres entregas «la ubicación que
 * enviaste»). Solo cuenta si esa entrega no tiene aún datos del cliente: con
 * nombre o teléfono ya es un pedido, y otro pin al mismo sitio puede ser otro.
 */
function alreadyPinned(draft: OrderDraft, pin: Pick<TurnPin, "lat" | "lng">) {
  return draft.entregas.some(
    (d) => d.ubicadaConPin && !!d.ubicacionEntrega && !d.nombreCliente && !d.telefonoCliente && d.listoEnMinutos == null && haversineKm(d.ubicacionEntrega, pin) < SAME_PIN_KM,
  );
}

/**
 * El pin de WhatsApp: coordenadas exactas, sin pagar geocodificación. Va a la
 * última entrega si todavía no está ubicada; si no, es una nueva. Después de
 * solo preguntar un precio, un pin suelto es un pedido aparte.
 *
 * `retry`: es el primer pin de este turno. Si la última entrega es otro pin,
 * de un mensaje anterior y todavía sin datos del cliente, el restaurante lo está
 * corrigiendo («ese no, este»): lo reemplaza en vez de sumar otro domicilio
 * (pruebas del 2/12: dos pines seguidos daban «Serían 2 domicilios»).
 */
function applyPin(draft: OrderDraft, pin: Pick<TurnPin, "lat" | "lng" | "label">, { retry = false } = {}): OrderDraft {
  const next: OrderDraft = draft.soloPrecio ? { ...draft, etapa: "recibiendo", entregas: [], mensajeOrigen: null, soloPrecio: false, claveMedicion: newOrderKey() } : draft;
  if (alreadyPinned(next, pin)) return next;
  const last = next.entregas[next.entregas.length - 1];
  const barePin = !!last?.ubicacionEntrega && last.direccionEntrega === PIN_ADDRESS && !last.nombreCliente && !last.telefonoCliente && last.listoEnMinutos == null;
  const target = last && (!last.ubicacionEntrega || (retry && barePin)) ? last : emptyDelivery();
  if (target !== last) next.entregas.push(target);
  const address = pin.label ?? target.direccionEntrega ?? pinAddress(pin);
  Object.assign(target, { direccionEntrega: address, direccionUbicada: address, ubicacionEntrega: { lat: pin.lat, lng: pin.lng }, cotizacion: null, lugarEnMapa: null, ubicadaPorNombre: false, ubicadaConPin: true });
  return next;
}

/**
 * Un pin que llegó después de algún texto: el modelo lo leyó en su lugar
 * (`pinLine`) y la entrega de la que hablaba quedó con su dirección. Aquí
 * recibe las coordenadas. Si el modelo no la usó, va a la última entrega sin
 * ubicar, con la dirección que ya tenía escrita.
 */
function placePin(draft: OrderDraft, pin: Pick<TurnPin, "lat" | "lng" | "label">) {
  if (alreadyPinned(draft, pin)) return;
  const address = normalizeName(pinAddress(pin));
  const unplaced = draft.entregas.filter((d) => !d.ubicacionEntrega);
  const target =
    unplaced.find((d) => d.direccionEntrega && (normalizeName(d.direccionEntrega).includes(address) || address.includes(normalizeName(d.direccionEntrega)))) ??
    unplaced[unplaced.length - 1];
  if (!target) {
    draft.entregas.push(emptyDelivery());
    return placePin(draft, pin);
  }
  target.direccionEntrega ??= pinAddress(pin);
  Object.assign(target, { direccionUbicada: target.direccionEntrega, ubicacionEntrega: { lat: pin.lat, lng: pin.lng }, cotizacion: null, lugarEnMapa: null, ubicadaPorNombre: false, ubicadaConPin: true });
}

/** El restaurante dice quién es a propósito («soy de…», «habla…», «pedido de…»). */
const IDENTIFIES = /\b(soy|somos|habla|hablas con|te escribo|le escribo|les escribo|te escribe|de parte de|pedido de|del restaurante)\b/i;

/** «La 1» / «La 2» del ticket con dos direcciones: la entrega queda con la
 *  elegida (y su torre y apto aparte) y sin la otra. */
function chooseAddress(draft: OrderDraft, buttonId: string) {
  const [index, choice] = buttonId.slice(ALT_ADDRESS_PREFIX.length).split(":").map(Number);
  const d = draft.entregas[index];
  if (!d?.direccionAlterna) return;
  if (choice === 2) {
    const door = separateDoor({ direccionEntrega: d.direccionAlterna, detalleDireccion: null, esConjunto: d.esConjunto });
    Object.assign(d, { direccionEntrega: door.direccionEntrega, detalleDireccion: door.detalleDireccion, esConjunto: door.esConjunto });
  }
  Object.assign(d, { direccionAlterna: null, direccionUbicada: null, ubicacionEntrega: null, cotizacion: null, validadaPorAsesor: false, lugarEnMapa: null, ubicadaPorNombre: false });
  d.dudas = d.dudas?.filter((k) => k !== "direccionEntrega" && k !== "detalleDireccion") ?? null;
  if (!d.dudas?.length) d.dudas = null;
}

/** Lo último que nuestro lado (el bot o la central) le escribió a este chat. */
async function lastOutgoingAt(conversationId: number): Promise<Date | null> {
  const [row] = await db
    .select({ at: schema.messages.createdAt })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), inArray(schema.messages.role, ["bot", "agent"])))
    .orderBy(desc(schema.messages.createdAt))
    .limit(1);
  return row?.at ?? null;
}

/**
 * Un turno del restaurante. Si es la primera respuesta del día (hora de Cali),
 * el primer mensaje que se le envíe lleva el saludo encima (bot/greeting.ts).
 */
export async function handleRestaurant(ctx: Context) {
  const { message, conversation } = ctx;
  // Todo lo que cueste este turno se mide junto (docs/METRICAS-Y-COSTOS.md).
  return meterTurn({ conversationId: conversation.id, startedAt: message.timestamp, inbound: message.turnMessageIds ?? [message.waMessageId] }, () => greetAndRespond(ctx));
}

async function greetAndRespond(ctx: Context) {
  const now = ctx.message.timestamp;
  const last = await lastOutgoingAt(ctx.conversation.id);
  // La bienvenida, solo la primera vez que este número le escribe al bot.
  const greeting = firstOfDay(last, now) ? dayGreeting(now, { firstEver: !last }) : null;
  return inGreetingTurn(ctx.conversation.id, greeting, () => respond(ctx));
}

async function respond(ctx: Context) {
  const { message } = ctx;
  const rawKnown = normalizeDraft(ctx.conversation.draft);
  // Un borrador viejo, o un resumen que nadie confirmó y ahora llega otra foto de pedido, no se junta con lo nuevo.
  const abandoned =
    !isStaleDraft(rawKnown, message.timestamp) &&
    message.kind === "text" &&
    (!!message.images?.length || looksLikeNewOrderText(message.text, rawKnown)) &&
    isAbandonedSummary(rawKnown, message.timestamp);
  const stale = isStaleDraft(rawKnown, message.timestamp) || abandoned;
  const conversation = stale ? { ...ctx.conversation, draft: null, failedAttempts: 0 } : ctx.conversation;
  if (stale) ctx = { ...ctx, conversation };
  let { restaurant } = ctx;
  const config = await getBotConfig();
  // Se mide con la hora en que el restaurante envió el mensaje.
  const now = message.timestamp;
  const hours = await getServiceHours(now);
  const open = isOpen(now, hoursFor(restaurant, hours));

  let known = stale ? emptyDraft() : rawKnown;
  if (abandoned) {
    const left = rawKnown.entregas.find((d) => d.direccionEntrega);
    await say(
      conversation.id,
      message.phone,
      `El pedido${left ? ` a ${deliveryLabel(left)}` : " anterior"} no se confirmó, así que no lo pedí. Si todavía va, mándamelo de nuevo. Sigo con este 👇`,
    );
  }
  if (restaurant) known.origenRestaurante = restaurant.name;
  let draft: OrderDraft = structuredClone(known);
  // Desde su primer mensaje, lo que cueste este pedido va con esta clave.
  draft.claveMedicion ??= newOrderKey();
  let confirms = false;
  let corrected = false;
  let fromImage = false;
  let doorAnswered = false;
  let saidName: string | null = null;
  let query: "estado" | "cobertura" | null = null;
  let intent: "cotizar" | "pedir" | null = null;
  /** Direcciones que la central no encontró y se dejaron por fuera al llegar otro pedido. */
  let leftOut: string[] = [];
  let droppedOrders: string[] = [];
  /** El mensaje de un pedido para otro día: se cotiza y se guarda para pasarlo a la central si lo pide. */
  let scheduled: string | null = null;
  /** Se le dijo que el de otro día queda aparte; va al comienzo de la respuesta. */
  let parkedNote: string | null = null;

  // Lo que trae el turno: el texto (con sus fotos), los pines y los botones
  // que mandó seguido (`bot/turns.ts`). Un mensaje suelto es un turno de uno.
  const text = message.kind === "text" ? message.text : "";
  const imageIds = message.kind === "text" ? (message.images ?? []) : [];
  const pins: TurnPin[] =
    message.kind === "location"
      ? [{ lat: message.lat, lng: message.lng, label: message.label, beforeText: true }]
      : message.kind === "text"
        ? (message.pins ?? [])
        : [];
  const buttons = message.kind === "button" ? [message.buttonId] : message.kind === "text" ? (message.buttons ?? []).map((b) => b.buttonId) : [];
  const reads = !!text.trim() || imageIds.length > 0;
  const pressedConfirm = buttons.includes(CONFIRM_BUTTON_ID);

  // Se le preguntó si es el restaurante de este número (ya no se pregunta desde
  // el 13/12; queda para los chats que tenían la pregunta abierta). Solo un
  // «no» lo pasa a la central; cualquier otra respuesta sigue con el pedido.
  const answersIdentity = !!known.preguntaIdentidad;
  if (answersIdentity) {
    draft.preguntaIdentidad = false;
    if (buttons.includes(IDENTITY_NO_BUTTON_ID) || /^\s*no\b/i.test(text)) {
      // Fuera de horario no pasa a la central: el pedido igual no se recibe.
      if (!open) {
        await closedForOrders(ctx, hours, now);
        return;
      }
      await escalateIdentity(ctx, draft, `Escribe desde el número de ${restaurant?.name ?? "un restaurante registrado"}, pero dice que no es ese restaurante.`);
      return;
    }
  }

  // 1. Lo que trae el mensaje.
  const pick = buttons.find((id) => id.startsWith(PICK_TRIP_PREFIX));
  if (pick) {
    await pickTrip({ conversation, phone: message.phone }, pick, known);
    return;
  }
  // Eligió por cuál pedido preguntaba (#40): el estado de ese.
  const asked = buttons.find((id) => id.startsWith(STATUS_TRIP_PREFIX));
  if (asked) {
    const trip = await getTrip(Number(asked.slice(STATUS_TRIP_PREFIX.length)));
    if (trip && trip.conversationId === conversation.id) await answerStatus(conversation, message.phone, trip);
    else await say(conversation.id, message.phone, "No encuentro ese pedido 🤔 ¿Me dices el código?");
    return;
  }

  // Respondió «¿Confirmas que quieres cancelar el J-02?»: con el botón, o
  // escribiendo «sí» / «no» si esa pregunta fue lo último que dijo el bot.
  const cancelButton = buttons.find((id) => id.startsWith(CANCEL_CONFIRM_PREFIX) || id.startsWith(CANCEL_KEEP_PREFIX));
  if (cancelButton) {
    const confirmsIt = cancelButton.startsWith(CANCEL_CONFIRM_PREFIX);
    const trip = await getTrip(Number(cancelButton.slice((confirmsIt ? CANCEL_CONFIRM_PREFIX : CANCEL_KEEP_PREFIX).length)));
    await answerCancel(ctx, trip, confirmsIt);
    return;
  }
  if (!!text.trim() && !imageIds.length && !pins.length && !buttons.length && (confirmsCancel(text) || keepsOrder(text))) {
    const pending = await pendingCancelTrip(conversation.id);
    if (pending) {
      await answerCancel(ctx, pending, confirmsCancel(text));
      return;
    }
  }

  // Un saludo suelto («hola», «buenas tardes»): no pide nada, así que no pasa
  // por el modelo, no suma intentos y no va a la central (#121).
  const onlyText = !!text.trim() && !imageIds.length && !pins.length && !buttons.length;
  // La respuesta automática de su WhatsApp Business: contestarle arma un ida y
  // vuelta de respuestas automáticas. Va antes del saludo: empieza con «¡Hola!».
  if (onlyText && looksLikeAutoReply(text)) {
    detachTurn();
    return;
  }
  // Pide el número del domiciliario: no se da. Pasa a la central, que le lleva
  // el recado; lo que esté armando se guarda para seguir después.
  if (onlyText && asksCourierPhone(text)) {
    await updateConversation(conversation.id, { botPaused: true, escalationReason: courierPhoneReason(text), draft, failedAttempts: 0 });
    await say(conversation.id, message.phone, COURIER_PHONE_TEXT);
    return;
  }
  // Un recado para el domiciliario («avísale que arrime», «que venga a pagar»): el bot no puede
  // llevarlo. A la central, aunque el pedido ya esté entregado.
  if (onlyText && asksCourierMessage(text) && !(saysReadyNow(text) && !known.entregas.some((d) => d.direccionEntrega) && (await openTrips(conversation.id)).length)) {
    await updateConversation(conversation.id, { botPaused: true, escalationReason: courierMessageReason(text), draft, failedAttempts: 0 });
    await say(conversation.id, message.phone, COURIER_MESSAGE_TEXT);
    return;
  }
  // «Ya te confirmo», «dame un momento» con un pedido a medias: se acusa recibo y se espera; no escala ni insiste.
  if (onlyText && known.entregas.length > 0 && saysWaitAMoment(text)) {
    await say(conversation.id, message.phone, WAIT_A_MOMENT_TEXT);
    return;
  }
  // Pide ayuda o un asesor: a la central, con lo que armaba guardado. Nunca
  // llega al modelo, que lo tomaba por el nombre del cliente (Corner, 18/12).
  if (onlyText && asksForHelp(text)) {
    await updateConversation(conversation.id, { botPaused: true, escalationReason: helpRequestReason(text), draft, failedAttempts: 0 });
    await say(conversation.id, message.phone, HELP_REQUEST_TEXT);
    return;
  }
  if (onlyText && isBareGreeting(text)) {
    // Fuera de horario, salvo con pedidos en la calle: a esos se les sigue atendiendo.
    if (!open && !(await openTrips(conversation.id)).length) {
      await closedForOrders(ctx, hours, now);
      return;
    }
    const midOrder = known.entregas.some((d) => d.direccionEntrega);
    const greeted = greetingPending(conversation.id);
    await say(conversation.id, message.phone, midOrder ? stillOnOrderText(now, conversation.id, { greeted }) : helpText(now, conversation.id, { greeted }));
    return;
  }

  // «¿Cómo hago un pedido?»: qué datos mandar, en viñetas, y que para solo
  // cotizar basta la dirección. Sin el modelo.
  if (onlyText && !/\d/.test(text) && asksHowItWorks(text)) {
    await say(conversation.id, message.phone, howToText(config, restaurant));
    return;
  }

  // «Gracias», «muchas gracias», «ok 👍»: no pide nada. No se responde (cada
  // mensaje cuesta y no aporta) ni pasa por el modelo. Con un pedido a medio
  // armar, solo un agradecimiento puro: «dale» u «ok» pueden ser confirmar, y
  // eso lo lee el modelo. Si se le preguntó quién es, se le escucha.
  if (onlyText && !known.preguntaIdentidad && isBareThanks(text, { strict: known.entregas.length > 0 })) {
    detachTurn();
    return;
  }

  // «El cliente ya contestó», «ya baja»: se le pasa a la moto que lo espera y
  // la espera vuelve a contar. Sin el modelo, y también pasada la hora de
  // cierre: el pedido ya está en la calle.
  if (onlyText && customerComing(text)) {
    const quoted = (message.replyTo ? await tripFromQuote(conversation.id, message.replyTo) : null) ?? (await tripFromCodeInText(conversation.id, text));
    if (await routeCustomerComing({ conversation, phone: message.phone }, text, quoted, known, now)) return;
  }

  // «Ya está listo», «K-16 listo para recoger» con el pedido ya creado y nada a
  // medio armar: es la comida lista de ese pedido, no una consulta ni un pedido nuevo.
  if (onlyText && !known.entregas.some((d) => d.direccionEntrega) && saysReadyNow(text)) {
    const quoted = (message.replyTo ? await tripFromQuote(conversation.id, message.replyTo) : null) ?? (await tripFromCodeInText(conversation.id, text));
    if (await routeReadyNow({ conversation, phone: message.phone }, text, quoted, known, message.timestamp)) return;
  }

  // «¿Quién eres?», «¿eres un bot?»: se presenta, solo si lo preguntan. Si el
  // mensaje además trae un pedido, el pedido sigue normal después.
  if (text.trim() && asksWhoIAm(text)) {
    const only = onlyText && onlyAsksWhoIAm(text);
    await say(conversation.id, message.phone, only ? `${IDENTITY_TEXT} ${IDENTITY_QUESTION}` : IDENTITY_TEXT);
    if (only) return;
  }
  // Eligió una de las dos direcciones del ticket: se sigue con esa. Con el
  // botón, o escrito («la segunda», «la de Las Palmas»).
  const waiting = draft.entregas.findIndex((d) => d.direccionAlterna);
  const written = waiting !== -1 && !imageIds.length ? pickAlternative(text, draft.entregas[waiting]) : null;
  const altPick = buttons.find((id) => id.startsWith(ALT_ADDRESS_PREFIX)) ?? (written ? `${ALT_ADDRESS_PREFIX}${waiting}:${written}` : undefined);
  if (altPick) chooseAddress(draft, altPick);
  // Tocó «No aplica»: ninguna de las que esperaban la torre y el apto es un conjunto.
  const pressedNotAUnit = buttons.includes(NOT_A_UNIT_BUTTON_ID);
  if (pressedNotAUnit) {
    for (const d of draft.entregas.filter((e) => missingFields(e, []).includes("detalleDireccion"))) Object.assign(d, { noEsUnidad: true, pideUnidad: null, esConjunto: false });
  }

  // Citó («señaló») el mensaje de un pedido de arriba: «este confirmado en 10», «este
  // ya está listo», el botón de un resumen viejo. Si es el pedido que arma ahora, sigue
  // normal. Si es otro que cotizó antes, se retoma ese con lo que dice ahora, desde su
  // mensaje, sin cotizar de nuevo ni pedirle lo que ya mandó; lo que armaba se suelta
  // (cotizar solo cotiza: el bot no guarda cotizaciones). Si el mensaje citado no es un
  // pedido, o trae su propia dirección, es un mensaje cualquiera.
  let resume: { text: string; id: string } | null = null;
  /** La entrega que señaló, de varias armadas juntas («solo este»). */
  let liveCited: number | null = null;
  /** El pedido con resumen a la vista que se soltó al retomar otro: se le dice. */
  let leftBehind: string | null = null;
  if (message.replyTo && !imageIds.length && !pins.length && (text.trim() || pressedConfirm)) {
    const citedTrip = await tripFromQuote(conversation.id, message.replyTo);
    const cited = citedTrip ? null : await quotedOwnOrder(conversation.id, message.replyTo, now, { throughBot: true });
    if (cited && "text" in cited && carriesAddress(cited.text)) {
      if (isLiveCitation(draft, cited)) {
        liveCited = draft.entregas.length > 1 ? citedDeliveryIndex(draft, cited) : null;
      } else if (!carriesAddress(text) && !parseDebtClaim(text)) {
        // «Ese ya no» señalando uno que no está abierto: no hay nada que soltar, y lo que
        // arma ahora se queda como está.
        if (looksLikeDropDraft(text) || looksLikeCancelRequest(text) || dropLastOf(text, [0, 0]).length) {
          await say(conversation.id, message.phone, NOTHING_TO_DROP_TEXT);
          return;
        }
        resume = { text: cited.text, id: cited.id };
        const base = emptyDraft();
        Object.assign(base, {
          origenRestaurante: draft.origenRestaurante,
          ubicacionRecogida: draft.ubicacionRecogida ?? null,
          recogidaUbicada: draft.recogidaUbicada ?? null,
          nombresRevisados: draft.nombresRevisados,
          claveMedicion: newOrderKey(),
        });
        const left = draft.entregas.filter((d) => d.direccionEntrega);
        if (draft.resumenMostrado && left.some((d) => d.telefonoCliente)) leftBehind = listEs(left.map((d) => d.direccionEntrega!));
        known = structuredClone(base);
        draft = structuredClone(base);
      }
    }
  }

  if (!reads && !resume && !pins.length) {
    // Confirmar pasada la hora límite: el pedido ya no se recibe (y el tick
    // pudo haberlo descartado), así que va el aviso de fuera de horario.
    if (pressedConfirm && !open) {
      await closedForOrders(ctx, hours, now);
      return;
    }
    // Solo botones, o algo que todavía no se lee (un audio, un sticker).
    if (!buttons.length) {
      await say(conversation.id, message.phone, "Por ahora no puedo escuchar audios ni abrir archivos. ¿Me escribes la dirección de entrega?");
      return;
    }
    if (pressedConfirm && draft.entregas.some((d) => d.cotizacion)) confirms = true;
    else if (!(answersIdentity && buttons.includes(IDENTITY_YES_BUTTON_ID)) && !altPick && !pressedNotAUnit) {
      if (pressedConfirm) await say(conversation.id, message.phone, "No tengo un pedido por confirmar 🤔 Envíame la dirección de entrega para cotizarte.");
      return;
    }
  }

  // Un pin antes del texto: el texto se lee ya con esa entrega («me das un
  // domi para esta dirección»).
  for (const [i, pin] of pins.filter((p) => p.beforeText).entries()) draft = applyPin(draft, pin, { retry: i === 0 });
  // Contra esto se mide lo que cambió el texto.
  const before = structuredClone(draft);

  if (reads || resume) {
    // «ya no gracias», «olvídalo»: desiste de lo que se estaba armando o
    // cotizando. No hay viaje que cancelar: se borra y se le confirma, sin
    // pasar por el modelo. Si cita un pedido ya creado, es cancelar ese (abajo);
    // si cita la cotización del bot, es esa la que no quiere (Delicias, 19/12:
    // «Ya no lo quiero» citando el precio no se contestó, la cotización quedó
    // abierta y la foto del pedido siguiente salió con esa dirección, M-70).
    const citesCreatedTrip = !!message.replyTo && !!(await tripFromQuote(conversation.id, message.replyTo));
    if (!imageIds.length && !citesCreatedTrip && before.entregas.length > 0 && looksLikeDropDraft(text)) {
      // Con varias entregas, «Ya no lo quiero» es lo que solo se cotizó (sin el
      // teléfono del cliente); si todas tienen datos, la última. No las demás
      // (Delicias, 12/12: borró dos pedidos por descartar un precio; 13/12:
      // quitó el pedido de la foto y dejó la cotización).
      if (before.entregas.length > 1 && !DROPS_EVERYTHING.test(text)) {
        const quotes = before.entregas.flatMap((d, i) => (d.telefonoCliente ? [] : [i + 1]));
        const drop = quotes.length && quotes.length < before.entregas.length ? quotes : [before.entregas.length];
        const gone = drop.map((n) => deliveryLabel(before.entregas[n - 1]));
        const rest = removeDeliveries(draft, drop).draft;
        await save(ctx, { ...rest, etapa: "recibiendo", resumenMostrado: null, tiempoMostrado: null, soloPrecio: false });
        await say(conversation.id, message.phone, `Listo, quité el domicilio a ${listEs(gone)} 👍 Sigo con ${listEs(rest.entregas.map(deliveryLabel))}.`);
        return;
      }
      await save(ctx, null);
      await say(conversation.id, message.phone, DRAFT_DROPPED_TEXT);
      return;
    }
    // «Mejor no, gracias» sin nada armado ni pedidos en curso (3/12: le explicaba
    // cómo pedir). Con pedidos en curso puede ser cancelar uno: lo lee el modelo.
    // Salvo justo después de pasarlo a la central: lo que no quiere es lo que se
    // le pasó, no un pedido en la calle (Delicias, 10/12: «Ya no quiero ese
    // pedido» terminó en «le paso a la central para que cancele A-18 o A-17»).
    if (
      onlyText &&
      !message.replyTo &&
      before.entregas.length === 0 &&
      looksLikeDropDraft(text) &&
      !looksLikeCancelRequest(text) &&
      // O después de un precio: descarta esa cotización, no un pedido en la
      // calle (Delicias, 12/12: con tres abiertos terminó en «¿cuál cancelo?»).
      (!(await openTrips(conversation.id)).length || (await lastBotSaid(conversation.id, ESCALATION_MESSAGE)) || (await lastBotQuoted(conversation.id)))
    ) {
      await say(conversation.id, message.phone, NOTHING_TO_DROP_TEXT);
      return;
    }
    const images = (await Promise.all(imageIds.map(downloadImage))).filter((i): i is DownloadedImage => !!i);
    if (imageIds.length && !images.length && !text.trim() && !pins.length) {
      await say(conversation.id, message.phone, "No pude abrir la imagen. ¿Me escribes la dirección de entrega?");
      return;
    }
    // La foto de un pedido con solo una cotización abierta (una dirección sin el
    // teléfono del cliente) se lee sola. Con la cotización a la vista, el modelo
    // le pegaba a la dirección cotizada el teléfono y la puerta del ticket, aunque
    // el ticket fuera de otra dirección (Delicias, 19/12: M-16 y M-70 salieron a
    // la dirección que solo habían preguntado). Si el ticket es de la misma
    // dirección, abajo se junta con la cotización como siempre.
    const photoOverQuote = images.length > 0 && before.entregas.length === 1 && !before.entregas[0].telefonoCliente;
    // Retomando un pedido de arriba, el modelo lee su mensaje junto con lo que dice ahora.
    // «Listo» contestando «¿en cuánto tiempo está listo?»: la comida ya está. Solo con una
    // entrega a la que le falta el tiempo y sin resumen a la vista (ahí «listo» confirma).
    const listoAnswersTimeQuestion =
      onlyText &&
      !resume &&
      before.etapa === "cotizado" &&
      !before.resumenMostrado &&
      before.entregas.filter((d) => d.direccionEntrega && d.listoEnMinutos == null).length === 1 &&
      isBareListo(text);
    const extraction = await interpretMessage(resume ? `${resume.text}\n${text}`.trim() : text, photoOverQuote ? emptyDraft() : draft, images);
    // Queda en el mensaje lo que leyó el modelo, aunque después el bot pase el chat a la central.
    await saveExtraction(conversation.id, message.turnMessageIds ?? [message.waMessageId], {
      ...extraction.fields,
      lectura: {
        intent: extraction.intent,
        query: extraction.query,
        confirms: extraction.confirms,
        confused: extraction.confused,
        cancel: !!extraction.cancel,
        errand: !!extraction.errand,
        claim: !!extraction.claim,
        failed: extraction.failed,
      },
    });
    if (resume) Object.assign(extraction, { confirms: false, cancel: null, query: null, intent: "pedir" as const });
    // Una foto de un ticket es un pedido de un cliente: los trozos de dirección
    // que el modelo haya partido vuelven a esa entrega (`foldTicket`). Con
    // varias fotos seguidas son varios pedidos, y uno sin nombre ni teléfono
    // no es un trozo del otro.
    if (images.length === 1 && (!before.entregas.length || photoOverQuote)) extraction.fields.entregas = foldTicket(extraction.fields.entregas);
    // En texto, un barrio o un conjunto suelto es parte de la dirección con número (12/12: dos motos para un pedido).
    else if (!images.length && !before.entregas.length) extraction.fields.entregas = foldPieces(extraction.fields.entregas);
    // Con una foto, el tiempo solo vale si el restaurante lo escribió en este
    // turno: de un ticket sin texto el modelo tomaba la hora de la factura («Hora
    // 20:18») y anotaba «lista en 32 min» (A-88, 2/12). Mejor preguntar que
    // inventar; vale también para los cambios a un pedido ya creado. Sin foto,
    // el modelo solo ve lo que escribió el restaurante.
    if (images.length && !mentionsReadyTime(text)) {
      extraction.fields.entregas = extraction.fields.entregas.map((e, i) => ({ ...e, listoEnMinutos: before.entregas[i]?.listoEnMinutos ?? null }));
    } else if (images.length) {
      // Lo escribió: vale lo que escribió, no lo que el modelo leyó en el ticket.
      const said = readyFromCaption(text);
      if (said !== undefined) {
        extraction.fields.entregas = extraction.fields.entregas.map((e, i) => {
          const known = before.entregas[i]?.listoEnMinutos ?? null;
          return i >= before.entregas.length || e.listoEnMinutos !== known ? { ...e, listoEnMinutos: said } : e;
        });
      }
    } else if (!extraction.failed && (saysReadyNow(text) || listoAnswersTimeQuestion)) {
      // «Ya está listo», «Esta listo»: es 0, aunque el modelo no lo anote (16/12,
      // dos restaurantes: el bot volvía a preguntar el tiempo o callaba). Un
      // «Listo» a secas también, si la pregunta del tiempo está abierta.
      const count = Math.max(extraction.fields.entregas.length, extraction.fields.entregas.length ? 0 : before.entregas.length);
      extraction.fields.entregas = Array.from({ length: count }, (_, i) => {
        const e = extraction.fields.entregas[i] ?? parseDelivery({});
        return e.listoEnMinutos == null && before.entregas[i]?.listoEnMinutos == null ? { ...e, listoEnMinutos: 0 } : e;
      });
    }
    query = extraction.query;
    intent = extraction.intent;
    const claim = extraction.claim ?? parseDebtClaim(text);
    // OpenAI falló: no es culpa del restaurante, así que no suma intentos, no
    // escala y el borrador queda como estaba. Si era un reclamo claro, igual se atiende.
    if (extraction.failed && !claim) {
      // La segunda vez seguida ya no es un tropiezo (OpenAI caído o sin
      // crédito, 4/12): pedirle que reenvíe otra vez no sirve, así que el chat
      // pasa a la central con el borrador intacto.
      if (await lastBotSaid(conversation.id, TECHNICAL_ERROR_MESSAGE)) {
        await escalateIdentity(ctx, draft, "El bot no pudo leer dos mensajes seguidos (OpenAI no responde o se quedó sin crédito). Atiende el pedido a mano.");
        return;
      }
      await say(conversation.id, message.phone, TECHNICAL_ERROR_MESSAGE);
      return;
    }
    // Señaló algo que ya no trae los datos de un pedido: no se adivina ni se pasa a la
    // central; se le dice y lo que armaba queda como estaba.
    if (resume && !extraction.fields.entregas.some((e) => !!e.direccionEntrega)) {
      await say(conversation.id, message.phone, NOT_AN_ORDER_TEXT);
      return;
    }
    // Un encargo (comprarle o traerle algo al restaurante) no se cotiza ni se
    // asigna solo: lo coordina la central. Va antes que todo lo demás, porque
    // sus «direcciones» son la tienda, no un cliente.
    if (extraction.errand && !claim) {
      if (!open && !(await openTrips(conversation.id)).length) {
        await closedForOrders(ctx, hours, now);
        return;
      }
      await updateConversation(conversation.id, { botPaused: true, escalationReason: errandReason(text), draft: null, failedAttempts: 0 });
      await say(conversation.id, message.phone, ERRAND_RECEIVED_MESSAGE);
      return;
    }
    if (extraction.confused && !claim && !resume) {
      // Fuera de horario no pasa a la central, salvo que tenga un pedido en
      // curso: lo ya confirmado se atiende igual («el domi no ha llegado»).
      if (!open && !(await openTrips(conversation.id)).length) {
        await closedForOrders(ctx, hours, now);
        return;
      }
      // Sin un pedido a medio armar, puede ser un reclamo de uno ya hecho.
      if (!before.entregas.length) await noteInferredTrips(conversation.id, { text, replyTo: message.replyTo });
      await escalate(ctx, "El restaurante dio datos confusos o pidió hablar con una persona.");
      return;
    }
    // Un pedido para otro día no se despacha hoy: primero se cotiza, y a la
    // central (que lo programa) pasa solo cuando dice que sí lo quiere pedir
    // (16/12: «¿no es para saber qué valor tiene?»).
    const scheduledOrder = before.otroDia ?? null;
    const asksToSchedule =
      !!scheduledOrder &&
      !claim &&
      (pressedConfirm ||
        extraction.confirms ||
        /\b(?:ag[eé]nd|program|p[ií]del|p[ií]dalo|res[eé]rv|m[aá]nd[ae]l|conf[ií]rm|lo\s+quiero|s[ií]\s+(?:lo\s+)?(?:quiero|pido)|d[aá]le)/i.test(text)) &&
      !extraction.fields.entregas.some((e) => e.direccionEntrega && !before.entregas.some((k) => k.direccionEntrega === e.direccionEntrega));
    if (asksToSchedule) {
      await updateConversation(conversation.id, { botPaused: true, escalationReason: otherDayReason(scheduledOrder), draft: null, failedAttempts: 0 });
      await say(conversation.id, message.phone, OTHER_DAY_MESSAGE);
      return;
    }
    if (extraction.otherDay && mentionsAnotherDay(text, now) && !claim) {
      // Con un pedido de hoy en curso (ya trae el teléfono del cliente), el de
      // otro día no se junta con él: el total y el «es para otro día» tocarían
      // al de hoy (17/12). El de otro día se deja para después.
      const todayInProgress = before.entregas.some((d) => d.direccionEntrega && d.telefonoCliente) && !before.soloPrecio && !before.otroDia;
      const isNew = (e: { direccionEntrega: string | null }) => !!e.direccionEntrega && !before.entregas.some((k) => k.direccionEntrega === e.direccionEntrega);
      if (todayInProgress && extraction.fields.entregas.some(isNew)) {
        extraction.fields.entregas = extraction.fields.entregas.filter((e) => !isNew(e));
        if (!extraction.fields.entregas.length) {
          await say(conversation.id, message.phone, OTHER_DAY_APART_NOTE);
          return;
        }
        parkedNote = OTHER_DAY_APART_NOTE;
      } else {
        extraction.intent = intent = "cotizar";
        scheduled = text;
      }
    }

    // De qué pedido habla: el que citó o, si no citó, el que nombra por su
    // código («¿ya llegó el B-12?»).
    // Un mensaje suyo que no es el que creó el pedido, pero trae sus datos
    // (el teléfono o la dirección), también es ese pedido.
    // Sin borrador, la cotización del bot citada también lleva a los datos que
    // cotizó: «Intervenir» o «Devolver al bot» borran el borrador, y el «Ya
    // está» que responde a esa cotización igual es ese pedido (16/12).
    const quotedOwn =
      message.replyTo && !images.length && !pins.length && !claim && !resume
        ? await quotedOwnOrder(conversation.id, message.replyTo, now, { throughBot: !before.entregas.length })
        : null;
    const byCode = await tripFromCodeInText(conversation.id, text);
    let quoted =
      (message.replyTo ? await tripFromQuote(conversation.id, message.replyTo) : null) ??
      (quotedOwn && "trip" in quotedOwn ? quotedOwn.trip : null) ??
      byCode;

    // Citó uno de sus mensajes con un pedido que no se creó (lo quitó o no lo
    // confirmó): «confirmado este también», «este sí, en 15». Ese caso se resolvió
    // arriba (`resume`): se retomó desde su mensaje, nunca se aplica a otro pedido
    // (15/12: «Pueden en 15?» le cambió la hora al que ya iba en la moto).

    // Cancelar un pedido ya creado: lo cancela la central. Si se está armando
    // uno y no nombra un pedido creado, sigue abajo (quitar una entrega).
    if (extraction.cancel && !claim && (quoted || before.entregas.length === 0)) {
      await cancelRequested(ctx, quoted);
      return;
    }

    saidName = extraction.fields.nombreRestaurante ?? null;
    if (saidName && namedAsDestination(text, saidName)) saidName = null;
    // Lo que escribe junto a una foto («Las Palmas») dice a dónde va, no quién
    // escribe: a un restaurante que ya conocemos no se le pregunta quién es.
    if (saidName && restaurant && images.length && !IDENTIFIES.test(text)) saidName = null;

    // Reclamo de su plata o de su datáfono (#61): se atiende sin frenar los
    // pedidos. Si el mensaje solo traía el reclamo, termina aquí; si además
    // pide un domicilio o manda datos, sigue normal abajo.
    if (claim) {
      const rec = restaurant
        ? { restaurant }
        : await recognizeRestaurant({ byPhone: restaurant, saidName, profileName: conversation.displayName, reviewed: draft.nombresRevisados ?? [] });
      const rest = rec.restaurant ?? restaurant;
      await noteInferredTrips(conversation.id, { text, replyTo: message.replyTo });
      const restName = rest?.name ?? draft.origenRestaurante ?? conversation.displayName ?? message.phone;
      await handleRestaurantDebtClaim(
        {
          conversationId: conversation.id,
          phone: message.phone,
          restaurantId: rest?.id ?? null,
          restaurantName: restName,
          claim,
          replyTo: message.waMessageId,
        },
        now,
      );
      const merged = mergeTripFields(before, extraction.fields);
      const hasOrderContent =
        pins.length > 0 ||
        pressedConfirm ||
        extraction.confirms ||
        extraction.intent === "pedir" ||
        extraction.intent === "cotizar" ||
        countFields(merged) > countFields(before) ||
        (extraction.fields.quitar ?? []).length > 0;
      if (!hasOrderContent && !extraction.query) return;
    }

    // Consultas: no cambian el pedido en curso, solo se responden. «El
    // domiciliario no llega», «ya se demoró» es además un reclamo: con el
    // estado, pasa a la central si la moto no ha recogido (bot/status.ts).
    // Cuenta aunque el modelo no lo marque, si no trae una dirección nueva.
    // Si trae un tiempo («se demora 5 más») es el restaurante avisando de su comida, no un reclamo.
    const complaint =
      looksLikeDelayComplaint(text) &&
      !extraction.fields.entregas.some((e) => e.listoEnMinutos != null || (e.direccionEntrega && !before.entregas.some((k) => k.direccionEntrega === e.direccionEntrega)));
    // ¿Habla de un pedido ya creado? Si citó uno de sus mensajes, de ese; si
    // no hay un pedido a medio armar y el mensaje no trae una dirección,
    // de sus pedidos abiertos (casos 9 y 12: «ya está listo»).
    const changed = changedDelivery(extraction.fields, before);
    const update = changed ? tripUpdateFrom(changed.incoming, changed.before, message.timestamp) : null;
    const newAddress = !!changed?.incoming.direccionEntrega && changed.incoming.direccionEntrega !== changed.before.direccionEntrega;
    const updateCtx = { conversation, phone: message.phone };
    // «El A-88 sale en 5 minutos» trae un cambio aunque suene a consulta: se
    // aplica (y se le avisa a la moto) en vez de solo contar en qué va.
    if (extraction.query === "estado" && update && !newAddress && !images.length && !pins.length) {
      if (quoted) {
        await applyTripUpdate(updateCtx, quoted, update);
        return;
      }
      if (before.entregas.length === 0 && (await routeTripUpdate(updateCtx, update, known))) return;
    }
    // Con el resumen y el tiempo a la vista, «¿por qué tanto?» o «es mucho» no es un reclamo ni un pedido:
    // se le explica cómo se calcula y que, si no le sirve, no confirme. El borrador queda igual. El extractor repite
    // lo que ya está en el borrador (misma dirección, mismo «listo en»): solo cuenta como dato nuevo lo que cambia.
    if (
      before.etapa === "cotizado" &&
      before.resumenMostrado &&
      before.tiempoMostrado?.kind === "ok" &&
      !pressedConfirm &&
      !extraction.confirms &&
      !images.length &&
      !pins.length &&
      !extraction.fields.entregas.some((e) => (e.listoEnMinutos != null && !before.entregas.some((k) => k.listoEnMinutos === e.listoEnMinutos)) || (e.direccionEntrega && !before.entregas.some((k) => k.direccionEntrega === e.direccionEntrega))) &&
      looksLikeTimeObjection(text)
    ) {
      const several = before.entregas.filter((d) => d.cotizacion).length > 1;
      await say(conversation.id, message.phone, timeExplanationText(before.tiempoMostrado, before.horaMostrada ? new Date(before.horaMostrada) : null), {
        replyTo: message.waMessageId,
        buttons: [{ id: CONFIRM_BUTTON_ID, title: several ? `Confirmar los ${before.entregas.filter((d) => d.cotizacion).length}` : "Confirmar servicio" }],
      });
      return;
    }
    if (extraction.query === "estado" || complaint) {
      await answerStatus(conversation, message.phone, quoted, { complaint, text });
      return;
    }
    const asksAddress =
      !pins.length &&
      !extraction.fields.entregas.some((e) => e.direccionEntrega) &&
      (!before.entregas.some((e) => e.direccionEntrega) || before.etapa === "cotizado");
    if (extraction.query === "cobertura" && asksAddress) {
      if (!open) {
        await closedForOrders(ctx, hours, now);
        return;
      }
      await say(conversation.id, message.phone, "Envíame la dirección o la ubicación y te digo si llegamos y cuánto vale 🛵");
      return;
    }

    // Citar un pedido ya creado y mandar otra dirección no es cambiársela: solo lo es si lo dice
    // («cambia la dirección», «mejor a…»). Si no, la cita se dejó por costumbre (la foto de un pedido
    // nuevo señalando el «entregado» de antes, Delicias) y el mensaje es un pedido nuevo.
    if (quoted && newAddress && !!message.replyTo && !byCode && !saysAddressChange(text)) quoted = null;
    if (quoted && newAddress) {
      noteTrips([quoted.id]);
      await escalate(ctx, `Pidió cambiar la dirección del pedido ${quoted.code}, que ya estaba creado.`);
      return;
    }
    if (quoted && update) {
      await applyTripUpdate(updateCtx, quoted, update);
      return;
    }
    // «Pedido A-68», «el A-68?»: nombra un pedido ya creado y no trae nada
    // más (ni datos, ni un pedido nuevo). Es preguntar en qué va, aunque el
    // modelo no lo marque como consulta; no se le pide una dirección.
    const onlyNamesTrip =
      !!quoted &&
      !extraction.intent &&
      !extraction.confirms &&
      !images.length &&
      !pins.length &&
      !buttons.length &&
      countFields(mergeTripFields(before, extraction.fields)) === countFields(before);
    if (onlyNamesTrip) {
      await answerStatus(conversation, message.phone, quoted);
      return;
    }
    if (!quoted && update && !newAddress && before.entregas.length === 0 && !pins.length && (await routeTripUpdate(updateCtx, update, known))) return;

    // ¿Solo pregunta el precio o pide el servicio? Preguntar si llegan a una
    // dirección también es solo cotizar.
    const priceOnly = extraction.intent === "cotizar" || extraction.query === "cobertura";
    // Ya se le dio solo un precio y ahora pregunta (o pide) a otra dirección:
    // es otra cotización, no un segundo domicilio. Se empieza de nuevo con lo
    // que trae este mensaje; la recogida se conserva.
    // El modelo lee un pedido completo después del precio («Listo» con la foto
    // del ticket, o los datos de otro cliente) como que acepta la cotización, y
    // la cotización se quedaba pegada al pedido nuevo («Serían 2 domicilios»,
    // Succulentas y Delicias, 10/12). Si trae otra dirección y a la cotizada no
    // le agrega nada, es otro pedido.
    // Cotizar solo cotiza (13/12): una dirección que llegó sin el teléfono del
    // cliente tampoco es un pedido todavía. Si después llega otra dirección, esa
    // cotización se suelta en vez de juntarse («Serían 2 domicilios» a
    // Salchipaisa, Salsa y Ají, Delicias y Bellamia). Solo se juntan las que
    // llegan con sus datos (Benditarepa: dos pedidos completos seguidos).
    let fields = extraction.fields;
    // «y otro a…», «también», «los dos», «y este»: sí quiere sumar otro domicilio.
    const addsAnother = /\b(?:y\s+otr[oa]|otr[oa]\s+(?:domi|domicilio|pedido|servicio|moto|direcci[oó]n)|tambi[eé]n|son\s+dos|los\s+dos|las\s+dos|ambos|y\s+(?:este|ese|esta|esa))\b/i.test(text);
    // Una sola entrega armada y sin el resumen con el tiempo a la vista es solo una
    // cotización, aunque traiga el teléfono del cliente: los restaurantes cotizan con
    // todos los datos menos el tiempo, y el tiempo se da cuando de verdad lo quieren
    // (64 de 70 «Serían 2 domicilios» salieron así y 26 se corrigieron con «solo este»).
    // Con el resumen a la vista sí están pidiendo, con varias entregas ya juntas a
    // propósito o con una dirección que la central no encontró: ahí se juntan, como antes.
    const justQuoted = before.entregas.length === 1 && !before.resumenMostrado && !before.entregas[0].direccionRechazada && !before.consultaAsesor;
    const onlyQuoted = before.entregas.length > 0 && (before.entregas.every((d) => !d.telefonoCliente) || justQuoted) && !addsAnother;
    if (before.soloPrecio || priceOnly || onlyQuoted) {
      // La misma dirección escrita de otra forma («Cra 97 #59-175 Magenta A» y
      // «Cra 97 # 59-175») tiene las mismas cifras: no es otra.
      const digits = (a: string) => (a.match(/\d+/g) ?? []).join("-");
      const sameAddress = (a: string, b: string) => normalizeName(a) === normalizeName(b) || ((a.match(/\d+/g)?.length ?? 0) >= 2 && digits(a) === digits(b));
      const quotedAddress = (e: Interpretation["entregas"][number]) => before.entregas.some((k) => !!k.direccionEntrega && !!e.direccionEntrega && sameAddress(k.direccionEntrega, e.direccionEntrega));
      const fresh = fields.entregas.filter((e) => e.direccionEntrega && !quotedAddress(e));
      // El tiempo solo («Listo» con la foto de otro pedido) no completa la cotizada:
      // el modelo se lo pega y la cotización quedaba junto al pedido (Delicias, 13/12).
      // Solo cuenta lo que es nuevo: el modelo repite en su lista los datos de lo ya cotizado.
      const knownOf = (e: Interpretation["entregas"][number]) => before.entregas.find((k) => !!k.direccionEntrega && !!e.direccionEntrega && sameAddress(k.direccionEntrega, e.direccionEntrega));
      const addsToQuoted = fields.entregas.some((e) => {
        const k = knownOf(e);
        return !!k && ((!!e.nombreCliente && e.nombreCliente !== k.nombreCliente) || (!!e.telefonoCliente && e.telefonoCliente !== k.telefonoCliente));
      });
      if (fresh.length && !addsToQuoted) {
        // Lo nuevo todavía no se le ha mostrado: no hay qué confirmar.
        extraction.confirms = false;
        // La cotización anterior no terminó en pedido: lo que costó no es de esta.
        const again = before.entregas.length > 0;
        draft = { ...draft, etapa: "recibiendo", entregas: [], mensajeOrigen: null, resumenMostrado: null, tiempoMostrado: null, ...(again ? { claveMedicion: newOrderKey() } : {}) };
        fields = { ...fields, entregas: fresh, quitar: [] };
      }
    }
    const stored = draft.entregas;
    draft = mergeTripFields(draft, fields);
    // Antes de quitar entregas: después las posiciones ya no coinciden.
    corrected = stored.some((d, i) => correctedFields(d, draft.entregas[i]).length > 0);
    if (corrected) await recordSignal("restaurant_correction");
    // La tarjeta del cliente («Manuel / 3005550106 / En 10min»): lo que acaba de
    // escribir manda sobre lo que el modelo repita de lo ya capturado, y ese
    // nombre es del cliente, no del restaurante (`domain/client-card.ts`).
    const card = images.length ? null : parseClientCard(text);
    if (card) {
      const lacking = draft.entregas.flatMap((d, i) => (!d.nombreCliente || !d.telefonoCliente ? [i] : []));
      const target = draft.entregas.length === 1 ? 0 : lacking.length === 1 ? lacking[0] : -1;
      const d = draft.entregas[target];
      if (d) {
        if (card.nombreCliente) d.nombreCliente = card.nombreCliente;
        if (card.telefonoCliente) d.telefonoCliente = card.telefonoCliente;
        if (card.listoEnMinutos != null) d.listoEnMinutos = card.listoEnMinutos;
        const read = new Set<string>([card.nombreCliente && "nombreCliente", card.telefonoCliente && "telefonoCliente", card.listoEnMinutos != null && "listoEnMinutos"].filter((k): k is string => !!k));
        const doubts = (d.dudas ?? []).filter((k) => !read.has(k));
        d.dudas = doubts.length ? doubts : null;
        if (card.nombreCliente) saidName = null;
      }
    } else if (!images.length) {
      // Solo un nombre, y es lo único que falta: es el del cliente.
      const name = parseClientName(text);
      const lacking = draft.entregas.filter((d) => !d.nombreCliente);
      const target = lacking.length === 1 ? lacking[0] : null;
      const onlyName = !!target && missingFields(target, config.requiredFields).every((k) => k === "nombreCliente");
      if (name && target && onlyName) {
        target.nombreCliente = name;
        saidName = null;
      }
    }
    // Dos tiempos distintos en lo que mandó seguido («15min» y «5 minutos»): no se
    // elige uno en silencio, el restaurante lo confirma (❓).
    const times = new Set([...text.matchAll(/(?<!\d)(\d{1,3})\s*(?:min|mins|minuto|minutos)\b/giu)].map((m) => m[1]));
    if (times.size > 1 && draft.entregas.length === 1 && draft.entregas[0].listoEnMinutos != null) {
      draft.entregas[0].dudas = [...new Set([...(draft.entregas[0].dudas ?? []), "listoEnMinutos" as const])];
    }
    // A la que se le estaban pidiendo la torre y el apto: «es una casa», «no es
    // unidad», «Casa»; o, si es lo único que falta, «no hay», «no tiene». Y la
    // puerta escrita sola («1-202», «Portería 3», «apto 202 torre c»), también
    // junto a la foto del pedido («EN PORTERIA», 12/12), es la puerta (pruebas
    // del 2/12: el bot insistía y terminó pasando el chat a un asesor).
    const doorPending = draft.entregas.filter((e) => missingFields(e, []).includes("detalleDireccion"));
    const onlyDoorLeft = doorPending.length === 1 && missingFields(doorPending[0], config.requiredFields).length === 1;
    // «: casa 13» (13/12): sin la puntuación de adelante.
    const doorText = text.trim().replace(/^[:;,.\-–]+\s*/, "");
    if (saysNotAUnit(text) || (doorPending.length && NOT_APPLICABLE.test(doorText)) || (onlyDoorLeft && BARE_NO.test(text))) {
      for (const d of doorPending) Object.assign(d, { noEsUnidad: true, pideUnidad: null, esConjunto: false });
      doorAnswered = doorPending.length > 0;
    } else if (doorPending.length === 1 && images.length <= 1 && (DOOR_ANSWER.test(doorText) || DOOR_WORDS.test(doorText) || (onlyDoorLeft && DOOR_NUMBER.test(doorText)))) {
      doorPending[0].detalleDireccion = doorText.replace(/^en\s+/i, "").replace(/^./, (c) => c.toUpperCase());
      doorAnswered = true;
    } else if (doorPending.length === 1 && images.length <= 1) {
      // La puerta dicha de otra forma o entre otras líneas del turno («503d», «D-503»,
      // «106 torre 1», «la persona está en portería»; 16/12).
      const said = doorFromReply(text);
      if (said) {
        doorPending[0].detalleDireccion = said;
        doorAnswered = true;
      }
    }
    // El modelo dejó el apto afuera («106 torre 1» quedó «Torre 1»): se completa con lo escrito.
    for (const d of draft.entregas) {
      const fuller = fullerDoor(d.detalleDireccion, text);
      if (fuller) d.detalleDireccion = fuller;
    }
    // De qué mensaje sale cada entrega nueva, para citar ese en su viaje: con
    // una foto por pedido, la suya; si no, el mensaje del turno con los datos.
    const photoIds = message.kind === "text" ? (message.imageMessageIds ?? []) : [];
    // Llegó otro pedido y la dirección que la central no encontró sigue igual:
    // el restaurante siguió con lo suyo. Esa se deja por fuera y se le dice, en
    // vez de volver a consultarla con cada pedido nuevo.
    const stuck = draft.entregas.flatMap((d, i) => (d.direccionRechazada && d.direccionRechazada === d.direccionEntrega ? [i] : []));
    const brandNew = draft.entregas.some((d, i) => !stuck.includes(i) && before.entregas[i]?.direccionEntrega !== d.direccionEntrega);
    if (stuck.length && brandNew) {
      leftOut = stuck.map((i) => fullAddress(draft.entregas[i]));
      draft = removeDeliveries(draft, stuck.map((i) => i + 1)).draft;
    }
    const fresh = draft.entregas.filter((d, i) => !d.mensajeOrigen && before.entregas[i]?.direccionEntrega !== d.direccionEntrega);
    const onePerPhoto = photoIds.length > 1 && photoIds.length === fresh.length && images.length === photoIds.length;
    fresh.forEach((d, i) => (d.mensajeOrigen = onePerPhoto ? photoIds[i] : (resume?.id ?? dataMessageId(message))));
    fresh.forEach((d) => (d.deFoto = images.length > 0));
    draft.entregas.forEach((d) => (d.mensajeOrigen ??= draft.mensajeOrigen ?? resume?.id ?? dataMessageId(message)));
    draft.soloPrecio = priceOnly || (extraction.intent !== "pedir" && !!before.soloPrecio && draft.entregas.length > 0);
    draft.otroDia = scheduled ?? (draft.soloPrecio && draft.entregas.length ? (before.otroDia ?? null) : null);
    if (restaurant) draft.origenRestaurante = restaurant.name;
    fromImage = images.length > 0;
    // El modelo repite el tiempo ya capturado: solo cuando cambia es un dato
    // nuevo, y se cuenta desde este mensaje.
    draft.entregas.forEach((d, i) => {
      if (d.listoEnMinutos != null && d.listoEnMinutos !== before.entregas[i]?.listoEnMinutos) d.listoDesde = message.timestamp.toISOString();
    });
    // Las que pidió quitar («solo es 1», «el de Pance ya no va»). Como el
    // pedido cambia, se le vuelve a mostrar antes de pedir la moto.
    // «nono, solo necesito el de la comuna 16»: además de lo que vio el modelo.
    // Si dice cuál se queda, eso manda sobre lo que el modelo quitó: con «solo
    // este domicilio» el modelo quitaba justo el que decía (10/12).
    const keepOne = onlyOneOf(text, draft.entregas, liveCited);
    const drop = keepOne.length ? keepOne : [...new Set([...(fields.quitar ?? []), ...dropLastOf(text, draft.entregas)])];
    // Un pedido con su cliente que queda por fuera se le dice, y cómo retomarlo
    // (15/12: «Solo el de Ciudad 2000 por el momento» lo quitó en silencio).
    droppedOrders = drop.flatMap((n) => {
      const d = draft.entregas[n - 1];
      return d && (d.telefonoCliente || d.nombreCliente) && d.direccionEntrega ? [deliveryLabel(d)] : [];
    });
    draft = removeDeliveries(draft, drop).draft;
    // Vale solo si lo que acepta es el pedido completo que ya se le mostró
    // (paso 5): dar los datos o el tiempo no es confirmar.
    // «Si», «Perfecto», «Ya puede pasar el domi» con el resumen ya mostrado es
    // aceptar, aunque el modelo no lo marque (12/12: el pedido no salía).
    const saysYes = onlyText && !message.replyTo && before.etapa === "cotizado" && !!before.resumenMostrado && isPlainYes(text);
    confirms = pressedConfirm || extraction.confirms || saysYes;
  }

  // Lo que queda es pedir o cotizar: fuera de horario no se recibe. Las
  // consultas y los cambios de pedidos ya creados se respondieron arriba.
  if (!open) {
    // Con pedidos en la calle, lo que no se entendió no se queda sin respuesta
    // (antes callaba porque el aviso de cierre ya se había dado): lo lee la central.
    const addsDelivery = draft.entregas.some((d) => d.direccionEntrega && !before.entregas.some((k) => k.direccionEntrega === d.direccionEntrega));
    const active = reads && !addsDelivery && !confirms ? await openTrips(conversation.id) : [];
    if (active.length) {
      await escalate(ctx, `Escribió después del cierre, con ${active.map((t) => t.code).join(", ")} en curso: «${text.trim().slice(0, 200)}»`);
      return;
    }
    await closedForOrders(ctx, hours, now);
    return;
  }

  for (const pin of pins.filter((p) => !p.beforeText)) placePin(draft, pin);

  // Quién escribe: su número y su nombre (docs/BOT.md, «Reconocer al restaurante»).
  const recognition = await recognizeRestaurant({ byPhone: restaurant, saidName, profileName: conversation.displayName, reviewed: draft.nombresRevisados ?? [] });
  if (recognition.reviewed) draft.nombresRevisados = [...(draft.nombresRevisados ?? []), recognition.reviewed];
  const identity = recognition.identity;
  if (identity.kind === "other-number") {
    await escalateIdentity(ctx, draft, `Escribe desde un número nuevo con el nombre de ${recognition.restaurant!.name}, que tiene otro número registrado.`);
    return;
  }
  if (identity.kind === "link") {
    const linked = await linkRestaurantPhone(identity.restaurantId, message.phone);
    if (!linked) {
      await escalateIdentity(ctx, draft, `Parece ser ${recognition.restaurant!.name}, pero no se le pudo guardar este número: ya es de otro restaurante.`);
      return;
    }
    restaurant = linked;
    // Lo que se haya cotizado era desde otra recogida.
    draft.origenRestaurante = linked.name;
    draft.ubicacionRecogida = null;
    draft.recogidaUbicada = null;
    draft.entregas.forEach((d) => Object.assign(d, { cotizacion: null, validadaPorAsesor: false }));
    draft.etapa = "recibiendo";
    confirms = false;
    await say(conversation.id, message.phone, `📌 Te reconocí como ${linked.name}. Recogemos en ${linked.knownPickupAddress}. Si no es así, avísale a la central.`);
  }

  // «¿Llegan a Jamundí?»: un municipio solo no se ubica ni se cotiza. Se le
  // dice si llegamos y se le pide la dirección (domain/places.ts).
  const places = draft.entregas.map((d) => placeOnly(d.direccionEntrega));
  let placeNote: string | null = parkedNote;
  if (places.some(Boolean)) {
    const named = places.filter((p): p is NonNullable<typeof p> => !!p);
    const served = named.filter((p) => p.served);
    const notServed = named.filter((p) => !p.served);
    placeNote = [
      parkedNote,
      notServed.length ? notServedPlaceText(listEs([...new Set(notServed.map((p) => p.name))])) : null,
      served.length ? servedPlaceText(listEs([...new Set(served.map((p) => p.name))])) : null,
    ]
      .filter(Boolean)
      .join("\n\n");
    draft.entregas = draft.entregas.filter((_, i) => !places[i]);
    if (!draft.entregas.some((d) => d.direccionEntrega)) {
      draft.etapa = "recibiendo";
      draft.mensajeOrigen = null;
      await save(ctx, draft);
      await say(conversation.id, message.phone, placeNote);
      return;
    }
  }

  const located = (d: OrderDraft) => d.entregas.filter((e) => e.ubicacionEntrega).length;
  // Completar un teléfono que no servía (ponerle el «+» a uno de otro país) es avanzar, aunque los dígitos sean los mismos.
  const usablePhones = (d: OrderDraft) => d.entregas.filter((e) => e.telefonoCliente && isUsablePhone(e.telefonoCliente)).length;
  const progressed = countFields(draft) > countFields(known) || located(draft) > located(known) || doorAnswered || usablePhones(draft) > usablePhones(known);

  // 2. Sin dirección no hay cotización: es lo primero que se pide. Una entrega
  // sin dirección (solo un teléfono suelto, por ejemplo) espera a tenerla.
  let deliveries = draft.entregas.filter((d) => d.direccionEntrega);
  if (!deliveries.length) {
    if (!progressed && countFields(known) <= (restaurant ? 1 : 0) && conversation.failedAttempts === 0) {
      await save(ctx, draft);
      // Con pedidos en curso, lo que no trae dirección ni pide una moto habla
      // de ellos («Listo», «A-66», «Ya puede pasar el domi»): se responde su
      // estado, no «para hacer el pedido envíame…» (30 veces el 12/12).
      if (reads && !pins.length && !imageIds.length && intent !== "pedir" && intent !== "cotizar") {
        const about = (message.replyTo ? await tripFromQuote(conversation.id, message.replyTo) : null) ?? (await tripFromCodeInText(conversation.id, text));
        if (about || (await openTrips(conversation.id)).length) {
          await answerStatus(conversation, message.phone, about);
          return;
        }
      }
      // Quiere pedir: de una los datos del pedido, sin hacerle creer que
      // primero hay que cotizar. Si solo pregunta el precio, la dirección.
      const reply =
        intent === "cotizar"
          ? `${sure(now, conversation.id)}, envíame la dirección de entrega y te digo cuánto cuesta 🛵`
          : `${sure(now, conversation.id)}, para hacer el pedido envíame:\n${orderDataList(config, restaurant)}`;
      await say(conversation.id, message.phone, reply);
      return;
    }
    if (await countAttempt(ctx, draft, progressed, `${MAX_CLARIFICATION_ATTEMPTS} mensajes seguidos sin dirección de entrega.`, corrected)) {
      await say(conversation.id, message.phone, "Anotado ✅ ¿A qué dirección es la entrega?");
    }
    return;
  }

  // El mensaje con los datos del pedido (la foto, el texto con la dirección):
  // se cita en la primera respuesta y en los avisos que llegan después (la
  // central, el cierre), para que al tocarlo el restaurante llegue al pedido.
  if (!draft.mensajeOrigen) draft.mensajeOrigen = draft.entregas[0]?.mensajeOrigen ?? resume?.id ?? dataMessageId(message);
  const replyTo = originQuote(ctx, draft);

  // Un ticket con dos direcciones para el mismo cliente: antes de ubicar
  // nada, a cuál va. Nunca se mezclan.
  const twoAddresses = draft.entregas.findIndex((d) => d.direccionEntrega && d.direccionAlterna);
  if (twoAddresses !== -1) {
    const d = draft.entregas[twoAddresses];
    await save(ctx, draft);
    await say(
      conversation.id,
      message.phone,
      [placeNote, `En ${fromImage ? "el ticket" : "el pedido"} veo dos direcciones${d.nombreCliente ? ` para ${d.nombreCliente}` : ""} 🤔\n\n*1.* ${fullAddress(d)}\n*2.* ${fullAddress(separateDoor({ direccionEntrega: d.direccionAlterna!, detalleDireccion: null, esConjunto: d.esConjunto }))}\n\n¿A cuál va?`]
        .filter(Boolean)
        .join("\n\n"),
      {
        replyTo,
        buttons: [
          { id: `${ALT_ADDRESS_PREFIX}${twoAddresses}:1`, title: "La 1" },
          { id: `${ALT_ADDRESS_PREFIX}${twoAddresses}:2`, title: "La 2" },
        ],
      },
    );
    return;
  }

  // 3. Ubicar la recogida (si el restaurante no está registrado) y cada
  // dirección de entrega, una sola vez por dirección. Sin ubicación no hay precio.
  let pickupLocation = restaurant?.knownPickupLocation ?? draft.ubicacionRecogida ?? null;
  if (!restaurant?.knownPickupLocation && draft.origenRestaurante && draft.origenRestaurante !== draft.recogidaUbicada) {
    const geocoded = await geocodeAddress(draft.origenRestaurante);
    if (geocoded.kind === "failed" || geocoded.kind === "disabled") {
      await escalateLocationDown(ctx, draft);
      return;
    }
    pickupLocation = geocoded.kind === "found" ? geocoded.location : null;
    draft.ubicacionRecogida = pickupLocation;
    draft.recogidaUbicada = draft.origenRestaurante;
    // Otra recogida: todo se vuelve a medir, también lo que validó el asesor.
    draft.entregas.forEach((d) => Object.assign(d, { cotizacion: null, validadaPorAsesor: false }));
  }
  if (!pickupLocation) {
    const asked = draft.origenRestaurante
      ? `No encuentro «${draft.origenRestaurante}» en el mapa 🗺️ ¿Me escribes la dirección de recogida con el número completo y el barrio?`
      : "¿Desde qué dirección se recoge? (con el número completo y el barrio)";
    if (await countAttempt(ctx, draft, progressed, `${MAX_CLARIFICATION_ATTEMPTS} mensajes seguidos sin dirección de recogida que se pueda ubicar.`, corrected)) {
      await say(conversation.id, message.phone, asked, { replyTo: originQuote(ctx, draft) });
    }
    return;
  }

  // Lo que el mapa no ubique (o si no responde) se le pregunta a la central:
  // si la dirección es válida y cuánto vale.
  if (leftOut.length) {
    await say(conversation.id, message.phone, `Dejo por fuera ${leftOut.map((a) => `«${a}»`).join(" y ")}: la central no la encontró. Si sí va, mándame la dirección corregida o la ubicación.`);
  }
  if (leftBehind) {
    await say(conversation.id, message.phone, `Dejo sin confirmar el pedido a ${leftBehind}: no lo pedí. Si va, toca su botón o cita su mensaje y dime *confirmado*.`);
  }
  if (droppedOrders.length) {
    await say(conversation.id, message.phone, `Listo, dejo por fuera ${droppedOrders.length > 1 ? "los domicilios a" : "el domicilio a"} ${listEs(droppedOrders)} 👍 Si después lo necesitas, cita ese mensaje y escríbeme *confirmado*.`);
  }
  // La central la marcó no válida en «Direcciones»: está segura de que no es una dirección a la
  // que se lleve. No se busca ni se le pregunta otra vez: no hay cobertura hasta allá, y esa
  // entrega no se pide (27/12: a un restaurante se le repetía «no la encontró» y pedía ayuda).
  const noCoverage: number[] = [];
  for (const [i, d] of draft.entregas.entries()) {
    if (d.direccionEntrega && d.direccionEntrega !== d.direccionUbicada && !d.validadaPorAsesor && (await invalidAddress(d.direccionEntrega))) noCoverage.push(i);
  }
  if (noCoverage.length) {
    const refusal = noServiceText(noCoverage.map((i) => `«${fullAddress(draft.entregas[i])}»`));
    draft = { ...draft, entregas: draft.entregas.filter((_, i) => !noCoverage.includes(i)) };
    if (draft.entregas.some((d) => d.direccionEntrega)) await save(ctx, draft);
    else await save(ctx, null);
    await say(conversation.id, message.phone, `${refusal} 🙏`, { replyTo: originQuote(ctx, draft) });
    if (!draft.entregas.some((d) => d.direccionEntrega)) return;
    deliveries = draft.entregas.filter((d) => d.direccionEntrega);
  }
  // La central ya dijo que no encuentra esa dirección y no ha cambiado: no se le pregunta otra vez.
  const stillRejected = deliveries.filter((d) => d.direccionRechazada && d.direccionRechazada === d.direccionEntrega);
  if (stillRejected.length) {
    await save(ctx, draft);
    await say(
      conversation.id,
      message.phone,
      `La central no encontró ${stillRejected.map((d) => `«${fullAddress(d)}»`).join(" ni ")}. Corrígeme la dirección con el número completo y el barrio, o mándame la ubicación. Si ese pedido ya no va, dime «ya no va».`,
      { replyTo: originQuote(ctx, draft) },
    );
    return;
  }

  const notFound: DeliveryDraft[] = [];
  const askNeighborhood: DeliveryDraft[] = [];
  const farOffGrid: DeliveryDraft[] = [];
  let mapDown = false;
  for (const d of deliveries) {
    const unchanged = d.direccionEntrega === d.direccionUbicada;
    if (unchanged && (d.ubicacionEntrega || d.validadaPorAsesor)) continue;
    // Primero el directorio: una dirección ya ubicada, escrita de cualquier forma, no se le vuelve a preguntar a Google.
    const known: GeocodeOutcome | null = mapDown ? null : await knownAddress(d.direccionEntrega!, pickupLocation);
    // Cerca del restaurante primero: un nombre («Unidad Santa Clara») puede ser de varios lugares.
    const geocoded: GeocodeOutcome = known ?? (mapDown ? { kind: "failed" } : await geocodeAddress(d.direccionEntrega!, { near: pickupLocation }));
    // Un punto de Google a kilómetros de donde caen las direcciones parecidas no se usa para cotizar ni se guarda:
    // lo mira la central (el domicilio cobrado sobre un punto malo es plata del restaurante o del domiciliario).
    const farKm = geocoded.kind === "found" && !(known && "trusted" in known && known.trusted) && !geocoded.guessed ? await farFromGrid(d.direccionEntrega!, geocoded.location) : null;
    if (farKm !== null) {
      console.warn(`[direcciones] «${d.direccionEntrega}»: el punto queda a ${farKm.toFixed(1)} km de donde caen las parecidas; pasa a la central`);
      await flagAddress(d.direccionEntrega!, "far");
      await noteLookup({ kind: "not_found" });
      Object.assign(d, { direccionUbicada: null, ubicacionEntrega: null, validadaPorAsesor: false, cotizacion: null, lugarEnMapa: null, ubicadaPorNombre: false });
      farOffGrid.push(d);
      continue;
    }
    if (!known) await rememberGeocode(d.direccionEntrega!, geocoded);
    // Lo que no se ubicó se cuenta abajo, solo si de verdad pasa a la central.
    if ((!mapDown || known) && geocoded.kind !== "not_found") await noteLookup(geocoded, { fromDirectory: !!known });
    if (geocoded.kind !== "found") {
      // Ya se le llevó a esa misma dirección: su punto, o el precio que dio la central. No se vuelve a preguntar.
      const remembered = restaurant && d.direccionEntrega !== PIN_ADDRESS ? await knownDelivery(restaurant.id, d.direccionEntrega!) : null;
      if (remembered?.location || (remembered && remembered.fee > 0)) {
        Object.assign(d, { direccionUbicada: d.direccionEntrega, lugarEnMapa: null, ubicadaPorNombre: false });
        if (remembered.location) Object.assign(d, { ubicacionEntrega: remembered.location, validadaPorAsesor: false, cotizacion: null, ubicadaConPin: false });
        else Object.assign(d, { ubicacionEntrega: null, validadaPorAsesor: true, cotizacion: { precio: remembered.fee, km: null } });
        continue;
      }
      mapDown ||= geocoded.kind === "failed" || geocoded.kind === "disabled";
      // Una calle con su placa y sin barrio que el mapa no ubica: lo primero es pedirle el barrio
      // al restaurante, antes de molestar a la central. Una sola vez por dirección.
      if (geocoded.kind === "not_found" && !hasNeighborhood(d) && d.barrioPreguntado !== d.direccionEntrega) {
        Object.assign(d, { direccionUbicada: null, ubicacionEntrega: null, validadaPorAsesor: false, cotizacion: null, lugarEnMapa: null, ubicadaPorNombre: false });
        askNeighborhood.push(d);
        continue;
      }
      if (geocoded.kind === "not_found") {
        await flagAddress(d.direccionEntrega!, "not_found");
        await noteLookup(geocoded);
      }
      Object.assign(d, { direccionUbicada: null, ubicacionEntrega: null, validadaPorAsesor: false, cotizacion: null, lugarEnMapa: null, ubicadaPorNombre: false });
      notFound.push(d);
      continue;
    }
    // Un enlace de Maps no le dice nada al domiciliario ni al restaurante: queda el nombre del lugar.
    if (mapsLinkIn(d.direccionEntrega)) d.direccionEntrega = geocoded.place ?? MAPS_LINK_ADDRESS;
    d.ubicacionEntrega = geocoded.location;
    d.ubicadaConPin = false;
    d.unidadEnMapa = !!geocoded.unit;
    d.ubicadaPorNombre = !!geocoded.byName;
    d.placaDistinta = !!geocoded.otherPlate;
    d.lugarEnMapa = geocoded.place ?? null;
    // Entre varios lugares con ese nombre se tomó el más cercano: que el restaurante lo confirme.
    if (geocoded.guessed) {
      d.dudas = [...new Set([...(d.dudas ?? []), "direccionEntrega" as const])];
      await flagAddress(d.direccionEntrega!, "guessed");
    }
    if (geocoded.neighborhood) d.barrio = geocoded.neighborhood;
    d.direccionUbicada = d.direccionEntrega;
    d.validadaPorAsesor = false;
    d.cotizacion = null;
  }
  if (askNeighborhood.length) {
    for (const d of askNeighborhood) d.barrioPreguntado = d.direccionEntrega;
    await save(ctx, draft);
    const list = askNeighborhood.map((d) => `«${fullAddress(d)}»`).join(" y ");
    await say(conversation.id, message.phone, `No encuentro ${list} en el mapa 🗺️ ¿De qué barrio es? Escríbemelo, o mándame la ubicación, y la busco otra vez.`, { replyTo: originQuote(ctx, draft) });
    return;
  }
  if (notFound.length || farOffGrid.length) {
    await askAdvisor(ctx, draft, [...notFound, ...farOffGrid], mapDown ? "down" : notFound.length ? "not_found" : "far");
    return;
  }

  // 4. Cotizar lo que no tenga precio. Un precio nuevo siempre se muestra y se
  // confirma, aunque el restaurante ya hubiera confirmado lo anterior. Antes,
  // las zonas de servicio: fuera y lejos no se pide; cerca del borde lo
  // decide la central. Sin zonas cargadas no se restringe nada.
  // Las zonas siempre: el horario de la zona se revisa también en lo que ya
  // tenía precio (cotizado a las 8:55 en una zona que cierra a las 9).
  const zones = await listServiceZones();
  // Torre y apto aunque el mensaje no diga que es un conjunto: la zona es de
  // puras unidades, Google lo dice, o a ese punto ya se llevaron pedidos a una
  // unidad. Si el restaurante dijo que es una casa, no.
  for (const d of deliveries) {
    if (!d.ubicacionEntrega || d.detalleDireccion || d.noEsUnidad) continue;
    d.pideUnidad = unitZoneAt(d.ubicacionEntrega, zones) ? "zona" : d.unidadEnMapa ? "mapa" : (await knownUnitNear(d.ubicacionEntrega)) ? "historial" : null;
  }
  const noService: DeliveryDraft[] = [];
  const byNameOutside: DeliveryDraft[] = [];
  const readOutside: DeliveryDraft[] = [];
  const zoneClosed: { delivery: DeliveryDraft; zone: { name: string; opensAt: string; closesAt: string } }[] = [];
  const noRoute: DeliveryDraft[] = [];
  const nearEdge: NearEdge[] = [];
  let newQuote = false;
  for (const d of deliveries) {
    const closed = closedZoneAt(d.ubicacionEntrega, zones, message.timestamp);
    if (closed) {
      zoneClosed.push({ delivery: d, zone: closed });
      continue;
    }
    if (d.cotizacion) continue;
    const coverage = coverageAt(d.ubicacionEntrega, zones);
    // Ubicada solo por un nombre y fuera de zona: puede ser otro lugar que se
    // llama igual («Santa Clara» de Colseguros). No se dice «no llegamos»: la central lo revisa.
    // Lo mismo si Google la puso con otra placa: puede estar en otra cuadra
    // (10/12: «Calle 46 # 120-36» quedó fuera de zona y el restaurante sabía que sí llegamos).
    if (coverage.kind === "fuera" && (d.ubicadaPorNombre || d.placaDistinta) && !d.validadaPorAsesor) {
      Object.assign(d, { direccionUbicada: null, ubicacionEntrega: null, lugarEnMapa: null, cotizacion: null });
      byNameOutside.push(d);
      continue;
    }
    // Leída de una foto (a mano, borrosa): antes de decir «no llegamos», que el
    // restaurante vea lo que se leyó (3/12: «Carrera 70a» se leyó como otra
    // dirección en El Poblado II y se rechazó).
    if (coverage.kind === "fuera" && d.deFoto && d.fueraPreguntada !== d.direccionEntrega) {
      readOutside.push(d);
      continue;
    }
    if (coverage.kind === "fuera") {
      noService.push(d);
      continue;
    }
    const quote = await quoteDelivery(pickupLocation, d.ubicacionEntrega!, zones, restaurant?.id ?? null);
    if (!quote.routable) {
      noRoute.push(d);
      continue;
    }
    if (quote.precio === null) {
      await escalate(ctx, "La tabla de tarifas por km está vacía: no hay con qué cotizar. Llénala en el portal (Tarifas).");
      return;
    }
    if (coverage.kind === "cerca") {
      nearEdge.push({ delivery: d, zone: coverage.zone, meters: coverage.meters, precio: quote.precio, km: quote.km, fuente: quote.fuente, desglose: quote.desglose });
      continue;
    }
    d.cotizacion = { precio: quote.precio, km: quote.km, fuente: quote.fuente, desglose: quote.desglose };
    newQuote = true;
  }
  if (noRoute.length) {
    await askAdvisor(ctx, draft, noRoute, "no_route");
    return;
  }
  if (byNameOutside.length) {
    await askAdvisor(ctx, draft, byNameOutside, "not_found");
    return;
  }
  if (readOutside.length) {
    for (const d of readOutside) d.fueraPreguntada = d.direccionEntrega;
    await save(ctx, draft);
    const read = readOutside.map((d) => `«${fullAddress(d)}»`).join(" y ");
    const where = [...new Set(readOutside.map(deliveryLabel))].join(" y ");
    await say(conversation.id, message.phone, `En la foto leí ${read}, que me queda en ${where}, fuera de nuestra zona 🤔 ¿Está bien la dirección? Si no, escríbemela como es.`, {
      replyTo: originQuote(ctx, draft),
    });
    return;
  }
  const dropped = [...noService, ...zoneClosed.map((c) => c.delivery)];
  if (dropped.length) draft.entregas = draft.entregas.filter((d) => !dropped.includes(d));
  const closedZones = [...new Map(zoneClosed.map((c) => [c.zone.name, c.zone])).values()];
  const coverageNote = [noServiceText(noService.map(deliveryLabel)), zoneClosedText(closedZones)].filter(Boolean).join("\n\n");
  if (nearEdge.length) {
    await askCoverage(ctx, draft, nearEdge, coverageNote);
    return;
  }
  const quoted = draft.entregas.filter((d) => d.cotizacion);

  if (!quoted.length) {
    await save(ctx, null);
    await say(conversation.id, message.phone, coverageNote, { replyTo });
    return;
  }

  // 5. Se pide la moto solo cuando aceptó el pedido completo tal como se le
  // mostró. Mientras tanto: el precio con lo que falta, o el pedido completo
  // con el botón. Confirmar también acepta los datos dudosos (❓).
  const accepted = confirms && draft.resumenMostrado === summaryOf(quoted);
  if (!accepted) {
    const priceChanged = newQuote || dropped.length > 0;
    // Solo calla si YA se le había mostrado este precio (`before.soloPrecio`) y respondió
    // algo neutro («gracias», «ok»), sin preguntar cobertura ni saludar otra vez.
    if (shouldStaySilentAfterQuote({ hadPriceBefore: !!before.soloPrecio, priceChanged, progressed, query, intent, text })) {
      await save(ctx, draft);
      return;
    }
    // Un «ok», un 👍 o un «gracias» con la pregunta abierta no es un intento: no se le regaña,
    // no suma hacia la central y la pregunta sigue en pie (21/12, L'mangue y Fortaleza).
    if (!priceChanged && !progressed && !corrected && onlyText && !query && intent === null && !resume && !before.resumenMostrado && isBareThanks(text)) {
      await save(ctx, draft);
      return;
    }
    // Retomó un pedido de arriba: se le dice cuál, y sin repetir el precio si falta algo (ya lo vio).
    const retaken = resume ? `Retomé el pedido a ${listEs(draft.entregas.map((d) => d.direccionEntrega ?? deliveryLabel(d)))} ✅` : null;
    const intro = [placeNote, retaken].filter(Boolean).join("\n\n") || undefined;
    const quoteOpts = { config, restaurant, fromImage, coverageNote, withPrice: resume ? false : priceChanged, again: !priceChanged && !progressed && !isJustQuestionMark(text), intro };
    let reply = quoteMessage(draft, quoteOpts);
    // Escribió otra vez: se cotiza ahora; si sigue sin motos, `rejectForDemand` lo marca de nuevo.
    draft.rechazoDemanda = null;
    draft.etapa = "cotizado";
    draft.resumenMostrado = reply.summary ?? null;
    draft.tiempoMostrado = null;
    // Con el pedido completo, el tiempo va antes de confirmar (#160): con más de 40 min no se recibe.
    if (reply.summary) {
      const timing = await pickupTiming(restaurant, pickupLocation, quoted, now);
      if (timing?.promise.kind === "full") {
        await rejectForDemand(ctx, draft, restaurant, timing.arrivalMin, timing.promise.retryMin);
        return;
      }
      if (timing) {
        draft.tiempoMostrado = timing.promise;
        const at = new Date(now.getTime() + timing.promise.minutes * 60_000);
        draft.horaMostrada = at.toISOString();
        reply = quoteMessage(draft, { ...quoteOpts, pickupLine: promiseText(timing.promise, { at, readyInMin: timing.readyInMin }) });
      }
    }
    // Un precio nuevo siempre se muestra, sin contar intentos.
    const reason = reply.summary ? "sin confirmar el servicio" : "sin los datos que faltan";
    if (priceChanged) await save(ctx, draft);
    else if (!isJustQuestionMark(text) && !(await countAttempt(ctx, draft, progressed, `${MAX_CLARIFICATION_ATTEMPTS} mensajes seguidos ${reason}.`, corrected))) return;
    else if (isJustQuestionMark(text)) await save(ctx, draft);
    // Con varias cotizaciones seguidas, un «ya está listo» o un «en 10» sin citar se aplica a la
    // última (15/12). Se le dice a cuál, para que corrija si era otra.
    const onlyAddsToQuote =
      before.etapa === "cotizado" &&
      before.entregas.length === 1 &&
      draft.entregas.length === 1 &&
      !before.entregas[0].telefonoCliente &&
      draft.entregas[0].direccionEntrega === before.entregas[0].direccionEntrega;
    const quoteRef = onlyAddsToQuote ? ` para ${deliveryLabel(draft.entregas[0])}` : "";
    const replyText = !priceChanged && !reply.summary && progressed ? `Anotado ✅${quoteRef}\n\n${reply.text}` : reply.text;
    await say(conversation.id, message.phone, replyText, { replyTo, buttons: reply.buttons });
    return;
  }

  // 6. Aceptado. El tiempo se calcula otra vez (#160): otro pedido pudo
  // llevarse la moto mientras confirmaba. Si empeoró, se le dice antes.
  const shown = draft.tiempoMostrado ?? null;
  // Lo que calcula ahora el engine queda en el viaje, para compararlo con la llegada real (#163).
  const timing = shown ? await pickupTiming(restaurant, pickupLocation, quoted, now) : null;
  // Si subió poco (un rango), se confirma con el tiempo nuevo y se le dice al confirmar.
  let promised = shown;
  let retell = false;
  if (shown) {
    if (timing?.promise.kind === "full") {
      await rejectForDemand(ctx, draft, restaurant, timing.arrivalMin, timing.promise.retryMin);
      return;
    }
    if (timing && promiseGotWorse(shown, timing.promise) && !promiseGotMuchWorse(shown, timing.promise)) {
      promised = timing.promise;
      retell = true;
    } else if (timing && promiseGotWorse(shown, timing.promise)) {
      draft.tiempoMostrado = timing.promise;
      const at = new Date(now.getTime() + timing.promise.minutes * 60_000);
      draft.horaMostrada = at.toISOString();
      await save(ctx, draft);
      const reply = quoteMessage(draft, { config, restaurant, intro: PROMISE_CHANGED_INTRO, pickupLine: promiseText(timing.promise, { at, readyInMin: timing.readyInMin }) });
      await say(conversation.id, message.phone, reply.text, { replyTo, buttons: reply.buttons });
      return;
    }
  }

  // La hora que queda prometida: la que ya se le dijo si confirma enseguida (no se corre por lo que
  // tardó en tocar «Confirmar»); si el tiempo cambió o la hora ya pasó, la de ahora más los minutos.
  const shownAt = shown && !retell && draft.horaMostrada ? new Date(draft.horaMostrada) : null;
  const promisedAt = promised?.kind === "ok" ? (shownAt && shownAt.getTime() > now.getTime() ? shownAt : new Date(now.getTime() + promised.minutes * 60_000)) : null;

  // Un viaje por entrega, y cada uno se despacha. El borrador se reclama de una
  // vez: si otro turno ya lo confirmó, este no crea nada (sin borrador guardado
  // al empezar el turno no hay con qué comparar, y sigue como antes).
  if (conversation.draft) {
    if (!(await claimDraft(conversation.id))) return;
  } else {
    await save(ctx, null);
  }

  // Un número nuevo: su recogida queda guardada con el primer pedido
  // confirmado. Desde el próximo, el bot lo reconoce por su número y ya no la
  // pregunta.
  if (!restaurant && draft.origenRestaurante) {
    const pickup = splitPickup(draft.origenRestaurante, conversation.displayName);
    restaurant = (await saveRestaurant({ phone: message.phone, name: pickup.name, pickupAddress: pickup.address, pickupLocation })).restaurant;
    await say(
      conversation.id,
      message.phone,
      `📌 Guardé tu dirección de recogida: ${pickup.address}. La próxima vez no tienes que enviarla. Si cambia, avísale a la central.`,
    );
  }
  for (const d of quoted) {
    const trip = await createTrip(
      conversation.id,
      { origenRestaurante: restaurant?.name ?? draft.origenRestaurante!, mensajeOrigen: draft.mensajeOrigen ?? null },
      d,
      d.cotizacion!.precio,
      restaurant ? null : { address: draft.origenRestaurante!, location: pickupLocation },
      restaurant,
      promised?.kind === "ok" && promisedAt ? { minutes: promised.minutes, from: new Date(promisedAt.getTime() - promised.minutes * 60_000), estimatedMin: timing?.arrivalMin ?? null } : null,
    );
    // El restaurante siempre queda confirmado y con un tiempo, haya moto
    // libre o no: la espera por eficiencia del despacho no es suya. Con moto
    // ya, un solo mensaje con quién va; sin moto, la confirmación sale ya
    // y quién va llega después (notifyAssigned).
    // Si el tiempo ya se le dijo antes de confirmar, no se repite: solo quién va.
    if (await dispatchTrip(trip.id)) {
      await notifyAssigned(trip.id, { atConfirmation: true, timeShown: !!shown && !retell, promised: promised?.kind === "ok" ? promised : null, promisedAt });
    } else {
      // Sin moto todavía: el engine espera a propósito (que la moto llegue
      // justo cuando la comida esté lista), o la asigna la central. No es una
      // demora por la que pedir disculpas, y no hay moto de la cual decir que
      // viene lejos.
      const estimate = shown && !retell ? null : estimatePickup({ readyAt: trip.readyAt, pickup: trip.pickupLocation ?? null, noCourierYet: true, now: message.timestamp });
      await say(conversation.id, message.phone, confirmedText(trip.code, estimate, null, cop(trip.deliveryFee), { unlocated: !trip.deliveryLocation, address: trip.deliveryAddress, promised: promised?.kind === "ok" ? promised : null, promisedAt }), {
        replyTo: trip.sourceWaMessageId,
        tripId: trip.id,
      });
    }
  }
}
