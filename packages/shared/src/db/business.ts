import { eq } from "drizzle-orm";

import { db } from "./client";
import { settings } from "./schema";

export const BUSINESS_KEY = "business";

/**
 * La pausa general de la agencia (por lluvia, por ejemplo). En pausa el bot
 * no le responde a nadie ni toma pedidos nuevos; lo que ya está en curso
 * sigue: el despacho asigna los pendientes, los avisos salen y lo que marca
 * el motorizado funciona. Las conversaciones quedan
 * como un WhatsApp normal para la central.
 */
export type BusinessState = { paused: boolean; pausedAt: string | null };

export async function getBusinessState(): Promise<BusinessState> {
  const [row] = await db.select().from(settings).where(eq(settings.key, BUSINESS_KEY));
  const saved = (row?.value ?? {}) as Partial<BusinessState>;
  return { paused: saved.paused === true, pausedAt: typeof saved.pausedAt === "string" ? saved.pausedAt : null };
}

export async function setBusinessPaused(paused: boolean): Promise<BusinessState> {
  const value: BusinessState = { paused, pausedAt: paused ? new Date().toISOString() : null };
  await db.insert(settings).values({ key: BUSINESS_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  return value;
}

export const ORDERS_STOPPED_KEY = "orders_stopped";

/**
 * Sin motos para más (16/12): el bot sigue atendiendo todo (cómo va un pedido,
 * cambios, reclamos), pero a un pedido nuevo o una cotización le dice que por
 * ahora no se reciben. A diferencia de la pausa general, no calla al bot.
 */
export async function ordersStopped(): Promise<boolean> {
  const [row] = await db.select().from(settings).where(eq(settings.key, ORDERS_STOPPED_KEY));
  return (row?.value as { stopped?: unknown } | undefined)?.stopped === true;
}
