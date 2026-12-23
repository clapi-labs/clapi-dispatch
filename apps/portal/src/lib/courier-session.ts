import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * La cookie `courier_session` de la app del domiciliario (`/m`): `<payload>.<firma>`,
 * firmada con HMAC-SHA256 y SESSION_SECRET, igual que la del portal pero con
 * otro nombre y otro dominio de firma (`courier|`): una cookie del portal no
 * sirve como la de un domiciliario ni al revés. El payload lleva al
 * domiciliario, la sesión (`courier_app_sessions`) y cuándo vence; que la sesión
 * siga abierta lo dice la base (`lib/courier-auth.ts`).
 */

export const COURIER_COOKIE = "courier_session";

/**
 * El domiciliario usa el celular de trabajo y entra una sola vez, con el enlace
 * que le llega por WhatsApp: la sesión dura un año y se renueva mientras la use
 * (`renewCourierSession`), así que en la práctica no se vuelve a salir. Un año
 * es lo más que un navegador deja vivir a una cookie.
 */
export const COURIER_SESSION_SECONDS = 365 * 24 * 60 * 60;

/** Cuando le queda menos que esto, se renueva por otro año. */
export const COURIER_RENEW_BELOW_SECONDS = 300 * 24 * 60 * 60;

type Payload = { c: number; s: number; exp: number };

export type CourierSessionToken = { courierId: number; sessionId: number; expiresAt: number };

function secret(): string | null {
  const value = process.env.SESSION_SECRET;
  return value && value.length >= 32 ? value : null;
}

function sign(data: string, key: string): string {
  return createHmac("sha256", key).update(`courier|${data}`).digest("base64url");
}

/** `expiresAt` en segundos desde 1970, el mismo que se guarda en la base. */
export function createCourierToken(courierId: number, sessionId: number, expiresAt: number): string {
  const key = secret();
  if (!key) throw new Error("Falta SESSION_SECRET (mínimo 32 caracteres).");
  const payload: Payload = { c: courierId, s: sessionId, exp: expiresAt };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, key)}`;
}

/** El domiciliario y la sesión si la firma es válida y no venció; si no, null. No mira la base. */
export function verifyCourierToken(token: string | undefined): CourierSessionToken | null {
  const key = secret();
  if (!key || !token) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;

  const expected = Buffer.from(sign(body, key));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as Payload;
    if (typeof payload.c !== "number" || typeof payload.s !== "number" || typeof payload.exp !== "number") return null;
    if (payload.exp < Date.now() / 1000) return null;
    return { courierId: payload.c, sessionId: payload.s, expiresAt: payload.exp };
  } catch {
    return null;
  }
}
