import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

/**
 * Las alertas al celular contra un Postgres de verdad: qué avisa `runPushAlerts`
 * y qué no. Mismas reglas que `trip-lifecycle.integration.test.ts`: solo corren
 * con `TEST_DATABASE_URL` (una base ya migrada, de usar y tirar: se vacían sus
 * tablas); sin ella se saltan. Los archivos de integración comparten esa base:
 * córrelos en serie (`tsx --test --test-concurrency=1`).
 */
const url = process.env.TEST_DATABASE_URL;
const skip = !url ? "falta TEST_DATABASE_URL" : false;

if (url) {
  if (!/\/[^/?]*test[^/?]*(\?|$)/i.test(url)) throw new Error("TEST_DATABASE_URL tiene que apuntar a una base cuyo nombre contenga «test»");
  process.env.DATABASE_URL = url;
}
// El disco de la máquina de pruebas no es el del servidor (ver db/test-db.ts).
process.env.DISK_ALERTS ??= "off";

type Push = typeof import("./push");
type Client = typeof import("./client");
type Schema = typeof import("./schema");

const MIN = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);

describe("alertas al celular (Postgres)", { skip }, () => {
  let push: Push;
  let client: Client;
  let schema: Schema;
  let seq = 0;

  before(async () => {
    push = await import("./push");
    client = await import("./client");
    schema = await import("./schema");
  });

  after(async () => {
    await (client.db as unknown as { $client?: { end?: () => Promise<void> } }).$client?.end?.();
  });

  beforeEach(async () => {
    const { db } = client;
    await db.delete(schema.pushAlertState);
    await db.delete(schema.settings);
    await db.delete(schema.returnDebtClaims);
    await db.delete(schema.returnDebts);
    await db.delete(schema.assignments);
    await db.delete(schema.trips);
    await db.delete(schema.couriers);
    await db.delete(schema.messages);
    await db.delete(schema.conversations);
  });

  async function courier(status: "available" | "busy" | "paused" = "busy", phone = `57310${String(++seq).padStart(7, "0")}`) {
    const [c] = await client.db.insert(schema.couriers).values({ name: `Moto ${seq}`, phone, status }).returning();
    return c;
  }

  /** Un viaje con moto; `assignment` y `trip` pisan lo que haga falta. */
  async function trip(
    c: { id: number; name: string },
    assignment: Partial<typeof schema.assignments.$inferInsert> = {},
    status: "pending" | "assigned" | "en_route" = "en_route",
    fields: Partial<typeof schema.trips.$inferInsert> = {},
  ) {
    const [t] = await client.db
      .insert(schema.trips)
      .values({ code: `T${++seq}`, originRestaurantName: "Donde Lucho", deliveryAddress: "Calle 5 # 40-12", status, ...fields })
      .returning();
    if (status !== "pending") {
      await client.db.insert(schema.assignments).values({ tripId: t.id, courierId: c.id, courierName: c.name, assignedAt: ago(1), ...assignment });
    }
    return t;
  }

  async function chat(phone: string, opts: { reason?: string; messages?: { role: "restaurant" | "bot" | "agent"; minutesAgo: number }[]; paused?: boolean; lastMessageMinutesAgo?: number } = {}) {
    const msgs = opts.messages ?? [{ role: "restaurant", minutesAgo: 1 }];
    const last = Math.min(...msgs.map((m) => m.minutesAgo), opts.lastMessageMinutesAgo ?? Infinity);
    const [conv] = await client.db
      .insert(schema.conversations)
      .values({ phone, botPaused: opts.paused ?? true, escalationReason: opts.reason ?? "Pidió hablar con una persona.", lastMessageAt: ago(last) })
      .returning();
    for (const m of msgs) {
      await client.db.insert(schema.messages).values({ conversationId: conv.id, role: m.role, text: "mensaje", createdAt: ago(m.minutesAgo) });
    }
    return conv;
  }

  const run = async () => (await push.runPushAlerts()).map((m) => ({ tag: m.tag, severity: m.severity, title: m.title, url: m.url }));

  describe("lo que NO avisa (ruido operativo)", () => {
    it("una moto asignada, aunque sea nueva", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(1) }, "assigned");
      await trip(c, { assignedAt: ago(1) }, "en_route");
      assert.deepEqual(await run(), []);
    });

    it("un pedido sin moto que todavía está a tiempo: el engine espera a propósito a que la comida esté casi lista", async () => {
      const inThirty = new Date(Date.now() + 30 * MIN);
      await trip({ id: 0, name: "-" }, {}, "pending", { createdAt: ago(8), readyAt: inThirty });
      await trip({ id: 0, name: "-" }, {}, "pending", { createdAt: ago(2), readyAt: ago(0) });
      // Un encargo lo asigna siempre la central.
      await trip({ id: 0, name: "-" }, {}, "pending", { createdAt: ago(9), readyAt: ago(0), kind: "errand" });
      assert.deepEqual(await run(), []);
    });

    it("una moto que todavía está dentro de los minutos para decir que va (seenAlertMinutes)", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(9) }, "assigned");
      assert.deepEqual(await run(), []);
    });

    it("una moto que no ha dicho que va pero tiene otra parada antes de esta recogida", async () => {
      const c = await courier();
      const first = await trip(c, { assignedAt: ago(9), seenAt: ago(8) });
      const second = await trip(c, { assignedAt: ago(7) });
      await client.db.insert(schema.courierRoutes).values({
        courierId: c.id,
        stops: [
          { tipo: "R", pedido: first.id },
          { tipo: "R", pedido: second.id },
          { tipo: "C", pedido: first.id },
          { tipo: "C", pedido: second.id },
        ],
      });
      const alerts = await run();
      assert.ok(!alerts.some((a) => /¿Va en camino\?/.test(a.title)), JSON.stringify(alerts));
    });

    it("una moto que salió del punto de entrega sin marcar entrega (leftDeliveryAt)", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(15), seenAt: ago(14), pickedUpAt: ago(10), atDeliveryAt: ago(3), leftDeliveryAt: ago(1) });
      assert.deepEqual(await run(), []);
    });
  });

  describe("🔴 rojo: bloqueos graves", () => {
    it("un pedido confirmado sigue sin moto a 5 minutos de que la comida esté lista (o 5 minutos después de crearlo)", async () => {
      const t = await trip({ id: 0, name: "-" }, {}, "pending", { createdAt: ago(8), readyAt: new Date(Date.now() + 4 * MIN) });
      const alerts = await run();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "critical");
      assert.match(alerts[0].title, /Sin domiciliario · T\d+/);
      assert.equal(alerts[0].url, `/viajes#pedido=${t.id}`);
      assert.deepEqual(await run(), [], "suena una sola vez");
    });

    it("la moto no recoge: al celular, 5 minutos después de pickupLateMinutes desde la asignación", async () => {
      const c = await courier();
      const t = await trip(c, { assignedAt: ago(16) });
      const alerts = await run();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "critical");
      assert.match(alerts[0].title, /^🚨 Moto no recoge/);
      assert.equal(alerts[0].url, `/viajes#pedido=${t.id}`);
    });

    it("a los 11 minutos el tablero ya la pone en rojo, pero al celular todavía no suena: la moto tiene su recordatorio", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(11), seenAt: ago(10) });
      assert.deepEqual(await run(), []);
    });

    it("ya llegó al restaurante y espera la comida: no suena la recogida tarde", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(30), seenAt: ago(28), atPickupAt: ago(20) });
      assert.deepEqual(await run(), []);
    });

    it("con hora de listo en el futuro, la demora cuenta desde esa hora", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(11) }, "en_route", { readyAt: new Date(Date.now() + 20 * MIN) });
      assert.deepEqual(await run(), []);
    });

    it("entrega estancada: más de deliveryAlertMinutes desde que recogió", async () => {
      const c = await courier();
      const t = await trip(c, { assignedAt: ago(45), pickedUpAt: ago(31) });
      const alerts = await run();
      assert.deepEqual(alerts.map((a) => [a.severity, a.url]), [["critical", `/viajes#pedido=${t.id}`]]);
      assert.match(alerts[0].title, /Entrega estancada/);
    });

    it("una entrega que lleva 29 minutos todavía no avisa", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(45), pickedUpAt: ago(29) });
      assert.deepEqual(await run(), []);
    });

    it("devolución estancada: más de returnAlertMinutes sin «Devolví el pedido»", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(70), pickedUpAt: ago(60), customerWaitAt: ago(40), undeliveredAt: ago(21) });
      const alerts = await run();
      // Ya no es «cliente no contesta» (naranja): es la devolución estancada.
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "critical");
      assert.match(alerts[0].title, /Devolución estancada/);
    });

    it("el aviso sale una sola vez, no en cada tick", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(16) });
      assert.equal((await run()).length, 1);
      assert.deepEqual(await run(), []);
    });

    it("cliente que no contesta: rojo apenas el domiciliario lo reporta (lo resuelve la central)", async () => {
      const c = await courier();
      const t = await trip(c, { assignedAt: ago(15), seenAt: ago(14), pickedUpAt: ago(8), customerWaitAt: ago(1) });
      const alerts = await run();
      assert.deepEqual(alerts.map((a) => [a.severity, a.url]), [["critical", `/viajes#pedido=${t.id}`]]);
      assert.match(alerts[0].title, /^🚨 Cliente no contesta/);
    });

    it("una moto en pausa en Flota es una emergencia", async () => {
      const c = await courier("paused");
      const alerts = await run();
      assert.deepEqual(alerts.map((a) => [a.severity, a.url]), [["critical", "/flota"]]);
      assert.match(alerts[0].title, new RegExp(`^🚨 Emergencia · ${c.name}`));
    });

    it("novedad reportada por el chat del motorizado: un solo aviso rojo, el del chat", async () => {
      const c = await courier("paused", "573101112233");
      await chat("573101112233", { reason: `Novedad de ${c.name}: se accidentó` });
      const alerts = await run();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "critical");
      assert.match(alerts[0].url, /^\/conversaciones#tel=/);
    });
  });

  describe("🟠 naranja: requiere atención", () => {
    it("una moto conectada que lleva un pedido y no manda ubicación hace 5 minutos (#36)", async () => {
      const c = await courier("busy");
      await client.db.update(schema.couriers).set({ lat: 3.4, lng: -76.5, locationUpdatedAt: ago(7) }).where(eq(schema.couriers.id, c.id));
      const t = await trip(c, { assignedAt: ago(9), seenAt: ago(8), pickedUpAt: ago(2) });
      const alerts = await push.runPushAlerts();
      const gps = alerts.filter((a) => a.tag === `gps-${c.id}`);
      assert.equal(gps.length, 1, JSON.stringify(alerts));
      assert.equal(gps[0].title, `⚠️ Sin GPS · ${c.name}`);
      assert.match(gps[0].body, new RegExp(`^Lleva el ${t.code} y no manda ubicación desde las \\d{2}:\\d{2}\\. Ya le escribimos para que prenda Traccar`));
      assert.deepEqual((await run()).filter((a) => a.tag === `gps-${c.id}`), [], "suena una sola vez");
    });

    it("sin pedidos, o con la ubicación al día, no suena el GPS", async () => {
      const idle = await courier("available");
      await client.db.update(schema.couriers).set({ lat: 3.4, lng: -76.5, locationUpdatedAt: ago(7) }).where(eq(schema.couriers.id, idle.id));
      const live = await courier("busy");
      await client.db.update(schema.couriers).set({ lat: 3.4, lng: -76.5, locationUpdatedAt: ago(0) }).where(eq(schema.couriers.id, live.id));
      await trip(live, { assignedAt: ago(9), seenAt: ago(8), pickedUpAt: ago(2) });
      assert.deepEqual((await run()).filter((a) => a.tag.startsWith("gps-")), []);
    });

    it("la moto no ha dicho que va a los 10 minutos: no sabemos si ya salió (#47, A-03)", async () => {
      const c = await courier();
      const t = await trip(c, { assignedAt: ago(11) });
      const alerts = await push.runPushAlerts();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "attention");
      assert.match(alerts[0].title, /¿Va en camino\? · T\d+/);
      assert.match(alerts[0].body, new RegExp(`No sabemos si ${c.name} ya va por el ${t.code} \\(Donde Lucho\\): hace 11 min no lee el pedido ni responde\\. Llámalo o pásaselo a otra moto\\.`));
      assert.equal(alerts[0].url, `/viajes#pedido=${t.id}`);
      assert.deepEqual(await run(), [], "suena una sola vez");
    });

    it("la moto leyó el pedido pero no ha dicho que va", async () => {
      const c = await courier();
      await trip(c, { assignedAt: ago(11), readAt: ago(10) });
      const [alert] = await push.runPushAlerts();
      assert.match(alert.body, /leyó el pedido hace 11 min y no responde/);
    });

    it("el chat de un restaurante que pide ayuda es naranja", async () => {
      await chat("573001112233", { reason: "El restaurante dio datos confusos o pidió hablar con una persona." });
      const alerts = await run();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "attention");
      assert.match(alerts[0].title, /^⚠️ .* pide ayuda$/);
    });

    it("el chat de un motorizado que pide ayuda es rojo", async () => {
      await courier("busy", "573101112233");
      await chat("573101112233", { reason: "Novedad de Moto: se varó" });
      const alerts = await run();
      assert.equal(alerts[0].severity, "critical");
      assert.match(alerts[0].title, /^🚨 /);
    });
  });

  describe("advisor_query_late: la central no responde una consulta del bot", () => {
    async function consulta(minutesAgo: number, opts: { reason?: string; agentMinutesAgo?: number } = {}) {
      const [conv] = await client.db
        .insert(schema.conversations)
        .values({
          phone: `57300${String(++seq).padStart(7, "0")}`,
          displayName: "Arepas de prueba",
          botPaused: true,
          escalationReason: opts.reason ?? "Consulta de dirección: no la encuentro en el mapa.",
          lastMessageAt: ago(minutesAgo + 20),
          draft: { etapa: "recibiendo", origenRestaurante: null, entregas: [], consultaAsesor: { entregas: [0], desde: ago(minutesAgo).toISOString() } },
        })
        .returning();
      if (opts.agentMinutesAgo != null) await client.db.insert(schema.messages).values({ conversationId: conv.id, role: "agent", text: "ya miro", createdAt: ago(opts.agentMinutesAgo) });
      return conv;
    }
    const lateAlerts = async () => (await run()).filter((a) => a.title.includes("Consulta sin responder"));

    it("a los 5 minutos sin respuesta, roja, una sola vez", async () => {
      const conv = await consulta(6);
      const alerts = await lateAlerts();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].severity, "critical");
      assert.equal(alerts[0].tag, `consulta-${conv.id}`);
      assert.deepEqual(await lateAlerts(), [], "no se repite");
    });

    it("no suena antes de tiempo, si la central ya escribió en el chat, ni si intervino", async () => {
      await consulta(2);
      await consulta(8, { agentMinutesAgo: 3 });
      await consulta(8, { reason: "Un operador tomó la conversación." });
      assert.deepEqual(await lateAlerts(), []);
    });
  });

  describe("chat_help: enfriamiento tras la central", () => {
    it("«ok gracias» a los 2 min de que el operador escribió no avisa", async () => {
      await chat("573001112233", {
        messages: [
          { role: "restaurant", minutesAgo: 8 },
          { role: "agent", minutesAgo: 3 },
          { role: "restaurant", minutesAgo: 1 },
        ],
      });
      assert.deepEqual(await run(), []);
      // Ni cuando pasan los 5 min: ese mensaje ya quedó sin avisar.
      await client.db.update(schema.conversations).set({ lastMessageAt: ago(1) });
      assert.deepEqual(await run(), []);
    });

    it("un mensaje nuevo pasado el enfriamiento sí avisa", async () => {
      await chat("573001112233", {
        messages: [
          { role: "agent", minutesAgo: 9 },
          { role: "restaurant", minutesAgo: 2 },
        ],
      });
      assert.equal((await run()).length, 1);
    });

    it("un chat que la central nunca atendió avisa de una vez", async () => {
      await chat("573001112233", { messages: [{ role: "restaurant", minutesAgo: 1 }] });
      assert.equal((await run()).length, 1);
    });

    it("el portal (burbuja) sigue contando ese chat aunque el celular no avise", async () => {
      const conv = await chat("573001112233", {
        messages: [
          { role: "agent", minutesAgo: 3 },
          { role: "restaurant", minutesAgo: 1 },
        ],
      });
      const { and, eq } = await import("drizzle-orm");
      const rows = await client.db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(and(eq(schema.conversations.id, conv.id), push.needsHelpCondition()));
      assert.equal(rows.length, 1);
      assert.deepEqual(await run(), []);
    });
  });

  describe("datáfonos y reclamos siguen avisando (naranja)", () => {
    const clock = (offsetMinutes: number) => {
      const caliMinutes = (((Math.floor(Date.now() / MIN) - 300 + offsetMinutes) % 1440) + 1440) % 1440;
      return `${String(Math.floor(caliMinutes / 60)).padStart(2, "0")}:${String(caliMinutes % 60).padStart(2, "0")}`;
    };

    it("un reclamo de plata sin resolver", async () => {
      await client.db.insert(schema.returnDebtClaims).values({ restaurantName: "Donde Lucho", reason: "plata", why: "Dice que le deben la plata de ayer." });
      const alerts = await run();
      assert.deepEqual(alerts.map((a) => [a.severity, a.url]), [["attention", "/pendientes"]]);
      assert.match(alerts[0].title, /^⚠️ Reclamo de plata · Donde Lucho/);
    });

    it("un reclamo ya atendido no avisa", async () => {
      await client.db.insert(schema.returnDebtClaims).values({ restaurantName: "Donde Lucho", reason: "plata", why: "x", handledAt: new Date() });
      assert.deepEqual(await run(), []);
    });

    /** Abierto todo el día (apertura igual al límite): estas pruebas miran el aviso por tiempo, no el del cierre, y no deben depender de la hora a la que corren. */
    const openAllDay = () => client.db.insert(schema.settings).values({ key: "service_hours", value: { opensAt: "00:00", defaultDeadline: "00:00" } });

    it("un datáfono afuera más de datafonoAlertMinutes", async () => {
      await openAllDay();
      const c = await courier("available");
      await client.db.insert(schema.returnDebts).values({ courierId: c.id, restaurantName: "Donde Lucho", reason: "datafono", declaredBy: "central", createdAt: ago(31) });
      const alerts = await run();
      assert.deepEqual(alerts.map((a) => [a.severity, a.url]), [["attention", "/pendientes"]]);
      assert.match(alerts[0].title, /^⚠️ Datáfono sin devolver · Donde Lucho/);
    });

    it("un datáfono de hace 10 minutos todavía no", async () => {
      await openAllDay();
      const c = await courier("available");
      await client.db.insert(schema.returnDebts).values({ courierId: c.id, restaurantName: "Donde Lucho", reason: "datafono", declaredBy: "central", createdAt: ago(10) });
      assert.deepEqual(await run(), []);
    });

    it("un datáfono que sigue afuera al cierre del restaurante", async () => {
      const c = await courier("available");
      // Ahora mismo el restaurante está cerrado: abre en 1 h y cierra en 2 h.
      await client.db.insert(schema.settings).values({ key: "service_hours", value: { opensAt: clock(60), defaultDeadline: clock(120) } });
      await client.db.insert(schema.returnDebts).values({ courierId: c.id, restaurantName: "Donde Lucho", reason: "datafono", declaredBy: "central", createdAt: ago(5) });
      const alerts = await run();
      assert.ok(alerts.some((a) => a.severity === "attention" && /^⚠️ Datáfono afuera al cierre/.test(a.title)), JSON.stringify(alerts));
    });
  });
});
