/**
 * Mensajes del restaurante que no son un pedido y tienen su propia respuesta
 * (piloto, 10/12): pedir el número del domiciliario, y la respuesta automática
 * de su WhatsApp Business.
 */

/** Minúsculas, sin tildes ni signos. */
function plain(raw: string) {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CONTACT = String.raw`(?:numero|celular|cel|telefono|whatsapp|wsp|wpp|contacto)`;
const COURIER = String.raw`(?:domi|domis|domiciliario|domiciliaria|moto|motorizado|mensajero)`;
/** «me regalan el número de Aleja», «pásame el cel del domi», «¿cuál es el número del domiciliario?». */
const ASKS_FOR = new RegExp(
  String.raw`\b(?:regal\w*|pas(?:a|e|en|ame|ale|enme|ar)\w*|da(?:me|nos|le)?|den(?:me|nos)?|env\w*|mand\w*|compart\w*|cual es|tiene[sn]?|me (?:das|dan))\b.*\b${CONTACT}\s+(?:del|de la|de|d)\s+(?!(?:el |la )?(?:cliente|clienta|restaurante|local)\b)\w+`,
);
const NAMES_COURIER = new RegExp(String.raw`\b${CONTACT}\s+(?:del|de la|de)\s+(?:la\s+|el\s+)?${COURIER}\b`);

/**
 * Pide el número del domiciliario (Delicias, 10/12: «ME REGALAN EL NUMERO DE
 * ALEJA PORFA» quedó sin respuesta). El número no se da: la agencia es la
 * intermediaria. Un mensaje con dígitos está dando un número, no pidiéndolo.
 */
export function asksCourierPhone(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const t = plain(raw);
  if (/\d{4,}/.test(t)) return false;
  return ASKS_FOR.test(t) || NAMES_COURIER.test(t);
}

/** Lo que se le responde: el chat pasa a la central, que le lleva el recado. */
export const COURIER_PHONE_TEXT = "Por seguridad no compartimos el número del domiciliario. Dime qué le quieres decir y la central se lo hace llegar ya mismo.";

/** El motivo del chat que pasa a la central. */
export function courierPhoneReason(text: string): string {
  const said = text.replace(/\s+/g, " ").trim();
  return `Pide el número del domiciliario («${said.length > 80 ? `${said.slice(0, 79)}…` : said}»). No se lo des: pregúntale qué necesita y pásale el recado.`;
}

/** Frases de las respuestas automáticas de WhatsApp Business. */
const AUTO_REPLY =
  /\b(?:gracias por (?:comunicarte|comunicarse|escribirnos|escribir|contactarnos|tu mensaje)|en este momento no (?:estamos disponibles|podemos atender\w*|nos encontramos)|nuestro horario de atencion|te (?:responderemos|contestaremos|atenderemos) (?:lo antes posible|pronto|en breve)|mensaje automatico|respuesta automatica|fuera de (?:nuestro )?horario de atencion)\b/;

/**
 * La respuesta automática del WhatsApp del restaurante («¡Hola! Gracias por
 * comunicarte con las delicias de Isa. En este momento no estamos
 * disponibles…»). No se responde: contestarle arma un ida y vuelta de
 * respuestas automáticas (Delicias, 10/12, a la 01:08).
 */
export function looksLikeAutoReply(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  return AUTO_REPLY.test(plain(raw));
}

/**
 * Pide ayuda o un asesor, sin más («Ayuda», «hola necesito ayuda», «me ayudan
 * porfa», «necesito un asesor»). Corner, 18/12: con un pedido a medias, «Ayuda»
 * quedó como el nombre del cliente («👤 Ayuda») y la central nunca se enteró; antes,
 * «ayuda» y «hola necesito ayuda» no recibieron respuesta. Solo si el mensaje
 * es eso: «me ayudas con un domi para la calle 5» es un pedido.
 */
const HELP_REQUEST = new RegExp(
  String.raw`^(?:(?:hola|buenas|buenos dias|buenas tardes|buenas noches)\s+)*(?:(?:por favor|porfa|porfavor)\s+)?(?:` +
    [
      "ayuda",
      "ayudame",
      "ayudenme",
      "necesito ayuda",
      "necesitamos ayuda",
      "necesito (?:un|una) (?:asesor|asesora|persona|ayuda|favor)",
      "me (?:ayudan|ayudas|pueden ayudar|puedes ayudar|colaboran|colaboras)",
      "(?:un|una) asesor(?:a)?",
      "asesor(?:a)?",
    ].join("|") +
    String.raw`)(?:\s+(?:por favor|porfa|porfavor|gracias|urgente|ya))*$`,
);

export function asksForHelp(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const t = plain(raw);
  return t.split(" ").length <= 7 && HELP_REQUEST.test(t);
}

/** Lo que se le responde: el chat pasa a la central, con el pedido a medias guardado. */
export const HELP_REQUEST_TEXT = "Ya le aviso a la central para que te ayude 🙏";

export function helpRequestReason(text: string): string {
  const said = text.replace(/\s+/g, " ").trim();
  return `Pide ayuda («${said.length > 80 ? `${said.slice(0, 79)}…` : said}»). Escríbele para saber qué necesita; lo que estaba armando se guardó.`;
}

const COURIER_WORD = /\b(?:domi|domis|domiciliario|domiciliaria|mensajero|mensajera|companero|companera|motorizado|moto)\b/;
const ORDER_CODE = /(?<![a-z0-9])[a-z]\s?-\s?\d{1,3}(?![a-z0-9])/;
/** «avísale», «dile», «avisándole», «mándale»: le pide a la agencia decirle algo a la moto. */
const TELL_VERB = /\b(?:avis(?:ale|ele|arle|arles|andole|enle)|dile|digale|decirle|diciendole|comunic\w*le|mandale|mandele|pidele|pidale|recuerdale|recuerdele|llamal[ae]|llamele)\b/;
/** «que arrime», «que venga a pagar», «se le olvidó»: lo que se quiere que haga. */
const WANTS_COURIER_TO = /\bque (?:lo |la )?(?:arrime|pase|venga|vuelva|regrese|llegue|suba|baje|espere|llame|recoja|traiga|lleve|devuelva|pague|cobre|se acerque)\b|\b(?:venga|vengan|venir|vuelva|pase|pasar|arrime|arrimar) a (?:pagar|cancelar|cobrar|recoger|cobrarlo|pagarlo)\b|\bse le olvido\b/;

/**
 * Un recado para el domiciliario («avísale al compañero del I-27 que arrime al
 * restaurante», «que lo venga a cancelar»). El bot no puede llevarlo: pasa a la
 * central, aunque el pedido ya figure entregado (Benditarepa, 17 y 18/12: solo
 * recibió «entregado a las 19:49» y el recado se perdió).
 */
export function asksCourierMessage(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const t = plain(raw);
  if (t.split(" ").length > 40) return false;
  const aboutCourier = COURIER_WORD.test(t);
  const hasCode = ORDER_CODE.test(raw.toLowerCase());
  if (!aboutCourier && !hasCode) return false;
  // «Avísame cuando llegue el domi» pide que le avisen a él, no un recado.
  const tell = TELL_VERB.test(t);
  const wants = WANTS_COURIER_TO.test(t);
  return aboutCourier ? tell || wants : tell && wants;
}

export const COURIER_MESSAGE_TEXT = "Ya le aviso a la central para que le haga llegar el recado al domiciliario 🙏";

export function courierMessageReason(text: string): string {
  const said = text.replace(/\s+/g, " ").trim();
  return `Pide hacerle llegar un recado al domiciliario: «${said.length > 140 ? `${said.slice(0, 139)}…` : said}». Llámalo o escríbele y confírmale al restaurante.`;
}

/**
 * «Ya te confirmo», «dame un momento», «ya te aviso tiempo»: el restaurante pide que se espere. Con
 * un pedido a medias solo se acusa recibo: antes escalaba a un asesor o insistía en lo que faltaba
 * (Fritanga Buen Frito, Rollz y L'mangue, 17 y 18/12).
 */
const WAIT_A_MOMENT = new RegExp(
  String.raw`^(?:(?:hola|buenas|ok|listo|vale|dale)\s+)*(?:(?:ya\s+)?(?:te|le|les)\s+(?:confirmo|aviso|digo|escribo)(?:\s+(?:tiempo|el tiempo|si sale|si va|ahorita|ya|en un momento|luego|despues|enseguida))*|dame\s+(?:un|1)\s+(?:momento|momentico|segundo|segundito|minuto|minutico)(?:\s+(?:te\s+)?(?:confirmo|aviso)(?:\s+si\s+(?:sale|va))?)?|(?:un|1)\s+(?:momento|momentico|segundito|minutico)|espera(?:me)?\s+(?:un|1)\s+(?:momento|segundo|minuto)|ahorita\s+(?:te\s+)?(?:confirmo|aviso))(?:\s+(?:por favor|porfa|gracias))*$`,
);

export function saysWaitAMoment(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  const t = plain(raw);
  return t.split(" ").length <= 10 && !/\d/.test(t) && WAIT_A_MOMENT.test(t);
}

export const WAIT_A_MOMENT_TEXT = "Listo, quedo pendiente 👍";
