import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";

import { db, nextTripCode, noteTripCreated, schema, tripCodesInText, type Restaurant } from "@dispatch/shared/db";
import { fullAddress, requiresCashReturn, type DeliveryDraft, type FareSplit } from "@dispatch/shared";

/** La recogida de un restaurante registrado, con su detalle ("Local 12") si lo tiene. */
function restaurantPickup(restaurant: Restaurant | null) {
  if (!restaurant?.knownPickupAddress) return null;
  return [restaurant.knownPickupAddress, restaurant.pickupDetail].filter(Boolean).join(", ");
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
) {
  const readyAt =
    draft.listoEnMinutos == null
      ? null
      : // Contado desde el mensaje que dio el tiempo, no desde ahora: si llegó
        // unos mensajes antes, contar desde ahora haría salir tarde a la moto.
        new Date((draft.listoDesde ? Date.parse(draft.listoDesde) : Date.now()) + draft.listoEnMinutos * 60_000);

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
