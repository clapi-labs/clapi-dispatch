import { sendCourierAppLink } from "@/bot/courier-app-link";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/**
 * Le manda al domiciliario el enlace para entrar a su app (docs/APP-MOTORIZADOS.md).
 * Lo pide el portal: la central desde Flota, o el propio domiciliario desde la
 * pantalla de entrada con su número. El portal ya revisó quién es.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });
  const body = (await request.json().catch(() => null)) as { courierId?: unknown } | null;
  const courierId = body?.courierId;
  if (typeof courierId !== "number" || !Number.isInteger(courierId) || courierId <= 0) return Response.json({ ok: false, reason: "bad_request" }, { status: 400 });

  const result = await sendCourierAppLink(courierId);
  if (result.ok) return Response.json({ ok: true });
  return Response.json({ ok: false, reason: result.reason }, { status: result.reason === "unknown" ? 404 : 502 });
}
