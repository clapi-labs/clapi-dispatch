import { addCourierAdjustment } from "@dispatch/shared/db";

import { currentSession } from "@/lib/auth";
import { readJsonObject } from "@/lib/json";
import { parseYmd, weekStart } from "@/lib/week";

export const dynamic = "force-dynamic";

/**
 * «+ Ajuste» en Finanzas (docs/INTERVENCION-MANUAL.md, «Ajustes en las
 * cuentas»): `{ courierId, semana, amount, reason }`. `amount` en pesos:
 * positivo suma a lo que la moto le debe a la agencia esa semana, negativo resta.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const courierId = Number(body.courierId);
  const amount = body.amount;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!Number.isInteger(courierId) || courierId <= 0) return Response.json({ error: "Falta la moto" }, { status: 400 });
  if (typeof body.semana !== "string" || !parseYmd(body.semana)) return Response.json({ error: "«semana» debe ser una fecha AAAA-MM-DD válida" }, { status: 400 });
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 10_000_000) {
    return Response.json({ error: "El ajuste tiene que ser un valor en pesos distinto de 0" }, { status: 400 });
  }
  if (!reason) return Response.json({ error: "Escribe el motivo del ajuste" }, { status: 400 });

  const session = await currentSession();
  const row = await addCourierAdjustment({ courierId, weekStart: weekStart(body.semana), amount, reason: reason.slice(0, 200), userId: session?.userId ?? null });
  return Response.json(row, { status: 201 });
}
