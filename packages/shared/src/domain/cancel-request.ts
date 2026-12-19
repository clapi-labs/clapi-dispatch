/**
 * El restaurante pide cancelar un pedido ya creado («me lo cancelas?»,
 * «cancélame el A-57», «el cliente canceló»). Si la moto no lo ha recogido, el
 * bot lo cancela; si ya lo recogió, le pasa el pedido a la central para
 * coordinar la devolución, y le confirma al restaurante que ya le avisó.
 *
 * Esto es la red de seguridad en código, como `errand.ts`: el modelo marca el
 * resto (`cancelar` en el prompt de extracción). Ojo: en Colombia «cancelar»
 * también es pagar («el cliente cancela en efectivo», «cancela con billete de
 * 50»), y eso no es una cancelación.
 */

const norm = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");

const PATTERNS: RegExp[] = [
  // «me lo cancelas», «nos la cancelan»
  /\b(?:me|nos)\s+(?:lo|la|los|las)\s+cancel(?:a|as|an|e|en|arias?|arian)\b/,
  // «cancélame», «cancélenme», «cancelarme», «cancélamelo»
  /\bcancel(?:a|e|en|ar)(?:me|nos)(?:lo|la|los|las)?\b/,
  // «cancélalo», «cancelarlo», «cancélenla»
  /\bcancel(?:a|e|en|ar|as)(?:lo|la|los|las)\b/,
  // «cancela el pedido», «cancelen ese domi», «anula el A-57», «cancelar el servicio»
  /\b(?:cancel(?:a|as|e|en|ar|amos)|anul(?:a|as|e|en|ar))\s+(?:(?:el|ese|este|mi|la|esa|esta)\s+)?(?:pedido|servicio|domi|domicilio|moto|orden|envio|[a-z]-?\s?\d{1,4}\b)/,
  // «j-29 cancele», «K-40 cancelen porfa»: el código antes del verbo
  /\b[a-z]-?\d{1,4}\s+(?:(?:porfa|por favor)\s+)?(?:cancel(?:a|e|en|ar)|anul(?:a|e|en|ar))\b/,
  // «el cliente canceló», «el cliente ya lo canceló», «quedó cancelado»
  /\bel cliente\s+(?:ya\s+)?(?:lo\s+|la\s+)?cancelo\b|\b(?:queda|quedo|esta|fue)\s+cancelad[oa]\b/,
];

/** «cancela en efectivo», «cancela con billete de 50», «ya canceló por Nequi»,
 *  «le cancela al domi», «que lo venga a cancelar», «cancelar la cuenta»: pagar,
 *  no cancelar. El domiciliario que «venga a cancelar» va a cobrar (Benditarepa,
 *  18/12: «que lo venga a cancelar» canceló otro pedido). */
const PAYING = /cancel\w*\s+(?:\S+\s+){0,3}?(?:efectivo|tarjeta|transferencia|nequi|daviplata|bancolombia|billete|datafono|\$|\d)|cancel\w*\s+(?:al|el)\s+(?:domi|domiciliario|valor|total)\b|cancel\w*\s+(?:cuando|contra)\b|\b(?:veni\w*|veng\w*|pas[ea]\w*|llegu\w*|arrim\w*)\s+(?:(?:a|para)\s+)?cancel\w*|cancel\w*\s+(?:la\s+)?cuenta\b/;

/** «Cancelar sólo los artículos agotados» (nota de un ticket): no es el pedido. */
const NOT_THE_ORDER = /cancel\w*\s+(?:(?:solo|solamente|unicamente)\s+)?(?:(?:los|las|el|la)\s+)?(?:articulos?|productos?|items?|platos?|agotad[oa]s?)\b/;

/**
 * «Te cancelo por transferencia» (B-10, 12/12): «cancelar» como pagar, o una
 * nota del ticket. Ni el modelo ni el texto lo cuentan como cancelar el pedido.
 */
export function mentionsCancelNotAsOrder(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const text = norm(raw);
  return PAYING.test(text) || NOT_THE_ORDER.test(text);
}

/** Si el texto pide, sin duda, cancelar un pedido. */
export function looksLikeCancelRequest(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const text = norm(raw);
  if (PAYING.test(text) || NOT_THE_ORDER.test(text)) return false;
  return PATTERNS.some((p) => p.test(text));
}

const codesText = (codes: string[]) => (codes.length <= 1 ? codes.join("") : `${codes.slice(0, -1).join(", ")} y ${codes.at(-1)}`);

/** Con qué empieza el motivo de un chat que pidió cancelar: al cancelarlo desde
 *  el portal, el chat vuelve al bot (`cancelTrip`). */
export const CANCEL_REQUEST_REASON_PREFIX = "Pidió cancelar";

/** El motivo del chat que pasa a la central. */
export function cancelReason(codes: string[]): string {
  if (codes.length === 1) return `Pidió cancelar el pedido ${codes[0]}.`;
  return `Pidió cancelar un pedido sin decir cuál: tiene abiertos ${codesText(codes)}.`;
}

/** Lo que se le responde al restaurante cuando pasa a la central: la moto ya
 *  lo recogió (hay que coordinar la devolución), o no dijo cuál. */
export function cancelReceivedText(codes: string[]): string {
  if (codes.length === 1) return `Recibido. El domiciliario ya recogió el ${codes[0]}: le paso a la central para coordinar la devolución. Ya te confirmamos.`;
  return `Recibido. Tienes abiertos ${codesText(codes)}: le paso a la central para que cancele el que es. Ya te confirmamos.`;
}

/** Los botones de «¿Confirmas que quieres cancelar?»: `cancelar:<viaje>` y
 *  `mantener:<viaje>`. Llevan el viaje en el id, así la respuesta sabe de cuál
 *  pedido habla sin guardar nada. */
export const CANCEL_CONFIRM_PREFIX = "cancelar:";
export const CANCEL_KEEP_PREFIX = "mantener:";

/** Con qué empieza la pregunta: así se reconoce, como último mensaje del bot,
 *  para leer un «sí» o un «no» escrito en vez de tocar el botón. */
export const CANCEL_ASK_PREFIX = "¿Confirmas que quieres cancelar el";

/** La pregunta antes de cancelar: una cancelación nunca es inmediata. Si la
 *  moto ya lo recogió, se le dice que pasa a la central y no se cancela solo. */
export function cancelAskText(code: string, pickedUp: boolean): string {
  const tail = pickedUp ? "El domiciliario ya lo recogió: si confirmas, le paso a la central para coordinar la devolución." : "Si confirmas, se cancela y le aviso al domiciliario.";
  return `${CANCEL_ASK_PREFIX} ${code}? ${tail}`;
}

/** Lo que se le responde al tocar «No, mantenerlo». */
export function cancelKeptText(code: string): string {
  return `Listo, el ${code} sigue en pie 👍`;
}

const plainReply = (raw: string) =>
  norm(raw)
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const YES_CANCEL = /^(?:si+|sip|claro|dale|de una|confirmo|confirmado|afirmativo|cancela(?:lo|la)?|cancelar(?:lo|la)?|cancelen(?:lo|la)?|si cancel\w*|si lo cancel\w*)(?:\s+(?:porfa|por favor|gracias|seguro|el pedido|lo|la|cancelalo|cancelen))*$/;
const NO_CANCEL = /^(?:(?:no+|nop|nel)(?:\s+(?:cancel\w*|lo|la|gracias|porfa|por favor|todavia|aun|siga|mantener|mantengas|se))*|mejor no|dejalo(?: asi)?|dejelo(?: asi)?|mantenlo|mantenerlo|que siga|sigue)$/;

/** Respuesta escrita a «¿Confirmas que quieres cancelar?»: «sí», «cancélalo», «dale». */
export function confirmsCancel(raw: string | null | undefined): boolean {
  return !!raw?.trim() && YES_CANCEL.test(plainReply(raw));
}

/** «No», «no cancelar», «mejor no», «déjalo así». */
export function keepsOrder(raw: string | null | undefined): boolean {
  return !!raw?.trim() && NO_CANCEL.test(plainReply(raw));
}

/**
 * «ya no gracias», «olvídalo», «olvidar pedido», «mejor no», «cancélalo»: el restaurante
 * desiste de lo que se estaba armando o cotizando (todavía no hay viaje). Solo
 * en un mensaje corto y sin números: «ya no es para la 10, es para la 12» es
 * una corrección, no desistir.
 */
const LEAD = String.raw`^(?:(?:no+|nono|ah|ok|bueno|listo|vale|uy)\s+)*`;
const DROP = new RegExp(
  `${LEAD}(?:ya no|mejor no|no gracias|ya no gracias|olvidalo|olvidelo|olvida(?:lo)? eso|olvidar|olvida(?: el| ese| este)? (?:pedido|domicilio|domi)|dejalo|dejelo|dejalo asi|dejemoslo asi|dejemos asi|no importa|no lo necesito|ya no lo necesito|ya no se necesita|ya no va|no va)\\b`,
);
/** «cancélalo», «cancela eso porfa»: solo o con palabras de relleno, nunca
 *  «cancela en efectivo» (pagar). */
const DROP_CANCEL = new RegExp(`${LEAD}(?:cancela(?:lo|la)?|cancelemos|anula(?:lo|la)?)(?:\\s+(?:eso|todo|porfa|por favor|gracias|mejor|la cotizacion|el pedido|ese pedido))*$`);

/** «lo cancelaron», «CANCELADO», «Este no, pedido cancelado», «ese tampoco»
 *  (13/12: Súper Droguería, Bellamia y Dar Fresas terminaron en la central). */
const CANCELLED = /(?:^|\s)(?:lo|la|los|las|me lo|me la|nos lo)\s+cancelaron\b|^(?:no\s+)?(?:senor\s+)?(?:pedido\s+)?cancelad[oa]s?$|\bpedido\s+cancelado\b|^(?:no\s+)?(?:este|ese|esta|esa)\s+(?:no|tampoco)(?:\s+(?:va|sale|gracias))?$/;

export function looksLikeDropDraft(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const text = norm(raw)
    .replace(/[^a-z\s]/g, (c) => (/\d/.test(c) ? c : " "))
    .replace(/\s+/g, " ")
    .trim();
  if (/\d/.test(text) || text.split(" ").length > 7 || PAYING.test(text)) return false;
  return DROP.test(text) || DROP_CANCEL.test(text) || CANCELLED.test(text);
}

/** Lo que se le responde: no se pidió ninguna moto. */
export const DRAFT_DROPPED_TEXT = "Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.";
