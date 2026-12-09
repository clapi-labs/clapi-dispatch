import { getFinanceConfig, saveFinanceConfig, validPesos } from "@dispatch/shared/db";

import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/** El recargo por datáfono (docs/INTERVENCION-MANUAL.md, «Ajustes en las cuentas»). */
export async function GET() {
  return Response.json(await getFinanceConfig());
}

/** `{ datafonoSurcharge }` en pesos; 0 lo apaga. Aplica a las entregas desde ahora. */
export async function PUT(request: Request) {
  const body = await readJsonObject(request);
  const datafonoSurcharge = validPesos(body?.datafonoSurcharge);
  if (datafonoSurcharge === null) return Response.json({ error: "El recargo tiene que ser un valor en pesos, de 0 en adelante" }, { status: 400 });
  await saveFinanceConfig({ datafonoSurcharge });
  return Response.json({ datafonoSurcharge });
}
