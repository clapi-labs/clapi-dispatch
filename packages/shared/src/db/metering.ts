import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { and, desc, eq, gt, inArray, like, notExists, or, sql } from "drizzle-orm";

import { ERRAND_REASON_PREFIX, isErrandReason } from "../domain/errand";
import { isStaleDraft, normalizeDraft } from "../domain/extraction";
import {
  allocationPhase,
  attributeTurn,
  CLOSING_NOTICE_MS,
  equalShares,
  type Attribution,
  type OpenAiTokens,
  type UsageSender,
  type UsageSignal,
} from "../domain/metering";
import { db } from "./client";
import { assignments, conversations, couriers, messages, restaurants, trips, usageAllocations, usageEvents } from "./schema";
import { tripCodesInText } from "./trip-code";

/**
 * La medición de costos (docs/METRICAS-Y-COSTOS.md): anota cada mensaje,
 * llamada y señal en `usage_events`, y al terminar el turno decide a qué
 * servicio pertenece (`domain/metering.ts`).
 *
 * Medir nunca frena un pedido: nada de lo que se exporta aquí lanza un error
 * ni espera más de `MAX_WAIT_MS`. Si algo falla, queda en el registro
 * (`[metricas] …`) y el pedido sigue igual.
 */

/** Lo máximo que un pedido espera a que se guarde una métrica. */
const MAX_WAIT_MS = 1_000;

/** Solo la causa: el error de la base trae los datos de la fila, y el wamid
 *  lleva adentro el teléfono. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return "error desconocido";
  const cause = error.cause;
  return cause instanceof Error ? cause.message : error.message.split("\n")[0];
}

async function safely<T>(what: string, work: () => Promise<T>): Promise<T | null> {
  // Sin base (un script suelto, una prueba unitaria) no hay dónde anotar.
  if (!process.env.DATABASE_URL) return null;
  let timer: NodeJS.Timeout | undefined;
  const run = (async () => work())().catch((error: unknown) => {
    console.error(`[metricas] no se pudo ${what}: ${reasonOf(error)}`);
    return null;
  });
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      console.error(`[metricas] ${what}: tarda más de ${MAX_WAIT_MS} ms, el pedido sigue sin esperarla`);
      resolve(null);
    }, MAX_WAIT_MS);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// El turno
// ---------------------------------------------------------------------------

type Before = { paused: boolean; key: string | null; draft: string };

type Turn = {
  conversationId: number | null;
  startedAt: Date;
  /** Los mensajes que llegaron y se atienden en este turno. */
  inbound: string[];
  events: Set<number>;
  created: Set<number>;
  mentioned: Set<number>;
  detached: boolean;
  before: Before | null;
  /** Lo lleva la central: si el chat queda en pausa, no es un escalado del bot. */
  centralLed: boolean;
  inferred: Attribution;
};

const turns = new AsyncLocalStorage<Turn>();

export type TurnOptions = {
  conversationId: number | null;
  /** Cuándo llegó lo que se atiende: lo que ya había terminado es posventa. */
  startedAt?: Date;
  /** Los wamid que se atienden. */
  inbound?: string[];
  /** Nadie interpreta este turno (escribe la central, o el chat lo tiene ella):
   *  de qué pedido habla se deduce con `inferAttribution`. */
  infer?: { text?: string | null; replyTo?: string | null };
};

/**
 * Corre `fn` como un turno: lo que se mida adentro queda junto y, al terminar
 * (también si falla), se asigna a quien corresponda.
 */
export async function meterTurn<T>(options: TurnOptions, fn: () => Promise<T>): Promise<T> {
  const { conversationId } = options;
  const turn: Turn = {
    conversationId,
    startedAt: options.startedAt ?? new Date(),
    inbound: options.inbound ?? [],
    events: new Set(),
    created: new Set(),
    mentioned: new Set(),
    detached: false,
    before: null,
    centralLed: !!options.infer,
    inferred: null,
  };
  if (conversationId !== null) {
    // Antes de correr `fn`: después el borrador y el motivo pueden haber cambiado.
    turn.before = await safely("leer el chat", () => readState(conversationId, turn.startedAt));
    const infer = options.infer;
    if (infer) turn.inferred = await safely("deducir el pedido", () => inferAttribution(conversationId, infer));
  }
  try {
    return await turns.run(turn, fn);
  } finally {
    await safely("asignar el turno", () => closeTurn(turn));
  }
}

/** El turno creó este viaje: todo lo del pedido es suyo. */
export function noteTripCreated(tripId: number) {
  turns.getStore()?.created.add(tripId);
}

/** El turno habla de estos viajes. */
export function noteTrips(tripIds: number[]) {
  for (const id of tripIds) if (Number.isInteger(id) && id > 0) turns.getStore()?.mentioned.add(id);
}

/** Un «gracias» suelto: no es de ningún pedido, aunque haya uno a medio armar. */
export function detachTurn() {
  const turn = turns.getStore();
  if (turn) turn.detached = true;
}

/** Nadie nombró el pedido, pero el mensaje es sobre uno (un reclamo): se
 *  deduce cuál. */
export async function noteInferredTrips(conversationId: number, hints: { text?: string | null; replyTo?: string | null }) {
  const turn = turns.getStore();
  if (!turn) return;
  const found = await safely("deducir el pedido", () => inferTrips(conversationId, hints));
  for (const id of found ?? []) turn.mentioned.add(id);
}

/** La clave de un pedido que empieza. */
export const newOrderKey = () => randomUUID();

type State = { paused: boolean; reason: string | null; key: string | null; draft: string; query: "address_query" | "coverage_query" | null };

async function readState(conversationId: number, now: Date): Promise<State> {
  const [row] = await db
    .select({ paused: conversations.botPaused, reason: conversations.escalationReason, draft: conversations.draft })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  const draft = normalizeDraft(row?.draft);
  const stale = isStaleDraft(draft, now);
  const query = draft.consultaAsesor ? (draft.consultaAsesor.motivo === "cobertura" ? "coverage_query" : "address_query") : null;
  return {
    paused: row?.paused ?? false,
    reason: row?.reason ?? null,
    key: stale ? null : (draft.claveMedicion ?? null),
    // Guardar un cambio que espera a qué pedido va no es mover el que se arma.
    draft: stale ? "" : JSON.stringify({ ...draft, actualizacionPendiente: null }),
    query,
  };
}

async function closeTurn(turn: Turn) {
  const { conversationId, before } = turn;
  const after = conversationId === null ? null : await readState(conversationId, turn.startedAt);

  let errandKey: string | null = null;
  if (after && before && !before.paused && after.paused && conversationId !== null && !turn.created.size) {
    if (isErrandReason(after.reason)) errandKey = `errand:${newOrderKey()}`;
    else if (!turn.centralLed) {
      const id = await insertEvent({ kind: "signal", conversationId, signal: after.query ?? "escalated" });
      if (id) turn.events.add(id);
    }
  }

  if (turn.inbound.length) {
    const rows = await db.select({ id: usageEvents.id }).from(usageEvents).where(inArray(usageEvents.waMessageId, turn.inbound));
    for (const { id } of rows) turn.events.add(id);
  }
  const events = [...turn.events];

  const keyBefore = before?.key ?? null;
  if (errandKey) {
    // Si ya se estaba armando algo, también es del encargo.
    await setOrderKey(events, errandKey);
    if (keyBefore) await db.update(usageEvents).set({ orderKey: errandKey }).where(and(eq(usageEvents.orderKey, keyBefore), unallocated()));
    return;
  }

  const decided = attributeTurn({
    created: [...turn.created],
    mentioned: [...turn.mentioned],
    keyBefore,
    keyAfter: after?.key ?? null,
    draftTouched: !!after && after.draft !== (before?.draft ?? ""),
    detached: turn.detached,
  });
  // Lo deducido manda cuando habla la central: el borrador puede haberse borrado.
  const attribution = turn.inferred && !turn.created.size && !turn.mentioned.size ? turn.inferred : decided;

  if (attribution && "trips" in attribution) {
    // Si el turno creó los viajes, lo que pasó en él es servicio aunque tarde.
    await allocate(events, attribution.trips, turn.created.size ? null : turn.startedAt);
    if (turn.created.size && keyBefore) await settleKey(keyBefore, attribution.trips);
  } else if (attribution) {
    await setOrderKey(events, attribution.orderKey);
  }
}

// ---------------------------------------------------------------------------
// Asignar
// ---------------------------------------------------------------------------

const unallocated = () => notExists(db.select({ one: sql`1` }).from(usageAllocations).where(eq(usageAllocations.eventId, usageEvents.id)));

async function setOrderKey(eventIds: number[], orderKey: string) {
  if (eventIds.length) await db.update(usageEvents).set({ orderKey }).where(and(inArray(usageEvents.id, eventIds), unallocated()));
}

/** Reparte esos eventos en partes iguales entre los viajes que existan. Los
 *  que ya estaban asignados no se tocan: si no, sus partes pasarían de 1. */
async function allocate(eventIds: number[], tripIds: number[], reference: Date | null) {
  if (!eventIds.length || !tripIds.length) return;
  const rows = await db
    .select({ id: trips.id, status: trips.status, updatedAt: trips.updatedAt, cancelledAt: trips.cancelledAt, deliveredAt: assignments.deliveredAt })
    .from(trips)
    .leftJoin(assignments, eq(assignments.tripId, trips.id))
    .where(inArray(trips.id, tripIds))
    .orderBy(trips.id);
  if (!rows.length) return;
  const free = await db
    .select({ id: usageEvents.id })
    .from(usageEvents)
    .where(and(inArray(usageEvents.id, eventIds), unallocated()));
  if (!free.length) return;

  const shares = equalShares(rows.length);
  const parts = rows.map((trip, i) => {
    const endedAt = trip.status === "delivered" ? (trip.deliveredAt ?? trip.updatedAt) : trip.status === "cancelled" ? (trip.cancelledAt ?? trip.updatedAt) : null;
    return { tripId: trip.id, share: shares[i], phase: reference ? allocationPhase(endedAt, reference) : ("service" as const) };
  });
  // Un solo INSERT: un evento queda con todas sus partes o con ninguna.
  await db
    .insert(usageAllocations)
    .values(free.flatMap(({ id }) => parts.map((part) => ({ eventId: id, ...part }))))
    .onConflictDoNothing();
}

/** El pedido de esa clave terminó en estos viajes: todo lo suyo pasa a ellos. */
async function settleKey(orderKey: string, tripIds: number[]) {
  const rows = await db.select({ id: usageEvents.id }).from(usageEvents).where(eq(usageEvents.orderKey, orderKey));
  await allocate(rows.map((r) => r.id), tripIds, null);
}

/** Igual, para un cambio que esperaba saber de qué pedido hablaba. */
export async function settleOrderKey(orderKey: string | undefined, tripIds: number[]) {
  if (orderKey) await safely("asignar el pedido", () => settleKey(orderKey, tripIds));
}

/** Marca el turno con la clave de un cambio que espera a qué pedido va. */
export function tagTurn(orderKey: string) {
  const turn = turns.getStore();
  if (turn) turn.inferred = { orderKey };
}

/** Las claves de encargo que este chat tiene sin convertir en viaje. */
async function pendingErrandKey(conversationId: number): Promise<string | null> {
  const [row] = await db
    .select({ key: usageEvents.orderKey })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.conversationId, conversationId),
        like(usageEvents.orderKey, "errand:%"),
        gt(usageEvents.at, new Date(Date.now() - 24 * 60 * 60_000)),
        unallocated(),
      ),
    )
    .orderBy(desc(usageEvents.id))
    .limit(1);
  return row?.key ?? null;
}

/** La central creó el encargo: lo que se habló de él es de ese viaje. */
export async function settleErrand(conversationId: number, tripId: number) {
  await safely("asignar el encargo", async () => {
    const key = await pendingErrandKey(conversationId);
    if (key) await settleKey(key, [tripId]);
  });
}

// ---------------------------------------------------------------------------
// De qué pedido se habla, cuando nadie lo interpreta
// ---------------------------------------------------------------------------

const OPEN_WINDOW_MS = 12 * 60 * 60_000;
/** Hasta cuánto después de terminar, un mensaje sin cita ni código puede ser
 *  de ese pedido. */
const RECENT_WINDOW_MS = 3 * 60 * 60_000;

const digits10 = (column: unknown) => sql`right(regexp_replace(${column}, '\\D', '', 'g'), 10)`;

/**
 * Los viajes de los que habla un mensaje: el que cita; los códigos que nombra;
 * los que nombra el motivo del chat; el único abierto; o, sin abiertos, el
 * único que terminó hace poco. Con varios posibles no se adivina: ninguno.
 */
async function inferTrips(conversationId: number, hints: { text?: string | null; replyTo?: string | null }): Promise<number[]> {
  const [chat] = await db
    .select({ phone: conversations.phone, paused: conversations.botPaused, reason: conversations.escalationReason })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (!chat) return [];

  if (hints.replyTo) {
    const [quoted] = await db
      .select({ tripId: messages.tripId })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.waMessageId, hints.replyTo)))
      .limit(1);
    if (quoted?.tripId) return [quoted.tripId];
    const source = await db
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.conversationId, conversationId), eq(trips.sourceWaMessageId, hints.replyTo)));
    if (source.length) return source.map((t) => t.id);
  }

  // Los de este chat: los que pidió el restaurante, o los que lleva esta moto.
  const rows = await db
    .select({
      id: trips.id,
      code: trips.code,
      status: trips.status,
      createdAt: trips.createdAt,
      endedAt: sql<string | null>`coalesce(${assignments.deliveredAt}, ${trips.cancelledAt})`,
    })
    .from(trips)
    .leftJoin(assignments, eq(assignments.tripId, trips.id))
    .leftJoin(couriers, eq(couriers.id, assignments.courierId))
    .where(or(eq(trips.conversationId, conversationId), eq(digits10(couriers.phone), digits10(sql`${chat.phone}::text`))))
    .orderBy(desc(trips.id))
    .limit(100);

  const named = (text: string | null | undefined) =>
    tripCodesInText(text ?? "").flatMap((code) => {
      const trip = rows.find((r) => r.code === code);
      return trip ? [trip.id] : [];
    });
  const said = named(hints.text);
  if (said.length) return said;
  const reason = chat.paused ? named(chat.reason) : [];
  if (reason.length) return reason;

  const now = Date.now();
  const open = rows.filter((r) => r.status !== "delivered" && r.status !== "cancelled" && now - r.createdAt.getTime() < OPEN_WINDOW_MS);
  if (open.length) return open.length === 1 ? [open[0].id] : [];
  const recent = rows.filter((r) => r.endedAt && now - new Date(r.endedAt).getTime() < RECENT_WINDOW_MS);
  return recent.length === 1 ? [recent[0].id] : [];
}

/** Como `inferTrips`, pero el pedido que se está armando (o el encargo que
 *  espera a la central) va antes que lo que solo se supone. */
async function inferAttribution(conversationId: number, hints: { text?: string | null; replyTo?: string | null }): Promise<Attribution> {
  const explicit = hints.replyTo || tripCodesInText(hints.text ?? "").length > 0;
  if (explicit) {
    const found = await inferTrips(conversationId, hints);
    if (found.length) return { trips: found };
  }
  const state = await readState(conversationId, new Date());
  if (state.paused && state.reason?.startsWith(ERRAND_REASON_PREFIX)) {
    const key = await pendingErrandKey(conversationId);
    if (key) return { orderKey: key };
  }
  if (state.key) return { orderKey: state.key };
  const found = await inferTrips(conversationId, {});
  return found.length ? { trips: found } : null;
}

// ---------------------------------------------------------------------------
// Anotar
// ---------------------------------------------------------------------------

type Insert = typeof usageEvents.$inferInsert;

/** Con quién es el chat: la flota manda, igual que al recibir un mensaje. */
async function contactOf(conversationId: number): Promise<Pick<Insert, "audience" | "restaurantId">> {
  const [row] = await db
    .select({
      courier: sql<number | null>`(select ${couriers.id} from ${couriers} where ${couriers.active} and ${digits10(couriers.phone)} = ${digits10(conversations.phone)} limit 1)`,
      restaurant: sql<number | null>`(select ${restaurants.id} from ${restaurants} where ${digits10(restaurants.phone)} = ${digits10(conversations.phone)} order by ${restaurants.active} desc limit 1)`,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (row?.courier) return { audience: "courier", restaurantId: null };
  if (row?.restaurant) return { audience: "restaurant", restaurantId: row.restaurant };
  return { audience: "other", restaurantId: null };
}

async function insertEvent(values: Insert): Promise<number | null> {
  const contact = values.conversationId ? await contactOf(values.conversationId) : {};
  const row = { ...values, ...contact };
  const insert = db.insert(usageEvents).values(row);
  const [saved] = await (row.waMessageId
    ? // El acuse de Meta pudo llegar antes: se completa su fila sin tocar el cobro.
      insert.onConflictDoUpdate({
        target: usageEvents.waMessageId,
        set: {
          conversationId: row.conversationId,
          audience: row.audience,
          restaurantId: row.restaurantId,
          sender: row.sender,
          ok: sql`${usageEvents.ok} and excluded.ok`,
        },
      })
    : insert
  ).returning({ id: usageEvents.id });
  return saved?.id ?? null;
}

/** Guarda el evento y lo asigna: a su viaje si se sabe, o al turno. */
async function record(what: string, values: Insert, tripId?: number | null) {
  const turn = turns.getStore();
  if (tripId && turn) turn.mentioned.add(tripId);
  await safely(what, async () => {
    const conversationId = values.conversationId ?? turn?.conversationId ?? null;
    const id = await insertEvent({ ...values, conversationId });
    if (!id) return;
    if (tripId) await allocate([id], [tripId], turn ? turn.startedAt : new Date(Date.now() - CLOSING_NOTICE_MS));
    else if (turn && conversationId === turn.conversationId) turn.events.add(id);
  });
}

/** Un mensaje del hilo. `ok`: salió (los que llegan siempre son `true`). */
export function recordMessageUsage(message: {
  conversationId: number;
  sender: UsageSender;
  waMessageId?: string | null;
  tripId?: number | null;
  ok?: boolean;
}) {
  const { conversationId, sender, waMessageId = null, ok = true } = message;
  return record("anotar un mensaje", { kind: "message", conversationId, sender, waMessageId, ok }, message.tripId);
}

/** Una llamada a OpenAI, con los tokens que reportó (nulos si falló). */
export function recordOpenAiUsage(call: { model: string; images?: number; ok: boolean; tokens: OpenAiTokens | null }) {
  return record("anotar una llamada a OpenAI", { kind: "openai", model: call.model, images: call.images ?? 0, ok: call.ok, ...(call.tokens ?? {}) });
}

/** Una consulta de dirección a Google. */
export function recordGeocodeUsage(call: { ok: boolean; billable: boolean }) {
  return record("anotar una llamada de dirección", { kind: "geocode", ...call });
}

/** Una medición de ruta con Google, o con el respaldo si no respondió. */
export function recordRouteUsage(call: { called: boolean; ok: boolean; billable: boolean; fallback: "calle" | "linea_recta" | null }) {
  return record("anotar una medición de ruta", { kind: "route", ...call });
}

/** Pasó por la central, o el bot se equivocó. Con `tripId`, de ese viaje; si
 *  no, del turno. */
export function recordSignal(signal: UsageSignal, about: { tripId?: number | null } = {}) {
  return record("anotar una señal", { kind: "signal", signal }, about.tripId);
}

/** Lo que Meta avisa de un mensaje nuestro: si lo cobra, si llegó, si falló. */
export function recordDelivery(status: {
  waMessageId: string;
  at: Date;
  delivered: boolean;
  failed: boolean;
  billable: boolean | null;
  category: string | null;
}) {
  return safely("anotar un acuse de Meta", async () => {
    const { waMessageId, at, delivered, failed, billable, category } = status;
    const deliveredAt = delivered ? at : null;
    await db
      .insert(usageEvents)
      .values({ kind: "message", sender: "bot", waMessageId, at, ok: !failed, billable, category, deliveredAt })
      .onConflictDoUpdate({
        target: usageEvents.waMessageId,
        set: {
          ok: sql`${usageEvents.ok} and excluded.ok`,
          // No todos los acuses traen el cobro: el que lo trae se queda.
          billable: sql`coalesce(excluded.billable, ${usageEvents.billable})`,
          category: sql`coalesce(excluded.category, ${usageEvents.category})`,
          deliveredAt: sql`coalesce(${usageEvents.deliveredAt}, excluded.delivered_at)`,
        },
      });
  });
}
