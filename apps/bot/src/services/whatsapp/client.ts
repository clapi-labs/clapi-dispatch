import { env } from "@/env";
import { SIMULATED_ID_PREFIX, forTestNumber, rememberSent, routeRecipient } from "@/simulator/outbound";
import { imageForModel } from "@/services/media/compress";

/**
 * Único camino de salida hacia WhatsApp — igual que CLAPI (RN-05 de su
 * diseño): el portal no le habla a Meta, le pide al bot que envíe.
 *
 * Meta solo deja escribirle a alguien que nos escribió en las últimas 24 h.
 * Fuera de esa ventana el envío vuelve como `http_error` (código 131047) — no
 * se oculta: quien llama lo registra y el portal lo muestra.
 */

export type SendResult =
  /** `messageId`: el wamid del mensaje enviado, para poder citarlo después o
   *  saber de qué pedido habla el restaurante cuando lo cita. */
  | { ok: true; messageId: string | null }
  | { ok: false; reason: "bot_inactive" }
  | { ok: false; reason: "http_error"; status: number; body: unknown }
  | { ok: false; reason: "network_error"; error: string };

const MAX_BUTTON_TITLE = 20;
const MAX_ROW_TITLE = 24;

/** Modo simulado (`WHATSAPP_SIMULADO=true`): nada sale hacia Meta; cada
 *  envío se imprime en la terminal. Es el que usa `npm run bot:chat`. */
let simulatedId = 0;
// Distinto en cada corrida del chat: un id repetido haría que una cita apunte a
// un mensaje de una prueba anterior.
const simulatedRun = Date.now().toString(36).slice(-4);

function simulate(payload: Record<string, unknown>): SendResult {
  if (payload.status === "read") {
    const typing = payload.typing_indicator ? " · escribiendo…" : "";
    console.log(`   ✓✓ leído${typing}`);
    return { ok: true, messageId: null };
  }
  const context = payload.context as { message_id: string } | undefined;
  const quote = context ? `   ↩ respondiendo a ${context.message_id}\n` : "";
  const messageId = `out-${simulatedRun}-${++simulatedId}`;
  if (payload.type === "text") {
    console.log(`\n🤖 → ${payload.to} [${messageId}]\n${quote}${(payload.text as { body: string }).body}\n`);
  } else if (payload.type === "interactive") {
    const interactive = payload.interactive as {
      body: { text: string };
      action: { buttons?: { reply: { id: string; title: string } }[]; button?: string; sections?: { rows: { id: string; title: string }[] }[] };
    };
    const { buttons, button, sections } = interactive.action;
    const options = buttons
      ? buttons.map((b) => `[${b.reply.title}] (${b.reply.id})`).join("  ")
      : `[${button}] ▾\n${sections?.flatMap((section) => section.rows).map((r) => `   · ${r.title} (${r.id})`).join("\n")}`;
    console.log(`\n🤖 → ${payload.to} [${messageId}]\n${quote}${interactive.body.text}\n   ${options}\n`);
  } else if (payload.type === "video") {
    const video = payload.video as { id?: string; link?: string; caption?: string };
    const src = video.id ? `id:${video.id}` : (video.link ?? "video");
    console.log(`\n🤖 → ${payload.to} [${messageId}]\n${quote}[Video ${src}]${video.caption ? `\n${video.caption}` : ""}\n`);
  }
  return { ok: true, messageId };
}

async function post(original: Record<string, unknown>): Promise<SendResult> {
  // Simulador de staging: lo de una moto simulada va al número de prueba que la
  // controla, o a ninguno (queda solo en su chat del portal).
  if (typeof original.message_id === "string" && original.message_id.startsWith(SIMULATED_ID_PREFIX)) return { ok: true, messageId: null };
  const route = typeof original.to === "string" ? await routeRecipient(original.to) : null;
  if (route?.simName && !route.to) return { ok: true, messageId: null };
  const payload = route?.simName && route.to ? forTestNumber(original, route.to, route.simName) : original;

  const result = await send(payload);
  if (result.ok && route?.simName && route.to) rememberSent(result.messageId, route.to);
  return result;
}

/**
 * El ID de usuario de WhatsApp (BSUID): país, punto y el identificador
 * (`US.13491208655302741918`). Quien tiene nombre de usuario llega solo con
 * esto, sin teléfono; se le escribe con `recipient` en vez de `to` (Meta lo
 * acepta desde julio de 2026).
 */
export function isWaUserId(value: string): boolean {
  return /^[A-Z]{2}\.[A-Za-z0-9.]+$/.test(value);
}

/** Un chat identificado solo por el ID de usuario va con `recipient`. */
function addressed(payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof payload.to !== "string" || !isWaUserId(payload.to)) return payload;
  const { to, ...rest } = payload;
  return { ...rest, recipient_type: "individual", recipient: to };
}

async function send(original: Record<string, unknown>): Promise<SendResult> {
  const payload = addressed(original);
  if (env.whatsappSimulated) return simulate(payload);
  if (!env.botActive) return { ok: false, reason: "bot_inactive" };

  try {
    const response = await fetch(
      `https://graph.facebook.com/${env.whatsapp.apiVersion}/${env.whatsapp.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.whatsapp.accessToken}` },
        body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      },
    );

    if (!response.ok) {
      const body = await response.json().catch(() => null);
      console.error("[whatsapp] envío rechazado", response.status, JSON.stringify(body));
      return { ok: false, reason: "http_error", status: response.status, body };
    }
    const data = (await response.json().catch(() => null)) as { messages?: { id?: string }[] } | null;
    return { ok: true, messageId: data?.messages?.[0]?.id ?? null };
  } catch (error) {
    return { ok: false, reason: "network_error", error: String(error) };
  }
}

/** `replyTo`: el wamid del mensaje que se cita. En WhatsApp sale como una
 *  respuesta a ese mensaje, y tocando la cita se ve de qué pedido se habla. */
export type SendOptions = { replyTo?: string | null };

function context(options?: SendOptions) {
  return options?.replyTo ? { context: { message_id: options.replyTo } } : {};
}

export function sendText(phone: string, text: string, options?: SendOptions) {
  return post({ to: phone, ...context(options), type: "text", text: { body: text } });
}

/** Botones de respuesta rápida: máximo 3, títulos de 20 caracteres (Meta). */
export function sendButtons(phone: string, text: string, buttons: { id: string; title: string }[], options?: SendOptions) {
  return post({
    to: phone,
    ...context(options),
    type: "interactive",
    interactive: {
      type: "button",
      body: { text },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, MAX_BUTTON_TITLE) } })),
      },
    },
  });
}

/** El botón de WhatsApp para que la persona comparta su número de un toque
 *  (`request_contact_info`). Al tocarlo llega un mensaje de contacto con su teléfono. */
export function sendRequestContact(to: string, text: string) {
  return post({ to, type: "interactive", interactive: { type: "request_contact_info", body: { text }, action: { name: "request_contact_info" } } });
}

export type ListOption = { button: string; rows: { id: string; title: string }[] };

/** Lista de opciones: hasta 10 filas con títulos de 24 caracteres (Meta). Se
 *  abre con un botón; es para cuando no alcanzan los 3 botones de respuesta. */
export function sendList(phone: string, text: string, list: ListOption, options?: SendOptions) {
  return post({
    to: phone,
    ...context(options),
    type: "interactive",
    interactive: {
      type: "list",
      body: { text },
      action: {
        button: list.button.slice(0, MAX_BUTTON_TITLE),
        sections: [{ rows: list.rows.slice(0, 10).map((r) => ({ id: r.id, title: r.title.slice(0, MAX_ROW_TITLE) })) }],
      },
    },
  });
}

export type VideoSource = { id: string } | { link: string };

/** Envía un video MP4 por WhatsApp (por `media_id` subido a Meta o por URL HTTPS). */
export function sendVideo(phone: string, video: VideoSource, caption?: string, options?: SendOptions) {
  return post({
    to: phone,
    ...context(options),
    type: "video",
    video: { ...video, ...(caption ? { caption } : {}) },
  });
}

/** Una foto, un documento o una nota de voz ya subidos a Meta (`uploadMedia`).
 *  La nota de voz (OGG/Opus) sale como las de WhatsApp, con su onda. */
export function sendMedia(
  phone: string,
  media: { kind: "image"; id: string; caption?: string } | { kind: "document"; id: string; filename: string; caption?: string } | { kind: "audio"; id: string; voice: boolean },
  options?: SendOptions,
) {
  const body =
    media.kind === "audio"
      ? { id: media.id, ...(media.voice ? { voice: true } : {}) }
      : media.kind === "document"
        ? { id: media.id, filename: media.filename, ...(media.caption ? { caption: media.caption } : {}) }
        : { id: media.id, ...(media.caption ? { caption: media.caption } : {}) };
  return post({ to: phone, ...context(options), type: media.kind, [media.kind]: body });
}

/** Tope de video en WhatsApp Cloud API (16 MB). */
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;

/**
 * Sube un archivo multimedia a Meta Cloud API (`POST /{phoneNumberId}/media`)
 * para reutilizar su `media_id` en envíos de WhatsApp. Devuelve `null` si está
 * apagado, excede el tope o Meta rechaza la subida.
 */
export async function uploadMedia(bytes: Buffer, mimeType: string, filename: string, maxBytes = MAX_VIDEO_BYTES): Promise<string | null> {
  if (bytes.length === 0 || bytes.length > maxBytes) {
    console.error(`[whatsapp] archivo fuera de tamaño permitido (${bytes.length} bytes): ${filename}`);
    return null;
  }
  if (env.whatsappSimulated) return "sim-media-id";
  if (!env.botActive) return null;

  try {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", mimeType);
    form.set("file", new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);
    const response = await fetch(
      `https://graph.facebook.com/${env.whatsapp.apiVersion}/${env.whatsapp.phoneNumberId}/media`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${env.whatsapp.accessToken}` },
        body: form,
      },
    );
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      console.error("[whatsapp] subida de media rechazada", response.status, JSON.stringify(body));
      return null;
    }
    const data = (await response.json().catch(() => null)) as { id?: string } | null;
    return typeof data?.id === "string" && data.id ? data.id : null;
  } catch (error) {
    console.error("[whatsapp] error subiendo media", filename, error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Doble check azul + "escribiendo…" en el chat del remitente. Meta quita el
 * indicador al enviar la respuesta o a los 25 s. Si falla no importa: es
 * cosmético y la respuesta sale igual.
 */
export function markReadAndTyping(waMessageId: string) {
  return post({ status: "read", message_id: waMessageId, typing_indicator: { type: "text" } });
}

/** Solo el doble check azul, sin "escribiendo…". */
export function markRead(waMessageId: string) {
  return post({ status: "read", message_id: waMessageId });
}

/** Los bytes de un archivo que mandaron por WhatsApp. */
export type MediaFile = { mimeType: string; bytes: Buffer };

/** Las fotos se mandan al modelo en base64: así no hay que exponer la URL
 *  de Meta (que pide el token). */
export type DownloadedImage = { mimeType: string; base64: string };

/** Tope de lo que se descarga: una foto más pesada se descarta. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Descarga un archivo que mandaron por WhatsApp: primero se pide a Meta la URL
 * del archivo y luego el archivo, ambos con el token. En el chat simulado el
 * id es una ruta local. `null` si no se pudo (o pesa más del tope).
 */
/** `maxBytes`: el tope de lo que se descarga (una foto, 5 MB; un audio o un documento, más). */
export async function fetchMedia(mediaId: string, maxBytes = MAX_IMAGE_BYTES): Promise<MediaFile | null> {
  try {
    if (env.whatsappSimulated) {
      const { readFile } = await import("node:fs/promises");
      const bytes = await readFile(mediaId);
      if (bytes.length > maxBytes) throw new Error(`muy pesada (${bytes.length} bytes)`);
      const ext = mediaId.toLowerCase().split(".").pop();
      const mimeType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
      return { mimeType, bytes };
    }
    const auth = { Authorization: `Bearer ${env.whatsapp.accessToken}` };
    const meta = await fetch(`https://graph.facebook.com/${env.whatsapp.apiVersion}/${mediaId}`, { headers: auth });
    if (!meta.ok) throw new Error(`media ${meta.status}`);
    const { url, mime_type, file_size } = (await meta.json()) as { url: string; mime_type?: string; file_size?: number };
    // Meta dice el peso antes de descargar: una foto de más del tope ni se pide.
    if (typeof file_size === "number" && file_size > maxBytes) throw new Error(`muy pesada (${file_size} bytes)`);
    const file = await fetch(url, { headers: auth });
    if (!file.ok) throw new Error(`archivo ${file.status}`);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error(`muy pesada (${bytes.length} bytes)`);
    return { mimeType: mime_type ?? "image/jpeg", bytes };
  } catch (error) {
    console.error("[whatsapp] no se pudo descargar el archivo", mediaId, error instanceof Error ? error.message : error);
    return null;
  }
}

/** La foto lista para el modelo: en base64. `null` si no se pudo: el turno sigue con el texto. */
export async function downloadImage(mediaId: string): Promise<DownloadedImage | null> {
  const fetched = await fetchMedia(mediaId);
  if (!fetched) return null;
  const file = await imageForModel(fetched);
  return { mimeType: file.mimeType, base64: file.bytes.toString("base64") };
}
