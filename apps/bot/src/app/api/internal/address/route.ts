import { after } from "next/server";

import { answerAdvisorQuery, type AdvisorAnswer } from "@/bot/advisor";
import { resumePending } from "@/bot/intake";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/**
 * El asesor respondió en el portal una consulta de dirección: si es válida y
 * cuánto vale. El bot retoma la conversación con el restaurante.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  const { conversationId, respuestas } = (await request.json().catch(() => ({}))) as { conversationId?: number; respuestas?: AdvisorAnswer[] };
  if (!conversationId || !Array.isArray(respuestas)) return Response.json({ error: "Falta conversationId o respuestas" }, { status: 400 });

  const result = await answerAdvisorQuery(conversationId, respuestas);
  // Lo que el restaurante escribió mientras la central revisaba se atiende ya.
  // Después de responderle al portal: el modelo puede tardar unos segundos.
  if (result.ok) {
    after(() =>
      resumePending(conversationId, { onlyNews: !!result.rejected }).catch((error) => console.error("[address] no se pudo seguir con lo pendiente:", error)),
    );
  }
  return result.ok ? Response.json({ ok: true }) : Response.json({ ok: false, reason: result.error }, { status: result.status });
}
