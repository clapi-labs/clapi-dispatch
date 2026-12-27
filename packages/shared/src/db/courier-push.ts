import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";

import type { PushMessage } from "../domain/alerts";
import { db } from "./client";
import { sendOne, type SendResult } from "./push";
import { courierAppSessions, courierNotices, courierPushSubscriptions, couriers } from "./schema";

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

/**
 * El aviso de pedido nuevo. El título es corto y empieza por lo importante: el
 * celular lo corta a unas 10 letras junto al nombre del sitio, y «Pedido nuevo
 * L-80» salía «Pedido nue…» sin el código. El código es lo que busca el domiciliario.
 */
export function newOrderPush(trip: NewOrder, at = Date.now()): PushMessage {
  const errand = trip.kind === "errand";
  return {
    severity: "attention",
    order: true,
    title: `${errand ? "Encargo" : "Nuevo"} ${trip.code}`,
    body: `Tienes ${errand ? "un nuevo encargo" : "un nuevo pedido"} ${trip.code}. Toca para verlo en tu ruta.`,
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
  // Sin las marcas de WhatsApp ni el emoji del comienzo: lo primero que se lee es el código o lo que pasó.
  const plain = text.replace(/[*_]/g, "").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}¿¡"«]+/u, "").trim();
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
 * El aviso de que ya está su reporte del día en la app (Finanzas): el reporte lo
 * tiene ahí completo, así que no se le escribe por WhatsApp. Lleva el resumen
 * en el cuerpo y abre Finanzas.
 */
export function dayReportPush(totals: { trips: number; earned: number }, at = Date.now()): PushMessage {
  const pesos = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(totals.earned).replace(/\u00a0/g, " ");
  return {
    severity: "attention",
    title: "Tu reporte",
    body: `Mira tu reporte de ayer: ${totals.trips} ${totals.trips === 1 ? "viaje" : "viajes"} y ${pesos} generados. Toca para verlo.`,
    url: "/m/finanzas",
    tag: "reporte-dia",
    at,
  };
}

/** Quiénes de estos domiciliarios tienen los avisos activos en algún celular con sesión vigente. */
export async function couriersWithPush(courierIds: number[]): Promise<Set<number>> {
  if (!courierIds.length) return new Set();
  const rows = await db
    .selectDistinct({ id: courierAppSessions.courierId })
    .from(courierPushSubscriptions)
    .innerJoin(courierAppSessions, eq(courierAppSessions.id, courierPushSubscriptions.sessionId))
    .where(and(inArray(courierAppSessions.courierId, courierIds), gt(courierAppSessions.expiresAt, sql`now()`)));
  return new Set(rows.map((r) => r.id));
}

export async function courierHasPush(courierId: number): Promise<boolean> {
  return (await couriersWithPush([courierId])).has(courierId);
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

/** Cuánto se guardan los avisos: la app muestra el último día; lo demás se limpia solo. */
const NOTICE_KEEP_DAYS = 3;
/** Cuántos avisos trae la app. */
const NOTICES_SHOWN = 30;

/** El aviso tal como se lee en la app: el texto de WhatsApp sin sus marcas de formato. */
export function noticeBody(text: string): string {
  return text.replace(/[*_]/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 1000);
}

/**
 * Un aviso al domiciliario: queda guardado para la pestaña «Avisos» de la app (con el texto completo, aunque
 * la notificación lo recorte o no llegue) y suena en sus celulares. Primero se guarda: que el aviso al celular
 * falle no lo borra de la app. Nunca lanza.
 */
export async function noticeCourier(courierId: number, title: string, text: string, tag: string): Promise<SendResult[]> {
  try {
    await db.insert(courierNotices).values({ courierId, title, body: noticeBody(text), tag });
    await db.delete(courierNotices).where(and(eq(courierNotices.courierId, courierId), lt(courierNotices.createdAt, sql`now() - make_interval(days => ${NOTICE_KEEP_DAYS})`)));
  } catch (error) {
    console.error(`[avisos] no se pudo guardar el aviso de la moto ${courierId}: ${error}`);
  }
  return pushCourier(courierId, courierNoticePush(title, text, tag));
}

export type CourierNotice = { id: number; title: string; body: string; tag: string; at: string };

/** Los avisos del último día, el más nuevo primero. */
export async function recentCourierNotices(courierId: number): Promise<CourierNotice[]> {
  const rows = await db
    .select()
    .from(courierNotices)
    .where(and(eq(courierNotices.courierId, courierId), gt(courierNotices.createdAt, sql`now() - interval '24 hours'`)))
    .orderBy(desc(courierNotices.id))
    .limit(NOTICES_SHOWN);
  return rows.map((r) => ({ id: r.id, title: r.title, body: r.body, tag: r.tag, at: r.createdAt.toISOString() }));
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
    if (courier) await noticeCourier(courier.id, "Central", text, "central");
  } catch (error) {
    console.error(`[avisos] no se pudo avisar el mensaje de la central: ${error}`);
  }
}
