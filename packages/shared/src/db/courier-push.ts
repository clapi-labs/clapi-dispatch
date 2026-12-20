import { and, eq, gt, sql } from "drizzle-orm";

import type { PushMessage } from "../domain/alerts";
import { db } from "./client";
import { sendOne, type SendResult } from "./push";
import { courierAppSessions, courierPushSubscriptions, couriers } from "./schema";

/**
 * Los avisos al celular del domiciliario (docs/APP-MOTORIZADOS.md,
 * «Avisos en el celular»). WhatsApp solo deja escribirle a quien escribió en las
 * últimas 24 horas; este aviso no depende de eso.
 */

/** Guarda o mueve a esta sesión la suscripción de un navegador. */
export async function saveCourierSubscription(input: { sessionId: number; endpoint: string; p256dh: string; auth: string; origin: string }) {
  await db
    .insert(courierPushSubscriptions)
    .values(input)
    .onConflictDoUpdate({
      target: courierPushSubscriptions.endpoint,
      set: { sessionId: input.sessionId, p256dh: input.p256dh, auth: input.auth, origin: input.origin },
    });
}

/** Quita una suscripción, solo si es de esta sesión. */
export async function deleteCourierSubscription(sessionId: number, endpoint: string) {
  await db
    .delete(courierPushSubscriptions)
    .where(and(eq(courierPushSubscriptions.sessionId, sessionId), eq(courierPushSubscriptions.endpoint, endpoint)));
}

type NewOrder = { id: number; code: string; kind: "delivery" | "errand"; originRestaurantName: string };

export function newOrderPush(trip: NewOrder, at = Date.now()): PushMessage {
  return {
    severity: "attention",
    order: true,
    title: trip.kind === "errand" ? `Tienes un encargo ${trip.code}` : `Pedido nuevo ${trip.code}`,
    body: `${trip.originRestaurantName}. Toca para verlo.`,
    url: "/m",
    tag: `pedido-${trip.id}`,
    at,
  };
}

/** Lo que en una notificación cabe de un mensaje. */
const BODY_MAX = 180;

/**
 * Cualquier otro aviso (cancelación, recordatorio, mensaje de la central…): el
 * mismo texto de WhatsApp, sin las marcas de formato y recortado. Con el mismo
 * `tag` de un pedido, reemplaza su notificación anterior.
 */
export function courierNoticePush(title: string, text: string, tag: string, at = Date.now()): PushMessage {
  const plain = text.replace(/[*_]/g, "").replace(/\s+/g, " ").trim();
  return {
    severity: "attention",
    order: true,
    title,
    body: plain.length > BODY_MAX ? `${plain.slice(0, BODY_MAX - 1)}…` : plain,
    url: "/m",
    tag,
    at,
  };
}

/**
 * Avisa a los celulares de esa moto con sesión vigente. Nunca lanza: un aviso
 * que falla no puede frenar la asignación ni el mensaje de WhatsApp.
 */
export async function pushCourier(courierId: number, message: PushMessage): Promise<SendResult[]> {
  try {
    const subscriptions = await db
      .select({
        id: courierPushSubscriptions.id,
        endpoint: courierPushSubscriptions.endpoint,
        p256dh: courierPushSubscriptions.p256dh,
        auth: courierPushSubscriptions.auth,
        origin: courierPushSubscriptions.origin,
      })
      .from(courierPushSubscriptions)
      .innerJoin(courierAppSessions, eq(courierAppSessions.id, courierPushSubscriptions.sessionId))
      .where(and(eq(courierAppSessions.courierId, courierId), gt(courierAppSessions.expiresAt, sql`now()`)));
    return await Promise.all(
      subscriptions.map((s) => sendOne(s, message, (id) => db.delete(courierPushSubscriptions).where(eq(courierPushSubscriptions.id, id)))),
    );
  } catch (error) {
    console.error(`[avisos] no se pudo avisar a la moto ${courierId}: ${error}`);
    return [];
  }
}

export function pushNewOrder(courierId: number, trip: NewOrder): Promise<SendResult[]> {
  return pushCourier(courierId, newOrderPush(trip));
}

/** Lo que la central escribe en un chat: si es el de un domiciliario, también le suena. */
export async function pushCentralMessage(phone: string, text: string): Promise<void> {
  try {
    const last10 = phone.replace(/\D/g, "").slice(-10);
    const [courier] = await db
      .select({ id: couriers.id })
      .from(couriers)
      .where(and(eq(couriers.active, true), sql`right(regexp_replace(${couriers.phone}, '\\D', '', 'g'), 10) = ${last10}`))
      .limit(1);
    if (courier) await pushCourier(courier.id, courierNoticePush("Mensaje de la central", text, "central"));
  } catch (error) {
    console.error(`[avisos] no se pudo avisar el mensaje de la central: ${error}`);
  }
}
