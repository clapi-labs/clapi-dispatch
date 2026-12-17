import { consumeCourierAppCode, consumeCourierAppLink } from "@dispatch/shared/db";
import { NextResponse } from "next/server";

import { courierCookie, openCourierSession } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * Entrar a la app con el enlace que el bot le mandó por WhatsApp
 * (`/m/entrar?t=…`, docs/APP-MOTORIZADOS.md, «Cómo entra»), o con su número y el
 * código de 6 números que venía en el mismo mensaje (para la app instalada, que en
 * iPhone no comparte la sesión del navegador). Pública. Cada uno sirve una vez: el
 * enlace lo abre la pantalla, no la visita, para que la vista previa de WhatsApp no
 * lo gaste. Deja la sesión abierta en ese celular.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const token = typeof body.token === "string" ? body.token : "";
  const phone = typeof body.phone === "string" ? body.phone : "";
  const code = typeof body.code === "string" ? body.code.replace(/\s/g, "") : "";
  const installed = body.installed === true;

  // Sin límite por IP: varios domiciliarios comparten la de la red del celular. El enlace tiene 192
  // bits y no se adivina; el código tiene 6 números y por eso se agota a los 5 intentos equivocados.
  const courier = token ? await consumeCourierAppLink(token) : phone && code ? await consumeCourierAppCode(phone, code) : null;
  if (!courier) {
    return Response.json({ error: token ? "Este enlace ya se usó o venció. Pide uno nuevo." : "El número o el código no sirven. Revisa el mensaje o pide un enlace nuevo." }, { status: 401 });
  }

  const session = await openCourierSession(courier.id, installed, request.headers.get("user-agent"));
  const response = NextResponse.json({ ok: true, name: courier.name });
  response.cookies.set(COURIER_COOKIE, session.token, courierCookie(session.maxAge));
  return response;
}
