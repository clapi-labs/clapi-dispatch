import { getCourierDayReportConfig, setCourierDayReportTime, validateReportTime } from "@dispatch/shared/db";

import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * La hora a la que el bot manda solo el reporte del día a los domiciliarios (docs/FLUJO-DOMICILIARIO.md).
 * - GET: la hora guardada («HH:MM» de Cali) y la última jornada enviada.
 * - PUT `{ sendAt }`: la cambia (de las 02:00 a las 23:59).
 */
export async function GET() {
  return Response.json(await getCourierDayReportConfig());
}

export async function PUT(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const checked = validateReportTime(body.sendAt);
  if ("error" in checked) return Response.json({ error: checked.error }, { status: 400 });
  return Response.json(await setCourierDayReportTime(checked.sendAt));
}
