/**
 * Lo que la central puede mandar desde el chat, con los topes de WhatsApp:
 * fotos JPG o PNG (5 MB), los documentos que acepta WhatsApp (PDF, Word,
 * Excel, PowerPoint y texto, hasta 20 MB para no llenar el disco) y notas de
 * voz (16 MB). El bot revisa lo mismo antes de mandarlo.
 */

export type AttachmentKind = "image" | "document" | "audio";

export const MAX_ATTACHMENT_BYTES: Record<AttachmentKind, number> = {
  image: 5 * 1024 * 1024,
  document: 20 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
};

const IMAGE_TYPES = ["image/jpeg", "image/png"];

/** Tipo de documento → extensión, para reconocerlo también por el nombre. */
const DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
};

/** Lo que va en el `accept` del selector de archivos. */
export const ATTACHMENT_ACCEPT = [...IMAGE_TYPES, ".jpg", ".jpeg", ".png", ...Object.keys(DOCUMENT_TYPES), ...Object.values(DOCUMENT_TYPES).map((e) => `.${e}`)].join(",");

/** Qué es el archivo para WhatsApp, o `null` si WhatsApp no lo acepta. */
export function attachmentKind(mime: string, name: string): Exclude<AttachmentKind, "audio"> | null {
  const type = mime.split(";")[0].trim().toLowerCase();
  if (IMAGE_TYPES.includes(type)) return "image";
  if (DOCUMENT_TYPES[type]) return "document";
  const ext = name.toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1];
  if (ext === "jpg" || ext === "jpeg" || ext === "png") return "image";
  return ext && Object.values(DOCUMENT_TYPES).includes(ext) ? "document" : null;
}

/** «2,4 MB», «380 KB». */
export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** El tipo con que se manda: el que dice el navegador o, si no dice nada
 *  (pasa con algunos .docx o .xlsx), el que corresponde a la extensión. */
export function attachmentMime(mime: string, name: string): string {
  const type = mime.split(";")[0].trim().toLowerCase();
  if (type && type !== "application/octet-stream") return type;
  const ext = name.toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1] ?? "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  return Object.entries(DOCUMENT_TYPES).find(([, e]) => e === ext)?.[0] ?? (type || "application/octet-stream");
}
