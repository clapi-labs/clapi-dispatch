import { reorderCourierRoute, restoreSuggestedRoute } from "@dispatch/shared/db";

import { currentCourier } from "@/lib/courier-auth";
import { readJsonObject } from "@/lib/json";

import { readStops } from "../stops";

export const dynamic = "force-dynamic";

const REASON: Record<"changed" | "deliver_before_pickup", string> = {
  changed: "Tu ruta cambió mientras la ordenabas (entró o salió un pedido). Revísala otra vez.",
  deliver_before_pickup: "No puedes entregar un pedido antes de recogerlo.",
};

/**
 * «Mi ruta»: el domiciliario guarda el orden que eligió (`{ stops }`) o vuelve a la
 * sugerida (`{ suggested: true }`). El id sale de su sesión; el orden se valida
 * contra su ruta de ahora (docs/APP-MOTORIZADOS.md, «La ruta sugerida»).
 */
export async function POST(request: Request) {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });
  const body = await readJsonObject(request);
  if (body?.suggested === true) {
    await restoreSuggestedRoute(session.courierId);
    return Response.json({ ok: true });
  }
  const stops = readStops(body?.stops);
  if (!stops) return Response.json({ ok: false, error: "Orden inválido" }, { status: 400 });
  const result = await reorderCourierRoute(session.courierId, stops);
  return Response.json(result.ok ? { ok: true } : { ok: false, error: REASON[result.reason] }, { status: result.ok ? 200 : 409 });
}
