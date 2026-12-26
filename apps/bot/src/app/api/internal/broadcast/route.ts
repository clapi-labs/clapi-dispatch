import { broadcastToRestaurants } from "@/bot/broadcast";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/**
 * Un aviso de la central a todos los restaurantes (fechas especiales del
 * horario, docs/BOT.md, «Horario»). Responde a quién le llegó y a quién no.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  const { text } = (await request.json().catch(() => ({}))) as { text?: string };
  const body = text?.trim();
  if (!body) return Response.json({ error: "Falta el texto" }, { status: 400 });

  return Response.json(await broadcastToRestaurants(body));
}
