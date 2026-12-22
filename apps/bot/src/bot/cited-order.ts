import type { DeliveryDraft, OrderDraft } from "@dispatch/shared";

/**
 * Cuando el restaurante cita («señala») un mensaje de arriba para decir «este
 * confirmado en 10», el bot tiene que saber de qué pedido habla: el que está
 * armando ahora, otro que cotizó antes y ya soltó, o ninguno. Aquí está lo que
 * se decide sin tocar la base; la búsqueda del mensaje citado está en
 * `quotedOwnOrder` (db/queries/trips.ts) y el resto en `order.ts`.
 */

/** Una calle o carrera con número, o un «#» con número: lo mínimo para que un mensaje sea un pedido. */
const ADDRESS_IN_TEXT = /(?:calle|cll?|carrera|cra|kr|av\.?|avenida|diagonal|dg|transversal|tv)\b[^\n]*\d|#\s*\d/i;

export function carriesAddress(text: string | null | undefined): boolean {
  return !!text && ADDRESS_IN_TEXT.test(text);
}

/** Las cifras de una dirección, unidas: «Cra 98E # 60-66» → «98-60-66». */
export function addressDigits(address: string): string {
  return (address.match(/\d+/g) ?? []).join("-");
}

/** ¿Estas cifras están completas dentro de las del texto? («98-60-66» en «98-60-66-16»). */
function containsDigits(textDigits: string, wanted: string): boolean {
  return wanted.split("-").length >= 2 && `-${textDigits}-`.includes(`-${wanted}-`);
}

/** Las posiciones de las entregas armadas cuya dirección aparece en el mensaje citado. */
function matchingDeliveries(draft: Pick<OrderDraft, "entregas">, citedText: string): number[] {
  const said = addressDigits(citedText);
  return draft.entregas.flatMap((d, i) => (d.direccionEntrega && containsDigits(said, addressDigits(d.direccionEntrega)) ? [i] : []));
}

/**
 * ¿El mensaje citado es del pedido que se está armando? Sí si es el mensaje que
 * lo abrió (el de cualquiera de sus entregas) o si su dirección está en él (un
 * pedido armado con varios mensajes cita cualquiera de ellos). Si no, el
 * restaurante señala otro pedido, uno de arriba.
 */
export function isLiveCitation(draft: Pick<OrderDraft, "entregas" | "mensajeOrigen">, cited: { id: string; text: string }): boolean {
  if (draft.mensajeOrigen === cited.id || draft.entregas.some((d) => d.mensajeOrigen === cited.id)) return true;
  return matchingDeliveries(draft, cited.text).length > 0;
}

/**
 * De varias entregas armadas juntas, la que señaló el restaurante (por su
 * dirección o, si es la única que salió de ese mensaje, por el mensaje); `null`
 * si no queda claro.
 */
export function citedDeliveryIndex(draft: Pick<OrderDraft, "entregas">, cited: { id: string; text: string }): number | null {
  const byAddress = matchingDeliveries(draft, cited.text);
  if (byAddress.length === 1) return byAddress[0];
  const byMessage = draft.entregas.flatMap((d: DeliveryDraft, i) => (d.mensajeOrigen === cited.id ? [i] : []));
  return byMessage.length === 1 ? byMessage[0] : null;
}
