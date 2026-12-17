import { eq } from "drizzle-orm";

import { courierAppAccount, db, MIN_APP_PASSWORD_LENGTH, removeCourierAppAccess, schema, setCourierAppAccess } from "@dispatch/shared/db";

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
  };
}

/** El acceso del domiciliario a su app (docs/APP-MOTORIZADOS.md): si lo tiene, si le reemplaza WhatsApp y cuándo entró por última vez. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = await courierId(params);
  if (id === null) return Response.json({ error: "No existe" }, { status: 404 });
  return Response.json(await status(id));
}

/**
 * Fija o cambia la clave (`password`) y elige si la app reemplaza a WhatsApp
 * (`replacesWhatsapp`). Cambiar la clave cierra sus sesiones abiertas: tiene que
 * entrar otra vez con la nueva. Sin cuenta, la clave es obligatoria.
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
  const saved = await setCourierAppAccess({ courierId: id, password, replacesWhatsapp });
  if (!saved) return Response.json({ error: "Falta la clave para crear el acceso." }, { status: 400 });
  if (password !== undefined) await closeCourierSessions(id);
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
