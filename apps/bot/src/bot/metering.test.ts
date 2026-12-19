import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq, sql } from "drizzle-orm";

import { totalUsd, type Interpretation, type Usage } from "@dispatch/shared";
import {
  addUsagePrice,
  assignTripTo,
  cancelTrip,
  createErrandTrip,
  db,
  deliverTrip,
  listServiceUsage,
  saveFareRanges,
  schema,
  setServiceHours,
  usageDay,
  usageReport,
  type Restaurant,
} from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, createRestaurant, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import type { IncomingMessage } from "@/services/whatsapp/types";
import { buttonFrom, installMocks, outbox, resetMocks, restoreMocks, textFrom } from "@/test-support/bot-env";

/**
 * La medición de costos de punta a punta (docs/METRICAS-Y-COSTOS.md): el bot de
 * verdad contra Postgres. De mentiras solo es la red: lo que contestan OpenAI
 * (con sus tokens) y Google, y los envíos de WhatsApp. Cada prueba es un
 * criterio de la tarea #154.
 */

const PHONE = "573001112233";
const PICKUP = { lat: 3.45, lng: -76.53 };
const TOKENS = { prompt_tokens: 6_000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 4_000 } };
/** 2.000 × 1 + 4.000 × 0,5 + 200 × 10 USD por millón. */
const OPENAI_USD = 0.006;

type Fields = Partial<Interpretation["entregas"][number]>;
const model: Record<string, unknown>[] = [];
const network = { routes: true };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function fakeFetch(input: unknown): Promise<Response> {
  const url = String(input);
  if (url.includes("api.openai.com")) {
    const answer = model.shift();
    if (!answer) throw new Error("El modelo no tenía respuesta preparada");
    return json({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: TOKENS });
  }
  if (url.includes("maps.googleapis.com")) {
    const address = new URL(url).searchParams.get("address") ?? "";
    const [, road, number] = /^(Calle \d+) # (\S+?),?(?:\s|$)/.exec(address) ?? [];
    return json({
      status: "OK",
      results: [
        {
          formatted_address: `${road} #${number}, Cali, Valle del Cauca, Colombia`,
          geometry: { location: { lat: 3.46, lng: -76.53 }, location_type: "ROOFTOP" },
          address_components: [
            { long_name: number, types: ["street_number"] },
            { long_name: road, types: ["route"] },
            { long_name: "Cali", types: ["locality"] },
          ],
        },
      ],
    });
  }
  if (url.includes("routes.googleapis.com")) {
    if (!network.routes) throw new TypeError("fetch failed");
    return json({ routes: [{ distanceMeters: 2_000 }] });
  }
  throw new Error(`fetch inesperado: ${url}`);
}

let order: typeof import("./order");
let intake: typeof import("./intake");
let turns: typeof import("./turns");
let notify: typeof import("./notify");
let statuses: typeof import("./message-status");
let send: typeof import("@/app/api/internal/send/route");
let conversationQueries: typeof import("@/db/queries/conversation");
let restaurant: Restaurant;

const ENV = { GOOGLE_MAPS_API_KEY: "llave-de-prueba", INTERNAL_SECRET: "secreto-de-prueba" };
const originalFetch = globalThis.fetch;
const originalEnv = Object.fromEntries([...Object.keys(ENV), "ENGINE_URL", "OSRM_URL", "GEOCODE_SIMULADO"].map((key) => [key, process.env[key]]));

const delivery = (over: Fields = {}): Fields => ({
  direccionEntrega: "Calle 10 # 5-20",
  nombreCliente: "Cliente Uno",
  telefonoCliente: "3000000001",
  listoEnMinutos: 10,
  ...over,
});

/** Uno o más mensajes seguidos, como un solo turno: lo que hace `intake.ts`
 *  después de la espera. `null`: el modelo no llega a leerlo. */
async function says(text: string | string[], answer: Record<string, unknown> | null, replyTo: string | null = null) {
  if (answer) model.push(answer);
  return turn((Array.isArray(text) ? text : [text]).map((t) => ({ ...textFrom(PHONE, t), replyTo })));
}

const presses = (id: string) => turn([buttonFrom(PHONE, id)]);

async function turn(incoming: IncomingMessage[]) {
  const ids: number[] = [];
  let conversation = await conversationQueries.upsertConversationOnInbound(PHONE, null);
  for (const message of incoming) {
    const payload: schema.IncomingPayload =
      message.kind === "button"
        ? { kind: "button", buttonId: message.buttonId, title: message.title, replyTo: message.replyTo }
        : { kind: "text", text: message.kind === "text" ? message.text : "", replyTo: message.replyTo };
    const text = payload.kind === "text" ? payload.text : "[Botón]";
    ids.push(await conversationQueries.recordMessage(conversation.id, "restaurant", text, { waMessageId: message.waMessageId, incoming: payload }));
  }
  const rows = (await db.select().from(schema.messages).orderBy(schema.messages.id)).filter((row) => ids.includes(row.id));
  for (const merged of turns.mergeTurns(rows, incoming[0], () => false)) {
    conversation = await conversationQueries.upsertConversationOnInbound(PHONE, null);
    await order.handleRestaurant({ conversation, message: merged, restaurant });
  }
  return conversation;
}

const today = () => usageDay(new Date());
const services = () => listServiceUsage(today(), today());
const report = () => usageReport(today(), today());
const trips = () => db.select().from(schema.trips).orderBy(schema.trips.id);
const near = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual}, se esperaba ${expected}`);

async function placeOrder(...entregas: Fields[]) {
  const before = (await trips()).length;
  await says("Pedido", { entregas, intencion: "pedir" });
  await presses(order.CONFIRM_BUTTON_ID);
  return (await trips()).slice(before);
}

/** Que el viaje haya terminado hace rato: lo que llegue ya es posventa. */
const endedAgo = (tripId: number, minutes: number) =>
  db
    .update(schema.assignments)
    .set({ deliveredAt: new Date(Date.now() - minutes * 60_000) })
    .where(eq(schema.assignments.tripId, tripId));

async function assignAndDeliver(tripId: number) {
  const courier = await createCourier();
  assert.ok(await assignTripTo(tripId, courier.id));
  await notify.notifyAssigned(tripId);
  assert.ok(await deliverTrip(tripId, { place: "customer" }));
  await notify.notifyDelivered(tripId);
  return courier;
}

describe("medición de costos por servicio (#154)", { skip: integrationSkip }, () => {
  before(async () => {
    Object.assign(process.env, ENV);
    for (const key of ["ENGINE_URL", "OSRM_URL", "GEOCODE_SIMULADO"]) delete process.env[key];
    await installMocks();
    globalThis.fetch = fakeFetch as typeof fetch;
    conversationQueries = await import("@/db/queries/conversation");
    order = await import("./order");
    intake = await import("./intake");
    turns = await import("./turns");
    notify = await import("./notify");
    statuses = await import("./message-status");
    send = await import("@/app/api/internal/send/route");
  });

  after(async () => {
    restoreMocks();
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await closeTestDatabase();
  });

  beforeEach(async () => {
    await resetDatabase();
    resetMocks();
    model.length = 0;
    network.routes = true;
    await saveFareRanges([{ upToKm: null, price: 5_000 }]);
    // Abierto a cualquier hora en que corran las pruebas.
    await setServiceHours({ opensAt: "00:00", defaultDeadline: "23:59" });
    await db.insert(schema.settings).values({ key: "routing_config", value: { porCalle: true } });
    restaurant = await createRestaurant({ name: "Restaurante Uno", phone: PHONE, knownPickupAddress: "Calle 5 # 38-10", knownPickupLocation: PICKUP });
    for (const [key, value] of Object.entries({
      "fx:usd_cop": 4_000,
      "openai:gpt-4o-mini:input": 1,
      "openai:gpt-4o-mini:cached": 0.5,
      "openai:gpt-4o-mini:output": 10,
      "wa:service": 0.01,
      "google:geocode": 5,
      "google:geocode:free": 0,
      "google:route": 5,
      "google:route:free": 0,
    })) {
      await addUsagePrice({ key, value }, null);
    }
  });

  it("un pedido completo es un servicio: mensajes como en Conversaciones, OpenAI, Google, tiempos, precio y costo", async () => {
    // Cotiza, después lo pide, y lo confirma.
    await says("¿Cuánto a la Calle 10 # 5-20?", { entregas: [{ direccionEntrega: "Calle 10 # 5-20" }], intencion: "cotizar" });
    await says("Dale, para Cliente Uno, 3000000001, en 10", { entregas: [delivery()], intencion: "pedir" });
    await presses(order.CONFIRM_BUTTON_ID);
    const [trip] = await trips();
    const courier = await createCourier();
    assert.ok(await assignTripTo(trip.id, courier.id));
    await notify.notifyAssigned(trip.id);
    for (const button of [`going:${trip.id}`, `picked:${trip.id}`, `done:customer:finish:${trip.id}`]) await intake.handleIncoming(buttonFrom(courier.phone, button));

    // Meta cobra uno de los que entregó; los demás, gratis.
    const [charged, ...free] = outbox;
    const status = (wamid: string, type: string) =>
      statuses.handleMessageStatus({ id: wamid, status: "delivered", recipient_id: PHONE, pricing: { type, category: "service", billable: type === "regular" } });
    await status(charged.wamid, "regular");
    for (const message of free) await status(message.wamid, "free_customer_service");

    const [service, ...others] = await services();
    assert.equal(others.length, 0);
    const inThread = async (phone: string, role: schema.MessageRole) => {
      const rows = await db
        .select({ role: schema.messages.role })
        .from(schema.messages)
        .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
        .where(eq(schema.conversations.phone, phone));
      return rows.filter((row) => row.role === role).length;
    };
    near(service.service.sentRestaurant, await inThread(PHONE, "bot"), "enviados al restaurante");
    near(service.service.receivedRestaurant, await inThread(PHONE, "restaurant"), "recibidos del restaurante");
    near(service.service.sentCourier, await inThread(courier.phone, "bot"), "enviados al domiciliario");
    near(service.service.receivedCourier, await inThread(courier.phone, "restaurant"), "recibidos del domiciliario");
    assert.ok(service.service.sentCourier >= 2 && service.service.receivedCourier === 3);

    assert.equal(service.service.openaiCalls, 2);
    assert.equal(service.service.inputTokens, 4_000);
    assert.equal(service.service.cachedTokens, 8_000);
    assert.equal(service.service.outputTokens, 400);
    assert.equal(service.service.geocodeCalls, 1);
    assert.equal(service.service.routeCalls, 1);
    assert.equal(service.service.billed, 1);
    assert.equal(service.service.unreported, 0);
    near(service.service.openaiUsd, 2 * OPENAI_USD, "OpenAI");
    near(service.service.googleUsd, 0.01, "Google");
    near(service.service.waUsd, 0.01, "WhatsApp");
    near(service.service.openaiCop, 2 * OPENAI_USD * 4_000, "OpenAI en pesos");

    assert.equal(service.outcome, "delivered");
    assert.equal(service.price, 5_000);
    assert.equal(service.priceSource, "tabla");
    assert.equal(service.postsale.sentRestaurant + service.postsale.sentCourier, 0, "los avisos de cierre son del servicio");
    for (const at of [service.firstMessageAt, service.assignedAt, service.pickedUpAt, service.deliveredAt]) assert.ok(at instanceof Date);
    assert.ok(service.firstMessageAt! <= service.confirmedAt);

    const all = await report();
    near(totalUsd(all.usage.none), 0, "gasto sin servicio");
    near(totalUsd(all.total), totalUsd(service.service), "el total del día es el del servicio");
  });

  it("dos pedidos en un mensaje: cada uno se lleva la mitad y la suma cuadra", async () => {
    const created = await placeOrder(delivery(), delivery({ direccionEntrega: "Calle 20 # 8-30", nombreCliente: "Cliente Dos", telefonoCliente: "3000000002" }));
    assert.equal(created.length, 2);
    const [a, b] = await services();
    assert.equal(a.service.openaiCalls, 0.5);
    assert.equal(b.service.openaiCalls, 0.5);
    assert.equal(a.service.receivedRestaurant + b.service.receivedRestaurant, 2);
    assert.equal(a.service.geocodeCalls + b.service.geocodeCalls, 2);
    const all = await report();
    near(totalUsd(a.service) + totalUsd(b.service), totalUsd(all.total), "la suma de los dos");
    near(a.service.sentRestaurant + b.service.sentRestaurant, outbox.length, "los mensajes enviados");
  });

  it("varios mensajes seguidos son un turno: todos cuentan en el pedido", async () => {
    await says(["Hola", "Calle 10 # 5-20", "Cliente Uno 3000000001 en 10"], { entregas: [delivery()], intencion: "pedir" });
    await presses(order.CONFIRM_BUTTON_ID);
    const [service] = await services();
    assert.equal(service.service.receivedRestaurant, 4);
  });

  it("una cotización que no se pidió y un «gracias» suelto son gasto sin servicio del restaurante", async () => {
    await says("¿Cuánto a la Calle 10 # 5-20?", { entregas: [{ direccionEntrega: "Calle 10 # 5-20" }], intencion: "cotizar" });
    await says("muchas gracias", null);
    const all = await report();
    assert.equal(all.services.created, 0);
    assert.equal(all.usage.none.receivedRestaurant, 2);
    near(totalUsd(all.usage.none), totalUsd(all.total), "todo es gasto sin servicio");
    assert.ok(totalUsd(all.total) > 0);
    const own = all.restaurants.find((r) => r.restaurantId === restaurant.id);
    near(own?.noneUsd ?? 0, totalUsd(all.total), "es de ese restaurante");
    assert.equal(own?.serviceUsd, 0);
  });

  it("cotiza a un lugar y pide a otro: la primera cotización no entra en el servicio; un «gracias» en medio tampoco", async () => {
    await says("¿Cuánto a la Calle 10 # 5-20?", { entregas: [{ direccionEntrega: "Calle 10 # 5-20" }], intencion: "cotizar" });
    await says("gracias", null);
    await says("¿Y a la Calle 20 # 8-30?", { entregas: [{ direccionEntrega: "Calle 20 # 8-30" }], intencion: "cotizar" });
    await says("Dale, Cliente Uno 3000000001 en 10", { entregas: [delivery({ direccionEntrega: "Calle 20 # 8-30" })], intencion: "pedir" });
    await presses(order.CONFIRM_BUTTON_ID);
    const [service] = await services();
    assert.equal(service.service.openaiCalls, 2);
    assert.equal(service.service.receivedRestaurant, 3);
    const all = await report();
    assert.equal(all.usage.none.openaiCalls, 1);
    assert.equal(all.usage.none.receivedRestaurant, 2);
  });

  it("un pedido cancelado aparece con quién lo canceló y lo que alcanzó a costar", async () => {
    const [byRestaurant] = await placeOrder(delivery());
    await says("cancela el pedido", { entregas: [], cancelar: true });
    await presses(`cancelar:${byRestaurant.id}`);
    const [byCentral] = await placeOrder(delivery({ direccionEntrega: "Calle 20 # 8-30" }));
    assert.ok(await cancelTrip(byCentral.id, { reason: "Pedido duplicado o de prueba", charge: false }));

    const list = await services();
    const first = list.find((s) => s.tripId === byRestaurant.id)!;
    assert.equal(first.outcome, "cancelled_restaurant");
    assert.equal(first.service.openaiCalls, 2, "también el mensaje con que lo canceló");
    assert.ok(totalUsd(first.service) > 0);
    assert.equal(first.postsale.openaiCalls, 0);
    assert.equal(list.find((s) => s.tripId === byCentral.id)!.outcome, "cancelled_central");
  });

  it("un reclamo después de entregado es posventa de ese servicio, lo cite o no", async () => {
    const [trip] = await placeOrder(delivery());
    await assignAndDeliver(trip.id);
    await endedAgo(trip.id, 30);
    const [before] = await services();

    await says(`¿qué pasó con el ${trip.code}?`, { entregas: [], consulta: "estado" });
    // Sin código ni cita, es del único que terminó hace poco. Pasa a la central.
    const conversation = await says("el pedido llegó frío, quiero hablar con alguien", { entregas: [], confuso: true });
    const request = new Request("http://bot.test/api/internal/send", {
      method: "POST",
      headers: { "x-internal-secret": ENV.INTERNAL_SECRET },
      body: JSON.stringify({ conversationId: conversation.id, text: "Ya lo revisamos" }),
    });
    assert.equal((await send.POST(request)).status, 200);
    await intake.handleIncoming(textFrom(PHONE, "quedo atento a lo que me digan"));

    const [service] = await services();
    assert.deepEqual(service.service, before.service, "lo del servicio no cambia");
    assert.equal(service.postsale.openaiCalls, 2);
    assert.equal(service.postsale.receivedRestaurant, 3);
    assert.equal(service.postsale.sentAgentRestaurant, 1);
    assert.equal(service.signals.escalated, 1);
    assert.equal(service.signals.takeover, undefined, "el chat ya era de la central");
    assert.equal(service.viaCentral, true);
    assert.equal((await report()).services.postsale, 1);
  });

  it("preguntar por un pedido mientras se arma otro no le carga ese mensaje al nuevo", async () => {
    const [first] = await placeOrder(delivery());
    await says("Otro a la Calle 20 # 8-30", { entregas: [{ direccionEntrega: "Calle 20 # 8-30" }], intencion: "pedir" });
    await says(`¿ya salió el ${first.code}?`, { entregas: [], consulta: "estado" });
    await says("Cliente Dos 3000000002 en 15", { entregas: [delivery({ direccionEntrega: "Calle 20 # 8-30", listoEnMinutos: 15 })] });
    await presses(order.CONFIRM_BUTTON_ID);
    const [a, b] = await services();
    assert.equal(a.service.openaiCalls, 2);
    assert.equal(b.service.openaiCalls, 2);
  });

  it("un cambio sin decir de qué pedido se carga al que se elige después", async () => {
    const [first] = await placeOrder(delivery());
    const [second] = await placeOrder(delivery({ direccionEntrega: "Calle 20 # 8-30", nombreCliente: "Cliente Dos" }));
    await says("el cliente paga en efectivo", { entregas: [{ metodoPago: "efectivo" }] });
    await presses(`pedido:${second.id}`);
    const list = await services();
    assert.equal(list.find((s) => s.tripId === first.id)!.service.openaiCalls, 1);
    assert.equal(list.find((s) => s.tripId === second.id)!.service.openaiCalls, 2);
    assert.equal((await report()).usage.none.openaiCalls, 0);
  });

  it("un encargo se lleva lo que se habló antes de crearlo, también lo de la central", async () => {
    const conversation = await says("necesito que me compren una bolsa de hielo", { entregas: [], encargo: true });
    const request = new Request("http://bot.test/api/internal/send", {
      method: "POST",
      headers: { "x-internal-secret": ENV.INTERNAL_SECRET },
      body: JSON.stringify({ conversationId: conversation.id, text: "Serían 8.000, ¿lo hacemos?" }),
    });
    assert.equal((await send.POST(request)).status, 200);
    await intake.handleIncoming(textFrom(PHONE, "sí, háganlo"));
    const created = await createErrandTrip(conversation.id, 8_000);
    assert.ok(created.ok);
    await notify.notifyErrandCreated(created.value.id);

    const [service] = await services();
    assert.equal(service.kind, "errand");
    assert.equal(service.priceSource, "central");
    assert.equal(service.viaCentral, true);
    assert.equal(service.service.openaiCalls, 1);
    assert.equal(service.service.receivedRestaurant, 2);
    assert.equal(service.service.sentAgentRestaurant, 1);
    assert.equal(service.service.sentRestaurant, 2);
    assert.equal((await report()).usage.none.receivedRestaurant, 0);
  });

  it("las señales de error: repreguntó lo mismo y el restaurante corrigió un dato", async () => {
    await says("Calle 10 # 5-20", { entregas: [{ direccionEntrega: "Calle 10 # 5-20" }], intencion: "pedir" });
    await says("ahí están los datos", { entregas: [{ direccionEntrega: "Calle 10 # 5-20" }] });
    await says("Cliente Uno 3000000001 en 10", { entregas: [delivery()] });
    await says("el teléfono es 3000000009", { entregas: [delivery({ telefonoCliente: "3000000009" })] });
    await presses(order.CONFIRM_BUTTON_ID);
    const [service] = await services();
    assert.equal(service.signals.repeat_question, 1);
    assert.equal(service.signals.restaurant_correction, 1);
    assert.equal(service.botMistake, true);
    assert.equal(service.viaCentral, false);
  });

  it("los mensajes de turno del domiciliario son gasto sin servicio y de ningún restaurante", async () => {
    const courier = await createCourier({ status: "offline", simulated: true });
    model.push({ tipo: "otro", resumen: null });
    await intake.handleIncoming(textFrom(courier.phone, "me conecto"));
    const all = await report();
    assert.equal(all.usage.none.receivedCourier, 1);
    assert.equal(all.usage.none.openaiCalls, 1);
    assert.ok(all.restaurants.some((r) => r.restaurantId === null && r.noneUsd > 0));
  });

  it("si Google no responde la ruta, se cuenta la llamada y el respaldo, y no se cobra", async () => {
    network.routes = false;
    // Un medidor propio: el del proceso recuerda 30 s que Google está caído.
    const { createGoogleRoutes, createLiveRouter } = await import("../../../../packages/shared/src/domain/google-routes");
    const { createRoadRouter } = await import("../../../../packages/shared/src/domain/road-distance");
    const seen: string[] = [];
    const router = createLiveRouter(createGoogleRoutes({ apiKey: "x", log: () => {} }), createRoadRouter({ url: "" }), async (google, d) => seen.push(`${google}:${d.source}`));
    await router.distance(PICKUP, { lat: 3.46, lng: -76.53 });
    await router.distance(PICKUP, { lat: 3.46, lng: -76.53 });
    assert.deepEqual(seen, ["failed:linea_recta", "cooldown:linea_recta"]);
  });

  it("el acuse de Meta puede llegar antes que el registro, y varias veces: el mensaje se cuenta y se cobra una vez", async () => {
    const pricing = { type: "regular", category: "service", billable: true };
    const status = (name: "sent" | "delivered" | "read", withPricing: boolean) =>
      statuses.handleMessageStatus({ id: "wamid.adelantado", status: name, recipient_id: PHONE, ...(withPricing ? { pricing } : {}) });
    const usage = async (): Promise<Usage> => (await report()).total;

    await status("sent", true);
    assert.equal((await usage()).billed, 0, "enviado no es entregado: Meta todavía no lo cobra");
    const conversation = await conversationQueries.upsertConversationOnInbound(PHONE, null);
    await conversationQueries.recordMessage(conversation.id, "bot", "Hola", { waMessageId: "wamid.adelantado" });
    await status("read", false);
    await status("delivered", true);

    const total = await usage();
    assert.equal(total.sentRestaurant, 1);
    assert.equal(total.billed, 1);
    near(total.waUsd, 0.01, "una sola vez");
  });

  it("lo que no salió o no llegó no cuenta como enviado", async () => {
    const conversation = await conversationQueries.upsertConversationOnInbound(PHONE, null);
    await conversationQueries.recordMessage(conversation.id, "bot", "No salió", { sent: false });
    await conversationQueries.recordMessage(conversation.id, "bot", "No llegó", { waMessageId: "wamid.fallido" });
    await statuses.handleMessageStatus({ id: "wamid.fallido", status: "failed", recipient_id: PHONE });
    assert.equal((await report()).total.sentRestaurant, 0);
  });

  it("si guardar las métricas falla, el pedido se completa igual y la falla queda en el registro", async () => {
    const errors: string[] = [];
    const original = console.error;
    await db.execute(sql`alter table usage_events rename to usage_events_caida`);
    console.error = (...args: unknown[]) => void errors.push(args.join(" "));
    try {
      const [trip] = await placeOrder(delivery());
      assert.ok(trip, "el pedido se creó");
      await assignAndDeliver(trip.id);
      const [row] = await trips();
      assert.equal(row.status, "delivered");
      await statuses.handleMessageStatus({ id: outbox[0].wamid, status: "delivered", recipient_id: PHONE });
    } finally {
      console.error = original;
      await db.execute(sql`alter table usage_events_caida rename to usage_events`);
    }
    const logged = errors.filter((line) => line.startsWith("[metricas]"));
    assert.ok(logged.length > 0);
    assert.ok(outbox.length >= 4, "los mensajes salieron");
    for (const line of logged) assert.doesNotMatch(line, /wamid|3000000001|Calle/, "el registro no lleva datos del pedido");
  });
});
