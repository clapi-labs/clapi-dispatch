import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { mediaConfig, relativeMediaPath, resolveMediaPath } from "@dispatch/shared/media";

import { fetchMedia, type MediaFile } from "@/services/whatsapp/client";

import { toPortalAudio } from "./audio";

import { compressImage, ImageRejected, type CompressedImage } from "./compress";
import { Limiter } from "./limiter";

/**
 * Guarda en el disco del servidor las fotos que llegan a los chats. En la base
 * solo queda la referencia (`messages.media_*`); los bytes viven en la carpeta
 * de fotos, una por día: `<MEDIA_DIR>/AAAA-MM-DD/<uuid>.webp`. La limpieza
 * (`purgeOldMedia`) las borra con el tiempo y por espacio.
 */

/** Lo que se guarda en la fila del mensaje. Un audio o un documento no tienen
 *  medidas; un documento lleva su nombre. */
export type StoredMedia = { path: string; mime: string; bytes: number; width: number | null; height: number | null; name?: string | null };

/** Topes de lo que se guarda: un audio de WhatsApp llega a 16 MB; un documento
 *  más grande que 20 MB no se guarda (llenaría el disco) y queda solo el aviso. */
export const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

/** La extensión de un documento según su tipo, o la de su nombre. */
const DOC_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
};

function extensionOf(mime: string, filename: string | null): string {
  const fromName = filename?.toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1];
  return DOC_EXT[mime] ?? fromName ?? "bin";
}

export type StoreDeps = {
  fetchMedia: (mediaId: string) => Promise<MediaFile | null>;
  compress: (input: Buffer) => Promise<CompressedImage>;
  dir: string;
  now: () => Date;
  newId: () => string;
  limiter: Limiter;
};

let defaultLimiter: Limiter | null = null;

/** De a cuántas fotos se procesan a la vez (`MEDIA_CONCURRENCY`, 2 por defecto). */
function sharedLimiter(): Limiter {
  if (!defaultLimiter) {
    const asked = Math.floor(Number(process.env.MEDIA_CONCURRENCY));
    defaultLimiter = new Limiter(asked >= 1 ? Math.min(asked, 8) : 2);
  }
  return defaultLimiter;
}

function defaults(): StoreDeps {
  return { fetchMedia, compress: compressImage, dir: mediaConfig().dir, now: () => new Date(), newId: randomUUID, limiter: sharedLimiter() };
}

/** Escribe el archivo entero o nada: primero uno temporal y luego se renombra. */
async function writeAtomic(full: string, bytes: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.tmp`;
  try {
    await fs.writeFile(tmp, bytes, { flag: "wx" });
    await fs.rename(tmp, full);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Descarga la foto de Meta, la achica y la guarda. Nunca lanza: si algo falla
 * (Meta no responde, pesa de más, no es una imagen, el disco no deja escribir)
 * devuelve `null` y el mensaje queda solo con su texto, como antes.
 */
export async function storeIncomingImage(mediaId: string, overrides: Partial<StoreDeps> = {}): Promise<StoredMedia | null> {
  const deps = { ...defaults(), ...overrides };
  try {
    return await deps.limiter.run(async () => {
      const file = await deps.fetchMedia(mediaId);
      if (!file) return null;

      let image: CompressedImage;
      try {
        image = await deps.compress(file.bytes);
      } catch (error) {
        if (error instanceof ImageRejected) {
          console.warn(`[media] imagen descartada (${error.reason}):`, mediaId);
          return null;
        }
        throw error;
      }

      const relative = relativeMediaPath(deps.now(), deps.newId(), image.ext);
      const full = resolveMediaPath(deps.dir, relative);
      if (!full) throw new Error(`ruta fuera de la carpeta de fotos: ${relative}`);
      await writeAtomic(full, image.bytes);
      return { path: relative, mime: image.mime, bytes: image.bytes.length, width: image.width, height: image.height };
    });
  } catch (error) {
    console.error("[media] no se pudo guardar la imagen", mediaId, error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Guarda un audio o un documento: el que llega por WhatsApp (`mediaId`) o el
 * que manda la central desde el portal (`bytes`). El audio se pasa a M4A para
 * oírlo en cualquier navegador (si no hay ffmpeg, se guarda tal cual). Nunca
 * lanza: si algo falla devuelve `null` y el mensaje queda solo con su texto.
 */
export async function storeFile(
  input: { mediaId: string } | { bytes: Buffer; mime: string },
  kind: "audio" | "document",
  filename: string | null = null,
  overrides: Partial<StoreDeps> = {},
): Promise<StoredMedia | null> {
  const deps = { ...defaults(), ...overrides };
  const max = kind === "audio" ? MAX_AUDIO_BYTES : MAX_DOCUMENT_BYTES;
  try {
    return await deps.limiter.run(async () => {
      const file = "mediaId" in input ? await fetchMediaUpTo(input.mediaId, max) : { bytes: input.bytes, mimeType: input.mime };
      if (!file || file.bytes.length === 0 || file.bytes.length > max) return null;

      let bytes = file.bytes;
      let mime = file.mimeType.split(";")[0].trim().toLowerCase();
      let ext = extensionOf(mime, filename);
      if (kind === "audio") {
        const converted = await toPortalAudio(bytes);
        if (converted) ({ bytes, mime, ext } = converted);
        else ext = mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : mime.includes("mp4") || mime.includes("aac") ? "m4a" : "audio";
      }

      const relative = relativeMediaPath(deps.now(), deps.newId(), ext);
      const full = resolveMediaPath(deps.dir, relative);
      if (!full) throw new Error(`ruta fuera de la carpeta de archivos: ${relative}`);
      await writeAtomic(full, bytes);
      return { path: relative, mime, bytes: bytes.length, width: null, height: null, name: kind === "document" ? (filename ?? `documento.${ext}`) : null };
    });
  } catch (error) {
    console.error(`[media] no se pudo guardar el ${kind === "audio" ? "audio" : "documento"}`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** `fetchMedia` con el tope de un audio o documento (en las pruebas se reemplaza por `deps.fetchMedia`). */
function fetchMediaUpTo(mediaId: string, max: number) {
  return fetchMedia(mediaId, max);
}

/** La foto que manda la central desde el portal: se guarda achicada, igual que
 *  las que llegan. A WhatsApp se manda la original. */
export function storeImageBytes(bytes: Buffer, overrides: Partial<StoreDeps> = {}): Promise<StoredMedia | null> {
  return storeIncomingImage("portal", { ...overrides, fetchMedia: async () => ({ mimeType: "image/jpeg", bytes }) });
}
