import { courierAppHome } from "@dispatch/shared/db";

import { courierCookie, currentCourier, renewCourierSession } from "@/lib/courier-auth";
import { COURIER_COOKIE } from "@/lib/courier-session";
import { versionedPhotoUrl } from "@/lib/photo";

export const dynamic = "force-dynamic";

/** Lo que ve el domiciliario en «Pedidos»: su turno, el GPS, sus pedidos en el orden de su ruta y lo que debe devolver. */
export async function GET() {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  const home = await courierAppHome(session.courierId);
  if (!home) return Response.json({ error: "No autenticado" }, { status: 401 });
  // La foto va como enlace: esto se pide cada 4 s y no debe gastarle datos.
  const courier = { ...home.courier, photo: versionedPhotoUrl("/api/m/foto", home.courier.photo) };
  const response = Response.json({ ...home, courier }, { headers: { "Cache-Control": "no-store" } });
  // La sesión dura un año y se renueva mientras la use: no tiene que volver a pedir el enlace.
  const renewed = await renewCourierSession(session);
  if (renewed) {
    const options = courierCookie(renewed.maxAge);
    response.headers.append("Set-Cookie", `${COURIER_COOKIE}=${renewed.token}; Path=${options.path}; Max-Age=${options.maxAge}; HttpOnly; SameSite=Lax${options.secure ? "; Secure" : ""}`);
  }
  return response;
}
