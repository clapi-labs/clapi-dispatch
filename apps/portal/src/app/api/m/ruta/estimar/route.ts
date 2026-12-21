import { courierRouteEtas } from "@dispatch/shared/db";

import { currentCourier } from "@/lib/courier-auth";
import { readJsonObject } from "@/lib/json";

import { readStops } from "../stops";

export const dynamic = "force-dynamic";

/** Mientras ordena «Mi ruta»: a qué hora llegaría a cada parada con ese orden, sin guardarlo. */
export async function POST(request: Request) {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  const stops = readStops((await readJsonObject(request))?.stops);
  if (!stops) return Response.json({ error: "Orden inválido" }, { status: 400 });
  const { etas, endsAt, source } = await courierRouteEtas(session.courierId, stops);
  return Response.json(
    {
      etas: Object.fromEntries([...etas].map(([k, e]) => [k, e.arriveAt ? { arriveAt: e.arriveAt.toISOString(), waitMin: Math.round(e.waitMin), lateMin: e.lateMin } : null])),
      endsAt: endsAt?.toISOString() ?? null,
      source,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
