import { and, eq, inArray, isNotNull } from "drizzle-orm";

import { db, recordMessageUsage, schema } from "@dispatch/shared/db";

import type { StoredMedia } from "@/services/media/store";

export type Conversation = typeof schema.conversations.$inferSelect;

/** El hilo lo identifica el teléfono del RESTAURANTE, no el del cliente
 *  final — ese llega como dato dentro del viaje, no como un hilo propio. */
export async function upsertConversationOnInbound(phone: string, profileName: string | null) {
  const now = new Date();
  // En un solo paso: dos mensajes seguidos de un número nuevo llegan casi a
  // la vez, y crear la conversación en dos pasos hacía fallar uno (y perderlo).
  const [conversation] = await db
    .insert(schema.conversations)
    .values({ phone, displayName: profileName, lastInboundAt: now })
    .onConflictDoUpdate({
      target: schema.conversations.phone,
      set: { lastInboundAt: now, ...(profileName ? { displayName: profileName } : {}) },
    })
    .returning();
  return conversation;
}

export async function updateConversation(id: number, patch: Partial<Conversation>) {
  await db.update(schema.conversations).set(patch).where(eq(schema.conversations.id, id));
}

/**
 * Se lleva el borrador, en un solo UPDATE: solo quien lo vació lo confirma.
 * Si dos turnos confirman el mismo borrador a la vez (Mambas, 18/12: un solo
 * «Confirmar servicio» creó K-67 y K-68 con 0,9 s de diferencia y mandó dos
 * motos), el segundo ve el borrador ya vacío y no crea nada.
 */
export async function claimDraft(id: number): Promise<boolean> {
  const claimed = await db
    .update(schema.conversations)
    .set({ draft: null, failedAttempts: 0 })
    .where(and(eq(schema.conversations.id, id), isNotNull(schema.conversations.draft)))
    .returning({ id: schema.conversations.id });
  return claimed.length > 0;
}

/** Guarda lo que el modelo leyó de estos mensajes del restaurante, para poder
 *  revisar después por qué el bot respondió o pasó el chat a la central. Si
 *  falla no estorba la respuesta. */
export async function saveExtraction(conversationId: number, waMessageIds: string[], extraction: NonNullable<(typeof schema.messages.$inferInsert)["extraction"]>) {
  if (!waMessageIds.length) return;
  try {
    await db
      .update(schema.messages)
      .set({ extraction })
      .where(and(eq(schema.messages.conversationId, conversationId), inArray(schema.messages.waMessageId, waMessageIds)));
  } catch (error) {
    console.error("[bot] no se pudo guardar la lectura del modelo", error);
  }
}

/** Anota el mensaje en el hilo y en las métricas (docs/METRICAS-Y-COSTOS.md).
 *  `sent: false`: no salió por WhatsApp, así que no cuenta como enviado. */
export async function recordMessage(
  conversationId: number,
  role: schema.MessageRole,
  text: string,
  extra?: { waMessageId?: string | null; tripId?: number | null; replyTo?: string | null; incoming?: schema.IncomingPayload; extraction?: (typeof schema.messages.$inferInsert)["extraction"]; media?: StoredMedia | null; sent?: boolean },
): Promise<number> {
  const [row] = await db
    .insert(schema.messages)
    .values({
      conversationId,
      role,
      text,
      waMessageId: extra?.waMessageId ?? null,
      tripId: extra?.tripId ?? null,
      replyToWaMessageId: extra?.replyTo ?? null,
      incoming: extra?.incoming ?? null,
      extraction: extra?.extraction ?? null,
      // La foto va en el mismo INSERT que el mensaje: el portal nunca ve uno sin la otra.
      ...(extra?.media
        ? {
            mediaPath: extra.media.path,
            mediaMime: extra.media.mime,
            mediaBytes: extra.media.bytes,
            mediaWidth: extra.media.width,
            mediaHeight: extra.media.height,
            mediaName: extra.media.name ?? null,
            mediaStatus: "stored" as const,
          }
        : {}),
    })
    .returning({ id: schema.messages.id });

  await db.update(schema.conversations).set({ lastMessageAt: new Date() }).where(eq(schema.conversations.id, conversationId));
  await recordMessageUsage({
    conversationId,
    sender: role === "restaurant" ? "contact" : role,
    waMessageId: extra?.waMessageId,
    tripId: extra?.tripId,
    ok: extra?.sent,
  });
  return row.id;
}

/** La conversación de un número al que el bot le escribe primero (un
 *  motorizado que nunca ha escrito): se crea para que el mensaje quede en el
 *  hilo y se pueda citar después. */
export async function conversationForOutbound(phone: string): Promise<Conversation> {
  const [existing] = await db.select().from(schema.conversations).where(eq(schema.conversations.phone, phone)).limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(schema.conversations)
    .values({ phone })
    .onConflictDoNothing({ target: schema.conversations.phone })
    .returning();
  return created ?? (await db.select().from(schema.conversations).where(eq(schema.conversations.phone, phone)))[0];
}
