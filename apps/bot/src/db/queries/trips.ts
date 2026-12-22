import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";

import { db, nextTripCode, noteTripCreated, schema, tripCodesInText, type Restaurant } from "@dispatch/shared/db";
import { fullAddress, requiresCashReturn, tripPhase, type DeliveryDraft, type FareSplit, type TripPhase } from "@dispatch/shared";

import { tripAddressId } from "@/bot/address-directory";

/** La recogida de un restaurante registrado, con su detalle ("Local 12") si lo tiene. */
function restaurantPickup(restaurant: Restaurant | null) {
  if (!restaurant?.knownPickupAddress) return null;
  return [restaurant.knownPickupAddress, restaurant.pickupDetail].filter(Boolean).join(", ");
}

/** Cuándo está lista la comida de una entrega. Contado desde el mensaje que
 *  dio el tiempo, no desde ahora: si llegó unos mensajes antes, contar desde
 *  ahora haría salir tarde a la moto. Nulo si no lo dijo. */
export function readyAtOf(draft: Pick<DeliveryDraft, "listoEnMinutos" | "listoDesde">, now = Date.now()): Date | null {
  if (draft.listoEnMinutos == null) return null;
  return new Date((draft.listoDesde ? Date.parse(draft.listoDesde) : now) + draft.listoEnMinutos * 60_000);
}

/** El viaje de una entrega del pedido confirmado. Quien llama ya comprobó
 *  que trae los datos obligatorios de la agencia. */
export async function createTrip(
  /** Nulo en un pedido que no llegó por WhatsApp (el simulador): no hay a quién avisarle. */
  conversationId: number | null,
  order: { origenRestaurante: string; mensajeOrigen: string | null },
  draft: DeliveryDraft,
  price: number,
  /** La recogida de un restaurante sin registrar, ubicada desde lo que escribió. */
  pickup: { address: string; location: { lat: number; lng: number } } | null,
  restaurant: Restaurant | null,
  /** Lo que se le dijo antes de confirmar (#160): en cuántos minutos llegaba el domiciliario y desde
   *  cuándo, y lo que calculó el engine al confirmar (#163). */
  promised: { minutes: number; from: Date; estimatedMin?: number | null } | null = null,
) {
  const readyAt = readyAtOf(draft);
  const addressId = await tripAddressId(draft.direccionEntrega ?? "", draft.ubicadaConPin ? (draft.ubicacionEntrega ?? null) : null);

  const [trip] = await db
    .insert(schema.trips)
    .values({
      code: await nextTripCode(),
      conversationId,
      restaurantId: restaurant?.id ?? null,
      status: "pending",
      originRestaurantName: order.origenRestaurante,
      // Del registro del restaurante: ya geocodificada una vez, no por pedido.
      pickupAddress: restaurantPickup(restaurant) ?? pickup?.address ?? null,
      pickupLocation: restaurant?.knownPickupLocation ?? pickup?.location ?? null,
      deliveryAddress: fullAddress(draft),
      deliveryLocation: draft.ubicacionEntrega ?? null,
      addressId,
      // Lo primero que ve el motorizado de a dónde va, antes de recoger.
      deliveryZone: draft.barrio ?? null,
      customerPhone: draft.telefonoCliente,
      customerName: draft.nombreCliente ?? null,
      valueToCollect: draft.valorACobrar,
      paymentMethod: draft.metodoPago,
      requiresCashReturn: requiresCashReturn(draft.metodoPago),
      notes: draft.notas ?? null,
      // La foto o el mensaje con los datos de esta entrega; si no, el del pedido.
      sourceWaMessageId: draft.mensajeOrigen ?? order.mensajeOrigen,
      readyAt,
      // La hora prometida al restaurante (#161): el engine no deja que un pedido nuevo la pase.
      promisedPickupMin: promised?.minutes ?? null,
      promisedPickupAt: promised ? new Date(promised.from.getTime() + promised.minutes * 60_000) : null,
      estimatedPickupMin: promised?.estimatedMin ?? null,
      deliveryFee: price,
      // Los km con que se cotizó, para que el portal muestre los mismos.
      routeKm: draft.cotizacion?.km ?? null,
      routeSource: draft.cotizacion?.km != null ? (draft.cotizacion.fuente ?? null) : null,
      // De dónde sale el precio, para explicarlo desde Viajes. Solo si el
      // precio es el que se calculó (la central pudo poner otro).
      ...fareSplitColumns(draft.cotizacion?.desglose ?? null, price),
    })
    .returning();
  noteTripCreated(trip.id);
  return trip;
}

/** El desglose que se guarda en el viaje, si `price` es el que salió de él:
 *  el de la regla, o tabla + ajuste. */
export function fareSplitColumns(split: FareSplit | null, price: number) {
  if (!split) return {};
  const computed = split.regla ? split.regla.precio : Math.max(0, split.tabla + split.ajuste);
  if (price !== computed) return {};
  return { fareTablePrice: split.tabla, fareAdjustment: split.ajuste, fareZoneName: split.zona, fareRuleName: split.regla?.nombre ?? null };
}

export type Trip = typeof schema.trips.$inferSelect;

/** Los pedidos de esta conversación que siguen vivos (sin entregar ni
 *  cancelar) de las últimas 12 horas, el más reciente primero. */
export async function openTrips(conversationId: number): Promise<Trip[]> {
  return db
    .select()
    .from(schema.trips)
    .where(
      and(
        eq(schema.trips.conversationId, conversationId),
        inArray(schema.trips.status, ["pending", "assigned", "en_route"]),
        gt(schema.trips.createdAt, new Date(Date.now() - 12 * 60 * 60_000)),
      ),
    )
    .orderBy(desc(schema.trips.createdAt));
}

/**
 * El pedido del que habla un mensaje citado: el restaurante respondió a uno
 * de nuestros avisos (cada mensaje guarda su viaje) o al suyo propio con que
 * pidió el domicilio.
 */
export async function tripFromQuote(conversationId: number, quotedWaMessageId: string): Promise<Trip | null> {
  const [byMessage] = await db
    .select({ trip: schema.trips })
    .from(schema.messages)
    .innerJoin(schema.trips, eq(schema.trips.id, schema.messages.tripId))
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.waMessageId, quotedWaMessageId)))
    .limit(1);
  if (byMessage) return byMessage.trip;

  const [bySource] = await db
    .select()
    .from(schema.trips)
    .where(and(eq(schema.trips.conversationId, conversationId), eq(schema.trips.sourceWaMessageId, quotedWaMessageId)))
    .limit(1);
  return bySource ?? null;
}

/** Cuánto atrás se retoma un pedido que el restaurante cita y no se creó. */
const QUOTED_ORDER_HOURS = 6;

/**
 * El mensaje propio que el restaurante citó, cuando no es el que creó un
 * pedido (`tripFromQuote`). Si sus datos son los de un pedido de las últimas
 * horas (el mismo teléfono del cliente o la misma dirección), es ese pedido:
 * un pedido armado con varios mensajes solo queda ligado a uno. Si no, y trae
 * un pedido (teléfono o dirección con número), es uno que no se creó: lo quitó
 * o no lo confirmó (15/12: «Confirmado este también» citando el que
 * había dejado por fuera). `null` si la cita es de otra cosa: un mensaje del
 * bot, uno sin pedido o uno viejo.
 */
export async function quotedOwnOrder(
  conversationId: number,
  quotedWaMessageId: string,
  now: Date,
  { throughBot = false } = {},
): Promise<{ trip: Trip } | { text: string; id: string } | null> {
  const [row] = await db
    .select({
      text: schema.messages.text,
      role: schema.messages.role,
      tripId: schema.messages.tripId,
      at: schema.messages.createdAt,
      replyTo: schema.messages.replyToWaMessageId,
    })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.waMessageId, quotedWaMessageId)))
    .limit(1);
  // Con `throughBot`, un mensaje del bot sin pedido (una cotización) lleva al
  // mensaje del restaurante al que respondía. El resumen que sale después de
  // varios mensajes no cita ninguno: se busca por su dirección.
  if (throughBot && row?.role === "bot" && !row.tripId) {
    if (row.replyTo) return quotedOwnOrder(conversationId, row.replyTo, now);
    const origin = await originByAddress(conversationId, row.text, row.at, now);
    if (origin) return quotedOwnOrder(conversationId, origin, now);
  }
  if (!row || row.role !== "restaurant" || row.tripId || !row.text?.trim()) return null;
  const since = new Date(now.getTime() - QUOTED_ORDER_HOURS * 60 * 60_000);
  if (row.at < since) return null;
  const digits = row.text.replace(/\D/g, "");
  const numbers = (s: string) => (s.split(" · ")[0].match(/\d+/g) ?? []).join("-");
  const said = numbers(row.text);
  const recent = await db
    .select()
    .from(schema.trips)
    .where(and(eq(schema.trips.conversationId, conversationId), gt(schema.trips.createdAt, since)))
    .orderBy(desc(schema.trips.createdAt));
  const same = recent.find((t) => {
    const phone = t.customerPhone?.replace(/\D/g, "").replace(/^57(?=\d{10}$)/, "");
    const address = numbers(t.deliveryAddress);
    return (!!phone && phone.length >= 7 && digits.includes(phone)) || (address.split("-").length >= 3 && said.includes(address));
  });
  if (same) return { trip: same };
  // Un pedido trae un teléfono o una dirección con número.
  if (!/\d{7,}/.test(row.text.replace(/[\s-]/g, "")) && !/(?:calle|cll?|carrera|cra|kr|av|avenida|diagonal|transversal)\b[^\n]*\d|#\s*\d/i.test(row.text)) return null;
  return { text: row.text, id: quotedWaMessageId };
}

/** Los números de una dirección, sin lo demás: «Cra 98E # 60-66, Casa 16» → «98-60-66». */
function addressNumbers(address: string): string {
  return (address.split(/[,·]/)[0].match(/\d+/g) ?? []).join("-");
}

/**
 * La dirección de la que habla un mensaje del bot sobre un pedido sin crear: la
 * línea 📍 del resumen, «hasta X» del precio o «Anotado ✅ para X».
 */
export function addressOfBotMessage(text: string): string | null {
  const found =
    text.match(/📍\s*([^\n]+)/)?.[1] ??
    text.match(/\bhasta\s+(.+?)(?:\s+🛵|\s+el domicilio\b|\n|$)/i)?.[1] ??
    text.match(/Anotado ✅ para\s+([^\n]+)/)?.[1] ??
    null;
  if (!found) return null;
  const numbers = addressNumbers(found);
  return numbers.split("-").length >= 2 ? numbers : null;
}

/**
 * El mensaje del restaurante con los datos de un pedido, a partir de un mensaje
 * del bot que no lo cita: el último suyo (sin pedido creado, de las últimas
 * horas) cuya dirección lleva las mismas cifras.
 */
async function originByAddress(conversationId: number, botText: string, at: Date, now: Date): Promise<string | null> {
  const wanted = addressOfBotMessage(botText);
  if (!wanted) return null;
  const since = new Date(now.getTime() - QUOTED_ORDER_HOURS * 60 * 60_000);
  const rows = await db
    .select({ text: schema.messages.text, waMessageId: schema.messages.waMessageId })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.conversationId, conversationId),
        eq(schema.messages.role, "restaurant"),
        isNull(schema.messages.tripId),
        gt(schema.messages.createdAt, since),
        lt(schema.messages.createdAt, at),
        isNotNull(schema.messages.waMessageId),
      ),
    )
    .orderBy(desc(schema.messages.createdAt))
    .limit(40);
  const hit = rows.find((r) => `-${(r.text.match(/\d+/g) ?? []).join("-")}-`.includes(`-${wanted}-`));
  return hit?.waMessageId ?? null;
}

/** La moto ya tiene el pedido en la mano. */
export async function tripPickedUp(tripId: number): Promise<boolean> {
  const [row] = await db
    .select({ pickedUpAt: schema.assignments.pickedUpAt })
    .from(schema.assignments)
    .where(eq(schema.assignments.tripId, tripId))
    .limit(1);
  return !!row?.pickedUpAt;
}

/**
 * El pedido que el restaurante nombra por su código en el texto («¿ya llegó
 * el B-12?», «el pedido b12 ya está listo»), si es suyo. Los códigos se
 * repiten cada 2.600 pedidos, así que gana el más reciente. Con varios
 * códigos en el mismo mensaje, el primero que exista.
 */
export async function tripFromCodeInText(conversationId: number, text: string): Promise<Trip | null> {
  for (const code of tripCodesInText(text)) {
    const [trip] = await db
      .select()
      .from(schema.trips)
      .where(and(eq(schema.trips.conversationId, conversationId), eq(schema.trips.code, code)))
      .orderBy(desc(schema.trips.createdAt))
      .limit(1);
    if (trip) return trip;
  }
  return null;
}

export async function getTrip(tripId: number): Promise<Trip | null> {
  const [trip] = await db.select().from(schema.trips).where(eq(schema.trips.id, tripId));
  return trip ?? null;
}

export async function updateTrip(tripId: number, patch: Partial<Trip>) {
  const [trip] = await db
    .update(schema.trips)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.trips.id, tripId))
    .returning();
  return trip;
}

/** Unos 30 m en grados, en Cali (cerca del ecuador, igual en latitud y longitud). */
const NEAR_DEG = 0.00027;

/**
 * ¿A este punto ya se llevaron pedidos a una unidad? Algún viaje a 30 m o
 * menos que trajo torre o apartamento (la puerta va después de « · » en la
 * dirección, o la dirección nombra el conjunto) o que la moto entregó en
 * portería. Es la memoria con que el bot pide torre y apto aunque el mensaje
 * no diga que es un conjunto.
 */
export async function knownUnitNear(point: { lat: number; lng: number }): Promise<boolean> {
  const lat = sql`(${schema.trips.deliveryLocation}->>'lat')::float8`;
  const lng = sql`(${schema.trips.deliveryLocation}->>'lng')::float8`;
  const [row] = await db
    .select({ id: schema.trips.id })
    .from(schema.trips)
    .leftJoin(schema.assignments, eq(schema.assignments.tripId, schema.trips.id))
    .where(
      and(
        sql`${lat} between ${point.lat - NEAR_DEG} and ${point.lat + NEAR_DEG}`,
        sql`${lng} between ${point.lng - NEAR_DEG} and ${point.lng + NEAR_DEG}`,
        sql`(${schema.trips.deliveryAddress} like '% · %'
          or ${schema.trips.deliveryAddress} ~* '\m(conjunto|unidad|edificio|torre|apto|apartamento|bloque)\M'
          or ${schema.assignments.deliveryPlace} = 'gate')`,
      ),
    )
    .limit(1);
  return !!row;
}

/** Los pedidos abiertos con su moto y en qué van (`domain/phase.ts`), del más nuevo al más viejo. */
export async function openTripsWithPhase(conversationId: number): Promise<{ trip: Trip; phase: TripPhase }[]> {
  const rows = await db
    .select({ trip: schema.trips, assignment: schema.assignments })
    .from(schema.trips)
    .leftJoin(schema.assignments, eq(schema.assignments.tripId, schema.trips.id))
    .where(
      and(
        eq(schema.trips.conversationId, conversationId),
        inArray(schema.trips.status, ["pending", "assigned", "en_route"]),
        gt(schema.trips.createdAt, new Date(Date.now() - 12 * 60 * 60_000)),
      ),
    )
    .orderBy(desc(schema.trips.createdAt));
  return rows.map(({ trip, assignment }) => ({ trip, phase: tripPhase({ ...(assignment ?? {}), status: trip.status }) }));
}

/** La dirección sin la puerta, en minúsculas, sin tildes ni signos: para reconocer la misma dirección escrita igual. */
export function addressKey(address: string): string {
  return address
    .split(" · ")[0]
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Cuánto atrás se recuerda una dirección a la que ya se le llevó a un restaurante. */
const KNOWN_DELIVERY_DAYS = 60;

/**
 * A esta misma dirección ya se le llevó a este restaurante: con su punto en el
 * mapa, o sin punto y con el precio que aprobó la central. Así no se le vuelve
 * a preguntar a la central lo mismo (pruebas del 2/12: «Carrera 102 # 42-65,
 * Unidad Cali Alto» se consultó 3 veces el mismo día). Solo del mismo
 * restaurante: el precio de la central depende de dónde se recoge. El más reciente.
 */
export async function knownDelivery(restaurantId: number, address: string): Promise<{ location: { lat: number; lng: number } | null; fee: number } | null> {
  const key = addressKey(address);
  if (!key) return null;
  const rows = await db
    .select({ address: schema.trips.deliveryAddress, location: schema.trips.deliveryLocation, fee: schema.trips.deliveryFee })
    .from(schema.trips)
    .where(
      and(
        eq(schema.trips.restaurantId, restaurantId),
        eq(schema.trips.kind, "delivery"),
        gt(schema.trips.createdAt, new Date(Date.now() - KNOWN_DELIVERY_DAYS * 24 * 60 * 60_000)),
      ),
    )
    .orderBy(desc(schema.trips.createdAt))
    .limit(500);
  const hit = rows.find((r) => addressKey(r.address) === key);
  return hit ? { location: hit.location ?? null, fee: hit.fee } : null;
}
