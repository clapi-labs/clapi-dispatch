import { ERRAND_REASON_PREFIX, isErrandReason } from "./errand";
import { isRemovedCourierReason, REMOVED_COURIER_REASON_PREFIX } from "./fleet-removal";
import { isNewRestaurantReason } from "./new-restaurant";
import { isOtherDayReason, OTHER_DAY_REASON_PREFIX } from "./other-day";
import type { ReturnDebtReason } from "./return-debts";

/**
 * Alertas al celular (docs/INTERVENCION-MANUAL.md, «Alertas al celular»): el
 * texto de cada notificación y las reglas que no dependen de la base. La
 * detección y el envío están en `db/push.ts`.
 */

/**
 * Cuánto necesita a la central lo que se avisa. 🟠 `attention`: alguien
 * requiere atención, hay margen. 🔴 `critical`: emergencia o bloqueo grave en
 * la calle. El service worker (`public/sw.js`) cambia ícono, vibración y si la
 * notificación se queda hasta que la toquen.
 */
export type AlertSeverity = "attention" | "critical";

/** Prefijo del título de cada nivel. */
export const SEVERITY_PREFIX: Record<AlertSeverity, string> = { attention: "⚠️", critical: "🚨" };

/** Lo que recibe el service worker del portal (`public/sw.js`). */
export type PushMessage = {
  severity: AlertSeverity;
  title: string;
  body: string;
  /** Dónde abre el portal al tocarla. Ruta del portal, sin dominio. */
  url: string;
  /** Una por chat o por pedido: la nueva reemplaza a la anterior del mismo
   *  tag en vez de apilarse. También se usa como `Topic` de Web Push, que
   *  hace lo mismo con las que esperan a un celular apagado. */
  tag: string;
  /** Cuándo pasó, en milisegundos. */
  at: number;
  /** Aviso de pedido al domiciliario: suena largo y se queda hasta que lo toque. */
  order?: boolean;
};

/** La razón que queda cuando alguien de la central toma el chat por su cuenta
 *  («Intervenir»): ese chat no pide ayuda, ya hay alguien en él. */
export const TAKEOVER_REASON = "Un operador tomó la conversación.";

/** Lo que pasó hace más de esto ya no se avisa: al encender las alertas por
 *  primera vez, o si el servidor estuvo caído, no llueven avisos viejos. */
export const ALERT_FRESH_MS = 10 * 60 * 1000;

/** Sin conexión, el servicio de notificaciones guarda el aviso hasta este
 *  tiempo (segundos). Más tarde ya no sirve: se ve en el portal. */
export const ALERT_TTL_S = 15 * 60;

export function isFresh(at: Date, now = new Date()): boolean {
  return now.getTime() - at.getTime() <= ALERT_FRESH_MS;
}

/** Cuánto dura una sesión del portal, en segundos. */
export const SESSION_HOURS_BROWSER = 12;
export const SESSION_DAYS_INSTALLED = 30;

export function sessionMaxAge(installed: boolean): number {
  return installed ? SESSION_DAYS_INSTALLED * 24 * 60 * 60 : SESSION_HOURS_BROWSER * 60 * 60;
}

const MAX_BODY = 160;

function clip(text: string, max = MAX_BODY): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

function digits(phone: string): string {
  const d = phone.replace(/\D/g, "");
  return d.length <= 10 ? `57${d}` : d;
}

/** Como lo muestra el portal: +57 300 123 4567. */
export function formatPhoneCO(phone: string): string {
  const d = digits(phone);
  return d.length === 12 && d.startsWith("57") ? `+57 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : phone;
}

/** Minutos tras el último mensaje de la central en que el chat no vuelve a
 *  avisar: ya hay alguien atendiéndolo y un «ok gracias» no es una alerta. */
export const CHAT_HELP_COOLDOWN_MIN = 5;

/** Un chat empezó a pedir ayuda a la central. Si es de un motorizado (accidente,
 *  varada, robo, pedido dañado…) es rojo; si es de un restaurante, naranja. */
export function chatHelpMessage(chat: {
  id: number;
  phone: string;
  /** El nombre de Flota si es un motorizado; si no, el del restaurante o el de su WhatsApp. */
  name: string | null;
  reason: string | null;
  lastText: string | null;
  at: Date;
  /** El chat es de un motorizado registrado. */
  courier?: boolean;
}): PushMessage {
  const who = chat.name?.trim() || formatPhoneCO(chat.phone);
  const why = chat.reason?.trim() || chat.lastText?.trim() || "Escribió y espera respuesta.";
  const severity: AlertSeverity = chat.courier ? "critical" : "attention";
  // Un encargo (comprar o traer algo) lo coordina la central: se anuncia como tal, con lo que pidió.
  const errand = !chat.courier && isErrandReason(chat.reason);
  // Un domiciliario que la central quitó de la flota escribió: pide volver.
  const removed = !chat.courier && isRemovedCourierReason(chat.reason);
  // Un número que no está registrado escribió: un restaurante nuevo que la central registra.
  const fresh = !chat.courier && isNewRestaurantReason(chat.reason);
  // Pidió para otro día: la central lo programa con el restaurante.
  const otherDay = !chat.courier && isOtherDayReason(chat.reason);
  return {
    severity,
    title: errand
      ? `🛍️ Encargo · ${who}`
      : removed
        ? `🛵 Quiere volver a la flota · ${who}`
        : fresh
          ? `🆕 Restaurante nuevo · ${who}`
          : otherDay
            ? `📅 Pedido para otro día · ${who}`
            : `${SEVERITY_PREFIX[severity]} ${who} pide ayuda`,
    body: clip(
      errand
        ? why.slice(ERRAND_REASON_PREFIX.length).trim()
        : removed
          ? why.slice(REMOVED_COURIER_REASON_PREFIX.length).trim()
          : fresh
            ? `Escribió: «${chat.lastText?.trim() || "hola"}». Regístralo en Restaurantes y devuélvele el chat al bot.`
            : otherDay
              ? `${why.slice(OTHER_DAY_REASON_PREFIX.length).trim()} Prográmalo con el restaurante.`
              : why,
    ),
    // El mismo enlace que usa el portal para abrir un chat por su número.
    url: `/conversaciones#tel=${digits(chat.phone)}`,
    tag: `chat-${chat.id}`,
    at: chat.at.getTime(),
  };
}

/** Un motorizado quedó en «Pausado» desde Flota: así se marca una emergencia. */
export function courierEmergencyMessage(courier: { id: number; name: string; at: Date }): PushMessage {
  return {
    severity: "critical",
    title: `${SEVERITY_PREFIX.critical} Emergencia · ${courier.name}`,
    body: "Está marcado en pausa en Flota. Llámalo.",
    url: "/flota",
    tag: `emergencia-${courier.id}`,
    at: courier.at.getTime(),
  };
}

/** El domiciliario avisó que el cliente no contesta: urgente, porque ahora lo
 *  resuelve la central (el bot ya no le escribe al restaurante). */
export function customerNoAnswerMessage(trip: { id: number; code: string; courierName: string; deliveryAddress: string; at: Date }): PushMessage {
  return {
    severity: "critical",
    title: `${SEVERITY_PREFIX.critical} Cliente no contesta · ${trip.code}`,
    body: clip(`${trip.courierName} espera en ${trip.deliveryAddress}. Habla con el restaurante y decide: si no lo recibe, cancela con «El cliente no recibió el pedido».`),
    url: `/viajes#pedido=${trip.id}`,
    tag: `pedido-${trip.id}`,
    at: trip.at.getTime(),
  };
}

/**
 * La moto no ha dicho que va (#47): no leyó el pedido ni respondió el
 * recordatorio, o lo leyó y no respondió. No es que vaya tarde: es que no
 * sabemos si ya salió, y la central decide si la llama o se lo pasa a otra.
 */
export function courierSilentMessage(trip: { id: number; code: string; courierName: string; restaurant: string; read: boolean; minutes: number; at: Date }): PushMessage {
  const what = trip.read ? `leyó el pedido hace ${trip.minutes} min y no responde` : `hace ${trip.minutes} min no lee el pedido ni responde`;
  return {
    severity: "attention",
    title: `${SEVERITY_PREFIX.attention} ¿Va en camino? · ${trip.code}`,
    body: clip(`No sabemos si ${trip.courierName} ya va por el ${trip.code} (${trip.restaurant}): ${what}. Llámalo o pásaselo a otra moto.`),
    url: `/viajes#pedido=${trip.id}`,
    tag: `pedido-${trip.id}`,
    at: trip.at.getTime(),
  };
}

/** Lleva pedidos y no manda ubicación (#36): al motorizado ya le escribió el bot. */
export function courierGpsLostMessage(c: { id: number; name: string; codes: string[]; since: string; at: Date }): PushMessage {
  const codes = c.codes.length === 1 ? `el ${c.codes[0]}` : c.codes.slice(0, -1).join(", ") + ` y ${c.codes.at(-1)}`;
  return {
    severity: "attention",
    title: `${SEVERITY_PREFIX.attention} Sin GPS · ${c.name}`,
    body: clip(`Lleva ${codes} y no manda ubicación desde las ${c.since}. Ya le escribimos para que prenda Traccar; si no responde, llámalo.`),
    url: "/flota",
    tag: `gps-${c.id}`,
    at: c.at.getTime(),
  };
}

/** La moto sigue sin recoger pasado el tiempo. */
export function pickupLateMessage(trip: { id: number; code: string; courierName: string; restaurant: string; at: Date }): PushMessage {
  return {
    severity: "critical",
    title: `${SEVERITY_PREFIX.critical} Moto no recoge · ${trip.code}`,
    body: clip(`${trip.courierName} no ha recogido en ${trip.restaurant}.`),
    url: `/viajes#pedido=${trip.id}`,
    tag: `pedido-${trip.id}`,
    at: trip.at.getTime(),
  };
}

/** La entrega, o la devolución de un pedido no entregado, lleva demasiado. */
export function deliveryStalledMessage(trip: {
  id: number;
  code: string;
  courierName: string;
  deliveryAddress: string;
  returning: boolean;
  minutes: number;
  at: Date;
}): PushMessage {
  return {
    severity: "critical",
    title: `${SEVERITY_PREFIX.critical} ${trip.returning ? "Devolución estancada" : "Entrega estancada"} · ${trip.code}`,
    body: clip(
      trip.returning
        ? `${trip.courierName} lleva más de ${trip.minutes} min devolviendo el pedido.`
        : `${trip.courierName} lleva más de ${trip.minutes} min con el pedido para ${trip.deliveryAddress}.`,
    ),
    url: `/viajes#pedido=${trip.id}`,
    tag: `pedido-${trip.id}`,
    at: trip.at.getTime(),
  };
}

type Stamp = Date | string | null | undefined;

const minutes = (m: number) => m * 60_000;
const time = (t: Stamp) => (t ? new Date(t).getTime() : null);

export type TripBlockageInput = {
  status: string;
  assignedAt: Stamp;
  readyAt?: Stamp;
  pickedUpAt?: Stamp;
  customerWaitAt?: Stamp;
  undeliveredAt?: Stamp;
  deliveredAt?: Stamp;
};

/** Minutos que espera el aviso al celular de una recogida tarde después de
 *  que el tablero la pone en rojo: en ese rato la moto recibe su recordatorio
 *  y casi siempre lo resuelve sola (14/12: 36 avisos de recogida tarde). */
export const PICKUP_PUSH_EXTRA_MIN = 5;

export type TripBlockageConfig = { pickupLateMinutes: number; deliveryAlertMinutes: number; returnAlertMinutes: number };

export type TripBlockage = { kind: "customer_no_answer" | "pickup_late" | "delivery_late" | "return_late"; at: Date };

/**
 * Los bloqueos reales de un viaje con moto, y desde cuándo. Llegan al
 * celular, igual que el «Voy en camino» sin tocar (`courier_silent` en
 * db/push.ts); salir de la entrega sin marcarla se ve en la tarjeta del tablero.
 */
export function tripBlockage(t: TripBlockageInput, c: TripBlockageConfig): TripBlockage | null {
  if (t.status !== "assigned" && t.status !== "en_route") return null;
  if (t.deliveredAt) return null;
  // Pasada la espera, el pedido vuelve: `customerWaitAt` sigue puesto, pero ya
  // no es un cliente que no contesta sino una devolución en curso.
  const undeliveredAt = time(t.undeliveredAt);
  if (undeliveredAt !== null) return { kind: "return_late", at: new Date(undeliveredAt + minutes(c.returnAlertMinutes)) };
  const customerWaitAt = time(t.customerWaitAt);
  if (t.status === "en_route" && customerWaitAt !== null) return { kind: "customer_no_answer", at: new Date(customerWaitAt) };
  const pickedUpAt = time(t.pickedUpAt);
  if (pickedUpAt !== null) return { kind: "delivery_late", at: new Date(pickedUpAt + minutes(c.deliveryAlertMinutes)) };
  // Igual que `pickupLateAt` (phase.ts): desde la hora de listo, o desde la asignación si fue más tarde.
  const base = Math.max(time(t.assignedAt) ?? 0, time(t.readyAt) ?? 0);
  return { kind: "pickup_late", at: new Date(base + minutes(c.pickupLateMinutes)) };
}

/** Cuánto después de la hora que el engine planeó para despachar un pedido sin
 *  moto deja de ser «espera a propósito» y pasa a ser un problema. */
export const PLANNED_DISPATCH_GRACE_MIN = 3;

/**
 * Desde cuándo un pedido confirmado sin moto es un problema. El engine asigna
 * cerca de la hora de listo (espera a propósito), así que un pedido para dentro
 * de 40 minutos sin moto es normal: cuenta `minutes` antes de que la comida
 * esté lista, y nunca antes de `minutes` después de crearlo.
 *
 * Con un plan del engine (`dispatchAt`: moto elegida y hora a la que la
 * despacha) no hay problema mientras esa hora no llegue: la alerta cuenta
 * desde ahí, con un margen (`PLANNED_DISPATCH_GRACE_MIN`). El engine despacha
 * justo antes de `listo − minutes`, así que sin esto la alerta sonaba siempre
 * un minuto antes de que asignara (18/12: las 8 «Sin domiciliario» del día
 * fueron falsas). Sin plan (no hay moto, el engine cayó o está en manual) vale
 * la regla de siempre.
 */
export function unassignedAlertAt(trip: { createdAt: Stamp; readyAt?: Stamp; dispatchAt?: Stamp }, minutesBefore: number): Date {
  const created = time(trip.createdAt) ?? 0;
  const planned = time(trip.dispatchAt);
  if (planned !== null) return new Date(Math.max(created + minutes(minutesBefore), planned + minutes(PLANNED_DISPATCH_GRACE_MIN)));
  const ready = time(trip.readyAt) ?? created;
  return new Date(Math.max(created + minutes(minutesBefore), ready - minutes(minutesBefore)));
}

/** Un pedido confirmado sigue sin domiciliario (cualquiera sea la causa: sin
 *  motos libres, sin punto en el mapa y nadie libre, una falla del engine). */
export function unassignedMessage(trip: { id: number; code: string; restaurant: string; deliveryAddress: string; at: Date }): PushMessage {
  return {
    severity: "critical",
    title: `${SEVERITY_PREFIX.critical} Sin domiciliario · ${trip.code}`,
    body: clip(`${trip.restaurant} → ${trip.deliveryAddress}. Asígnalo en Viajes.`),
    url: `/viajes#pedido=${trip.id}`,
    tag: `pedido-${trip.id}`,
    at: trip.at.getTime(),
  };
}

/** Una consulta del bot (dirección o cobertura) lleva demasiado sin respuesta
 *  de la central, y el restaurante espera. */
export function advisorQueryLateMessage(chat: { id: number; phone: string; name: string | null; minutes: number; at: Date }): PushMessage {
  const who = chat.name?.trim() || `+${digits(chat.phone)}`;
  return {
    severity: "critical",
    title: `${SEVERITY_PREFIX.critical} Consulta sin responder · ${who}`,
    body: clip(`Lleva ${chat.minutes} min esperando que la central confirme la dirección.`),
    url: `/conversaciones#tel=${digits(chat.phone)}`,
    tag: `consulta-${chat.id}`,
    at: chat.at.getTime(),
  };
}

/** Un datáfono lleva demasiado afuera desde que se entregó su pedido
 *  (pendientes de regreso). Solo avisa la demora: no cambia la asignación. */
export function datafonoLateMessage(debt: { id: number; courierName: string; restaurant: string; tripCode: string | null; minutes: number; at: Date }): PushMessage {
  return {
    severity: "attention",
    title: `${SEVERITY_PREFIX.attention} Datáfono sin devolver · ${debt.restaurant}`,
    body: clip(`${debt.courierName} lo tiene hace más de ${debt.minutes} min${debt.tripCode ? ` (${debt.tripCode})` : ""}.`),
    url: "/pendientes",
    tag: `datafono-${debt.id}`,
    at: debt.at.getTime(),
  };
}

/** Un restaurante reclamó su plata o su datáfono y requiere a la central (#61). */
export function debtClaimMessage(claim: {
  id: number;
  restaurant: string;
  reason: ReturnDebtReason | null;
  closing: boolean;
  why: string;
  at: Date;
}): PushMessage {
  const what = claim.reason === "datafono" ? "datáfono" : claim.reason === "plata" ? "plata" : claim.reason === "pedido" ? "pedido" : "pendiente";
  return {
    severity: "attention",
    title: `${SEVERITY_PREFIX.attention} Reclamo de ${what} · ${claim.restaurant}${claim.closing ? " (cierra)" : ""}`,
    body: clip(claim.why),
    url: "/pendientes",
    tag: `reclamo-${claim.id}`,
    at: claim.at.getTime(),
  };
}

/** A la hora límite del restaurante todavía hay un datáfono afuera (#61). */
export function datafonoClosingMessage(debt: {
  id: number;
  courierName: string;
  restaurant: string;
  tripCode: string | null;
  deadline: string;
  at: Date;
}): PushMessage {
  return {
    severity: "attention",
    title: `${SEVERITY_PREFIX.attention} Datáfono afuera al cierre · ${debt.restaurant}`,
    body: clip(`${debt.courierName} todavía tiene el datáfono${debt.tripCode ? ` (${debt.tripCode})` : ""} y cerró a las ${debt.deadline}.`),
    url: "/pendientes",
    tag: `datafono-cierre-${debt.id}`,
    at: debt.at.getTime(),
  };
}

/** El aviso de prueba que se manda desde el portal al activar las alertas. */
export function testMessage(now = new Date()): PushMessage {
  return {
    severity: "attention",
    title: `${SEVERITY_PREFIX.attention} Alertas activas`,
    body: "Así te llegan los avisos del portal: chats que piden ayuda, motos que no recogen o no entregan, y datáfonos sin devolver. 🚨 es una emergencia.",
    url: "/alertas",
    tag: "prueba",
    at: now.getTime(),
  };
}

/** Para reconocer cada sesión en la lista: «iPhone · Safari», «Android · Chrome». */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Macintosh|Mac OS X/.test(ua)
            ? "Mac"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  const browser = /EdgA?\//.test(ua)
    ? "Edge"
    : /SamsungBrowser\//.test(ua)
      ? "Samsung Internet"
      : /(Firefox|FxiOS)\//.test(ua)
        ? "Firefox"
        : /(Chrome|CriOS)\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "";
  return [os, browser].filter(Boolean).join(" · ") || "Navegador";
}

/** El `Topic` de Web Push solo admite hasta 32 caracteres de base64url. */
export function pushTopic(tag: string): string {
  return tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
}
