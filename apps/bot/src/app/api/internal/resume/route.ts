import { after } from "next/server";

import { resumeAfterCentral } from "@/bot/intake";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/**
 * La central le devolvió el chat al bot desde el portal: el bot retoma lo que
 * el restaurante escribió mientras tanto (`resumeAfterCentral`).
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  const { conversationId } = (await request.json().catch(() => ({}))) as { conversationId?: number };
  if (!conversationId) return Response.json({ error: "Falta conversationId" }, { status: 400 });

  // Después de responderle al portal: el modelo puede tardar unos segundos.
  after(() => resumeAfterCentral(conversationId).catch((error) => console.error("[resume] no se pudo retomar el chat:", error)));
  return Response.json({ ok: true });
}
