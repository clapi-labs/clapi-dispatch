import { listFareRules, saveFareRule, validateFareRule } from "@dispatch/shared/db";

import { currentSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Las reglas de precio restaurantes → zonas (`db/fare-rules.ts`). */
export async function GET() {
  return Response.json(await listFareRules());
}

/** Una regla nueva: `{ restaurantIds, zoneIds, price }`. Manda desde la
 *  siguiente cotización; los pedidos que ya tienen precio no cambian. */
export async function POST(request: Request) {
  const checked = validateFareRule(await request.json().catch(() => null));
  if ("error" in checked) return Response.json({ error: checked.error }, { status: 400 });
  const session = await currentSession();
  const result = await saveFareRule(null, checked.input, session?.userId ?? null);
  if ("error" in result) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result.rule, { status: 201 });
}
