import { deleteFareRule, saveFareRule, validateFareRule } from "@dispatch/shared/db";

import { currentSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Cambiar los restaurantes, las zonas o el precio de una regla. */
export async function PUT(request: Request, { params }: Params) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return Response.json({ error: "Regla inválida" }, { status: 400 });
  const checked = validateFareRule(await request.json().catch(() => null));
  if ("error" in checked) return Response.json({ error: checked.error }, { status: 400 });
  const session = await currentSession();
  const result = await saveFareRule(id, checked.input, session?.userId ?? null);
  if ("error" in result) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result.rule);
}

/** Quitar la regla: desde la siguiente cotización vuelve la tabla por km. */
export async function DELETE(_request: Request, { params }: Params) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return Response.json({ error: "Regla inválida" }, { status: 400 });
  return (await deleteFareRule(id)) ? Response.json({ ok: true }) : Response.json({ error: "Esa regla ya no existe" }, { status: 404 });
}
