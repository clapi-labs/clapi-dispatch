/**
 * Las reglas de la medición de costos (docs/METRICAS-Y-COSTOS.md), sin base ni
 * red: a qué servicio pertenece cada cosa, cómo se reparte, qué cobra Meta y
 * qué clave de precio le toca a cada costo. Las aplica `db/metering.ts`.
 */

export type UsageKind = "message" | "openai" | "geocode" | "route" | "signal";
export type UsageAudience = "restaurant" | "courier" | "other";
export type UsageSender = "bot" | "agent" | "contact";
export type AllocationPhase = "service" | "postsale";

/** Pasó por la central. */
export const CENTRAL_SIGNALS = ["escalated", "address_query", "coverage_query", "address_approved", "takeover", "manual_assign", "reassigned"] as const;
/** El bot se equivocó, o parece: cada una está definida en la documentación. */
export const MISTAKE_SIGNALS = ["repeat_question", "restaurant_correction", "central_price", "central_address"] as const;
export type UsageSignal = (typeof CENTRAL_SIGNALS)[number] | (typeof MISTAKE_SIGNALS)[number];

export const SIGNAL_LABEL: Record<UsageSignal, string> = {
  escalated: "Escalado a la central",
  address_query: "Consulta de dirección",
  coverage_query: "Consulta de cobertura",
  address_approved: "Dirección aprobada sin punto",
  takeover: "Intervención en el chat",
  manual_assign: "Asignación manual",
  reassigned: "Reasignación",
  repeat_question: "Repreguntó lo mismo",
  restaurant_correction: "El restaurante corrigió un dato",
  central_price: "La central cambió el precio",
  central_address: "La central cambió la dirección",
};

/** Las partes iguales de un evento entre `n` servicios. La última se lleva lo
 *  que falte, para que sumen 1. */
export function equalShares(n: number): number[] {
  if (n <= 0) return [];
  const each = 1 / n;
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? 1 - each * (n - 1) : each));
}

/** A qué pertenece un turno: a viajes que ya existen, o al pedido que se arma.
 *  `null`: gasto sin servicio. */
export type Attribution = { trips: number[] } | { orderKey: string } | null;

/**
 * De quién es un turno del chat (lo que llegó, lo que se respondió sin decir de
 * qué viaje, y las llamadas a OpenAI y Google), en este orden:
 *
 * 1. Creó viajes: de ellos.
 * 2. Es un «gracias» suelto: de nadie.
 * 3. Movió el pedido que se está armando: de ese pedido.
 * 4. Habló de viajes que ya existen: de ellos.
 * 5. Hay (o había) un pedido a medio armar: de ese pedido.
 * 6. Nada de lo anterior: de nadie.
 */
export function attributeTurn(turn: {
  created: number[];
  mentioned: number[];
  keyBefore: string | null;
  keyAfter: string | null;
  draftTouched: boolean;
  detached: boolean;
}): Attribution {
  if (turn.created.length) return { trips: turn.created };
  if (turn.detached) return null;
  if (turn.keyAfter && turn.draftTouched) return { orderKey: turn.keyAfter };
  if (turn.mentioned.length) return { trips: turn.mentioned };
  const key = turn.keyAfter ?? turn.keyBefore;
  return key ? { orderKey: key } : null;
}

/** Fuera de un turno, los avisos de cierre salen justo después de terminar el
 *  viaje: hasta aquí siguen siendo del servicio. */
export const CLOSING_NOTICE_MS = 2 * 60_000;

/** `reference`: cuándo empezó el turno, o (sin turno) ahora menos
 *  `CLOSING_NOTICE_MS`. Si el viaje ya había terminado, es posventa. */
export function allocationPhase(endedAt: Date | null, reference: Date): AllocationPhase {
  return endedAt && endedAt.getTime() < reference.getTime() ? "postsale" : "service";
}

/** Lo que Meta manda en `pricing` dentro de un acuse. */
export type WaPricing = { billable?: boolean; pricing_model?: string; category?: string; type?: string };

/**
 * Si Meta cobra el mensaje. `type` manda (`regular` se cobra;
 * `free_customer_service` y `free_entry_point`, no); `billable` es el campo
 * anterior, para las versiones que no traen `type`. Nulo si no dice nada.
 */
export function waBillable(pricing: WaPricing | undefined): boolean | null {
  if (!pricing) return null;
  if (typeof pricing.type === "string") return pricing.type === "regular";
  return typeof pricing.billable === "boolean" ? pricing.billable : null;
}

export type OpenAiTokens = { inputTokens: number; cachedTokens: number; outputTokens: number };

type OpenAiUsage = {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown } | null;
};

/** Los tokens que reporta OpenAI. `prompt_tokens` incluye los de la caché: se
 *  separan porque cuestan distinto. Nulo si la respuesta no los trae. */
export function openAiTokens(body: unknown): OpenAiTokens | null {
  const usage = (body as { usage?: OpenAiUsage } | null)?.usage;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const prompt = count(usage?.prompt_tokens);
  const output = count(usage?.completion_tokens);
  if (prompt === null || output === null) return null;
  const cached = Math.min(count(usage?.prompt_tokens_details?.cached_tokens) ?? 0, prompt);
  return { inputTokens: prompt - cached, cachedTokens: cached, outputTokens: output };
}

const CORRECTABLE = ["direccionEntrega", "detalleDireccion", "telefonoCliente", "nombreCliente", "valorACobrar", "metodoPago"] as const;
type Correctable = Partial<Record<(typeof CORRECTABLE)[number], string | number | null>>;

const flat = (value: string | number) =>
  String(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Los datos que ya estaban y cambiaron por otros. Completar un dato no es
 * corregirlo («Calle 5» → «Calle 5 # 38-10»), ni escribirlo distinto
 * (mayúsculas, tildes, signos).
 */
export function correctedFields(before: Correctable, after: Correctable): string[] {
  return CORRECTABLE.filter((key) => {
    const was = before[key];
    const is = after[key];
    if (was == null || is == null) return false;
    if (typeof was === "number" || typeof is === "number") return was !== is;
    const a = flat(was);
    const b = flat(is);
    return !!a && !!b && !a.includes(b) && !b.includes(a);
  });
}

// ---------------------------------------------------------------------------
// Precios
// ---------------------------------------------------------------------------

export const FX_KEY = "fx:usd_cop";

const FIXED_PRICES: Record<string, string> = {
  "google:geocode": "USD por cada 1.000 llamadas de dirección",
  "google:geocode:free": "llamadas de dirección gratis al mes",
  "google:route": "USD por cada 1.000 llamadas de ruta",
  "google:route:free": "llamadas de ruta gratis al mes",
  [FX_KEY]: "COP por 1 USD",
};

const TOKEN_UNIT: Record<string, string> = { input: "entrada", cached: "entrada en caché", output: "salida" };

/** En qué se mide el precio de esa clave; `null` si la clave no existe. */
export function priceUnit(key: string): string | null {
  if (Object.hasOwn(FIXED_PRICES, key)) return FIXED_PRICES[key];
  const wa = /^wa:([a-z_-]{1,40})$/.exec(key);
  if (wa) return `USD por mensaje cobrado (${wa[1]})`;
  const openai = /^openai:([A-Za-z0-9._:-]{1,80}):(input|cached|output)$/.exec(key);
  if (openai) return `USD por 1.000.000 de tokens de ${TOKEN_UNIT[openai[2]]} (${openai[1]})`;
  return null;
}

/** Un precio listo para guardar, o qué está mal. */
export function validatePrice(input: unknown): { key: string; value: number } | { error: string } {
  const body = (input ?? {}) as { key?: unknown; value?: unknown };
  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!priceUnit(key)) return { error: "Ese precio no existe." };
  const value = body.value;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000_000) {
    return { error: "El precio es un número, de 0 en adelante." };
  }
  if (key === FX_KEY && value === 0) return { error: "La tasa no puede ser 0." };
  if (key.endsWith(":free") && !Number.isInteger(value)) return { error: "El cupo gratis es un número entero." };
  return { key, value };
}

/** Las claves que hacen falta siempre, más las de lo que ya se usó. */
export function expectedPriceKeys(used: { categories: string[]; models: string[] }): string[] {
  const categories = [...new Set(["service", "utility", "marketing", ...used.categories])];
  return [
    FX_KEY,
    ...categories.map((c) => `wa:${c}`),
    ...used.models.flatMap((m) => Object.keys(TOKEN_UNIT).map((t) => `openai:${m}:${t}`)),
    "google:geocode",
    "google:geocode:free",
    "google:route",
    "google:route:free",
  ].filter((key) => priceUnit(key) !== null);
}
