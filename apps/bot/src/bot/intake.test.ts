import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it, mock } from "node:test";

import { eq } from "drizzle-orm";
import sharp from "sharp";

import { ESCALATION_MESSAGE, TAKEOVER_REASON, emptyDelivery, emptyDraft, type OrderDraft } from "@dispatch/shared";
import { db, schema, setBusinessPaused, saveFareRanges, setServiceHours } from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, createRestaurant, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import {
  assignedTrip,
  getAssignment,
  getTrip,
  installMocks,
  marked,
  outbox,
  plain,
  resetMocks,
  restoreMocks,
  sentTo,
  world,
  PICKUP,
  type World,
} from "@/test-support/bot-env";
import type { IncomingMessage } from "@/services/whatsapp/types";

/** Prueba del flujo por pasos («Recogí», mensaje 2, recordatorios): desde el 13/12 el
 *  domiciliario recibe un solo mensaje. El flujo y sus pruebas siguen en la rama
 *  `flujo/domiciliario-por-pasos`. */
const SOLO_PASOS = "flujo por pasos (rama flujo/domiciliario-por-pasos)";

/**
 * `intake.ts`: por el mismo número escriben motorizados y restaurantes, y esto
 * decide a quién va cada mensaje. Se prueba el enrutamiento (motorizado o
 * restaurante, la pausa general, el chat tomado por un asesor, el modo
 * simulador) y la espera con que el bot junta los mensajes seguidos de un
 * restaurante en una sola respuesta. WhatsApp, OpenAI y Google, simulados;
 * lo demás es la base de pruebas. Sin `TEST_DATABASE_URL` se salta.
 */

type Intake = typeof import("./intake");
let intake: Intake;
const modelCalls: string[] = [];

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  const extract = await import("@/services/openai/extract");
  mock.module("@/services/openai/extract", {
    namedExports: {
      ...extract,
      interpretMessage: async (text: string) => {
        modelCalls.push(text);
        return {
          fields: {
            origenRestaurante: null,
            nombreRestaurante: null,
            entregas: [
              {
                direccionEntrega: "Calle 10 # 5-20",
                telefonoCliente: "3001234567",
                nombreCliente: "Marta Ríos",
                valorACobrar: null,
                metodoPago: null,
                listoEnMinutos: 10,
                notas: null,
                detalleDireccion: null,
                esConjunto: null,
                barrio: null,
                dudas: null,
              },
            ],
          },
          query: null,
          intent: null,
          confirms: false,
          confused: false,
          failed: false,
          claim: null,
        };
      },
    },
  });
  const geocode = await import("@/services/google/geocode");
  mock.module("@/services/google/geocode", {
    namedExports: { ...geocode, geocodeAddress: async () => ({ kind: "found", location: { lat: 3.46, lng: -76.53 }, neighborhood: "Ciudad Jardín" }) },
  });
  intake = await import("./intake");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
  modelCalls.length = 0;
  delete process.env.SIMULATOR_ENABLED;
  // Abierto todo el día: sin esto, la prueba de la espera falla de noche («ya no recibimos servicios»).
  await setServiceHours({ opensAt: "00:00", defaultDeadline: "00:00" });
  await saveFareRanges([
    { upToKm: 3, price: 5_000 },
    { upToKm: null, price: 8_000 },
  ]);
});

let inbound = 0;
const from = (phone: string, rest: Partial<IncomingMessage> & ({ kind: "text"; text: string } | { kind: "button"; buttonId: string; title: string })): IncomingMessage =>
  ({ waMessageId: `wamid.in.${++inbound}`, phone, profileName: null, timestamp: new Date(), ...rest }) as IncomingMessage;
const text = (phone: string, t: string) => from(phone, { kind: "text", text: t });
const button = (phone: string, id: string) => from(phone, { kind: "button", buttonId: id, title: id });

const messagesOf = (conversationId: number) => db.select().from(schema.messages).where(eq(schema.messages.conversationId, conversationId)).orderBy(schema.messages.id);
const conversationByPhone = async (phone: string) => (await db.select().from(schema.conversations).where(eq(schema.conversations.phone, phone)))[0];

describe("intake.ts: a quién va cada mensaje (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  describe("motorizados", () => {
    it("un botón suyo se atiende en el acto, se marca leído (sin «escribiendo…») y queda en su chat", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      const message = button(w.courier.phone, `picked:${trip.id}`);
      const started = Date.now();
      await intake.handleIncoming(message);
      assert.ok(Date.now() - started < 2_000, "al motorizado no se le hace esperar");
      assert.ok((await getAssignment(trip.id)).pickedUpAt, "marcó la recogida");
      assert.deepEqual(marked, [{ wamid: message.waMessageId, typing: false }]);
      const [stored] = await messagesOf(w.courierConversation.id);
      assert.equal(stored.waMessageId, message.waMessageId);
      assert.equal(stored.text, `[Botón] picked:${trip.id}`);
      assert.deepEqual(stored.incoming, { kind: "button", buttonId: `picked:${trip.id}`, title: `picked:${trip.id}`, replyTo: null });
      assert.equal(modelCalls.length, 0, "no pasa por el modelo del restaurante");
    });

    it("su texto va a courier.ts, no a order.ts", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      await intake.handleIncoming(text(w.courier.phone, "ya recogí"));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
      assert.equal(modelCalls.length, 0);
    });

    it("lo reconoce por los últimos 10 dígitos del wa_id", async () => {
      const w = await world({ courier: { phone: "3001234567" } });
      const { trip } = await assignedTrip(w);
      await intake.handleIncoming(button("573001234567", `picked:${trip.id}`));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
    });

    it("sus botones funcionan aunque la central haya tomado su chat; su texto, no", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      await db.update(schema.conversations).set({ botPaused: true }).where(eq(schema.conversations.id, w.courierConversation.id));
      await intake.handleIncoming(text(w.courier.phone, "ya recogí"));
      assert.equal((await getAssignment(trip.id)).pickedUpAt, null);
      await intake.handleIncoming(button(w.courier.phone, `picked:${trip.id}`));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
    });
  });

  describe("domiciliario quitado de la flota", () => {
    it("si escribe no es un restaurante nuevo: se le dice que ya no está en la flota y su chat pasa a la central", async () => {
      const removed = await createCourier({ name: "Lauri Gómez", active: false, status: "offline" });
      const started = Date.now();
      await intake.handleIncoming(text(removed.phone, "hola"));
      assert.ok(Date.now() - started < 2_000, "no espera ni llama a OpenAI");
      assert.equal(modelCalls.length, 0);
      assert.equal(sentTo(removed.phone).length, 1);
      assert.match(sentTo(removed.phone)[0].text, /^Hola Lauri 👋 Ya no estás en la flota/);
      const conv = await conversationByPhone(removed.phone);
      assert.equal(conv.botPaused, true);
      assert.match(conv.escalationReason ?? "", /^Quitado de la flota: Lauri Gómez pide volver/);

      // Si vuelve a escribir, el bot se mantiene callado: ya lo tiene la central.
      await intake.handleIncoming(text(removed.phone, "¿hola?"));
      assert.equal(sentTo(removed.phone).length, 1);
    });

    it("si ese número ahora es un restaurante registrado, se le atiende como restaurante", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      await createCourier({ name: "Antes Domi", phone: restaurant.phone!, active: false, status: "offline" });
      await intake.handleIncoming(text(restaurant.phone!, "Calle 10 # 5-20"));
      assert.equal(modelCalls.length, 1, "pasa por el flujo del restaurante");
      assert.equal((await conversationByPhone(restaurant.phone!)).botPaused, false);
    });

    it("si la central lo volvió a agregar, es domiciliario otra vez", async () => {
      const w = await world();
      await createCourier({ name: "Ficha vieja", phone: w.courier.phone, active: false, status: "offline" });
      const { trip } = await assignedTrip(w);
      await intake.handleIncoming(text(w.courier.phone, "ya recogí"));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
      assert.equal((await conversationByPhone(w.courier.phone)).botPaused, false);
    });
  });

  describe("pausa general de la agencia", () => {
    it("el bot no le responde a nadie: queda el mensaje en el chat y nada más", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      await setBusinessPaused(true);
      await intake.handleIncoming(text(w.courier.phone, "ya recogí"));
      assert.equal((await getAssignment(trip.id)).pickedUpAt, null);
      assert.equal(outbox.length, 0);
      assert.equal(marked.length, 0);
      assert.equal((await messagesOf(w.courierConversation.id)).length, 1, "el mensaje se guarda para la central");
    });

    it("pero lo que el motorizado marca con sus botones sigue funcionando, para cerrar lo que ya está en la calle", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      await setBusinessPaused(true);
      await intake.handleIncoming(button(w.courier.phone, `picked:${trip.id}`));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
      await intake.handleIncoming(button(w.courier.phone, `done:customer:finish:${trip.id}`));
      assert.equal((await getTrip(trip.id)).status, "delivered");
    });

    it("un botón que no es del flujo del motorizado no cuenta como cierre", async () => {
      const w = await world();
      await setBusinessPaused(true);
      await intake.handleIncoming(button(w.courier.phone, "confirmar"));
      assert.equal(outbox.length, 0);
      assert.equal(marked.length, 0);
    });

    it("a un restaurante no le responde ni le marca leído", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      await setBusinessPaused(true);
      await intake.handleIncoming(text(restaurant.phone!, "hola, un domi"));
      assert.equal(outbox.length, 0);
      assert.equal(marked.length, 0);
      assert.equal(modelCalls.length, 0);
      assert.equal((await messagesOf((await conversationByPhone(restaurant.phone!)).id)).length, 1);
    });

    it("al reanudar, el bot vuelve a atender", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      await setBusinessPaused(true);
      await setBusinessPaused(false);
      await intake.handleIncoming(text(w.courier.phone, "ya recogí"));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
    });
  });

  describe("nombres de usuario de WhatsApp: llegan sin teléfono (#38)", () => {
    const BSUID = "CO.13491208655302741918";
    const byId = (t: string, phone = BSUID) => ({ ...text(phone, t), userId: BSUID }) as IncomingMessage;

    it("desconocido: se le pide el número con el botón, una vez, y el chat queda para la central", async () => {
      await intake.handleIncoming(byId("Hola"));
      await intake.handleIncoming(byId("Hola??"));
      const sent = sentTo(BSUID);
      assert.equal(sent.length, 1, "no se le repite el botón");
      assert.equal(sent[0].text, intake.ASK_PHONE_TEXT);
      assert.deepEqual(sent[0].buttons.map((b) => b.id), ["request_contact_info"]);
      assert.equal((await messagesOf((await conversationByPhone(BSUID)).id)).filter((m) => m.role === "restaurant").length, 2, "lo que escribió queda en el portal");
    });

    it("comparte su número: se anota, se le agradece en su chat de siempre, y lo siguiente sin teléfono va a ese chat", async () => {
      const w = await world();
      const shared = { ...text(BSUID, ""), kind: "unsupported", type: "contact_request", sharedPhone: w.courier.phone, userId: BSUID } as unknown as IncomingMessage;
      await intake.handleIncoming(shared);
      assert.equal(sentTo(w.courier.phone).at(-1)?.text, intake.PHONE_SHARED_TEXT);
      const [pair] = await db.select().from(schema.waUserIds);
      assert.deepEqual([pair.userId, pair.phone], [BSUID, w.courier.phone]);
      // Sigue escribiendo sin teléfono: es la moto, en su chat.
      const before = (await messagesOf(w.courierConversation.id)).length;
      await intake.handleIncoming(byId("hola"));
      assert.ok((await messagesOf(w.courierConversation.id)).length > before, "el mensaje entra al chat de la moto");
      assert.equal(sentTo(BSUID).length, 0, "no se le vuelve a pedir el número");
    });

    it("cuando Meta manda el teléfono y el ID juntos, se anota la pareja", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      await intake.resolveUserId(byId("hola", restaurant.phone!));
      const [pair] = await db.select().from(schema.waUserIds);
      assert.deepEqual([pair.userId, pair.phone], [BSUID, restaurant.phone]);
      const resolved = await intake.resolveUserId(byId("otro"));
      assert.equal(resolved.phone, restaurant.phone);
    });
  });

  describe("restaurantes", () => {
    it("una nota de voz: el bot calla, deja el chat con la central y no toca lo que armaba", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      await db.insert(schema.conversations).values({ phone, draft: { ...emptyDraft(), entregas: [{ ...emptyDelivery(), direccionEntrega: "Calle 10 # 5-20" }] } });
      const started = Date.now();
      await intake.handleIncoming(from(phone, { kind: "unsupported", type: "audio" } as never));
      assert.ok(Date.now() - started < 2_000, "no espera ni responde");
      assert.equal(outbox.length, 0, "no le pide que escriba");
      assert.equal(modelCalls.length, 0);
      const conversation = await conversationByPhone(phone);
      assert.equal(conversation.botPaused, true);
      assert.equal(conversation.escalationReason, "Nota de voz: escúchala");
      assert.equal(conversation.draft?.entregas[0]?.direccionEntrega, "Calle 10 # 5-20");
      const [stored] = await messagesOf(conversation.id);
      assert.equal(stored.text, "[Audio]");
    });

    it("con un asesor al frente del chat, el bot escucha y calla: ni responde ni marca leído", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      await db.insert(schema.conversations).values({ phone: restaurant.phone!, botPaused: true, escalationReason: "x" });
      const started = Date.now();
      await intake.handleIncoming(text(restaurant.phone!, "hola"));
      assert.ok(Date.now() - started < 2_000, "ni siquiera espera");
      assert.equal(outbox.length, 0);
      assert.equal(marked.length, 0);
      assert.equal(modelCalls.length, 0);
      assert.equal((await messagesOf((await conversationByPhone(restaurant.phone!)).id)).length, 1);
    });

    it("espera y junta los mensajes seguidos: lee todo junto y responde una sola vez", { timeout: 20_000 }, async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const first = text(phone, "Calle 10 # 5-20");
      const second = text(phone, "Marta Ríos, 3001234567");
      const started = Date.now();
      await Promise.all([intake.handleIncoming(first), new Promise((r) => setTimeout(r, 500)).then(() => intake.handleIncoming(second))]);
      assert.ok(Date.now() - started >= intake.REPLY_DELAY_MS, "espera antes de responder");
      assert.deepEqual(modelCalls, ["Calle 10 # 5-20\nMarta Ríos, 3001234567"], "el modelo lee los dos como un solo turno");
      assert.equal(sentTo(phone).length, 1, "una sola respuesta");
      assert.match(plain(sentTo(phone)[0].text), /Serían \$ ?5\.000/);
      assert.equal(sentTo(phone)[0].replyTo, first.waMessageId, "cita el primer mensaje del turno");
      // El primero se retira al ver que llegó otro; el segundo lo marca leído y «escribiendo…».
      assert.deepEqual(marked.map((m) => m.wamid), [second.waMessageId, second.waMessageId]);
      assert.deepEqual(marked.map((m) => m.typing), [false, true]);
      const conversation = await conversationByPhone(phone);
      const stored = await messagesOf(conversation.id);
      assert.equal(conversation.processedThroughMessageId, stored.filter((m) => m.role === "restaurant").at(-1)?.id, "quedó procesado hasta el último");
    });

    it("lo que escribió con la central al frente no se cuela en el siguiente turno (el pedido nuevo no queda como de ayer)", { timeout: 20_000 }, async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Encargo" });
      await intake.handleIncoming(text(phone, "gracias"));
      const paused = await conversationByPhone(phone);
      assert.equal(paused.processedThroughMessageId, (await messagesOf(paused.id)).at(-1)?.id, "quedó atendido aunque el bot no respondió");

      // La central termina y el chat vuelve al bot; al otro día llega un pedido.
      await db.update(schema.conversations).set({ botPaused: false, escalationReason: null }).where(eq(schema.conversations.id, paused.id));
      await intake.handleIncoming(text(phone, "Calle 10 # 5-20, Marta Ríos 3001234567"));
      assert.deepEqual(modelCalls, ["Calle 10 # 5-20, Marta Ríos 3001234567"], "el «gracias» viejo no entra");
      const draft = (await conversationByPhone(phone)).draft as { actualizadoEn?: string } | null;
      assert.ok(draft?.actualizadoEn && Date.now() - Date.parse(draft.actualizadoEn) < 60_000, "el borrador lleva la hora de hoy");
    });

    describe("reacciones y la central hablando (piloto, 10/12)", () => {
      const reaction = (phone: string, emoji: string, to = "wamid.out.1") => ({ ...text(phone, ""), kind: "unsupported", type: "reaction", reaction: emoji, replyTo: to }) as unknown as IncomingMessage;

      it("una reacción queda en el chat y no se responde (#37)", async () => {
        const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
        await intake.handleIncoming(reaction(restaurant.phone!, "❤️"));
        assert.equal(outbox.length, 0);
        assert.equal(modelCalls.length, 0);
        const [stored] = await messagesOf((await conversationByPhone(restaurant.phone!)).id);
        assert.equal(stored.text, "[Reacción] ❤️");
        assert.equal(stored.replyToWaMessageId ?? (stored.incoming as { replyTo?: string } | null)?.replyTo, "wamid.out.1");
      });

      it("una reacción justo después de un pedido no lo deja sin respuesta", { timeout: 20_000 }, async () => {
        const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
        const phone = restaurant.phone!;
        await Promise.all([
          intake.handleIncoming(text(phone, "Calle 10 # 5-20, Marta Ríos 3001234567 en 10")),
          new Promise((r) => setTimeout(r, 500)).then(() => intake.handleIncoming(reaction(phone, "👍"))),
        ]);
        assert.deepEqual(modelCalls, ["Calle 10 # 5-20, Marta Ríos 3001234567 en 10"]);
        assert.equal(sentTo(phone).length, 1);
      });

      it("si la central le acaba de escribir, «Holaa» es para la central: el bot no responde (#49)", { timeout: 20_000 }, async () => {
        const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
        const phone = restaurant.phone!;
        const [conv] = await db.insert(schema.conversations).values({ phone }).returning();
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "agent", text: "Pedido A-19 el cliente no baja me ayudas por favor" });
        await intake.handleIncoming(text(phone, "Holaa"));
        await intake.handleIncoming(text(phone, "No quiere responder el cliente"));
        assert.equal(outbox.length, 0);
        assert.equal(modelCalls.length, 0);
      });

      it("con la central hablando, un pedido sí se atiende", { timeout: 20_000 }, async () => {
        const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
        const phone = restaurant.phone!;
        const [conv] = await db.insert(schema.conversations).values({ phone }).returning();
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "agent", text: "Listo, vuelve a enviarle el pedido" });
        await intake.handleIncoming(text(phone, "Calle 10 # 5-20, Marta Ríos 3001234567 en 10"));
        assert.equal(sentTo(phone).length, 1);
      });

      it("si después de la central habló el bot, le contesta al bot", { timeout: 20_000 }, async () => {
        const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
        const phone = restaurant.phone!;
        const [conv] = await db.insert(schema.conversations).values({ phone }).returning();
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "agent", text: "Hola" });
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "bot", text: "Por favor confírmame los datos" });
        await intake.handleIncoming(text(phone, "en 15 minutos"));
        assert.deepEqual(modelCalls, ["en 15 minutos"]);
      });
    });

    describe("la central devuelve el chat al bot (#43)", () => {
      /** Un chat que el bot pasó a la central a mitad de un pedido. */
      async function escalated() {
        const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
        const phone = restaurant.phone!;
        const [conv] = await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "El restaurante dio datos confusos." }).returning();
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "bot", text: ESCALATION_MESSAGE });
        return { phone, conv };
      }
      const giveBack = (id: number) => db.update(schema.conversations).set({ botPaused: false, escalationReason: null }).where(eq(schema.conversations.id, id));

      it("sin escribirle y sin nada nuevo: el bot calla, no manda un «ya puedo seguir»", async () => {
        const { phone, conv } = await escalated();
        await giveBack(conv.id);
        await intake.resumeAfterCentral(conv.id);
        assert.equal(sentTo(phone).length, 0);
      });

      it("el pedido que mandó mientras tanto se atiende, en vez de perderse", { timeout: 20_000 }, async () => {
        const { phone, conv } = await escalated();
        await intake.handleIncoming(text(phone, "Calle 10 # 5-20, Marta Ríos 3001234567 en 10"));
        assert.equal(outbox.length, 0, "con la central al frente el bot calla");
        await giveBack(conv.id);
        await intake.resumeAfterCentral(conv.id);
        assert.deepEqual(modelCalls, ["Calle 10 # 5-20, Marta Ríos 3001234567 en 10"]);
        assert.match(plain(sentTo(phone).at(-1)!.text), /Serían \$ ?5\.000/);
      });

      it("si la central le escribió, ya lo atendió: el bot no dice nada", async () => {
        const { phone, conv } = await escalated();
        await intake.handleIncoming(text(phone, "Calle 10 # 5-20, Marta Ríos 3001234567 en 10"));
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "agent", text: "Ya te lo creo yo" });
        await giveBack(conv.id);
        await intake.resumeAfterCentral(conv.id);
        assert.equal(sentTo(phone).length, 0);
        assert.equal(modelCalls.length, 0);
      });

      it("lo de hace más de 15 minutos no se retoma, y tampoco se le dice nada", async () => {
        const { phone, conv } = await escalated();
        await db.insert(schema.messages).values({ conversationId: conv.id, role: "restaurant", text: "Calle 10 # 5-20, Marta Ríos", createdAt: new Date(Date.now() - 20 * 60_000) });
        await giveBack(conv.id);
        await intake.resumeAfterCentral(conv.id);
        assert.equal(modelCalls.length, 0);
        assert.equal(sentTo(phone).length, 0);
      });
    });

    it("lo que escribe mientras la central revisa una dirección del bot sí es para el bot: entra en el siguiente turno", { timeout: 20_000 }, async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = { ...emptyDraft(), consultaAsesor: { entregas: [0], desde: new Date().toISOString(), motivo: "direccion" } };
      await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Consulta de dirección", draft: consulta });
      await intake.handleIncoming(text(phone, "y otro a la Calle 20 # 3-10"));
      assert.equal((await conversationByPhone(phone)).processedThroughMessageId, null, "queda pendiente");

      // La central responde y el chat vuelve al bot; el restaurante sigue.
      await db.update(schema.conversations).set({ botPaused: false, escalationReason: null, draft: null }).where(eq(schema.conversations.phone, phone));
      await intake.handleIncoming(text(phone, "Marta Ríos 3001234567"));
      assert.deepEqual(modelCalls, ["y otro a la Calle 20 # 3-10\nMarta Ríos 3001234567"]);
    });

    it("mientras la central revisa una dirección, al restaurante se le dice una sola vez que se sigue esperando", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = {
        ...emptyDraft(),
        entregas: [{ ...emptyDelivery(), direccionEntrega: "Callejón Los Robles 103" }],
        consultaAsesor: { entregas: [0], desde: new Date(Date.now() - 3 * 60_000).toISOString(), motivo: "direccion" },
      };
      await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Consulta de dirección: x", draft: consulta });
      await intake.handleIncoming(text(phone, "Hola aún nada?"));
      await intake.handleIncoming(text(phone, "hola?"));
      await intake.handleIncoming(text(phone, "gracias"));
      assert.equal(sentTo(phone).length, 1, "un solo aviso");
      assert.match(plain(sentTo(phone)[0].text), /^Sigo esperando que la central me confirme «Callejón Los Robles 103»/);
      assert.equal(modelCalls.length, 0);
    });

    it("con la consulta recién abierta (el mensaje llegó en la misma ráfaga), no se repite el aviso en el mismo segundo", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = {
        ...emptyDraft(),
        entregas: [{ ...emptyDelivery(), direccionEntrega: "Callejón Los Robles 103" }],
        consultaAsesor: { entregas: [0], desde: new Date().toISOString(), motivo: "direccion" },
      };
      await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Consulta de dirección: x", draft: consulta });
      await intake.handleIncoming(text(phone, "5 minutos"));
      assert.equal(sentTo(phone).length, 0);
    });

    it("el 29/11 de punta a punta: «¿aún nada?», la central interviene y devuelve el chat, y el pedido no se olvida", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const reason = "Consulta de dirección: «Callejón Los Robles 103» no aparece en el mapa.";
      const consulta: OrderDraft = {
        ...emptyDraft(),
        origenRestaurante: "Pizza Nona",
        entregas: [{ ...emptyDelivery(), direccionEntrega: "Callejón Los Robles 103", detalleDireccion: "T3", nombreCliente: "Marta Ríos" }],
        consultaAsesor: { entregas: [0], desde: new Date(Date.now() - 10 * 60_000).toISOString(), motivo: "direccion", razon: reason },
      };
      const [row] = await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: reason, draft: consulta }).returning();

      // «Es en valle del lili» y, nueve minutos después, «Hola aún nada?»: un solo aviso de que se sigue esperando.
      await intake.handleIncoming(text(phone, "Es en valle del lili"));
      await intake.handleIncoming(text(phone, "Hola aún nada?"));
      assert.equal(sentTo(phone).length, 1);
      assert.match(plain(sentTo(phone)[0].text), /^Sigo esperando que la central me confirme «Callejón Los Robles 103 · T3»/);

      // La central toca «Intervenir» (el bot calla) y devuelve el chat: queda otra vez esperando su respuesta, con el pedido.
      await db.update(schema.conversations).set({ escalationReason: TAKEOVER_REASON }).where(eq(schema.conversations.id, row.id));
      await intake.handleIncoming(text(phone, "Hola buenas noches"));
      await db.update(schema.conversations).set({ escalationReason: reason }).where(eq(schema.conversations.id, row.id));
      await intake.handleIncoming(text(phone, "Hola buenas noches"));
      assert.equal(sentTo(phone).length, 1, "ni «¿Para dónde necesitas el servicio hoy?» ni otro aviso");
      assert.equal(modelCalls.length, 0);
      const after = (await conversationByPhone(phone)).draft as OrderDraft;
      assert.equal(after.entregas[0].direccionEntrega, "Callejón Los Robles 103", "el pedido sigue ahí");
      assert.ok(after.consultaAsesor, "y la consulta sigue abierta");

      // La central responde: el bot sigue con ese pedido, sin que el restaurante repita la dirección.
      const advisor = await import("./advisor");
      assert.ok((await advisor.answerAdvisorQuery(row.id, [{ indice: 0, valida: true, precio: 5_000 }])).ok);
      assert.match(plain(sentTo(phone).at(-1)!.text), /La central confirmó la dirección ✅/);
      assert.equal((await conversationByPhone(phone)).botPaused, false);
    });

    it("«Ya no va ese domicilio» mientras la central revisa: se retira la consulta y el chat queda libre (3/12)", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = {
        ...emptyDraft(),
        entregas: [{ ...emptyDelivery(), direccionEntrega: "Callejón Los Robles 103" }],
        consultaAsesor: { entregas: [0], desde: new Date(Date.now() - 3 * 60_000).toISOString(), motivo: "direccion" },
      };
      await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Consulta de dirección: x", draft: consulta });
      await intake.handleIncoming(text(phone, "Ya no va ese domicilio, gracias"));
      assert.equal(plain(sentTo(phone)[0].text), "Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.");
      const row = await conversationByPhone(phone);
      assert.deepEqual([row.botPaused, row.escalationReason, row.draft], [false, null, null]);
    });

    it("cuando la central responde, lo que llegó mientras revisaba se atiende de una vez (3/12)", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = {
        ...emptyDraft(),
        entregas: [{ ...emptyDelivery(), direccionEntrega: "Callejón Los Robles 103" }],
        consultaAsesor: { entregas: [0], desde: new Date(Date.now() - 3 * 60_000).toISOString(), motivo: "direccion" },
      };
      const [row] = await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Consulta de dirección: x", draft: consulta }).returning();
      await intake.handleIncoming(text(phone, "y otro a la Calle 20 # 3-10, Luis 3009998877"));
      assert.equal(modelCalls.length, 0, "en cola mientras la central revisa");

      const advisor = await import("./advisor");
      const result = await advisor.answerAdvisorQuery(row.id, [{ indice: 0, valida: false }]);
      assert.ok(result.ok && result.rejected);
      await intake.resumePending(row.id, { onlyNews: true });
      assert.deepEqual(modelCalls, ["y otro a la Calle 20 # 3-10, Luis 3009998877"], "el pedido de la cola entra sin que vuelva a escribir");
    });

    it("si la central no encontró la dirección y en la cola solo hay un «hola», no se responde otra vez", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = {
        ...emptyDraft(),
        entregas: [{ ...emptyDelivery(), direccionEntrega: "Callejón Los Robles 103" }],
        consultaAsesor: { entregas: [0], desde: new Date(Date.now() - 3 * 60_000).toISOString(), motivo: "direccion", avisado: true },
      };
      const [row] = await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: "Consulta de dirección: x", draft: consulta }).returning();
      await intake.handleIncoming(text(phone, "hola"));
      const advisor = await import("./advisor");
      await advisor.answerAdvisorQuery(row.id, [{ indice: 0, valida: false }]);
      const before = sentTo(phone).length;
      await intake.resumePending(row.id, { onlyNews: true });
      assert.equal(modelCalls.length, 0);
      assert.equal(sentTo(phone).length, before);
    });

    it("si la central intervino, el bot no le dice nada al restaurante aunque haya una consulta abierta", async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const consulta: OrderDraft = { ...emptyDraft(), consultaAsesor: { entregas: [0], desde: new Date().toISOString(), motivo: "direccion" } };
      await db.insert(schema.conversations).values({ phone, botPaused: true, escalationReason: TAKEOVER_REASON, draft: consulta });
      await intake.handleIncoming(text(phone, "Hola aún nada?"));
      assert.equal(sentTo(phone).length, 0);
    });

    it("un mensaje viejo que quedó sin responder no entra en el turno de hoy", { timeout: 20_000 }, async () => {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      const phone = restaurant.phone!;
      const [conversation] = await db.insert(schema.conversations).values({ phone }).returning();
      const yesterday = new Date(Date.now() - 20 * 60 * 60_000);
      await db.insert(schema.messages).values({ conversationId: conversation.id, role: "restaurant", text: "Carrera 80 # 12-30", createdAt: yesterday, incoming: { kind: "text", text: "Carrera 80 # 12-30", replyTo: null } });
      await intake.handleIncoming(text(phone, "Calle 10 # 5-20, Marta Ríos 3001234567"));
      assert.deepEqual(modelCalls, ["Calle 10 # 5-20, Marta Ríos 3001234567"]);
      const after = await conversationByPhone(phone);
      assert.equal(after.processedThroughMessageId, (await messagesOf(after.id)).filter((m) => m.role === "restaurant").at(-1)?.id);
    });

    it("un número no registrado recibe un único aviso y pasa a la central sin gastar OpenAI", async () => {
      const stranger = "573009998877";
      const started = Date.now();
      await intake.handleIncoming(text(stranger, "hola quiero un domicilio"));
      assert.ok(Date.now() - started < 2_000, "no espera ni llama a OpenAI");
      assert.equal(modelCalls.length, 0);
      assert.equal(sentTo(stranger).length, 1);
      const conv = await conversationByPhone(stranger);
      assert.equal(conv.botPaused, true);
      assert.equal(conv.escalationReason, intake.UNKNOWN_NUMBER_REASON);

      // Si vuelve a escribir mientras sigue pausado, el bot se mantiene callado.
      await intake.handleIncoming(text(stranger, "¿hola?"));
      assert.equal(sentTo(stranger).length, 1);
      assert.equal(modelCalls.length, 0);
    });

    it("un restaurante inactivo tampoco pide y pasa a la central", async () => {
      const inactive = await createRestaurant({ name: "Cerrado", active: false, knownPickupLocation: PICKUP });
      await intake.handleIncoming(text(inactive.phone!, "un domi porfa"));
      assert.equal(modelCalls.length, 0);
      assert.equal(sentTo(inactive.phone!).length, 1);
      assert.equal((await conversationByPhone(inactive.phone!)).botPaused, true);
    });
  });

  describe("fotos en el chat", () => {
    /** Con el chat tomado por un asesor, `handleIncoming` solo anota el mensaje: no espera ni llama al modelo. */
    async function advisorChat() {
      const restaurant = await createRestaurant({ name: "Pizza Nona", knownPickupLocation: PICKUP, knownPickupAddress: "Calle 5 # 38-10" });
      await db.insert(schema.conversations).values({ phone: restaurant.phone!, botPaused: true, escalationReason: "x" });
      return restaurant.phone!;
    }
    const image = (phone: string, mediaId: string, caption: string | null) =>
      ({ waMessageId: `wamid.in.${++inbound}`, phone, profileName: null, timestamp: new Date(), kind: "image", mediaId, caption }) as IncomingMessage;

    async function withMediaDir(run: (dir: string) => Promise<void>) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "intake-media-"));
      const saved = { dir: process.env.MEDIA_DIR, simulated: process.env.WHATSAPP_SIMULADO };
      process.env.MEDIA_DIR = dir;
      process.env.WHATSAPP_SIMULADO = "true"; // el id de la foto es una ruta local, no de Meta
      try {
        await run(dir);
      } finally {
        for (const [key, value] of [["MEDIA_DIR", saved.dir], ["WHATSAPP_SIMULADO", saved.simulated]] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await fs.rm(dir, { recursive: true, force: true });
      }
    }

    it("una foto entrante se achica, queda en disco y el mensaje guarda solo la referencia", async () => {
      const phone = await advisorChat();
      await withMediaDir(async (dir) => {
        const source = path.join(dir, "entrada.jpg");
        await fs.writeFile(source, await sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#cc3366" } }).jpeg().toBuffer());

        await intake.handleIncoming(image(phone, source, "El pedido de Marta"));

        const [message] = await messagesOf((await conversationByPhone(phone)).id);
        assert.equal(message.text, "[Imagen] El pedido de Marta");
        assert.equal(message.mediaStatus, "stored");
        assert.match(message.mediaPath!, /^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.webp$/);
        assert.equal(message.mediaMime, "image/webp");
        assert.deepEqual([message.mediaWidth, message.mediaHeight], [1200, 900]);
        const file = await fs.readFile(path.join(dir, message.mediaPath!));
        assert.equal(message.mediaBytes, file.length);
        assert.equal(JSON.stringify(message).includes(file.toString("base64").slice(0, 40)), false, "ningún byte de la foto va en la fila");
      });
    });

    it("si la foto no se puede bajar, el mensaje queda solo con su texto y el turno sigue", async () => {
      const phone = await advisorChat();
      await withMediaDir(async (dir) => {
        const quiet = console.error;
        console.error = () => {};
        try {
          await intake.handleIncoming(image(phone, path.join(dir, "no-existe.jpg"), null));
        } finally {
          console.error = quiet;
        }
        const [message] = await messagesOf((await conversationByPhone(phone)).id);
        assert.equal(message.text, "[Imagen]");
        assert.deepEqual([message.mediaPath, message.mediaStatus], [null, null]);
      });
    });
  });

  describe("modo simulador (staging)", () => {
    async function simulation(w: World) {
      const sim = await createCourier({ name: "Moto sim 1", status: "busy", simulated: true });
      const tester = await createCourier({ name: "Probador", status: "available" });
      await db.insert(schema.simulatorControls).values({ phoneCourierId: tester.id, simCourierId: sim.id });
      const { trip } = await assignedTrip(w, {}, { courier: sim });
      return { sim, tester, trip };
    }

    it("un número de prueba que toca un botón actúa en nombre de la moto simulada que controla", { skip: SOLO_PASOS }, async () => {
      process.env.SIMULATOR_ENABLED = "1";
      const w = await world();
      const { sim, tester, trip } = await simulation(w);
      await intake.handleIncoming(button(tester.phone, `picked:${trip.id}`));
      assert.ok((await getAssignment(trip.id)).pickedUpAt, "la recogida es de la moto simulada");
      assert.equal(sentTo(sim.phone).length, 1, "el mensaje 2 queda en el chat de la moto");
      assert.equal(sentTo(tester.phone).length, 0);
      assert.ok((await messagesOf((await conversationByPhone(sim.phone)).id)).length >= 1, "lo que tocó queda en el chat de la moto");
    });

    it("también por texto: «ya recogí» lo hace la moto que controla", async () => {
      process.env.SIMULATOR_ENABLED = "1";
      const w = await world();
      const { tester, trip } = await simulation(w);
      await intake.handleIncoming(text(tester.phone, "ya recogí"));
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
    });

    it("sin el simulador encendido, el mismo botón no es suyo", async () => {
      process.env.SIMULATOR_ENABLED = "1"; // la moto simulada solo recibe pedidos con el simulador encendido
      const w = await world();
      const { tester, trip } = await simulation(w);
      delete process.env.SIMULATOR_ENABLED;
      await intake.handleIncoming(button(tester.phone, `picked:${trip.id}`));
      assert.equal((await getAssignment(trip.id)).pickedUpAt, null);
      assert.equal(plain(sentTo(tester.phone)[0].text), "Ese servicio ya no está a tu nombre");
    });

    it("un número de prueba que no controla ninguna moto se atiende como siempre", async () => {
      process.env.SIMULATOR_ENABLED = "1";
      const w = await world();
      const { trip } = await assignedTrip(w, {}, { courier: await createCourier({ name: "Moto sim 2", status: "busy", simulated: true }) });
      await intake.handleIncoming(button(w.courier.phone, `picked:${trip.id}`));
      assert.equal(plain(sentTo(w.courier.phone)[0].text), "Ese servicio ya no está a tu nombre");
    });
  });
});
