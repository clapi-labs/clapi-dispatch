import { verifyPassword } from "@dispatch/shared/auth/password";
import { findCourierForAppLogin } from "@dispatch/shared/db";
import { NextResponse } from "next/server";

import { courierCookie, openCourierSession } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";
import { readJsonObject } from "@/lib/json";
import { clearFailures, isBlocked, recordFailure } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// Hash de una clave inventada: cuando el número no existe se compara igual, para
// que responder tarde o temprano no revele qué números están en la flota.
const DUMMY_HASH = "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==";

/** Entrar a la app del domiciliario con su número y la clave que le fijó la central. Pública. */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const phone = typeof body.phone === "string" ? body.phone.replace(/\D/g, "") : "";
  const password = typeof body.password === "string" ? body.password : "";
  const installed = body.installed === true;
  if (phone.length < 7 || !password) return Response.json({ error: "Escribe tu número y tu clave" }, { status: 400 });

  // Por número y por IP: cinco fallos y se bloquea 15 minutos, como el login del portal.
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  const key = `m|${phone.slice(-10)}|${ip}`;
  if (isBlocked(key)) return Response.json({ error: "Demasiados intentos. Prueba de nuevo en 15 minutos." }, { status: 429 });

  const found = await findCourierForAppLogin(phone);
  const valid = await verifyPassword(password, found?.account?.passwordHash ?? DUMMY_HASH);
  if (!found || !found.account || !valid) {
    recordFailure(key);
    return Response.json({ error: "Número o clave incorrectos" }, { status: 401 });
  }

  clearFailures(key);
  const session = await openCourierSession(found.courier.id, installed, request.headers.get("user-agent"));
  const response = NextResponse.json({ ok: true, name: found.courier.name });
  response.cookies.set(COURIER_COOKIE, session.token, courierCookie(session.maxAge));
  return response;
}
