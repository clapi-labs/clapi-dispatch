import { courierAppRoute } from "@/db/queries/courier-app";
import { currentCourier } from "@/lib/courier-auth";

export const dynamic = "force-dynamic";

/** «Ruta» del domiciliario: sus paradas en orden, el trazado por calle, los km y los minutos. */
export async function GET() {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  return Response.json(await courierAppRoute(session.courierId), { headers: { "Cache-Control": "no-store" } });
}
