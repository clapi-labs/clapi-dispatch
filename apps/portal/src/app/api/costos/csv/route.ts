import { toCsv } from "@dispatch/shared";
import { listServiceUsage, listUsageDays, listUsageRestaurants } from "@dispatch/shared/db";

import { isUserAdmin } from "@/lib/admin";
import { daysCsv, hoursCsv, restaurantsCsv, servicesCsv, type CsvTable } from "@/lib/cost-csv";
import { costRange } from "@/lib/cost-range";

export const dynamic = "force-dynamic";

const TABLES: Record<string, (from: string, to: string) => Promise<CsvTable>> = {
  servicios: async (from, to) => {
    const [services, restaurants] = await Promise.all([listServiceUsage(from, to), listUsageRestaurants(from, to)]);
    return servicesCsv(services, restaurants);
  },
  dias: async (from, to) => daysCsv((await listUsageDays(from, to)).days),
  horas: async (from, to) => hoursCsv((await listUsageDays(from, to)).days),
  restaurantes: async (from, to) => restaurantsCsv(await listUsageRestaurants(from, to)),
};

/** Una tabla del reporte de costos, para Excel:
 *  `?tabla=servicios|dias|horas|restaurantes`. Solo `PORTAL_ADMIN_EMAILS`. */
export async function GET(request: Request) {
  if (!(await isUserAdmin())) return Response.json({ error: "Solo administradores" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const range = costRange(params);
  if ("error" in range) return Response.json(range, { status: 400 });
  const name = params.get("tabla") ?? "";
  if (!Object.hasOwn(TABLES, name)) return Response.json({ error: "Esa tabla no existe" }, { status: 400 });
  const { header, rows } = await TABLES[name](range.from, range.to);
  return new Response(toCsv(header, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="costos-${name}-${range.from}-a-${range.to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
