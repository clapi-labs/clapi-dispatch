import { eq } from "drizzle-orm";

import { adjustTripCharge, db, schema, validPesos, type TripChargeChange } from "@dispatch/shared/db";

import { currentSession } from "@/lib/auth";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * «Ajustar valor» de un viaje (docs/INTERVENCION-MANUAL.md, «Ajustes en las
 * cuentas»): `{ deliveryFee?, datafonoSurcharge?, cancelFee?, reason }` en
 * pesos. Un viaje cancelado solo tiene lo cobrado al cancelar; uno sin cancelar,
 * el domicilio y, ya entregado, el recargo por datáfono. Queda el rastro con
 * el valor de antes y el motivo; Finanzas toma el nuevo.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const tripId = Number((await params).id);
  if (!Number.isInteger(tripId) || tripId <= 0) return Response.json({ error: "Viaje inválido" }, { status: 400 });
  const body = (await readJsonObject(request)) ?? {};
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
  if (!reason) return Response.json({ error: "Escribe el motivo del ajuste" }, { status: 400 });

  const [trip] = await db.select({ status: schema.trips.status }).from(schema.trips).where(eq(schema.trips.id, tripId));
  if (!trip) return Response.json({ error: "No existe" }, { status: 404 });
  const allowed: Record<string, keyof TripChargeChange> =
    trip.status === "cancelled"
      ? { cancelFee: "cobro_cancelacion" }
      : trip.status === "delivered"
        ? { deliveryFee: "domicilio", datafonoSurcharge: "recargo" }
        : { deliveryFee: "domicilio" };

  const change: TripChargeChange = {};
  for (const [key, field] of Object.entries(allowed)) {
    if (!(key in body)) continue;
    const value = validPesos(body[key]);
    if (value === null) return Response.json({ error: "Los valores tienen que ser en pesos, de 0 en adelante" }, { status: 400 });
    change[field] = value;
  }
  const extra = ["deliveryFee", "datafonoSurcharge", "cancelFee"].filter((k) => k in body && !(k in allowed));
  if (extra.length) return Response.json({ error: "Ese valor no se ajusta en este viaje" }, { status: 400 });
  if (!Object.keys(change).length) return Response.json({ error: "No hay nada que ajustar" }, { status: 400 });

  const session = await currentSession();
  const result = await adjustTripCharge(tripId, change, reason, session?.userId ?? null);
  return result ? Response.json(result) : Response.json({ error: "No existe" }, { status: 404 });
}
