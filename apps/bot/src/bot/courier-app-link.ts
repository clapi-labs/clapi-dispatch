import { eq } from "drizzle-orm";

import { courierHasAppSession, createCourierAppLinkWithCode, db, schema } from "@dispatch/shared/db";

import { courierSay } from "@/bot/notify";
import { env } from "@/env";
import type { SendResult } from "@/services/whatsapp/client";

/**
 * El enlace con el que el domiciliario entra a su app (docs/APP-MOTORIZADOS.md,
 * «Cómo entra»): se le manda por WhatsApp, que es la prueba de que el número es
 * suyo, y al tocarlo queda con la sesión abierta en ese celular. No hay clave.
 */

/** «app», «mi app», «la aplicación», «enlace de la app»: quien la pide, no quien cuenta un problema. */
export function isAppLinkRequest(text: string): boolean {
  const plain = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .trim();
  const words = plain.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 8 && /\b(app|aplicacion)\b/.test(plain);
}

/** «Activo», «hola», «buenas»: lo que escribe para empezar el turno. */
export function isConnectWord(text: string): boolean {
  const plain = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /^(activo|activa|activar|activado|hola|holaa+|buenas|buenos dias|buenas tardes|buenas noches)( .*)?$/.test(plain) && plain.split(" ").length <= 4;
}

/** El dominio del portal sale de `PORTAL_HOST`; sin él no hay a dónde mandarlo. */
export function appLinkUrl(token: string): string | null {
  return env.portalHost ? `https://${env.portalHost}/m/entrar?t=${encodeURIComponent(token)}` : null;
}

export function appLinkText(courierName: string, url: string, code?: string): string {
  const first = courierName.trim().split(/\s+/)[0];
  return [
    `📲 ${first}, esta es tu app de pedidos. Toca el enlace y quedas dentro; aquí te van a llegar los pedidos y la ruta:`,
    url,
    "Es solo para ti, no lo compartas. Si quieres tenerla como una app, en Chrome toca ⋮ y «Instalar app» (en iPhone, Compartir y «Añadir a pantalla de inicio»).",
    // En iPhone la app instalada no comparte la sesión del navegador donde se abrió el enlace.
    ...(code ? [`Si la app instalada te pide entrar, escribe tu número y este código: *${code}*`] : []),
  ].join("\n\n");
}

export type AppLinkResult = { ok: true } | { ok: false; reason: "unknown" | "no_portal" | "send_failed" };

/** Crea un enlace nuevo y se lo manda a ese domiciliario real. */
export async function sendCourierAppLink(courierId: number): Promise<AppLinkResult & { send?: SendResult }> {
  const [courier] = await db.select().from(schema.couriers).where(eq(schema.couriers.id, courierId)).limit(1);
  if (!courier || !courier.active || courier.simulated) return { ok: false, reason: "unknown" };
  if (!env.portalHost) return { ok: false, reason: "no_portal" };
  const { token, code } = await createCourierAppLinkWithCode(courier.id);
  const url = appLinkUrl(token);
  if (!url) return { ok: false, reason: "no_portal" };
  const send = await courierSay(courier.id, courier.phone, appLinkText(courier.name, url, code));
  return send.ok ? { ok: true, send } : { ok: false, reason: "send_failed", send };
}

/** El enlace al conectarse («hola», fin de la activación): solo si todavía no tiene la app abierta en ningún celular. */
export async function sendAppLinkIfNew(courierId: number): Promise<boolean> {
  if (!env.portalHost || (await courierHasAppSession(courierId))) return false;
  return (await sendCourierAppLink(courierId)).ok;
}
