import { eq } from "drizzle-orm";

import { db, schema } from "@dispatch/shared/db";

export const dynamic = "force-dynamic";

/**
 * La foto de un restaurante o un motorizado (`/api/foto/restaurante/12?v=…`).
 * En la base está como `data:image/…;base64`; la bandeja de chats la mandaba
 * dentro de la lista (440 KB de 485) y la lista se baja con cada mensaje. Aquí
 * se sirve una vez y el navegador la guarda: `v` cambia cuando cambia la foto.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0 || (kind !== "restaurante" && kind !== "moto")) return new Response(null, { status: 404 });

  const table = kind === "moto" ? schema.couriers : schema.restaurants;
  const [row] = await db.select({ photo: table.photo }).from(table).where(eq(table.id, n)).limit(1);
  const match = row?.photo?.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/);
  if (!match) return new Response(null, { status: 404 });

  return new Response(Buffer.from(match[2], "base64"), {
    headers: { "Content-Type": match[1], "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
