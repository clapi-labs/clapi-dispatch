import { deleteCourierSubscription, getVapidKeys, saveCourierSubscription } from "@dispatch/shared/db";

import { currentCourier } from "@/lib/courier-auth";

export const dynamic = "force-dynamic";

/**
 * El aviso de pedido nuevo en este celular (docs/APP-MOTORIZADOS.md). GET da la
 * llave pública; POST guarda la suscripción; DELETE la quita.
 */

const unauthorized = () => Response.json({ error: "No autenticado" }, { status: 401 });

export async function GET() {
  if (!(await currentCourier())) return unauthorized();
  const { publicKey } = await getVapidKeys();
  return Response.json({ publicKey });
}

export async function POST(request: Request) {
  const session = await currentCourier();
  if (!session) return unauthorized();
  const sub = (await request.json().catch(() => null))?.subscription;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string" || !endpoint.startsWith("https://") || endpoint.length > 2000 || p256dh.length > 200 || auth.length > 100) {
    return Response.json({ error: "Suscripción inválida" }, { status: 400 });
  }
  const origin = request.headers.get("origin") ?? new URL(request.url).origin;
  await saveCourierSubscription({ sessionId: session.sessionId, endpoint, p256dh, auth, origin });
  return Response.json({ ok: true });
}

export async function DELETE(request: Request) {
  const session = await currentCourier();
  if (!session) return unauthorized();
  const endpoint = (await request.json().catch(() => null))?.endpoint;
  if (typeof endpoint !== "string") return Response.json({ error: "Falta endpoint" }, { status: 400 });
  await deleteCourierSubscription(session.sessionId, endpoint);
  return Response.json({ ok: true });
}
