import { eq } from "drizzle-orm";

import { db, schema } from "@dispatch/shared/db";

import { setCourierPhoto } from "@/db/queries/couriers";
import { currentCourier } from "@/lib/courier-auth";
import { readJsonObject } from "@/lib/json";
import { isValidPhoto, photoResponse } from "@/lib/photo";

export const dynamic = "force-dynamic";

/**
 * La foto del domiciliario, desde su app: GET la sirve y POST `{ photo }` la
 * cambia (o la quita con `null`). Es la misma que ve la central en Flota,
 * Viajes y Chats. El id sale siempre de su sesión.
 */
const unauthorized = () => Response.json({ error: "No autenticado" }, { status: 401 });

export async function GET() {
  const session = await currentCourier();
  if (!session) return unauthorized();
  const [row] = await db.select({ photo: schema.couriers.photo }).from(schema.couriers).where(eq(schema.couriers.id, session.courierId)).limit(1);
  return photoResponse(row?.photo);
}

export async function POST(request: Request) {
  const session = await currentCourier();
  if (!session) return unauthorized();
  const body = await readJsonObject(request);
  if (!body || !isValidPhoto(body.photo)) return Response.json({ error: "Foto inválida" }, { status: 400 });
  await setCourierPhoto(session.courierId, body.photo);
  return Response.json({ ok: true });
}
