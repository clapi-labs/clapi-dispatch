import { eq } from "drizzle-orm";

import { db, getBusinessState, pushCentralMessage, recordSignal, schema } from "@dispatch/shared/db";

import { recordMessage } from "@/db/queries/conversation";
import { toPortalAudio } from "@/services/media/audio";
import { MAX_AUDIO_BYTES, MAX_DOCUMENT_BYTES, storeFile, storeImageBytes } from "@/services/media/store";
import { MAX_IMAGE_BYTES, sendMedia, uploadMedia } from "@/services/whatsapp/client";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/** Lo que acepta WhatsApp como documento (además de las fotos y los audios). */
const DOCUMENT_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
]);
const IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

type Body = { conversationId?: number; kind?: string; mime?: string; filename?: string; caption?: string; data?: string };

/**
 * La central manda desde el chat del portal una foto, un documento o una nota
 * de voz (docs/INTERVENCION-MANUAL.md, «Conversaciones»). Igual que un texto
 * (`/api/internal/send`): el chat queda intervenido y el mensaje en el hilo
 * como `agent`, con su archivo guardado para verlo u oírlo ahí.
 *
 * La nota de voz llega como la grabó el navegador (WebM, MP4 u OGG) y sale a
 * WhatsApp como audio M4A (AAC). Como nota de voz (OGG/Opus con `voice`) Meta
 * la aceptaba al enviarla pero no la entregaba (131053): en producción no llegó
 * ninguna.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  const body = (await request.json().catch(() => null)) as Body | null;
  const conversationId = Number(body?.conversationId);
  const kind = body?.kind;
  const mime = (body?.mime ?? "").split(";")[0].trim().toLowerCase();
  const caption = body?.caption?.trim().slice(0, 1000) || "";
  if (!Number.isInteger(conversationId) || conversationId <= 0 || typeof body?.data !== "string") return Response.json({ error: "Falta el archivo" }, { status: 400 });
  if (kind !== "image" && kind !== "document" && kind !== "audio") return Response.json({ error: "Tipo de archivo inválido" }, { status: 400 });

  const bytes = Buffer.from(body.data, "base64");
  const max = kind === "image" ? MAX_IMAGE_BYTES : kind === "audio" ? MAX_AUDIO_BYTES : MAX_DOCUMENT_BYTES;
  if (bytes.length === 0 || bytes.length > max) return Response.json({ error: "El archivo pesa demasiado", reason: "too_big" }, { status: 400 });
  if (kind === "image" && !IMAGE_TYPES.has(mime)) return Response.json({ error: "Solo fotos JPG o PNG", reason: "bad_type" }, { status: 400 });
  if (kind === "document" && !DOCUMENT_TYPES.has(mime)) return Response.json({ error: "WhatsApp no acepta ese tipo de documento", reason: "bad_type" }, { status: 400 });
  if (kind === "audio" && !mime.startsWith("audio/") && mime !== "video/webm") return Response.json({ error: "No es un audio", reason: "bad_type" }, { status: 400 });

  const [conversation] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conversation) return Response.json({ error: "No existe" }, { status: 404 });

  // Lo que se manda a WhatsApp: la foto o el documento tal cual; el audio, en M4A.
  const filename = (body.filename?.trim() || (kind === "document" ? "documento" : kind === "image" ? "foto.jpg" : "nota-de-voz.m4a")).slice(0, 200);
  let out: { bytes: Buffer; mime: string } = { bytes, mime };
  if (kind === "audio") {
    const audio = await toPortalAudio(bytes);
    if (!audio) return Response.json({ error: "No se pudo preparar la nota de voz", reason: "convert_failed" }, { status: 502 });
    out = { bytes: audio.bytes, mime: audio.mime };
  }

  // Lo que se guarda para verlo en el chat del portal (el audio ya va en M4A).
  const stored = kind === "image" ? await storeImageBytes(bytes) : await storeFile(out, kind, kind === "document" ? filename : null);

  // Como un texto de la central: el chat queda intervenido (salvo en la pausa general).
  if (!(await getBusinessState()).paused) {
    await db
      .update(schema.conversations)
      .set({ botPaused: true, escalationReason: conversation.escalationReason ?? "Un operador tomó la conversación." })
      .where(eq(schema.conversations.id, conversationId));
    if (!conversation.botPaused) await recordSignal("takeover");
  }

  const mediaId = await uploadMedia(out.bytes, out.mime, kind === "audio" ? "nota-de-voz.m4a" : filename, max);
  const sent: { ok: true; messageId: string | null } | { ok: false; reason: string } = mediaId
    ? await sendMedia(
        conversation.phone,
        kind === "audio" ? { kind, id: mediaId, voice: false } : kind === "document" ? { kind, id: mediaId, filename, caption } : { kind, id: mediaId, caption },
      )
    : { ok: false, reason: "upload_failed" };

  const text = kind === "audio" ? "[Audio]" : kind === "document" ? `[Documento] ${filename}${caption ? `\n${caption}` : ""}` : `[Imagen]${caption ? ` ${caption}` : ""}`;
  await recordMessage(conversationId, "agent", text, { waMessageId: sent.ok ? sent.messageId : null, sent: sent.ok, media: stored });
  await pushCentralMessage(conversation.phone, text);

  return Response.json(sent.ok ? { ok: true } : { ok: false, reason: sent.reason }, { status: sent.ok ? 200 : 502 });
}
