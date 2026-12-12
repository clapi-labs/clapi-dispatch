import type { IncomingMessage, WaMessage, WaStatus, WaWebhookPayload } from "./types";

/** Los acuses de mensajes nuestros: se leyó o no se pudo entregar. Van por
 *  aparte porque no son mensajes y nunca se les responde. */
export function extractStatuses(payload: WaWebhookPayload): WaStatus[] {
  return (payload.entry ?? []).flatMap((entry) => (entry.changes ?? []).flatMap((change) => change.value.statuses ?? []));
}

/**
 * Convierte una entrega del webhook en `IncomingMessage[]`. Pura, igual que
 * en CLAPI: descarta `statuses` (acuses de mensajes nuestros) — procesarlos
 * aquí haría que el bot le contestara a su propio acuse.
 *
 * A diferencia de CLAPI (que distingue texto/audio/imagen/botón porque el
 * cliente interactúa con menús y comprobantes), este bot solo necesita
 * texto: un restaurante pidiendo una moto escribe, no manda botones.
 */
export function extractIncomingMessages(payload: WaWebhookPayload): IncomingMessage[] {
  const out: IncomingMessage[] = [];

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const { value } = change;
      if (value.statuses?.length) continue;

      // El nombre de perfil, por teléfono o por ID de usuario (con nombre de
      // usuario puede no venir el teléfono).
      const profileByPhone = new Map<string, string | null>();
      for (const contact of value.contacts ?? []) {
        const name = contact.profile?.name ?? contact.profile?.username ?? null;
        if (contact.wa_id) profileByPhone.set(contact.wa_id, name);
        if (contact.user_id) profileByPhone.set(contact.user_id, name);
      }

      for (const message of value.messages ?? []) {
        const normalized = normalizeOne(message, profileByPhone.get(message.from) ?? profileByPhone.get(message.from_user_id ?? "") ?? null);
        if (normalized) out.push(normalized);
      }
    }
  }

  return out;
}

function normalizeOne(message: WaMessage, profileName: string | null): IncomingMessage | null {
  // Sin teléfono (la persona tiene nombre de usuario), se identifica por su ID
  // de usuario: antes estos mensajes se descartaban en silencio (Jesús, 10/12).
  // `intake` lo cambia por el teléfono si ya se sabe cuál es.
  const userId = typeof message.from_user_id === "string" && message.from_user_id ? message.from_user_id : null;
  const phone = typeof message.from === "string" && message.from ? message.from : userId;
  if (!phone) return null;

  const base = {
    waMessageId: message.id,
    phone,
    userId,
    profileName,
    timestamp: new Date(Number(message.timestamp) * 1000),
    replyTo: message.context?.id ?? null,
  };

  if ("text" in message) {
    return { ...base, kind: "text", text: message.text.body };
  }

  if ("image" in message) {
    return { ...base, kind: "image", mediaId: message.image.id, caption: message.image.caption?.trim() || null };
  }

  if ("location" in message) {
    const { latitude, longitude, name, address } = message.location;
    const label = [name, address].filter(Boolean).join(", ") || null;
    return { ...base, kind: "location", lat: latitude, lng: longitude, label };
  }

  if ("interactive" in message) {
    const reply = message.interactive.button_reply ?? message.interactive.list_reply;
    if (!reply) return null;
    return { ...base, kind: "button", buttonId: reply.id, title: reply.title };
  }

  // Un contacto compartido es el cliente: su nombre y su teléfono, como si los
  // hubiera escrito («Por ahora leo mensajes de texto» no servía, 3/12).
  // Tocó «Compartir mi número» (el botón que el bot le manda a quien llega sin
  // teléfono): es su propio número, no el de un cliente.
  if (message.type === "contacts" && "contacts" in message && Array.isArray(message.contacts) && message.contacts.some((c) => c.origin === "contact_request")) {
    const shared = message.contacts.flatMap((c) => c.phones ?? []).find((p) => p.wa_id || p.phone);
    const sharedPhone = (shared?.wa_id ?? shared?.phone ?? "").replace(/\D/g, "");
    if (sharedPhone) return { ...base, kind: "unsupported", type: "contact_request", sharedPhone };
  }

  if (message.type === "contacts" && "contacts" in message && Array.isArray(message.contacts)) {
    const text = message.contacts
      .map((c) => {
        const name = c.name?.formatted_name?.trim() || [c.name?.first_name, c.name?.last_name].filter(Boolean).join(" ").trim();
        const phone = c.phones?.find((p) => p.phone || p.wa_id);
        return [name, phone?.phone ?? phone?.wa_id].filter(Boolean).join("\n");
      })
      .filter(Boolean)
      .join("\n\n");
    if (text) return { ...base, kind: "text", text };
  }

  if (message.type === "audio" && "audio" in message) {
    return { ...base, kind: "unsupported", type: "audio", file: { mediaId: message.audio.id, mime: message.audio.mime_type ?? null, filename: null, caption: null } };
  }
  if (message.type === "document" && "document" in message) {
    const d = message.document;
    return { ...base, kind: "unsupported", type: "document", file: { mediaId: d.id, mime: d.mime_type ?? null, filename: d.filename?.trim() || null, caption: d.caption?.trim() || null } };
  }

  // Un ❤️ o un 👍 sobre un mensaje no es un mensaje: se guarda para el chat del
  // portal, citando el mensaje al que reaccionó, y no se responde (#37). Sin
  // emoji es que quitó la reacción: no hay nada que guardar.
  if (message.type === "reaction" && "reaction" in message) {
    const r = (message as { reaction?: { message_id?: string; emoji?: string } }).reaction;
    if (!r?.emoji) return null;
    return { ...base, replyTo: r.message_id ?? null, kind: "unsupported", type: "reaction", reaction: r.emoji };
  }

  return { ...base, kind: "unsupported", type: message.type };
}
