import { courierAppFinance } from "@dispatch/shared/db";

import { currentCourier } from "@/lib/courier-auth";

export const dynamic = "force-dynamic";

/** «Finanzas» del domiciliario: lo de hoy viaje por viaje, la semana, el mes y lo que le toca a la agencia. */
export async function GET() {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  return Response.json(await courierAppFinance(session.courierId), { headers: { "Cache-Control": "no-store" } });
}
