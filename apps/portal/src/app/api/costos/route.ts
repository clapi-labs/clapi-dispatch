import { usageReport } from "@dispatch/shared/db";

import { isUserAdmin } from "@/lib/admin";
import { costRange } from "@/lib/cost-range";

export const dynamic = "force-dynamic";

/** El reporte de costos y volumen (docs/METRICAS-Y-COSTOS.md): conteos y
 *  costos, nunca el contenido. Solo `PORTAL_ADMIN_EMAILS`. */
export async function GET(request: Request) {
  if (!(await isUserAdmin())) return Response.json({ error: "Solo administradores" }, { status: 403 });
  const range = costRange(new URL(request.url).searchParams);
  if ("error" in range) return Response.json(range, { status: 400 });
  return Response.json(await usageReport(range.from, range.to));
}
