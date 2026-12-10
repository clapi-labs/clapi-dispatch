/**
 * Un número que no es restaurante registrado ni motorizado escribe al número
 * de la agencia: casi siempre es un restaurante nuevo. Recibe la bienvenida y
 * su chat pasa a la central, que lo registra en Restaurantes y devuelve el chat
 * al bot (docs/BOT.md, «Restaurante nuevo»). El bot no le toma pedidos: un
 * pedido confirmado despacha una moto de verdad.
 */

export const NEW_RESTAURANT_REASON_PREFIX = "Restaurante nuevo:";

/** Por qué su chat está en la central. */
export const NEW_RESTAURANT_REASON = `${NEW_RESTAURANT_REASON_PREFIX} regístralo en Restaurantes y devuelve el chat al bot.`;

export function isNewRestaurantReason(reason: string | null | undefined): boolean {
  return !!reason?.startsWith(NEW_RESTAURANT_REASON_PREFIX);
}

/** La bienvenida: le dice que la central ya sabe y que en un momento le escriben. */
export const NEW_RESTAURANT_WELCOME =
  "Hola, bienvenido a Express Cali 🛵 Este número todavía no está registrado como restaurante. Ya le avisé a la central y en un momento te escribe un asesor para atenderte mejor 🙏";
