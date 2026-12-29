import { NextResponse } from "next/server";

import { courierCookie, getCourierSession } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * Vuelve a poner la cookie de la sesión cuando el celular la borró pero la app
 * guardó la copia (`/api/m/respaldo`). Pública, pero solo sirve una sesión que
 * sigue abierta en la base: firmada, sin vencer, con su fila, su cuenta y el
 * domiciliario en la flota. Una cerrada (salir, quitar el acceso, cambiar la
 * clave) no vuelve, y la app borra su copia.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const token = typeof body.token === "string" ? body.token : "";
  const session = token ? await getCourierSession(token) : null;
  if (!session) return Response.json({ error: "La sesión ya no sirve" }, { status: 401 });

  const maxAge = session.expiresAt - Math.floor(Date.now() / 1000);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(COURIER_COOKIE, token, courierCookie(maxAge));
  return response;
}
