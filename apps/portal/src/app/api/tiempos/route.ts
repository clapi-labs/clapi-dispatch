import { getPromiseReport } from "@dispatch/shared/db";

import { isUserAdmin } from "@/lib/admin";
import { addDays, bogotaDate, dayStart, parseYmd } from "@/lib/week";

export const dynamic = "force-dynamic";

/**
 * Lo prometido contra lo real (#163) de los domicilios entregados un día
 * (`?dia=AAAA-MM-DD`; sin él, hoy en Colombia): cumplimiento por rango,
 * calculado contra real y tiempo en la maleta. Solo para los desarrolladores
 * (`isUserAdmin`).
 */
export async function GET(request: Request) {
  if (!(await isUserAdmin())) return Response.json({ error: "Solo para desarrolladores" }, { status: 403 });
  const dia = new URL(request.url).searchParams.get("dia") ?? bogotaDate(new Date());
  if (!parseYmd(dia)) return Response.json({ error: "«dia» debe ser una fecha AAAA-MM-DD válida" }, { status: 400 });
  return Response.json({ dia, ...(await getPromiseReport(dayStart(dia), dayStart(addDays(dia, 1)))) });
}
