import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";

import { eq } from "drizzle-orm";

import { CANT_DO_MESSAGE, ERRAND_RECEIVED_MESSAGE, ESCALATION_MESSAGE, MAX_CLARIFICATION_ATTEMPTS, normalizeDraft, OTHER_DAY_APART_NOTE, OTHER_DAY_MESSAGE, type Interpretation, type OrderDraft } from "@dispatch/shared";
import { assignTripTo, db, schema, saveFareRanges, saveFareRule, createServiceZone, rememberAddress, resolveAddressReview, type Restaurant } from "@dispatch/shared/db";
import {
  closeTestDatabase,
  createConversation,
  createCourier,
  createRestaurant,
  createTrip,
  integrationSkip,
  resetDatabase,
} from "@dispatch/shared/db/test-db";

import type { IncomingMessage } from "@/services/whatsapp/types";

import { HELP_ASKS, SALUTATIONS, STILL_ON_ORDER, SURE } from "./greeting";

/** Un saludo de la hora («Buenas tardes»…) y una de las formas de `asks`, sin el nombre del restaurante. */
const greetedAsk = (text: string, part: keyof typeof SALUTATIONS, asks: readonly string[]) =>
  SALUTATIONS[part].some((s) => asks.some((a) => text === `${s}, ${a}`));
/** Las viñetas de los datos del pedido, con los campos por defecto. */
const ORDER_DATA = "• La dirección de entrega (con torre y apartamento si es un conjunto)\n• El teléfono del cliente (y su nombre, si lo tienes)\n• En cuánto tiempo está listo";

/**
 * La máquina de estados del restaurante (`order.ts`), de punta a punta y sin
 * red: lo que se simula es lo que sale del proceso (OpenAI, WhatsApp, Google y
 * el engine); la conversación, los viajes, las tarifas, las zonas y el horario
 * son los de verdad, en un Postgres de pruebas (`@dispatch/shared/db/test-db`).
 * Así cada prueba comprueba lo que quedó guardado (`botPaused`,
 * `escalationReason`, el borrador, los viajes) y lo que se le contestó al
 * restaurante, no solo qué función se llamó.
 *
 * Sin `TEST_DATABASE_URL` se salta, como el resto de la integración
 * (docs/OPERACION.md, «Pruebas de integración»); en CI corre siempre.
 *
 * Cómo leer una prueba: `chat.say(texto, interpretación)` es un mensaje del
 * restaurante junto con lo que «entendió» el modelo; `chat.press(botón)`, un
 * botón; `chat.reply` es lo que el bot contestó.
 */

// ---------------------------------------------------------------------------
// Lo que sale del proceso, simulado
// ---------------------------------------------------------------------------

type Outcome = Awaited<ReturnType<(typeof import("@/services/openai/extract"))["interpretMessage"]>>;
type Geocode = Awaited<ReturnType<(typeof import("@/services/google/geocode"))["geocodeAddress"]>>;
type Fields = Interpretation["entregas"][number];

type Sent = { phone: string; text: string; buttons: { id: string; title: string }[]; replyTo: string | null };

const outbox: Sent[] = [];
const modelQueue: Outcome[] = [];
const modelCalls: { text: string; draft: OrderDraft }[] = [];
const geocodeCalls: string[] = [];
const geocodes = new Map<string, Geocode>();
const dispatched: number[] = [];
/** En cuánto llegaría la mejor moto (#160); nulo: el engine no lo pudo calcular. */
let simulated: { arrivalMin: number; free: boolean } | null = null;
let nameScores: ((name: string, candidates: { id: number; name: string }[]) => Map<number, number> | null) | null = null;
let quoteOverride: ((...args: unknown[]) => unknown) | null = null;
/** Si la foto del mensaje se puede descargar (por defecto no). */
let photoAvailable = false;
let sentSeq = 0;

/** Donde cae lo que no se configura: dentro de Cali, a 1,4 km de la recogida (precio de la primera banda). */
const PICKUP = { lat: 3.45, lng: -76.53 };
const NEAR = { lat: 3.46, lng: -76.53 };
/** A ~7 km por calle de la recogida: segunda banda de la tabla. */
const FAR = { lat: 3.5, lng: -76.53 };
const PRICE_NEAR = 5_000;
const PRICE_FAR = 8_000;

type Order = typeof import("./order");
type Advisor = typeof import("./advisor");
type Status = typeof import("./status");
type Turns = typeof import("./turns");
let order: Order;
let advisor: Advisor;
let status: Status;
let turns: Turns;

before(async () => {
  if (integrationSkip) return;
  // Sin llaves: ni el router de calles ni Google se llaman aunque el equipo las tenga.
  for (const key of ["GOOGLE_MAPS_API_KEY", "OSRM_URL", "OPENAI_API_KEY"]) delete process.env[key];

  const whatsapp = await import("@/services/whatsapp/client");
  const extract = await import("@/services/openai/extract");
  const match = await import("@/services/openai/restaurant-match");
  const geocode = await import("@/services/google/geocode");
  const engine = await import("@/dispatch/engine");
  const shared = await import("@dispatch/shared/db");

  const record = (phone: string, text: string, buttons: { id: string; title: string }[] = [], replyTo: string | null = null) => {
    outbox.push({ phone, text, buttons, replyTo });
    return { ok: true as const, messageId: `wamid.out.${++sentSeq}` };
  };
  mock.module("@/services/whatsapp/client", {
    namedExports: {
      ...whatsapp,
      sendText: async (phone: string, text: string, o?: { replyTo?: string | null }) => record(phone, text, [], o?.replyTo ?? null),
      sendButtons: async (phone: string, text: string, buttons: { id: string; title: string }[], o?: { replyTo?: string | null }) =>
        record(phone, text, buttons, o?.replyTo ?? null),
      sendList: async (phone: string, text: string, _list: unknown, o?: { replyTo?: string | null }) => record(phone, text, [], o?.replyTo ?? null),
      downloadImage: async () => (photoAvailable ? { mimeType: "image/jpeg", base64: "AAAA" } : null),
      markRead: async () => {},
      markReadAndTyping: async () => {},
    },
  });
  mock.module("@/services/openai/extract", {
    namedExports: {
      ...extract,
      interpretMessage: async (text: string, draft: OrderDraft) => {
        modelCalls.push({ text, draft: structuredClone(draft) });
        const next = modelQueue.shift();
        if (!next) throw new Error(`El modelo no tenía respuesta preparada para: «${text}»`);
        return next;
      },
    },
  });
  mock.module("@/services/openai/restaurant-match", {
    namedExports: { ...match, scoreRestaurantName: async (name: string, candidates: { id: number; name: string }[]) => nameScores?.(name, candidates) ?? null },
  });
  mock.module("@/services/google/geocode", {
    namedExports: {
      ...geocode,
      geocodeAddress: async (address: string): Promise<Geocode> => {
        geocodeCalls.push(address);
        return geocodes.get(address) ?? { kind: "found", location: NEAR, neighborhood: "Ciudad Jardín" };
      },
    },
  });
  mock.module("@/dispatch/engine", {
    namedExports: {
      ...engine,
      dispatchTrip: async (tripId: number) => {
        dispatched.push(tripId);
        return false;
      },
      simulatePickup: async () => simulated,
    },
  });
  // Solo el router de calles se puede cambiar (caso «sin ruta»); lo demás es la base de verdad.
  mock.module("@dispatch/shared/db", {
    namedExports: {
      ...shared,
      quoteByDistance: (...args: Parameters<typeof shared.quoteByDistance>) => (quoteOverride ? quoteOverride(...args) : shared.quoteByDistance(...args)),
    },
  });

  order = await import("./order");
  advisor = await import("./advisor");
  status = await import("./status");
  turns = await import("./turns");
});

// ---------------------------------------------------------------------------
// Armar lo que dice el restaurante y lo que entiende el modelo
// ---------------------------------------------------------------------------

const PHONE = "573001112233";
/** 15:00 en Cali (UTC−5): dentro del horario de 10:00 a 23:30. */
const OPEN_AT = Date.parse("2026-11-10T20:00:00Z");
/** 03:00 en Cali: fuera de horario. */
const CLOSED_AT = Date.parse("2026-11-11T08:00:00Z");
/** 07:00 en Cali: ya es de mañana, pero todavía no abren (10:00). */
const MORNING_AT = Date.parse("2026-11-11T12:00:00Z");

const delivery = (over: Partial<Fields> = {}): Fields => ({
  direccionEntrega: null,
  telefonoCliente: null,
  nombreCliente: null,
  valorACobrar: null,
  metodoPago: null,
  listoEnMinutos: null,
  notas: null,
  detalleDireccion: null,
  esConjunto: null,
  barrio: null,
  dudas: null,
  ...over,
});

/** Un pedido completo: con esto el bot ya puede cotizar y mostrar el botón. */
const complete = (over: Partial<Fields> = {}): Fields =>
  delivery({ direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Marta Ríos", telefonoCliente: "3001234567", listoEnMinutos: 10, ...over });

type Said = Partial<Pick<Outcome, "query" | "intent" | "confirms" | "confused" | "failed" | "errand" | "cancel" | "otherDay">> & { nombreRestaurante?: string | null; quitar?: number[]; origen?: string | null };

/** Lo que devuelve el modelo: la lista completa de entregas hasta ahora. */
const understood = (entregas: Fields[], said: Said = {}): Outcome => ({
  fields: { origenRestaurante: said.origen ?? null, nombreRestaurante: said.nombreRestaurante ?? null, entregas, ...(said.quitar ? { quitar: said.quitar } : {}) },
  query: said.query ?? null,
  intent: said.intent ?? null,
  confirms: said.confirms ?? false,
  confused: said.confused ?? false,
  failed: said.failed ?? false,
  claim: null,
  errand: said.errand ?? null,
  cancel: said.cancel ?? null,
  otherDay: said.otherDay ?? false,
});

let clock = OPEN_AT;
let inboundSeq = 0;

type Extra = { replyTo?: string | null; at?: Date; profileName?: string | null };

/** El chat de un número con el bot, tal como lo arma `intake.ts`: relee la conversación y, si el bot está pausado, no contesta. */
function chat(phone = PHONE) {
  async function deliver(build: (head: Pick<IncomingMessage, "waMessageId" | "phone" | "profileName" | "timestamp" | "replyTo">) => IncomingMessage, extra: Extra = {}) {
    const { upsertConversationOnInbound } = await import("@/db/queries/conversation");
    const { findRestaurantByPhone } = await import("@dispatch/shared/db");
    const since = outbox.length;
    const timestamp = extra.at ?? new Date((clock += 15_000));
    const message = build({ waMessageId: `wamid.in.${++inboundSeq}`, phone, profileName: extra.profileName ?? null, timestamp, replyTo: extra.replyTo ?? null });
    const conversation = await upsertConversationOnInbound(phone, message.profileName);
    if (conversation.botPaused) return { silent: true, sent: [] as Sent[], message };
    await order.handleRestaurant({ conversation, message, restaurant: await findRestaurantByPhone(phone) });
    return { silent: false, sent: outbox.slice(since), message };
  }

  const api = {
    phone,
    /** Un mensaje de texto y lo que el modelo entendió de él. */
    async say(text: string, outcome: Outcome, extra: Extra = {}) {
      modelQueue.push(outcome);
      return deliver((head) => ({ ...head, kind: "text", text }), extra);
    },
    /** Un mensaje de texto que el modelo ni siquiera llega a leer (no hay respuesta preparada). */
    async raw(build: Parameters<typeof deliver>[0], extra: Extra = {}) {
      return deliver(build, extra);
    },
    /** Una foto (con o sin texto) y lo que el modelo leyó de ella. */
    async photo(caption: string, outcome: Outcome, extra: Extra = {}, count = 1) {
      photoAvailable = true;
      modelQueue.push(outcome);
      const images = Array.from({ length: count }, (_, i) => `media-${i + 1}`);
      // Como lo arma `mergeTurns`: cada foto con su wamid, y la primera es la que trae los datos.
      return deliver((head) => {
        const imageMessageIds = images.map((_, i) => (i === 0 ? head.waMessageId : `${head.waMessageId}.foto${i + 1}`));
        return { ...head, kind: "text", text: caption, images, imageMessageIds, dataMessageId: imageMessageIds[0] };
      }, extra);
    },
    async press(buttonId: string, extra: Extra = {}) {
      return deliver((head) => ({ ...head, kind: "button", buttonId, title: buttonId }), extra);
    },
    async pin(lat: number, lng: number, label: string | null = null, extra: Extra = {}) {
      return deliver((head) => ({ ...head, kind: "location", lat, lng, label }), extra);
    },
    /** Lo último que el bot contestó, sin espacios raros y sin el saludo del día. */
    get reply() {
      return ungreeted(plain(outbox[outbox.length - 1]?.text ?? ""));
    },
    get replyButtons(): { id: string; title: string }[] {
      return outbox[outbox.length - 1]?.buttons ?? [];
    },
    /** La conversación como quedó en la base. */
    async conversation() {
      const [row] = await db.select().from(schema.conversations).where(eq(schema.conversations.phone, phone));
      return row;
    },
    async draft() {
      const row = await api.conversation();
      return row?.draft ? normalizeDraft(row.draft) : null;
    },
  };
  return api;
}

/** `$ 5.000` sale con espacio duro en es-CO: se compara con espacio normal. */
const plain = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
/** El saludo del día (#121) encabeza la primera respuesta de cada prueba. Las
 *  comparaciones de siempre lo quitan; las del saludo miran el texto completo. */
const ungreeted = (s: string) => s.replace(/^Buen(os días|as tardes|as noches)(, bienvenido a Express Cali)? /u, "");
const texts = (sent: Sent[]) => sent.map((s) => ungreeted(plain(s.text)));

const allTrips = () => db.select().from(schema.trips).orderBy(schema.trips.id);

async function registered(over: Partial<Restaurant> = {}) {
  return createRestaurant({ name: "Pizza Nona", phone: PHONE, knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: PICKUP, ...over });
}

/** Pide, confirma y devuelve el viaje que quedó (de un restaurante ya registrado). */
async function placeOrder(c: ReturnType<typeof chat>, over: Partial<Fields> = {}, say = "Pedido") {
  const before = (await allTrips()).length;
  await c.say(say, understood([complete(over)]));
  await c.press(order.CONFIRM_BUTTON_ID);
  const trips = await allTrips();
  assert.equal(trips.length, before + 1, "el pedido confirmado crea un viaje");
  return trips[trips.length - 1];
}

// Los escalados se comprueban igual: pausa, motivo, intentos en cero y el borrador.
async function assertEscalated(c: ReturnType<typeof chat>, reason: RegExp | string, draft: "kept" | "cleared") {
  const row = await c.conversation();
  assert.equal(row.botPaused, true, "el bot queda pausado");
  if (typeof reason === "string") assert.equal(row.escalationReason, reason);
  else assert.match(row.escalationReason ?? "", reason);
  assert.equal(row.failedAttempts, 0, "los intentos vuelven a cero");
  if (draft === "kept") assert.ok(row.draft && normalizeDraft(row.draft).entregas.length > 0, "el borrador se conserva para retomar");
  else assert.equal(row.draft, null, "el borrador se limpia");
}

async function assertNotEscalated(c: ReturnType<typeof chat>) {
  const row = await c.conversation();
  assert.equal(row.botPaused, false, "el bot no se pausa");
  assert.equal(row.escalationReason, null);
}

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  outbox.length = 0;
  modelQueue.length = 0;
  modelCalls.length = 0;
  geocodeCalls.length = 0;
  geocodes.clear();
  dispatched.length = 0;
  simulated = null;
  nameScores = null;
  quoteOverride = null;
  photoAvailable = false;
  clock = OPEN_AT;
  await saveFareRanges([
    { upToKm: 3, price: PRICE_NEAR },
    { upToKm: 8, price: PRICE_FAR },
    { upToKm: null, price: 12_000 },
  ]);
});

// ---------------------------------------------------------------------------

describe("order.ts: máquina de estados del restaurante (Postgres)", { skip: integrationSkip }, () => {
  // Dentro del describe: sin base se salta y no toca `db` (que sin DATABASE_URL lanza).
  after(closeTestDatabase);

  describe("flujos normales de pedido y cotización", () => {
    it("pedido completo: cotiza con botón y, al confirmar, crea el viaje y lo despacha", async () => {
      await registered();
      const c = chat();
      await c.say("Hola, tenemos domi: Marta, 3001234567, Calle 10 # 5-20. En 10", understood([complete()]));
      assert.match(c.reply, /Serían \$ ?5\.000/);
      assert.match(c.reply, /Calle 10 # 5-20/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      const quoted = await c.draft();
      assert.equal(quoted?.etapa, "cotizado");
      assert.ok(quoted?.resumenMostrado);
      assert.equal((await allTrips()).length, 0, "cotizar no crea viajes");

      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.equal(trip.status, "pending");
      assert.equal(trip.deliveryFee, PRICE_NEAR);
      assert.equal(trip.customerName, "Marta Ríos");
      assert.equal(trip.deliveryAddress, "Calle 10 # 5-20");
      assert.deepEqual(dispatched, [trip.id]);
      assert.ok(c.reply.includes(trip.code), "la confirmación nombra el pedido");
      assert.equal(await c.draft(), null, "al crear el viaje el borrador se vacía");
      await assertNotEscalated(c);
    });

    it("dos confirmaciones del mismo borrador a la vez crean un solo viaje (Mambas, 18/12: K-67 y K-68 con un solo toque)", async () => {
      await registered();
      const c = chat();
      await c.say("Hola, tenemos domi: Marta, 3001234567, Calle 10 # 5-20. En 10", understood([complete()]));
      assert.equal((await allTrips()).length, 0);

      await Promise.all([c.press(order.CONFIRM_BUTTON_ID), c.press(order.CONFIRM_BUTTON_ID)]);
      const trips = await allTrips();
      assert.equal(trips.length, 1, "un borrador confirmado dos veces crea un solo viaje");
      assert.deepEqual(dispatched, [trips[0].id], "y se despacha una sola vez");
    });

    it("«Ya esta listo» después de confirmar actualiza ese pedido (Súper Deli, 17/12: recibía la lista de pedidos)", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c, { listoEnMinutos: 20 });
      const queued = modelQueue.length;
      const sent = await c.raw((head) => ({ ...head, kind: "text", text: "Ya esta listo" }));
      assert.equal(modelQueue.length, queued, "no pasa por el modelo");
      assert.match(sent.sent.map((m) => m.text).join(" "), new RegExp(`Anotado ✅ ${trip.code}.*lista`));
      const [after] = await allTrips();
      assert.ok(after.readyAt && after.readyAt.getTime() <= Date.now() + 60_000, "la hora de lista queda en ahora");
      await assertNotEscalated(c);
    });

    it("«K-16 LISTO PARA RECOGER» con el código del pedido lo marca listo, no pasa a la central (Los Weros, 18/12)", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c, { listoEnMinutos: 15 });
      const sent = await c.raw((head) => ({ ...head, kind: "text", text: `${trip.code} LISTO PARA RECOGER` }));
      assert.match(sent.sent.map((m) => m.text).join(" "), new RegExp(`Anotado ✅ ${trip.code}`));
      await assertNotEscalated(c);
    });

    it("«Ayuda» con un pedido a medias pasa a la central con el borrador guardado, no es el nombre del cliente (Corner, 18/12)", async () => {
      await registered();
      const c = chat();
      await c.say("Marta, 3001234567, Calle 10 # 5-20", understood([complete({ listoEnMinutos: null })]));
      await c.raw((head) => ({ ...head, kind: "text", text: "Ayuda" }));
      await assertEscalated(c, /Pide ayuda/, "kept");
      assert.match(c.reply, /Ya le aviso a la central/);
    });

    it("una foto nueva 20 min después de un resumen sin confirmar no se junta con él (Corner D-10 y D-11, 18/12)", async () => {
      await registered();
      const c = chat();
      await c.photo("20 min", understood([complete({ direccionEntrega: "Calle 10 # 5-20" })]));
      const first = await c.draft();
      assert.equal(first?.etapa, "cotizado");
      await c.photo("cuanto para esta direccion?", understood([complete({ direccionEntrega: "Calle 12 # 8-30", telefonoCliente: "3009876543", nombreCliente: "Lucía Mora" })]), { at: new Date(clock + 20 * 60_000) });
      const texts = outbox.map((m) => plain(m.text));
      assert.ok(texts.some((t) => /no se confirmó, así que no lo pedí/.test(t)), "avisa que el anterior no se confirmó");
      const after = await c.draft();
      assert.equal(after?.entregas.length, 1, "solo la entrega nueva, no dos");
      assert.match(after?.entregas[0].direccionEntrega ?? "", /Calle 12/);
    });

    it("recordatorio: a los 3 min sin confirmar el resumen, una sola vez y con el botón", async () => {
      await registered();
      const c = chat();
      await c.say("Marta, 3001234567, Calle 10 # 5-20, en 10", understood([complete()]));
      assert.equal((await c.draft())?.etapa, "cotizado");
      const sent = outbox.length;

      assert.deepEqual(await order.remindUnconfirmed(new Date(clock + 2 * 60_000)), [], "antes de 3 min no");
      const told = await order.remindUnconfirmed(new Date(clock + 4 * 60_000));
      assert.equal(told.length, 1);
      assert.equal(outbox.length, sent + 1);
      assert.match(plain(outbox[outbox.length - 1].text), /Te falta confirmar el pedido a /);
      assert.deepEqual(outbox[outbox.length - 1].buttons?.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.deepEqual(await order.remindUnconfirmed(new Date(clock + 6 * 60_000)), [], "una sola vez");
      assert.ok(await c.draft(), "el resumen sigue ahí: confirmar todavía vale");

      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1, "el botón del recordatorio confirma el pedido");
    });

    it("recordatorio: no sale si ya se confirmó ni con la central al frente", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      assert.deepEqual(await order.remindUnconfirmed(new Date(clock + 10 * 60_000)), []);
      await c.say("Luis, 3007654321, Carrera 8 # 9-10, en 10", understood([complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis", telefonoCliente: "3007654321" })]));
      await db.update(schema.conversations).set({ botPaused: true }).where(eq(schema.conversations.phone, PHONE));
      assert.deepEqual(await order.remindUnconfirmed(new Date(clock + 10 * 60_000)), []);
    });

    it("otro pedido escrito 5 min después de un resumen sin confirmar reemplaza al anterior y se le dice (Corner, 18/12)", async () => {
      await registered();
      const c = chat();
      await c.say("Marta, 3001234567, Calle 10 # 5-20, en 10", understood([complete()]));
      await c.say("Lucía, 3009876543, Calle 12 # 8-30, en 10", understood([complete({ direccionEntrega: "Calle 12 # 8-30", nombreCliente: "Lucía Mora", telefonoCliente: "3009876543" })]), { at: new Date(clock + 5 * 60_000) });
      assert.ok(outbox.some((m) => /no se confirmó, así que no lo pedí/.test(plain(m.text))), "avisa que el anterior no se confirmó");
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1, "solo el pedido nuevo");
      assert.match(draft?.entregas[0].direccionEntrega ?? "", /Calle 12/);
    });

    it("seguidos (antes de 3 min) los pedidos se juntan en un solo resumen", async () => {
      await registered();
      const c = chat();
      await c.say("Marta, 3001234567, Calle 10 # 5-20, en 10", understood([complete()]));
      await c.say("Lucía, 3009876543, Calle 12 # 8-30, en 10", understood([complete(), complete({ direccionEntrega: "Calle 12 # 8-30", nombreCliente: "Lucía Mora", telefonoCliente: "3009876543" })]), { at: new Date(clock + 60_000) });
      assert.equal((await c.draft())?.entregas.length, 2, "dos pedidos seguidos quedan juntos");
      assert.ok(!outbox.some((m) => /no se confirmó, así que no lo pedí/.test(plain(m.text))));
    });

    it("una corrección de la misma dirección, aunque pasen 6 min, no descarta el pedido", async () => {
      await registered();
      const c = chat();
      await c.say("Marta, 3001234567, Calle 10 # 5-20, en 10", understood([complete()]));
      await c.say("es la Calle 10 # 5-20 apto 4", understood([complete({ detalleDireccion: "Apto 4" })]), { at: new Date(clock + 6 * 60_000) });
      assert.ok(!outbox.some((m) => /no se confirmó/.test(plain(m.text))), "la misma dirección no es otro pedido");
      assert.equal((await c.draft())?.entregas.length, 1);
    });

    it("«Ya te confirmo» con un pedido a medias: «quedo pendiente», sin escalar ni insistir (Fritanga Buen Frito y Rollz, 17/12)", async () => {
      await registered();
      const c = chat();
      await c.say("Marta, 3001234567, Calle 10 # 5-20", understood([complete({ listoEnMinutos: null })]));
      const queued = modelQueue.length;
      await c.raw((head) => ({ ...head, kind: "text", text: "Dame un momento te confirmo si sale, gracias" }));
      assert.equal(modelQueue.length, queued, "no pasa por el modelo");
      assert.equal(c.reply, "Listo, quedo pendiente 👍");
      await assertNotEscalated(c);
      assert.ok(await c.draft(), "el pedido a medias sigue ahí");
    });

    it("la confirmación escrita («sí») también pide la moto", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete()]));
      await c.say("sí, confirmo", understood([complete()], { confirms: true }));
      assert.equal((await allTrips()).length, 1);
    });

    it("confirmar con el botón sin nada cotizado no crea nada", async () => {
      await registered();
      const c = chat();
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.match(c.reply, /No tengo un pedido por confirmar/);
      assert.equal((await allTrips()).length, 0);
    });

    it("si el pedido cambia después de mostrarlo, confirmar no vale: se le muestra de nuevo", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete()]));
      // Cambia el nombre y, en el mismo mensaje, dice que sí: no vio el resumen nuevo.
      await c.say("a nombre de Pedro, sí", understood([complete({ nombreCliente: "Pedro Gómez" })], { confirms: true }));
      assert.equal((await allTrips()).length, 0);
      assert.match(c.reply, /Pedro Gómez/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });

    it("con datos que faltan: el precio y una pregunta normal con todo lo que falta, sin botón", async () => {
      await registered();
      const c = chat();
      await c.say("a la calle 10 # 5-20", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
      assert.match(c.reply, /Serían \$ ?5\.000/);
      assert.match(c.reply, /¿me pasas el teléfono del cliente y en cuánto tiempo está listo\?$/);
      assert.equal(c.replyButtons.length, 0);
      // Los da en el mensaje siguiente: ya sale completo, con botón.
      await c.say("Marta, 3001234567, en 10", understood([complete()]));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("sin el nombre del cliente el pedido sale completo: el nombre es opcional", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 # 5-20, 3001234567, en 10", understood([complete({ nombreCliente: null })]));
      assert.ok(!c.reply.includes("nombre"), c.reply);
      assert.match(c.reply, /📞 300 123 4567/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.equal(trip.customerName, null);
      assert.equal(trip.customerPhone, "3001234567");
    });

    it("un conjunto sin torre ni apto: lo pide aunque lo demás esté completo", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Conjunto Bosques del Lili, Calle 10 # 5-20", esConjunto: true })]));
      assert.match(c.reply, /¿me pasas la torre y el apartamento\?/);
      assert.match(c.reply, /Si no aplica, toca \*No aplica\*/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.NOT_A_UNIT_BUTTON_ID]);
      // «No aplica» es la salida: sigue sin torre ni apto.
      await c.press(order.NOT_A_UNIT_BUTTON_ID);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal((await c.draft())?.entregas[0].noEsUnidad, true);
    });

    it("la dirección se ubica una sola vez aunque lleguen más mensajes", async () => {
      await registered();
      const c = chat();
      await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
      await c.say("Marta", understood([delivery({ direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Marta Ríos" })]));
      assert.deepEqual(geocodeCalls, ["Calle 10 # 5-20"]);
    });

    it("datos fragmentados en ráfagas: mergeTurns los junta en un solo turno y se responde una vez", async () => {
      await registered();
      const c = chat();
      const base = Date.parse("2026-11-10T20:05:00Z");
      const rows = ["Calle 48 # 98-20", "Marta Ríos", "3001234567", "en 10"].map((text, i) => ({
        id: i + 1,
        waMessageId: `wamid.burst.${i + 1}`,
        createdAt: new Date(base + i * 2_000),
        text,
        incoming: { kind: "text" as const, text },
      }));
      const merged = turns.mergeTurns(rows, { phone: PHONE, profileName: null }, (id) => id.startsWith("pedido:"));
      assert.equal(merged.length, 1);
      assert.equal(merged[0].kind === "text" && merged[0].text, "Calle 48 # 98-20\nMarta Ríos\n3001234567\nen 10");
      // El turno conserva el wamid y la hora del primero, desde donde se cuenta el tiempo; se cita el que trae la dirección.
      assert.equal(merged[0].waMessageId, "wamid.burst.1");
      assert.equal(merged[0].kind === "text" && merged[0].dataMessageId, "wamid.burst.1");

      modelQueue.push(understood([complete({ direccionEntrega: "Calle 48 # 98-20" })]));
      const { upsertConversationOnInbound } = await import("@/db/queries/conversation");
      const conversation = await upsertConversationOnInbound(PHONE, null);
      const before = outbox.length;
      await order.handleRestaurant({ conversation, message: merged[0], restaurant: await (await import("@dispatch/shared/db")).findRestaurantByPhone(PHONE) });
      assert.equal(outbox.length - before, 1, "un solo mensaje de respuesta para toda la ráfaga");
      assert.equal(modelCalls.length, 1, "el modelo lee el turno una vez");
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal((await c.draft())?.mensajeOrigen, "wamid.burst.1");
    });

    it("varias entregas: una cotización con total y un botón; al confirmar, un viaje por entrega", async () => {
      await registered();
      const c = chat();
      await c.say(
        "dos domis",
        understood([complete({ direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Marta" }), complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis", telefonoCliente: "3109998877" })]),
      );
      assert.match(c.reply, /Serían 2 domicilios/);
      assert.match(c.reply, /Total: \$ ?10\.000/);
      assert.deepEqual(c.replyButtons.map((b) => b.title), ["Confirmar los 2"]);
      await c.press(order.CONFIRM_BUTTON_ID);
      const trips = await allTrips();
      assert.equal(trips.length, 2);
      assert.deepEqual(trips.map((t) => t.customerName).sort(), ["Luis", "Marta"]);
      assert.deepEqual(dispatched.sort(), trips.map((t) => t.id).sort());
    });

    it("quitar una entrega: se le vuelve a mostrar el pedido y solo se crea la que queda", async () => {
      await registered();
      const c = chat();
      const a = complete({ direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Marta" });
      const b = complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis", telefonoCliente: "3109998877" });
      await c.say("dos domis", understood([a, b]));
      assert.match(c.reply, /Serían 2 domicilios/);
      await c.say("solo es 1", understood([a, b], { quitar: [2] }));
      assert.equal((await c.draft())?.entregas.length, 1);
      assert.match(c.reply, /Serían \$ ?5\.000/);
      assert.ok(!/Luis/.test(c.reply));
      await c.press(order.CONFIRM_BUTTON_ID);
      const trips = await allTrips();
      assert.equal(trips.length, 1);
      assert.equal(trips[0].customerName, "Marta");
    });

    it("quitar todas no se hace: cancelar el pedido entero lo resuelve la central", async () => {
      await registered();
      const c = chat();
      await c.say("un domi", understood([complete()]));
      await c.say("ninguna", understood([complete()], { quitar: [1] }));
      assert.equal((await c.draft())?.entregas.length, 1);
    });

    it("un pin de WhatsApp se ubica sin geocodificar", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng, "Cra 98 # 45-11");
      assert.deepEqual(geocodeCalls, [], "las coordenadas exactas no pagan geocodificación");
      const draft = await c.draft();
      assert.deepEqual(draft?.entregas[0].ubicacionEntrega, NEAR);
      assert.match(c.reply, /Serían \$ ?5\.000/);
    });

    it("restaurante nuevo: da su recogida, confirma y queda registrado con su número", async () => {
      const c = chat();
      await c.say("Calle 5 # 38-10, domi a Calle 10 # 5-20", understood([complete()], { origen: "Calle 5 # 38-10" }), { profileName: "Burgers Don Pepe" });
      assert.deepEqual(geocodeCalls, ["Calle 5 # 38-10", "Calle 10 # 5-20"], "recogida y entrega, una vez cada una");
      await c.press(order.CONFIRM_BUTTON_ID);
      const [created] = await db.select().from(schema.restaurants);
      assert.equal(created.name, "Burgers Don Pepe");
      assert.equal(created.phone, PHONE);
      assert.equal(created.knownPickupAddress, "Calle 5 # 38-10");
      const [trip] = await allTrips();
      assert.equal(trip.restaurantId, created.id);
      assert.ok(outbox.some((m) => /Guardé tu dirección de recogida/.test(m.text)));
    });

    it("un audio o un sticker: se le dice que no se escuchan audios ni se abren archivos, sin tocar el pedido", async () => {
      await registered();
      const c = chat();
      await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
      const before = await c.draft();
      await c.raw((head) => ({ ...head, kind: "unsupported", type: "audio" }));
      assert.match(c.reply, /no puedo escuchar audios ni abrir archivos/);
      assert.deepEqual(await c.draft(), before);
      await assertNotEscalated(c);
    });
  });

  describe("el tiempo antes de confirmar (#160)", () => {
    it("moto libre a 4 min: «máximo 10 minutos» con el resumen, y la confirmación no lo repite", async () => {
      await registered();
      simulated = { arrivalMin: 4, free: true };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /estaría ahí a más tardar a las \d{2}:\d{2} \(máximo 10 minutos\)/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.deepEqual((await c.draft())?.tiempoMostrado, { kind: "ok", minutes: 10, food: false });
      const shownHour = /a las (\d{2}:\d{2})/.exec(c.reply)?.[1];
      const shownAt = (await c.draft())?.horaMostrada;
      assert.ok(shownHour && shownAt, "el resumen dice la hora y queda guardada en el borrador");

      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
      assert.match(c.reply, /servicio confirmado/);
      // El mismo tiempo que se dijo, ya en firme, con la dirección y cómo preguntar en qué va (15/12).
      assert.match(c.reply, /📍 Calle 10 # 5-20/);
      assert.match(c.reply, /El domiciliario estará ahí a más tardar a las \d{2}:\d{2} \(máximo 10 minutos\)\./);
      // La misma hora que se le dijo antes de confirmar, no una corrida por lo que tardó en tocar el botón.
      assert.ok(c.reply.includes(`a las ${shownHour} `), `la confirmación repite la hora ${shownHour}: ${c.reply}`);
      assert.match(c.reply, /Para saber cómo va, escríbeme «¿cómo va el [A-Z]-\d{2}\?»/);
      assert.doesNotMatch(c.reply, /Te aviso quién va/);
      // Queda la promesa en el viaje (#161): el engine no deja que un pedido nuevo la pase.
      const [trip] = await allTrips();
      assert.equal(trip.promisedPickupMin, 10);
      assert.equal(trip.promisedPickupAt?.getTime(), new Date(shownAt!).getTime());
      // Y lo que calculó el engine al confirmar, para compararlo con la llegada real (#163).
      assert.equal(trip.estimatedPickupMin, 4);
    });

    it("«¿por qué tanto?» ante el tiempo mostrado: se le explica y el pedido sigue igual, sin reclamo ni escalar", async () => {
      await registered();
      simulated = { arrivalMin: 27, free: false };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      const before = await c.draft();
      for (const objection of ["¿por qué tanto?", "uy es mucho", "se demora mucho eso"]) {
        await c.say(objection, understood([], { query: objection.includes("demora") ? "estado" : undefined }));
        assert.match(c.reply, /alta demanda/, objection);
        assert.match(c.reply, /El sistema calcula el tiempo/);
        assert.match(c.reply, /llegaría a las \d{2}:\d{2}/);
        assert.match(c.reply, /no confirmes: hacemos lo que está en nuestras manos/);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], "el botón sigue ahí");
      }
      // El extractor suele repetir el pedido que ya estaba en el borrador: no es un dato nuevo.
      await c.say("¿por qué tanto?", understood([complete({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /no confirmes: hacemos lo que está en nuestras manos/);
      assert.deepEqual((await c.draft())?.tiempoMostrado, before?.tiempoMostrado, "no cambia lo mostrado");
      assert.equal((await allTrips()).length, 0, "no se pidió nada");
      await assertNotEscalated(c);
      // Y si después confirma, se pide con la misma hora.
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });

    it("moto a 9 min: «10 - 15 minutos»", async () => {
      await registered();
      simulated = { arrivalMin: 9, free: true };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /estaría ahí a más tardar a las \d{2}:\d{2} \(10 - 15 minutos\)/);
    });

    it("flota ocupada con la mejor a 27 min: «unos 30 minutos» y que hay mucha demanda, antes de confirmar", async () => {
      await registered();
      simulated = { arrivalMin: 27, free: false };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /llegaría a las \d{2}:\d{2}, en unos 30 minutos, porque tenemos alta demanda\. Si no te sirve, no confirmes/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal((await allTrips()).length, 0);
    });

    it("la comida tarda más que la moto: para cuando esté lista", async () => {
      await registered();
      simulated = { arrivalMin: 6, free: true };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 25 })]));
      assert.match(c.reply, /para cuando la comida esté lista \(en 25 min\)/);
    });

    it("con la mejor a 52 min no se recibe: sin botón ni minutos, y queda para la central", async () => {
      const restaurant = await registered();
      simulated = { arrivalMin: 52, free: false };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /mucha demanda/);
      assert.match(c.reply, /Apenas se libere uno te escribo por aquí/);
      assert.doesNotMatch(c.reply, /\d+ minutos/, "sin los 40 ni el «vuelve en X»");
      assert.deepEqual(c.replyButtons, []);
      const draft = await c.draft();
      assert.equal(draft?.resumenMostrado, null, "sin resumen: confirmar no vale");
      assert.ok(draft?.entregas.length, "el borrador se queda para cotizar otra vez");
      const rejections = await db.select().from(schema.demandRejections);
      assert.equal(rejections.length, 1);
      assert.equal(rejections[0].restaurantId, restaurant.id);
      assert.equal(rejections[0].retryMin, 15);

      // Confirmar sin resumen no crea nada: se vuelve a cotizar, y ya hay moto.
      simulated = { arrivalMin: 12, free: false };
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 0);
      assert.match(c.reply, /10 - 15 minutos/);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });

    it("si el tiempo empeora entre la cotización y el «sí», se le muestra el nuevo y confirma otra vez", async () => {
      await registered();
      simulated = { arrivalMin: 9, free: true };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /10 - 15 minutos/);

      simulated = { arrivalMin: 27, free: false };
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 0, "todavía no se crea");
      assert.match(c.reply, /El tiempo cambió mientras confirmabas/);
      assert.match(c.reply, /unos 30 minutos/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);

      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });

    it("si el tiempo mejora o queda igual, confirma de una", async () => {
      await registered();
      simulated = { arrivalMin: 27, free: false };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      simulated = { arrivalMin: 9, free: true };
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });

    it("al confirmar ya no llega en 40: no se recibe", async () => {
      await registered();
      simulated = { arrivalMin: 30, free: false };
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      simulated = { arrivalMin: 45, free: false };
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 0);
      assert.match(c.reply, /no tenemos domiciliarios suficientes/);
    });

    describe("cuando se libera una moto, se le ofrece el pedido que no se recibió", () => {
      /** Un minuto después del rechazo: las pruebas corren con la hora fija de sus mensajes. */
      async function afterRejection(c: ReturnType<typeof chat>) {
        const at = (await c.draft())?.rechazoDemanda;
        assert.ok(at, "quedó marcado como no recibido");
        return new Date(Date.parse(at) + 60_000);
      }

      it("apenas alcanza una moto, le llega el resumen con el botón, y al confirmar se crea", async () => {
        await registered();
        simulated = { arrivalMin: 52, free: false };
        const c = chat();
        await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
        const soon = await afterRejection(c);
        assert.deepEqual(await order.offerFreedCapacity(soon), [], "todavía no alcanza");

        simulated = { arrivalMin: 12, free: false };
        const [conversation] = await db.select().from(schema.conversations);
        assert.deepEqual(await order.offerFreedCapacity(soon), [conversation.id]);
        assert.match(c.reply, /^✅ Ya tenemos domiciliario disponible para tu pedido/);
        assert.match(c.reply, /10 - 15 minutos/);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
        assert.deepEqual(await order.offerFreedCapacity(soon), [], "una sola vez");

        await c.press(order.CONFIRM_BUTTON_ID);
        assert.equal((await allTrips()).length, 1);
      });

      it("uno por vuelta, del más viejo al más nuevo", async () => {
        await registered();
        await registered({ name: "La Brasa", phone: "573009998877" });
        simulated = { arrivalMin: 52, free: false };
        const first = chat();
        await first.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
        const second = chat("573009998877");
        await second.say("pedido", understood([complete({ listoEnMinutos: 0 })]));

        simulated = { arrivalMin: 12, free: false };
        const soon = await afterRejection(second);
        assert.deepEqual(await order.offerFreedCapacity(soon), [(await first.conversation()).id]);
        assert.deepEqual(await order.offerFreedCapacity(soon), [(await second.conversation()).id]);
      });

      it("si vuelve a escribir, se cotiza como siempre y ya no se le ofrece aparte", async () => {
        await registered();
        simulated = { arrivalMin: 52, free: false };
        const c = chat();
        await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
        simulated = { arrivalMin: 12, free: false };
        const soon = await afterRejection(c);
        await c.press(order.CONFIRM_BUTTON_ID);
        assert.match(c.reply, /10 - 15 minutos/);
        assert.deepEqual(await order.offerFreedCapacity(soon), []);
      });

      it("pasada la espera sin moto, se le dice una vez que escriba si todavía lo necesita", async () => {
        await registered();
        simulated = { arrivalMin: 52, free: false };
        const c = chat();
        await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
        const later = new Date(Date.parse((await c.draft())!.rechazoDemanda!) + order.FREED_OFFER_WINDOW_MS + 60_000);
        assert.equal((await order.offerFreedCapacity(later)).length, 1);
        assert.match(c.reply, /^Seguimos sin domiciliarios disponibles para tu pedido a .+ Si todavía lo necesitas, escríbeme de nuevo/);
        assert.deepEqual(await order.offerFreedCapacity(later), [], "una sola vez");
      });
    });

    it("sin poder calcularlo, se recibe como siempre y el tiempo va al confirmar", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ listoEnMinutos: 0 })]));
      assert.doesNotMatch(c.reply, /estaría ahí/);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
      assert.equal((await allTrips())[0].promisedPickupAt, null, "sin tiempo dicho no hay promesa");
      assert.match(c.reply, /El domiciliario estará ahí en/);
    });
  });

  describe("solo cotizar y pasar después a pedido (soloPrecio)", () => {
    it("preguntar el precio responde sin botón ni datos, y no crea viaje", async () => {
      await registered();
      const c = chat();
      await c.say("¿Qué vale el domicilio a la Clínica Farallones?", understood([delivery({ direccionEntrega: "Clínica Farallones" })], { intent: "cotizar" }));
      assert.match(c.reply, /el domicilio vale \$ ?5\.000/);
      assert.equal(c.replyButtons.length, 0);
      assert.equal((await c.draft())?.soloPrecio, true);
      assert.equal((await allTrips()).length, 0);
    });

    it("después pide el servicio con los datos: es el mismo pedido, un solo viaje", async () => {
      await registered();
      const c = chat();
      await c.say("¿cuánto a Farallones?", understood([delivery({ direccionEntrega: "Clínica Farallones" })], { intent: "cotizar" }));
      await c.say("dale, a nombre de Marta, 3001234567, en 10", understood([complete({ direccionEntrega: "Clínica Farallones" })], { intent: "pedir" }));
      assert.equal((await c.draft())?.soloPrecio, false);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1, "preguntar el precio y luego pedir no duplica el viaje");
    });

    it("otra dirección después de solo cotizar es otra cotización, no un segundo domicilio", async () => {
      await registered();
      const c = chat();
      await c.say("¿cuánto a Farallones?", understood([delivery({ direccionEntrega: "Clínica Farallones" })], { intent: "cotizar" }));
      await c.say("¿y a Pance?", understood([delivery({ direccionEntrega: "Pance" })], { intent: "cotizar" }));
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1);
      assert.equal(draft?.entregas[0].direccionEntrega, "Pance");
    });

    it("el ticket de otro cliente después de cotizar, con «Listo»: es otro pedido aunque el modelo lo lea como confirmar (Delicias, 10/12)", async () => {
      await registered();
      const c = chat();
      await c.say("Cra 83b 2#48a-12 Caney casa\n\nQue vale?", understood([delivery({ direccionEntrega: "Cra 83B # 2-48A-12, Caney" })], { intent: "cotizar" }));
      // El modelo repite la cotizada (sin datos nuevos) y suma la del ticket.
      await c.photo(
        "Listo",
        understood([delivery({ direccionEntrega: "Cra 83B # 2-48A-12, Caney" }), complete({ direccionEntrega: "Cra 69 # 13E-15, La Hacienda", listoEnMinutos: 0 })], { intent: "pedir", confirms: true }),
      );
      const draft = await c.draft();
      assert.deepEqual(draft?.entregas.map((d) => d.direccionEntrega), ["Cra 69 # 13E-15, La Hacienda"]);
      assert.doesNotMatch(c.reply, /2 domicilios/);
      assert.equal((await allTrips()).length, 0, "lo nuevo se muestra antes de pedir la moto");
    });

    it("los datos de otro cliente después de cotizar: la cotización no queda pegada aunque el modelo la repita (Succulentas, 10/12)", async () => {
      await registered();
      const c = chat();
      await c.say("Cra 101 #13-58\nque vale?", understood([delivery({ direccionEntrega: "Cra 101 # 13-58" })], { intent: "cotizar" }));
      await c.say(
        "Calle 33 # 94-100 Apt 216-4 Nova club\n315 2708334\nGiovanny Castillo\nesta pago\nen 10",
        understood([delivery({ direccionEntrega: "Cra 101 #13-58" }), complete({ direccionEntrega: "Calle 33 # 94-100, Nova club", nombreCliente: "Giovanny Castillo", telefonoCliente: "3152708334" })], { intent: "pedir", confirms: true }),
      );
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), ["Calle 33 # 94-100, Nova club"]);
      assert.doesNotMatch(c.reply, /2 domicilios/);
    });

    it("«dale» con los datos de la dirección cotizada sigue siendo ese pedido", async () => {
      await registered();
      const c = chat();
      await c.say("¿cuánto a Farallones?", understood([delivery({ direccionEntrega: "Clínica Farallones" })], { intent: "cotizar" }));
      await c.say("dale, Marta 3001234567 en 10", understood([complete({ direccionEntrega: "Clínica Farallones" })], { intent: "pedir", confirms: true }));
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), ["Clínica Farallones"]);
    });

    it("preguntar si llegan a un barrio (cobertura) también es solo cotizar", async () => {
      await registered();
      const c = chat();
      await c.say("¿llegan a Pance?", understood([delivery({ direccionEntrega: "Pance" })], { query: "cobertura" }));
      assert.equal(c.replyButtons.length, 0);
      assert.equal((await c.draft())?.soloPrecio, true);
    });

    it("tras un «gracias» neutro, el bot se queda callado", async () => {
      await registered();
      const c = chat();
      await c.say("¿cuánto a Farallones?", understood([delivery({ direccionEntrega: "Clínica Farallones" })], { intent: "cotizar" }));
      const before = outbox.length;
      await c.say("gracias", understood([]));
      assert.equal(outbox.length, before);
    });
  });

  describe("cambios a un pedido ya creado (trip-updates.ts)", () => {
    it("«ya está listo» citando el pedido: marca listo, avisa al restaurante y no abre otro viaje", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]), { replyTo: trip.sourceWaMessageId });
      assert.match(c.reply, new RegExp(`Anotado ✅ ${trip.code}: la comida ya está lista`));
      const [after] = await allTrips();
      assert.ok(after.readyAt && after.readyAt.getTime() <= Date.now() + 1_000);
      assert.equal((await allTrips()).length, 1);
    });

    it("«se demora 5 más» sin citar, con un solo pedido abierto: es ese", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      const at = new Date(OPEN_AT + 600_000);
      await c.say("se demora 5 más", understood([delivery({ listoEnMinutos: 5 })]), { at });
      assert.match(c.reply, /la comida está lista en 5 min/);
      const [after] = await allTrips();
      assert.equal(after.id, trip.id);
      assert.equal(after.readyAt?.getTime(), at.getTime() + 5 * 60_000, "el tiempo se cuenta desde el mensaje");
    });

    it("torre y apartamento llegan después: se agregan a la dirección del viaje", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      await c.say("es torre 2 apto 301", understood([delivery({ detalleDireccion: "Torre 2 apto 301" })]));
      const [after] = await allTrips();
      assert.equal(after.deliveryAddress, "Calle 10 # 5-20 · Torre 2 apto 301");
      assert.match(c.reply, /la entrega es en Torre 2 apto 301/);
    });

    it("valor a cobrar y método de pago: se guardan y el efectivo marca el regreso de plata", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      await c.say("cobra 50 mil en efectivo", understood([delivery({ valorACobrar: 50_000, metodoPago: "efectivo" })]));
      const [after] = await allTrips();
      assert.equal(after.valueToCollect, 50_000);
      assert.equal(after.paymentMethod, "efectivo");
      assert.equal(after.requiresCashReturn, true);
      assert.match(c.reply, /se cobra en efectivo/);
      assert.match(c.reply, /valor a cobrar \$ ?50\.000/);
    });

    it("datáfono: se le dice al domiciliario que pida el datáfono, sin regreso de efectivo", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      await c.say("paga con tarjeta", understood([delivery({ metodoPago: "datafono" })]));
      const [after] = await allTrips();
      assert.equal(after.paymentMethod, "datafono");
      assert.equal(after.requiresCashReturn, false);
      assert.match(c.reply, /pide el datáfono/);
    });

    it("una nota nueva se suma a las que ya tenía el viaje", async () => {
      await registered();
      const c = chat();
      await placeOrder(c, { notas: "2 hamburguesas" });
      await c.say("llevar salsas", understood([delivery({ notas: "llevar salsas" })]));
      const [after] = await allTrips();
      assert.equal(after.notes, "2 hamburguesas · llevar salsas");
    });

    it("lo nombra por su código en el texto y no hace falta citar", async () => {
      await registered();
      const c = chat();
      const first = await placeOrder(c, { direccionEntrega: "Calle 10 # 5-20" });
      await placeOrder(c, { direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis" });
      await c.say(`el ${first.code} ya está listo`, understood([delivery({ listoEnMinutos: 0 })]));
      assert.match(c.reply, new RegExp(`Anotado ✅ ${first.code}`));
      const trips = await allTrips();
      assert.ok(trips.find((t) => t.id === first.id)?.readyAt, "cambió el que nombró");
    });

    it("con varios abiertos y sin citar: pregunta con botones, guarda el cambio y lo aplica al que elija", async () => {
      await registered();
      const c = chat();
      const first = await placeOrder(c, { direccionEntrega: "Calle 10 # 5-20" });
      const second = await placeOrder(c, { direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis" });
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /¿De cuál pedido hablas\?/);
      assert.deepEqual(c.replyButtons.map((b) => b.id).sort(), [`pedido:${first.id}`, `pedido:${second.id}`].sort());
      assert.ok((await c.draft())?.actualizacionPendiente, "el cambio queda esperando");

      const readyBefore = Object.fromEntries((await allTrips()).map((t) => [t.id, t.readyAt?.getTime()]));
      await c.press(`pedido:${second.id}`);
      const trips = await allTrips();
      assert.notEqual(trips.find((t) => t.id === second.id)?.readyAt?.getTime(), readyBefore[second.id], "se aplicó al elegido");
      assert.equal(trips.find((t) => t.id === first.id)?.readyAt?.getTime(), readyBefore[first.id], "y no al otro");
      assert.equal((await c.draft())?.actualizacionPendiente, null, "el cambio pendiente se limpia");
    });

    it("con más de 3 abiertos no hay botones: pide citar el mensaje del pedido", async () => {
      await registered();
      const c = chat();
      for (const n of [1, 2, 3, 4]) await placeOrder(c, { direccionEntrega: `Calle ${n} # 5-20`, nombreCliente: `Cliente ${n}` });
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /citando el mensaje del pedido/);
      assert.equal(c.replyButtons.length, 0);
    });

    it("citar el pedido gana sobre preguntar, aunque haya varios abiertos", async () => {
      await registered();
      const c = chat();
      const first = await placeOrder(c, { direccionEntrega: "Calle 10 # 5-20" });
      await placeOrder(c, { direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis" });
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]), { replyTo: first.sourceWaMessageId });
      assert.match(c.reply, new RegExp(`Anotado ✅ ${first.code}`));
      assert.ok(!/¿De cuál pedido/.test(c.reply));
    });

    it("tocar un botón de pedido sin cambio pendiente: lo dice y no cambia nada", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      await c.press(`pedido:${trip.id}`);
      assert.match(c.reply, /No tengo ningún cambio pendiente/);
      assert.equal((await allTrips())[0].readyAt?.getTime(), trip.readyAt?.getTime());
    });

    it("un botón de un pedido de otra conversación no se aplica", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      const stranger = await createTrip({ conversationId: (await createConversation()).id });
      await c.press(`pedido:${stranger.id}`);
      assert.match(c.reply, /No tengo ningún cambio pendiente/);
      assert.equal((await db.select().from(schema.trips).where(eq(schema.trips.id, stranger.id)))[0].readyAt, null);
    });

    it("sobre un pedido ya entregado: se le dice que ya estaba entregado", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]), { replyTo: trip.sourceWaMessageId });
      assert.match(c.reply, /ya estaba entregado/);
    });

    it("«ya está listo» sin ningún pedido abierto sigue como un pedido nuevo (pide la dirección)", async () => {
      await registered();
      const c = chat();
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]));
      assert.equal((await allTrips()).length, 0);
      assert.match(c.reply, /¿A qué dirección|Envíame la dirección/, "no hay a qué pedido aplicarlo: pide la dirección");
    });
  });

  describe("cita un pedido suyo que no se creó (15/12)", () => {
    const ANA = { direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Ana Gil", telefonoCliente: "3001234567", listoEnMinutos: 10 };
    const LUIS = { direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis Paz", telefonoCliente: "3007654321", listoEnMinutos: null };

    /** Como el webhook: el mensaje del restaurante queda en el hilo, con su wamid. */
    async function stored(c: ReturnType<typeof chat>, sent: { message: { waMessageId: string } }, text: string) {
      const row = await c.conversation();
      await db.insert(schema.messages).values({ conversationId: row.id, role: "restaurant", text, waMessageId: sent.message.waMessageId });
    }

    /** Dos pedidos, se queda con el primero (dice cuál deja por fuera) y lo confirma. */
    async function keepsFirst(c: ReturnType<typeof chat>) {
      await c.say("Ana Gil / 3001234567 / Calle 10 # 5-20 / en 10", understood([delivery(ANA)]));
      const second = await c.say("Luis Paz / 3007654321 / Carrera 8 # 9-10", understood([delivery(ANA), delivery(LUIS)]));
      await stored(c, second, "Luis Paz / 3007654321 / Carrera 8 # 9-10");
      const keep = await c.say("Solo el de la Calle 10 por el momento", understood([delivery(ANA)], { quitar: [2] }));
      assert.ok(
        texts(keep.sent).some((t) => /dejo por fuera el domicilio a .* cita ese mensaje y escríbeme \*confirmado\*/.test(t)),
        JSON.stringify(texts(keep.sent)),
      );
      await c.press(order.CONFIRM_BUTTON_ID);
      const trips = await allTrips();
      assert.equal(trips.length, 1);
      return { first: trips[0], second };
    }

    it("«Confirmado este también» citando el pedido que dejó por fuera lo retoma, sin tocar el que ya va", async () => {
      await registered();
      const c = chat();
      const { first, second } = await keepsFirst(c);
      // Con el mensaje citado, el modelo lee ese pedido junto con lo que dice ahora (una sola lectura).
      modelQueue.push(understood([delivery(LUIS)], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "Confirmado este también" }), { replyTo: second.message.waMessageId });
      assert.match(modelCalls[modelCalls.length - 1].text, /^Luis Paz \/ 3007654321 \/ Carrera 8 # 9-10\nConfirmado este también$/);
      assert.equal((await allTrips()).length, 1, "todavía no se crea: falta el tiempo y confirmar");
      assert.match(c.reply, /¿En cuánto tiempo está listo/);
      const [still] = await allTrips();
      assert.equal(still.readyAt?.getTime(), first.readyAt?.getTime(), "el pedido que ya iba no cambia");
      await c.say("Pueden en 15?", understood([delivery({ ...LUIS, listoEnMinutos: 15 })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      const trips = await allTrips();
      assert.equal(trips.length, 2);
      assert.match(trips[1].deliveryAddress, /Carrera 8 # 9-10/);
      await assertNotEscalated(c);
    });

    it("si ya cotizó otro pedido, retoma el que señala: lo arma desde su mensaje y pide lo que falta, nombrando la dirección (16/12)", async () => {
      await registered();
      const c = chat();
      const { second } = await keepsFirst(c);
      await c.say("Calle 20 # 30-40", understood([delivery({ direccionEntrega: "Calle 20 # 30-40" })]));
      modelQueue.push(understood([delivery(LUIS)], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "Confirmado este también" }), { replyTo: second.message.waMessageId });
      assert.match(c.reply, /^Retomé el pedido a Carrera 8 # 9-10 ✅/);
      assert.match(c.reply, /¿en cuánto tiempo está listo/i);
      assert.ok(!/Calle 20/.test(c.reply), "no mezcla la otra cotización");
      const draft = await c.draft();
      assert.deepEqual(draft?.entregas.map((d) => d.direccionEntrega), ["Carrera 8 # 9-10"], "la cotización anterior se suelta: no se guarda");
      assert.equal(draft?.entregas[0].mensajeOrigen, second.message.waMessageId, "queda ligado a su mensaje, para citarlo después");
      await assertNotEscalated(c);
      assert.equal((await allTrips()).length, 1);
    });

    it("cotiza A sin datos, cotiza B, cita el precio de A y da el tiempo: se lo da a A, no a B (16/12)", async () => {
      await registered();
      const c = chat();
      const a = await c.say("Cuánto a Calle 10 # 5-20", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { intent: "cotizar" }));
      await stored(c, a, "Cuánto a Calle 10 # 5-20");
      await c.say("Calle 20 # 30-40", understood([delivery({ direccionEntrega: "Calle 20 # 30-40" })]));
      modelQueue.push(understood([delivery({ direccionEntrega: "Calle 10 # 5-20", listoEnMinutos: 10 })], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "en 10" }), { replyTo: a.message.waMessageId });
      assert.match(c.reply, /^Retomé el pedido a Calle 10 # 5-20 ✅/);
      assert.match(c.reply, /teléfono del cliente/);
      assert.ok(!/en cuánto tiempo está listo/.test(c.reply), "el tiempo ya lo dio");
      const draft = await c.draft();
      assert.deepEqual(draft?.entregas.map((d) => [d.direccionEntrega, d.listoEnMinutos]), [["Calle 10 # 5-20", 10]]);
      await assertNotEscalated(c);
      assert.equal((await allTrips()).length, 0);
    });

    it("«ese ya no» citándolo: no hay nada que soltar", async () => {
      await registered();
      const c = chat();
      const { second } = await keepsFirst(c);
      await c.say("ese ya no", understood([]), { replyTo: second.message.waMessageId });
      assert.equal(c.reply, "Listo 👍 Cuando necesites un domi, aquí estoy.");
      await assertNotEscalated(c);
    });

    it("citar un mensaje que no es un pedido sigue como siempre", async () => {
      await registered();
      const c = chat();
      const hello = await c.say("hola", understood([]));
      await stored(c, hello, "hola");
      const sent = await c.say("Calle 10 # 5-20", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]), { replyTo: hello.message.waMessageId });
      await assertNotEscalated(c);
      assert.ok(!texts(sent.sent).includes(CANT_DO_MESSAGE));
      assert.equal((await allTrips()).length, 0);
    });

    /** Pedido sin tiempo, cotizado por el bot citando ese mensaje; luego la central interviene y el borrador se borra. */
    async function quotedThenCleared(c: ReturnType<typeof chat>) {
      const sent = await c.say("Luis Paz / 3007654321 / Carrera 8 # 9-10", understood([delivery(LUIS)]));
      await stored(c, sent, "Luis Paz / 3007654321 / Carrera 8 # 9-10");
      assert.match(c.reply, /¿En cuánto tiempo está listo/);
      const row = await c.conversation();
      await db.insert(schema.messages).values({ conversationId: row.id, role: "bot", text: c.reply, waMessageId: "wamid.bot.cotizacion", replyToWaMessageId: sent.message.waMessageId });
      await db.update(schema.conversations).set({ draft: null }).where(eq(schema.conversations.id, row.id));
      return sent;
    }

    it("«Ya está» citando la cotización después de que la central borró el borrador retoma ese pedido (16/12)", async () => {
      await registered();
      const c = chat();
      await quotedThenCleared(c);
      modelQueue.push(understood([delivery(LUIS)], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "Ya esta" }), { replyTo: "wamid.bot.cotizacion" });
      assert.match(c.reply, /confírmame los datos/i);
      assert.match(c.reply, /Carrera 8 # 9-10/);
      await assertNotEscalated(c);
    });

    it("reenviar el pedido completo citando el que no se creó, sin borrador, es un pedido nuevo (16/12)", async () => {
      await registered();
      const c = chat();
      const sent = await quotedThenCleared(c);
      await c.say("Luis Paz / 3007654321 / Carrera 8 # 9-10", understood([delivery(LUIS)]), { replyTo: sent.message.waMessageId });
      assert.notEqual(c.reply, CANT_DO_MESSAGE);
      assert.match(c.reply, /¿En cuánto tiempo está listo/);
      await assertNotEscalated(c);
    });

    it("citar otro mensaje de un pedido ya creado (no el que lo creó) es ese pedido, no uno nuevo", async () => {
      await registered();
      const c = chat();
      const phone = await c.say("Ana Gil 3001234567", understood([delivery({ nombreCliente: "Ana Gil", telefonoCliente: "3001234567" })]));
      await stored(c, phone, "Ana Gil 3001234567");
      await c.say("Calle 10 # 5-20 en 10", understood([delivery(ANA)]));
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
      await c.say("ya está listo", understood([delivery({ listoEnMinutos: 0 })]), { replyTo: phone.message.waMessageId });
      assert.equal((await allTrips()).length, 1);
      assert.match(c.reply, /Anotado ✅ .*: la comida ya está lista/);
    });

    it("«en 15» a un pedido que la moto ya recogió: no le cambia la hora, lo ve la central", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      const courier = await createCourier({ name: "Jhon", status: "available" });
      assert.ok(await assignTripTo(trip.id, courier.id));
      await db.update(schema.assignments).set({ pickedUpAt: new Date() }).where(eq(schema.assignments.tripId, trip.id));
      const before = (await allTrips())[0].readyAt?.getTime();
      await c.say("Pueden en 15?", understood([delivery({ listoEnMinutos: 15 })]));
      assert.equal((await allTrips())[0].readyAt?.getTime(), before);
      await assertEscalated(c, /cambiar la hora de lista del .*que el domiciliario ya recogió/, "cleared");
      assert.equal(c.reply, CANT_DO_MESSAGE);
    });
  });

  describe("señalar un pedido de arriba: cotizar solo cotiza y el bot retoma el que señalan (22/12)", () => {
    const A = { direccionEntrega: "Carrera 99A # 45-200", nombreCliente: "Cristhian", telefonoCliente: "3229004873" };
    const B = { direccionEntrega: "Calle 60 # 98D-45", nombreCliente: "Paola", telefonoCliente: "3021043619" };
    const textA = "Cristhian / 3229004873 / Carrera 99A #45-200 / Torta negra";
    const textB = "Paola / 3021043619 / Calle 60 98D 45 / Torre 8";

    /** Como el webhook: el mensaje del restaurante queda en el hilo, con su wamid. */
    async function ask(c: ReturnType<typeof chat>, text: string, outcome: Outcome, extra: Extra = {}) {
      const sent = await c.say(text, outcome, extra);
      const row = await c.conversation();
      await db.insert(schema.messages).values({ conversationId: row.id, role: "restaurant", text, waMessageId: sent.message.waMessageId });
      return sent;
    }
    /** El wamid del último mensaje del bot (lo que el restaurante señala al tocar un botón o citar un precio). */
    async function lastBotId(c: ReturnType<typeof chat>) {
      const row = await c.conversation();
      const bots = (await db.select().from(schema.messages).where(eq(schema.messages.conversationId, row.id))).filter((m) => m.role === "bot" && m.waMessageId);
      return bots[bots.length - 1].waMessageId!;
    }
    const cite = (id: string) => ({ replyTo: id });

    it("cotiza A con todos los datos menos el tiempo, cotiza B: no se juntan, y señalando A con el tiempo se arma A (Tortas del Gordo, 21/12)", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, textA, understood([delivery(A)]));
      assert.match(c.reply, /¿En cuánto tiempo está listo/);
      await ask(c, textB, understood([delivery(A), delivery(B)]));
      assert.doesNotMatch(c.reply, /Serían 2 domicilios/, "cotizar B no suma a A");
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), [B.direccionEntrega]);
      assert.ok(!outbox.some((m) => /quedó solo cotizado/.test(m.text)), "no se le dice nada de A: solo cotizó");

      modelQueue.push(understood([delivery({ ...A, listoEnMinutos: 10 })], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "Por ahora solo este, en 10 minutos" }), cite(a.message.waMessageId));
      assert.equal(modelCalls[modelCalls.length - 1].text, `${textA}\nPor ahora solo este, en 10 minutos`, "el modelo lee el mensaje de A junto con lo que dice ahora");
      assert.match(c.reply, /^Retomé el pedido a Carrera 99A # 45-200 ✅/);
      assert.match(c.reply, /confírmame los datos/i);
      assert.equal(c.replyButtons[0]?.id, order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 0, "falta que confirme");

      await c.press(order.CONFIRM_BUTTON_ID, cite(await lastBotId(c)));
      const trips = await allTrips();
      assert.equal(trips.length, 1);
      assert.match(trips[0].deliveryAddress, /Carrera 99A # 45-200/);
      assert.equal(trips[0].sourceWaMessageId, a.message.waMessageId, "el viaje queda ligado al mensaje de A");
      await assertNotEscalated(c);
    });

    it("señala A y le falta un dato: lo pide nombrando la dirección, sin volver a cotizar (le dice cuál retomó)", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, "Carrera 99A #45-200 / Cristhian", understood([delivery({ direccionEntrega: A.direccionEntrega, nombreCliente: "Cristhian" })]));
      await ask(c, textB, understood([delivery(B)]));
      modelQueue.push(understood([delivery({ direccionEntrega: A.direccionEntrega, nombreCliente: "Cristhian", listoEnMinutos: 15 })], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "este en 15" }), cite(a.message.waMessageId));
      assert.match(c.reply, /^Retomé el pedido a Carrera 99A # 45-200 ✅/);
      assert.match(c.reply, /teléfono del cliente/);
      assert.doesNotMatch(c.reply, /Serían \$|vale \$/, "no repite el precio mientras falten datos");
      await assertNotEscalated(c);
    });

    it("A y B en el mismo mensaje sí van juntos", async () => {
      await registered();
      const c = chat();
      await c.say(`${textA}\n${textB}`, understood([delivery(A), delivery(B)]));
      assert.match(c.reply, /Serían 2 domicilios/);
      assert.equal((await c.draft())?.entregas.length, 2);
    });

    it("«y otro a…» sí suma otro domicilio al que cotizó", async () => {
      await registered();
      const c = chat();
      await ask(c, textA, understood([delivery(A)]));
      await ask(c, `y otro: ${textB}`, understood([delivery(A), delivery(B)]));
      assert.match(c.reply, /Serían 2 domicilios/);
      assert.equal((await c.draft())?.entregas.length, 2);
    });

    it("con el resumen y el tiempo a la vista, un segundo pedido completo sí se junta (como siempre)", async () => {
      await registered();
      const c = chat();
      await ask(c, `${textA} / en 10`, understood([delivery({ ...A, listoEnMinutos: 10 })]));
      assert.match(c.reply, /confírmame los datos/i);
      await ask(c, `${textB} / en 10`, understood([delivery({ ...A, listoEnMinutos: 10 }), delivery({ ...B, listoEnMinutos: 10 })]));
      assert.match(c.reply, /Serían 2 domicilios/);
      assert.equal(c.replyButtons[0]?.title, "Confirmar los 2");
    });

    it("señalar su propio mensaje del pedido que arma: sigue ese pedido, no se rinde ni escala (Súper Droguería, 20/12)", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, "Carrera 97 a #42-61 valle de Lili", understood([delivery({ direccionEntrega: "Carrera 97A # 42-61" })]));
      await ask(c, "312 3961645 Laura", understood([delivery({ direccionEntrega: "Carrera 97A # 42-61", telefonoCliente: "3123961645", nombreCliente: "Laura" })]));
      modelQueue.push(understood([delivery({ direccionEntrega: "Carrera 97A # 42-61", telefonoCliente: "3123961645", nombreCliente: "Laura", listoEnMinutos: 0 })]));
      await c.raw((head) => ({ ...head, kind: "text", text: "ESTA" }), cite(a.message.waMessageId));
      await assertNotEscalated(c);
      assert.match(c.reply, /confírmame los datos/i);
      assert.equal(modelCalls[modelCalls.length - 1].text, "ESTA", "es el pedido que arma: el modelo lee solo lo que dijo");
    });

    it("«ese ya no» señalando uno que no está abierto: no hay nada que soltar y lo que arma se queda", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, textA, understood([delivery(A)]));
      await ask(c, textB, understood([delivery(B)]));
      await c.say("este no", understood([]), cite(a.message.waMessageId));
      assert.equal(c.reply, "Listo 👍 Cuando necesites un domi, aquí estoy.");
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), [B.direccionEntrega]);
    });

    it("señala uno y manda además una dirección nueva: es un pedido nuevo, no se retoma el señalado", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, textA, understood([delivery(A)]));
      await ask(c, textB, understood([delivery(B)]));
      await c.say("Marta / 3001112222 / Calle 10 # 5-20", understood([delivery({ direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Marta", telefonoCliente: "3001112222" })]), cite(a.message.waMessageId));
      assert.equal(modelCalls[modelCalls.length - 1].text, "Marta / 3001112222 / Calle 10 # 5-20");
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), ["Calle 10 # 5-20"]);
    });

    it("señala un mensaje que no es un pedido y no hay nada que retomar: sigue como siempre", async () => {
      await registered();
      const c = chat();
      // El saludo no llega al modelo: no se prepara respuesta para él.
      const hello = await c.raw((head) => ({ ...head, kind: "text", text: "hola buenas" }));
      await db.insert(schema.messages).values({ conversationId: (await c.conversation()).id, role: "restaurant", text: "hola buenas", waMessageId: hello.message.waMessageId });
      await ask(c, textB, understood([delivery(B)]));
      await c.say("en 10", understood([delivery({ direccionEntrega: B.direccionEntrega, listoEnMinutos: 10 })]), cite(hello.message.waMessageId));
      assert.equal((await c.draft())?.entregas[0].listoEnMinutos, 10, "se lo da a lo que arma, como siempre");
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), [B.direccionEntrega]);
    });

    it("lo que señala ya no trae datos de un pedido (el modelo no encuentra dirección): se le dice y lo que arma queda igual, sin escalar", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, textA, understood([delivery(A)]));
      await ask(c, textB, understood([delivery(B)]));
      modelQueue.push(understood([]));
      await c.raw((head) => ({ ...head, kind: "text", text: "este" }), cite(a.message.waMessageId));
      assert.match(c.reply, /No veo los datos de un pedido en el mensaje que señalaste/);
      await assertNotEscalated(c);
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), [B.direccionEntrega], "lo que armaba no se pierde");
    });

    it("«solo este» señalando el primero de dos armados juntos se queda con ese, no con el último", async () => {
      await registered();
      const c = chat();
      const a = await ask(c, textA, understood([delivery(A)]));
      await ask(c, `y otro: ${textB}`, understood([delivery(A), delivery(B)]));
      assert.equal((await c.draft())?.entregas.length, 2);
      await c.say("solo este", understood([delivery(A), delivery(B)]), cite(a.message.waMessageId));
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), [A.direccionEntrega]);
    });

    it("tocar «Confirmar» en el resumen de otro pedido confirma ese, no el que arma ahora (y el que dejó se lo dice)", async () => {
      await registered();
      const c = chat();
      const q = await ask(c, "Carrera 99A #45-200", understood([delivery({ direccionEntrega: A.direccionEntrega })]));
      await ask(c, `${textB} / en 10`, understood([delivery({ ...B, listoEnMinutos: 10 })]));
      const summaryB = await lastBotId(c);
      assert.match(c.reply, /confírmame los datos/i);

      // Señala la cotización de A y da el tiempo: se retoma A y B queda sin confirmar, con aviso.
      modelQueue.push(understood([delivery({ ...A, listoEnMinutos: 10 })], { intent: "pedir" }));
      await c.raw((head) => ({ ...head, kind: "text", text: "este en 10" }), cite(q.message.waMessageId));
      assert.ok(outbox.some((m) => /^Dejo sin confirmar el pedido a Calle 60 # 98D-45: no lo pedí/.test(plain(m.text))), "le dice cuál quedó sin pedir");
      assert.match(c.reply, /^Retomé el pedido a Carrera 99A # 45-200 ✅/);

      // Toca el botón del resumen de B: se retoma B desde su mensaje y se le vuelve a mostrar.
      modelQueue.push(understood([delivery({ ...B, listoEnMinutos: 10 })], { intent: "pedir" }));
      await c.press(order.CONFIRM_BUTTON_ID, cite(summaryB));
      assert.equal((await allTrips()).length, 0, "no pide la moto sin que vea el resumen del pedido que retomó");
      assert.match(c.reply, /^Retomé el pedido a Calle 60 # 98D-45 ✅/);
      assert.match(c.reply, /confírmame los datos/i);
      await c.press(order.CONFIRM_BUTTON_ID, cite(await lastBotId(c)));
      const trips = await allTrips();
      assert.equal(trips.length, 1);
      assert.match(trips[0].deliveryAddress, /Calle 60 # 98D-45/);
    });

    it("el resumen que sale después de varios mensajes no cita el pedido: se encuentra por su dirección", async () => {
      await registered();
      const c = chat();
      const { quotedOwnOrder } = await import("@/db/queries/trips");
      await c.say("hola", understood([]));
      const row = await c.conversation();
      const [msg] = await db
        .insert(schema.messages)
        .values({ conversationId: row.id, role: "restaurant", text: "Calle 10 #5-20 apto 3 Marta 3001234567", waMessageId: "wamid.in.origen" })
        .returning();
      await db.insert(schema.messages).values({ conversationId: row.id, role: "restaurant", text: "hola", waMessageId: "wamid.in.otro" });
      await db.insert(schema.messages).values({
        conversationId: row.id,
        role: "bot",
        text: "Por favor confírmame los datos:\n\n📍 Calle 10 # 5-20 · Apto 3\n👤 Marta · 📞 300 123 4567\n⏱️ Lista en 10 min",
        waMessageId: "wamid.out.resumen",
        createdAt: new Date(msg.createdAt.getTime() + 60_000),
      });
      const found = await quotedOwnOrder(row.id, "wamid.out.resumen", new Date(msg.createdAt.getTime() + 120_000), { throughBot: true });
      assert.deepEqual(found, { text: "Calle 10 #5-20 apto 3 Marta 3001234567", id: "wamid.in.origen" });
      assert.equal(await quotedOwnOrder(row.id, "wamid.out.resumen", new Date(msg.createdAt.getTime() + 120_000)), null, "sin `throughBot` un mensaje del bot no lleva a ningún pedido");
    });
  });

  describe("el cliente ya sale: el bot se lo pasa a la moto (pruebas del 2/12, B-05 y B-06)", () => {
    /** Un pedido con moto que ya está donde el cliente y avisó que no contesta. */
    async function waitingCustomer(c: ReturnType<typeof chat>, over: Partial<Fields> = {}, name = "Wilmer") {
      const trip = await placeOrder(c, over);
      const courier = await createCourier({ name, status: "available" });
      assert.ok(await assignTripTo(trip.id, courier.id));
      const waitStarted = new Date(Date.now() - 6 * 60_000);
      await db.update(schema.assignments).set({ pickedUpAt: new Date(Date.now() - 15 * 60_000), customerWaitAt: waitStarted }).where(eq(schema.assignments.tripId, trip.id));
      outbox.length = 0;
      return { trip, courier, waitStarted };
    }
    const waitOf = async (tripId: number) => (await db.select().from(schema.assignments).where(eq(schema.assignments.tripId, tripId)))[0];
    const text = (body: string) => (head: Pick<IncomingMessage, "waMessageId" | "phone" | "profileName" | "timestamp" | "replyTo">): IncomingMessage => ({ ...head, kind: "text", text: body });

    it("«B-05 ya contestó, ya sale»: avisa a la moto, la espera vuelve a contar y se le confirma al restaurante (sin el modelo)", async () => {
      await registered();
      const c = chat();
      const { trip, courier, waitStarted } = await waitingCustomer(c);
      await c.raw(text(`${trip.code} ya contesto, ya sale`));
      assert.equal(modelCalls.length, 1, "solo el pedido pasó por el modelo");
      const toCourier = outbox.filter((m) => m.phone === courier.phone);
      assert.equal(toCourier.length, 1);
      assert.match(plain(toCourier[0].text), new RegExp(`${trip.code}: el restaurante habló con el cliente y ya sale\\. Espéralo \\(hasta 10 minutos más\\) y marca la entrega\\.`));
      assert.ok((await waitOf(trip.id)).customerWaitAt!.getTime() > waitStarted.getTime(), "la espera se reinicia");
      assert.equal(c.reply, "Listo ✅ Le aviso a Wilmer que el cliente ya sale.");
      await assertNotEscalated(c);
    });

    it("sin código y con un solo pedido esperando al cliente: es ese; también pasada la hora de cierre", async () => {
      await registered();
      const c = chat();
      const { courier } = await waitingCustomer(c);
      await c.raw(text("El cliente ya contestó dijo que ya salía"), { at: new Date(CLOSED_AT) });
      assert.ok(outbox.some((m) => m.phone === courier.phone && /ya sale/.test(m.text)), "a la moto le llega");
      assert.equal(c.reply, "Listo ✅ Le aviso a Wilmer que el cliente ya sale.");
    });

    it("dos pedidos esperando y sin decir cuál: pregunta con botones y el botón lo aplica a ese", async () => {
      await registered();
      const c = chat();
      const a = await waitingCustomer(c, {}, "Wilmer");
      const b = await waitingCustomer(c, { direccionEntrega: "Carrera 8 # 9-10" }, "Carlos");
      await c.raw(text("ya baja"));
      assert.match(c.reply, /¿De cuál pedido hablas\?/);
      assert.deepEqual(c.replyButtons.map((x) => x.title).sort(), [a.trip.code, b.trip.code].sort());
      const pick = c.replyButtons.find((x) => x.title === b.trip.code)!;
      await c.press(pick.id);
      assert.ok(outbox.some((m) => m.phone === b.courier.phone && /ya sale/.test(m.text)));
      assert.ok(!outbox.some((m) => m.phone === a.courier.phone && /ya sale/.test(m.text)), "a la otra moto no");
      assert.equal(c.reply, "Listo ✅ Le aviso a Carlos que el cliente ya sale.");
    });

    it("si la espera ya se cumplió y la moto va de regreso: pasa a la central", async () => {
      await registered();
      const c = chat();
      const { trip, courier } = await waitingCustomer(c);
      await db.update(schema.assignments).set({ undeliveredAt: new Date() }).where(eq(schema.assignments.tripId, trip.id));
      await c.raw(text(`${trip.code} ya contestó`));
      assert.ok(!outbox.some((m) => m.phone === courier.phone), "a la moto no se le cambia la instrucción");
      await assertEscalated(c, new RegExp(`El cliente del ${trip.code} ya contestó, pero Wilmer ya iba de regreso`), "cleared");
      assert.match(c.reply, new RegExp(`Wilmer ya iba de regreso con el ${trip.code}`));
    });

    it("«el cliente no contesta» no es que ya sale", async () => {
      await registered();
      const c = chat();
      const { courier } = await waitingCustomer(c);
      await c.say("el cliente no contesta", understood([], { query: "estado" }));
      assert.ok(!outbox.some((m) => m.phone === courier.phone), "a la moto no le llega nada");
    });

    it("«ya sale» con la moto todavía yendo a recoger es la comida, no el cliente", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      const courier = await createCourier({ name: "Luis", status: "available" });
      assert.ok(await assignTripTo(trip.id, courier.id));
      outbox.length = 0;
      await c.say("ya sale", understood([delivery({ listoEnMinutos: 0 })]));
      const toRestaurant = outbox.filter((m) => m.phone === PHONE);
      assert.match(plain(toRestaurant[toRestaurant.length - 1].text), new RegExp(`Anotado ✅ ${trip.code}: la comida ya está lista`));
      assert.ok(!outbox.some((m) => m.phone === courier.phone && /cliente/.test(m.text)), "a la moto no se le habla del cliente");
    });

    it("cuando el bot avisa que el cliente no contesta, le dice al restaurante que puede responder", async () => {
      await registered();
      const c = chat();
      const { trip } = await waitingCustomer(c);
      await c.say(`${trip.code}?`, understood([], { query: "estado" }));
      assert.match(c.reply, /Si hablas con él y te dice que ya sale, escríbeme y le aviso a Wilmer\./);
    });
  });

  describe("pedidos en la calle: un cambio se aplica y nada queda sin respuesta (pruebas del 2/12)", () => {
    it("«el A-88 sale en 5 minutos» que el modelo marcó como consulta: cambia el tiempo y no solo cuenta el estado", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c, { listoEnMinutos: 30 });
      const at = new Date(OPEN_AT + 120_000);
      await c.say(`Hola no, el domicilio ${trip.code} sale en 5 minutos`, understood([delivery({ listoEnMinutos: 5 })], { query: "estado" }), { at });
      assert.match(c.reply, new RegExp(`Anotado ✅ ${trip.code}: la comida está lista en 5 min`));
      assert.equal((await allTrips())[0].readyAt?.getTime(), at.getTime() + 5 * 60_000);
    });

    it("después del cierre, con un pedido en curso, lo que no se entiende pasa a la central en vez de callar", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      await c.say("oiga y entonces qué", understood([]), { at: new Date(CLOSED_AT) });
      await assertEscalated(c, new RegExp(`Escribió después del cierre, con ${trip.code} en curso`), "cleared");
      assert.equal(c.reply, ESCALATION_MESSAGE);
    });

    it("un «hola» después del cierre con un pedido en curso sí se responde", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      outbox.length = 0;
      await c.raw((head) => ({ ...head, kind: "text", text: "Hola" }), { at: new Date(CLOSED_AT) });
      assert.equal(outbox.length, 1, "no se queda callado");
    });
  });

  describe("la tarjeta del cliente manda sobre lo que repita el modelo (pruebas del 2/12, A-83 y A-67)", () => {
    const cotizado = (over: Partial<Fields> = {}) => delivery({ direccionEntrega: "Calle 10 # 5-20", ...over });

    it("«José / 3005550101 / 10 minutos»: el teléfono nuevo reemplaza al viejo aunque el modelo devuelva el anterior", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 # 5-20", understood([cotizado({ telefonoCliente: "3005550102" })]));
      await c.say("José \n3005550101\n10 minutos", understood([cotizado({ nombreCliente: "José", telefonoCliente: "3005550102", listoEnMinutos: 10 })]));
      const [d] = (await c.draft())!.entregas;
      assert.equal(d.telefonoCliente, "3005550101");
      assert.equal(d.nombreCliente, "José");
      assert.match(c.reply, /📞 300 555 0101/);
    });

    it("«3005550103 / Manuel / En 15min»: el nombre nuevo reemplaza al viejo", async () => {
      await registered();
      const c = chat();
      await c.say("Arrecifes del Lili 103 t3 Ana Gómez", understood([cotizado({ nombreCliente: "Ana Gómez" })]));
      await c.say("3005550103\nManuel\nEn 15min", understood([cotizado({ nombreCliente: "Ana Gómez", telefonoCliente: "3005550103", listoEnMinutos: 15 })]));
      const [d] = (await c.draft())!.entregas;
      assert.equal(d.nombreCliente, "Manuel");
      assert.match(c.reply, /👤 Manuel · 📞 300 555 0103/);
    });

    it("«Gustavo / 3005550102 / 10 minutos»: es el cliente, no se pregunta «¿Hablo con…?» aunque se parezca al restaurante", async () => {
      await registered({ name: "Gustavo Restaurante" });
      const c = chat();
      await c.say("Cra 50 # 2-10 casa 3", understood([cotizado()]));
      await c.say("Gustavo \n3005550102\n10 minutos", understood([cotizado({ telefonoCliente: "3005550102", listoEnMinutos: 10 })], { nombreRestaurante: "Gustavo" }));
      assert.doesNotMatch(c.reply, /¿Hablo con/);
      const [d] = (await c.draft())!.entregas;
      assert.equal(d.nombreCliente, "Gustavo");
    });

    it("«Mauricio en 15min»: toma el nombre y el tiempo, no vuelve a pedir el nombre", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 # 5-20 3005550104", understood([cotizado({ telefonoCliente: "3005550104" })]));
      await c.say("Mauricio en 15min", understood([cotizado({ telefonoCliente: "3005550104", listoEnMinutos: 15 })]));
      assert.doesNotMatch(c.reply, /nombre del cliente/);
      assert.match(c.reply, /👤 Mauricio/);
    });
  });

  describe("una dirección que la central ya aprobó no se vuelve a preguntar (Cali Alto ×3 el 2/12)", () => {
    it("el segundo pedido a la misma dirección usa el precio que dio la central, sin consultarla", async () => {
      await registered();
      geocodes.set("Carrera 1 # 2-34, Unidad Las Nubes", { kind: "not_found" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Carrera 1 # 2-34, Unidad Las Nubes", detalleDireccion: "Apto 415" })]));
      await assertEscalated(c, /Carrera 1 # 2-34, Unidad Las Nubes/, "kept");
      await advisor.answerAdvisorQuery((await c.conversation()).id, [{ indice: 0, valida: true, precio: 6_000 }]);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);

      await c.say("otro", understood([complete({ direccionEntrega: "Carrera 1 # 2-34, Unidad Las Nubes", detalleDireccion: "Apto 302", nombreCliente: "Otra Persona" })]));
      await assertNotEscalated(c);
      assert.match(c.reply, /Serían \$ ?6\.000/);
    });

    it("de otro restaurante no se toma: el precio de la central depende de dónde se recoge", async () => {
      await registered();
      await createRestaurant({ name: "Otro", phone: "573009998877", knownPickupAddress: "Calle 9 # 9-9", knownPickupLocation: PICKUP });
      geocodes.set("Carrera 1 # 2-34, Unidad Las Nubes", { kind: "not_found" });
      const other = chat("573009998877");
      await other.say("pedido", understood([complete({ direccionEntrega: "Carrera 1 # 2-34, Unidad Las Nubes" })]));
      await advisor.answerAdvisorQuery((await other.conversation()).id, [{ indice: 0, valida: true, precio: 6_000 }]);
      await other.press(order.CONFIRM_BUTTON_ID);

      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Carrera 1 # 2-34, Unidad Las Nubes" })]));
      await assertEscalated(c, /Carrera 1 # 2-34, Unidad Las Nubes/, "kept");
    });
  });

  describe("directorio de direcciones", () => {
    it("la misma dirección escrita de otra forma sale del directorio: no se le vuelve a preguntar a Google, y cae en el mismo punto", async () => {
      await registered();
      geocodes.set("Carrera 5 # 38-50", { kind: "found", location: FAR, neighborhood: "San Fernando" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Carrera 5 # 38-50" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.deepEqual(geocodeCalls, ["Carrera 5 # 38-50"]);

      await c.say("otro", understood([complete({ direccionEntrega: "cra 5 no. 38 - 50", nombreCliente: "Otra Persona" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.deepEqual(geocodeCalls, ["Carrera 5 # 38-50"], "la segunda vez no consulta a Google");
      const trips = await allTrips();
      assert.equal(trips.length, 2);
      assert.deepEqual(trips[1].deliveryLocation, FAR);
      assert.equal(trips[1].deliveryZone, "San Fernando");
      assert.ok(trips[0].addressId);
      assert.equal(trips[1].addressId, trips[0].addressId, "los dos viajes son de la misma dirección");
    });

    it("sirve a otro restaurante: se guarda el punto, no el precio", async () => {
      await registered();
      await createRestaurant({ name: "Otro", phone: "573009998877", knownPickupAddress: "Calle 9 # 9-9", knownPickupLocation: PICKUP });
      const other = chat("573009998877");
      await other.say("pedido", understood([complete({ direccionEntrega: "Calle 16 Sur # 84A-31" })]));
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Cl 16 # 84A-31 sur" })]));
      assert.deepEqual(geocodeCalls, ["Calle 16 Sur # 84A-31"]);
      assert.match(c.reply, /Serían/);
    });

    it("el pin del restaurante con la dirección escrita queda como suyo: Google no lo cambia después", async () => {
      await registered();
      const c = chat();
      await c.pin(FAR.lat, FAR.lng, "Carrera 7 # 10-20");
      await c.say("Marta, 3001234567", understood([complete({ direccionEntrega: "Carrera 7 # 10-20" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      const [row] = await db.select().from(schema.addresses);
      assert.equal(row.source, "pin");
      assert.deepEqual(row.location, FAR);

      geocodeCalls.length = 0;
      await c.say("otro", understood([complete({ direccionEntrega: "Cra 7 # 10-20", nombreCliente: "Otra Persona" })]));
      assert.deepEqual(geocodeCalls, [], "sale del directorio con el punto del pin");
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.deepEqual((await allTrips()).at(-1)?.deliveryLocation, FAR);
    });

    it("un punto de Google de más de 30 días ya no sirve: se vuelve a consultar", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Carrera 5 # 38-50" })]));
      await db.update(schema.addresses).set({ locatedAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) });
      geocodeCalls.length = 0;
      await createRestaurant({ name: "Otro", phone: "573009998877", knownPickupAddress: "Calle 9 # 9-9", knownPickupLocation: PICKUP });
      const other = chat("573009998877");
      await other.say("pedido", understood([complete({ direccionEntrega: "Carrera 5 # 38-50" })]));
      assert.deepEqual(geocodeCalls, ["Carrera 5 # 38-50"]);
    });

    it("una calle sin barrio que el mapa no ubica: primero se le pide el barrio al restaurante, no a la central", async () => {
      await registered();
      geocodes.set("Calle 70 # 12C-34", { kind: "not_found" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Calle 70 # 12C-34" })]));
      assert.match(c.reply, /No encuentro «Calle 70 # 12C-34» en el mapa.*¿De qué barrio es\?/);
      await assertNotEscalated(c);
      assert.equal((await db.select().from(schema.addresses)).length, 0, "todavía no queda en «Direcciones»");
      // Si la deja igual, ahí sí se le pregunta a la central, una sola vez.
      await c.say("igual", understood([complete({ direccionEntrega: "Calle 70 # 12C-34" })]));
      await assertEscalated(c, /Calle 70 # 12C-34/, "kept");
    });

    for (const address of ["dg 14h2 # 30-11", "Carrera 40B1 # 12A 34"]) {
      it(`también pregunta el barrio en una vía que la clave de calles no entiende: ${address}`, async () => {
        await registered();
        geocodes.set(address, { kind: "not_found" });
        const c = chat();
        await c.say("pedido", understood([complete({ direccionEntrega: address })]));
        assert.match(c.reply, /¿De qué barrio es\?/);
        await assertNotEscalated(c);
      });
    }

    it("con el barrio que le da el restaurante se busca otra vez", async () => {
      await registered();
      geocodes.set("Calle 70 # 12C-34", { kind: "not_found" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Calle 70 # 12C-34" })]));
      await c.say("barrio", understood([complete({ direccionEntrega: "Calle 70 # 12C-34, Los Pinos", barrio: "Los Pinos" })]));
      assert.deepEqual(geocodeCalls, ["Calle 70 # 12C-34", "Calle 70 # 12C-34, Los Pinos"]);
      assert.match(c.reply, /Serían/);
    });

    it("lo que no se ubica pasa a la central y queda en «Direcciones» para que le ponga el punto", async () => {
      await registered();
      geocodes.set("Carrera 83B # 14A-121", { kind: "not_found" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Carrera 83B # 14A-121", barrio: "El Ingenio" })]));
      await assertEscalated(c, /Carrera 83B # 14A-121/, "kept");
      const [row] = await db.select().from(schema.addresses);
      assert.equal(row.review, "not_found");
      assert.equal(row.key, "KR 83B # 14A-121");
    });

    it("una dirección que la central marcó no válida no se busca en el mapa: no hay cobertura hasta allá", async () => {
      await registered();
      await db.insert(schema.addresses).values({ municipality: "cali", key: "KR 83B # 14A-121", kind: "street", text: "Carrera 83B # 14A-121", invalidAt: new Date() });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "cra 83b # 14a-121" })]));
      assert.deepEqual(geocodeCalls, []);
      assert.match(c.reply, /^Qué pena, pero hasta «cra 83b # 14a-121» no manejamos domicilio/);
      assert.doesNotMatch(c.reply, /La central no encontró/);
      await assertNotEscalated(c);
      const [conversation] = await db.select().from(schema.conversations);
      assert.equal(conversation.draft, null, "sin cobertura no queda pedido armado");
    });

    it("con otra entrega buena, la no válida se deja fuera y el pedido sigue", async () => {
      await registered();
      await db.insert(schema.addresses).values({ municipality: "cali", key: "KR 83B # 14A-121", kind: "street", text: "Carrera 83B # 14A-121", invalidAt: new Date() });
      geocodes.set("Carrera 5 # 38-50", { kind: "found", location: NEAR });
      const c = chat();
      const said = await c.say("pedido", understood([complete({ direccionEntrega: "cra 83b # 14a-121" }), complete({ direccionEntrega: "Carrera 5 # 38-50", telefonoCliente: "3009876543" })]));
      assert.deepEqual(geocodeCalls, ["Carrera 5 # 38-50"]);
      assert.ok(texts(said.sent).some((r) => /hasta «cra 83b # 14a-121» no manejamos domicilio/.test(r)));
      assert.match(c.reply, /Carrera 5 # 38-50/);
      assert.doesNotMatch(c.reply, /83b/i);
    });

    it("un lugar adivinado (❓) queda en «Direcciones» para que la central lo confirme", async () => {
      await registered();
      geocodes.set("Unidad Santa Clara", { kind: "found", location: NEAR, byName: true, guessed: true, place: "Conjunto Santa Clara" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Unidad Santa Clara" })]));
      const [row] = await db.select().from(schema.addresses);
      assert.equal(row.review, "guessed");
      assert.equal(row.location, null, "el punto adivinado no se guarda");
    });

    it("escrita como un alias que unió la central, sale con el punto de la otra sin preguntarle a Google", async () => {
      await registered();
      const [target] = await db
        .insert(schema.addresses)
        .values({ municipality: "cali", key: "reserva campestre", kind: "name", text: "Unidad Reserva Campestre", location: NEAR, source: "central", locatedAt: new Date() })
        .returning();
      await db.insert(schema.addresses).values({ municipality: "cali", key: "reserva campestre pance", kind: "name", text: "Reserva Campestre Pance", aliasOf: target.id });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Conjunto Reserva Campestre Pance", detalleDireccion: "Torre 2 apto 301" })]));
      assert.deepEqual(geocodeCalls, []);
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.deepEqual(trip.deliveryLocation, NEAR);
      assert.equal(trip.addressId, target.id);
    });

    it("cada entrega ubicada anota de dónde salió el punto: directorio, Google, Places o la central", async () => {
      await registered();
      geocodes.set("Clínica Farallones", { kind: "found", location: FAR, byName: true, fromPlaces: true, place: "Clínica Farallones" });
      geocodes.set("Carrera 83B # 14A-121", { kind: "not_found" });
      const c = chat();
      await c.say("uno", understood([complete({ direccionEntrega: "Carrera 5 # 38-50" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      await c.say("dos", understood([complete({ direccionEntrega: "cra 5 # 38-50", nombreCliente: "Otra Persona" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      await c.say("tres", understood([complete({ direccionEntrega: "Clínica Farallones", nombreCliente: "Tercera Persona" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      await c.say("cuatro", understood([complete({ direccionEntrega: "Carrera 83B # 14A-121", nombreCliente: "Cuarta Persona", barrio: "El Ingenio" })]));
      const outcomes = (await db.select().from(schema.addressLookups).orderBy(schema.addressLookups.id)).map((l) => l.outcome);
      assert.deepEqual(outcomes, ["google", "directory", "places", "not_found"]);
    });

    it("un lugar adivinado entre varios con el mismo nombre (❓) no se guarda", async () => {
      await registered();
      geocodes.set("Unidad Santa Clara", { kind: "found", location: NEAR, byName: true, guessed: true, place: "Conjunto Santa Clara" });
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Unidad Santa Clara" })]));
      assert.equal((await db.select().from(schema.addresses))[0]?.location ?? null, null);
    });
  });

  describe("pines de WhatsApp (pruebas del 2/12)", () => {
    it("el precio de un pin dice «la ubicación que enviaste», no «Ubicación enviada por WhatsApp»", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng);
      assert.match(c.reply, /hasta la ubicación que enviaste/);
      assert.doesNotMatch(c.reply, /Ubicación enviada por WhatsApp/);
    });

    it("un segundo pin en otro mensaje, sin datos del cliente todavía, corrige el primero: sigue siendo un domicilio", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng);
      await c.pin(NEAR.lat + 0.002, NEAR.lng);
      const draft = (await c.draft())!;
      assert.equal(draft.entregas.length, 1);
      assert.deepEqual(draft.entregas[0].ubicacionEntrega, { lat: NEAR.lat + 0.002, lng: NEAR.lng });
      assert.doesNotMatch(c.reply, /2 domicilios/);
    });

    it("el mismo pin tres veces seguidas es una sola entrega, no tres", async () => {
      await registered();
      const c = chat();
      // Llegan juntos (el bot estaba esperando a la central): un solo turno con tres pines.
      const pins = [0, 1, 2].map(() => ({ lat: NEAR.lat, lng: NEAR.lng, label: null, beforeText: true }));
      await c.raw((head) => ({ ...head, kind: "text", text: "", pins }));
      assert.equal((await c.draft())!.entregas.length, 1);
      assert.doesNotMatch(c.reply, /3 domicilios|2 domicilios/);
    });

    it("el mismo pin repetido después de dar los datos del cliente sigue siendo otro domicilio", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng);
      await c.say("Marta 3001234567 en 10", understood([delivery({ direccionEntrega: "Ubicación enviada por WhatsApp", nombreCliente: "Marta", telefonoCliente: "3001234567", listoEnMinutos: 10 })]));
      await c.pin(NEAR.lat, NEAR.lng);
      assert.equal((await c.draft())!.entregas.length, 2);
    });

    it("«Ya ese no» con dos entregas: quita la última, aunque el modelo no lo marque", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng);
      await c.say("Marta 3001234567 en 10", understood([delivery({ direccionEntrega: "Ubicación enviada por WhatsApp", nombreCliente: "Marta", telefonoCliente: "3001234567", listoEnMinutos: 10 })]));
      await c.pin(NEAR.lat + 0.002, NEAR.lng);
      assert.equal((await c.draft())!.entregas.length, 2);
      const both = (await c.draft())!.entregas.map((d) => delivery({ direccionEntrega: d.direccionEntrega, nombreCliente: d.nombreCliente, telefonoCliente: d.telefonoCliente, listoEnMinutos: d.listoEnMinutos }));
      await c.say("Ya ese no", understood(both));
      const left = (await c.draft())!.entregas;
      assert.equal(left.length, 1);
      assert.equal(left[0].nombreCliente, "Marta");
    });

    it("con los datos del cliente ya dados, otro pin sí es otro domicilio", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng);
      await c.say("Marta 3001234567 en 10", understood([delivery({ direccionEntrega: "Ubicación enviada por WhatsApp", nombreCliente: "Marta", telefonoCliente: "3001234567", listoEnMinutos: 10 })]));
      await c.pin(NEAR.lat + 0.002, NEAR.lng);
      assert.equal((await c.draft())!.entregas.length, 2);
    });
  });

  describe("torre y apartamento donde no aplica (clínica, universidad, casa; pruebas del 2/12)", () => {
    it("una clínica no pide torre ni apto aunque el modelo la marque como conjunto", async () => {
      await registered();
      const c = chat();
      await c.say("Clínica Los Robles entrada principal", understood([complete({ direccionEntrega: "Clínica Los Robles, entrada principal", esConjunto: true })]));
      assert.doesNotMatch(c.reply, /torre/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("«Casa» a secas responde a la pregunta por la torre", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ esConjunto: true })]));
      assert.match(c.reply, /torre y el apartamento/);
      await c.say("Casa", understood([complete({ esConjunto: true })]));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("«No hay» cuando lo único que falta es la torre: no se insiste", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ esConjunto: true })]));
      await c.say("No hay", understood([complete({ esConjunto: true })]));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal((await c.conversation()).botPaused, false);
    });

    it("«1-202» y «Portería 3» solos son la puerta", async () => {
      for (const door of ["1-202", "Portería 3"]) {
        await resetDatabase();
        await saveFareRanges([{ upToKm: 3, price: PRICE_NEAR }, { upToKm: 8, price: PRICE_FAR }, { upToKm: null, price: 12_000 }]);
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete({ esConjunto: true })]));
        await c.say(door, understood([complete({ esConjunto: true })]));
        assert.equal((await c.draft())!.entregas[0].detalleDireccion, door, door);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], door);
      }
    });
  });

  describe("la puerta dicha como sea (16/12)", () => {
    it("«503d» y «La persona está en portería» entre otros mensajes del turno son la puerta", async () => {
      for (const [said, door] of [
        ["503d", "Torre D Apto 503"],
        ["La persona está en portería\nEsperaría ahí\nEn portería", "Portería"],
      ] as const) {
        await resetDatabase();
        await saveFareRanges([{ upToKm: 3, price: PRICE_NEAR }, { upToKm: 8, price: PRICE_FAR }, { upToKm: null, price: 12_000 }]);
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete({ esConjunto: true })]));
        await c.say(said, understood([complete({ esConjunto: true })]));
        assert.equal((await c.draft())!.entregas[0].detalleDireccion, door, said);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], said);
      }
    });

    it("«106 torre 1»: el modelo dejó el apto afuera y se completa", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 # 5-20\n106 torre 1\n3001234567\nen 15 minutos", understood([complete({ esConjunto: true, detalleDireccion: "Torre 1" })]));
      assert.equal((await c.draft())!.entregas[0].detalleDireccion, "Torre 1 Apto 106");
    });

    it("«No aplica» cuenta como avance: no pasa a la central por insistir", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ esConjunto: true, listoEnMinutos: null })]));
      await c.say("???", understood([complete({ esConjunto: true, listoEnMinutos: null })]));
      await c.say("No aplica", understood([complete({ esConjunto: true, listoEnMinutos: null })]));
      assert.equal((await c.conversation()).botPaused, false);
    });
  });

  describe("«ya está listo» es 0 aunque el modelo no lo anote (16/12)", () => {
    it("el modelo no devuelve nada: el tiempo queda en 0 y no lo vuelve a preguntar", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 # 5-20, Marta Ríos 3001234567", understood([complete({ listoEnMinutos: null })]));
      assert.match(c.reply, /¿En cuánto tiempo está listo el pedido\?$/);
      await c.say("Esta listo", understood([]));
      assert.equal((await c.draft())!.entregas[0].listoEnMinutos, 0);
      assert.doesNotMatch(c.reply, /cuánto tiempo/);
    });
  });

  describe("el tiempo de una foto solo si el restaurante lo escribe (A-88, 2/12)", () => {
    it("un ticket sin texto con una hora impresa: no anota «lista en 32 min», pregunta en cuánto está listo", async () => {
      await registered();
      const c = chat();
      await c.photo("", understood([complete({ listoEnMinutos: 32 })]));
      assert.equal((await c.draft())!.entregas[0].listoEnMinutos, null);
      assert.match(c.reply, /¿En cuánto tiempo está listo el pedido\?$/);
    });

    it("con el tiempo escrito junto a la foto, ese vale", async () => {
      await registered();
      const c = chat();
      await c.photo("5 minutos", understood([complete({ listoEnMinutos: 5 })]));
      assert.equal((await c.draft())!.entregas[0].listoEnMinutos, 5);
    });

    it("«ya está listo» junto a la foto también vale", async () => {
      await registered();
      const c = chat();
      await c.photo("Ya está listo", understood([complete({ listoEnMinutos: 0 })]));
      assert.equal((await c.draft())!.entregas[0].listoEnMinutos, 0);
    });

    it("«Listo» con un ticket de DiDi: la comida ya está lista, no la «Entrega estimada» (A-10 y A-34, 10/12)", async () => {
      await registered();
      const c = chat();
      // El modelo leyó «Entrega estimada 8:12 pm» como el tiempo listo.
      await c.photo("Listo", understood([complete({ listoEnMinutos: 35 })]));
      assert.equal((await c.draft())!.entregas[0].listoEnMinutos, 0);
      assert.doesNotMatch(c.reply, /35 min/);
    });

    it("«Lista en 5 minutos» junto al ticket: vale el 5, no lo que leyó el modelo", async () => {
      await registered();
      const c = chat();
      await c.photo("Lista en 5 minutos", understood([complete({ listoEnMinutos: 37 })]));
      assert.equal((await c.draft())!.entregas[0].listoEnMinutos, 5);
    });
  });

  describe("datos dudosos que antes se confirmaban igual (pruebas del 2/12)", () => {
    it("un teléfono de 9 dígitos no deja confirmar: pide el número completo", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ telefonoCliente: "300555011" })]));
      assert.match(c.reply, /El teléfono 300555011 tiene 9 dígitos 🤔 ¿Me lo pasas completo\?$/);
      assert.deepEqual(c.replyButtons, []);
    });

    it("un número de otro país: sin el «+» dice cómo escribirlo, aunque lo repitan, y con el «+» deja confirmar", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ telefonoCliente: "35796123456" })]));
      assert.match(c.reply, /tiene 11 dígitos 🤔 ¿Me lo pasas completo\? Si es de otro país, escríbelo con el \+ y el indicativo\.$/);
      await c.say("ese es el teléfono que tiene", understood([complete({ telefonoCliente: "35796123456" })]));
      assert.match(c.reply, /escríbelo con el \+ y el indicativo/);
      await c.say("+35796123456", understood([complete({ telefonoCliente: "+35796123456" })]));
      assert.match(c.reply, /📞 \+35796123456/);
      assert.ok(c.replyButtons.length > 0);
    });

    it("dos tiempos distintos en la misma ráfaga: el tiempo va con ❓", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 # 5-20\nMarta Ríos 3001234567\n15min\n5 minutos", understood([complete({ listoEnMinutos: 15 })]));
      assert.match(c.reply, /⏱️ Lista en 15 min ❓/);
    });
  });

  describe("una dirección que la central no encontró no traba los pedidos siguientes (Gustavo, 3/12)", () => {
    const STUCK = "Rn 9 # 101-202, Comuna 22";
    async function rejected(c: ReturnType<typeof chat>) {
      geocodes.set(STUCK, { kind: "not_found" });
      await c.say("pedido", understood([complete({ direccionEntrega: STUCK })]));
      await advisor.answerAdvisorQuery((await c.conversation()).id, [{ indice: 0, valida: false }]);
      assert.match(c.reply, /La central no encuentra/);
    }

    it("llega otro pedido sin corregirla: esa se deja por fuera, se le dice, y el nuevo sigue sin consultar a la central", async () => {
      await registered();
      const c = chat();
      await rejected(c);
      const { sent } = await c.say("otro", understood([complete({ direccionEntrega: STUCK }), complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis Paz", telefonoCliente: "3009876543" })]));
      assert.ok(sent.some((m) => /^Dejo por fuera «Rn 9 # 101-202, Comuna 22»: la central no la encontró/.test(plain(m.text))));
      await assertNotEscalated(c);
      const draft = (await c.draft())!;
      assert.deepEqual(draft.entregas.map((d) => d.direccionEntrega), ["Carrera 8 # 9-10"]);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], "el pedido nuevo se puede confirmar");
    });

    it("sin corregirla («20 minutos»): no se le vuelve a preguntar a la central, se le pide al restaurante", async () => {
      await registered();
      const c = chat();
      await rejected(c);
      await c.say("20 minutos", understood([complete({ direccionEntrega: STUCK, listoEnMinutos: 20 })]));
      await assertNotEscalated(c);
      assert.match(c.reply, /^La central no encontró «Rn 9 # 101-202, Comuna 22». Corrígeme la dirección/);
    });

    it("corregida: se ubica y se cotiza normal", async () => {
      await registered();
      const c = chat();
      await rejected(c);
      await c.say("es la Calle 10 # 5-20", understood([complete()]));
      await assertNotEscalated(c);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });
  });

  describe("más pruebas de Gustavo (3/12)", () => {
    const raw = (body: string) => (head: Pick<IncomingMessage, "waMessageId" | "phone" | "profileName" | "timestamp" | "replyTo">): IncomingMessage => ({ ...head, kind: "text", text: body });

    it("«Mejor no, gracias» sin nada armado: «Listo», no las instrucciones para pedir", async () => {
      await registered();
      const c = chat();
      await c.raw(raw("Mejor no, gracias"));
      assert.equal(c.reply, "Listo 👍 Cuando necesites un domi, aquí estoy.");
      assert.equal(modelCalls.length, 0);
    });

    it("la dirección de una foto que cae fuera de zona: muestra lo que leyó y pregunta; si la deja igual, ahí sí no llegamos", async () => {
      await registered();
      await createServiceZone({ name: "Centro", ring: [{ lat: 3.43, lng: -76.55 }, { lat: 3.43, lng: -76.51 }, { lat: 3.47, lng: -76.51 }, { lat: 3.47, lng: -76.55 }], barrioCode: null, fareAdjustment: 0 });
      geocodes.set("Carrera 709 # 12-34", { kind: "found", location: { lat: 3.6, lng: -76.53 }, neighborhood: "El Poblado II" });
      const c = chat();
      await c.photo("20 minutos", understood([complete({ direccionEntrega: "Carrera 709 # 12-34", listoEnMinutos: 20 })]));
      assert.equal(c.reply, "En la foto leí «Carrera 709 # 12-34», que me queda en El Poblado II, fuera de nuestra zona 🤔 ¿Está bien la dirección? Si no, escríbemela como es.");
      assert.ok((await c.draft())?.entregas.length, "el pedido se conserva");

      await c.say("sí, esa es", understood([complete({ direccionEntrega: "Carrera 709 # 12-34", listoEnMinutos: 20 })]));
      assert.match(c.reply, /hasta El Poblado II no manejamos domicilio/);
    });

    it("…y si la corrige, se ubica la corregida con los datos que ya tenía", async () => {
      await registered();
      await createServiceZone({ name: "Centro", ring: [{ lat: 3.43, lng: -76.55 }, { lat: 3.43, lng: -76.51 }, { lat: 3.47, lng: -76.51 }, { lat: 3.47, lng: -76.55 }], barrioCode: null, fareAdjustment: 0 });
      geocodes.set("Carrera 709 # 12-34", { kind: "found", location: { lat: 3.6, lng: -76.53 }, neighborhood: "El Poblado II" });
      const c = chat();
      await c.photo("20 minutos", understood([complete({ direccionEntrega: "Carrera 709 # 12-34", listoEnMinutos: 20 })]));
      await c.say("No, es Carrera 70A # 12-34", understood([complete({ direccionEntrega: "Carrera 70A # 12-34", listoEnMinutos: 20 })]));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal((await c.draft())!.entregas[0].nombreCliente, "Marta Ríos");
    });

    it("«Hector» cuando solo falta el nombre: se toma aunque el modelo no lo lea", async () => {
      // Solo pasa si la agencia exige el nombre: por defecto es opcional.
      await db.insert(schema.settings).values({ key: "bot_config", value: { requiredFields: ["direccionEntrega", "nombreCliente", "telefonoCliente", "listoEnMinutos"] } });
      await registered();
      const c = chat();
      await c.say("Carrera 5 # 6-78 casa 9, 3005550105, en 20", understood([complete({ nombreCliente: null })]));
      assert.match(c.reply, /nombre del cliente/);
      await c.say("Hector", understood([complete({ nombreCliente: null })]));
      assert.match(c.reply, /👤 Hector/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("la puerta «Torre» sin número: pide la torre y el apartamento", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([complete({ direccionEntrega: "Carrera 9A # 8-76, Conjunto Los Pinos", detalleDireccion: "Torre" })]));
      assert.match(c.reply, /torre y el apartamento/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.NOT_A_UNIT_BUTTON_ID]);
    });
  });

  describe("escalados: el bot se aparta y la central retoma", () => {
    describe("identidad", () => {
      it("número registrado que trae otro nombre: no pregunta «¿Hablo con…?» y sigue con el pedido", async () => {
        await registered();
        nameScores = (_n, cands) => new Map(cands.map((x) => [x.id, 0.1]));
        const c = chat();
        await c.say("pedido de Burgers Don Pepe", understood([complete()], { nombreRestaurante: "Burgers Don Pepe" }));
        assert.equal(outbox.filter((m) => /¿Hablo con/.test(m.text)).length, 0);
        assert.notEqual((await c.draft())?.preguntaIdentidad, true);
        await assertNotEscalated(c);
      });

      it("número nuevo con el nombre de un restaurante que ya tiene otro número: escala y conserva el pedido", async () => {
        await createRestaurant({ name: "Pizza Nona", phone: "573009998877", knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: PICKUP });
        const c = chat();
        await c.say("pedido de Pizza Nona", understood([complete()], { nombreRestaurante: "Pizza Nona" }));
        await assertEscalated(c, "Escribe desde un número nuevo con el nombre de Pizza Nona, que tiene otro número registrado.", "kept");
        assert.equal(c.reply, ESCALATION_MESSAGE);
      });

      it("número nuevo con el nombre de un restaurante sin número: se vincula y sigue el pedido", async () => {
        const restaurant = await createRestaurant({ name: "Pizza Nona", phone: null, knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: PICKUP });
        const c = chat();
        await c.say("pedido de Pizza Nona", understood([complete()], { nombreRestaurante: "Pizza Nona" }));
        await assertNotEscalated(c);
        const [linked] = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, restaurant.id));
        assert.equal(linked.phone, PHONE);
        assert.ok(outbox.some((m) => /Te reconocí como Pizza Nona/.test(m.text)));
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], "y sigue con la cotización");
      });

      it("colisión al vincular el número (ya es de otro restaurante): escala y conserva el pedido", async () => {
        // Un restaurante inactivo ya tiene este número: no se ve al buscar por número, pero impide vincularlo.
        await createRestaurant({ name: "Cerrado Antiguo", phone: PHONE, active: false });
        await createRestaurant({ name: "Pizza Nona", phone: null, knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: PICKUP });
        const c = chat();
        await c.say("pedido de Pizza Nona", understood([complete()], { nombreRestaurante: "Pizza Nona" }));
        await assertEscalated(c, "Parece ser Pizza Nona, pero no se le pudo guardar este número: ya es de otro restaurante.", "kept");
        assert.equal(c.reply, ESCALATION_MESSAGE);
      });

      it("con el modelo de nombres caído no se escala: se trata como restaurante nuevo", async () => {
        await createRestaurant({ name: "Pizza Nona", phone: "573009998877" });
        nameScores = () => null;
        const c = chat();
        await c.say("pedido", understood([complete()], { origen: "Calle 5 # 38-10", nombreRestaurante: "Pizzería La Nona Vieja" }));
        await assertNotEscalated(c);
      });
    });

    describe("reintentos fallidos (MAX_CLARIFICATION_ATTEMPTS)", () => {
      it("el tope es de 2 mensajes", () => {
        assert.equal(MAX_CLARIFICATION_ATTEMPTS, 2);
      });

      it("2 mensajes seguidos sin dirección de entrega: escala y limpia el borrador", async () => {
        await registered();
        const c = chat();
        // Da el nombre pero no la dirección: avanza (no suma intento).
        await c.say("para Marta", understood([delivery({ nombreCliente: "Marta Ríos" })]));
        assert.match(c.reply, /¿A qué dirección es la entrega\?/);
        // Primer mensaje que no aporta: un intento, el bot sigue preguntando.
        await c.say("mmm", understood([delivery({ nombreCliente: "Marta Ríos" })]));
        assert.equal((await c.conversation()).failedAttempts, 1);
        await assertNotEscalated(c);
        // Segundo: se acabaron los intentos.
        await c.say("mmm??", understood([delivery({ nombreCliente: "Marta Ríos" })]));
        await assertEscalated(c, "2 mensajes seguidos sin dirección de entrega.", "cleared");
        assert.equal(c.reply, ESCALATION_MESSAGE);
      });

      it("un mensaje que sí aporta algo reinicia los intentos", async () => {
        await registered();
        const c = chat();
        await c.say("para Marta", understood([delivery({ nombreCliente: "Marta Ríos" })]));
        await c.say("mmm", understood([delivery({ nombreCliente: "Marta Ríos" })]));
        assert.equal((await c.conversation()).failedAttempts, 1);
        await c.say("su teléfono es 3001234567", understood([delivery({ nombreCliente: "Marta Ríos", telefonoCliente: "3001234567" })]));
        assert.equal((await c.conversation()).failedAttempts, 0);
        await assertNotEscalated(c);
      });

      it("el primer mensaje sin datos pide la dirección: no cuenta como intento", async () => {
        await registered();
        const c = chat();
        await c.say("necesito un domi", understood([], { intent: "pedir" }));
        // Ya lleva el saludo del día encima: no se repite el saludo.
        assert.ok(SURE.some((s) => c.reply === `${s}, para hacer el pedido envíame:\n${ORDER_DATA}`.replace(/\s+/g, " ")), c.reply);
        assert.equal((await c.conversation()).failedAttempts, 0);
      });

      it("2 mensajes seguidos sin una recogida que se pueda ubicar: escala y limpia el borrador", async () => {
        const c = chat();
        geocodes.set("Cerca del parque", { kind: "not_found" });
        // El primer mensaje trae datos nuevos (avanza), así que no suma intento.
        const first = await c.say("Cerca del parque; domi a Calle 10 # 5-20", understood([complete()], { origen: "Cerca del parque" }));
        assert.match(plain(first.sent[0].text), /No encuentro «Cerca del parque» en el mapa/);
        assert.equal((await c.conversation()).failedAttempts, 0);
        // Desde aquí no aporta nada nuevo: un intento, y el bot vuelve a pedir la recogida.
        await c.say("por el parque", understood([complete()], { origen: "Cerca del parque" }));
        assert.equal((await c.conversation()).failedAttempts, 1);
        assert.match(c.reply, /No encuentro «Cerca del parque»/);
        await assertNotEscalated(c);
        await c.say("el parque", understood([complete()], { origen: "Cerca del parque" }));
        await assertEscalated(c, "2 mensajes seguidos sin dirección de recogida que se pueda ubicar.", "cleared");
        assert.equal(c.reply, ESCALATION_MESSAGE);
      });

      it("la recogida sin dato alguno se pide con el número completo y el barrio", async () => {
        const c = chat();
        await c.say("domi a Calle 10 # 5-20", understood([complete()]));
        assert.match(c.reply, /¿Desde qué dirección se recoge\?/);
      });

      it("2 mensajes seguidos sin los datos que faltan: escala y limpia el borrador", async () => {
        await registered();
        const c = chat();
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        assert.match(c.reply, /el teléfono del cliente/);
        // Escribe sin dar nada: un intento. Con el precio ya mostrado, un «ok» sería silencio; esto no.
        await c.say("y?", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        assert.equal((await c.conversation()).failedAttempts, 1);
        await c.say("y?", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        await assertEscalated(c, "2 mensajes seguidos sin los datos que faltan.", "cleared");
        assert.equal(c.reply, ESCALATION_MESSAGE);
      });

      it("2 mensajes seguidos sin confirmar el servicio: escala y limpia el borrador", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
        await c.say("y?", understood([complete()]));
        assert.equal((await c.conversation()).failedAttempts, 1);
        await c.say("y?", understood([complete()]));
        await assertEscalated(c, "2 mensajes seguidos sin confirmar el servicio.", "cleared");
        assert.equal((await allTrips()).length, 0);
      });

      it("corregir el teléfono que se leyó mal de la foto no cuenta como intento: no pasa a la central", async () => {
        await registered();
        const c = chat();
        // Corner, 18/12: de la foto salió «318677167» (9 dígitos); el restaurante dice «no» y luego lo escribe.
        await c.say("foto", understood([complete({ telefonoCliente: "318677167" })]));
        assert.match(c.reply, /9 dígitos/);
        await c.say("no", understood([complete({ telefonoCliente: "318677167" })]));
        await c.say("318 6776176", understood([complete({ telefonoCliente: "3186776176" })]));
        await assertNotEscalated(c);
        assert.match(c.reply, /📞 318 677 6176/);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      });
    });

    describe("consulta a un asesor (askAdvisor)", () => {
      it("el mapa no ubica la dirección (not_found): pregunta a la central y conserva el pedido", async () => {
        await registered();
        geocodes.set("Carrera 83B #14A-121, El Ingenio", { kind: "not_found" });
        const c = chat();
        await c.say("domi a la Carrera 83B", understood([complete({ direccionEntrega: "Carrera 83B #14A-121, El Ingenio" })]));
        await assertEscalated(c, /^Consulta de dirección: no la encuentro en el mapa\. ¿Es válida «Carrera 83B #14A-121, El Ingenio» y cuánto vale el domicilio\?$/, "kept");
        assert.ok((await c.conversation()).escalationReason?.startsWith(order.ADVISOR_QUERY_REASON));
        assert.match(c.reply, /No logro ubicar «Carrera 83B #14A-121, El Ingenio» en el mapa/);
        const draft = await c.draft();
        assert.deepEqual(draft?.consultaAsesor?.entregas, [0]);
        assert.equal(draft?.entregas[0].nombreCliente, "Marta Ríos", "no se pierden los demás datos");
        assert.equal(draft?.entregas[0].ubicacionEntrega, null);
      });

      it("Google ubica la dirección a kilómetros de donde caen las parecidas de la malla: no se cotiza con ese punto, se pregunta a la central y no se guarda (Calle 48 # 94-80)", async () => {
        await registered();
        // Las confirmadas en la puerta por los domiciliarios, a la vuelta de Calle 48 # 94-80.
        let n = 0;
        for (const cal of [44, 46, 50, 52]) {
          for (const car of [92, 96]) {
            await rememberAddress({ kind: "street", key: `CL ${cal} # ${car}-10`, municipality: "cali", text: `Calle ${cal} # ${car}-10` }, { location: { lat: NEAR.lat + 0.0003 * ++n, lng: NEAR.lng }, source: "delivery" });
          }
        }
        const { resetGridReferences } = await import("./address-directory");
        resetGridReferences();
        try {
          geocodes.set("Calle 48 # 94-80", { kind: "found", location: FAR, neighborhood: "Cañaveralejo" });
          const c = chat();
          await c.say("domi a la Calle 48 # 94-80", understood([complete({ direccionEntrega: "Calle 48 # 94-80" })]));
          await assertEscalated(c, /^Consulta de dirección: el mapa la ubicó lejos de donde caen las direcciones parecidas\./, "kept");
          assert.match(c.reply, /Voy a confirmar con la central dónde queda «Calle 48 # 94-80»/);
          assert.equal((await c.draft())?.entregas[0].ubicacionEntrega, null, "no se cotiza con ese punto");
          assert.equal((await allTrips()).length, 0);
          const [row] = (await db.select().from(schema.addresses)).filter((a) => a.key === "CL 48 # 94-80");
          assert.equal(row.review, "far", "queda en «Direcciones» para la central");
          assert.equal(row.location, null, "el punto de Google no se guarda");
        } finally {
          resetGridReferences();
        }
      });

      it("un punto de Google donde caen las parecidas se cotiza normal, y uno que ya confirmó la central no se duda", async () => {
        await registered();
        let n = 0;
        for (const cal of [44, 46, 50, 52]) {
          for (const car of [92, 96]) {
            await rememberAddress({ kind: "street", key: `CL ${cal} # ${car}-10`, municipality: "cali", text: `Calle ${cal} # ${car}-10` }, { location: { lat: NEAR.lat + 0.0003 * ++n, lng: NEAR.lng }, source: "delivery" });
          }
        }
        const { resetGridReferences } = await import("./address-directory");
        resetGridReferences();
        try {
          const c = chat();
          await c.say("domi a la Calle 48 # 94-80", understood([complete({ direccionEntrega: "Calle 48 # 94-80" })]));
          await assertNotEscalated(c);
          assert.match(c.reply, /confírmame los datos|Serían|vale/i);
          // La central fija ese punto lejos: ya es suyo y no se vuelve a dudar.
          const [row] = await db.select().from(schema.addresses).where(eq(schema.addresses.key, "CL 48 # 94-80"));
          await resolveAddressReview(row.id, { action: "point", location: FAR });
          const d = chat("573009998877");
          await db.insert(schema.restaurants).values({ name: "Otro", phone: "573009998877", knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: NEAR });
          await d.say("otro a la Calle 48 # 94-80", understood([complete({ direccionEntrega: "Calle 48 # 94-80" })]));
          await assertNotEscalated(d);
        } finally {
          resetGridReferences();
        }
      });

      it("Google caído (down): lo mismo, con el motivo «el mapa no respondió»", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "failed" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await assertEscalated(c, /^Consulta de dirección: el mapa no respondió\./, "kept");
        assert.match(c.reply, /No puedo ubicar direcciones en este momento/);
      });

      it("Google sin llave (disabled) se trata como caído", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "disabled" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await assertEscalated(c, /el mapa no respondió/, "kept");
      });

      it("con varias entregas, pregunta solo por las que el mapa no ubicó", async () => {
        await registered();
        geocodes.set("Calle sin nombre", { kind: "not_found" });
        const c = chat();
        await c.say("dos", understood([complete({ direccionEntrega: "Calle 10 # 5-20" }), complete({ direccionEntrega: "Calle sin nombre", nombreCliente: "Luis" })]));
        await assertEscalated(c, /«Calle sin nombre»/, "kept");
        assert.deepEqual((await c.draft())?.consultaAsesor?.entregas, [1]);
        assert.ok(!/«Calle 10 # 5-20»/.test((await c.conversation()).escalationReason ?? ""));
      });

      it("no se puede medir por calle (no_route): pregunta a la central", async () => {
        await registered();
        quoteOverride = async () => ({ km: 0, source: "calle", routable: false, coverage: "ok", price: null, breakdown: null });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await assertEscalated(c, /^Consulta de dirección: no puedo medirla por calle\./, "kept");
        assert.match(c.reply, /No puedo medir el domicilio a «Calle 10 # 5-20» por calle/);
      });

      it("mientras el asesor no responde, el bot no contesta en ese chat", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "not_found" });
        const c = chat();
        await c.say("pedido", understood([complete({ barrio: "Ciudad Jardín" })]));
        const before = outbox.length;
        const again = await c.raw((head) => ({ ...head, kind: "text", text: "¿ya?" }));
        assert.equal(again.silent, true);
        assert.equal(outbox.length, before);
      });

      it("el asesor confirma la dirección y el precio: se retoma con el draft y se puede confirmar (advisor.ts)", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "not_found" });
        const c = chat();
        await c.say("pedido", understood([complete({ barrio: "Ciudad Jardín" })]));
        const row = await c.conversation();

        const result = await advisor.answerAdvisorQuery(row.id, [{ indice: 0, valida: true, precio: 8_000, direccion: "Calle 10 # 5-20, Ciudad Jardín" }]);
        assert.deepEqual(result, { ok: true });
        await assertNotEscalated(c);
        const resumed = await c.draft();
        assert.equal(resumed?.consultaAsesor, null);
        assert.equal(resumed?.entregas[0].cotizacion?.precio, 8_000);
        assert.equal(resumed?.entregas[0].validadaPorAsesor, true);
        assert.equal(resumed?.entregas[0].nombreCliente, "Marta Ríos", "conserva lo que ya había dado");
        assert.match(c.reply, /La central confirmó la dirección ✅/);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);

        await c.press(order.CONFIRM_BUTTON_ID);
        const [trip] = await allTrips();
        assert.equal(trip.deliveryFee, 8_000, "se cobra el precio del asesor");
      });

      it("el asesor dice que la dirección no es válida: se le pide corregirla y el bot vuelve a atender", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "not_found" });
        const c = chat();
        await c.say("pedido", understood([complete({ barrio: "Ciudad Jardín" })]));
        const row = await c.conversation();
        await advisor.answerAdvisorQuery(row.id, [{ indice: 0, valida: false }]);
        await assertNotEscalated(c);
        assert.match(c.reply, /La central no encuentra «Calle 10 # 5-20»/);
        assert.equal((await c.draft())?.entregas[0].cotizacion, null);
        assert.equal((await c.draft())?.consultaAsesor, null);
      });
    });

    describe("borde de zona (askCoverage)", () => {
      // Un cuadrado de ~2,2 km alrededor de la recogida; el borde norte está en 3.47.
      const ring = [
        { lat: 3.43, lng: -76.55 },
        { lat: 3.43, lng: -76.51 },
        { lat: 3.47, lng: -76.51 },
        { lat: 3.47, lng: -76.55 },
      ];
      /** 20 m al norte del borde: fuera, pero a menos de 30 m. */
      const EDGE = { lat: 3.47018, lng: -76.53 };
      /** Lejos de toda zona. */
      const OUTSIDE = { lat: 3.6, lng: -76.53 };

      it("cerca del borde: pregunta a la central, conserva el pedido y guarda lo que costaría", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: EDGE, neighborhood: "El Límite" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await assertEscalated(c, /^Consulta de cobertura: «Calle 10 # 5-20» \(a \d+ m de «Ciudad Jardín»\) queda fuera de las zonas de servicio, cerca del borde\. ¿Se hace\?$/, "kept");
        assert.match(c.reply, /Déjame confirmar con la central si llegamos hasta El Límite/);
        const draft = await c.draft();
        assert.equal(draft?.consultaAsesor?.motivo, "cobertura");
        assert.deepEqual(draft?.consultaAsesor?.entregas, [0]);
        assert.equal(draft?.consultaAsesor?.cobertura?.[0].zona, "Ciudad Jardín");
        assert.ok((draft?.consultaAsesor?.cobertura?.[0].metros ?? 999) <= 100);
        assert.ok((draft?.consultaAsesor?.cobertura?.[0].precio ?? 0) > 0);
        assert.equal(draft?.entregas[0].cotizacion, null, "no se cotiza hasta que la central decida");
      });

      it("la central dice que sí (advisor.ts): se retoma con el precio de la tabla y se puede confirmar", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: EDGE, neighborhood: "El Límite" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        const proposed = (await c.draft())!.consultaAsesor!.cobertura![0].precio;
        await advisor.answerAdvisorQuery((await c.conversation()).id, [{ indice: 0, valida: true, precio: proposed }]);
        await assertNotEscalated(c);
        assert.match(c.reply, /Confirmé con la central: sí llegamos ✅/);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
        await c.press(order.CONFIRM_BUTTON_ID);
        assert.equal((await allTrips())[0].deliveryFee, proposed);
      });

      it("la central dice que no: el restaurante recibe el «no hay domicilio», el pedido se descarta y el bot vuelve a atender", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: EDGE, neighborhood: "El Límite" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await advisor.answerAdvisorQuery((await c.conversation()).id, [{ indice: 0, valida: false }]);
        await assertNotEscalated(c);
        assert.match(c.reply, /no manejamos domicilio/);
        assert.equal(await c.draft(), null);
        assert.equal((await allTrips()).length, 0);
      });

      it("ubicada solo por un nombre y fuera de zona: no dice «no llegamos», pregunta a la central (Santa Clara de Colseguros)", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Unidad Los Almendros", { kind: "found", location: OUTSIDE, neighborhood: "Lejos", byName: true });
        const c = chat();
        await c.say("pedido", understood([complete({ direccionEntrega: "Unidad Los Almendros" })]));
        assert.doesNotMatch(c.reply, /no manejamos domicilio/);
        await assertEscalated(c, /Unidad Los Almendros/, "kept");
        assert.equal((await c.draft())?.consultaAsesor?.entregas?.[0], 0);
      });

      it("entre varios lugares con el mismo nombre tomó el más cercano: lo muestra con ❓ y el lugar del mapa", async () => {
        await registered();
        geocodes.set("Unidad Los Almendros", { kind: "found", location: NEAR, byName: true, guessed: true, place: "Conjunto Residencial Los Almendros, Cra 9 #8-76" });
        const c = chat();
        await c.say("pedido", understood([complete({ direccionEntrega: "Unidad Los Almendros", detalleDireccion: "Torre 2 apto 608" })]));
        assert.match(c.reply, /📍 Unidad Los Almendros · Torre 2 apto 608 ❓/);
        assert.match(c.reply, /🗺️ En el mapa: Conjunto Residencial Los Almendros, Cra 9 #8-76/);
      });

      it("fuera y lejos NO es una consulta: no hay servicio, sin escalar", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: OUTSIDE, neighborhood: "Lejos" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await assertNotEscalated(c);
        assert.match(c.reply, /hasta Lejos no manejamos domicilio/);
        assert.equal(await c.draft(), null, "no queda nada por pedir");
        assert.equal((await c.conversation()).draft, null);
        assert.equal((await allTrips()).length, 0);
      });

      it("fuera de zona pero Google la puso con otra placa: no se rechaza, la revisa la central (Calle 46 # 120-36, 10/12)", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: OUTSIDE, neighborhood: "Lejos", otherPlate: true });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.doesNotMatch(c.reply, /no manejamos domicilio/);
        await assertEscalated(c, /^Consulta de dirección:/, "kept");
      });
    });

    describe("horario por zona", () => {
      const ring = [
        { lat: 3.43, lng: -76.55 },
        { lat: 3.43, lng: -76.51 },
        { lat: 3.47, lng: -76.51 },
        { lat: 3.47, lng: -76.55 },
      ];
      const INSIDE = { lat: 3.45, lng: -76.53 };
      /** Las 15:00 en Cali, como el reloj de estas pruebas. */
      const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 10, h + 5, m));

      it("la zona está cerrada a esa hora: le dice el horario, no la toma y no escala", async () => {
        await registered();
        await createServiceZone({ name: "Pance", ring, barrioCode: null, fareAdjustment: 0, opensAt: "06:00", closesAt: "14:00" });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "Pance" });
        const c = chat();
        await c.say("pedido", understood([complete()]), { at: at(15, 0) });
        await assertNotEscalated(c);
        assert.equal(c.reply, "Qué pena, a esta hora no puedo tomar ese domicilio. A Pance llegamos de 06:00 a 14:00.");
        assert.equal(await c.draft(), null);
        assert.equal((await allTrips()).length, 0);
      });

      it("abierta: sigue normal; si cierra antes de confirmar, ya no se pide", async () => {
        await registered();
        await createServiceZone({ name: "Pance", ring, barrioCode: null, fareAdjustment: 0, opensAt: "06:00", closesAt: "15:05" });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "Pance" });
        const c = chat();
        await c.say("pedido", understood([complete()]), { at: at(15, 0) });
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
        await c.press(order.CONFIRM_BUTTON_ID, { at: at(15, 10) });
        assert.match(c.reply, /A Pance llegamos de 06:00 a 15:05\./);
        assert.equal((await allTrips()).length, 0);
      });

      it("una zona sin horario dentro de otra con horario: manda la más pequeña que tenga horario", async () => {
        await registered();
        await createServiceZone({ name: "Cali", ring: ring.map((p) => ({ lat: p.lat + (p.lat > 3.45 ? 0.05 : -0.05), lng: p.lng + (p.lng > -76.53 ? 0.05 : -0.05) })), barrioCode: null, fareAdjustment: 0, opensAt: "06:00", closesAt: "14:00" });
        await createServiceZone({ name: "Pance", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "Pance" });
        const c = chat();
        await c.say("pedido", understood([complete()]), { at: at(15, 0) });
        assert.match(c.reply, /A Cali llegamos de 06:00 a 14:00\./);
      });
    });

    describe("reglas de precio restaurante → zona", () => {
      const ring = [
        { lat: 3.43, lng: -76.55 },
        { lat: 3.43, lng: -76.51 },
        { lat: 3.47, lng: -76.51 },
        { lat: 3.47, lng: -76.55 },
      ];
      const INSIDE = { lat: 3.45, lng: -76.53 };

      it("con una regla de ese restaurante a la zona, cobra su precio y el viaje guarda la regla", async () => {
        const restaurant = await registered();
        const zone = await createServiceZone({ name: "Villa Fátima", ring, barrioCode: null, fareAdjustment: 1_000 });
        const saved = await saveFareRule(null, { restaurantIds: [restaurant.id], zoneIds: [zone.id], price: 9_000 });
        assert.ok("rule" in saved);
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "Villa Fátima" });
        const c = chat();
        const trip = await placeOrder(c);
        assert.equal(trip.deliveryFee, 9_000);
        assert.equal(trip.fareRuleName, "Pizza Nona → Villa Fátima");
        assert.equal(trip.fareAdjustment, 1_000, "el ajuste queda como referencia");
      });

      it("de otro restaurante a la misma zona, la tabla por km de siempre", async () => {
        await registered();
        const other = await createRestaurant({ name: "Arepas Doña Luz", phone: "573009999999", knownPickupAddress: "Calle 1", knownPickupLocation: PICKUP });
        const zone = await createServiceZone({ name: "Villa Fátima", ring, barrioCode: null, fareAdjustment: 0 });
        await saveFareRule(null, { restaurantIds: [other.id], zoneIds: [zone.id], price: 9_000 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "Villa Fátima" });
        const trip = await placeOrder(chat());
        assert.notEqual(trip.deliveryFee, 9_000);
        assert.equal(trip.fareRuleName, null);
      });
    });

    describe("torre y apto por el punto", () => {
      const ring = [
        { lat: 3.43, lng: -76.55 },
        { lat: 3.43, lng: -76.51 },
        { lat: 3.47, lng: -76.51 },
        { lat: 3.47, lng: -76.55 },
      ];
      const INSIDE = { lat: 3.45, lng: -76.53 };

      it("zona «solo unidades»: los pide aunque el mensaje no diga conjunto, y con «es una casa» sigue sin ellos", async () => {
        await registered();
        await createServiceZone({ name: "Villa Fátima", ring, barrioCode: null, fareAdjustment: 0, onlyUnits: true });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "Villa Fátima" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.match(c.reply, /¿me pasas la torre y el apartamento\?/);
        assert.match(c.reply, /🏢 Esa dirección parece de un conjunto o edificio\./);
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.NOT_A_UNIT_BUTTON_ID]);
        await c.say("no es unidad, es una casa", understood([complete()]));
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
        assert.equal((await c.draft())?.entregas[0].noEsUnidad, true);
      });

      it("a un punto donde ya se entregó con torre y apto, los pide aunque no esté en una zona de unidades", async () => {
        await registered();
        const c = chat();
        await placeOrder(c, { detalleDireccion: "Torre 2 apto 301", esConjunto: true });
        await c.say("otro pedido", understood([complete({ nombreCliente: "Luis Paz", telefonoCliente: "3009876543" })]));
        assert.match(c.reply, /la torre y el apartamento/);
        assert.equal((await c.draft())?.entregas[0].pideUnidad, "historial");
      });

      it("si Google dice que el punto es de unidades, los pide", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: INSIDE, neighborhood: "El Ingenio", unit: true });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.match(c.reply, /la torre y el apartamento/);
        assert.equal((await c.draft())?.entregas[0].pideUnidad, "mapa");
      });

      it("sin zona de unidades ni pedidos anteriores, una casa pasa sin pedirlos", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      });
    });

    describe("falla de ubicación de la recogida (escalateLocationDown)", () => {
      it("Google no responde al ubicar la recogida: pasa a la central con el borrador", async () => {
        const c = chat();
        geocodes.set("Calle 5 # 38-10", { kind: "failed" });
        await c.say("Calle 5 # 38-10; domi a Calle 10 # 5-20", understood([complete()], { origen: "Calle 5 # 38-10" }));
        await assertEscalated(c, "No se pudo ubicar la dirección: Google no respondió o no está configurado.", "kept");
        assert.match(c.reply, /Ya le paso tu pedido a la central/);
      });
    });

    describe("cambio de dirección de un pedido ya creado", () => {
      it("citando el pedido con otra dirección: escala (la central lo resuelve) y limpia el borrador", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("mejor a la Carrera 8 # 9-10", understood([delivery({ direccionEntrega: "Carrera 8 # 9-10" })]), { replyTo: trip.sourceWaMessageId });
        await assertEscalated(c, `Pidió cambiar la dirección del pedido ${trip.code}, que ya estaba creado.`, "cleared");
        assert.equal(c.reply, ESCALATION_MESSAGE);
        assert.equal((await allTrips())[0].deliveryAddress, "Calle 10 # 5-20", "el viaje no se toca");
      });

      it("citando un pedido ya creado (el «entregado» de antes) y mandando otra dirección sin decir que cambia: es un pedido nuevo, no pasa a la central (Delicias, 21/12)", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("Carrera 8 # 9-10 Ana 3009998877", understood([delivery({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Ana", telefonoCliente: "3009998877" })]), { replyTo: trip.sourceWaMessageId });
        await assertNotEscalated(c);
        assert.match(c.reply, /Serían \$ 5\.000/, "se cotiza como pedido nuevo");
        assert.equal((await allTrips())[0].deliveryAddress, "Calle 10 # 5-20", "el pedido de antes no se toca");
      });
    });

    describe("«Listo», «Ok» y «?» con una pregunta abierta (21/12)", () => {
      const A = { direccionEntrega: "Carrera 94A # 48-56", nombreCliente: "Marta", telefonoCliente: "3162326645" };

      it("«Listo» contestando «¿en cuánto tiempo está listo?»: la comida ya está lista, se pide confirmar (Panadería la Fortaleza)", async () => {
        await registered();
        const c = chat();
        await c.say("Carrera 94A # 48-56 Marta 3162326645", understood([delivery(A)]));
        assert.match(c.reply, /¿En cuánto tiempo está listo/);
        await c.say("Listo", understood([delivery(A)]));
        assert.match(c.reply, /confírmame los datos/i);
        assert.equal((await c.draft())?.entregas[0].listoEnMinutos, 0);
        await assertNotEscalated(c);
      });

      it("«Ok» y un 👍 con la pregunta abierta: no se contesta ni cuentan como intento, aunque lleguen tres seguidos", async () => {
        await registered();
        const c = chat();
        await c.say("Carrera 94A # 48-56 Marta 3162326645", understood([delivery(A)]));
        const sent = outbox.length;
        for (const t of ["Ok", "👍", "Okey"]) await c.say(t, understood([]));
        assert.equal(outbox.length, sent, "no contesta");
        assert.equal((await c.conversation()).failedAttempts, 0);
        await assertNotEscalated(c);
        assert.equal((await c.draft())?.entregas[0].direccionEntrega, A.direccionEntrega, "el pedido sigue armado");
      });

      it("«?» repite la pregunta sin regañar y sin acercarlo a la central", async () => {
        await registered();
        const c = chat();
        await c.say("Carrera 94A # 48-56 Marta 3162326645", understood([delivery(A)]));
        for (let i = 0; i < 3; i++) {
          await c.say("?", understood([]));
          assert.equal(c.reply, "¿En cuánto tiempo está listo el pedido?");
        }
        await assertNotEscalated(c);
      });
    });

    describe("cancelar un pedido ya creado", () => {
      const cancel = { byModel: true, byText: true };

      /** Lo que el bot pregunta antes de cancelar: dos botones, ninguno cancela por sí solo. */
      function assertAsked(c: ReturnType<typeof chat>, code: string) {
        assert.match(c.reply, new RegExp(`^¿Confirmas que quieres cancelar el ${code}\\?`));
        assert.deepEqual(c.replyButtons.map((b) => b.title), ["Sí, cancelar", "No, mantenerlo"]);
      }

      it("«me lo cancelas?» no cancela: pregunta con botones y el pedido sigue abierto", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("ahn no se demora mucho me lo cancelas ?", understood([], { cancel }));
        await assertNotEscalated(c);
        assertAsked(c, trip.code);
        assert.match(c.reply, /Si confirmas, se cancela y le aviso al domiciliario/);
        assert.notEqual((await allTrips())[0].status, "cancelled");
      });

      it("«Sí, cancelar» y la moto no lo ha recogido: se cancela, sin cobro y sin pasar a la central", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("me lo cancelas ?", understood([], { cancel }));
        await c.press(c.replyButtons[0].id);
        await assertNotEscalated(c);
        assert.equal(c.reply, `❌ Tu pedido ${trip.code} quedó cancelado.`);
        const [after] = await allTrips();
        assert.equal(after.status, "cancelled");
        assert.equal(after.cancelReason, "Lo pidió el restaurante");
        assert.equal(after.cancelFee, null);
      });

      it("«No, mantenerlo»: el pedido sigue en pie", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("el cliente quiere cancelar por demora", understood([], { cancel }));
        await c.press(c.replyButtons[1].id);
        assert.equal(c.reply, `Listo, el ${trip.code} sigue en pie 👍`);
        await assertNotEscalated(c);
        assert.notEqual((await allTrips())[0].status, "cancelled");
      });

      it("el caso de Fruty Lovers: pide cancelar y después escribe «No cancelar»: nada se cancela", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("El cliente quiere cancelar por demora an pasado 20 minutos", understood([], { cancel }));
        assertAsked(c, trip.code);
        await c.raw((head) => ({ ...head, kind: "text", text: "No cancelar" }));
        assert.equal(c.reply, `Listo, el ${trip.code} sigue en pie 👍`);
        assert.notEqual((await allTrips())[0].status, "cancelled");
      });

      it("responde la pregunta escribiendo «sí»: se cancela", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("cancélalo", understood([], { cancel }), { replyTo: trip.sourceWaMessageId });
        await c.raw((head) => ({ ...head, kind: "text", text: "Sí, cancélalo" }));
        assert.equal(c.reply, `❌ Tu pedido ${trip.code} quedó cancelado.`);
        assert.equal((await allTrips())[0].status, "cancelled");
      });

      it("un «sí» o un «no» sin pregunta de cancelar pendiente no toca ningún pedido", async () => {
        await registered();
        const c = chat();
        await placeOrder(c);
        await c.say("no", understood([]));
        assert.equal((await allTrips())[0].status === "cancelled", false);
        await c.say("sí", understood([]));
        assert.equal((await allTrips())[0].status === "cancelled", false);
      });

      it("«Sí, cancelar» con un pedido que ya se entregó: se lo dice y no cancela", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await c.say("me lo cancelas ?", understood([], { cancel }));
        await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
        await c.press(c.replyButtons[0].id);
        assert.equal(c.reply, `El pedido ${trip.code} ya estaba entregado ✅`);
        assert.equal((await allTrips())[0].status, "delivered");
      });

      it("con moto asignada que va a recogerlo: al confirmar se cancela y a la moto le llega que no vaya", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        const courier = await createCourier({ name: "Jhon", status: "available" });
        assert.ok(await assignTripTo(trip.id, courier.id));
        // Ya se le mandó el pedido.
        await db.update(schema.assignments).set({ notifiedAt: new Date() }).where(eq(schema.assignments.tripId, trip.id));
        await c.say("me lo cancelas porfa", understood([], { cancel }));
        assert.equal((await allTrips())[0].status === "cancelled", false, "antes de confirmar no se cancela");
        assert.ok(!outbox.some((m) => m.phone === courier.phone && /no vayas a recogerlo/.test(m.text)), "a la moto no se le avisa todavía");
        await c.press(c.replyButtons[0].id);
        await assertNotEscalated(c);
        assert.equal((await allTrips())[0].status, "cancelled");
        assert.ok(outbox.some((m) => m.phone === courier.phone && /no vayas a recogerlo/.test(m.text)), "avisa a la moto");
      });

      it("si la moto ya lo recogió: la pregunta lo advierte y, al confirmar, pasa a la central; el viaje no se toca", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        const courier = await createCourier({ name: "Jhon", status: "available" });
        assert.ok(await assignTripTo(trip.id, courier.id));
        await db.update(schema.assignments).set({ pickedUpAt: new Date() }).where(eq(schema.assignments.tripId, trip.id));
        await c.say("me lo cancelas ?", understood([], { cancel }));
        assertAsked(c, trip.code);
        assert.match(c.reply, /ya lo recogió/);
        await assertNotEscalated(c);
        await c.press(c.replyButtons[0].id);
        await assertEscalated(c, `Pidió cancelar el pedido ${trip.code}.`, "cleared");
        assert.match(c.reply, new RegExp(`El domiciliario ya recogió el ${trip.code}: le paso a la central para coordinar la devolución`));
        assert.notEqual((await allTrips())[0].status, "cancelled");
      });

      it("nombrándolo por su código, aunque tenga otro abierto: al confirmar cancela ese y el otro sigue", async () => {
        await registered();
        const c = chat();
        const first = await placeOrder(c);
        const second = await placeOrder(c, { direccionEntrega: "Carrera 8 # 9-10" });
        await c.say(`cancelame el ${first.code}`, understood([], { cancel: { byModel: false, byText: true } }));
        assertAsked(c, first.code);
        await c.press(c.replyButtons[0].id);
        await assertNotEscalated(c);
        const byId = new Map((await allTrips()).map((t) => [t.id, t.status]));
        assert.equal(byId.get(first.id), "cancelled");
        assert.notEqual(byId.get(second.id), "cancelled");
      });

      it("con varios abiertos y sin decir cuál: la central los ve todos en el motivo", async () => {
        await registered();
        const c = chat();
        const a = await placeOrder(c);
        const b = await placeOrder(c, { direccionEntrega: "Carrera 8 # 9-10" });
        await c.say("cancela el pedido", understood([], { cancel }));
        await assertEscalated(c, `Pidió cancelar un pedido sin decir cuál: tiene abiertos ${b.code} y ${a.code}.`, "cleared");
        assert.match(c.reply, new RegExp(`Tienes abiertos ${b.code} y ${a.code}: le paso a la central`));
      });

      it("sin pedidos abiertos: se lo dice, no escala", async () => {
        await registered();
        const c = chat();
        await c.say("cancela el pedido", understood([], { cancel }));
        assert.equal(c.reply, "No tienes pedidos en curso para cancelar 🤔");
        await assertNotEscalated(c);
      });

      it("citando un pedido ya entregado: se lo dice, no escala", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
        await c.say("cancélalo", understood([], { cancel }), { replyTo: trip.sourceWaMessageId });
        assert.equal(c.reply, `El pedido ${trip.code} ya estaba entregado ✅`);
        await assertNotEscalated(c);
      });

      it("con un pedido a medio armar y sin nombrar uno creado, sigue armando (no escala)", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete(), complete({ direccionEntrega: "Carrera 8 # 9-10" })]));
        await c.say("cancela la 2", understood([complete(), complete({ direccionEntrega: "Carrera 8 # 9-10" })], { quitar: [2], cancel }));
        await assertNotEscalated(c);
      });
    });

    describe("confuso, pide una persona y tarifas", () => {
      it("datos confusos o pide hablar con una persona: escala y limpia el borrador", async () => {
        await registered();
        const c = chat();
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        assert.ok(await c.draft());
        await c.say("quiero hablar con alguien", understood([], { confused: true }));
        await assertEscalated(c, "El restaurante dio datos confusos o pidió hablar con una persona.", "cleared");
        assert.equal(c.reply, ESCALATION_MESSAGE);
      });

      it("pedido para otro día: lo cotiza sin pedir el tiempo y no pasa a la central", async () => {
        await registered();
        const c = chat();
        await c.say("Para mañana a las 4:40 pm, Calle 9 # 40-10", understood([delivery({ direccionEntrega: "Calle 9 # 40-10" })], { otherDay: true }));
        await assertNotEscalated(c);
        assert.match(c.reply, /\$/);
        assert.match(c.reply, /otro día/);
        assert.doesNotMatch(c.reply, /cuánto tiempo/);
      });

      it("pedido para otro día ya cotizado: al pedir que lo programen pasa a la central con lo que escribió", async () => {
        await registered();
        const c = chat();
        await c.say("Para mañana a las 4:40 pm, Calle 9 # 40-10", understood([delivery({ direccionEntrega: "Calle 9 # 40-10" })], { otherDay: true }));
        await c.say("sí, programarlo", understood([]));
        await assertEscalated(c, /^Pedido para otro día: «Para mañana a las 4:40 pm/, "cleared");
        assert.equal(c.reply, OTHER_DAY_MESSAGE);
      });

      it("un pedido de hoy en curso y otro para otro día: no se juntan (17/12)", async () => {
        await registered();
        const c = chat();
        const today = { direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Ana", telefonoCliente: "3001234567" };
        await c.say("Calle 10 # 5-20 / Ana / 3001234567", understood([delivery(today)]));
        assert.match(c.reply, /¿En cuánto tiempo está listo/);
        await c.say("Para mañana a las 3:30 pm, Calle 9 # 40-10 / Luis / 3007654321", understood([delivery({ direccionEntrega: "Calle 9 # 40-10", nombreCliente: "Luis", telefonoCliente: "3007654321" })], { otherDay: true }));
        assert.equal(c.reply, OTHER_DAY_APART_NOTE);
        await assertNotEscalated(c);
        const draft = normalizeDraft(await c.draft());
        assert.equal(draft.entregas.length, 1, "el de otro día no entra al borrador");
        assert.equal(draft.entregas[0].direccionEntrega, "Calle 10 # 5-20");
        assert.ok(!draft.otroDia && !draft.soloPrecio, "el de hoy sigue siendo un pedido, no una cotización");
        // El de hoy sigue su camino con normalidad.
        await c.say("en 10", understood([delivery({ ...today, listoEnMinutos: 10 })]));
        assert.match(c.reply, /confírmame los datos/i);
      });

      it("si el texto no nombra otro día, el modelo solo no basta para pasarlo a la central", async () => {
        await registered();
        const c = chat();
        await c.say("Calle 10 # 5-20", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { otherDay: true }));
        await assertNotEscalated(c);
      });

      it("confuso con un pedido abierto, aun fuera de horario: sí escala (lo ya confirmado se atiende)", async () => {
        await registered();
        const c = chat();
        await placeOrder(c);
        await c.say("el domi no ha llegado", understood([], { confused: true }), { at: new Date(CLOSED_AT) });
        await assertEscalated(c, /datos confusos o pidió hablar con una persona/, "cleared");
      });

      it("encargo (le compran o le traen algo): no cotiza, escala con su motivo y le confirma al restaurante", async () => {
        await registered();
        const c = chat();
        await c.say("Necesito un domi", understood([delivery({})], { intent: "pedir" }));
        await c.say(
          "necesito que me compren un queso tajado en la salsamentaria ciudadela",
          understood([delivery({ direccionEntrega: "Salsamentaria Ciudadela" })], { intent: "pedir", errand: { byModel: true, byText: true } }),
        );
        await assertEscalated(c, "Encargo: «necesito que me compren un queso tajado en la salsamentaria ciudadela»", "cleared");
        assert.equal(c.reply, ERRAND_RECEIVED_MESSAGE);
        assert.equal((await allTrips()).length, 0, "no crea ningún viaje");
        assert.ok(!outbox.some((m) => /\$/.test(m.text ?? "")), "no le cotizó la tienda como si fuera una entrega");
      });

      it("encargo visto solo por la red de seguridad en código: igual escala", async () => {
        await registered();
        const c = chat();
        await c.say("Me traes 30 envases k1 porfis", understood([], { errand: { byModel: false, byText: true } }));
        await assertEscalated(c, /^Encargo: «Me traes 30 envases k1 porfis»$/, "cleared");
      });

      it("tabla de tarifas vacía: no hay con qué cotizar, escala y avisa dónde llenarla", async () => {
        await registered();
        await db.delete(schema.settings);
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await assertEscalated(c, "La tabla de tarifas por km está vacía: no hay con qué cotizar. Llénala en el portal (Tarifas).", "cleared");
        assert.equal(c.reply, ESCALATION_MESSAGE);
        assert.equal((await allTrips()).length, 0);
      });
    });
  });

  describe("lo que NO debe escalar", () => {
    describe("fuera de horario", () => {
      it("sin pedidos abiertos: se avisa una vez, se descarta lo armado y el chat no pasa a la central", async () => {
        await registered();
        const c = chat();
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        assert.ok(await c.draft());
        await c.say("pedido", understood([complete()]), { at: new Date(CLOSED_AT) });
        assert.match(c.reply, /A esta hora ya no recibimos servicios/);
        assert.match(c.reply, /Te esperamos mañana desde las 10:00\./, "de madrugada se espera para el día siguiente");
        await assertNotEscalated(c);
        const row = await c.conversation();
        assert.equal(row.draft, null, "se descarta lo que estaba a medio armar");
        assert.equal(row.failedAttempts, 0);
        assert.ok(row.closedNoticeAt, "queda registrado que ya se avisó");
        assert.equal((await allTrips()).length, 0);
      });

      it("antes de abrir, por la mañana, el aviso dice «hoy»", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete()]), { at: new Date(MORNING_AT) });
        assert.match(c.reply, /Te esperamos hoy desde las 10:00\./);
        await assertNotEscalated(c);
      });

      it("si sigue escribiendo esa misma noche, el aviso no se repite", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete()]), { at: new Date(CLOSED_AT) });
        const before = outbox.length;
        await c.say("¿hola?", understood([complete()]), { at: new Date(CLOSED_AT + 60_000) });
        assert.equal(outbox.length, before);
        await assertNotEscalated(c);
      });

      it("confirmar con el botón pasada la hora límite: aviso de fuera de horario, sin crear viaje", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([complete()]));
        await c.press(order.CONFIRM_BUTTON_ID, { at: new Date(CLOSED_AT) });
        assert.match(c.reply, /ya no recibimos servicios/);
        assert.equal((await allTrips()).length, 0);
        await assertNotEscalated(c);
      });

      it("un encargo sin pedidos abiertos: es fuera de horario, no escala", async () => {
        await registered();
        const c = chat();
        await c.say("me compran 2 bolsas de hielo en el D1", understood([], { errand: { byModel: true, byText: true } }), { at: new Date(CLOSED_AT) });
        assert.match(c.reply, /A esta hora ya no recibimos servicios/);
        await assertNotEscalated(c);
      });

      it("datos confusos sin pedidos abiertos: es fuera de horario, no escala", async () => {
        await registered();
        const c = chat();
        await c.say("¿?", understood([], { confused: true }), { at: new Date(CLOSED_AT) });
        assert.match(c.reply, /ya no recibimos servicios/);
        await assertNotEscalated(c);
      });

      it("preguntar el estado de un pedido abierto se atiende aunque ya hayan cerrado", async () => {
        await registered();
        const c = chat();
        await placeOrder(c);
        const before = outbox.length;
        await c.say("¿ya llegó el domi?", understood([], { query: "estado" }), { at: new Date(CLOSED_AT) });
        assert.ok(outbox.length > before);
        assert.ok(!/ya no recibimos servicios/.test(c.reply));
        await assertNotEscalated(c);
      });

      it("la hora límite propia del restaurante manda sobre la de la agencia", async () => {
        await createRestaurant({ name: "Pizza Nona", phone: PHONE, knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: PICKUP, orderDeadline: "14:00" });
        const c = chat();
        // 3 p. m.: abierto para la agencia (hasta 23:30), cerrado para este restaurante (14:00).
        await c.say("pedido", understood([complete()]));
        assert.match(c.reply, /ya no recibimos servicios/);
      });
    });

    describe("fuera de zona (coverage.kind === «fuera»)", () => {
      const ring = [
        { lat: 3.43, lng: -76.55 },
        { lat: 3.43, lng: -76.51 },
        { lat: 3.47, lng: -76.51 },
        { lat: 3.47, lng: -76.55 },
      ];

      it("una entrega fuera y lejos: no se cotiza ni se escala, solo se le dice que no hay servicio", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: { lat: 3.6, lng: -76.53 }, neighborhood: "Lejos" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.match(c.reply, /Qué pena, pero hasta Lejos no manejamos domicilio/);
        await assertNotEscalated(c);
        assert.equal((await c.conversation()).draft, null);
        assert.equal((await allTrips()).length, 0);
      });

      it("dos entregas, una fuera: la otra sigue y se cotiza con el aviso", async () => {
        await registered();
        await createServiceZone({ name: "Ciudad Jardín", ring, barrioCode: null, fareAdjustment: 0 });
        geocodes.set("Calle lejos", { kind: "found", location: { lat: 3.6, lng: -76.53 }, neighborhood: "Lejos" });
        const c = chat();
        await c.say("dos", understood([complete({ direccionEntrega: "Calle 10 # 5-20" }), complete({ direccionEntrega: "Calle lejos", nombreCliente: "Luis" })]));
        await assertNotEscalated(c);
        assert.match(c.reply, /hasta Calle lejos no manejamos domicilio/);
        assert.match(c.reply, /Serían \$ ?5\.000/);
        assert.equal((await c.draft())?.entregas.length, 1);
        await c.press(order.CONFIRM_BUTTON_ID);
        assert.equal((await allTrips()).length, 1);
      });

      it("sin zonas marcadas no se restringe nada", async () => {
        await registered();
        geocodes.set("Calle 10 # 5-20", { kind: "found", location: { lat: 3.6, lng: -76.53 }, neighborhood: "Lejos" });
        const c = chat();
        await c.say("pedido", understood([complete()]));
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      });
    });

    describe("falla técnica de OpenAI del lado del restaurante", () => {
      it("responde el mensaje técnico, conserva el borrador y no suma intentos", async () => {
        await registered();
        const c = chat();
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        await c.say("y?", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        const attempts = (await c.conversation()).failedAttempts;
        assert.equal(attempts, 1);
        const draftBefore = await c.conversation().then((r) => r.draft);

        await c.say("Marta, 3001234567", understood([], { failed: true }));
        assert.match(c.reply, /Tuve un problema técnico leyendo tu mensaje/);
        assert.match(c.reply, /No se perdió nada de lo que ya me diste/);
        const row = await c.conversation();
        assert.deepEqual(row.draft, draftBefore, "el borrador queda exactamente como estaba");
        assert.equal(row.failedAttempts, attempts, "no suma un intento");
        await assertNotEscalated(c);
      });

      it("si falla dos veces seguidas (OpenAI sin crédito, 4/12), pasa a la central con el borrador intacto", async () => {
        await registered();
        const c = chat();
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        const draftBefore = await c.conversation().then((r) => r.draft);
        await c.say("Humberto", understood([], { failed: true }));
        await assertNotEscalated(c);
        await c.say("Humberto", understood([], { failed: true }));
        const row = await c.conversation();
        assert.equal(row.botPaused, true);
        assert.match(row.escalationReason ?? "", /no pudo leer dos mensajes seguidos/);
        assert.deepEqual(row.draft, draftBefore, "la central ve lo que ya se tenía");
        assert.equal(outbox.filter((m) => /problema técnico/.test(m.text)).length, 1, "no le pide reenviar dos veces");
      });

      it("una falla suelta en medio no escala: lo que cuenta es seguida", async () => {
        await registered();
        const c = chat();
        await c.say("pedido", understood([], { failed: true }));
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        await c.say("pedido", understood([], { failed: true }));
        await assertNotEscalated(c);
      });

      it("pasada la falla, el pedido sigue donde iba", async () => {
        await registered();
        const c = chat();
        await c.say("calle", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
        await c.say("datos", understood([], { failed: true }));
        await c.say("Marta, 3001234567, en 10", understood([complete()]));
        assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      });
    });
  });

  // -------------------------------------------------------------------------
  // docs/CONVERSACIONES-REALES.md: cada conversación, un caso
  // -------------------------------------------------------------------------
  describe("¿en qué va el pedido? y reclamos por demora", () => {
    /** Un pedido confirmado y asignado a Jhon; `patch` marca en qué va. */
    async function onTheWay(c: ReturnType<typeof chat>, patch: Partial<typeof schema.assignments.$inferInsert> = {}) {
      const trip = await placeOrder(c);
      const courier = await createCourier({ name: "Jhon", status: "available" });
      assert.ok(await assignTripTo(trip.id, courier.id), "se asigna");
      if (Object.keys(patch).length) await db.update(schema.assignments).set(patch).where(eq(schema.assignments.tripId, trip.id));
      return trip;
    }

    it("con dos pedidos en curso, «¿qué pasó con mi domicilio?» pregunta por cuál, con un botón por pedido (#40)", async () => {
      await registered();
      const c = chat();
      const first = await placeOrder(c, { direccionEntrega: "Calle 10 # 5-20" });
      const second = await placeOrder(c, { direccionEntrega: "Carrera 80 # 12-30", nombreCliente: "Ana", telefonoCliente: "3007654321" });
      await c.say("qué pasó con mi domicilio", understood([], { query: "estado" }));
      assert.match(c.reply, /^¿Por cuál pedido preguntas\? 🤔/);
      assert.deepEqual(c.replyButtons.map((b) => [b.id, b.title]), [
        [`estado:${first.id}`, first.code],
        [`estado:${second.id}`, second.code],
      ]);
      await c.press(`estado:${second.id}`);
      assert.equal(c.reply, `✅ ${second.code}: confirmado, ya estamos buscando el domiciliario 🛵`);
      await assertNotEscalated(c);
    });

    it("va a recoger: lo dice con el tiempo estimado, no un «confirmado» fijo", async () => {
      await registered();
      const c = chat();
      const trip = await onTheWay(c, { seenAt: new Date() });
      await db.update(schema.couriers).set({ lat: 3.43, lng: -76.53, locationUpdatedAt: new Date() }).where(eq(schema.couriers.name, "Jhon"));
      await c.say("ya viene en camino ?", understood([], { query: "estado" }));
      assert.match(c.reply, new RegExp(`^🛵 ${trip.code}: Jhon va en camino a recogerlo\\. Estará ahí en unos \\d+ minutos\\.$`));
      await assertNotEscalated(c);
    });

    describe("con la hora que se le prometió (docs/TIEMPOS-Y-RUTA.md)", () => {
      const hhmm = (d: Date) => d.toLocaleTimeString("es-CO", { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZone: "America/Bogota" });
      /** La promesa del viaje y dónde recoge, para que el GPS de la moto se pueda medir. */
      const promise = (tripId: number, inMin: number) =>
        db.update(schema.trips).set({ promisedPickupAt: new Date(Date.now() + inMin * 60_000), pickupLocation: { lat: 3.45, lng: -76.53 } }).where(eq(schema.trips.id, tripId));
      const gps = (lat: number) => db.update(schema.couriers).set({ lat, lng: -76.53, locationUpdatedAt: new Date() }).where(eq(schema.couriers.name, "Jhon"));

      it("la moto va a tiempo: repite la hora prometida, sin calcular otro tiempo", async () => {
        await registered();
        const c = chat();
        const trip = await onTheWay(c, { seenAt: new Date() });
        await promise(trip.id, 20);
        await gps(3.44);
        await c.say("ya viene en camino ?", understood([], { query: "estado" }));
        const at = hhmm(new Date(Date.now() + 20 * 60_000));
        assert.match(c.reply, new RegExp(`^🛵 ${trip.code}: Jhon va en camino a recogerlo\\. Sigue en pie: estará ahí a más tardar a las ${at.slice(0, 4)}\\d\\.$`));
        await assertNotEscalated(c);
      });

      it("la moto va a pasarse: dice la hora nueva, cuánto se pasa y pide disculpas", async () => {
        await registered();
        const c = chat();
        const trip = await onTheWay(c, { seenAt: new Date() });
        await promise(trip.id, 5);
        await gps(3.2); // a unos 28 km: no llega en 5 minutos
        await c.say("ya viene en camino ?", understood([], { query: "estado" }));
        assert.match(c.reply, /Va un poco tarde: estará ahí a las \d{2}:\d{2}, unos \d+ min después de lo que te dijimos \(\d{2}:\d{2}\)\. Disculpa la demora\.$/);
      });

      it("«no ha llegado» con la moto yendo a tiempo: repite la hora y pide paciencia, no llama a la central (Insane y Arepalandia, 18/12)", async () => {
        await registered();
        const c = chat();
        const trip = await onTheWay(c, { seenAt: new Date() });
        await promise(trip.id, 20);
        await gps(3.44);
        await c.say("el domiciliario no ha llegado", understood([]));
        assert.match(c.reply, new RegExp(`^🛵 ${trip.code}: Jhon va en camino a recogerlo\\. Sigue en pie: estará ahí a más tardar a las \\d{2}:\\d{2}\\.`));
        assert.match(c.reply, /Gracias por la paciencia/);
        assert.doesNotMatch(c.reply, /central/);
        await assertNotEscalated(c);
      });

      it("una queja con cancelar o con enojo sí pasa a la central, aunque la moto vaya a tiempo", async () => {
        await registered();
        const c = chat();
        const trip = await onTheWay(c, { seenAt: new Date() });
        await promise(trip.id, 20);
        await gps(3.44);
        await c.say("se demora mucho, me va a tocar cancelar por la demora", understood([]));
        assert.match(c.reply, /Ya le aviso a la central/);
        await assertEscalated(c, `Reclama demora: el domiciliario del ${trip.code} no ha llegado. Llámalo y confírmale al restaurante.`, "cleared");
      });

      it("la misma pregunta otra vez se calma con paciencia; a la tercera sí pasa a la central (Fruty Lovers, 18/12)", async () => {
        await registered();
        const c = chat();
        const trip = await onTheWay(c, { seenAt: new Date() });
        await promise(trip.id, 20);
        await gps(3.44);
        await c.say(`cómo va el ${trip.code}`, understood([], { query: "estado" }));
        assert.doesNotMatch(c.reply, /paciencia/);
        await c.say(`cómo va el ${trip.code}`, understood([], { query: "estado" }));
        assert.match(c.reply, /Sigue igual: ya va en camino\. Disculpa la espera/);
        await assertNotEscalated(c);
        await c.say(`cómo va el ${trip.code}`, understood([], { query: "estado" }));
        assert.equal(c.reply, status.REPEATED_STATUS_ACK);
        await assertEscalated(c, status.repeatedStatusReason(trip.code), "cleared");
      });

      it("con la moto a punto de llegar dice «ya está llegando», sin minutos ni disculpas", async () => {
        await registered();
        const c = chat();
        const trip = await onTheWay(c, { seenAt: new Date() });
        await promise(trip.id, 5);
        await db.update(schema.trips).set({ readyAt: new Date() }).where(eq(schema.trips.id, trip.id));
        await gps(3.45);
        await c.say("ya viene en camino ?", understood([], { query: "estado" }));
        assert.equal(c.reply, `🛵 ${trip.code}: Jhon va en camino a recogerlo. Ya está llegando.`);
      });

      it("con un pedido en curso y otros ya entregados, solo habla del que está en curso (Arepalandia, 18/12)", async () => {
        await registered();
        const c = chat();
        const done = await placeOrder(c, { direccionEntrega: "Calle 10 # 5-20" });
        await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, done.id));
        const open = await onTheWay(c, { seenAt: new Date() });
        await promise(open.id, 20);
        await gps(3.44);
        const before = outbox.length;
        await c.say("no ha llegado Jhon", understood([]));
        const said = outbox.slice(before).map((m) => plain(m.text)).join(" | ");
        assert.ok(said.includes(open.code), said);
        assert.ok(!said.includes(done.code), `no lista el entregado: ${said}`);
      });

      it("sin moto todavía, recuerda la hora que se le dijo", async () => {
        await registered();
        const c = chat();
        const trip = await placeOrder(c);
        await promise(trip.id, 12);
        await c.say("qué pasó con mi domicilio", understood([], { query: "estado" }));
        assert.match(c.reply, new RegExp(`^✅ ${trip.code}: confirmado, ya estamos buscando el domiciliario 🛵 Te dijimos que estaría ahí a más tardar a las \\d{2}:\\d{2}\\.$`));
      });
    });

    it("sin GPS reciente de la moto no se inventa un tiempo (A-03, 10/12)", async () => {
      await registered();
      const c = chat();
      const trip = await onTheWay(c, { seenAt: new Date() });
      // La última posición es de hace 40 minutos.
      await db.update(schema.couriers).set({ lat: 3.43, lng: -76.53, locationUpdatedAt: new Date(Date.now() - 40 * 60_000) }).where(eq(schema.couriers.name, "Jhon"));
      await c.say("ya viene en camino ?", understood([], { query: "estado" }));
      assert.equal(c.reply, `🛵 ${trip.code}: Jhon va en camino a recogerlo.`);
    });

    it("ya recogió: va camino al cliente; ya entregó: a qué hora", async () => {
      await registered();
      const c = chat();
      const trip = await onTheWay(c, { seenAt: new Date(), pickedUpAt: new Date() });
      await c.say("dime el estado del pedido", understood([], { query: "estado" }));
      assert.equal(c.reply, `📦 ${trip.code}: Jhon ya lo recogió y va camino al cliente.`);
      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
      await db.update(schema.assignments).set({ deliveredAt: new Date(), deliveryPlace: "customer" }).where(eq(schema.assignments.tripId, trip.id));
      await c.say("ya se entregó?", understood([], { query: "estado" }));
      assert.match(c.reply, new RegExp(`^✅ ${trip.code}: entregado a las`));
    });

    it("«el domiciliario no viene por el pedido aún»: el estado y pasa a la central, aunque el modelo no lo marque como consulta", async () => {
      await registered();
      const c = chat();
      const trip = await onTheWay(c);
      await c.say("el domiciliario no viene por el pedido aun", understood([]));
      assert.equal(c.reply, `🛵 ${trip.code}: Jhon va a recogerlo. Ya le aviso a la central para que lo llame y te confirmamos`);
      await assertEscalated(c, `Reclama demora: el domiciliario del ${trip.code} no ha llegado. Llámalo y confírmale al restaurante.`, "cleared");
    });

    it("si ya lo recogió, «ya se demoró mucho» solo responde en qué va: no hay a quién llamar por la recogida", async () => {
      await registered();
      const c = chat();
      await onTheWay(c, { seenAt: new Date(), pickedUpAt: new Date() });
      await c.say("ya se demoró mucho", understood([], { query: "estado" }));
      assert.match(c.reply, /ya lo recogió y va camino al cliente/);
      await assertNotEscalated(c);
    });
  });

  describe("pedido confirmado que sigue sin moto (reporte del A-68)", () => {
    const pending = async (c: ReturnType<typeof chat>, minutesAgo: number, readyInMinutes: number) => {
      const trip = await placeOrder(c);
      const now = Date.now();
      await db
        .update(schema.trips)
        .set({ createdAt: new Date(now - minutesAgo * 60_000), readyAt: new Date(now + readyInMinutes * 60_000) })
        .where(eq(schema.trips.id, trip.id));
      return trip;
    };

    it("a tiempo: «ya estamos buscando el domiciliario», sin prometer 10-15 minutos ni pasar a la central", async () => {
      await registered();
      const c = chat();
      const trip = await pending(c, 2, 20);
      await c.say("ya viene?", understood([], { query: "estado" }));
      assert.equal(c.reply, `✅ ${trip.code}: confirmado, ya estamos buscando el domiciliario 🛵`);
      await assertNotEscalated(c);
    });

    it("pasada su hora (la misma de la alerta al celular): además del estado, pasa a la central para que lo asigne", async () => {
      await registered();
      const c = chat();
      const trip = await pending(c, 15, 0);
      await c.say("Ya viene por el domicilio?", understood([], { query: "estado" }));
      assert.equal(c.reply, `✅ ${trip.code}: confirmado, ya estamos buscando el domiciliario 🛵 ${status.UNASSIGNED_ACK}`);
      await assertEscalated(c, status.unassignedReason([trip.code]), "cleared");
    });

    it("«Demora el A-68?» con un pedido que ya debería tener moto es un reclamo: pasa a la central aunque el modelo no lo marque", async () => {
      await registered();
      const c = chat();
      const trip = await pending(c, 10, 2);
      await c.say(`Demora el ${trip.code}?`, understood([]));
      assert.match(c.reply, /Ya le aviso a la central/);
      await assertEscalated(c, `Reclama demora: el domiciliario del ${trip.code} no ha llegado. Llámalo y confírmale al restaurante.`, "cleared");
    });

    it("«Demora el A-68?» con el pedido a tiempo (el engine espera su hora) se calma con paciencia, sin llamar a la central", async () => {
      await registered();
      const c = chat();
      const trip = await pending(c, 2, 20);
      await c.say(`Demora el ${trip.code}?`, understood([]));
      assert.match(c.reply, new RegExp(`^✅ ${trip.code}: confirmado, ya estamos buscando el domiciliario 🛵`));
      assert.match(c.reply, /Gracias por la paciencia/);
      await assertNotEscalated(c);
    });

    it("«Pedido A-68» solo, sin más: responde en qué va, no pide una dirección", async () => {
      await registered();
      const c = chat();
      const trip = await pending(c, 2, 20);
      await c.say(`Pedido ${trip.code.toLowerCase()}`, understood([]));
      assert.equal(c.reply, `✅ ${trip.code}: confirmado, ya estamos buscando el domiciliario 🛵`);
      await assertNotEscalated(c);
    });
  });

  describe("casos del simulacro: cobertura, correcciones, datos que faltan y tickets", () => {
    it("«¿llegan a Jamundí?»: sí llegamos y pide la dirección, sin preguntarle a la central ni ubicar nada", async () => {
      await registered();
      const c = chat();
      await c.say("necesito un domi para jamundi llegan ?", understood([delivery({ direccionEntrega: "Jamundí" })], { query: "cobertura", intent: "pedir" }));
      assert.match(c.reply, /^¡Sí! Llegamos a Jamundí 🙌 El precio depende de la dirección: ¿me la envías\?/);
      assert.deepEqual(geocodeCalls, []);
      await assertNotEscalated(c);
      assert.equal((await c.draft())?.entregas.length, 0, "Jamundí no queda como una entrega");

      // Con la dirección, cotiza esa sola: no «2 domicilios».
      await c.say("Calle 10 # 5-20 Lista en 10", understood([delivery({ direccionEntrega: "Calle 10 # 5-20", listoEnMinutos: 10 })], { intent: "pedir" }));
      assert.match(c.reply, /^Serían \$ ?5\.000 hasta Ciudad Jardín/);
      assert.equal((await c.draft())?.entregas.length, 1);
    });

    it("«ya no gracias» después de una cotización: borra lo que se armaba y se lo confirma (antes se quedaba callado)", async () => {
      await registered();
      const c = chat();
      await c.say("cuanto a la calle 10 # 5-20?", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { intent: "cotizar" }));
      assert.match(c.reply, /el domicilio vale/);
      const r = await c.raw((head) => ({ ...head, kind: "text", text: "ya no gracias" }));
      assert.equal(c.reply, "Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.");
      assert.equal(modelCalls.at(-1)?.text, "cuanto a la calle 10 # 5-20?", "no hizo falta el modelo");
      assert.equal(r.sent.length, 1);
      assert.equal(await c.draft(), null);
      await assertNotEscalated(c);
    });

    it("«olvídalo» con un pedido a medio armar también lo borra, y no se crea nada", async () => {
      await registered();
      const c = chat();
      await c.say("a la calle 10 # 5-20, Marta 3001234567", understood([complete({ listoEnMinutos: null })]));
      await c.raw((head) => ({ ...head, kind: "text", text: "olvídalo" }));
      assert.equal(c.reply, "Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.");
      assert.equal(await c.draft(), null);
      assert.equal((await allTrips()).length, 0);
    });

    it("a otro municipio no llegamos: lo dice y no le pregunta a la central", async () => {
      await registered();
      const c = chat();
      await c.say("cuanto a palmira?", understood([delivery({ direccionEntrega: "Palmira" })], { intent: "cotizar" }));
      assert.equal(c.reply, "Qué pena. A Palmira no llegamos: manejamos Cali y Jamundí.");
      assert.deepEqual(geocodeCalls, []);
      await assertNotEscalated(c);
    });

    it("cotizar solo cotiza: una dirección sin datos del cliente no se junta con el pedido que llega después (Salchipaisa, 13/12)", async () => {
      await registered();
      const c = chat();
      const quote = delivery({ direccionEntrega: "Calle 10 # 5-20" });
      await c.say("esta es la dirección calle 10 # 5-20", understood([quote]));
      await c.say("pedido nuevo", understood([quote, complete({ direccionEntrega: "Calle 40 # 80-10, Los Cerezos" })]));
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1);
      assert.equal(draft?.entregas[0].direccionEntrega, "Calle 40 # 80-10, Los Cerezos");
      assert.ok(!outbox.some((m) => /quedó solo cotizado/.test(m.text)), "cotizar solo cotiza: no se le dice nada de la anterior");
      assert.doesNotMatch(c.reply, /Serían 2 domicilios/);
    });

    it("«Ya no lo quiero» con una cotización y un pedido: quita la cotización, no el pedido (Delicias, 13/12)", async () => {
      await registered();
      const c = chat();
      const quote = delivery({ direccionEntrega: "Calle 10 # 5-20" });
      await c.say("calle 10 # 5-20", understood([quote]));
      await c.say("y otro", understood([quote, complete({ direccionEntrega: "Calle 40 # 80-10, Los Cerezos" })]));
      await c.say("Ya no lo quiero", understood([]));
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1);
      assert.equal(draft?.entregas[0].direccionEntrega, "Calle 40 # 80-10, Los Cerezos");
    });

    it("la foto de otro pedido después de preguntar un precio se lee sola y no sale con la dirección cotizada (Delicias, 19/12)", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 No5 - 20 que precio tiene", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { intent: "cotizar" }));
      assert.match(c.reply, /el domicilio vale/);
      await c.photo("Listo", understood([complete({ direccionEntrega: "Calle 40 # 80-10, Los Cerezos", listoEnMinutos: null })]), { at: new Date(clock + 10 * 60_000) });
      assert.deepEqual(modelCalls.at(-1)?.draft.entregas, [], "el modelo no ve la dirección cotizada");
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1);
      assert.equal(draft?.entregas[0].direccionEntrega, "Calle 40 # 80-10, Los Cerezos");
      assert.equal(draft?.entregas[0].telefonoCliente, "3001234567");
    });

    it("la foto del pedido que se cotizó se junta con la cotización", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 No5 - 20 que precio tiene", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { intent: "cotizar" }));
      await c.photo("Listo", understood([complete({ direccionEntrega: "CALLE 10 #5-20", listoEnMinutos: null })]));
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1);
      assert.equal(draft?.entregas[0].telefonoCliente, "3001234567");
      assert.doesNotMatch(c.reply, /Serían 2 domicilios|quedó solo cotizado/);
    });

    it("«Ya no lo quiero» citando el precio que dio el bot suelta la cotización (Delicias, 19/12: se quedaba callado)", async () => {
      await registered();
      const c = chat();
      await c.say("Calle 10 No5 - 20 que precio tiene", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { intent: "cotizar" }));
      const quote = `wamid.out.${sentSeq}`;
      await c.raw((head) => ({ ...head, kind: "text", text: "Ya no lo quiero" }), { replyTo: quote });
      assert.equal(c.reply, "Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.");
      assert.equal(await c.draft(), null);
      await assertNotEscalated(c);
    });

    it("«lo cancelaron» con una cotización abierta: la suelta, sin pasar a la central (Súper Droguería, 14/12)", async () => {
      await registered();
      const c = chat();
      await c.say("unidad calicanto 1", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
      await c.say("NO , SEÑOR LO CANCELARON", understood([]));
      assert.match(c.reply, /no pido nada/);
      await assertNotEscalated(c);
    });

    it("«nono solo necesito el de la comuna 16, nombre Ramiro»: aunque el modelo lo lea como otra entrega, queda una sola con el nombre", async () => {
      await registered();
      geocodes.set("Calle 40 # 80-10, Los Cerezos", { kind: "found", location: NEAR, neighborhood: "Comuna 16" });
      const c = chat();
      const first = delivery({ direccionEntrega: "Calle 10 # 5-20" });
      const second = delivery({ direccionEntrega: "Calle 40 # 80-10, Los Cerezos", telefonoCliente: "3001234567", listoEnMinutos: 10 });
      await c.say("a la calle 10 # 5-20", understood([first]));
      await c.say("y otro a la Calle 40 # 80-10, Los Cerezos, 3001234567 en 10", understood([first, second]));
      assert.match(c.reply, /Serían 2 domicilios/);
      assert.match(c.reply, /• Calle 40 # 80-10:/, "una comuna no sirve para nombrar la entrega");
      // El modelo se equivoca: arma una tercera entrega con «Comuna 16».
      await c.say("nono solo necesito el de la comuna 16, vale.. nombre del cliente Ramiro", understood([first, second, delivery({ direccionEntrega: "Comuna 16", nombreCliente: "Ramiro" })]));
      const draft = await c.draft();
      assert.equal(draft?.entregas.length, 1);
      assert.equal(draft?.entregas[0].direccionEntrega, "Calle 40 # 80-10, Los Cerezos");
      assert.equal(draft?.entregas[0].nombreCliente, "Ramiro");
      assert.ok(!geocodeCalls.includes("Comuna 16"), "no busca «Comuna 16» en el mapa");
      await assertNotEscalated(c);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], "con eso ya está completo");
    });

    it("«ahí están los datos» sin traer lo que falta: le dice qué no encontró, en vez de repetir lo mismo", async () => {
      await registered();
      const c = chat();
      await c.say("a la calle 10 # 5-20, Marta 3001234567", understood([complete({ listoEnMinutos: null })]));
      assert.match(c.reply, /¿En cuánto tiempo está listo el pedido\?$/);
      await c.say("Ahi estan los datos", understood([complete({ listoEnMinutos: null })]));
      assert.equal(c.reply, "No encuentro en cuánto tiempo está listo en lo que me enviaste. ¿Me lo dices?");
    });

    it("cita el mensaje del pedido solo en la primera respuesta: después la conversación sigue sin citar", async () => {
      await registered();
      const c = chat();
      const first = await c.photo("", understood([complete({ listoEnMinutos: null, telefonoCliente: null })]));
      assert.equal(first.sent.at(-1)?.replyTo, first.message.waMessageId);
      const second = await c.say("en 10", understood([complete({ telefonoCliente: null })]));
      assert.equal(second.sent.at(-1)?.replyTo, null);
    });

    it("varias fotos, un pedido por foto: cada viaje cita su propia foto", async () => {
      await registered();
      const c = chat();
      const sent = await c.photo("en 10", understood([complete(), complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis Paz", telefonoCliente: "3009876543" })]), {}, 2);
      await c.press(order.CONFIRM_BUTTON_ID);
      const trips = (await allTrips()).sort((a, b) => a.id - b.id);
      assert.equal(trips.length, 2);
      assert.deepEqual(
        trips.map((t) => t.sourceWaMessageId),
        [sent.message.waMessageId, `${sent.message.waMessageId}.foto2`],
      );
    });

    it("de una foto: primero lo que leyó y después lo que falta", async () => {
      await registered();
      const c = chat();
      await c.photo("", understood([complete({ listoEnMinutos: null })]));
      assert.match(c.reply, /^Por favor confírmame los datos de la imagen: 📍 Calle 10 # 5-20 👤 Marta Ríos · 📞 300 123 4567 Serían \$ ?5\.000 hasta Ciudad Jardín 🛵 ¿En cuánto tiempo está listo el pedido\?$/);
    });

    it("el texto junto a la foto («Las Palmas») no le hace preguntar a un restaurante conocido quién es", async () => {
      await registered();
      nameScores = (_n, cands) => new Map(cands.map((x) => [x.id, 0.1]));
      const c = chat();
      await c.photo("Las Palmas, en 10", understood([complete()], { nombreRestaurante: "Las Palmas" }));
      assert.ok(!/¿Hablo con/.test(c.reply), c.reply);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("un ticket con dos direcciones: pregunta a cuál va, con botones, y sigue con la elegida completa", async () => {
      await registered();
      const c = chat();
      await c.photo(
        "en 10",
        understood([
          complete({ direccionEntrega: "Cra 10 # 5-20, Los Robles", detalleDireccion: "Torre 4 apt 106", esConjunto: true, direccionAlterna: "Cra 12 # 8-30, Unidad Las Palmas, Torre 2 Apt 707" }),
        ]),
      );
      assert.match(c.reply, /^En el ticket veo dos direcciones para Marta Ríos 🤔 \*1\.\* Cra 10 # 5-20, Los Robles · Torre 4 apt 106 \*2\.\* Cra 12 # 8-30, Unidad Las Palmas · Torre 2 Apt 707 ¿A cuál va\?$/);
      assert.deepEqual(c.replyButtons.map((b) => b.title), ["La 1", "La 2"]);
      assert.deepEqual(geocodeCalls, [], "no ubica nada antes de saber cuál");

      await c.press(c.replyButtons[1].id);
      const d = (await c.draft())?.entregas[0];
      assert.equal(d?.direccionEntrega, "Cra 12 # 8-30, Unidad Las Palmas");
      assert.equal(d?.detalleDireccion, "Torre 2 Apt 707");
      assert.equal(d?.direccionAlterna, null);
      assert.deepEqual(geocodeCalls, ["Cra 12 # 8-30, Unidad Las Palmas"]);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("varias fotos seguidas son varios pedidos: uno sin nombre ni teléfono no se pega al otro como segunda dirección", async () => {
      await registered();
      const c = chat();
      await c.photo("", understood([complete(), complete({ direccionEntrega: "Cra 80 # 12-45, El Ingenio", nombreCliente: null, telefonoCliente: null })]), {}, 2);
      const entregas = (await c.draft())?.entregas ?? [];
      assert.equal(entregas.length, 2);
      assert.ok(entregas.every((e) => !e.direccionAlterna));
      assert.ok(!/dos direcciones/.test(c.reply), c.reply);
    });

    it("a «¿A cuál va?» responde escrito («la de Las Palmas»): sigue con esa sin volver a preguntar", async () => {
      await registered();
      const c = chat();
      const two = complete({ direccionEntrega: "Cra 10 # 5-20, Los Robles", detalleDireccion: "Torre 4 apt 106", esConjunto: true, direccionAlterna: "Cra 12 # 8-30, Unidad Las Palmas, Torre 2 Apt 707" });
      await c.photo("", understood([two]));
      assert.match(c.reply, /¿A cuál va\?$/);
      // El modelo ya recibe el borrador con la elegida: la devuelve igual.
      await c.say("la de las palmas", understood([complete({ direccionEntrega: "Cra 12 # 8-30, Unidad Las Palmas", detalleDireccion: "Torre 2 Apt 707", esConjunto: true })]));
      assert.equal(modelCalls.at(-1)?.draft.entregas[0].direccionEntrega, "Cra 12 # 8-30, Unidad Las Palmas");
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("si el restaurante dice cuál con texto, el modelo la elige y no se pregunta", async () => {
      await registered();
      const c = chat();
      await c.photo("Las Palmas, en 10", understood([complete({ direccionEntrega: "Cra 12 # 8-30, Unidad Las Palmas", detalleDireccion: "Torre 2 Apt 707", esConjunto: true })]));
      assert.ok(!/dos direcciones/.test(c.reply));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });
  });

  describe("banco de conversaciones reales (16 patrones)", () => {
    it("caso 1: solicitud directa con datos del cliente, tiempo de preparación y luego «ya está listo»", async () => {
      await registered();
      const c = chat();
      await c.say("Hola, tenemos domi: Nombre, Teléfono, Dirección. En 8 minutos tenemos el pedido listo", understood([complete({ listoEnMinutos: 8 })]));
      assert.match(c.reply, /Lista en 8 min/);
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.ok(trip.readyAt);
      await c.say("Hola, el pedido ya está listo, gracias", understood([delivery({ listoEnMinutos: 0 })]));
      assert.match(c.reply, /la comida ya está lista/);
      assert.equal((await allTrips()).length, 1, "«ya está listo» no es otro domicilio");
    });

    it("caso 2: solicitud con el tiempo de preparación incluido desde el principio", async () => {
      await registered();
      const c = chat();
      await c.say("Hola, tenemos domi. En 18 minutos tenemos el pedido listo", understood([complete({ listoEnMinutos: 18 })]));
      assert.match(c.reply, /Lista en 18 min/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
    });

    it("caso 3: dirección dudosa: pregunta a la central, la corrige sin perder los demás datos y el tiempo llega después", async () => {
      await registered();
      geocodes.set("Carrera 83B #14A-121, barrio El Ingenio", { kind: "not_found" });
      const c = chat();
      await c.say(
        "Hola, tenemos domi. Dirección: Carrera 83B #14A-121, barrio El Ingenio, edificio blanco, apartamento 402.",
        understood([complete({ direccionEntrega: "Carrera 83B #14A-121, barrio El Ingenio", detalleDireccion: "Edificio blanco apto 402", listoEnMinutos: null })]),
      );
      await assertEscalated(c, /^Consulta de dirección:/, "kept");
      await advisor.answerAdvisorQuery((await c.conversation()).id, [{ indice: 0, valida: true, precio: 8_000, direccion: "Carrera 83C #14A-121, El Ingenio" }]);
      assert.match(c.reply, /¿En cuánto tiempo está listo el pedido\?/, "falta el tiempo y se pide");
      const draft = await c.draft();
      assert.equal(draft?.entregas[0].detalleDireccion, "Edificio blanco apto 402");
      assert.equal(draft?.entregas[0].nombreCliente, "Marta Ríos");

      await c.say("En 20 minutos sale, gracias", understood([complete({ direccionEntrega: "Carrera 83C #14A-121, El Ingenio", detalleDireccion: "Edificio blanco apto 402", listoEnMinutos: 20 })]));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.match(c.reply, /\$ ?8\.000/, "el precio del asesor se conserva");
    });

    it("confirmado en hora pico sin moto todavía (caso A-69): «para cuando esté lista», sin disculpas ni razones inventadas", async () => {
      await registered();
      const c = chat();
      // 12:10 en Cali, comida lista en 10 minutos: el engine espera para despachar.
      const PEAK = new Date("2026-11-30T17:10:00Z");
      await c.say("domi", understood([complete({ listoEnMinutos: 10 })]), { at: PEAK });
      await c.press(order.CONFIRM_BUTTON_ID, { at: PEAK });
      const confirmation = outbox.map((m) => plain(m.text)).find((t) => t.startsWith("Listo, servicio confirmado")) ?? "";
      assert.match(confirmation, /El domiciliario estará ahí para cuando esté lista \(en \d+ min\)\./, confirmation);
      assert.doesNotMatch(confirmation, /Disculpa|otro sector|ocupad|terminando otros servicios/);
    });

    it("dirección que el mapa no ubica y la central aprueba: pedido normal sin punto, y al confirmar se le dice al restaurante", async () => {
      await registered();
      geocodes.set("Callejón Los Robles 103", { kind: "not_found" });
      const c = chat();
      await c.say("Callejón Los Robles 103", understood([complete({ direccionEntrega: "Callejón Los Robles 103" })]));
      await assertEscalated(c, /^Consulta de dirección:/, "kept");
      await advisor.answerAdvisorQuery((await c.conversation()).id, [{ indice: 0, valida: true, precio: 6_000 }]);
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.equal(trip.deliveryLocation, null);
      assert.equal(trip.deliveryFee, 6_000);
      assert.ok(
        outbox.some((m) => plain(m.text).includes("no aparece en el mapa: el domiciliario va con la dirección tal cual la escribiste")),
        "el restaurante sabe que va con la dirección escrita",
      );
    });

    it("caso 4: varias solicitudes simultáneas: «5 cada uno» y «sí, ya están los 2» no se leen como una sola entrega", async () => {
      await registered();
      const c = chat();
      await c.say(
        "dos domis",
        understood([complete({ direccionEntrega: "Calle 10 # 5-20", nombreCliente: "Marta" }), complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis", telefonoCliente: "3109998877" })]),
      );
      assert.match(c.reply, /Serían 2 domicilios/);
      assert.equal((c.reply.match(/• [^•]*?\$ ?5\.000/g) ?? []).length, 2, "«5 cada uno»");
      assert.match(c.reply, /Total: \$ ?10\.000/);
      await c.say("Sí, ya están los 2", understood([complete({ nombreCliente: "Marta" }), complete({ direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis", telefonoCliente: "3109998877" })], { confirms: true }));
      assert.equal((await allTrips()).length, 2);
    });

    it("caso 5: precio y luego «sí, ya está»: confirma el pedido cotizado", async () => {
      await registered();
      const c = chat();
      await c.say("[datos del cliente, dirección y conjunto]", understood([complete()]));
      await c.say("Sí, ya está.", understood([complete()], { confirms: true }));
      assert.equal((await allTrips()).length, 1);
    });

    it("caso 6: precio y «ya está» (disponibilidad inmediata): confirma una sola vez", async () => {
      await registered();
      const c = chat();
      await c.say("[datos, sector Caney]", understood([complete()]));
      await c.say("Ya está.", understood([complete({ listoEnMinutos: 0 })], { confirms: true }));
      // «Ya está» trae listoEnMinutos 0, que cambia el pedido mostrado: se le muestra de nuevo.
      assert.equal((await allTrips()).length, 0);
      assert.match(c.reply, /Ya está lista/);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });

    it("caso 7: dirección, unidad, apto y «en 10» en mensajes breves: se juntan y no se repregunta", async () => {
      await registered();
      const c = chat();
      await c.say(
        "Dirección y barrio: Calle 10 # 5-20, Ciudad Jardín.\nUnidad residencial Bosques.\nApartamento 705, torre A.\n\nEn 10.",
        understood([complete({ direccionEntrega: "Calle 10 # 5-20, Ciudad Jardín", detalleDireccion: "Torre A apto 705", esConjunto: true, listoEnMinutos: 10 })]),
      );
      assert.match(c.reply, /Torre A apto 705/);
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal(modelCalls.length, 1);
    });

    it("caso 8: «Hola, buenas» primero y los datos después: el saludo no cuenta como intento fallido", async () => {
      await registered();
      const c = chat();
      await c.raw((head) => ({ ...head, kind: "text", text: "Hola, buenas." }));
      assert.ok(HELP_ASKS.some((a) => c.reply === `${a.charAt(0).toUpperCase()}${a.slice(1)}`), c.reply);
      assert.equal(modelCalls.length, 0, "un saludo suelto no pasa por el modelo");
      assert.equal((await c.conversation()).failedAttempts, 0);
      await c.say("Calle 10 # 5-20\nConjunto Bosques apto 301\n3001234567\nMarta Ríos\nEn 10", understood([complete({ detalleDireccion: "Apto 301" })]));
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      await assertNotEscalated(c);
    });

    it("caso 9: un mensaje reenviado con la ubicación (pin) arma la entrega y «ya está listo» después actualiza el pedido", async () => {
      await registered();
      const c = chat();
      await c.pin(NEAR.lat, NEAR.lng, "Centro Comercial Aquarela, local 12");
      assert.equal((await c.draft())?.entregas[0].direccionUbicada, "Centro Comercial Aquarela, local 12");
      await c.say("Marta, 3001234567, en 10", understood([complete({ direccionEntrega: "Centro Comercial Aquarela, local 12" })]));
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.equal(trip.deliveryAddress, "Centro Comercial Aquarela, local 12");
      await c.say("Ya está listo, pueden venir porfa", understood([delivery({ listoEnMinutos: 0 })]));
      assert.equal((await allTrips()).length, 1);
      assert.match(c.reply, /la comida ya está lista/);
    });

    it("caso 10: «¿Domis acá?» solo con un barrio: pide la dirección o la ubicación, sin pedido ni escalar", async () => {
      await registered();
      const c = chat();
      await c.say("¿Domis acá?", understood([], { query: "cobertura" }));
      assert.match(c.reply, /Envíame la dirección o la ubicación y te digo si llegamos y cuánto vale/);
      assert.equal((await allTrips()).length, 0);
      await assertNotEscalated(c);
    });

    it("caso 11: «¿Qué vale el domicilio a la Clínica Farallones?» es una cotización, no una solicitud", async () => {
      await registered();
      geocodes.set("Clínica Farallones", { kind: "found", location: FAR, neighborhood: "Farallones" });
      const c = chat();
      await c.say("¿Qué vale el domicilio aquí a la Clínica Farallones?", understood([delivery({ direccionEntrega: "Clínica Farallones" })], { intent: "cotizar" }));
      assert.match(c.reply, /Hasta Clínica Farallones el domicilio vale \$ ?8\.000/);
      assert.equal(c.replyButtons.length, 0);
      assert.equal((await allTrips()).length, 0);
    });

    it("caso 12: «El pedido ya está listo» no crea otro domicilio; con varios posibles, pregunta a cuál", async () => {
      await registered();
      const c = chat();
      await placeOrder(c, { direccionEntrega: "Calle 10 # 5-20" });
      await c.raw((head) => ({ ...head, kind: "text", text: "El pedido ya está listo." }));
      assert.match(c.reply, /Anotado ✅/);
      assert.equal((await allTrips()).length, 1);

      await placeOrder(c, { direccionEntrega: "Carrera 8 # 9-10", nombreCliente: "Luis" });
      await c.raw((head) => ({ ...head, kind: "text", text: "El pedido ya está listo." }));
      assert.match(c.reply, /¿De cuál pedido hablas\?/);
      assert.equal((await allTrips()).length, 2);
    });

    it("caso 13: «¿El domicilio ya llegó?» es una consulta: se responde y no cambia el pedido ni escala", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      const before = outbox.length;
      await c.say("¿El domicilio ya llegó?", understood([], { query: "estado" }));
      assert.ok(outbox.length > before, "se le responde algo del servicio");
      assert.equal((await allTrips()).length, 1);
      assert.equal((await allTrips())[0].status, trip.status);
      await assertNotEscalated(c);
    });

    it("caso 14: efectivo con billete de 100 mil y «2 hamburguesas»: van como notas y pago, no como campos obligatorios", async () => {
      await registered();
      const c = chat();
      await c.say(
        "[datos] Efectivo con billete de 100 mil. 2 hamburguesas cheese.",
        understood([complete({ metodoPago: "efectivo", valorACobrar: 45_000, notas: "Billete de 100 mil. 2 hamburguesas cheese" })]),
      );
      assert.deepEqual(c.replyButtons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.match(c.reply, /Billete de 100 mil/);
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.equal(trip.notes, "Billete de 100 mil. 2 hamburguesas cheese");
      assert.equal(trip.paymentMethod, "efectivo");
      assert.equal(trip.valueToCollect, 45_000);
      assert.equal(trip.requiresCashReturn, true);
    });

    it("caso 15: nombre, dirección, teléfono y «en 10»: pedido completo con el tiempo contado desde el mensaje", async () => {
      await registered();
      const c = chat();
      const at = new Date(OPEN_AT + 60_000);
      await c.say("Nombre: Marta\nDirección: Calle 10 # 5-20\nTeléfono: 3001234567\nEn 10.", understood([complete({ listoEnMinutos: 10 })]), { at });
      await c.press(order.CONFIRM_BUTTON_ID);
      const [trip] = await allTrips();
      assert.equal(trip.readyAt?.getTime(), at.getTime() + 10 * 60_000);
    });

    it("caso 16: consulta de precio que evoluciona a solicitud efectiva: no duplica viajes", async () => {
      await registered();
      const c = chat();
      await c.say("¿Qué vale el domicilio aquí a Calle 10 # 5-20?", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })], { intent: "cotizar" }));
      assert.equal(c.replyButtons.length, 0);
      // «Ya está listo, pueden venir por él» con los datos del cliente: ahora sí es un pedido.
      await c.say("Marta, 3001234567. Ya está listo, pueden venir por él", understood([complete({ listoEnMinutos: 0 })], { intent: "pedir" }));
      assert.equal((await c.draft())?.soloPrecio, false);
      await c.press(order.CONFIRM_BUTTON_ID);
      assert.equal((await allTrips()).length, 1);
    });
  });

  describe("saludo del día y presentación (#121)", () => {
    /** La primera vez que el número le escribe al bot: con la bienvenida. */
    const AFTERNOON = "Buenas tardes, bienvenido a Express Cali";
    const IDENTITY =
      "Soy un asistente implementado por Clapi Solutions, una empresa líder en automatizaciones que ayuda a Express Cali a mejorar sus flujos y tiempos de trabajo, agilizando la toma de servicios y brindando la mejor atención posible.";
    const raw = (sent: Sent[]) => sent.map((s) => s.text.replace(/\u00a0/g, " "));
    const text = (c: ReturnType<typeof chat>, body: string) => c.raw((head) => ({ ...head, kind: "text", text: body }));
    /** Lo que se le escribió quedó «ayer»: el próximo mensaje es el primero del día. */
    const yesterday = () => db.update(schema.messages).set({ createdAt: new Date("2020-01-01T12:00:00Z") });

    it("el primer mensaje del día lleva el saludo encima de la cotización, en un solo envío", async () => {
      await registered();
      const c = chat();
      const first = await c.say("domi a la calle 10 # 5-20", understood([complete()]));
      assert.equal(first.sent.length, 1, "un solo mensaje de WhatsApp");
      assert.ok(raw(first.sent)[0].startsWith(`${AFTERNOON}\n\n`), "el saludo va arriba, separado por una línea");
      assert.deepEqual(first.sent[0].buttons.map((b) => b.id), [order.CONFIRM_BUTTON_ID], "y con el botón de la cotización");
    });

    it("el segundo mensaje del mismo día no repite el saludo", async () => {
      await registered();
      const c = chat();
      await c.say("domi a la calle 10 # 5-20", understood([complete()]));
      const second = await c.say("y otro a la carrera 5", understood([complete(), complete({ direccionEntrega: "Carrera 5 # 1-10" })]));
      assert.ok(second.sent.length > 0);
      for (const t of raw(second.sent)) assert.ok(!/^Buenas tardes/.test(t), t);
    });

    it("al otro día vuelve a saludar", async () => {
      await registered();
      const c = chat();
      await c.say("domi a la calle 10 # 5-20", understood([complete()]));
      await yesterday();
      const next = await c.say("y otro a la carrera 5", understood([complete(), complete({ direccionEntrega: "Carrera 5 # 1-10" })]));
      assert.ok(raw(next.sent)[0].startsWith("Buenas tardes\n\n"), "al otro día solo el saludo: la bienvenida fue la primera vez");
    });

    it("de mañana dice «Buenos días», también si el mensaje es que todavía no abren", async () => {
      await registered();
      const c = chat();
      const r = await c.say("domi a la calle 10 # 5-20", understood([complete()]), { at: new Date(MORNING_AT) });
      assert.ok(raw(r.sent)[0].startsWith("Buenos días, bienvenido a Express Cali\n\n"), raw(r.sent)[0]);
    });

    it("un «hola» suelto: saludo y en qué le ayudo, sin el modelo, sin intentos y sin la central", async () => {
      await registered();
      const c = chat();
      const r = await text(c, "Hola, buenas tardes 👋");
      assert.equal(raw(r.sent).length, 1);
      assert.ok(HELP_ASKS.some((a) => raw(r.sent)[0] === `${AFTERNOON}\n\n${a.charAt(0).toUpperCase()}${a.slice(1)}`), raw(r.sent)[0]);
      assert.equal(modelCalls.length, 0);
      assert.equal((await c.conversation()).failedAttempts, 0);
      await assertNotEscalated(c);
      // Otro «hola» el mismo día: sin la bienvenida, con un saludo de la hora y sin el nombre; tampoco suma intentos.
      const again = await text(c, "hola");
      assert.ok(greetedAsk(raw(again.sent)[0], "tarde", HELP_ASKS), raw(again.sent)[0]);
      assert.equal((await c.conversation()).failedAttempts, 0);
      await assertNotEscalated(c);
    });

    it("«Muchas gracias» después de confirmar no se responde ni pasa por el modelo (antes pedía una dirección nueva)", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      const before = outbox.length;
      const calls = modelCalls.length;
      for (const t of ["Muchas gracias", "ok 👍", "👍", "listo, gracias", "Gracias, buenas noches"]) await text(c, t);
      assert.equal(outbox.length, before, "ningún mensaje");
      assert.equal(modelCalls.length, calls, "ni una llamada al modelo");
      await assertNotEscalated(c);
    });

    it("con un pedido a medio armar, un «gracias» puro se calla, pero «dale» sigue al modelo (puede ser confirmar)", async () => {
      await registered();
      const c = chat();
      await c.say("domi a la calle 10", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
      const before = outbox.length;
      await text(c, "gracias");
      assert.equal(outbox.length, before);
      const calls = modelCalls.length;
      await c.say("dale", understood([]));
      assert.equal(modelCalls.length, calls + 1);
    });

    it("«quiero hacer un pedido» sin datos: los datos del pedido en viñetas, sin el nombre del restaurante ni «te cotizo»", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      await c.say("necesito un domi", understood([], { intent: "pedir" }));
      const reply = raw(outbox.slice(-1))[0];
      assert.ok(SURE.some((s) => reply === `${s}, para hacer el pedido envíame:\n${ORDER_DATA}`), reply);
      assert.ok(!reply.includes("Pizza Nona") && !reply.includes("cotizo"));
    });

    it("«¿cuánto vale un domi?» sin dirección: solo la dirección", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      await c.say("cuanto vale un domi", understood([], { intent: "cotizar" }));
      const reply = raw(outbox.slice(-1))[0];
      assert.ok(SURE.some((s) => reply === `${s}, envíame la dirección de entrega y te digo cuánto cuesta 🛵`), reply);
    });

    it("«¿cómo hago un pedido?»: los datos en viñetas y que para cotizar basta la dirección, sin el modelo", async () => {
      await registered();
      const c = chat();
      await placeOrder(c);
      const calls = modelCalls.length;
      const r = await text(c, "Hola, cómo hago un pedido?");
      assert.deepEqual(raw(r.sent), [`Para hacer un pedido envíame:\n${ORDER_DATA}\n\nSi solo quieres cotizar, envíame la dirección y te digo cuánto cuesta 🛵`]);
      assert.equal(modelCalls.length, calls);
    });

    it("un «hola» con un pedido a medio armar no lo borra ni suma intentos", async () => {
      await registered();
      const c = chat();
      await c.say("domi a la calle 10", understood([delivery({ direccionEntrega: "Calle 10 # 5-20" })]));
      const before = await c.draft();
      const r = await text(c, "holaa");
      assert.ok(greetedAsk(raw(r.sent)[0], "tarde", STILL_ON_ORDER.map((t) => `${t}.`)), raw(r.sent)[0]);
      assert.deepEqual(await c.draft(), before);
      assert.equal((await c.conversation()).failedAttempts, 0);
    });

    it("«¿quién eres?»: se presenta como el asistente de Clapi Solutions, sin el modelo y sin la central", async () => {
      await registered();
      const c = chat();
      const r = await text(c, "Buenas, ¿con quién hablo?");
      assert.deepEqual(raw(r.sent), [`${AFTERNOON}\n\n${IDENTITY} ¿En qué te puedo colaborar hoy?`]);
      assert.equal(modelCalls.length, 0);
      assert.equal((await c.conversation()).failedAttempts, 0);
      await assertNotEscalated(c);
      const again = await text(c, "¿eres un bot?");
      assert.deepEqual(raw(again.sent), [`${IDENTITY} ¿En qué te puedo colaborar hoy?`]);
    });

    it("si pregunta quién es y además pide, se presenta y sigue con el pedido", async () => {
      await registered();
      const c = chat();
      const r = await c.say("¿eres un bot? necesito un domi a la calle 10 # 5-20", understood([complete()]));
      assert.equal(r.sent.length, 2);
      assert.equal(raw(r.sent)[0], `${AFTERNOON}\n\n${IDENTITY}`, "la presentación sin la pregunta del final: el pedido sigue");
      assert.deepEqual(r.sent[1].buttons.map((b) => b.id), [order.CONFIRM_BUTTON_ID]);
      assert.equal(modelCalls.length, 1);
    });

    it("si no pregunta quién es, nunca sale la presentación", async () => {
      await registered();
      const c = chat();
      const r = await c.say("domi a la calle 10 # 5-20 para un bot de cumpleaños", understood([complete()]));
      for (const t of raw(r.sent)) assert.ok(!t.includes("Clapi Solutions"), t);
    });
  });

  describe("lo que no es un pedido y tiene su respuesta (piloto, 10/12)", () => {
    it("la respuesta automática del WhatsApp del restaurante no se responde", async () => {
      await registered();
      const c = chat();
      const before = outbox.length;
      await c.raw((head) => ({ ...head, kind: "text", text: "¡Hola! 😊\n\nGracias por comunicarte con las delicias de Isa.\n\nEn este momento no estamos disponibles." }));
      assert.equal(outbox.length, before);
      await assertNotEscalated(c);
    });

    it("pide el número del domiciliario: no se da, pasa a la central y lo armado se guarda", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([delivery({ direccionEntrega: "Calle 13A # 100-35" })]));
      await c.raw((head) => ({ ...head, kind: "text", text: "ME REGALAN EL NUMERO DE ALEJA PORFA" }));
      assert.equal(c.reply, "Por seguridad no compartimos el número del domiciliario. Dime qué le quieres decir y la central se lo hace llegar ya mismo.");
      await assertEscalated(c, /^Pide el número del domiciliario \(«ME REGALAN EL NUMERO DE ALEJA PORFA»\)/, "kept");
    });
  });

  describe("quedarse con uno o desistir, como lo dicen (piloto, 10/12)", () => {
    it("«no, solo este domicilio» con dos armados: se queda el último, aunque el modelo quite ese", async () => {
      await registered();
      const c = chat();
      await c.say("pedidos", understood([complete({ direccionEntrega: "Cra 101 # 13-58" }), complete({ direccionEntrega: "Calle 33 # 94-100" })]));
      await c.say("no, solo este domicilio", understood([complete({ direccionEntrega: "Cra 101 # 13-58" }), complete({ direccionEntrega: "Calle 33 # 94-100" })], { quitar: [2] }));
      assert.deepEqual((await c.draft())?.entregas.map((d) => d.direccionEntrega), ["Calle 33 # 94-100"]);
    });

    it("«Olvidar pedido» con un pedido a medio armar: lo borra", async () => {
      await registered();
      const c = chat();
      await c.say("pedido", understood([delivery({ direccionEntrega: "Cra 81 # 45-41" })]));
      await c.raw((head) => ({ ...head, kind: "text", text: "Olvidar pedido" }));
      assert.equal(c.reply, "Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.");
      assert.equal(await c.draft(), null);
    });

    it("«Ya no quiero ese pedido» justo después de pasar a la central: no es cancelar los que están en la calle", async () => {
      await registered();
      const c = chat();
      const trip = await placeOrder(c);
      await c.say("??", understood([], { confused: true }));
      assert.equal(c.reply, ESCALATION_MESSAGE);
      // La central se lo devuelve al bot.
      await db.update(schema.conversations).set({ botPaused: false, escalationReason: null }).where(eq(schema.conversations.phone, c.phone));
      await c.raw((head) => ({ ...head, kind: "text", text: "Ya no quiero ese pedido" }));
      assert.equal(c.reply, "Listo 👍 Cuando necesites un domi, aquí estoy.");
      await assertNotEscalated(c);
      const [after] = (await allTrips()).filter((t) => t.id === trip.id);
      assert.notEqual(after.status, "cancelled");
    });
  });
});
