import { owesDues } from "@dispatch/shared/db";
import type { CourierStatus } from "@dispatch/shared/db/schema";

import { removeCourier, setCourierAdmin, setCourierEmergency, setCourierPhoto, setCourierPriority, updateCourierContact, updateCourierStatus } from "@/db/queries/couriers";
import { callBot, notifyBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";
import { isValidPhoto } from "@/lib/photo";

export const dynamic = "force-dynamic";

const VALID_STATUSES = ["available", "busy", "paused", "offline"];

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = (await readJsonObject(request)) ?? {};

  // Quitar de la flota: el bot le avisa y le dice cómo pedir volver.
  if (body.active === false) {
    if (await removeCourier(Number(id))) await callBot("/api/internal/notify", { removedCourier: Number(id) });
    return Response.json({ ok: true });
  }

  // Nombre y número desde «Editar» en Flota.
  if ("name" in body || "phone" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const phone = typeof body.phone === "string" ? body.phone.replace(/\D/g, "") : "";
    if (!name) return Response.json({ error: "Falta el nombre" }, { status: 400 });
    if (phone.length < 10) return Response.json({ error: "El número está incompleto" }, { status: 400 });
    const courier = await updateCourierContact(Number(id), { name: name.slice(0, 80), phone });
    if (courier === "taken") return Response.json({ error: "Ese número ya es de otro motorizado" }, { status: 409 });
    return courier ? Response.json(courier) : Response.json({ error: "No existe" }, { status: 404 });
  }

  if ("photo" in body) {
    if (!isValidPhoto(body.photo)) return Response.json({ error: "Foto inválida" }, { status: 400 });
    const courier = await setCourierPhoto(Number(id), body.photo);
    return courier ? Response.json(courier) : Response.json({ error: "No existe" }, { status: 404 });
  }

  // Prioridad en la asignación sin ser administrador. Solo cambia el algoritmo, no su estado.
  if ("isPriority" in body) {
    if (typeof body.isPriority !== "boolean") return Response.json({ error: "isPriority tiene que ser true o false" }, { status: 400 });
    const courier = await setCourierPriority(Number(id), body.isPriority);
    return courier ? Response.json(courier) : Response.json({ error: "No existe" }, { status: 404 });
  }

  // Administrador (#120): exento del cuadre semanal y con prioridad en la asignación. Solo cambia eso, no su estado.
  if ("isAdmin" in body) {
    if (typeof body.isAdmin !== "boolean") return Response.json({ error: "isAdmin tiene que ser true o false" }, { status: 400 });
    const courier = await setCourierAdmin(Number(id), body.isAdmin);
    return courier ? Response.json(courier) : Response.json({ error: "No existe" }, { status: 404 });
  }

  if (typeof body.emergency === "boolean") {
    const courier = await setCourierEmergency(Number(id), body.emergency);
    return courier ? Response.json(courier) : Response.json({ error: "No existe" }, { status: 404 });
  }

  // La emergencia solo se pone y se quita con `emergency`: así siempre va con su chat.
  if (body.status === "paused") {
    return Response.json({ error: "Usa emergency" }, { status: 400 });
  }

  if (typeof body.status !== "string" || !VALID_STATUSES.includes(body.status)) {
    return Response.json({ error: "Estado inválido" }, { status: 400 });
  }

  // Conectar a una moto que debe el cuadre semanal: solo si la central lo
  // confirmó en la advertencia (`waiveDues`).
  const waiveDues = body.waiveDues === true;
  if (body.status === "available" && !waiveDues && (await owesDues(Number(id)))) {
    return Response.json({ error: "Debe el cuadre semanal", owesDues: true }, { status: 409 });
  }

  const { courier, returned } = await updateCourierStatus(Number(id), body.status as CourierStatus, { waiveDues });
  await notifyBot({ unassigned: returned.map((tripId) => ({ tripId, courierId: Number(id) })) });
  return Response.json(courier);
}
