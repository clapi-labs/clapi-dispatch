import { saveCourierNote } from "@dispatch/shared/db";
import { cleanCourierNote } from "@dispatch/shared/domain/courier-app";

import { currentCourier } from "@/lib/courier-auth";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/** La nota del domiciliario en un pedido suyo: `{ tripId, note }`; vacía o `null` la quita. */
export async function POST(request: Request) {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  const body = await readJsonObject(request);
  const tripId = body?.tripId;
  const note = cleanCourierNote(body?.note);
  if (typeof tripId !== "number" || !Number.isSafeInteger(tripId) || tripId <= 0 || note === undefined) return Response.json({ error: "Nota inválida" }, { status: 400 });
  if (!(await saveCourierNote(session.courierId, tripId, note))) return Response.json({ error: "Este pedido ya no es tuyo" }, { status: 404 });
  return Response.json({ ok: true, note });
}
