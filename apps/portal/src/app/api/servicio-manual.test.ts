import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { db, schema } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import {
  bot,
  createConversation,
  createRestaurant,
  getConversation,
  getTrip,
  installMocks,
  params,
  request,
  resetMocks,
  restoreMocks,
  type BotCall,
} from "@/test-support/portal-env";

/**
 * Servicio manual desde Conversaciones (docs/INTERVENCION-MANUAL.md, «Crear un
 * servicio a mano»): la central crea el servicio desde el chat que tiene tomado
 * cuando el bot se trabó. Se llama la ruta tal cual, contra la base de pruebas;
 * el bot es de mentiras y se revisa qué se le pidió. Sin `TEST_DATABASE_URL`
 * se salta.
 */

type Thread = typeof import("./conversations/[id]/route");
type Trips = typeof import("./trips/route");
let thread: Thread;
let trips: Trips;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  thread = await import("./conversations/[id]/route");
  trips = await import("./trips/route");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

const PICKUP = { lat: 3.42, lng: -76.54 };
const POINT = { lat: 3.37, lng: -76.53 };

/** Un restaurante registrado cuyo chat la central ya tomó, con un pedido a medias en el borrador del bot. */
async function takenChat(over: { pickup?: boolean } = {}) {
  const withPickup = over.pickup !== false;
  const chat = await createConversation({
    displayName: "Restaurante Demo",
    botPaused: true,
    escalationReason: "Un operador tomó el chat.",
    draft: { etapa: "cotizado", entregas: [{ direccionEntrega: "Caserío de Lili" }, { direccionEntrega: "El Caney" }] } as never,
    failedAttempts: 2,
  });
  const restaurant = await createRestaurant({
    name: "Restaurante Demo",
    phone: chat.phone,
    ...(withPickup ? { knownPickupAddress: "Cra 66 # 9-50", pickupDetail: "Local 12", knownPickupLocation: PICKUP } : {}),
  });
  return { chat, restaurant };
}

const SERVICE = { action: "service", address: "Cra 12 # 34-56", phone: "300 123 4567", price: 6_000, readyInMinutes: 10 };
/** «B-12» → 112: el lugar del código en la serie, para comparar si dos son consecutivos. */
const seriesIndex = (code: string) => (code.charCodeAt(0) - 65) * 100 + Number(code.slice(2));

const act = (id: number, body: unknown) => thread.POST(request("POST", `/api/conversations/${id}`, { body }), params({ id }));
const board = async () => (await (await trips.GET()).json()) as { id: number; kind: string; status: string; code: string; deliveryFee: number }[];
const calls = (path: string) => bot.calls.filter((c) => c.path === path);

/** El bot de mentiras: ubica la dirección y cotiza, o falla en lo que se le diga. */
function botAnswers(over: { geocode?: unknown; quote?: unknown } = {}) {
  bot.reply((call: BotCall) => {
    if (call.path === "/api/internal/geocode") return { body: over.geocode ?? { found: true, location: POINT, neighborhood: "Caserío de Lili" } };
    if (call.path === "/api/internal/quote") {
      return {
        body: over.quote ?? {
          km: 3.3,
          source: "calle",
          routable: true,
          coverage: "ok",
          price: 6_000,
          breakdown: { km: 3.3, table: 5_000, adjustment: 1_000, zone: { id: 1, name: "Río Lili" }, rule: null, total: 6_000 },
        },
      };
    }
    return { body: { ok: true } };
  });
}

describe("servicio manual en el portal (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  describe("«Crear servicio»", () => {
    it("crea el viaje pendiente con lo que puso la central, devuelve el chat al bot sin borrador y le pide al bot confirmar", async () => {
      const { chat, restaurant } = await takenChat();
      const before = Date.now();
      const res = await act(chat.id, { ...SERVICE, detail: "Torre 3 apto 702", name: " Ana ", readyInMinutes: 10, payment: "efectivo", collect: 67_000, notes: "Casa blanca" });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; tripId: number; code: string };
      assert.equal(body.ok, true);
      assert.match(body.code, /^[A-Z]-\d{2}$/);

      const trip = await getTrip(body.tripId);
      assert.deepEqual(
        [trip.kind, trip.status, trip.code, trip.conversationId, trip.restaurantId, trip.originRestaurantName],
        ["delivery", "pending", body.code, chat.id, restaurant.id, "Restaurante Demo"],
      );
      assert.deepEqual(
        [trip.pickupAddress, trip.pickupLocation, trip.deliveryAddress, trip.deliveryLocation],
        ["Cra 66 # 9-50, Local 12", PICKUP, "Cra 12 # 34-56 · Torre 3 apto 702", null],
      );
      assert.deepEqual(
        [trip.customerPhone, trip.customerName, trip.deliveryFee, trip.paymentMethod, trip.valueToCollect, trip.requiresCashReturn, trip.notes],
        ["3001234567", "Ana", 6_000, "efectivo", 67_000, true, "Casa blanca"],
      );
      const readyIn = (trip.readyAt!.getTime() - before) / 60_000;
      assert.ok(readyIn > 9.9 && readyIn < 10.2, `listo en ~10 min, no ${readyIn}`);

      // El pedido mal contado del bot no puede volver a confirmarse.
      const resumed = await getConversation(chat.id);
      assert.deepEqual([resumed.botPaused, resumed.escalationReason, resumed.draft, resumed.failedAttempts], [false, null, null, 0]);
      assert.deepEqual(calls("/api/internal/notify").map((c) => c.body), [{ serviceCreated: [body.tripId] }]);
    });

    it("sin lo opcional: solo dirección, teléfono, valor y el tiempo de la comida", async () => {
      const { chat } = await takenChat();
      const { tripId } = (await (await act(chat.id, SERVICE)).json()) as { tripId: number };
      const trip = await getTrip(tripId);
      assert.deepEqual(
        [trip.customerName, trip.readyAt !== null, trip.paymentMethod, trip.valueToCollect, trip.requiresCashReturn, trip.notes, trip.routeKm, trip.fareTablePrice],
        [null, true, null, null, false, null, null, null],
      );
    });

    it("aparece en Viajes, en Pendiente, con su código y su valor", async () => {
      const { chat } = await takenChat();
      const { tripId, code } = (await (await act(chat.id, SERVICE)).json()) as { tripId: number; code: string };
      const row = (await board()).find((t) => t.id === tripId);
      assert.deepEqual([row?.kind, row?.status, row?.code, row?.deliveryFee], ["delivery", "pending", code, 6_000]);
    });

    it("con la dirección ubicada guarda el punto, el barrio, los km y el desglose del precio si es el que salió de la tabla", async () => {
      const { chat } = await takenChat();
      botAnswers();
      const res = await act(chat.id, { ...SERVICE, location: POINT, neighborhood: "Caserío de Lili" });
      const trip = await getTrip(((await res.json()) as { tripId: number }).tripId);
      assert.deepEqual([trip.deliveryLocation, trip.deliveryZone], [POINT, "Caserío de Lili"]);
      assert.deepEqual([trip.routeKm, trip.routeSource], [3.3, "calle"]);
      assert.deepEqual([trip.fareTablePrice, trip.fareAdjustment, trip.fareZoneName, trip.fareRuleName], [5_000, 1_000, "Río Lili", null]);
      assert.deepEqual(calls("/api/internal/quote")[0].body, { pickup: PICKUP, point: POINT, restaurantId: (await db.select().from(schema.restaurants))[0].id });
    });

    it("si la central cambió el precio, no se guarda un desglose que no es el suyo", async () => {
      const { chat } = await takenChat();
      botAnswers();
      const res = await act(chat.id, { ...SERVICE, price: 8_000, location: POINT });
      const trip = await getTrip(((await res.json()) as { tripId: number }).tripId);
      assert.equal(trip.deliveryFee, 8_000);
      assert.deepEqual([trip.routeKm, trip.fareTablePrice, trip.fareAdjustment, trip.fareZoneName], [3.3, null, null, null]);
    });

    it("el servicio queda aunque el bot no responda: lo que no sale es el WhatsApp", async () => {
      const { chat } = await takenChat();
      bot.reply("network");
      const res = await act(chat.id, { ...SERVICE, location: POINT });
      assert.equal(res.status, 200);
      const trip = await getTrip(((await res.json()) as { tripId: number }).tripId);
      assert.deepEqual([trip.status, trip.deliveryFee, trip.routeKm, trip.deliveryLocation], ["pending", 6_000, null, POINT]);
      assert.equal((await getConversation(chat.id)).botPaused, false);
    });
  });

  describe("lo que no se acepta", () => {
    it("sin dirección, teléfono de 10 dígitos, valor o tiempo de la comida: 400, ningún viaje y el chat sigue tomado", async () => {
      const { chat } = await takenChat();
      for (const bad of [{ address: " " }, { phone: "12345" }, { phone: undefined }, { price: 0 }, { price: "6000" }, { readyInMinutes: 999 }, { readyInMinutes: undefined }, { readyInMinutes: null }]) {
        const res = await act(chat.id, { ...SERVICE, ...bad });
        assert.equal(res.status, 400, JSON.stringify(bad));
        assert.equal(typeof ((await res.json()) as { error: string }).error, "string");
      }
      assert.equal((await db.select().from(schema.trips)).length, 0);
      assert.equal((await getConversation(chat.id)).botPaused, true);
      assert.equal(bot.calls.length, 0);
    });

    it("dos toques seguidos crean un solo servicio: el segundo es 409 y no gasta un código", async () => {
      const { chat } = await takenChat();
      const [a, b] = await Promise.all([act(chat.id, SERVICE), act(chat.id, SERVICE)]);
      assert.deepEqual([a.status, b.status].sort(), [200, 409]);
      assert.equal((await db.select().from(schema.trips)).length, 1);
      assert.equal(calls("/api/internal/notify").length, 1);
      assert.equal((await act(chat.id, SERVICE)).status, 409);

      // El toque que perdió no se llevó un código: el siguiente servicio sigue al ganador.
      const [winner] = await db.select().from(schema.trips);
      const { chat: other } = await takenChat();
      const next = (await (await act(other.id, SERVICE)).json()) as { code: string };
      assert.equal(seriesIndex(next.code), (seriesIndex(winner.code) + 1) % 2600);
    });

    it("un chat que la central no tiene tomado (lo tiene el bot): 409", async () => {
      const chat = await createConversation({ botPaused: false });
      await createRestaurant({ phone: chat.phone, knownPickupAddress: "Cra 1 # 2-3", knownPickupLocation: PICKUP });
      assert.equal((await act(chat.id, SERVICE)).status, 409);
      assert.equal((await db.select().from(schema.trips)).length, 0);
    });

    it("un restaurante sin recogida registrada: 422 y el chat sigue tomado", async () => {
      const { chat } = await takenChat({ pickup: false });
      const res = await act(chat.id, SERVICE);
      assert.equal(res.status, 422);
      assert.match(((await res.json()) as { error: string }).error, /recogida/);
      assert.equal((await db.select().from(schema.trips)).length, 0);
      assert.equal((await getConversation(chat.id)).botPaused, true);
    });

    it("un chat que no es de un restaurante registrado (un motorizado, un número nuevo): 422", async () => {
      const chat = await createConversation({ botPaused: true, escalationReason: "Un operador tomó el chat." });
      const res = await act(chat.id, SERVICE);
      assert.equal(res.status, 422);
      assert.equal(((await res.json()) as { reason: string }).reason, "not_restaurant");
      assert.equal((await getConversation(chat.id)).botPaused, true);
    });
  });

  describe("«Ubicar y cotizar»", () => {
    it("ubica la dirección y sugiere el valor de la tabla, sin cambiar nada", async () => {
      const { chat, restaurant } = await takenChat();
      botAnswers();
      const res = await act(chat.id, { action: "quote", address: "  Cra 12   # 34-56 " });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { found: boolean; location: unknown; neighborhood: string; price: number; km: number; coverage: string };
      assert.deepEqual([body.found, body.location, body.neighborhood, body.price, body.km, body.coverage], [true, POINT, "Caserío de Lili", 6_000, 3.3, "ok"]);
      assert.deepEqual(calls("/api/internal/geocode")[0].body, { address: "Cra 12 # 34-56" });
      assert.deepEqual(calls("/api/internal/quote")[0].body, { pickup: PICKUP, point: POINT, restaurantId: restaurant.id });
      assert.equal((await db.select().from(schema.trips)).length, 0);
      assert.equal((await getConversation(chat.id)).botPaused, true);
    });

    it("la torre o el apartamento no cambian el punto: se ubica la calle", async () => {
      const { chat } = await takenChat();
      botAnswers();
      await act(chat.id, { action: "quote", address: "Cra 12 # 34-56", detail: "Torre 3 apto 702" });
      assert.deepEqual(calls("/api/internal/geocode")[0].body, { address: "Cra 12 # 34-56" });
    });

    it("una dirección que el mapa no ubica: found false, y la central escribe el valor", async () => {
      const { chat } = await takenChat();
      botAnswers({ geocode: { found: false, reason: "not_found" } });
      const body = (await (await act(chat.id, { action: "quote", address: "Donde Lucho" })).json()) as { found: boolean; price: number | null };
      assert.deepEqual([body.found, body.price], [false, null]);
      assert.equal(calls("/api/internal/quote").length, 0);
    });

    it("fuera de las zonas de servicio no hay precio, pero sí aviso", async () => {
      const { chat } = await takenChat();
      botAnswers({ quote: { km: 0, source: "linea_recta", routable: false, coverage: "fuera", price: null, breakdown: null } });
      const body = (await (await act(chat.id, { action: "quote", address: "Cra 12 # 34-56" })).json()) as { found: boolean; price: number | null; coverage: string };
      assert.deepEqual([body.found, body.price, body.coverage], [true, null, "fuera"]);
    });

    it("el bot caído no rompe: sin ubicación, la central escribe el valor", async () => {
      const { chat } = await takenChat();
      bot.reply("network");
      const res = await act(chat.id, { action: "quote", address: "Cra 12 # 34-56" });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { found: boolean }).found, false);
    });

    it("sin dirección: 400; restaurante sin recogida: 422", async () => {
      const { chat } = await takenChat();
      assert.equal((await act(chat.id, { action: "quote", address: " " })).status, 400);
      const { chat: bare } = await takenChat({ pickup: false });
      assert.equal((await act(bare.id, { action: "quote", address: "Cra 12 # 34-56" })).status, 422);
    });
  });
});
