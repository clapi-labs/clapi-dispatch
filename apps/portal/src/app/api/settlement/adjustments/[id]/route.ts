import { deleteCourierAdjustment } from "@dispatch/shared/db";

export const dynamic = "force-dynamic";

/** Quitar un ajuste de Finanzas. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "No existe" }, { status: 404 });
  return (await deleteCourierAdjustment(id)) ? Response.json({ ok: true }) : Response.json({ error: "No existe" }, { status: 404 });
}
