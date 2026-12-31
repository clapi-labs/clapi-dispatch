import { isAppActionId } from "@dispatch/shared";

import { performCourierAppAction, type CourierAppInput } from "@/bot/courier-app-actions";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/**
 * Lo que el domiciliario toca en la app (docs/APP-MOTORIZADOS.md): el portal
 * autentica su sesión y manda aquí `{ courierId, action, tripId | debtId }`. El
 * bot hace lo mismo que con el botón de WhatsApp (marcar el paso, avisar al
 * restaurante y a la central). Responde 200 si quedó hecho (o ya estaba hecho)
 * y 409 con el motivo si el paso ya no aplica.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  const body = (await request.json().catch(() => null)) as { courierId?: unknown; action?: unknown; tripId?: unknown; debtId?: unknown; on?: unknown } | null;
  if (!body || !positive(body.courierId)) return Response.json({ ok: false, message: "Falta el domiciliario" }, { status: 400 });

  let input: CourierAppInput | null = null;
  if (body.action === "shift_on" || body.action === "shift_off") input = { action: body.action };
  else if (body.action === "debt_done" && positive(body.debtId)) input = { action: "debt_done", debtId: body.debtId };
  else if (body.action === "datafono" && positive(body.tripId) && typeof body.on === "boolean") input = { action: "datafono", tripId: body.tripId, on: body.on };
  else if (isAppActionId(body.action) && positive(body.tripId)) input = { action: body.action, tripId: body.tripId };
  if (!input) return Response.json({ ok: false, message: "Acción inválida" }, { status: 400 });

  const result = await performCourierAppAction(body.courierId, input);
  return Response.json(result, { status: result.ok ? 200 : result.reason === "unknown" ? 404 : 409 });
}
