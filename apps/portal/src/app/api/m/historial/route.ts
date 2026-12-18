import { courierAppHistory } from "@dispatch/shared/db";

import { currentCourier } from "@/lib/courier-auth";

export const dynamic = "force-dynamic";

/** «Historial» del domiciliario: lo que cerró en la jornada de hoy (entregado, portería, devuelto, cancelado). */
export async function GET() {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  return Response.json(await courierAppHistory(session.courierId), { headers: { "Cache-Control": "no-store" } });
}
