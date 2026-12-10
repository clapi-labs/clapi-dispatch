import { inServiceArea } from "@dispatch/shared/domain/coordinates";
import { resolveAddressReview } from "@dispatch/shared/db";

import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Lo que decide la central sobre una dirección en revisión:
 * - `point` con `{ lat, lng }`: ese es su punto (queda de la central, no vence).
 * - `invalid`: no es una dirección válida; el bot le pide corregirla al restaurante.
 */
export async function POST(request: Request, { params }: Params) {
  const id = Number((await params).id);
  const body = ((await readJsonObject(request)) ?? {}) as { action?: unknown; lat?: unknown; lng?: unknown };
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Dirección inválida" }, { status: 400 });

  if (body.action === "point") {
    const location = { lat: Number(body.lat), lng: Number(body.lng) };
    if (!Number.isFinite(location.lat) || !Number.isFinite(location.lng) || !inServiceArea(location)) {
      return Response.json({ error: "Ese punto está fuera del área de servicio" }, { status: 400 });
    }
    if (!(await resolveAddressReview(id, { action: "point", location }))) return Response.json({ error: "Esa dirección ya no existe" }, { status: 404 });
    return Response.json({ ok: true });
  }
  if (body.action === "invalid") {
    if (!(await resolveAddressReview(id, { action: "invalid" }))) return Response.json({ error: "Esa dirección ya no existe" }, { status: 404 });
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
