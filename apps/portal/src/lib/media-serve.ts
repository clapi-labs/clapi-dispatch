import { promises as fs } from "node:fs";

import { resolveMediaPath } from "@dispatch/shared/media";

/**
 * Sirve una foto del chat. La ruta sale de la base (nunca de la petición) y se
 * comprueba que no se salga de la carpeta de fotos. Una foto que ya no está
 * (expiró, o el archivo se borró entre tanto) es un 404 sin más: el portal ya
 * sabe por el estado del mensaje que debe mostrar «imagen expirada», y si el
 * archivo desapareció justo ahora, el visor cae al mismo aviso.
 */

export type MediaRef = { mediaPath: string | null; mediaMime: string | null; mediaStatus: "stored" | "expired" | null; mediaName?: string | null };

const SERVED_TYPES = new Set([
  "image/webp",
  "image/jpeg",
  "image/png",
  // Notas de voz (el bot las guarda en M4A; las de antes de convertirlas, tal cual).
  "audio/mp4",
  "audio/ogg",
  "audio/mpeg",
  "audio/aac",
  "audio/amr",
  // Documentos: se descargan, no se abren en el portal.
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
]);

const notFound = () => Response.json({ error: "Archivo no disponible" }, { status: 404, headers: { "Cache-Control": "no-store" } });

/** El nombre para descargar, sin lo que rompería la cabecera. */
function disposition(name: string | null | undefined, download: boolean): string {
  if (!download) return "inline";
  const clean = (name ?? "archivo").replace(/[\r\n"\\/]/g, "_").slice(0, 150);
  const ascii = clean.normalize("NFD").replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

/**
 * `range`: la cabecera `Range` del navegador, para poder adelantar un audio.
 * `download`: el documento se baja con su nombre en vez de abrirse.
 */
export async function serveMedia(ref: MediaRef | null | undefined, dir: string, { range = null, download = false }: { range?: string | null; download?: boolean } = {}): Promise<Response> {
  if (!ref || ref.mediaStatus !== "stored" || !ref.mediaPath) return notFound();
  const full = resolveMediaPath(dir, ref.mediaPath);
  if (!full) return notFound();

  let bytes: Buffer;
  try {
    bytes = await fs.readFile(full);
  } catch {
    return notFound();
  }

  const headers: Record<string, string> = {
    "Content-Type": ref.mediaMime && SERVED_TYPES.has(ref.mediaMime) ? ref.mediaMime : "application/octet-stream",
    // El archivo de un mensaje no cambia: el navegador lo guarda un día (solo él, no un caché compartido).
    "Cache-Control": "private, max-age=86400, immutable",
    "Content-Disposition": disposition(ref.mediaName, download),
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    // No necesita ejecutar nada si alguien abre la dirección directamente.
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };

  // Un pedazo: lo pide el reproductor de audio para adelantar o saber cuánto dura.
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    const size = bytes.length;
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    const part = bytes.subarray(start, end + 1);
    return new Response(new Uint8Array(part), {
      status: 206,
      headers: { ...headers, "Content-Length": String(part.length), "Content-Range": `bytes ${start}-${end}/${size}` },
    });
  }

  return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Length": String(bytes.length) } });
}
