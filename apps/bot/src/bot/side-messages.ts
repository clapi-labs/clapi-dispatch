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
export const COURIER_PHONE_TEXT = "Por seguridad no compartimos el número del domiciliario 🙏 Dime qué le quieres decir y la central se lo hace llegar ya mismo.";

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
