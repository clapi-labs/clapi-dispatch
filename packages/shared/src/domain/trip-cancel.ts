/**
 * La central cancela un viaje desde el portal (docs/INTERVENCION-MANUAL.md,
 * «Cancelar»). La regla del cobro es la de la agencia: si la moto ya salió del
 * restaurante con el pedido, el restaurante paga el domicilio; si lo cancelan
 * antes, no. La central puede cambiarlo en un caso especial (un accidente).
 *
 * Lo cobrado cuenta en Finanzas como un viaje más de esa moto, y la agencia
 * saca su parte igual que de una entrega.
 */

/** Los motivos de un toque; «Otro» deja escribirlo. */
export const CANCEL_REASONS = ["Lo pidió el restaurante", "El cliente canceló", "El cliente no recibió el pedido", "Accidente o novedad de la moto", "Pedido duplicado o de prueba"] as const;

/** El motivo para cuando el cliente no contesta y la moto tiene que devolver el pedido. */
export const NOT_RECEIVED_REASON = CANCEL_REASONS[2];

/** Los motivos que se le dicen al restaurante: lo que pasó con su cliente. */
const TOLD_REASONS: readonly string[] = [CANCEL_REASONS[1], CANCEL_REASONS[2]];

/** Si por regla se cobra: la moto ya salió del restaurante con el pedido. Un
 *  encargo no tiene recogida marcada: lo decide la central. */
export function chargesOnCancel(trip: { kind?: "delivery" | "errand"; pickedUpAt?: Date | string | null }): boolean {
  return trip.kind !== "errand" && !!trip.pickedUpAt;
}

const cop = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);

/**
 * Al domiciliario que lo llevaba. Con el pedido en la mano, que lo devuelva al
 * restaurante apenas pueda (con el datáfono, si se lo llevó), que cobre el
 * domicilio si se cobra, y que lo marque con el botón al entregarlo.
 */
export function courierCancelledText({
  code,
  errand,
  pickedUp,
  charged = null,
  reason = null,
  restaurant = null,
  datafono = false,
}: {
  code: string;
  errand: boolean;
  pickedUp: boolean;
  charged?: number | null;
  reason?: string | null;
  restaurant?: string | null;
  datafono?: boolean;
}): string {
  if (errand) return `❌ Cancelaron el encargo ${code}: ya no lo hagas 🙏`;
  if (!pickedUp) return `❌ Cancelaron el ${code}: ya no lo llevas, no vayas a recogerlo 🙏`;
  const why = reason && TOLD_REASONS.includes(reason) ? `: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` : "";
  const what = datafono ? "el pedido y el datáfono" : "el pedido";
  const where = restaurant ? ` en ${restaurant}` : " al restaurante";
  const fee = charged ? ` y cobra el domicilio: ${cop(charged)}` : ". Este domicilio no se cobra";
  return `❌ *Cancelaron el ${code}*${why}.\n\n📦 Devuelve ${what}${where} apenas puedas${fee}. Cuando lo entregues, toca «Ya lo devolví» 👇`;
}

/** Al restaurante, si la central deja la casilla marcada: el motivo, si es de
 *  su cliente, y si se cobra, cuánto y por qué. */
export function restaurantCancelledText({ code, errand, charged, reason = null }: { code: string; errand: boolean; charged: number | null; reason?: string | null }): string {
  const why = reason && TOLD_REASONS.includes(reason) ? ` Motivo: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.` : "";
  const done = `❌ Tu ${errand ? "encargo" : "pedido"} ${code} quedó cancelado.${why}`;
  if (!charged) return done;
  return `${done} Como el domiciliario ya había salido, se cobra el domicilio: ${cop(charged)}.`;
}
