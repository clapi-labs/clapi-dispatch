/**
 * El portal no le habla a Meta: le pide al bot que envíe (el único con las
 * credenciales de WhatsApp). Necesita BOT_URL e INTERNAL_SECRET — el mismo
 * secreto que tiene el bot.
 *
 * Si faltan, el cambio de estado igual se guarda: lo que no sale es el
 * WhatsApp. Un aviso que no se pudo mandar no puede bloquear el tablero.
 */
export async function callBot(path: string, body: unknown): Promise<{ ok: boolean; reason?: string }> {
  const url = process.env.BOT_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!url || !secret) {
    console.warn("[portal] falta BOT_URL o INTERNAL_SECRET: no se envió nada por WhatsApp");
    return { ok: false, reason: "no_bot" };
  }

  const base = (/^https?:\/\//.test(url) ? url : `https://${url}`).replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    // 401 = el INTERNAL_SECRET del portal no coincide con el del bot.
    return { ok: res.ok, reason: data?.reason ?? (res.ok ? undefined : res.status === 401 ? "bad_secret" : `http_${res.status}`) };
  } catch (error) {
    return { ok: false, reason: String(error) };
  }
}

/** Como `callBot`, pero devuelve lo que responde el bot (para consultas). */
export async function askBot<T>(path: string, body: unknown, { timeoutMs = 10_000 } = {}): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  const url = process.env.BOT_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!url || !secret) return { ok: false, reason: "no_bot" };

  const base = (/^https?:\/\//.test(url) ? url : `https://${url}`).replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, reason: res.status === 401 ? "bad_secret" : `http_${res.status}` };
    return { ok: true, data: (await res.json()) as T };
  } catch (error) {
    return { ok: false, reason: String(error) };
  }
}

/** Avisos por WhatsApp de viajes que cambiaron de estado desde el portal. */
export function notifyBot(change: { assigned?: number[]; delivered?: number[]; unassigned?: { tripId: number; courierId: number; pickedUp?: boolean }[] }) {
  if (!change.assigned?.length && !change.delivered?.length && !change.unassigned?.length) return Promise.resolve({ ok: true });
  return callBot("/api/internal/notify", change);
}

/**
 * Un paso del domiciliario en su app (`/api/m/action`): el bot lo marca y avisa
 * al restaurante y a la central como con el botón de WhatsApp. A diferencia de
 * `callBot`, aquí el cambio de estado lo hace el bot (no el portal): si no
 * responde, el paso no se hizo y el domiciliario tiene que saberlo.
 */
export async function courierAction(courierId: number, input: Record<string, unknown>): Promise<{ ok: boolean; status: number; message: string | null }> {
  const url = process.env.BOT_URL;
  const secret = process.env.INTERNAL_SECRET;
  if (!url || !secret) return { ok: false, status: 503, message: "No pudimos hablar con la central. Intenta de nuevo." };

  const base = (/^https?:\/\//.test(url) ? url : `https://${url}`).replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/api/internal/courier-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-secret": secret },
      body: JSON.stringify({ courierId, ...input }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
    return { ok: res.ok && data.ok !== false, status: res.ok ? 200 : res.status === 401 ? 503 : res.status, message: data.message ?? (res.ok ? null : "No pudimos registrarlo. Intenta de nuevo.") };
  } catch {
    return { ok: false, status: 503, message: "No pudimos hablar con la central. Intenta de nuevo." };
  }
}
