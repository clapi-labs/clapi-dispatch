import { validatePrice } from "@dispatch/shared";
import { addUsagePrice, listUsagePrices } from "@dispatch/shared/db";

import { isUserAdmin } from "@/lib/admin";
import { currentSession } from "@/lib/auth";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/** Los precios con que se calculan los costos. Solo `PORTAL_ADMIN_EMAILS`. */
export async function GET() {
  if (!(await isUserAdmin())) return Response.json({ error: "Solo administradores" }, { status: 403 });
  return Response.json({ prices: await listUsagePrices() });
}

/** Un precio nuevo: vale desde ahora y no cambia lo que ya pasó. */
export async function POST(request: Request) {
  if (!(await isUserAdmin())) return Response.json({ error: "Solo administradores" }, { status: 403 });
  const checked = validatePrice(await readJsonObject(request));
  if ("error" in checked) return Response.json(checked, { status: 400 });
  const session = await currentSession();
  await addUsagePrice(checked, session?.userId ?? null);
  return Response.json({ prices: await listUsagePrices() }, { status: 201 });
}
