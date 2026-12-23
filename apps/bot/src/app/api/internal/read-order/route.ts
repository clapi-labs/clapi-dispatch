import { promises as fs } from "node:fs";

import { emptyDraft } from "@dispatch/shared";
import { db, schema } from "@dispatch/shared/db";
import { mediaConfig, resolveMediaPath } from "@dispatch/shared/media";
import { and, eq, inArray } from "drizzle-orm";

import { imageForModel } from "@/services/media/compress";
import { interpretMessage } from "@/services/openai/extract";
import type { DownloadedImage } from "@/services/whatsapp/client";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/** Las fotos que se leen por servicio: más no caben en una lectura. */
const MAX_IMAGES = 4;

/**
 * «Crear servicio» del portal: lee los mensajes que la central señaló con el
 * mismo lector del bot (texto e imágenes) y devuelve la entrega para rellenar
 * el formulario. No guarda nada ni le escribe a nadie.
 *
 * El tiempo se descuenta desde el último mensaje leído: «en 10» dicho hace 6
 * minutos son 4 ahora.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  const { conversationId, messageIds } = (await request.json().catch(() => ({}))) as { conversationId?: unknown; messageIds?: unknown };
  const ids = Array.isArray(messageIds) ? messageIds.filter((id): id is number => Number.isInteger(id)).slice(0, 20) : [];
  if (!Number.isInteger(conversationId) || !ids.length) return Response.json({ error: "Faltan conversationId o messageIds" }, { status: 400 });

  const rows = await db
    .select({ id: schema.messages.id, text: schema.messages.text, at: schema.messages.createdAt, mediaPath: schema.messages.mediaPath, mediaMime: schema.messages.mediaMime })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId as number), inArray(schema.messages.id, ids)))
    .orderBy(schema.messages.id);
  if (!rows.length) return Response.json({ error: "No están esos mensajes" }, { status: 404 });

  const { dir } = mediaConfig();
  const images: DownloadedImage[] = [];
  for (const row of rows) {
    if (images.length >= MAX_IMAGES || !row.mediaPath || !row.mediaMime?.startsWith("image/")) continue;
    const full = resolveMediaPath(dir, row.mediaPath);
    const bytes = full ? await fs.readFile(full).catch(() => null) : null;
    if (!bytes) continue;
    // La foto guardada viene igual de chica que la que llegó: se amplía igual que en el chat.
    const file = await imageForModel({ mimeType: row.mediaMime, bytes });
    images.push({ mimeType: file.mimeType, base64: file.bytes.toString("base64") });
  }
  // «[Imagen] Listo»: lo que el chat muestra de una foto no es texto del pedido.
  const text = rows
    .map((r) => r.text.replace(/^\[(?:Imagen|Foto|Documento|Audio)\]\s*/i, "").trim())
    .filter(Boolean)
    .join("\n");

  const read = await interpretMessage(text, emptyDraft(), images);
  if (read.failed) return Response.json({ error: "No se pudieron leer los mensajes" }, { status: 502 });

  // La entrega con dirección; si ninguna trae, la primera.
  const delivery = read.fields.entregas.find((e) => e.direccionEntrega) ?? read.fields.entregas[0] ?? null;
  const elapsed = Math.max(0, Math.floor((Date.now() - rows[rows.length - 1].at.getTime()) / 60_000));
  const ready = delivery?.listoEnMinutos == null ? null : Math.max(0, delivery.listoEnMinutos - elapsed);

  return Response.json({
    address: delivery?.direccionEntrega ?? null,
    detail: delivery?.detalleDireccion ?? null,
    phone: delivery?.telefonoCliente ?? null,
    name: delivery?.nombreCliente ?? null,
    payment: delivery?.metodoPago ?? null,
    collect: delivery?.valorACobrar ?? null,
    notes: delivery?.notas ?? null,
    readyInMinutes: ready,
    deliveries: read.fields.entregas.filter((e) => e.direccionEntrega).length,
    images: images.length,
  });
}
