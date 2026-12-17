import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";

import { deviceLabel } from "@dispatch/shared";
import { db, schema } from "@dispatch/shared/db";

import { COURIER_COOKIE, COURIER_RENEW_BELOW_SECONDS, COURIER_SESSION_SECONDS, createCourierToken, verifyCourierToken, type CourierSessionToken } from "@/lib/courier-session";

/**
 * Las sesiones de la app del domiciliario en la base (`courier_app_sessions`).
 * Como las del portal (`lib/auth.ts`): lo que se revisó hace menos de
 * `CHECK_MS` se da por bueno, y una sesión cerrada (o una cuenta quitada, o un
 * domiciliario que salió de la flota) deja de servir a más tardar en ese tiempo.
 */

const CHECK_MS = 15_000;
const TOUCH_MS = 5 * 60_000;

type Entry = { alive: boolean; checkedAt: number };

const g = globalThis as { __courierSessions?: Map<number, Entry> };
const cache: Map<number, Entry> = (g.__courierSessions ??= new Map());

/** La sesión de esta cookie si sigue abierta: firma válida, sin vencer, la fila existe, tiene cuenta y sigue en la flota. */
export async function getCourierSession(token: string | undefined): Promise<CourierSessionToken | null> {
  const parsed = verifyCourierToken(token);
  if (!parsed) return null;

  const now = Date.now();
  const hit = cache.get(parsed.sessionId);
  if (hit && now - hit.checkedAt < CHECK_MS) return hit.alive ? parsed : null;

  const [row] = await db
    .select({
      courierId: schema.courierAppSessions.courierId,
      expiresAt: schema.courierAppSessions.expiresAt,
      lastSeenAt: schema.courierAppSessions.lastSeenAt,
      active: schema.couriers.active,
      account: schema.courierAppAccounts.courierId,
    })
    .from(schema.courierAppSessions)
    .innerJoin(schema.couriers, eq(schema.couriers.id, schema.courierAppSessions.courierId))
    .leftJoin(schema.courierAppAccounts, eq(schema.courierAppAccounts.courierId, schema.courierAppSessions.courierId))
    .where(eq(schema.courierAppSessions.id, parsed.sessionId));

  const alive = !!row && row.courierId === parsed.courierId && row.active && row.account !== null && row.expiresAt.getTime() > now;
  cache.set(parsed.sessionId, { alive, checkedAt: now });

  if (alive && now - row.lastSeenAt.getTime() > TOUCH_MS) {
    await db
      .update(schema.courierAppSessions)
      .set({ lastSeenAt: new Date(now) })
      .where(eq(schema.courierAppSessions.id, parsed.sessionId))
      .catch(() => {});
  }
  return alive ? parsed : null;
}

/** El domiciliario de este pedido (páginas del servidor y rutas de la API), o null. */
export async function currentCourier(): Promise<CourierSessionToken | null> {
  return getCourierSession((await cookies()).get(COURIER_COOKIE)?.value);
}

export type IssuedCourierSession = { token: string; maxAge: number };

export async function openCourierSession(courierId: number, installed: boolean, userAgent: string | null): Promise<IssuedCourierSession> {
  const maxAge = COURIER_SESSION_SECONDS;
  const expiresAt = Math.floor(Date.now() / 1000) + maxAge;
  const [row] = await db
    .insert(schema.courierAppSessions)
    .values({ courierId, installed, device: deviceLabel(userAgent), expiresAt: new Date(expiresAt * 1000) })
    .returning({ id: schema.courierAppSessions.id });
  await db.update(schema.courierAppAccounts).set({ lastLoginAt: new Date() }).where(eq(schema.courierAppAccounts.courierId, courierId));
  return { token: createCourierToken(courierId, row.id, expiresAt), maxAge };
}

/**
 * Una sesión que ya lleva más de dos meses y medio se renueva por otro año:
 * devuelve la cookie nueva para que quien la usa la guarde, o null si todavía
 * no hace falta. Lo llama el sondeo de «Pedidos», que corre mientras la usa.
 */
export async function renewCourierSession(session: CourierSessionToken): Promise<IssuedCourierSession | null> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (session.expiresAt - nowSeconds > COURIER_RENEW_BELOW_SECONDS) return null;
  const expiresAt = nowSeconds + COURIER_SESSION_SECONDS;
  await db.update(schema.courierAppSessions).set({ expiresAt: new Date(expiresAt * 1000) }).where(eq(schema.courierAppSessions.id, session.sessionId));
  return { token: createCourierToken(session.courierId, session.sessionId, expiresAt), maxAge: COURIER_SESSION_SECONDS };
}

export async function closeCourierSession(sessionId: number) {
  await db.delete(schema.courierAppSessions).where(eq(schema.courierAppSessions.id, sessionId));
  cache.set(sessionId, { alive: false, checkedAt: Date.now() });
}

/** Cierra todas las sesiones de un domiciliario (al cambiarle la clave o quitarle el acceso). */
export async function closeCourierSessions(courierId: number) {
  const rows = await db.delete(schema.courierAppSessions).where(eq(schema.courierAppSessions.courierId, courierId)).returning({ id: schema.courierAppSessions.id });
  const now = Date.now();
  for (const row of rows) cache.set(row.id, { alive: false, checkedAt: now });
}

/** Cuántas sesiones tiene abiertas cada domiciliario (para mostrar «Instalada» en Flota). */
export async function courierSessionCount(courierId: number): Promise<number> {
  const rows = await db
    .select({ id: schema.courierAppSessions.id })
    .from(schema.courierAppSessions)
    .where(and(eq(schema.courierAppSessions.courierId, courierId)));
  return rows.length;
}

/** Opciones de la cookie de sesión. */
export function courierCookie(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  };
}
