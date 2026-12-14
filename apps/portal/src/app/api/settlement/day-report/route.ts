import { getCourierDayReportConfig, setCourierDayReportAuto } from "@dispatch/shared/db";

import { askBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";
import { parseYmd } from "@/lib/week";

export const dynamic = "force-dynamic";

/**
 * «Reporte a domiciliarios» en Finanzas.
 * - GET: si el envío solo al cierre está prendido.
 * - PUT `{ auto }`: lo prende o lo apaga.
 * - POST `{ dia }`: manda ya el reporte de esa jornada a cada moto que trabajó
 *   (lo envía el bot) y dice a cuántas les salió.
 */
export async function GET() {
  const config = await getCourierDayReportConfig();
  return Response.json({ auto: config.auto, lastSent: config.lastSent });
}

export async function PUT(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  if (typeof body.auto !== "boolean") return Response.json({ error: "«auto» tiene que ser true o false" }, { status: 400 });
  const config = await setCourierDayReportAuto(body.auto);
  return Response.json({ auto: config.auto, lastSent: config.lastSent });
}

export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  if (typeof body.dia !== "string" || !parseYmd(body.dia)) return Response.json({ error: "«dia» debe ser una fecha AAAA-MM-DD válida" }, { status: 400 });
  // Uno por moto, en orden: con toda la flota puede tardar más que una consulta normal.
  const result = await askBot<{ sent: number; failed: string[] }>("/api/internal/notify", { courierDayReport: body.dia }, { timeoutMs: 60_000 });
  if (!result.ok) return Response.json({ error: "El bot no respondió. Intenta de nuevo en un momento." }, { status: 502 });
  return Response.json({ sent: result.data.sent, failed: result.data.failed });
}
