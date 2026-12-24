import { CANCEL_CONFIRM_PREFIX, CANCEL_KEEP_PREFIX, DRAFT_DROPPED_TEXT, NEW_RESTAURANT_REASON, NEW_RESTAURANT_WELCOME, TAKEOVER_REASON, looksLikeDropDraft, normalizeDraft, removedCourierHoldText, removedCourierReason } from "@dispatch/shared";
import { and, asc, desc, eq, gt, inArray, isNull, lte, max, sql } from "drizzle-orm";

import { db, findRestaurantByPhone, getBusinessState, meterTurn, schema } from "@dispatch/shared/db";

import { remindWaitingForCentral, withdrawAdvisorQuery } from "@/bot/advisor";
import { findCourier, findRemovedCourier, handleCourier } from "@/bot/courier";
import { isBareThanks } from "@/bot/greeting";
import { askForPhone, say } from "@/bot/messaging";
import { parseCourierButton } from "@/bot/notify";
import { handleRestaurant } from "@/bot/order";
import { STATUS_TRIP_PREFIX } from "@/bot/status";
import { PICK_TRIP_PREFIX } from "@/bot/trip-updates";
import { mergeTurns } from "@/bot/turns";
import { recordMessage, upsertConversationOnInbound, type Conversation } from "@/db/queries/conversation";
import { storeFile, storeIncomingImage } from "@/services/media/store";
import { simulatedSender } from "@/simulator/inbound";
import { isWaUserId, markRead, markReadAndTyping } from "@/services/whatsapp/client";
import type { IncomingMessage } from "@/services/whatsapp/types";

/**
 * Por el mismo número escriben dos tipos de personas:
 *
 * - **Motorizados** (su teléfono está en la flota): `bot/courier.ts`. Se les
 *   responde en el acto: tocan botones y esperan la confirmación.
 * - **Restaurantes** (su número está en Restaurantes, activo): `bot/order.ts`.
 *   Se espera un momento antes de responder, como haría una persona.
 *
 * Cualquier otro número no pide: es un restaurante nuevo. Recibe la bienvenida
 * y el chat pasa a la central (`holdUnknownNumber`). Si es de un domiciliario que la central quitó
 * de la flota, el aviso y el motivo lo dicen (`holdRemovedCourier`).
 */

/** Por qué el chat de un número no registrado está en la central. */
export const UNKNOWN_NUMBER_REASON = NEW_RESTAURANT_REASON;

/**
 * Un número que no es restaurante registrado ni motorizado no pide domicilios:
 * cualquiera puede escribirle al número de la agencia, y un pedido confirmado
 * despacha una moto de verdad. Recibe la bienvenida (una sola vez) y el chat
 * pasa a la central, con la alerta «Restaurante nuevo» al celular: ella lo
 * registra en Restaurantes y le devuelve el chat al bot. Mientras tanto el bot no
 * le contesta más (el chat queda en pausa) y no se gasta OpenAI en él.
 *
 * El chat se reclama con un UPDATE condicional: si llegan varios mensajes a la
 * vez, solo uno envía el aviso.
 */
async function holdUnknownNumber(conversationId: number, phone: string) {
  await holdForCentral(conversationId, phone, UNKNOWN_NUMBER_REASON, NEW_RESTAURANT_WELCOME);
}

/**
 * Un domiciliario que la central quitó de la flota y vuelve a escribir: no es
 * un restaurante nuevo ni un número desconocido. Se le dice que ya no está en
 * la flota y su chat pasa a la central, que decide si lo agrega de nuevo.
 */
async function holdRemovedCourier(conversationId: number, phone: string, name: string) {
  await holdForCentral(conversationId, phone, removedCourierReason(name), removedCourierHoldText(name));
}

async function holdForCentral(conversationId: number, phone: string, reason: string, text: string) {
  const [claimed] = await db
    .update(schema.conversations)
    .set({ botPaused: true, escalationReason: reason, draft: null, failedAttempts: 0 })
    .where(and(eq(schema.conversations.id, conversationId), eq(schema.conversations.botPaused, false)))
    .returning({ id: schema.conversations.id });
  if (claimed) await say(conversationId, phone, text);
}

export const VOICE_NOTE_REASON = "Nota de voz: escúchala";

async function holdForVoiceNote(conversationId: number) {
  await db
    .update(schema.conversations)
    .set({ botPaused: true, escalationReason: VOICE_NOTE_REASON, failedAttempts: 0 })
    .where(and(eq(schema.conversations.id, conversationId), eq(schema.conversations.botPaused, false)));
}

/**
 * Cuánto espera el bot, desde el último mensaje del restaurante, antes de
 * responder. Cada mensaje nuevo reinicia la espera, así que un pedido enviado
 * en varios mensajes seguidos se responde una sola vez. A lo largo de la
 * espera se ve como una persona: primero el leído y después «escribiendo…».
 */
export const REPLY_DELAY_MS = 6_000;
const READ_AT = 0.25;
const TYPING_AT = 0.5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Cómo queda el mensaje entrante en el hilo del portal. */
function asText(message: IncomingMessage) {
  switch (message.kind) {
    case "text":
      return message.text;
    case "button":
      return `[Botón] ${message.title}`;
    case "location":
      return `[Ubicación] ${message.label ?? `${message.lat}, ${message.lng}`}`;
    case "image":
      return `[Imagen]${message.caption ? ` ${message.caption}` : ""}`;
    default:
      if (message.type === "reaction") return `[Reacción] ${message.reaction ?? ""}`.trim();
      if (message.type === "contact_request") return `[Compartió su número] ${message.sharedPhone ?? ""}`.trim();
      if (message.type === "audio") return "[Audio]";
      if (message.type === "document") {
        const f = message.file;
        return `[Documento] ${f?.filename ?? "archivo"}${f?.caption ? `\n${f.caption}` : ""}`;
      }
      return `[${message.type}]`;
  }
}

function asPayload(message: IncomingMessage): schema.IncomingPayload {
  return { ...content(message), replyTo: message.replyTo ?? null };
}

function content(message: IncomingMessage): schema.IncomingPayload {
  switch (message.kind) {
    case "text":
      return { kind: "text", text: message.text };
    case "button":
      return { kind: "button", buttonId: message.buttonId, title: message.title };
    case "location":
      return { kind: "location", lat: message.lat, lng: message.lng, label: message.label };
    case "image":
      return { kind: "image", mediaId: message.mediaId, caption: message.caption };
    default:
      return { kind: "unsupported", type: message.type };
  }
}

export async function handleIncoming(received: IncomingMessage) {
  let incoming = received;
  const receivedAt = new Date();
  // El motorizado va primero: sus botones tienen que funcionar
  // siempre, aunque la central haya tomado su chat. Solo leído: casi nunca
  // se le responde, y un «escribiendo…» sin respuesta confunde.
  // Quien tiene nombre de usuario en WhatsApp puede llegar sin teléfono, solo
  // con su ID de usuario: si ya se sabe su teléfono, va a su chat de siempre (#38).
  incoming = await resolveUserId(incoming);
  // Un ID de usuario no es un teléfono: no se compara con los de la flota.
  const sender = isWaUserId(incoming.phone) ? null : await findCourier(incoming.phone);
  // Simulador: un número de prueba escribe en nombre de la moto que controla.
  const actingFor = sender ? await simulatedSender(sender, incoming) : null;
  const courier = actingFor ?? sender;
  const message: IncomingMessage = actingFor ? { ...incoming, phone: actingFor.phone, profileName: null } : incoming;

  const conversation = await upsertConversationOnInbound(message.phone, message.profileName);
  // La foto se baja, se achica y se guarda en disco antes de anotar el mensaje: así el
  // mensaje y su foto entran juntos y el portal nunca muestra uno sin la otra. Si falla,
  // el mensaje queda solo con su texto (`[Imagen]`).
  // Un audio o un documento: el bot no lo lee, pero se guarda para que la central lo oiga o lo baje.
  const media =
    message.kind === "image"
      ? await storeIncomingImage(message.mediaId)
      : message.kind === "unsupported" && message.file
        ? await storeFile({ mediaId: message.file.mediaId }, message.type === "audio" ? "audio" : "document", message.file.filename)
        : null;
  const messageId = await recordMessage(conversation.id, "restaurant", asText(message), {
    waMessageId: message.waMessageId,
    incoming: asPayload(message),
    media,
  });

  // Una reacción queda en el chat y no se responde (#37). Tampoco cuenta como
  // «el último mensaje» de la ráfaga (`isLatest`), así que no deja sin
  // respuesta lo que el restaurante mandó justo antes.
  if (isReaction(message)) return;

  // Compartió su número con el botón: ya se sabe quién es (#38).
  if (message.kind === "unsupported" && message.type === "contact_request") {
    await markHandled(conversation.id, messageId);
    await say(conversation.id, message.phone, PHONE_SHARED_TEXT);
    return;
  }
  // Solo con su ID de usuario y sin saber su teléfono: no se sabe si es una
  // moto o un restaurante. Se le pide el número con el botón de WhatsApp (una
  // vez cada tanto: si escribe varias veces seguidas no se le repite), y la
  // central ve el chat en el portal.
  if (isWaUserId(message.phone)) {
    await markHandled(conversation.id, messageId);
    if (!(await askedForPhoneRecently(conversation.id))) await askForPhone(conversation.id, message.phone, ASK_PHONE_TEXT);
    return;
  }

  // Con la central al frente del chat nadie interpreta el mensaje: para medir
  // su costo se deduce de qué pedido habla (docs/METRICAS-Y-COSTOS.md). Un
  // «gracias» suelto no es de ninguno.
  const said = message.kind === "text" ? message.text : null;
  const centralLed = conversation.botPaused && !(said && isBareThanks(said)) ? { infer: { text: said, replyTo: message.replyTo } } : {};

  // Pausa general: el bot no le responde a nadie. Solo sigue funcionando
  // lo que marca el motorizado con sus botones, para cerrar lo que ya está en la calle.
  if ((await getBusinessState()).paused) {
    const parsedButton = message.kind === "button" ? parseCourierButton(message.buttonId) : null;
    const delivering = parsedButton !== null && parsedButton.kind !== "onboarding";
    if (!(courier && delivering)) {
      if (!courier) await markHandled(conversation.id, messageId);
      return;
    }
  }
  if (courier) {
    await markRead(message.waMessageId);
    return meterTurn({ conversationId: conversation.id, startedAt: receivedAt, inbound: [message.waMessageId], ...centralLed }, () =>
      handleCourier(courier, conversation, message),
    );
  }

  // Con un asesor al frente, el bot no contesta nada: escuchar y callar.
  // Tampoco marca leído: eso le toca al asesor. El mensaje queda atendido: al
  // volver al bot no se cuela en el siguiente turno. Si el bot solo espera que
  // la central le responda una consulta (una dirección, la cobertura), lo que
  // escriba el restaurante es para el bot: queda pendiente y entra en el
  // siguiente turno («y otro a la Calle 5» mientras se revisa la primera).
  if (conversation.botPaused) {
    if (!normalizeDraft(conversation.draft).consultaAsesor) {
      await meterTurn({ conversationId: conversation.id, startedAt: receivedAt, inbound: [message.waMessageId], ...centralLed }, () =>
        markHandled(conversation.id, messageId),
      );
      return;
    }
    // Espera la respuesta de la central a una consulta del bot: una vez se le
    // dice al restaurante que se sigue esperando. Si la central intervino, ya
    // está hablando con él: el bot no se mete.
    const intervened = conversation.escalationReason === TAKEOVER_REASON;
    await meterTurn({ conversationId: conversation.id, startedAt: receivedAt, inbound: [message.waMessageId], ...centralLed }, async () => {
      if (!intervened && (await findRestaurantByPhone(message.phone))) {
        // «Ya no va», «mejor no»: desiste del pedido que la central revisa. Se
        // retira la consulta y el chat queda libre para el siguiente pedido (2/12:
        // la central seguía revisando una dirección que el restaurante ya no quería).
        if (said && looksLikeDropDraft(said) && (await withdrawAdvisorQuery(conversation.id))) {
          await markHandled(conversation.id, messageId);
          await say(conversation.id, message.phone, DRAFT_DROPPED_TEXT);
          return;
        }
        await remindWaitingForCentral(conversation.id, message.phone, said);
      }
    });
    return;
  }

  if (!(await findRestaurantByPhone(message.phone))) {
    const removed = await findRemovedCourier(message.phone);
    if (removed) await holdRemovedCourier(conversation.id, message.phone, removed.name);
    else await holdUnknownNumber(conversation.id, message.phone);
    await markHandled(conversation.id, messageId);
    return;
  }

  // Una nota de voz: el bot no la oye, y pedirle que escriba lo que ya dijo hablando es lo que
  // más molesta. Calla, deja el chat con la central (que ve la alerta en el celular y la
  // escucha en el portal) y no toca lo que estaba armando. 54 en 12 días.
  if (message.kind === "unsupported" && message.type === "audio") {
    await holdForVoiceNote(conversation.id);
    await markHandled(conversation.id, messageId);
    return;
  }

  // Espera natural. Si en medio llega otro mensaje, este se retira: el más
  // reciente es el que responde, con todo lo acumulado.
  // Un botón (confirmar el servicio, «No aplica», elegir el pedido) es una orden
  // completa: no hay nada que esperar para juntar con otro mensaje, y la
  // confirmación tardaba 9 s (16/12). Se responde de una.
  if (message.kind === "button") {
    await markRead(message.waMessageId);
  } else {
    await sleep(REPLY_DELAY_MS * READ_AT);
    if (!(await isLatest(conversation.id, messageId))) return;
    await markRead(message.waMessageId);

    await sleep(REPLY_DELAY_MS * (TYPING_AT - READ_AT));
    if (!(await isLatest(conversation.id, messageId))) return;
    await markReadAndTyping(message.waMessageId);

    await sleep(REPLY_DELAY_MS * (1 - TYPING_AT));
    if (!(await isLatest(conversation.id, messageId))) return;
  }

  const pending = recentOnly(withoutReactions(await claimPending(conversation, messageId)));
  // La central le escribió hace poco y el bot no ha hablado después: está
  // hablando con ella. Lo que conteste («Holaa», «voyy», «No quiere responder
  // el cliente») es para la central, no un pedido nuevo (#49 y #1). Un pedido
  // (foto, dirección, pin, «ya no va») o un botón sí se atienden.
  const pressed = pending.some((r) => r.incoming?.kind === "button");
  if (!pressed && !bringsNews(pending) && (await centralSpokeLast(conversation.id))) return;
  for (const turn of mergeTurns(pending, message, answersQuestion)) {
    // Se relee en cada turno: el anterior pudo cambiar el borrador o pausar el bot.
    const [fresh] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversation.id));
    if (!fresh || fresh.botPaused) return;
    const restaurant = await findRestaurantByPhone(message.phone);
    await handleRestaurant({ conversation: fresh, message: turn, restaurant });
  }
}

/**
 * Lo que el bot no va a responder (la central está al frente del chat, la
 * agencia está en pausa, el número no es de un restaurante) queda atendido
 * igual: si no, al volver al bot se juntaría con el siguiente mensaje del
 * restaurante, horas después, con la hora del viejo (y el pedido nuevo
 * quedaría como de ayer).
 */
async function markHandled(conversationId: number, messageId: number) {
  await db
    .update(schema.conversations)
    .set({ processedThroughMessageId: sql`greatest(coalesce(${schema.conversations.processedThroughMessageId}, 0), ${messageId})` })
    .where(eq(schema.conversations.id, conversationId));
}

/** Cuánto antes del último mensaje puede estar otro del mismo turno. Una
 *  ráfaga dura segundos; lo que quedó pendiente de antes no es de este turno. */
export const MAX_TURN_SPAN_MS = 15 * 60_000;

/** Solo los mensajes de esta ráfaga: los que quedaron sin responder de antes
 *  (de un chat que tuvo la central, o de antes de este arreglo) se descartan. */
function recentOnly<R extends { createdAt: Date }>(rows: R[]): R[] {
  const last = rows.at(-1);
  if (!last) return rows;
  const recent = rows.filter((r) => last.createdAt.getTime() - r.createdAt.getTime() <= MAX_TURN_SPAN_MS);
  if (recent.length < rows.length) console.warn(`[bot] ${rows.length - recent.length} mensajes viejos sin responder no entran en el turno`);
  return recent;
}

/** ¿Sigue siendo el último mensaje del restaurante en esta conversación? */
async function isLatest(conversationId: number, messageId: number) {
  const [row] = await db
    .select({ last: max(schema.messages.id) })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "restaurant"), notReactionRow()));
  return row?.last === messageId;
}

/**
 * Los mensajes del restaurante que todavía no se respondieron, hasta
 * `throughId`. Marca la conversación como procesada hasta ahí con un UPDATE
 * condicional: si dos esperas terminan a la vez, solo una se los lleva.
 */
async function claimPending(conversation: Conversation, throughId: number) {
  const previous = conversation.processedThroughMessageId;
  const claimed = await db
    .update(schema.conversations)
    .set({ processedThroughMessageId: throughId })
    .where(
      and(
        eq(schema.conversations.id, conversation.id),
        previous === null
          ? isNull(schema.conversations.processedThroughMessageId)
          : eq(schema.conversations.processedThroughMessageId, previous),
      ),
    )
    .returning({ id: schema.conversations.id });
  if (!claimed.length) return [];

  return db
    .select()
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.conversationId, conversation.id),
        eq(schema.messages.role, "restaurant"),
        previous === null ? undefined : gt(schema.messages.id, previous),
        lte(schema.messages.id, throughId),
      ),
    )
    .orderBy(asc(schema.messages.id));
}

/** Los botones que responden una pregunta del bot («¿de cuál pedido?»): van
 *  en su propio turno, no se juntan con lo demás de la ráfaga. */
const answersQuestion = (id: string) =>
  id.startsWith(PICK_TRIP_PREFIX) || id.startsWith(STATUS_TRIP_PREFIX) || id.startsWith(CANCEL_CONFIRM_PREFIX) || id.startsWith(CANCEL_KEEP_PREFIX);

/** Hasta cuánto después de que la central le escribió, lo que conteste el
 *  restaurante se toma como respuesta a la central. */
export const CENTRAL_TALKING_MS = 10 * 60_000;

/** Lo último que le escribimos fue de la central, y hace poco: está hablando
 *  con ella. Si después habló el bot (un resumen, una pregunta), le contesta al bot. */
async function centralSpokeLast(conversationId: number, now = new Date()) {
  const [last] = await db
    .select({ role: schema.messages.role, createdAt: schema.messages.createdAt })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), inArray(schema.messages.role, ["bot", "agent"])))
    .orderBy(desc(schema.messages.id))
    .limit(1);
  return last?.role === "agent" && now.getTime() - last.createdAt.getTime() <= CENTRAL_TALKING_MS;
}

function isReaction(message: IncomingMessage) {
  return message.kind === "unsupported" && message.type === "reaction";
}

/** En SQL: un mensaje que no es una reacción. */
function notReactionRow() {
  return sql`coalesce(${schema.messages.incoming} ->> 'type', '') <> 'reaction'`;
}

function withoutReactions<R extends { incoming: schema.IncomingPayload | null }>(rows: R[]): R[] {
  return rows.filter((r) => !(r.incoming?.kind === "unsupported" && r.incoming.type === "reaction"));
}

/** Lo que trae un pedido nuevo o lo cambia: una foto, un pin, una dirección o un «ya no va». */
function bringsNews(rows: { text: string; incoming: schema.IncomingPayload | null }[]): boolean {
  return rows.some((r) => {
    const p = r.incoming ?? { kind: "text" as const, text: r.text };
    if (p.kind === "image" || p.kind === "location") return true;
    if (p.kind !== "text") return false;
    return looksLikeDropDraft(p.text) || (/\d/.test(p.text) && /#|\b(?:calle|cl|cll|carrera|cra|cr|kr|av|avenida|diagonal|transversal|conjunto|unidad|torre)\b/i.test(p.text));
  });
}

/**
 * La central respondió una consulta y el chat volvió al bot: lo que el
 * restaurante escribió mientras esperaba (otra foto, «ya no va») se atiende de
 * una vez, sin esperar a que vuelva a escribir (3/12: los pedidos de la cola
 * quedaban quietos). Si la central dijo que no encuentra la dirección, solo si
 * lo pendiente trae algo nuevo: un «hola» o «20 minutos» no necesita otra respuesta.
 */
export async function resumePending(conversationId: number, { onlyNews = false } = {}) {
  const [conversation] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conversation || conversation.botPaused) return;
  const [row] = await db
    .select({ last: max(schema.messages.id) })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "restaurant")));
  const last = row?.last;
  if (!last || (conversation.processedThroughMessageId ?? 0) >= last) return;
  if (onlyNews) {
    const waiting = await db
      .select({ text: schema.messages.text, incoming: schema.messages.incoming })
      .from(schema.messages)
      .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "restaurant"), gt(schema.messages.id, conversation.processedThroughMessageId ?? 0)));
    if (!bringsNews(waiting)) return;
  }
  const pending = recentOnly(withoutReactions(await claimPending(conversation, last)));
  const sender = { phone: conversation.phone, profileName: conversation.displayName };
  for (const turn of mergeTurns(pending, sender, answersQuestion)) {
    const [fresh] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
    if (!fresh || fresh.botPaused) return;
    const restaurant = await findRestaurantByPhone(conversation.phone);
    await handleRestaurant({ conversation: fresh, message: turn, restaurant });
  }
}

/**
 * La central le devolvió el chat al bot (#43). Si no le escribió al
 * restaurante, lo que él mandó después de pasar a la central es para el bot:
 * un pedido (foto, dirección, pin o «ya no va») de los últimos
 * `MAX_TURN_SPAN_MS` se atiende de una vez, en vez de perderse. Si no había
 * nada que atender, el bot calla: el «ya puedo seguir, envíamelo de nuevo»
 * que se mandaba antes llegaba en medio de la conversación con la central y
 * molestaba (16/12). Si la central habló con él, tampoco se hace nada.
 */
export async function resumeAfterCentral(conversationId: number, now = new Date()) {
  const [conversation] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conversation || conversation.botPaused) return;
  const lastOf = async (role: "bot" | "agent") =>
    (
      await db
        .select({ id: schema.messages.id, text: schema.messages.text })
        .from(schema.messages)
        .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, role)))
        .orderBy(desc(schema.messages.id))
        .limit(1)
    )[0];
  const [bot, agent] = await Promise.all([lastOf("bot"), lastOf("agent")]);
  if (!bot || (agent && agent.id > bot.id)) return;

  const after = await db
    .select({ id: schema.messages.id, text: schema.messages.text, incoming: schema.messages.incoming, createdAt: schema.messages.createdAt })
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, "restaurant"), gt(schema.messages.id, bot.id)))
    .orderBy(asc(schema.messages.id));
  const last = after.at(-1);
  if (last && now.getTime() - last.createdAt.getTime() <= MAX_TURN_SPAN_MS && bringsNews(after)) {
    // Quedaron como atendidos mientras el bot callaba: se vuelven a abrir para este turno.
    await db.update(schema.conversations).set({ processedThroughMessageId: after[0].id - 1 }).where(eq(schema.conversations.id, conversationId));
    await resumePending(conversationId);
    return;
  }
}

/** Lo que se le dice a quien llega solo con su ID de usuario de WhatsApp. */
export const ASK_PHONE_TEXT = "Hola 👋 No me aparece tu número de WhatsApp, así que no sé quién eres. Toca el botón para compartirlo y seguimos";

/** Cuando lo comparte. */
export const PHONE_SHARED_TEXT = "Listo, gracias ✅ Ya te reconocí. Escríbeme de nuevo lo que necesitabas";

/** No se le repite el botón si ya se le mandó hace poco. */
const ASK_PHONE_EVERY_MS = 10 * 60_000;

async function askedForPhoneRecently(conversationId: number, now = new Date()) {
  const [last] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.conversationId, conversationId),
        eq(schema.messages.role, "bot"),
        sql`${schema.messages.text} like ${`${ASK_PHONE_TEXT}%`}`,
        gt(schema.messages.createdAt, new Date(now.getTime() - ASK_PHONE_EVERY_MS)),
      ),
    )
    .limit(1);
  return !!last;
}

/**
 * El teléfono de quien escribe, si Meta mandó solo su ID de usuario (#38). Se
 * anota la pareja ID ↔ teléfono cada vez que llegan los dos y cuando comparte
 * su número con el botón; con eso, sus mensajes sin teléfono van a su chat de
 * siempre.
 */
export async function resolveUserId(message: IncomingMessage): Promise<IncomingMessage> {
  const userId = message.userId;
  if (!userId) return message;
  const shared = message.kind === "unsupported" && message.type === "contact_request" ? message.sharedPhone : undefined;
  const phone = shared ?? (message.phone !== userId ? message.phone : null);
  if (phone) {
    await db
      .insert(schema.waUserIds)
      .values({ userId, phone })
      .onConflictDoUpdate({ target: schema.waUserIds.userId, set: { phone, updatedAt: sql`now()` }, setWhere: sql`${schema.waUserIds.phone} <> ${phone}` });
    return shared ? { ...message, phone: shared } : message;
  }
  const [known] = await db.select({ phone: schema.waUserIds.phone }).from(schema.waUserIds).where(eq(schema.waUserIds.userId, userId)).limit(1);
  return known ? { ...message, phone: known.phone } : message;
}
