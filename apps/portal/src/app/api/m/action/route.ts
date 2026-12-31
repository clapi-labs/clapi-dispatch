import { isAppActionId } from "@dispatch/shared";

import { courierAction } from "@/lib/bot";
import { currentCourier } from "@/lib/courier-auth";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/**
 * Un paso del domiciliario: «Voy en camino», «Ya recogí», «Entregado»,
 * «Cerrar un pendiente», marcar el datáfono, conectarse o terminar el turno. El id del domiciliario
 * sale de su sesión, nunca del cuerpo: nadie puede mover pedidos de otro. Lo
 * hace el bot (`/api/internal/courier-action`), con las mismas reglas y avisos
 * que los botones de WhatsApp.
 */
export async function POST(request: Request) {
  const session = await currentCourier();
  if (!session) return Response.json({ error: "No autenticado" }, { status: 401 });

  const body = await readJsonObject(request);
  if (!body) return Response.json({ error: "Falta la acción" }, { status: 400 });

  let input: Record<string, unknown> | null = null;
  if (body.action === "shift_on" || body.action === "shift_off") input = { action: body.action };
  else if (body.action === "debt_done" && positive(body.debtId)) input = { action: "debt_done", debtId: body.debtId };
  else if (body.action === "datafono" && positive(body.tripId) && typeof body.on === "boolean") input = { action: "datafono", tripId: body.tripId, on: body.on };
  else if (isAppActionId(body.action) && positive(body.tripId)) input = { action: body.action, tripId: body.tripId };
  if (!input) return Response.json({ error: "Acción inválida" }, { status: 400 });

  const result = await courierAction(session.courierId, input);
  return Response.json(result.ok ? { ok: true } : { ok: false, error: result.message }, { status: result.ok ? 200 : result.status });
}
