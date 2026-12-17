import { consumeCourierAppLink } from "@dispatch/shared/db";
import { NextResponse } from "next/server";

import { courierCookie, openCourierSession } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * Entrar a la app con el enlace que el bot le mandó por WhatsApp
 * (`/m/entrar?t=…`, docs/APP-MOTORIZADOS.md, «Cómo entra»). Pública. Sirve una
 * vez: lo abre la pantalla, no la visita del enlace, para que la vista previa
 * de WhatsApp no lo gaste. Deja la sesión abierta en ese celular.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const token = typeof body.token === "string" ? body.token : "";
  const installed = body.installed === true;

  // Sin límite de intentos: el código tiene 192 bits y no se puede adivinar, y varios
  // domiciliarios comparten la misma IP de la red del celular.
  const courier = token ? await consumeCourierAppLink(token) : null;
  if (!courier) {
    return Response.json({ error: "Este enlace ya se usó o venció. Pide uno nuevo." }, { status: 401 });
  }

  const session = await openCourierSession(courier.id, installed, request.headers.get("user-agent"));
  const response = NextResponse.json({ ok: true, name: courier.name });
  response.cookies.set(COURIER_COOKIE, session.token, courierCookie(session.maxAge));
  return response;
}
