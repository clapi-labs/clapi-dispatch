import { cookies } from "next/headers";

import { currentCourier } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";

export const dynamic = "force-dynamic";

/**
 * La sesión de este celular, para guardarla también fuera de la cookie. Hay
 * celulares que borran las cookies cada noche (un limpiador de memoria) y el
 * domiciliario tiene que pedir otro enlace cada día; la app guarda esta copia
 * en su almacenamiento y, si la cookie no está, la devuelve a `/api/m/restaurar`.
 * Solo responde con una sesión abierta y entrega la misma que ya trae la cookie.
 */
export async function GET() {
  const session = await currentCourier();
  const token = (await cookies()).get(COURIER_COOKIE)?.value;
  if (!session || !token) return Response.json({ error: "No autenticado" }, { status: 401 });
  return Response.json({ token }, { headers: { "Cache-Control": "no-store" } });
}
