import type { ChatMedia } from "@/lib/types";

/**
 * La foto, el audio o el documento de un mensaje del chat. En la base solo hay la referencia al archivo
 * (`messages.media_*`); aquí se convierte en lo que muestra el portal.
 */

/** Las columnas de la foto, como salen de `messages`. */
export type MediaColumns = {
  mediaStatus: "stored" | "expired" | null;
  mediaMime: string | null;
  mediaBytes: number | null;
  mediaWidth: number | null;
  mediaHeight: number | null;
  mediaName?: string | null;
  mediaExpiredReason: "ttl" | "space" | null;
};

/** `null` si el mensaje no trae foto. `retentionDays` es el plazo vigente, para el texto de «expirada». */
export function mediaOf(row: MediaColumns, retentionDays: number): ChatMedia | null {
  if (row.mediaStatus === "stored") {
    return { status: "stored", mime: row.mediaMime ?? "image/webp", width: row.mediaWidth, height: row.mediaHeight, bytes: row.mediaBytes ?? 0, name: row.mediaName ?? null };
  }
  if (row.mediaStatus === "expired") return { status: "expired", reason: row.mediaExpiredReason, retentionDays, mime: row.mediaMime };
  return null;
}

/** De dónde se pide la foto al servidor (autenticado: solo con sesión). */
export const mediaUrl = (messageId: number) => `/api/media/${messageId}`;

/** Qué es: foto, audio o documento. */
export function mediaKind(media: ChatMedia): "image" | "audio" | "document" {
  const mime = media.status === "stored" ? media.mime : (media.mime ?? "");
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/") || !mime) return "image";
  return "document";
}

/** El pie: el texto del mensaje sin la etiqueta con que el bot lo anota
 *  (`[Imagen]`, `[Audio]`, o `[Documento] nombre` en su propia línea). */
export function captionOf(text: string): string {
  return text
    .replace(/^\[Imagen\]\s*/, "")
    .replace(/^\[Audio\]\s*/, "")
    .replace(/^\[Documento\][^\n]*\n?/, "")
    .trim();
}

/** Lo que se ve en lugar de una foto, un audio o un documento que ya no está. */
export function placeholderText(media: ChatMedia | null): string {
  const kind = media ? mediaKind(media) : "image";
  const what = kind === "audio" ? "Audio" : kind === "document" ? "Documento" : "Imagen";
  const done = kind === "image" ? "eliminada" : "eliminado";
  if (media?.status === "expired") {
    if (media.reason === "ttl") {
      return `${what} ${kind === "image" ? "expirada" : "expirado"} (${done} tras ${media.retentionDays} ${media.retentionDays === 1 ? "día" : "días"})`;
    }
    if (media.reason === "space") return `${what} ${done} para liberar espacio`;
    return `${what} ${kind === "image" ? "expirada" : "expirado"}`;
  }
  return `${what} no disponible`;
}

/** La dirección para bajar un documento con su nombre. */
export const downloadUrl = (messageId: number) => `/api/media/${messageId}?descargar`;
