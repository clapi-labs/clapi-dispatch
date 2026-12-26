import { eq } from "drizzle-orm";

import { courierAppAccount, courierHasPush, db, MIN_APP_PASSWORD_LENGTH, removeCourierAppAccess, schema, setCourierAppAccess } from "@dispatch/shared/db";

import { callBot } from "@/lib/bot";
import { closeCourierSessions, courierSessionCount } from "@/lib/courier-auth";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

async function courierId(params: Promise<{ id: string }>): Promise<number | null> {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await db.select({ id: schema.couriers.id, simulated: schema.couriers.simulated }).from(schema.couriers).where(eq(schema.couriers.id, id)).limit(1);
  return row && !row.simulated ? row.id : null;
}

async function status(id: number) {
  const account = await courierAppAccount(id);
  return {
    enabled: account !== null,
    replacesWhatsapp: account?.replacesWhatsapp ?? true,
    lastLoginAt: account?.lastLoginAt?.toISOString() ?? null,
    passwordSetAt: account?.passwordSetAt.toISOString() ?? null,
    sessions: account ? await courierSessionCount(id) : 0,
    alerts: account ? await courierHasPush(id) : false,
  };
}

/** El acceso del domiciliario a su app (docs/APP-MOTORIZADOS.md): si lo tiene, si le reemplaza WhatsApp y cuándo entró por última vez. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = await courierId(params);
  if (id === null) return Response.json({ error: "No existe" }, { status: 404 });
  return Response.json(await status(id));
}

/**
 * Crea el acceso (sin clave: entra con el enlace de WhatsApp) y elige si la app
 * reemplaza a WhatsApp (`replacesWhatsapp`). `password` solo existe para las
 * cuentas de antes del enlace; cambiarla cierra sus sesiones.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = await courierId(params);
  if (id === null) return Response.json({ error: "No existe" }, { status: 404 });

  const body = (await readJsonObject(request)) ?? {};
  const password = typeof body.password === "string" ? body.password : undefined;
  const replacesWhatsapp = typeof body.replacesWhatsapp === "boolean" ? body.replacesWhatsapp : undefined;
  if (password !== undefined && (password.length < MIN_APP_PASSWORD_LENGTH || password.length > 100)) {
    return Response.json({ error: `La clave debe tener al menos ${MIN_APP_PASSWORD_LENGTH} caracteres.` }, { status: 400 });
  }
  await setCourierAppAccess({ courierId: id, password, replacesWhatsapp });
  if (password !== undefined) await closeCourierSessions(id);
  return Response.json(await status(id));
}

/**
 * Le manda por WhatsApp el enlace para entrar a su app (crea el acceso si no lo
 * tenía). Si WhatsApp no lo deja salir (no ha escrito en las últimas 24 horas),
 * lo dice: que escriba «app» al número del bot y el enlace le llega en ese
 * momento.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = await courierId(params);
  if (id === null) return Response.json({ error: "No existe" }, { status: 404 });
  const sent = await callBot("/api/internal/app-link", { courierId: id });
  if (!sent.ok) {
    const reason =
      sent.reason === "no_portal"
        ? "Falta configurar el dominio del portal en el bot (PORTAL_HOST)."
        : "No se pudo mandar el enlace por WhatsApp. Si no ha escrito en las últimas 24 horas, pídele que escriba «app» al WhatsApp de Clapi.";
    return Response.json({ error: reason, ...(await status(id)) }, { status: 502 });
  }
  return Response.json(await status(id));
}

/** Quita el acceso: sus sesiones se cierran y vuelve a recibir todo por WhatsApp. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = await courierId(params);
  if (id === null) return Response.json({ error: "No existe" }, { status: 404 });
  await removeCourierAppAccess(id);
  await closeCourierSessions(id);
  return Response.json(await status(id));
}
