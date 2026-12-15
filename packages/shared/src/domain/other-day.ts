/**
 * Un pedido para otro día («para mañana», «el jueves a las 4 pm») no se
 * despacha hoy: el bot no lo cotiza ni pregunta el tiempo, pasa el chat a la
 * central para que lo programe con el restaurante, y le llega una alerta al
 * celular (15/12: el bot preguntaba «¿en cuánto tiempo está listo?» a un
 * pedido de mañana).
 */

export const OTHER_DAY_REASON_PREFIX = "Pedido para otro día:";

export function otherDayReason(text: string): string {
  return `${OTHER_DAY_REASON_PREFIX} «${text.trim().slice(0, 200)}»`;
}

export function isOtherDayReason(reason: string | null | undefined): boolean {
  return !!reason?.startsWith(OTHER_DAY_REASON_PREFIX);
}

/** El texto nombra otro día: «mañana», «el jueves», «17 de diciembre», «18/12».
 *  Con el modelo solo, una fecha impresa en un ticket podía pasar por un
 *  pedido programado. */
const ANOTHER_DAY = /\b(?:pasado\s+)?ma[nñ]ana\b|\b(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\b|\b\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b|\b\d{1,2}\/\d{1,2}\b/iu;

export function mentionsAnotherDay(text: string): boolean {
  return ANOTHER_DAY.test(text);
}

/** Lo que se le responde al restaurante. */
export const OTHER_DAY_MESSAGE = "Ese pedido es para otro día 📅 Se lo paso a la central para programarlo; en un momento te escriben 🙏";
