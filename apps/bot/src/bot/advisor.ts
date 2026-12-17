import { and, eq, sql } from "drizzle-orm";

import { TAKEOVER_REASON, fullAddress, normalizeDraft } from "@dispatch/shared";
import { db, findRestaurantByPhone, getBotConfig, meterTurn, recordSignal, schema } from "@dispatch/shared/db";

import { noServiceText } from "@/bot/coverage";
import { say } from "@/bot/messaging";
import { isBareThanks } from "@/bot/greeting";
import { quoteMessage } from "@/bot/order";
import { updateConversation } from "@/db/queries/conversation";

/**
 * La respuesta de la central a lo que el bot le preguntó desde el portal. El
 * bot retoma la conversación con el pedido como estaba.
 *
 * - Consulta de dirección (`askAdvisor` en order.ts): el mapa no ubicó la
 *   dirección o no pudo medirla por calle, y el asesor dice si es válida y
 *   cuánto vale. Sigue con el precio del asesor, o le pide al restaurante que
 *   corrija la dirección.
 * - Consulta de cobertura (`askCoverage`): la entrega quedó fuera de las zonas
 *   de servicio, cerca del borde, y el asesor dice si se hace. Si sí, sigue
 *   con el precio (el de la tabla por km, o el que ponga el asesor); si no, le
 *   dice al restaurante que hasta allá no hay domicilio y esa entrega no se pide.
 */

export type AdvisorAnswer = {
  /** Posición de la entrega en el pedido. */
  indice: number;
  valida: boolean;
  /**
   * Si no es válida: `sin_cobertura` (hasta allá no hay domicilio; la entrega
   * se quita del pedido) o `mal_escrita` (se le pide al restaurante corregirla).
   * Sin motivo se trata como `mal_escrita`.
   */
  motivo?: "sin_cobertura" | "mal_escrita" | null;
  /** Con `mal_escrita`: qué le falta a la dirección, para decírselo al restaurante. */
  razon?: string | null;
  /** Lo que vale el domicilio, en pesos. Obligatorio si es válida. */
  precio?: number | null;
  /** La dirección corregida por el asesor («La 42» → «Calle 42 # 83E-15»). */
  direccion?: string | null;
};

/** `rejected`: la central dijo que no encuentra alguna dirección y se le pidió corregirla. */
export type AdvisorResult = { ok: true; rejected?: boolean } | { ok: false; status: number; error: string };

export function answerAdvisorQuery(conversationId: number, answers: AdvisorAnswer[]): Promise<AdvisorResult> {
  return meterTurn({ conversationId }, () => applyAdvisorAnswer(conversationId, answers));
}

async function applyAdvisorAnswer(conversationId: number, answers: AdvisorAnswer[]): Promise<AdvisorResult> {
  const [conversation] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conversation) return { ok: false, status: 404, error: "No existe la conversación" };
  const draft = normalizeDraft(conversation.draft);
  const query = draft.consultaAsesor;
  if (!query) return { ok: false, status: 409, error: "Esta conversación no tiene una consulta de dirección pendiente" };

  if (query.motivo === "cobertura") return answerCoverage(conversation, draft, answers);

  const byIndex = new Map(answers.map((a) => [a.indice, a]));
  if (query.entregas.some((i) => !byIndex.has(i))) return { ok: false, status: 400, error: "Falta responder alguna dirección" };
  for (const i of query.entregas) {
    const a = byIndex.get(i)!;
    if (a.valida && !(Number.isInteger(a.precio) && a.precio! > 0)) return { ok: false, status: 400, error: "Falta el valor del domicilio" };
  }

  const invalid: string[] = [];
  const reasons: string[] = [];
  const refused = new Set<number>();
  for (const i of query.entregas) {
    const d = draft.entregas[i];
    const a = byIndex.get(i)!;
    if (!d) continue;
    const corrected = a.direccion?.trim();
    if (corrected && corrected !== d.direccionEntrega) await recordSignal("central_address");
    if (corrected) d.direccionEntrega = corrected;
    if (a.valida) {
      await recordSignal("address_approved");
      Object.assign(d, { cotizacion: { precio: a.precio!, km: null }, direccionUbicada: d.direccionEntrega, validadaPorAsesor: true });
    } else if (a.motivo === "sin_cobertura") {
      refused.add(i);
    } else {
      Object.assign(d, { cotizacion: null, direccionUbicada: null, validadaPorAsesor: false, direccionRechazada: d.direccionEntrega });
      invalid.push(`«${fullAddress(d)}»`);
      if (a.razon?.trim()) reasons.push(a.razon.trim());
    }
  }

  // Sin cobertura: la entrega se quita del pedido (después del bucle, para no mover los índices).
  const labels = [...refused].map((i) => draft.entregas[i]).filter(Boolean).map((d) => d.barrio ?? d.direccionEntrega?.split(",")[0] ?? "la entrega");
  const refusal = noServiceText(labels);
  draft.entregas = draft.entregas.filter((_, i) => !refused.has(i));
  draft.consultaAsesor = null;
  const replyTo = draft.mensajeOrigen ?? null;
  if (invalid.length) {
    await updateConversation(conversationId, { botPaused: false, escalationReason: null, failedAttempts: 0, draft });
    const why = reasons.length ? ` ${reasons.join(". ")}.` : "";
    const ask = `La central no encuentra ${invalid.join(" ni ")}.${why} ¿Me confirmas la dirección con el número completo y el barrio? También puedes enviarme la ubicación.`;
    await say(conversationId, conversation.phone, [refusal, ask].filter(Boolean).join("\n"), { replyTo });
    return { ok: true, rejected: true };
  }
  // No quedó nada por pedir: el pedido no se crea.
  if (refused.size && !draft.entregas.some((d) => d.cotizacion)) {
    await updateConversation(conversationId, { botPaused: false, escalationReason: null, failedAttempts: 0, draft: null });
    await say(conversationId, conversation.phone, refusal ?? "Qué pena, pero hasta allá no manejamos domicilio", { replyTo });
    return { ok: true };
  }

  // Un precio nuevo siempre se muestra: con lo que falte, o completo para confirmar.
  const [config, restaurant] = await Promise.all([getBotConfig(), findRestaurantByPhone(conversation.phone)]);
  const quote = quoteMessage(draft, { config, restaurant, intro: ["La central confirmó la dirección ✅", refusal].filter(Boolean).join("\n") });
  draft.etapa = "cotizado";
  draft.resumenMostrado = quote.summary ?? null;
  await updateConversation(conversationId, { botPaused: false, escalationReason: null, failedAttempts: 0, draft });
  await say(conversationId, conversation.phone, quote.text, { replyTo, buttons: quote.buttons });
  return { ok: true };
}

type ConversationRow = typeof schema.conversations.$inferSelect;

async function answerCoverage(conversation: ConversationRow, draft: ReturnType<typeof normalizeDraft>, answers: AdvisorAnswer[]): Promise<AdvisorResult> {
  const query = draft.consultaAsesor!;
  const byIndex = new Map(answers.map((a) => [a.indice, a]));
  if (query.entregas.some((i) => !byIndex.has(i))) return { ok: false, status: 400, error: "Falta responder alguna entrega" };
  for (const i of query.entregas) {
    const a = byIndex.get(i)!;
    if (a.valida && !(Number.isInteger(a.precio) && a.precio! > 0)) return { ok: false, status: 400, error: "Falta el valor del domicilio" };
  }

  const refused = new Set<number>();
  for (const i of query.entregas) {
    const d = draft.entregas[i];
    const a = byIndex.get(i)!;
    if (!d) continue;
    if (a.valida) {
      const item = query.cobertura?.find((c) => c.indice === i);
      // El desglose solo vale si la central dejó el precio que calculó el bot.
      if (item && item.precio !== a.precio) await recordSignal("central_price");
      const desglose = item?.desglose && item.precio === a.precio ? item.desglose : null;
      d.cotizacion = { precio: a.precio!, km: item?.km ?? null, fuente: item?.fuente, desglose };
    } else {
      refused.add(i);
    }
  }
  const labels = [...refused].map((i) => draft.entregas[i]).filter(Boolean).map((d) => d.barrio ?? d.direccionEntrega?.split(",")[0] ?? "la entrega");
  draft.entregas = draft.entregas.filter((_, i) => !refused.has(i));
  draft.consultaAsesor = null;

  const replyTo = draft.mensajeOrigen ?? null;
  const refusal = noServiceText(labels);
  // No quedó nada por pedir: el pedido no se crea.
  if (!draft.entregas.some((d) => d.cotizacion)) {
    await updateConversation(conversation.id, { botPaused: false, escalationReason: null, failedAttempts: 0, draft: null });
    await say(conversation.id, conversation.phone, refusal ?? "Qué pena, pero hasta allá no manejamos domicilio", { replyTo });
    return { ok: true };
  }

  const [config, restaurant] = await Promise.all([getBotConfig(), findRestaurantByPhone(conversation.phone)]);
  const intro = refused.size === query.entregas.length ? refusal : [refusal, "Confirmé con la central: sí llegamos ✅"].filter(Boolean).join("\n");
  const quote = quoteMessage(draft, { config, restaurant, intro: intro ?? undefined });
  draft.etapa = "cotizado";
  draft.resumenMostrado = quote.summary ?? null;
  await updateConversation(conversation.id, { botPaused: false, escalationReason: null, failedAttempts: 0, draft });
  await say(conversation.id, conversation.phone, quote.text, { replyTo, buttons: quote.buttons });
  return { ok: true };
}

/** Lo que se le dice al restaurante si escribe mientras se espera a la central. */
export function waitingForCentralText(draft: ReturnType<typeof normalizeDraft>): string | null {
  const query = draft.consultaAsesor;
  if (!query) return null;
  const labels = query.entregas.map((i) => draft.entregas[i]).filter(Boolean).map((d) => `«${fullAddress(d)}»`);
  const what = labels.length ? labels.join(" y ") : "la dirección";
  return query.motivo === "cobertura"
    ? `Sigo esperando que la central me confirme si llegamos a ${what}. Te aviso apenas me responda.`
    : `Sigo esperando que la central me confirme ${what}. Te aviso apenas me responda.`;
}

/**
 * El restaurante escribe mientras el bot espera que la central responda una
 * consulta («¿aún nada?», «hola», un dato más): una sola vez por consulta se
 * le dice que se sigue esperando, para que no crea que nadie lo atiende. Lo
 * que escribe queda pendiente y entra en el siguiente turno cuando la central
 * responde (`intake.ts`). Un «gracias» o un 👍 no se responde.
 */
/** Una consulta más nueva que esto no se recuerda: el restaurante aún no ha leído el primer aviso. */
const FRESH_QUERY_SECONDS = 60;

export async function remindWaitingForCentral(conversationId: number, phone: string, text: string | null) {
  if (text && isBareThanks(text)) return;
  // Una vez por consulta, aunque lleguen varios mensajes a la vez.
  const [claimed] = await db
    .update(schema.conversations)
    .set({ draft: sql`jsonb_set(${schema.conversations.draft}, '{consultaAsesor,avisado}', 'true'::jsonb)` })
    .where(
      and(
        eq(schema.conversations.id, conversationId),
        sql`${schema.conversations.draft} -> 'consultaAsesor' is not null`,
        sql`jsonb_typeof(${schema.conversations.draft} -> 'consultaAsesor') = 'object'`,
        sql`coalesce((${schema.conversations.draft} -> 'consultaAsesor' ->> 'avisado')::boolean, false) = false`,
        // Recién preguntada (el mensaje llegó en la misma ráfaga): el «no logro
        // ubicar… te aviso» acaba de salir; repetirlo en el mismo segundo sobra.
        sql`coalesce((${schema.conversations.draft} -> 'consultaAsesor' ->> 'desde')::timestamptz, 'epoch') < now() - interval '${sql.raw(String(FRESH_QUERY_SECONDS))} seconds'`,
      ),
    )
    .returning({ draft: schema.conversations.draft });
  if (!claimed) return;
  const message = waitingForCentralText(normalizeDraft(claimed.draft));
  if (message) await say(conversationId, phone, message);
}

/**
 * El restaurante desistió mientras la central revisaba su dirección: se borra
 * el pedido y la consulta, y el bot vuelve a atender. Solo si la consulta sigue
 * abierta (la central no respondió ni intervino en el mismo instante).
 */
export async function withdrawAdvisorQuery(conversationId: number): Promise<boolean> {
  const [withdrawn] = await db
    .update(schema.conversations)
    .set({ draft: null, botPaused: false, escalationReason: null, failedAttempts: 0 })
    .where(
      and(
        eq(schema.conversations.id, conversationId),
        eq(schema.conversations.botPaused, true),
        sql`${schema.conversations.draft} -> 'consultaAsesor' is not null`,
        sql`jsonb_typeof(${schema.conversations.draft} -> 'consultaAsesor') = 'object'`,
        sql`${schema.conversations.escalationReason} is distinct from ${TAKEOVER_REASON}`,
      ),
    )
    .returning({ id: schema.conversations.id });
  return !!withdrawn;
}
