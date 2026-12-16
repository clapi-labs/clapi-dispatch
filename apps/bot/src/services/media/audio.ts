import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Las notas de voz pasan por ffmpeg (viene en la imagen del bot):
 *
 * - **Para guardar** y escucharlas en el portal: M4A (AAC), que suena en
 *   cualquier navegador, también en el iPhone, donde un OGG no.
 * - **Para enviar** por WhatsApp lo que graba la central: el mismo M4A, como
 *   audio. Lo que graba el navegador (WebM en Chrome) WhatsApp no lo acepta, y
 *   como nota de voz (`toWhatsAppVoice`) Meta no la entregaba (131053).
 *
 * Sin ffmpeg (en local, por ejemplo) devuelve `null` y quien llama decide.
 */

export type ConvertedAudio = { bytes: Buffer; mime: string; ext: string };

/** Un audio de más de 15 minutos no es una nota de voz: se corta ahí. */
const MAX_SECONDS = 15 * 60;
const TIMEOUT_MS = 60_000;

function run(args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.env.FFMPEG_PATH || "ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    } catch {
      resolve(false);
      return;
    }
    let err = "";
    child.stderr?.on("data", (d: Buffer) => {
      if (err.length < 2000) err += d.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) console.warn("[audio] ffmpeg falló:", err.split("\n").slice(-3).join(" "));
      resolve(code === 0);
    });
  });
}

async function convert(input: Buffer, ext: string, mime: string, codecArgs: string[]): Promise<ConvertedAudio | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "audio-"));
  const source = path.join(dir, `in-${randomUUID()}`);
  const target = path.join(dir, `out.${ext}`);
  try {
    await fs.writeFile(source, input);
    const ok = await run(["-hide_banner", "-loglevel", "error", "-y", "-i", source, "-t", String(MAX_SECONDS), "-vn", "-ac", "1", ...codecArgs, target]);
    if (!ok) return null;
    const bytes = await fs.readFile(target);
    return bytes.length ? { bytes, mime, ext } : null;
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Para guardarlo y oírlo en el portal: M4A (AAC, 48 kbps, mono). */
export function toPortalAudio(input: Buffer): Promise<ConvertedAudio | null> {
  return convert(input, "m4a", "audio/mp4", ["-c:a", "aac", "-b:a", "48k", "-movflags", "+faststart"]);
}

/** Para mandarlo como nota de voz de WhatsApp: OGG con Opus (32 kbps, mono,
 *  48 kHz), sin las etiquetas del archivo original. Se sube a Meta como
 *  `audio/ogg; codecs=opus`: con `audio/ogg` a secas Meta la acepta al subirla
 *  pero no la entrega (131053, «Media file scrutiny … failed»). */
export function toWhatsAppVoice(input: Buffer): Promise<ConvertedAudio | null> {
  return convert(input, "ogg", "audio/ogg; codecs=opus", ["-ar", "48000", "-map_metadata", "-1", "-c:a", "libopus", "-b:a", "32k", "-application", "voip"]);
}
