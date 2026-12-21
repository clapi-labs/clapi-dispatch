import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { cancelTrip, db, declareReturnDebt, deliverTrip, getReturnDebt, openDebtClaims, openReturnDebts, recordDebtClaim, saveCourierRoute, schema, setWeekPaid, WEEKLY_DUES_KEY } from "@dispatch/shared/db";
import { DUES_CLEARED_TEXT, DUES_DISCONNECTED_TEXT } from "@dispatch/shared";
import { addDays, bogotaDate, weekStart } from "@dispatch/shared/domain/week";
import { closeTestDatabase, createCourier, createRestaurant, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import {
  assignedTrip,
  getCourier,
  getAssignment,
  installMocks,
  minutesAgo,
  outbox,
  plain,
  resetMocks,
  restoreMocks,
  sentTo,
  setAssignment,
  whatsapp,
  world,
  type World,
} from "@/test-support/bot-env";

/** Prueba del flujo por pasos («Recogí», mensaje 2, recordatorios): desde el 13/12 el
 *  domiciliario recibe un solo mensaje. El flujo y sus pruebas siguen en la rama
 *  `flujo/domiciliario-por-pasos`. */
const SOLO_PASOS = "flujo por pasos (rama flujo/domiciliario-por-pasos)";

/**
 * Los mensajes que el bot le manda al motorizado y al restaurante, y lo que
 * corre el tick (`notify.ts`): el formato de los mensajes 1 y 2, los
 * recordatorios, el cierre de la espera al cliente y los reclamos de datáfono o
 * plata. WhatsApp y OpenAI son simulados; el viaje, las asignaciones, los
 * pendientes y la demanda son los de verdad, en el Postgres de pruebas. La
 * primera parte (el formato) no necesita base.
 */

type Notify = typeof import("./notify");
type Trip = typeof schema.trips.$inferSelect;
let notify: Notify;

before(async () => {
  await installMocks();
  notify = await import("./notify");
});

after(restoreMocks);

// ---------------------------------------------------------------------------
// El formato de los mensajes (puro: sin base)
// ---------------------------------------------------------------------------

const trip = (over: Partial<Trip> = {}) =>
  ({
    id: 1,
    code: "A-07",
    originRestaurantName: "Pizza Nona",
    pickupAddress: "Calle 5 # 38-10",
    pickupLocation: { lat: 3.45, lng: -76.53 },
    deliveryAddress: "Calle 10 # 5-20 · Torre 2 apto 301",
    deliveryLocation: { lat: 3.46, lng: -76.52 },
    deliveryZone: "Ciudad Jardín",
    customerName: "Marta Ríos",
    customerPhone: "3001234567",
    valueToCollect: null,
    paymentMethod: null,
    notes: null,
    readyAt: null,
    ...over,
  }) as Trip;

describe("returnFirstText: la sugerencia de devolverse", () => {
  const now = new Date("2026-12-04T20:00:00-05:00");
  it("de otro restaurante y listo más tarde, lo dice así", () => {
    const text = notify.returnFirstText({
      aboard: [{ code: "A-07", restaurant: "Pizza Nona" }],
      restaurant: "La Brasa",
      readyAt: new Date("2026-12-04T20:10:00-05:00"),
      minutes: 3.4,
      now,
    });
    assert.match(text ?? "", /este pedido es en La Brasa, cerca de tu ruta y está listo a las/);
    assert.match(text ?? "", /A-07 llega unos 3 min después/);
  });

  it("sin nada a bordo antes de la recogida, nada", () => {
    assert.equal(notify.returnFirstText({ aboard: [], restaurant: "Pizza Nona", readyAt: null, minutes: 2, now }), null);
  });
});

describe("mensaje único: todo el servicio de una vez", () => {
  it("lleva dónde recoger con su mapa, a dónde llevarlo con Waze y Google Maps a la entrega, y el cliente", () => {
    const text = notify.singleTicket(trip(), "Pedro Gómez");
    assert.match(text, /^🛵 \*Pedro, tienes un nuevo pedido A-07\*/);
    assert.match(text, /\*Recoge en:\* Pizza Nona · Calle 5 # 38-10\nhttps:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=3\.45,-76\.53/);
    assert.match(text, /\*Llévalo a:\* Calle 10 # 5-20 · Torre 2 apto 301/);
    assert.match(text, /\*Cliente:\* Marta Ríos · 300 123 4567/);
    assert.match(text, /\*Ruta en Waze:\* https:\/\/waze\.com\/ul\?ll=3\.46,-76\.52&navigate=yes/);
    assert.match(text, /\*Ruta en Google Maps:\* https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=3\.46,-76\.52/);
    assert.ok(!text.includes("waze.com/ul?ll=3.45"), "Waze solo a la entrega");
    assert.ok(!text.includes("Recogí"));
  });

  it("sin punto de entrega en el mapa, busca la calle sin torre ni apto; sin punto aprobado por la central, lo avisa", () => {
    const sinPunto = notify.singleTicket(trip({ deliveryLocation: null, kind: "delivery" }), "Pedro");
    assert.ok(sinPunto.includes(notify.UNLOCATED_DELIVERY_NOTE));
    assert.doesNotMatch(sinPunto, /waze\.com/);
  });

  it("«En portería» sale siempre, con o sin cobro", () => {
    assert.match(notify.singleTicket(trip({ paymentMethod: "efectivo", valueToCollect: 30_000 }), "Pedro"), /toca «Entregado» o «En portería»\.$/);
    assert.match(notify.singleTicket(trip({ paymentMethod: "transferencia" }), "Pedro"), /toca «Entregado» o «En portería»\.$/);
  });

  it("dice cuánto cobra él por el domicilio", () => {
    assert.match(notify.singleTicket(trip({ deliveryFee: 7_000 }), "Pedro"), /💵 \*Tu domicilio:\* \$\s7\.000, te lo paga el restaurante\./);
  });

  it("siempre dice cuándo está listo según el restaurante", () => {
    assert.match(notify.singleTicket(trip({ readyAt: new Date(Date.now() + 15 * 60_000) }), "Pedro"), /\*Está listo a las:\* \d{1,2}:\d{2}/);
    assert.match(notify.singleTicket(trip({ readyAt: new Date(Date.now() - 5 * 60_000) }), "Pedro"), /\*Está listo:\* ya, desde las \d{1,2}:\d{2}/);
    assert.ok(notify.singleTicket(trip({ readyAt: null }), "Pedro").includes("*Está listo:* el restaurante no dijo la hora."));
  });

  it("con datáfono le dice que lo pida en el restaurante", () => {
    assert.ok(notify.singleTicket(trip({ paymentMethod: "datafono" }), "Pedro").includes("Pide el datáfono en el restaurante."));
  });
});

describe("mensaje 1: solo para ir a recoger", () => {
  it("lleva el pedido, dónde recoger, la ruta en Waze con las coordenadas y cómo seguir", () => {
    const text = notify.pickupTicket(trip(), "Pedro Gómez");
    assert.match(text, /^🛵 \*Pedro, tienes un nuevo pedido A-07\*/);
    assert.match(text, /\*Recoge en:\* Pizza Nona · Calle 5 # 38-10/);
    assert.match(text, /\*Va para:\* Ciudad Jardín/);
    assert.match(text, /\*Ruta en Waze:\* https:\/\/waze\.com\/ul\?ll=3\.45,-76\.53&navigate=yes/);
    assert.match(text, /Toca «Recogí» cuando tengas el pedido: ahí te mando a dónde va\./);
    assert.match(text, /toca ese botón en vez de «Recogí»\./);
  });

  it("no adelanta lo que es del mensaje 2: ni la dirección de entrega ni el cliente", () => {
    const text = notify.pickupTicket(trip(), "Pedro");
    assert.ok(!text.includes("Calle 10 # 5-20"));
    assert.ok(!text.includes("Marta"));
    assert.ok(!text.includes("300 123 4567"));
    assert.ok(!text.includes("3001234567"));
    assert.ok(!text.includes("3.46,-76.52"), "ni el punto de entrega");
  });

  it("sin nombre, el saludo es genérico", () => {
    assert.match(notify.pickupTicket(trip(), null), /^🛵 \*Tienes un nuevo pedido A-07\*/);
    assert.match(notify.pickupTicket(trip(), "  "), /^🛵 \*Tienes un nuevo pedido A-07\*/);
  });

  it("solo el primer nombre", () => {
    assert.match(notify.pickupTicket(trip(), "Juan Pablo Rodríguez"), /\*Juan, tienes un nuevo pedido/);
  });

  it("sin dirección de recogida, nombra solo al restaurante y busca en Waze por nombre", () => {
    const text = notify.pickupTicket(trip({ pickupAddress: null, pickupLocation: null }), "Pedro");
    assert.match(text, /\*Recoge en:\* Pizza Nona\n/);
    assert.match(text, new RegExp(`https://waze\\.com/ul\\?q=${encodeURIComponent("Pizza Nona, Cali").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}&navigate=yes`));
  });

  it("sin coordenadas busca por la dirección, en Cali", () => {
    const text = notify.pickupTicket(trip({ pickupLocation: null }), "Pedro");
    assert.ok(text.includes(`https://waze.com/ul?q=${encodeURIComponent("Calle 5 # 38-10, Cali")}&navigate=yes`));
  });

  it("«Está listo a las» solo si la comida todavía no está lista", () => {
    assert.match(notify.pickupTicket(trip({ readyAt: new Date(Date.now() + 15 * 60_000) }), "Pedro"), /\*Está listo a las:\* \d{1,2}:\d{2}/);
    assert.ok(!notify.pickupTicket(trip({ readyAt: new Date(Date.now() - 5 * 60_000) }), "Pedro").includes("Está listo a las"));
    assert.ok(!notify.pickupTicket(trip({ readyAt: null }), "Pedro").includes("Está listo a las"));
  });

  it("el cobro va aquí, porque tiene que saber antes de salir si necesita base o datáfono", () => {
    assert.ok(plain(notify.pickupTicket(trip({ paymentMethod: "efectivo", valueToCollect: 50_000 }), "Pedro")).includes("Cobra en efectivo $ 50.000."));
    assert.ok(notify.pickupTicket(trip({ paymentMethod: "efectivo" }), "Pedro").includes("Cobra en efectivo."));
    assert.ok(notify.pickupTicket(trip({ paymentMethod: "transferencia" }), "Pedro").includes("Ya está pagado: al cliente no le cobres."));
    const datafono = plain(notify.pickupTicket(trip({ paymentMethod: "datafono", valueToCollect: 30_000 }), "Pedro"));
    assert.ok(datafono.includes("💳 El cliente paga con tarjeta: $ 30.000."));
    assert.ok(datafono.includes("*Pide el datáfono en el restaurante.*"));
    assert.ok(plain(notify.pickupTicket(trip({ valueToCollect: 20_000 }), "Pedro")).includes("Valor del pedido: $ 20.000."));
    assert.ok(!notify.pickupTicket(trip(), "Pedro").includes("Cobra"));
  });

  it("le dice cuánto cobra por el domicilio y que se lo paga el restaurante, aparte del cobro al cliente", () => {
    const text = plain(notify.pickupTicket(trip({ deliveryFee: 6_000, paymentMethod: "transferencia" }), "Pedro"));
    assert.ok(text.includes("💵 *Tu domicilio:* $ 6.000, te lo paga el restaurante."), text);
    assert.ok(text.indexOf("Tu domicilio") < text.indexOf("Ya está pagado"), "el domicilio va antes del cobro al cliente");
    assert.ok(!notify.pickupTicket(trip({ deliveryFee: 0 }), "Pedro").includes("Tu domicilio"), "sin precio no se inventa");
    assert.ok(plain(notify.errandTicket(trip({ kind: "errand", deliveryFee: 8_000, notes: "Dos gaseosas" }), "Pedro")).includes("💵 *Tu domicilio:* $ 8.000"));
  });

  it("las indicaciones y el aviso de que aprovecha un regreso van cuando hay", () => {
    const text = notify.pickupTicket(trip({ notes: "Billete de 100 mil" }), "Pedro", { sameTrip: "♻️ *Aprovecha y devuelve el datáfono en Pizza Nona.*" });
    assert.match(text, /\*Indicaciones:\* Billete de 100 mil/);
    assert.match(text, /♻️ \*Aprovecha y devuelve el datáfono en Pizza Nona\.\*/);
    assert.ok(!notify.pickupTicket(trip(), "Pedro").includes("Indicaciones"));
  });

  it("cada idea va en su párrafo, separadas por una línea en blanco", () => {
    const parts = notify.pickupTicket(trip({ notes: "x" }), "Pedro").split("\n\n");
    assert.ok(parts.length >= 6);
    assert.ok(parts.every((p) => p.trim().length > 0));
  });
});

describe("mensaje 2: lo necesario para entregar", () => {
  it("lleva la dirección completa, el cliente con su teléfono formateado y la ruta en Waze al punto de entrega", () => {
    const text = notify.deliveryTicket(trip());
    assert.match(text, /^📦 \*Perfecto, ahora lleva el pedido A-07\*/);
    assert.match(text, /\*Entrega en:\* Calle 10 # 5-20 · Torre 2 apto 301/);
    assert.match(text, /\*Cliente:\* Marta Ríos · 300 123 4567/);
    assert.match(text, /\*Ruta en Waze:\* https:\/\/waze\.com\/ul\?ll=3\.46,-76\.52&navigate=yes/);
    assert.match(text, /Cuando lo entregues, toca «Entregado» o «En portería»\./);
  });

  it("sin punto en el mapa (la aprobó la central): no hay enlace de Waze y se le dice en una línea; el mensaje de asignación también lo avisa", () => {
    const sinPunto = trip({ deliveryLocation: null });
    const text = notify.deliveryTicket(sinPunto);
    assert.doesNotMatch(text, /waze\.com/);
    assert.ok(text.includes(notify.UNLOCATED_DELIVERY_NOTE));
    assert.match(text, /\*Entrega en:\* Calle 10 # 5-20 · Torre 2 apto 301/);
    const pickup = notify.pickupTicket(sinPunto, "Pedro");
    assert.ok(pickup.includes(notify.UNLOCATED_DELIVERY_NOTE));
    assert.match(pickup, /\*Ruta en Waze:\* https:\/\/waze\.com\/ul\?ll=3\.45,-76\.53/, "la recogida sí tiene su ruta");
    assert.ok(!notify.pickupTicket(trip(), "Pedro").includes(notify.UNLOCATED_DELIVERY_NOTE), "con punto no se dice nada");
  });

  it("ya no habla de recoger", () => {
    const text = notify.deliveryTicket(trip());
    assert.ok(!text.includes("Recoge en"));
    assert.ok(!text.includes("Calle 5 # 38-10"));
    assert.ok(!text.includes("3.45,-76.53"));
  });

  it("el cliente puede tener solo nombre, solo teléfono o ninguno", () => {
    assert.match(notify.deliveryTicket(trip({ customerPhone: null })), /\*Cliente:\* Marta Ríos\n/);
    assert.match(notify.deliveryTicket(trip({ customerName: null })), /\*Cliente:\* 300 123 4567/);
    assert.ok(!notify.deliveryTicket(trip({ customerName: null, customerPhone: null })).includes("Cliente:"));
  });

  it("un teléfono que no es de 10 dígitos se deja como llegó", () => {
    assert.match(notify.deliveryTicket(trip({ customerName: null, customerPhone: "6025551" })), /\*Cliente:\* 6025551/);
  });

  it("repite el cobro y las indicaciones", () => {
    const text = plain(notify.deliveryTicket(trip({ paymentMethod: "efectivo", valueToCollect: 45_000, notes: "Torre B, portería" })));
    assert.ok(text.includes("Cobra en efectivo $ 45.000."));
    assert.ok(text.includes("*Indicaciones:* Torre B, portería"));
  });

  it("si la recogida la marcó el GPS, le dice cómo declarar el datáfono o la plata", () => {
    assert.ok(notify.deliveryTicket(trip(), { byGps: true }).includes("Escríbeme «llevo datáfono» o «quedé debiendo»."));
    assert.ok(!notify.deliveryTicket(trip()).includes("llevo datáfono"));
  });
});

describe("otros mensajes", () => {
  it("el cliente no contestó: devolver el pedido al restaurante", () => {
    assert.equal(notify.undeliveredText(trip()), "⏰ El cliente del pedido A-07 no contestó. Devuélvelo a Pizza Nona y toca «Devolví el pedido».");
  });

  it("recordatorio de «Voy en camino» y de «Recogí», con y sin nombre", () => {
    assert.equal(notify.goingReminderText(trip(), "Pedro Gómez"), "⏰ Pedro, ¿ya vas por el pedido A-07? Recoge en Pizza Nona.");
    assert.equal(notify.goingReminderText(trip(), null), "⏰ ¿Ya vas por el pedido A-07? Recoge en Pizza Nona.");
    assert.equal(notify.pickupReminderText(trip(), "Pedro Gómez"), "⏰ Pedro, el pedido A-07 ya está listo en Pizza Nona. ¿Vas en camino?");
    assert.equal(notify.pickupReminderText(trip(), null), "⏰ El pedido A-07 ya está listo en Pizza Nona. ¿Vas en camino?");
  });
});

// ---------------------------------------------------------------------------
// Con la base
// ---------------------------------------------------------------------------

beforeEach(async () => {
  resetMocks();
  delete process.env.BOT_HOST;
  delete process.env.WHATSAPP_SIMULADO;
  if (integrationSkip) return;
  await resetDatabase();
});

const toCourier = (w: World) => sentTo(w.courier.phone);
const toRestaurant = (w: World) => sentTo(w.restaurantConversation.phone);

async function setBotConfig(value: Record<string, unknown>) {
  await db.insert(schema.settings).values({ key: "bot_config", value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}
async function setDemand(level: "alta" | "baja") {
  await db.insert(schema.demandState).values({ id: 1, level }).onConflictDoUpdate({ target: schema.demandState.id, set: { level } });
}

/** Un pedido asignado con su mensaje 1 ya enviado. */
async function ticketed(w: World, over: Parameters<typeof assignedTrip>[1] = {}, who?: Parameters<typeof assignedTrip>[2]) {
  const t = await assignedTrip(w, over, who);
  await notify.notifyAssigned(t.trip.id);
  outbox.length = 0;
  return t;
}

/** El motorizado entregó: el pedido queda entregado y su pendiente, anotado. */
async function debtWithDeliveredTrip(w: World, reason: "datafono" | "plata", over: { restaurantName?: string; restaurantId?: number | null } = {}) {
  const { trip: t } = await assignedTrip(w);
  const { debt } = await declareReturnDebt({
    courierId: w.courier.id,
    reason,
    restaurantName: over.restaurantName ?? "Pizza Nona",
    restaurantId: over.restaurantId === undefined ? w.restaurant.id : over.restaurantId,
    tripId: t.id,
    declaredBy: "courier",
  });
  await setAssignment(t.id, { seenAt: minutesAgo(10), pickedUpAt: minutesAgo(5) });
  await deliverTrip(t.id, { place: "customer" });
  return { trip: t, debt };
}

describe("notify.ts: avisos y tick (Postgres)", { skip: integrationSkip }, () => {
  after(closeTestDatabase);

  describe("moto asignada (notifyAssigned)", () => {
    it("el motorizado recibe un solo mensaje con todo y los botones de entrega; tocar «Recogí» o el GPS no mandan otro", async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const tickets = toCourier(w);
      assert.equal(tickets.length, 1);
      const text = plain(tickets[0].text);
      assert.match(text, /^🛵 \*Pedro, tienes un nuevo pedido A-\d+\*/);
      assert.match(text, /\*Recoge en:\* Pizza Nona · Calle 5 # 38-10/);
      assert.match(text, /\*Llévalo a:\*/);
      assert.ok(tickets[0].buttons.some((b) => b.id === `done:customer:finish:${t.id}`));
      assert.ok(!tickets[0].buttons.some((b) => b.id.startsWith("picked:") || b.id.startsWith("pickdebt:")));
      await notify.notifyPicked(t.id, { byGps: true });
      assert.equal(toCourier(w).length, 1, "no hay mensaje 2");
    });

    it("el motorizado recibe el mensaje 1 con sus tres botones de recogida", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const [ticket] = toCourier(w);
      assert.match(plain(ticket.text), /^🛵 \*Pedro, tienes un nuevo pedido A-\d+\*/);
      assert.match(plain(ticket.text), /\*Recoge en:\* Pizza Nona · Calle 5 # 38-10/);
      assert.deepEqual(ticket.buttons.map((b) => b.id), [`picked:${t.id}`, `pickdebt:datafono:${t.id}`, `pickdebt:plata:${t.id}`]);
      assert.ok(!ticket.text.includes("Marta"), "todavía sin los datos del cliente");
    });

    it("con el aviso extra encendido, al restaurante se le dice quién va, citando su pedido, y sin el número del domiciliario", async () => {
      const w = await world();
      await setBotConfig({ notifyRestaurantOnAssign: true });
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const [msg] = toRestaurant(w);
      assert.equal(msg.text, `🛵 Pedido ${t.code}: va Pedro Gómez.`);
      assert.equal(msg.replyTo, t.sourceWaMessageId);
      assert.ok(!msg.text.includes(w.courier.phone));
    });

    it("asignada al confirmar: el aviso es la confirmación, con el precio y quién va", async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w, { deliveryFee: 5_000 });
      await notify.notifyAssigned(t.id, { atConfirmation: true });
      const text = plain(toRestaurant(w)[0].text);
      assert.match(text, new RegExp(`^Listo, servicio confirmado ✅\\s+Pedido ${t.code} · \\$ 5\\.000\\s`));
      assert.match(text, /Va Pedro Gómez\./);
    });

    it("por defecto el aviso extra de asignación está apagado: el restaurante no recibe nada; al confirmar, sí", async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      assert.equal(toRestaurant(w).length, 0);
      assert.equal(toCourier(w).length, 1);
      const second = await assignedTrip(w);
      outbox.length = 0;
      await notify.notifyAssigned(second.trip.id, { atConfirmation: true });
      assert.equal(toRestaurant(w).length, 1);
    });

    it("un pedido sin moto o que no existe no manda nada", async () => {
      const w = await world();
      const loose = await (await import("@dispatch/shared/db/test-db")).createTrip({ conversationId: w.restaurantConversation.id });
      await notify.notifyAssigned(loose.id);
      await notify.notifyAssigned(99_999);
      assert.equal(outbox.length, 0);
    });

    it("un pedido sin conversación de restaurante (del simulador) solo le avisa a la moto", async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w, { conversationId: null });
      await notify.notifyAssigned(t.id, { atConfirmation: true });
      assert.equal(toCourier(w).length, 1);
      assert.equal(outbox.length, 1);
    });

    it("si recoge donde ya tiene un datáfono pendiente, se le dice que aproveche y la plata entra en su ruta", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      await debtWithDeliveredTrip(w, "datafono");
      const { debt: owed } = await debtWithDeliveredTrip(w, "plata");
      outbox.length = 0;
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      assert.match(plain(toCourier(w)[0].text), /♻️ \*Aprovecha y devuelve el datáfono y paga en Pizza Nona\.\*/);
      assert.ok((await getReturnDebt(owed.id))?.resolvedAt === null);
      const [row] = await db.select().from(schema.returnDebts).where(eq(schema.returnDebts.id, owed.id));
      assert.ok(row.routedAt, "la plata de ese restaurante entra en su ruta");
    });
  });

  describe("la ruta, en un mensaje aparte", () => {
    it("con un solo pedido no hay ruta: solo el pedido", async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      assert.equal(toCourier(w).length, 1);
      assert.ok(toCourier(w)[0].text.startsWith("🛵 *Pedro, tienes un nuevo pedido"));
    });

    it("con dos pedidos, el pedido llega limpio y la ruta va después, numerada y con flechas", async () => {
      const w = await world();
      const first = await ticketed(w);
      const second = await assignedTrip(w);
      await notify.notifyAssigned(second.trip.id);
      const [ticket, route] = toCourier(w);
      assert.match(ticket.text, /^🛵 \*Pedro, tienes un nuevo pedido/);
      assert.ok(!ticket.text.includes("Tu ruta"));
      assert.match(route.text, /^🧭 \*Tu ruta recomendada\*/);
      assert.match(route.text, new RegExp(`1️⃣ Recoge ${first.trip.code} en Pizza Nona\n⬇️\n2️⃣ `));
    });

    it("no se repite si la ruta solo avanza; sí («actualizada») si entra otra parada", async () => {
      const w = await world();
      await ticketed(w);
      await ticketed(w);
      assert.equal(await notify.sendCourierRoute(w.courier.id), false);
      const third = await assignedTrip(w);
      await notify.notifyAssigned(third.trip.id);
      const route = toCourier(w).find((m) => m.text.includes("Tu ruta"));
      assert.match(route?.text ?? "", /^🔄 \*Tu ruta actualizada\*/);
    });

    it("un regreso (datáfono) entra en la ruta con su restaurante", async () => {
      const w = await world();
      const brasa = await createRestaurant({ name: "La Brasa", knownPickupAddress: "Cra 1 # 2-3", knownPickupLocation: { lat: 3.44, lng: -76.52 } });
      await declareReturnDebt({ courierId: w.courier.id, reason: "datafono", restaurantName: "La Brasa", restaurantId: brasa.id, declaredBy: "central" });
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const route = toCourier(w).find((m) => m.text.includes("Tu ruta"))?.text ?? "";
      assert.match(route, /Devuelve el datáfono en La Brasa/);
      assert.match(route, /Recoge A-\d+ en Pizza Nona/);
    });
  });

  describe("el pedido en el momento justo", () => {
    /** Ya lleva uno; el segundo, de otro restaurante, va después de entregarlo (ruta en serie) y su comida está en `readyIn` min. */
    async function inSeries(w: World, readyIn: number, opts: { sameRestaurant?: boolean } = {}) {
      const first = await ticketed(w);
      const elsewhere = opts.sameRestaurant
        ? {}
        : { restaurantId: (await createRestaurant({ name: "La Brasa", knownPickupAddress: "Cra 1 # 2-3", knownPickupLocation: { lat: 3.44, lng: -76.52 } })).id, originRestaurantName: "La Brasa", pickupAddress: "Cra 1 # 2-3", pickupLocation: { lat: 3.44, lng: -76.52 } };
      const second = await assignedTrip(w, { readyAt: new Date(Date.now() + readyIn * 60_000), ...elsewhere });
      await saveCourierRoute(w.courier.id, [
        { tipo: "R", pedido: first.trip.id },
        { tipo: "C", pedido: first.trip.id },
        { tipo: "R", pedido: second.trip.id },
        { tipo: "C", pedido: second.trip.id },
      ]);
      await notify.notifyAssigned(second.trip.id);
      return { first, second };
    }

    it("si antes tiene que entregar otro, no se le manda todavía: solo una línea de que viene otro", async () => {
      const w = await world();
      const { first, second } = await inSeries(w, 40);
      const sent = toCourier(w);
      assert.equal(sent.length, 1);
      assert.match(sent[0].text, new RegExp(`^📌 Después de entregar ${first.trip.code} tienes otro pedido cerca`));
      assert.equal((await getAssignment(second.trip.id))?.notifiedAt, null);
    });

    it("al entregar el primero, el tick le manda el segundo", async () => {
      const w = await world();
      const { first, second } = await inSeries(w, 40);
      assert.deepEqual(await notify.sendDeferredTickets(), [], "todavía no: le falta entregar");
      outbox.length = 0;
      await setAssignment(first.trip.id, { seenAt: minutesAgo(10), pickedUpAt: minutesAgo(5) });
      await deliverTrip(first.trip.id, { place: "customer" });
      assert.deepEqual(await notify.sendDeferredTickets(), [second.trip.id]);
      assert.match(toCourier(w)[0].text, new RegExp(`tienes un nuevo pedido ${second.trip.code}`));
      assert.ok((await getAssignment(second.trip.id))?.notifiedAt);
      assert.deepEqual(await notify.sendDeferredTickets(), [], "una sola vez");
    });

    it("si ya le toca salir para llegar cuando la comida esté lista, se le manda aunque no haya entregado", async () => {
      const w = await world();
      const { second } = await inSeries(w, 3);
      assert.match(toCourier(w)[0].text, new RegExp(`tienes un nuevo pedido ${second.trip.code}`));
      assert.ok((await getAssignment(second.trip.id))?.notifiedAt);
    });

    it("si antes recoge otro en el mismo restaurante, se le manda ya aunque la ruta entregue en medio", async () => {
      const w = await world();
      const { second } = await inSeries(w, 40, { sameRestaurant: true });
      assert.match(toCourier(w)[0].text, new RegExp(`tienes un nuevo pedido ${second.trip.code}`));
      assert.ok((await getAssignment(second.trip.id))?.notifiedAt);
    });

    it("si ya llegó a ese restaurante, el tick se lo manda aunque le falte entregar otro", async () => {
      const w = await world();
      const { second } = await inSeries(w, 40);
      assert.deepEqual(await notify.sendDeferredTickets(), []);
      await setAssignment(second.trip.id, { atPickupAt: new Date() });
      assert.deepEqual(await notify.sendDeferredTickets(), [second.trip.id]);
      assert.deepEqual(await notify.sendDeferredTickets(), [], "una sola vez");
    });

    it("recoger los dos y luego entregar los dos: se le mandan de una vez, con la ruta", async () => {
      const w = await world();
      const first = await ticketed(w);
      const second = await assignedTrip(w, { readyAt: new Date(Date.now() + 40 * 60_000) });
      await saveCourierRoute(w.courier.id, [
        { tipo: "R", pedido: first.trip.id },
        { tipo: "R", pedido: second.trip.id },
        { tipo: "C", pedido: first.trip.id },
        { tipo: "C", pedido: second.trip.id },
      ]);
      await notify.notifyAssigned(second.trip.id);
      const [ticket, route] = toCourier(w);
      assert.match(ticket.text, new RegExp(`tienes un nuevo pedido ${second.trip.code}`));
      assert.match(route.text, /^🧭 \*Tu ruta recomendada\*/);
    });

    it("si se lo quitan antes de avisarle, no se le dice nada", async () => {
      const w = await world();
      const { second } = await inSeries(w, 40);
      outbox.length = 0;
      await notify.notifyUnassigned(second.trip.id, w.courier.id);
      assert.equal(toCourier(w).length, 0);
    });
  });

  describe("devolverse por un pedido con comida encima: sugerencia, no orden", () => {
    /** Lleva A recogido; el engine pone la recogida de B antes de entregar A. */
    async function returnFirst(w: World, order: "R C C" | "C R C", delay: number | null = 2.6) {
      const first = await ticketed(w);
      await setAssignment(first.trip.id, { seenAt: minutesAgo(5), pickedUpAt: minutesAgo(1) });
      const second = await assignedTrip(w);
      const stops =
        order === "R C C"
          ? [{ tipo: "R" as const, pedido: second.trip.id }, { tipo: "C" as const, pedido: first.trip.id }, { tipo: "C" as const, pedido: second.trip.id }]
          : [{ tipo: "C" as const, pedido: first.trip.id }, { tipo: "R" as const, pedido: second.trip.id }, { tipo: "C" as const, pedido: second.trip.id }];
      await saveCourierRoute(w.courier.id, stops);
      await db.insert(schema.engineEvaluations).values({
        tripId: second.trip.id,
        status: "decided",
        courierId: w.courier.id,
        response: { motos: [{ id: String(w.courier.id), retraso_a_bordo_min: delay }] },
      });
      outbox.length = 0;
      await notify.notifyAssigned(second.trip.id);
      return { first, second, text: plain(toCourier(w)[0].text) };
    }

    it("se le dice por qué conviene: mismo restaurante, ya está listo y cuánto se demora el que lleva", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { first, text } = await returnFirst(w, "R C C");
      assert.match(
        text,
        new RegExp(`💡 \\*Sugerencia de ruta:\\* este pedido es del mismo restaurante donde recogiste ${first.trip.code} y ya está listo\\.`),
      );
      assert.match(text, new RegExp(`Te conviene devolverte por él y entregar los dos seguidos: ${first.trip.code} llega unos 3 min después\\.`));
      assert.match(text, new RegExp(`Si ya estás por entregar ${first.trip.code}, entrégalo primero y luego vienes\\.`));
    });

    it("sin los minutos del engine (asignado a mano), la sugerencia va sin el número", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { text } = await returnFirst(w, "R C C", null);
      assert.match(text, /Te conviene devolverte por él y entregar los dos seguidos\./);
    });

    it("si la ruta entrega primero lo que lleva, no hay sugerencia", async () => {
      const w = await world();
      const { text } = await returnFirst(w, "C R C");
      assert.ok(!text.includes("Sugerencia de ruta"));
    });
  });

  describe("«Recogí», «Voy en camino», cambios y quitarle el pedido", () => {
    it("el mensaje 2 cita el mensaje 1 de ese pedido y trae los botones de entrega", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const ticket = toCourier(w)[0];
      outbox.length = 0;
      await notify.notifyPicked(t.id);
      const [msg] = toCourier(w);
      assert.equal(msg.replyTo, ticket.wamid);
      assert.deepEqual(msg.buttons.map((b) => b.id), [`done:customer:finish:${t.id}`, `done:gate:finish:${t.id}`, `noanswer:${t.id}`]);
    });

    it("«Voy en camino» no responde, salvo que sea el botón viejo o la agencia lo pida", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await notify.notifyGoing(t.id);
      assert.equal(outbox.length, 0);
      await notify.notifyGoing(t.id, { old: true });
      assert.equal(toCourier(w).length, 1);
    });

    it("un cambio del restaurante le llega al motorizado citando su ficha", async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const ticket = toCourier(w)[0];
      outbox.length = 0;
      await notify.notifyTripUpdated(t.id, "la comida ya está lista");
      assert.equal(toCourier(w)[0].text, `📢 ${t.code}: la comida ya está lista`);
      assert.equal(toCourier(w)[0].replyTo, ticket.wamid);
    });

    it("un cambio en un pedido sin moto no avisa a nadie", async () => {
      const w = await world();
      const loose = await (await import("@dispatch/shared/db/test-db")).createTrip({ conversationId: w.restaurantConversation.id });
      await notify.notifyTripUpdated(loose.id, "x");
      assert.equal(outbox.length, 0);
    });

    it("se le avisa que el pedido ya no está a su nombre", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await notify.notifyUnassigned(t.id, w.courier.id);
      assert.equal(toCourier(w)[0].text, `📢 El pedido ${t.code} ya no está a tu nombre, no vayas a recogerlo`);
      outbox.length = 0;
      await notify.notifyUnassigned(99_999, w.courier.id);
      await notify.notifyUnassigned(t.id, 99_999);
      assert.equal(outbox.length, 0);
    });

    it("si ya lo llevaba recogido, se le dice que lo pasaron a otra moto y espere a la central", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      outbox.length = 0;
      await notify.notifyUnassigned(t.id, w.courier.id, { pickedUp: true });
      assert.match(toCourier(w)[0].text, new RegExp(`^📢 El pedido ${t.code} ya no está a tu nombre: la central lo pasó a otra moto\\. Si ya lo tienes contigo, espera la indicación de la central`));
    });

    it("la ficha que se reenvía va en la fase en que está el pedido", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t, assignment } = await ticketed(w);
      const send = (a: Parameters<typeof notify.sendCourierTicket>[3]) => notify.sendCourierTicket(w.courier.phone, t, "Pedro", { ...a, courierId: w.courier.id });
      await send(assignment);
      assert.match(plain(toCourier(w)[0].text), /nuevo pedido/);
      outbox.length = 0;
      await send({ ...assignment, seenAt: minutesAgo(5), pickedUpAt: minutesAgo(1) });
      assert.match(plain(toCourier(w)[0].text), /Perfecto, ahora lleva el pedido/);
      assert.equal(toCourier(w)[0].buttons.length, 3);
      outbox.length = 0;
      await send({ ...assignment, seenAt: minutesAgo(5), pickedUpAt: minutesAgo(3), customerWaitAt: minutesAgo(1) });
      assert.deepEqual(toCourier(w)[0].buttons.map((b) => b.id), [`done:customer:finish:${t.id}`, `done:gate:finish:${t.id}`], "esperando al cliente: sin «no contesta»");
      outbox.length = 0;
      await send({ ...assignment, seenAt: minutesAgo(5), pickedUpAt: minutesAgo(3), customerWaitAt: minutesAgo(2), undeliveredAt: minutesAgo(1) });
      assert.match(plain(toCourier(w)[0].text), /no contestó\. Devuélvelo a Pizza Nona/);
      assert.deepEqual(toCourier(w)[0].buttons.map((b) => b.id), [`returned:${t.id}`]);
    });
  });

  describe("noticeLateRestaurants(): la moto se va a pasar de la hora prometida", () => {
    const NOW = new Date("2026-12-10T20:00:00Z"); // 15:00 en Cali
    const setup = async (promisedInMin: number, courierLat: number) => {
      const w = await world();
      const { trip } = await assignedTrip(w, { promisedPickupAt: new Date(NOW.getTime() + promisedInMin * 60_000), pickupLocation: { lat: 3.45, lng: -76.53 } });
      await db.update(schema.couriers).set({ lat: courierLat, lng: -76.53, locationUpdatedAt: new Date(NOW.getTime() - 20_000) }).where(eq(schema.couriers.id, w.courier.id));
      return { w, trip };
    };

    it("le avisa al restaurante una sola vez, con la hora nueva y la disculpa", async () => {
      const { w, trip } = await setup(5, 3.2); // a ~28 km: no llega en 5 min
      assert.deepEqual(await notify.noticeLateRestaurants(NOW), [trip.id]);
      const [msg] = toRestaurant(w);
      assert.match(msg.text, new RegExp(`^⏱️ Pedido ${trip.code}: Pedro Gómez va un poco tarde\\. Llegará a las \\d{2}:\\d{2}, unos \\d+ min después de lo que te dijimos \\(15:05\\)\\. Disculpa la demora\\.$`));
      assert.deepEqual(await notify.noticeLateRestaurants(NOW), [], "no lo repite");
      assert.equal(toRestaurant(w).length, 1);
    });

    it("a tiempo no avisa nada", async () => {
      const { w } = await setup(25, 3.45);
      assert.deepEqual(await notify.noticeLateRestaurants(NOW), []);
      assert.equal(toRestaurant(w).length, 0);
    });

    it("sin GPS al día no se inventa una demora", async () => {
      const { w } = await setup(5, 3.2);
      await db.update(schema.couriers).set({ locationUpdatedAt: new Date(NOW.getTime() - 30 * 60_000) }).where(eq(schema.couriers.id, w.courier.id));
      assert.deepEqual(await notify.noticeLateRestaurants(NOW), []);
    });

    it("con la central al frente del chat, o con el pedido ya recogido, no se mete", async () => {
      const paused = await setup(5, 3.2);
      await db.update(schema.conversations).set({ botPaused: true }).where(eq(schema.conversations.id, paused.w.restaurantConversation.id));
      assert.deepEqual(await notify.noticeLateRestaurants(NOW), []);
      assert.equal(toRestaurant(paused.w).length, 0);
    });

    it("un pedido ya recogido no se avisa", async () => {
      const { w, trip } = await setup(5, 3.2);
      await db.update(schema.assignments).set({ pickedUpAt: NOW }).where(eq(schema.assignments.tripId, trip.id));
      assert.deepEqual(await notify.noticeLateRestaurants(NOW), []);
      assert.equal(toRestaurant(w).length, 0);
    });
  });

  describe("noticeLostGps(): la moto conectada que perdió el GPS (#36)", () => {
    // 15:00 en Cali: abierto con el horario por defecto.
    const AFTERNOON = new Date("2026-12-10T20:00:00Z");
    const before = (minutes: number) => new Date(AFTERNOON.getTime() - minutes * 60_000);
    const lastReport = (courierId: number, at: Date) =>
      db.update(schema.couriers).set({ lat: 3.42, lng: -76.53, locationUpdatedAt: at }).where(eq(schema.couriers.id, courierId));

    it("a los 5 minutos sin ubicación le escribe qué pasa y qué hacer, una sola vez", async () => {
      const w = await world();
      await lastReport(w.courier.id, before(7));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [w.courier.id]);
      const [msg] = toCourier(w);
      assert.equal(
        msg.text,
        "📍 Pedro, no nos está llegando tu ubicación desde las 14:53. Revisa que Traccar Client esté abierto y en *Start*, y que tengas datos o señal. Mientras no llegue la ubicación, los pedidos se les asignan a otras motos.",
      );
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [], "no le repite el aviso");
    });

    it("si vuelve la señal y la pierde otra vez, se le avisa de nuevo", async () => {
      const w = await world();
      await lastReport(w.courier.id, before(7));
      await notify.noticeLostGps(AFTERNOON);
      await lastReport(w.courier.id, before(0));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), []);
      await lastReport(w.courier.id, before(6));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [w.courier.id]);
    });

    it("con un pedido encima: que siga con lo que lleva", async () => {
      const w = await world();
      await assignedTrip(w);
      await lastReport(w.courier.id, before(7));
      await notify.noticeLostGps(AFTERNOON);
      assert.match(toCourier(w).at(-1)!.text, /Sigue con lo que llevas normal, pero mientras no llegue la ubicación no te podemos asignar pedidos nuevos\.$/);
    });

    it("quieta (esperando en un restaurante) no se le escribe por callar: solo tras mucho más", async () => {
      const w = await world();
      await assignedTrip(w);
      await lastReport(w.courier.id, before(12));
      await db.update(schema.couriers).set({ locationMoving: false }).where(eq(schema.couriers.id, w.courier.id));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [], "12 min quieta: no es un GPS perdido");
      await lastReport(w.courier.id, before(31));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [w.courier.id], "31 min sin ningún reporte sí");
    });

    it("si sigue sin arreglarlo, se le recuerda a los 15, 30 y 60 minutos, con cuánto lleva", async () => {
      const w = await world();
      await lastReport(w.courier.id, before(7));
      await notify.noticeLostGps(AFTERNOON);
      outbox.length = 0;
      await lastReport(w.courier.id, before(16));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [w.courier.id]);
      assert.match(toCourier(w)[0].text, /llevas más de 15 min sin ubicación/);
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [], "una sola vez por tramo");
      await lastReport(w.courier.id, before(31));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [w.courier.id]);
      assert.match(toCourier(w).at(-1)!.text, /más de 30 min/);
      await lastReport(w.courier.id, before(61));
      await notify.noticeLostGps(AFTERNOON);
      assert.match(toCourier(w).at(-1)!.text, /más de 1 h/);
    });

    it("quien se entera por primera vez a los 40 minutos recibe un solo mensaje, no tres", async () => {
      const w = await world();
      await lastReport(w.courier.id, before(40));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), [w.courier.id]);
      assert.equal(toCourier(w).length, 1);
    });

    it("antes de 5 minutos, desconectada o con todo cerrado, no escribe", async () => {
      const w = await world();
      await lastReport(w.courier.id, before(4));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), []);
      await lastReport(w.courier.id, before(7));
      // 03:00 en Cali.
      assert.deepEqual(await notify.noticeLostGps(new Date("2026-12-10T08:00:00Z")), []);
      await db.update(schema.couriers).set({ status: "offline" }).where(eq(schema.couriers.id, w.courier.id));
      assert.deepEqual(await notify.noticeLostGps(AFTERNOON), []);
      assert.equal(outbox.length, 0);
    });
  });

  describe("remindCouriers(): recordatorios (una vez por asignación)", () => {
    it("a quien no ha confirmado después de seenReminderMinutes: «¿ya vas por el pedido?», con «Voy en camino» y «Recogí»", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(4) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
      const [msg] = toCourier(w);
      assert.equal(msg.text, `⏰ Pedro, ¿ya vas por el pedido ${t.code}? Recoge en Pizza Nona.`);
      assert.deepEqual(msg.buttons.map((b) => b.id), [`going:${t.id}`, `picked:${t.id}`]);
      assert.ok((await getAssignment(t.id)).seenReminderAt);
    });

    it("cita el mensaje 1 del pedido", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await assignedTrip(w);
      await notify.notifyAssigned(t.id);
      const ticket = toCourier(w)[0];
      outbox.length = 0;
      await setAssignment(t.id, { assignedAt: minutesAgo(4) });
      await notify.remindCouriers();
      assert.equal(toCourier(w)[0].replyTo, ticket.wamid);
    });

    it("antes de tiempo no recuerda nada", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(1) });
      assert.deepEqual(await notify.remindCouriers(), []);
      assert.equal(outbox.length, 0);
      assert.equal((await getAssignment(t.id)).seenReminderAt, null);
    });

    it("respeta lo que configure la agencia", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      await setBotConfig({ seenReminderMinutes: 1 });
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(2) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
    });

    it("solo lo recuerda una vez: el siguiente tick no repite el mismo aviso", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(4) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
      assert.deepEqual(await notify.remindCouriers(), []);
      assert.equal(toCourier(w).length, 1);
    });

    it("dos ticks a la vez no lo mandan dos veces (se reclama con un UPDATE condicional)", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(4) });
      const [a, b] = await Promise.all([notify.remindCouriers(), notify.remindCouriers()]);
      assert.equal(a.length + b.length, 1);
      assert.equal(toCourier(w).length, 1);
    });

    it("si ya tocó «Voy en camino» no le recuerda que vaya", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(4), seenAt: minutesAgo(1) });
      assert.deepEqual(await notify.remindCouriers(), []);
    });

    it("con la comida para dentro de un rato no lo molesta todavía (espera hasta readyLeadMinutes antes)", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w, { readyAt: new Date(Date.now() + 30 * 60_000) });
      await setAssignment(t.id, { assignedAt: minutesAgo(5) });
      assert.deepEqual(await notify.remindCouriers(), []);
      // Ya faltan menos de readyLeadMinutes (10): ahora sí.
      await db.update(schema.trips).set({ readyAt: new Date(Date.now() + 5 * 60_000) }).where(eq(schema.trips.id, t.id));
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
    });

    it("«ya está listo»: a quien confirmó pero no ha recogido, pasados pickupLateMinutes, con los tres botones de recogida", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(11), seenAt: minutesAgo(8) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
      const [msg] = toCourier(w);
      assert.equal(msg.text, `⏰ Pedro, el pedido ${t.code} ya está listo en Pizza Nona. ¿Vas en camino?`);
      assert.deepEqual(msg.buttons.map((b) => b.id), [`picked:${t.id}`, `pickdebt:datafono:${t.id}`, `pickdebt:plata:${t.id}`]);
      assert.ok((await getAssignment(t.id)).pickupReminderAt);
      assert.deepEqual(await notify.remindCouriers(), [], "una sola vez");
    });

    it("cuenta desde readyAt cuando es posterior a la asignación, y desde la asignación si se asignó tarde", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      // Lista hace 5 min, asignada hace 20: todavía falta (listo + 10).
      const early = await ticketed(w, { readyAt: minutesAgo(5) });
      await setAssignment(early.trip.id, { assignedAt: minutesAgo(20), seenAt: minutesAgo(15) });
      assert.deepEqual(await notify.remindCouriers(), []);
      // Lista hace 12: ya pasó (listo + 10).
      await db.update(schema.trips).set({ readyAt: minutesAgo(12) }).where(eq(schema.trips.id, early.trip.id));
      assert.deepEqual(await notify.remindCouriers(), [early.trip.id]);
    });

    it("asignada tarde (la comida ya estaba lista): cuenta desde la asignación, no antes", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w, { readyAt: minutesAgo(30) });
      await setAssignment(t.id, { assignedAt: minutesAgo(5), seenAt: minutesAgo(4) });
      assert.deepEqual(await notify.remindCouriers(), [], "solo van 5 min desde que se le asignó");
      await setAssignment(t.id, { assignedAt: minutesAgo(11) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
    });

    it("en el punto de recogida solo corre el «ya está listo», no el «¿ya vas?»", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(11), atPickupAt: minutesAgo(1) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
      assert.match(toCourier(w)[0].text, /ya está listo en Pizza Nona/);
    });

    it("si pasaron los dos plazos, primero «¿ya vas?», luego «ya está listo», y después nada", { skip: SOLO_PASOS }, async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { assignedAt: minutesAgo(15) });
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
      assert.match(toCourier(w)[0].text, /¿ya vas por el pedido/);
      assert.deepEqual(await notify.remindCouriers(), [t.id]);
      assert.match(toCourier(w)[1].text, /ya está listo en Pizza Nona/);
      assert.deepEqual(await notify.remindCouriers(), []);
      assert.equal(toCourier(w).length, 2);
    });

    it("lo ya recogido, entregado o cancelado no se recuerda", async () => {
      const w = await world();
      const picked = await ticketed(w);
      await setAssignment(picked.trip.id, { assignedAt: minutesAgo(30), seenAt: minutesAgo(20), pickedUpAt: minutesAgo(10) });
      const delivered = await ticketed(w);
      await setAssignment(delivered.trip.id, { assignedAt: minutesAgo(30) });
      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, delivered.trip.id));
      const cancelled = await ticketed(w);
      await setAssignment(cancelled.trip.id, { assignedAt: minutesAgo(30) });
      await db.update(schema.trips).set({ status: "cancelled" }).where(eq(schema.trips.id, cancelled.trip.id));
      assert.deepEqual(await notify.remindCouriers(), []);
      assert.equal(outbox.length, 0);
    });

    describe("con paradas previas (no ir todavía no es demora)", () => {
      it("al segundo pedido no se le recuerda mientras no le toque recogerlo", { skip: SOLO_PASOS }, async () => {
        const w = await world();
        const first = await ticketed(w);
        await new Promise((r) => setTimeout(r, 15));
        const second = await ticketed(w);
        await setAssignment(first.trip.id, { assignedAt: minutesAgo(20) });
        await setAssignment(second.trip.id, { assignedAt: minutesAgo(19) });
        // El primero es la primera parada: a ese sí; al segundo no.
        assert.deepEqual(await notify.remindCouriers(), [first.trip.id]);
        assert.equal((await getAssignment(second.trip.id)).seenReminderAt, null);
        // Recogió el primero: su primera parada es entregarlo, así que el segundo sigue esperando.
        await setAssignment(first.trip.id, { seenAt: minutesAgo(10), pickedUpAt: minutesAgo(1) });
        assert.deepEqual(await notify.remindCouriers(), []);
        // Lo entregó: ahora la primera parada es recoger el segundo.
        await deliverTrip(first.trip.id, { place: "customer" });
        assert.deepEqual(await notify.remindCouriers(), [second.trip.id]);
      });

      it("con un regreso (datáfono) como primera parada no se le recuerda recoger", async () => {
        const w = await world();
        const brasa = await createRestaurant({ name: "La Brasa", knownPickupAddress: "Cra 1 # 2-3", knownPickupLocation: { lat: 3.44, lng: -76.52 } });
        await declareReturnDebt({ courierId: w.courier.id, reason: "datafono", restaurantName: "La Brasa", restaurantId: brasa.id, declaredBy: "central" });
        const { trip: t } = await ticketed(w);
        await setAssignment(t.id, { assignedAt: minutesAgo(20) });
        assert.deepEqual(await notify.remindCouriers(), []);
        assert.equal(outbox.length, 0);
      });

      it("cada motorizado se evalúa por su cuenta", { skip: SOLO_PASOS }, async () => {
        const w = await world();
        const lone = await createCourier({ name: "Luis Pérez", status: "available" });
        await ticketed(w);
        const other = await assignedTrip(w, {}, { courier: lone });
        await setAssignment(other.trip.id, { assignedAt: minutesAgo(10) });
        const first = (await db.select().from(schema.assignments).where(eq(schema.assignments.courierId, w.courier.id)))[0];
        await setAssignment(first.tripId, { assignedAt: minutesAgo(10) });
        const reminded = await notify.remindCouriers();
        assert.deepEqual(reminded.sort(), [first.tripId, other.trip.id].sort());
      });
    });
  });

  describe("entrega y cierre del servicio (notifyDelivered / notifyFinished)", () => {
    async function delivered(w: World, place: "customer" | "gate") {
      const { trip: t } = await ticketed(w);
      await setAssignment(t.id, { seenAt: minutesAgo(10), pickedUpAt: minutesAgo(5) });
      await deliverTrip(t.id, { place });
      outbox.length = 0;
      return t;
    }

    it("a la entrega en el cliente: confirmación al motorizado y aviso al restaurante", async () => {
      const w = await world();
      const t = await delivered(w, "customer");
      await notify.notifyDelivered(t.id);
      assert.equal(toCourier(w)[0].text, `✅ ${t.code} terminado.`);
      assert.match(toRestaurant(w)[0].text, new RegExp(`^📦 Pedido ${t.code} entregado a las .+ ✅$`));
    });

    it("con el aviso de entrega apagado, el restaurante no recibe nada; el de portería sale siempre", async () => {
      const w = await world();
      await setBotConfig({ notifyRestaurantOnDelivery: false });
      const customer = await delivered(w, "customer");
      await notify.notifyDelivered(customer.id);
      assert.equal(toRestaurant(w).length, 0);
      const gate = await delivered(w, "gate");
      await notify.notifyDelivered(gate.id);
      assert.match(toRestaurant(w)[0].text, /quedó en portería/);
    });

    it("con la confirmación al motorizado apagada y sin pendientes, no le escribe", async () => {
      const w = await world();
      await setBotConfig({ confirmDeliveryToCourier: false });
      const t = await delivered(w, "customer");
      await notify.notifyDelivered(t.id);
      assert.equal(toCourier(w).length, 0);
    });

    it("con un datáfono pendiente de ese pedido, el mensaje de cierre dice cómo devolverlo, con su botón", async () => {
      const w = await world();
      const { trip: t, debt } = await debtWithDeliveredTrip(w, "datafono");
      outbox.length = 0;
      await notify.notifyFinished(t.id);
      const [msg] = toCourier(w);
      assert.match(plain(msg.text), new RegExp(`^✅ ${t.code} terminado\\.\\s*💳 Devuelve el datáfono en Pizza Nona \\(${t.code}\\)\\. Cuando lo hagas, toca «Ya lo devolví»\\.$`));
      assert.deepEqual(msg.buttons.map((b) => b.id), [`debtok:${debt.id}`]);
      assert.deepEqual(msg.buttons.map((b) => b.title), ["✅ Ya lo devolví"]);
      assert.ok((await getReturnDebt(debt.id))?.reminderAt);
    });

    it("el pendiente sale aunque la confirmación esté apagada, pero sin el «terminado»", async () => {
      const w = await world();
      await setBotConfig({ confirmDeliveryToCourier: false });
      const { trip: t } = await debtWithDeliveredTrip(w, "datafono");
      outbox.length = 0;
      await notify.notifyFinished(t.id);
      assert.ok(!toCourier(w)[0].text.includes("terminado"));
      assert.match(toCourier(w)[0].text, /Devuelve el datáfono/);
    });

    it("plata con demanda alta: queda anotada, sin meterla en su ruta", async () => {
      const w = await world();
      await setDemand("alta");
      const { trip: t, debt } = await debtWithDeliveredTrip(w, "plata");
      outbox.length = 0;
      await notify.notifyFinished(t.id);
      assert.match(plain(toCourier(w)[0].text), /Quedó anotado que le debes a Pizza Nona/);
      const [row] = await db.select().from(schema.returnDebts).where(eq(schema.returnDebts.id, debt.id));
      assert.equal(row.routedAt, null);
    });

    it("plata con demanda baja y la moto libre: «Aprovecha: pasa por X a pagar» y entra en su ruta", async () => {
      const w = await world();
      await setDemand("baja");
      const { trip: t, debt } = await debtWithDeliveredTrip(w, "plata");
      outbox.length = 0;
      await notify.notifyFinished(t.id);
      assert.match(plain(toCourier(w)[0].text), new RegExp(`💵 Aprovecha: pasa por Pizza Nona a pagar \\(${t.code}\\)\\. Cuando lo hagas, toca «Ya pagué»\\.`));
      const [row] = await db.select().from(schema.returnDebts).where(eq(schema.returnDebts.id, debt.id));
      assert.ok(row.routedAt);
    });

    it("plata con demanda baja pero con otro pedido encima: no la manda a pagar todavía", async () => {
      const w = await world();
      await setDemand("baja");
      const { trip: t } = await debtWithDeliveredTrip(w, "plata");
      await assignedTrip(w);
      outbox.length = 0;
      await notify.notifyFinished(t.id);
      assert.match(plain(toCourier(w)[0].text), /Quedó anotado que le debes/);
    });

    it("«devuelto» confirma sin hablar de pendientes", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      await notify.notifyFinished(t.id, "devuelto");
      assert.equal(toCourier(w)[0].text, `✅ ${t.code} devuelto.`);
    });
  });

  describe("avisos de pendientes a la central y al motorizado", () => {
    it("«Mandar ya» (notifyDebtNudge): le escribe al motorizado, mete la plata en su ruta y cierra el reclamo del restaurante", async () => {
      const w = await world();
      const { debt, trip: t } = await debtWithDeliveredTrip(w, "plata");
      await recordDebtClaim({ restaurantId: w.restaurant.id, restaurantName: "Pizza Nona", reason: "plata", closing: false, why: "x" });
      outbox.length = 0;
      assert.equal(await notify.notifyDebtNudge(debt.id), true);
      assert.equal(plain(toCourier(w)[0].text), `📢 Pasa por Pizza Nona a pagar lo que quedaste debiendo (${t.code}). Cuando lo hagas, toca «Ya pagué».`);
      assert.deepEqual(toCourier(w)[0].buttons.map((b) => b.id), [`debtok:${debt.id}`]);
      const [row] = await db.select().from(schema.returnDebts).where(eq(schema.returnDebts.id, debt.id));
      assert.ok(row.routedAt && row.reminderAt);
      assert.equal((await openDebtClaims()).length, 0);
    });

    it("«Mandar ya» sobre un pendiente que ya se cerró o no existe: false y no escribe", async () => {
      const w = await world();
      const { debt } = await debtWithDeliveredTrip(w, "plata");
      const { resolveReturnDebtGroup } = await import("@dispatch/shared/db");
      await resolveReturnDebtGroup(debt.id, { kind: "central", userId: null });
      outbox.length = 0;
      assert.equal(await notify.notifyDebtNudge(debt.id), false);
      assert.equal(await notify.notifyDebtNudge(99_999), false);
      assert.equal(outbox.length, 0);
    });

    it("nudgeIdlePayments(): con demanda baja y la moto libre, le avisa una sola vez que pase a pagar", async () => {
      const w = await world();
      await setDemand("baja");
      const { debt } = await debtWithDeliveredTrip(w, "plata");
      outbox.length = 0;
      assert.deepEqual(await notify.nudgeIdlePayments(), [debt.id]);
      assert.match(plain(toCourier(w)[0].text), /Aprovecha: pasa por Pizza Nona a pagar/);
      assert.deepEqual(await notify.nudgeIdlePayments(), [], "ya está en su ruta");
    });

    it("nudgeIdlePayments(): con demanda alta, o con la moto ocupada, no avisa", async () => {
      const w = await world();
      await debtWithDeliveredTrip(w, "plata");
      await setDemand("alta");
      outbox.length = 0;
      assert.deepEqual(await notify.nudgeIdlePayments(), []);
      await setDemand("baja");
      await assignedTrip(w);
      outbox.length = 0;
      assert.deepEqual(await notify.nudgeIdlePayments(), []);
      assert.equal(outbox.length, 0);
    });
  });

  describe("handleRestaurantDebtClaim(): el restaurante reclama su plata o su datáfono", () => {
    const claimFor = (w: World, claim: { reason: "datafono" | "plata" | null; closing: boolean }, over: Partial<Parameters<Notify["handleRestaurantDebtClaim"]>[0]> = {}) =>
      notify.handleRestaurantDebtClaim({
        conversationId: w.restaurantConversation.id,
        phone: w.restaurantConversation.phone,
        restaurantId: w.restaurant.id,
        restaurantName: "Pizza Nona",
        claim,
        replyTo: "wamid.claim.1",
        ...over,
      });
    const claims = () => db.select().from(schema.returnDebtClaims);

    describe("caso claro: se resuelve solo", () => {
      it("un motorizado conectado y libre con ese datáfono: se le avisa, se marca el reclamo y se le responde al restaurante", async () => {
        const w = await world();
        const { debt, trip: t } = await debtWithDeliveredTrip(w, "datafono");
        outbox.length = 0;
        const decision = await claimFor(w, { reason: "datafono", closing: false }, {});
        assert.equal(decision.kind, "auto");
        assert.equal(plain(toCourier(w)[0].text), `📢 Pizza Nona necesita su datáfono (${t.code}). Pasa por allá a devolverlo. Cuando lo hagas, toca «Ya lo devolví».`);
        assert.deepEqual(toCourier(w)[0].buttons.map((b) => b.id), [`debtok:${debt.id}`]);
        assert.equal(toRestaurant(w)[0].text, "Ya le avisamos a Pedro Gómez, va para allá 🛵");
        assert.equal(toRestaurant(w)[0].replyTo, "wamid.claim.1");
        assert.ok((await getReturnDebt(debt.id))?.claimedAt, "queda marcado que ya se avisó");
        assert.equal((await claims()).length, 0, "no se crea reclamo para la central");
      });

      it("con plata, además mete el regreso en su ruta", async () => {
        const w = await world();
        const { debt } = await debtWithDeliveredTrip(w, "plata");
        await claimFor(w, { reason: "plata", closing: false });
        const [row] = await db.select().from(schema.returnDebts).where(eq(schema.returnDebts.id, debt.id));
        assert.ok(row.routedAt);
        assert.match(plain(toCourier(w)[0].text), /Pizza Nona necesita su plata/);
        assert.match(plain(toCourier(w)[0].text), /Pasa por allá a pagar\. Cuando lo hagas, toca «Ya pagué»\./);
      });

      it("ocupado con demanda baja: igual va, pero apenas entregue lo que lleva", async () => {
        const w = await world();
        await setDemand("baja");
        await debtWithDeliveredTrip(w, "datafono");
        await assignedTrip(w);
        outbox.length = 0;
        const decision = await claimFor(w, { reason: "datafono", closing: false });
        assert.deepEqual([decision.kind, decision.kind === "auto" && decision.busy], ["auto", true]);
        assert.match(plain(toCourier(w)[0].text), /Pasa apenas entregues lo que llevas/);
      });

      it("ocupado con demanda alta pero el restaurante va a cerrar: se le avisa igual", async () => {
        const w = await world();
        await setDemand("alta");
        await debtWithDeliveredTrip(w, "datafono");
        await assignedTrip(w);
        outbox.length = 0;
        const decision = await claimFor(w, { reason: "datafono", closing: true });
        assert.equal(decision.kind, "auto");
        assert.match(plain(toCourier(w)[0].text), /\(van a cerrar\)\. Pasa apenas entregues lo que llevas\./);
      });

      it("reconoce al restaurante por su nombre si no tiene id, sin importar mayúsculas ni tildes", async () => {
        const w = await world({ restaurantName: "Café Nona" });
        await debtWithDeliveredTrip(w, "datafono", { restaurantName: "Café Nona", restaurantId: null });
        outbox.length = 0;
        const decision = await claimFor(w, { reason: "datafono", closing: false }, { restaurantId: null, restaurantName: "CAFE NONA" });
        assert.equal(decision.kind, "auto");
      });

      it("sin motivo (va a cerrar) y con datáfono y plata del mismo motorizado: avisa de cada grupo", async () => {
        const w = await world();
        await debtWithDeliveredTrip(w, "datafono");
        await debtWithDeliveredTrip(w, "plata");
        outbox.length = 0;
        const decision = await claimFor(w, { reason: null, closing: true });
        assert.equal(decision.kind, "auto");
        assert.equal(toCourier(w).length, 2);
        const texts = toCourier(w).map((m) => plain(m.text)).join(" | ");
        assert.match(texts, /su datáfono/);
        assert.match(texts, /su plata/);
        assert.equal(toRestaurant(w).length, 1, "al restaurante se le responde una sola vez");
      });
    });

    describe("cualquier otro caso: se registra para la central (/pendientes)", () => {
      it("no hay nada declarado: reclamo para la central y respuesta «lo está gestionando»", async () => {
        const w = await world();
        const decision = await claimFor(w, { reason: "datafono", closing: false });
        assert.deepEqual(decision, { kind: "central", why: "No hay ningún datáfono pendiente registrado (el domiciliario no lo declaró)." });
        const [row] = await claims();
        assert.deepEqual([row.restaurantName, row.restaurantId, row.reason, row.closing, row.conversationId, row.handledAt], ["Pizza Nona", w.restaurant.id, "datafono", false, w.restaurantConversation.id, null]);
        assert.equal(row.why, "No hay ningún datáfono pendiente registrado (el domiciliario no lo declaró).");
        assert.equal(toRestaurant(w)[0].text, "La central ya lo está gestionando");
        assert.equal(toRestaurant(w)[0].replyTo, "wamid.claim.1");
        assert.equal(toCourier(w).length, 0);
      });

      it("el mensaje de «no hay» nombra lo que reclamó: plata o cualquier pendiente", async () => {
        const w = await world();
        assert.equal((await claimFor(w, { reason: "plata", closing: false })).kind === "central" && (await claims())[0].why, "No hay plata pendiente registrada (el domiciliario no lo declaró).");
        await db.delete(schema.returnDebtClaims);
        const generic = await claimFor(w, { reason: null, closing: true });
        assert.deepEqual(generic, { kind: "central", why: "No hay ningún pendiente registrado (el domiciliario no lo declaró)." });
      });

      it("le deben varios domiciliarios", async () => {
        const w = await world();
        await debtWithDeliveredTrip(w, "datafono");
        const luis = await world({ courier: { name: "Luis Pérez" }, restaurantName: "Otra Pizza" });
        const { trip: t } = await assignedTrip(luis);
        await declareReturnDebt({ courierId: luis.courier.id, reason: "datafono", restaurantName: "Pizza Nona", restaurantId: w.restaurant.id, tripId: t.id, declaredBy: "courier" });
        outbox.length = 0;
        const decision = await claimFor(w, { reason: "datafono", closing: false });
        assert.deepEqual(decision, { kind: "central", why: "Le deben varios domiciliarios (Pedro Gómez y Luis Pérez)." });
        assert.equal(toCourier(w).length, 0);
        assert.equal(sentTo(luis.courier.phone).length, 0);
      });

      it("el motorizado está desconectado", async () => {
        const w = await world();
        await debtWithDeliveredTrip(w, "datafono");
        await db.update(schema.couriers).set({ status: "offline" }).where(eq(schema.couriers.id, w.courier.id));
        const decision = await claimFor(w, { reason: "datafono", closing: false });
        assert.deepEqual(decision, { kind: "central", why: "Pedro Gómez está desconectado." });
        assert.equal(toCourier(w).length, 0);
      });

      it("un motorizado desactivado de Flota cuenta como desconectado", async () => {
        const w = await world();
        await debtWithDeliveredTrip(w, "datafono");
        await db.update(schema.couriers).set({ active: false }).where(eq(schema.couriers.id, w.courier.id));
        assert.equal((await claimFor(w, { reason: "datafono", closing: false })).kind, "central");
      });

      it("está ocupado y la demanda es alta", async () => {
        const w = await world();
        await setDemand("alta");
        const { debt } = await debtWithDeliveredTrip(w, "datafono");
        await assignedTrip(w);
        outbox.length = 0;
        const decision = await claimFor(w, { reason: "datafono", closing: false });
        assert.deepEqual(decision, { kind: "central", why: "Pedro Gómez está ocupado con demanda alta." });
        assert.equal((await getReturnDebt(debt.id))?.claimedAt, null, "no se marca como avisado");
        assert.equal(toCourier(w).length, 0);
      });

      it("el restaurante reclama otra vez y ya se le había avisado", async () => {
        const w = await world();
        await debtWithDeliveredTrip(w, "datafono");
        assert.equal((await claimFor(w, { reason: "datafono", closing: false })).kind, "auto");
        outbox.length = 0;
        const again = await claimFor(w, { reason: "datafono", closing: false });
        assert.deepEqual(again, { kind: "central", why: "Ya se le había avisado a Pedro Gómez y el restaurante volvió a reclamar." });
        assert.equal(toCourier(w).length, 0, "no se le insiste al motorizado");
        assert.equal(toRestaurant(w)[0].text, "La central ya lo está gestionando");
        assert.equal((await claims()).length, 1);
      });

      it("lo de otro restaurante o ya cerrado no cuenta", async () => {
        const w = await world();
        await debtWithDeliveredTrip(w, "datafono", { restaurantName: "Donde Lucho", restaurantId: null });
        const { debt } = await debtWithDeliveredTrip(w, "plata");
        const { resolveReturnDebtGroup } = await import("@dispatch/shared/db");
        await resolveReturnDebtGroup(debt.id, { kind: "central", userId: null });
        const decision = await claimFor(w, { reason: "datafono", closing: false });
        assert.equal(decision.kind, "central");
        assert.match(decision.kind === "central" ? decision.why : "", /No hay ningún datáfono pendiente/);
        assert.equal((await openReturnDebts()).length, 1, "lo de Donde Lucho sigue abierto");
      });

      it("un segundo reclamo del mismo restaurante actualiza el que ya hay, no apila otro", async () => {
        const w = await world();
        await claimFor(w, { reason: "datafono", closing: false });
        await claimFor(w, { reason: null, closing: true });
        const rows = await claims();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].closing, true, "ahora avisa que va a cerrar");
        assert.equal(rows[0].reason, "datafono", "conserva el motivo si el nuevo no trae uno");
        assert.equal((await openDebtClaims()).length, 1);
      });

      it("cuando la central resuelve el pendiente, el reclamo se cierra", async () => {
        const w = await world();
        const { debt } = await debtWithDeliveredTrip(w, "plata");
        await db.update(schema.couriers).set({ status: "offline" }).where(eq(schema.couriers.id, w.courier.id));
        await claimFor(w, { reason: "plata", closing: false });
        assert.equal((await openDebtClaims()).length, 1);
        const { resolveReturnDebtGroup } = await import("@dispatch/shared/db");
        await resolveReturnDebtGroup(debt.id, { kind: "central", userId: null });
        assert.equal((await openDebtClaims()).length, 0);
      });
    });
  });

  describe("remindClosingDebts(): antes de la hora límite del restaurante", () => {
    /** 23:10 en Cali: faltan 20 minutos para las 23:30 (la hora límite por defecto). */
    const NEAR_CLOSE = new Date("2026-11-11T04:10:00Z");
    /** 20:00 en Cali: falta mucho. */
    const EARLY = new Date("2026-11-11T01:00:00Z");

    it("avisa una sola vez, con el mismo caso claro que el reclamo", async () => {
      const w = await world();
      const { debt, trip: t } = await debtWithDeliveredTrip(w, "datafono");
      outbox.length = 0;
      assert.deepEqual(await notify.remindClosingDebts(NEAR_CLOSE), [debt.id]);
      assert.equal(plain(toCourier(w)[0].text), `⏰ Pizza Nona cierra pronto: pasa a devolver el datáfono (${t.code}). Cuando lo hagas, toca «Ya lo devolví».`);
      assert.deepEqual(toCourier(w)[0].buttons.map((b) => b.id), [`debtok:${debt.id}`]);
      assert.ok((await getReturnDebt(debt.id))?.closingNotifiedAt);
      assert.deepEqual(await notify.remindClosingDebts(NEAR_CLOSE), []);
      assert.equal(toCourier(w).length, 1);
    });

    it("si todavía falta mucho para cerrar, no avisa", async () => {
      const w = await world();
      await debtWithDeliveredTrip(w, "datafono");
      outbox.length = 0;
      assert.deepEqual(await notify.remindClosingDebts(EARLY), []);
      assert.equal(outbox.length, 0);
    });

    it("usa la hora límite propia del restaurante", async () => {
      const w = await world();
      await db.update(schema.restaurants).set({ orderDeadline: "20:30" }).where(eq(schema.restaurants.id, w.restaurant.id));
      const { debt } = await debtWithDeliveredTrip(w, "datafono");
      // 20:00: faltan 30 para las 20:30, justo en la ventana (closingDebtMinutes = 30).
      assert.deepEqual(await notify.remindClosingDebts(EARLY), [debt.id]);
    });

    it("si ya se le avisó por un reclamo, no se le repite; si el motorizado está desconectado, no se le escribe", async () => {
      const w = await world();
      await debtWithDeliveredTrip(w, "datafono");
      await claimClear(w);
      outbox.length = 0;
      assert.deepEqual(await notify.remindClosingDebts(NEAR_CLOSE), [], "ya reclamado");

      const z = await world({ restaurantName: "Otra" });
      await debtWithDeliveredTrip(z, "datafono", { restaurantName: "Otra", restaurantId: z.restaurant.id });
      await db.update(schema.couriers).set({ status: "offline" }).where(eq(schema.couriers.id, z.courier.id));
      outbox.length = 0;
      assert.deepEqual(await notify.remindClosingDebts(NEAR_CLOSE), []);
      assert.equal(outbox.length, 0);
    });

    it("sin pendientes no hace nada", async () => {
      assert.deepEqual(await notify.remindClosingDebts(NEAR_CLOSE), []);
    });

    /** Marca el reclamo como ya avisado, como lo deja `handleRestaurantDebtClaim`. */
    async function claimClear(w: World) {
      await notify.handleRestaurantDebtClaim({
        conversationId: w.restaurantConversation.id,
        phone: w.restaurantConversation.phone,
        restaurantId: w.restaurant.id,
        restaurantName: "Pizza Nona",
        claim: { reason: "datafono", closing: false },
      });
    }
  });

  describe("configuración de Traccar por WhatsApp (notifyCourierGpsConfig)", () => {
    async function withGps(w: World, deviceId: string | null = "gps-abc123") {
      if (deviceId) await db.insert(schema.courierProfiles).values({ courierId: w.courier.id, gpsDeviceId: deviceId });
    }
    const inWindow = (w: World, at = new Date()) => db.update(schema.conversations).set({ lastInboundAt: at }).where(eq(schema.conversations.id, w.courierConversation.id));

    it("motorizado que no existe, sin identificador de GPS o sin URL: lo dice", async () => {
      const w = await world();
      assert.deepEqual(await notify.notifyCourierGpsConfig(99_999, "https://x/api/gps"), { ok: false, reason: "not_found" });
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://x/api/gps"), { ok: false, reason: "no_gps_id" });
      await withGps(w);
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id), { ok: false, reason: "no_url" });
      assert.equal(outbox.length, 0);
    });

    it("fuera de la ventana de 24 horas de WhatsApp: outside_window y no envía", async () => {
      const w = await world();
      await withGps(w);
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://x/api/gps"), { ok: false, reason: "outside_window" });
      await inWindow(w, new Date(Date.now() - 25 * 60 * 60_000));
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://x/api/gps"), { ok: false, reason: "outside_window" });
      assert.equal(outbox.length, 0);
    });

    it("dentro de la ventana: envía el identificador y la URL", async () => {
      const w = await world();
      await withGps(w);
      await inWindow(w);
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://bot.example/api/gps"), { ok: true });
      const text = toCourier(w)[0].text;
      assert.ok(text.includes("gps-abc123"));
      assert.ok(text.includes("https://bot.example/api/gps"));
    });

    it("sin URL explícita usa el host del bot", async () => {
      const w = await world();
      await withGps(w);
      await inWindow(w);
      process.env.BOT_HOST = "https://bot.clapi.example/";
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id), { ok: true });
      assert.ok(toCourier(w)[0].text.includes("https://bot.clapi.example/api/gps"));
    });

    it("en el WhatsApp simulado no hace falta la ventana", async () => {
      const w = await world();
      await withGps(w);
      process.env.WHATSAPP_SIMULADO = "true";
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://x/api/gps"), { ok: true });
    });

    it("si Meta responde «fuera de ventana» (131047) o falla el envío, lo distingue", async () => {
      const w = await world();
      await withGps(w);
      await inWindow(w);
      whatsapp.failSends(true, { error: { code: 131047 } });
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://x/api/gps"), { ok: false, reason: "outside_window" });
      whatsapp.failSends(true, { error: { code: 100 } });
      assert.deepEqual(await notify.notifyCourierGpsConfig(w.courier.id, "https://x/api/gps"), { ok: false, reason: "send_failed" });
    });
  });

  describe("la central canceló el viaje (notifyCancelled)", () => {
    it("sin recoger: a la moto, que no vaya a recogerlo (citando su ficha); al restaurante, que quedó cancelado", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w);
      const ticket = (await db.select().from(schema.messages).where(eq(schema.messages.tripId, t.id))).find((m) => m.role === "bot");
      await cancelTrip(t.id, { reason: "Lo pidió el restaurante", charge: false });
      await notify.notifyCancelled(t.id, w.courier.id);
      assert.equal(toCourier(w)[0].text, `❌ Cancelaron el ${t.code}: ya no lo llevas, no vayas a recogerlo`);
      assert.equal(toCourier(w)[0].replyTo, ticket?.waMessageId ?? null);
      assert.deepEqual(toRestaurant(w).map((m) => m.text), [`❌ Tu pedido ${t.code} quedó cancelado.`]);
    });

    it("ya recogido y cobrado: a la moto, que lo devuelva y cobre el domicilio; al restaurante, cuánto se cobra", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w, { deliveryFee: 8_000 });
      await setAssignment(t.id, { pickedUpAt: new Date() });
      await cancelTrip(t.id, { reason: "El cliente canceló", charge: true });
      await notify.notifyCancelled(t.id, w.courier.id);
      const [mine] = toCourier(w);
      assert.match(plain(mine.text), new RegExp(`Cancelaron el ${t.code}\\*: el cliente canceló\\. 📦 Devuelve el pedido en Pizza Nona apenas puedas y cobra el domicilio: \\$ 8\\.000\\.`));
      assert.match(plain(toRestaurant(w)[0].text), new RegExp(`Tu pedido ${t.code} quedó cancelado\\. Motivo: el cliente canceló\\. Como el domiciliario ya había salido, se cobra el domicilio: \\$ 8\\.000\\.`));
      // Queda el pendiente de devolverlo, y el botón lo cierra.
      const [debt] = (await openReturnDebts(w.courier.id)).filter((d) => d.reason === "pedido");
      assert.equal(debt.tripId, t.id);
      assert.deepEqual(mine.buttons.map((b) => b.id), [`debtok:${debt.id}`]);
    });

    it("el cliente no recibió el pedido: el «quedé debiendo» se cierra y el datáfono va con el pedido", async () => {
      const w = await world();
      const { trip: t } = await ticketed(w, { deliveryFee: 8_000 });
      await setAssignment(t.id, { pickedUpAt: new Date() });
      for (const reason of ["plata", "datafono"] as const) {
        await declareReturnDebt({ courierId: w.courier.id, reason, restaurantName: "Pizza Nona", restaurantId: w.restaurant.id, tripId: t.id, declaredBy: "courier" });
      }
      await cancelTrip(t.id, { reason: "El cliente no recibió el pedido", charge: true });
      await notify.notifyCancelled(t.id, w.courier.id);
      const open = (await openReturnDebts(w.courier.id)).map((d) => d.reason).sort();
      assert.deepEqual(open, ["datafono", "pedido"], "la plata se cierra: la comida vuelve al restaurante");
      assert.match(plain(toCourier(w)[0].text), /: el cliente no recibió el pedido\. 📦 Devuelve el pedido y el datáfono en Pizza Nona apenas puedas/);
    });

    it("con la casilla desmarcada no le escribe al restaurante, y un viaje que no se canceló no avisa a nadie", async () => {
      const w = await world();
      const { trip: open } = await ticketed(w);
      await notify.notifyCancelled(open.id, w.courier.id);
      assert.equal(outbox.length, 0);
      await cancelTrip(open.id, { reason: "x", charge: false });
      await notify.notifyCancelled(open.id, w.courier.id, { toRestaurant: false });
      assert.equal(toRestaurant(w).length, 0);
      assert.equal(toCourier(w).length, 1);
    });
  });

  describe("quitado de la flota (notifyCourierRemoved)", () => {
    it("le avisa que la central lo quitó y cómo pedir volver", async () => {
      const courier = await createCourier({ name: "Lauri Gómez", active: false, status: "offline" });
      await notify.notifyCourierRemoved(courier.id);
      const sent = outbox.filter((m) => m.phone === courier.phone);
      assert.equal(sent.length, 1);
      assert.match(sent[0].text, /^Lauri, la central te quitó de la flota/);
    });

    it("no avisa a uno que sigue en la flota, a una moto simulada ni a uno que no existe", async () => {
      const active = await createCourier({ name: "Activo" });
      const simulated = await createCourier({ name: "Simulada", active: false, simulated: true });
      for (const id of [active.id, simulated.id, 99_999]) await notify.notifyCourierRemoved(id);
      assert.equal(outbox.length, 0);
    });
  });

  describe("cuadre semanal", () => {
    /** Una entrega de hace tres semanas, con el cuadre contando desde mucho antes: ese plazo ya venció. */
    async function owesOldWeek(w: World) {
      await db.insert(schema.settings).values({ key: WEEKLY_DUES_KEY, value: { desde: "2020-01-06" } });
      const { trip } = await assignedTrip(w);
      // Al mediodía de hace tres semanas: entre la medianoche y la 1:30 la jornada todavía es la del día anterior.
      const at = new Date(`${addDays(bogotaDate(new Date()), -21)}T12:00:00-05:00`);
      await setAssignment(trip.id, { deliveredAt: at, finishedAt: at, deliveryPlace: "customer" });
      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
      await db.update(schema.couriers).set({ status: "available" }).where(eq(schema.couriers.id, w.courier.id));
      return weekStart(bogotaDate(at));
    }

    it("la moto conectada y libre que debe queda desconectada con el aviso", async () => {
      const w = await world();
      await owesOldWeek(w);
      assert.deepEqual(await notify.disconnectOwingCouriers(), [w.courier.id]);
      assert.equal((await getCourier(w.courier.id)).status, "offline");
      assert.deepEqual(sentTo(w.courier.phone).map((m) => plain(m.text)), [plain(DUES_DISCONNECTED_TEXT)]);
      // Ya desconectada, no se le repite.
      assert.deepEqual(await notify.disconnectOwingCouriers(), []);
      assert.equal(sentTo(w.courier.phone).length, 1);
    });

    it("al marcar «Pagó», la moto desconectada que quedó al día recibe que ya puede escribir hola", async () => {
      const w = await world();
      const week = await owesOldWeek(w);
      await db.update(schema.couriers).set({ status: "offline" }).where(eq(schema.couriers.id, w.courier.id));
      await notify.notifyDuesCleared(w.courier.id);
      assert.equal(outbox.length, 0, "todavía debe: no se le dice nada");
      await setWeekPaid(w.courier.id, week, true);
      await notify.notifyDuesCleared(w.courier.id);
      assert.deepEqual(sentTo(w.courier.phone).map((m) => plain(m.text)), [plain(DUES_CLEARED_TEXT)]);
    });
  });
});
