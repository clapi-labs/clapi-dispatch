import { courierAppHome } from "@dispatch/shared/db";

import { currentCourier } from "@/lib/courier-auth";

export const dynamic = "force-dynamic";

/** Lo que ve el domiciliario en «Pedidos»: su turno, el GPS, sus pedidos en el orden de su ruta y lo que debe devolver. */
export async function GET() {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  const home = await courierAppHome(session.courierId);
  if (!home) return Response.json({ error: "No autenticado" }, { status: 401 });
  return Response.json(home, { headers: { "Cache-Control": "no-store" } });
}
