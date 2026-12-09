import { callBot } from "@/lib/bot";
import { attachmentKind, attachmentMime, MAX_ATTACHMENT_BYTES } from "@/lib/attachments";

export const dynamic = "force-dynamic";

/**
 * La central manda desde el chat una foto, un documento o una nota de voz
 * (`multipart/form-data`: `file`, `kind` y, si quiere, `caption`). Se revisa
 * aquí el tipo y el peso, y lo demás lo hace el bot (`/api/internal/send-media`),
 * que es el único que habla con WhatsApp y escribe en la carpeta de archivos.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const conversationId = Number((await params).id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) return Response.json({ error: "Chat inválido" }, { status: 400 });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "Falta el archivo" }, { status: 400 });

  const asked = form?.get("kind");
  const kind = asked === "audio" ? "audio" : attachmentKind(file.type, file.name);
  if (!kind) return Response.json({ error: "WhatsApp no acepta ese tipo de archivo", reason: "bad_type" }, { status: 400 });
  if (file.size > MAX_ATTACHMENT_BYTES[kind]) return Response.json({ error: "El archivo pesa demasiado", reason: "too_big" }, { status: 400 });

  const caption = form?.get("caption");
  const result = await callBot("/api/internal/send-media", {
    conversationId,
    kind,
    mime: kind === "audio" ? file.type || "audio/webm" : attachmentMime(file.type, file.name),
    filename: file.name,
    caption: typeof caption === "string" ? caption : "",
    data: Buffer.from(await file.arrayBuffer()).toString("base64"),
  });
  return Response.json(result.ok ? { ok: true } : { ok: false, reason: result.reason }, { status: result.ok ? 200 : 502 });
}
