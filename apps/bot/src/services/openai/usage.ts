import { openAiTokens } from "@dispatch/shared";
import { recordOpenAiUsage } from "@dispatch/shared/db";

import { env } from "../../env";

/**
 * La única puerta a OpenAI: hace la llamada y anota los tokens que reportó
 * (docs/METRICAS-Y-COSTOS.md). La respuesta, o el error, le llega igual a
 * quien llama. `images`: cuántas fotos van en la petición.
 */
export async function callOpenAi(init: { body: string; signal: AbortSignal }, images = 0): Promise<Response> {
  // El modelo de la petición: las fotos van con otro (`env.openai.visionModel`).
  const model = modelOf(init.body) ?? env.openai.chatModel;
  let response: Response;
  try {
    response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.openai.apiKey}` },
      ...init,
    });
  } catch (error) {
    await recordOpenAiUsage({ model, images, ok: false, tokens: null });
    throw error;
  }
  // Una copia: el cuerpo solo se puede leer una vez, y lo lee quien llama.
  const body: unknown = response.ok ? await response.clone().json().catch(() => null) : null;
  await recordOpenAiUsage({ model, images, ok: response.ok, tokens: openAiTokens(body) });
  return response;
}

function modelOf(body: string): string | null {
  try {
    const model = (JSON.parse(body) as { model?: unknown }).model;
    return typeof model === "string" ? model : null;
  } catch {
    return null;
  }
}
