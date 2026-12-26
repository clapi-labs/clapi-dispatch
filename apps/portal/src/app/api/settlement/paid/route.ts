import { getServiceSchedule, setWeekPaid } from "@dispatch/shared/db";
import { duesDeadline } from "@dispatch/shared/domain/weekly-dues";

import { currentSession } from "@/lib/auth";
import { callBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";
import { parseYmd, weekStart } from "@/lib/week";

export const dynamic = "force-dynamic";

/**
 * «Pagó» en Finanzas (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»):
 * `{ courierId, semana, paid }`, con `semana` cualquier fecha de esa semana.
 * Al marcarlo con el plazo ya vencido, si la moto quedó al día y está desconectada,
 * el bot le avisa que ya puede escribir «hola». Marcarlo antes del plazo (la central
 * cuadra desde el domingo) y desmarcar no le avisan nada.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const courierId = Number(body.courierId);
  if (!Number.isInteger(courierId) || courierId <= 0) return Response.json({ error: "Falta la moto" }, { status: 400 });
  if (typeof body.semana !== "string" || !parseYmd(body.semana)) return Response.json({ error: "«semana» debe ser una fecha AAAA-MM-DD válida" }, { status: 400 });
  if (typeof body.paid !== "boolean") return Response.json({ error: "«paid» tiene que ser true o false" }, { status: 400 });

  const session = await currentSession();
  await setWeekPaid(courierId, weekStart(body.semana), body.paid, session?.userId ?? null);
  if (body.paid && Date.now() >= duesDeadline(body.semana, await getServiceSchedule()).getTime()) await callBot("/api/internal/notify", { duesCleared: courierId });
  return Response.json({ ok: true });
}
