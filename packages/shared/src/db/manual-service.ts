/**
 * Servicio manual (docs/INTERVENCION-MANUAL.md, «Crear un servicio a mano»): la
 * central lo crea desde el chat de un restaurante que ella tiene tomado, cuando
 * el bot se trabó (juntó una consulta de precio con un pedido, contó dos
 * domicilios donde había uno…).
 *
 * Es el mismo viaje que deja el bot al confirmar: pendiente, con código de la
 * serie, la recogida del restaurante registrado y lo que dijo la central. El
 * engine lo despacha y el bot le confirma al restaurante (`notifyServiceCreated`).
 *
 * El chat vuelve al bot y se le borra el borrador, en la misma transacción que
 * crea el viaje: lo que el bot tenía a medias (el pedido mal contado) no puede
 * volver a confirmarse, y con dos toques seguidos solo uno gana.
 */
import { and, eq } from "drizzle-orm";

import { fullAddress, requiresCashReturn } from "../domain/extraction";
import type { ManualServiceInput } from "../domain/manual-service";
import { db } from "./client";
import { noteTripCreated } from "./metering";
import { findRestaurantByPhone, type Restaurant } from "./restaurants";
import { conversations, trips } from "./schema";
import { nextTripCode } from "./trip-code";

type Trip = typeof trips.$inferSelect;

/** Lo que devuelve el chat al bot: igual que «Devolver al bot». */
const RESUMED = { botPaused: false, escalationReason: null, draft: null, failedAttempts: 0 } as const;

/** De dónde salió el precio, si la cotización lo respalda (el que viene de Quote). */
export type ManualServiceQuote = {
  km: number | null;
  source: "google" | "calle" | "linea_recta" | null;
  /** El desglose, solo si el precio que puso la central es el calculado. */
  fare: { table: number; adjustment: number; zone: string | null; rule: string | null; total: number } | null;
};

export type ManualServiceResult =
  | { ok: true; value: Trip }
  /** El chat no está tomado por la central (otra persona ya lo devolvió o lo resolvió, o ya se creó). */
  | { ok: false; reason: "not_paused" }
  /** No es el chat de un restaurante registrado. */
  | { ok: false; reason: "not_restaurant" }
  /** El restaurante no tiene recogida registrada: el domiciliario no sabría dónde ir. */
  | { ok: false; reason: "no_pickup" };

/** El restaurante registrado de un chat, o nada si el chat no es de uno. */
export async function restaurantOfChat(conversationId: number): Promise<Restaurant | null> {
  const [chat] = await db.select({ phone: conversations.phone }).from(conversations).where(eq(conversations.id, conversationId));
  return chat ? findRestaurantByPhone(chat.phone) : null;
}

/**
 * Crea el viaje y devuelve el chat al bot. El restaurante tiene que estar
 * registrado y con su recogida (dirección y punto): se completa en Restaurantes.
 */
export async function createManualService(conversationId: number, input: ManualServiceInput, quote: ManualServiceQuote | null = null, now = new Date()): Promise<ManualServiceResult> {
  const [chat] = await db.select({ phone: conversations.phone, botPaused: conversations.botPaused }).from(conversations).where(eq(conversations.id, conversationId));
  if (!chat?.botPaused) return { ok: false, reason: "not_paused" };

  const restaurant = await findRestaurantByPhone(chat.phone);
  if (!restaurant) return { ok: false, reason: "not_restaurant" };
  if (!restaurant.knownPickupAddress || !restaurant.knownPickupLocation) return { ok: false, reason: "no_pickup" };

  const fare = quote?.fare && quote.fare.total === input.price ? quote.fare : null;
  const trip = await db.transaction(async (tx) => {
    // El reclamo del chat: con dos toques seguidos (o dos personas), solo uno pasa.
    const claimed = await tx
      .update(conversations)
      .set(RESUMED)
      .where(and(eq(conversations.id, conversationId), eq(conversations.botPaused, true)))
      .returning({ id: conversations.id });
    if (claimed.length === 0) return null;

    // El código se toma ya con el chat reclamado: un toque perdido no deja un hueco en la serie.
    const code = await nextTripCode();
    const [created] = await tx
      .insert(trips)
      .values({
        code,
        conversationId,
        restaurantId: restaurant.id,
        status: "pending",
        originRestaurantName: restaurant.name,
        pickupAddress: [restaurant.knownPickupAddress, restaurant.pickupDetail].filter(Boolean).join(", "),
        pickupLocation: restaurant.knownPickupLocation,
        deliveryAddress: fullAddress({ direccionEntrega: input.address, detalleDireccion: input.detail }),
        deliveryLocation: input.location,
        deliveryZone: input.neighborhood,
        customerPhone: input.phone,
        customerName: input.name,
        valueToCollect: input.collect,
        paymentMethod: input.payment,
        requiresCashReturn: requiresCashReturn(input.payment),
        notes: input.notes,
        readyAt: input.readyInMinutes == null ? null : new Date(now.getTime() + input.readyInMinutes * 60_000),
        deliveryFee: input.price,
        routeKm: quote?.km ?? null,
        routeSource: quote?.km != null ? quote.source : null,
        ...(fare ? { fareTablePrice: fare.table, fareAdjustment: fare.adjustment, fareZoneName: fare.zone, fareRuleName: fare.rule } : {}),
      })
      .returning();
    return created;
  });

  if (!trip) return { ok: false, reason: "not_paused" };
  noteTripCreated(trip.id);
  return { ok: true, value: trip };
}
