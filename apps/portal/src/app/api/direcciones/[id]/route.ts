import { inServiceArea } from "@dispatch/shared/domain/coordinates";
import { mergeAddress, POINT_MOVE_CONFIRM_M, pointMoveMeters, resolveAddressReview } from "@dispatch/shared/db";

import { currentSession } from "@/lib/auth";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Lo que decide la central sobre una dirección en revisión:
 * - `point` con `{ lat, lng }`: ese es su punto (queda de la central, no vence).
 *   Si queda a más de 1,5 km del que tenía, responde 409 con la distancia y no
 *   lo guarda hasta que se confirme con `confirm: true` (un toque mal puesto en
 *   el mapa del celular movió un punto 4 km y cobró $15.000, 13/12). Cada cambio
 *   queda en `address_point_changes`, con quién lo hizo.
 * - `invalid`: no es una dirección válida; el bot le pide corregirla al restaurante.
 * - `merge` con `{ targetId }`: es la misma que esa otra; queda como alias y usa su punto.
 */
export async function POST(request: Request, { params }: Params) {
  const id = Number((await params).id);
  const body = ((await readJsonObject(request)) ?? {}) as { action?: unknown; lat?: unknown; lng?: unknown; targetId?: unknown; confirm?: unknown };
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Dirección inválida" }, { status: 400 });

  if (body.action === "point") {
    const location = { lat: Number(body.lat), lng: Number(body.lng) };
    if (!Number.isFinite(location.lat) || !Number.isFinite(location.lng) || !inServiceArea(location)) {
      return Response.json({ error: "Ese punto está fuera del área de servicio" }, { status: 400 });
    }
    const moved = await pointMoveMeters(id, location);
    if (moved !== null && moved > POINT_MOVE_CONFIRM_M && body.confirm !== true) {
      return Response.json({ error: "far", distanceM: Math.round(moved) }, { status: 409 });
    }
    const session = await currentSession();
    if (!(await resolveAddressReview(id, { action: "point", location }, new Date(), session?.userId ?? null))) return Response.json({ error: "Esa dirección ya no existe" }, { status: 404 });
    return Response.json({ ok: true });
  }
  if (body.action === "invalid") {
    if (!(await resolveAddressReview(id, { action: "invalid" }))) return Response.json({ error: "Esa dirección ya no existe" }, { status: 404 });
    return Response.json({ ok: true });
  }
  if (body.action === "merge") {
    const targetId = Number(body.targetId);
    if (!Number.isInteger(targetId) || targetId <= 0 || !(await mergeAddress(id, targetId))) {
      return Response.json({ error: "No se pudieron unir esas direcciones" }, { status: 400 });
    }
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
