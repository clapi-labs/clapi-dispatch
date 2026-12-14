import { assignTripTo, db, recordSignal, returnTripToDispatch, schema } from "@dispatch/shared/db";
import { eq } from "drizzle-orm";

import { notifyBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

/**
 * La central por encima del algoritmo. Un pedido pendiente se asigna a esa moto;
 * uno que ya tenía moto se le quita primero, lo haya recogido o no (la central
 * siempre puede reasignar; solo no un pedido ya entregado o cancelado). Con
 * `courierId` nulo, solo se le quita: se vuelve a asignar solo.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const tripId = Number((await params).id);
  const body = await readJsonObject(request);
  // `courierId` es obligatorio: un número, o `null` para solo quitarle el pedido. Sin él (o con un cuerpo
  // que no es un objeto) no se hace nada: no se le quita el pedido a nadie por un cuerpo mal formado.
  if (!body || !("courierId" in body) || (body.courierId !== null && typeof body.courierId !== "number")) {
    return Response.json({ error: "Falta courierId (un número, o null para solo quitarlo)" }, { status: 400 });
  }
  const courierId = body.courierId as number | null;

  const [trip] = await db.select({ status: schema.trips.status }).from(schema.trips).where(eq(schema.trips.id, tripId)).limit(1);
  if (!trip) return Response.json({ error: "No existe" }, { status: 404 });

  const unassigned: { tripId: number; courierId: number; pickedUp?: boolean }[] = [];
  if (trip.status !== "pending") {
    if (trip.status !== "en_route" && trip.status !== "assigned") return Response.json({ error: "Ese pedido ya terminó" }, { status: 409 });
    const returned = await returnTripToDispatch(tripId, { force: true });
    if (!returned) return Response.json({ error: "Ese pedido ya terminó" }, { status: 409 });
    if (returned.courierId) unassigned.push({ tripId, courierId: returned.courierId, ...(returned.pickedUp ? { pickedUp: true } : {}) });
  }

  const assigned = typeof courierId === "number" ? await assignTripTo(tripId, courierId, { byHand: true }) : null;
  // Quitárselo a una moto cuenta como reasignar, aunque no elija otra.
  if (trip.status !== "pending") await recordSignal("reassigned", { tripId });
  else if (assigned) await recordSignal("manual_assign", { tripId });
  await notifyBot({ unassigned, assigned: assigned ? [tripId] : [] });
  if (typeof courierId === "number" && !assigned) return Response.json({ error: "Esa moto ya no está disponible" }, { status: 409 });
  return Response.json({ ok: true });
}
