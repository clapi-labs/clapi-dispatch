import { getPromiseReport } from "@dispatch/shared/db";

import { addDays, bogotaDate, dayStart, parseYmd } from "@/lib/week";

export const dynamic = "force-dynamic";

/**
 * Lo prometido contra lo real (#163) de los domicilios entregados un día
 * (`?dia=AAAA-MM-DD`; sin él, hoy en Colombia): cumplimiento por rango,
 * calculado contra real y tiempo en la maleta.
 */
export async function GET(request: Request) {
  const dia = new URL(request.url).searchParams.get("dia") ?? bogotaDate(new Date());
  if (!parseYmd(dia)) return Response.json({ error: "«dia» debe ser una fecha AAAA-MM-DD válida" }, { status: 400 });
  return Response.json({ dia, ...(await getPromiseReport(dayStart(dia), dayStart(addDays(dia, 1)))) });
}
