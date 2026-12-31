import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createCourierAppLink, createCourierAppLinkWithCode, db, schema, setCourierAppAccess } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, bot, botCalls, browser, createCourier, createRestaurant, forgetSessions, installMocks, params, request, resetMocks, restoreMocks, setAssignment } from "@/test-support/portal-env";
import { COURIER_COOKIE } from "@/lib/courier-session";

/**
 * La app del domiciliario (`/m`, docs/APP-MOTORIZADOS.md): entrar con número y
 * clave, ver solo lo suyo y mandar sus pasos al bot con su id de la sesión.
 * Las rutas se llaman tal cual, contra la base de pruebas. Sin
 * `TEST_DATABASE_URL` se salta.
 */

let login: typeof import("./login/route");
let logout: typeof import("./logout/route");
let home: typeof import("./home/route");
let action: typeof import("./action/route");
let finance: typeof import("./finanzas/route");
let history: typeof import("./historial/route");
let access: typeof import("../couriers/[id]/app/route");
let enter: typeof import("./entrar/route");
let askLink: typeof import("./enlace/route");
let backup: typeof import("./respaldo/route");
let restore: typeof import("./restaurar/route");
let foto: typeof import("./foto/route");
let nota: typeof import("./nota/route");
let tripsRoute: typeof import("../trips/route");

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  login = await import("./login/route");
  logout = await import("./logout/route");
  home = await import("./home/route");
  action = await import("./action/route");
  finance = await import("./finanzas/route");
  history = await import("./historial/route");
  access = await import("../couriers/[id]/app/route");
  enter = await import("./entrar/route");
  askLink = await import("./enlace/route");
  backup = await import("./respaldo/route");
  restore = await import("./restaurar/route");
  foto = await import("./foto/route");
  nota = await import("./nota/route");
  tripsRoute = await import("../trips/route");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

const PASSWORD = "clave-del-domiciliario";
let ipSeq = 0;
const freshIp = () => `10.9.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

/** Un domiciliario con acceso a la app. */
async function withApp(over: Parameters<typeof createCourier>[0] = {}) {
  const courier = await createCourier({ phone: "573001112233", ...over });
  await setCourierAppAccess({ courierId: courier.id, password: PASSWORD });
  return courier;
}

/** Entra como ese domiciliario: el «navegador» guarda la cookie que le piden guardar. */
async function signIn(phone: string, password = PASSWORD) {
  const res = await login.POST(request("POST", "/api/m/login", { body: { phone, password }, headers: { "x-forwarded-for": freshIp() } }));
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${COURIER_COOKIE}=`));
  if (raw) browser.courierCookie = raw.split(";")[0].slice(COURIER_COOKIE.length + 1);
  return res;
}

describe("app del domiciliario (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  describe("POST /api/m/login", () => {
    it("con su número (en cualquier formato) y su clave: 200 y una sesión de 30 días en la base", async () => {
      const courier = await withApp();
      const res = await signIn("300 111 2233");
      assert.equal(res.status, 200);
      const sessions = await db.select().from(schema.courierAppSessions).where(eq(schema.courierAppSessions.courierId, courier.id));
      assert.equal(sessions.length, 1);
      assert.ok(sessions[0].expiresAt.getTime() > Date.now() + 29 * 24 * 3600_000);
      assert.ok(browser.courierCookie);
    });

    it("clave mala, número desconocido o sin acceso: 401 con el mismo mensaje y sin cookie", async () => {
      await withApp();
      const noAccess = await createCourier({ phone: "573004445566" });
      assert.ok(noAccess);
      const messages = new Set<string>();
      for (const [phone, password] of [["3001112233", "otra-clave"], ["3009998877", PASSWORD], ["3004445566", PASSWORD]]) {
        const res = await signIn(phone, password);
        assert.equal(res.status, 401, phone);
        messages.add((await res.json()).error);
      }
      assert.equal(messages.size, 1);
      assert.equal(browser.courierCookie, undefined);
    });

    it("un domiciliario quitado de la flota ya no entra", async () => {
      const courier = await withApp();
      await db.update(schema.couriers).set({ active: false }).where(eq(schema.couriers.id, courier.id));
      assert.equal((await signIn("3001112233")).status, 401);
    });

    it("tras cinco fallos seguidos del mismo número y la misma IP: 429", async () => {
      await withApp();
      const ip = freshIp();
      const bad = () => login.POST(request("POST", "/api/m/login", { body: { phone: "3001112233", password: "mala" }, headers: { "x-forwarded-for": ip } }));
      for (let i = 0; i < 5; i += 1) assert.equal((await bad()).status, 401);
      assert.equal((await bad()).status, 429);
    });
  });

  describe("foto", () => {
    const JPEG = "data:image/jpeg;base64,/9j/4AAQ";
    const post = (photo: unknown) => foto.POST(request("POST", "/api/m/foto", { body: { photo } }));
    const stored = async (id: number) => (await db.select({ photo: schema.couriers.photo }).from(schema.couriers).where(eq(schema.couriers.id, id)))[0].photo;

    it("la que sube queda en su ficha, la app la recibe como enlace y la puede quitar", async () => {
      const courier = await withApp();
      const other = await createCourier({ phone: "573004445566" });
      await signIn("3001112233");
      assert.equal((await post(JPEG)).status, 200);
      assert.equal(await stored(courier.id), JPEG);
      assert.equal(await stored(other.id), null);

      const { courier: me } = await (await home.GET()).json();
      assert.match(me.photo, /^\/api\/m\/foto\?v=[0-9a-f]{12}$/);
      const image = await foto.GET();
      assert.equal(image.headers.get("Content-Type"), "image/jpeg");
      assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), "/9j/4AAQ");

      assert.equal((await post(null)).status, 200);
      assert.equal(await stored(courier.id), null);
      assert.equal((await foto.GET()).status, 404);
    });

    it("sin sesión: 401; lo que no es un JPEG pequeño: 400 y no cambia nada", async () => {
      const courier = await withApp();
      assert.equal((await post(JPEG)).status, 401);
      assert.equal((await foto.GET()).status, 401);
      await signIn("3001112233");
      for (const bad of [undefined, "https://x.test/a.jpg", "data:image/svg+xml;base64,AAAA", `data:image/jpeg;base64,${"A".repeat(200_000)}`]) assert.equal((await post(bad)).status, 400);
      assert.equal(await stored(courier.id), null);
    });
  });

  describe("sin sesión", () => {
    it("home, finanzas, historial y action contestan 401", async () => {
      assert.equal((await home.GET()).status, 401);
      assert.equal((await finance.GET()).status, 401);
      assert.equal((await history.GET()).status, 401);
      assert.equal((await action.POST(request("POST", "/api/m/action", { body: { action: "picked", tripId: 1 } }))).status, 401);
      assert.equal(botCalls.length, 0);
    });

    it("la cookie del portal (de un usuario de la central) no abre la app del domiciliario", async () => {
      browser.courierCookie = "basura.firma";
      assert.equal((await home.GET()).status, 401);
    });
  });

  /** Un pedido asignado y ya avisado: la ruta solo muestra lo avisado, como tras `notifyAssigned`. */
  async function knownTrip(courierId: number, over: Parameters<typeof assignedTrip>[1] = {}) {
    const trip = await assignedTrip(courierId, over);
    await setAssignment(trip.id, { notifiedAt: new Date() });
    return trip;
  }

  describe("nota del pedido", () => {
    const post = (tripId: unknown, note: unknown) => nota.POST(request("POST", "/api/m/nota", { body: { tripId, note } }));

    it("la pone antes de recoger, la cambia ya entregado, la ve la central y la puede quitar", async () => {
      const courier = await withApp({ status: "busy" });
      await signIn("3001112233");
      const trip = await knownTrip(courier.id, { code: "A-31" });
      assert.equal((await post(trip.id, "  Pagó en efectivo ")).status, 200);
      assert.equal((await (await home.GET()).json()).trips[0].courierNote, "Pagó en efectivo");

      const board = JSON.stringify(await (await tripsRoute.GET()).json());
      assert.ok(board.includes('"courierNote":"Pagó en efectivo"'));

      const now = new Date();
      await setAssignment(trip.id, { pickedUpAt: now, deliveredAt: now, finishedAt: now });
      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
      assert.equal((await post(trip.id, "Al final, transferencia")).status, 200);
      const [item] = await (await history.GET()).json();
      assert.equal(item.courierNote, "Al final, transferencia");

      assert.equal((await post(trip.id, "")).status, 200);
      assert.equal((await (await history.GET()).json())[0].courierNote, null);
    });

    it("sin sesión: 401; en un pedido de otro: 404; muy larga o sin pedido: 400", async () => {
      const courier = await withApp();
      const other = await createCourier({ phone: "573004445566", status: "busy" });
      const theirs = await knownTrip(other.id);
      assert.equal((await post(theirs.id, "hola")).status, 401);
      await signIn("3001112233");
      assert.ok(courier);
      assert.equal((await post(theirs.id, "hola")).status, 404);
      assert.equal((await post(theirs.id, "a".repeat(201))).status, 400);
      assert.equal((await post("1", "hola")).status, 400);
      const [row] = await db.select({ note: schema.assignments.courierNote }).from(schema.assignments).where(eq(schema.assignments.tripId, theirs.id));
      assert.equal(row.note, null);
    });
  });

  describe("teléfonos", () => {
    it("los dos teléfonos, el del restaurante y el del cliente, se ven mientras el pedido está abierto (22/12), antes y después de recoger", async () => {
      const courier = await withApp({ status: "busy" });
      const restaurant = await createRestaurant({ name: "La Esquina", phone: "573204445566" });
      await signIn("3001112233");
      const trip = await knownTrip(courier.id, { code: "A-25", restaurantId: restaurant.id, originRestaurantName: restaurant.name, customerName: "Laura", customerPhone: "573110000000" });
      const everything = async () => (await (await home.GET()).text()) + (await (await finance.GET()).text()) + (await (await history.GET()).text());

      const before = await everything();
      assert.ok(before.includes("3204445566"), "el del restaurante, para llamarlo si se demora");
      assert.ok(before.includes("3110000000"), "y el del cliente, también antes de recoger");

      await setAssignment(trip.id, { pickedUpAt: new Date() });
      const carrying = await everything();
      assert.ok(carrying.includes("3110000000"), "el del cliente, al entregar");

      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
      await setAssignment(trip.id, { deliveredAt: new Date(), deliveryPlace: "customer" });
      const done = await everything();
      assert.ok(!done.includes("3204445566"), "entregado, el del restaurante ya no está");
      const open = (await (await home.GET()).text()) + (await (await finance.GET()).text());
      assert.ok(!open.includes("3110000000"), "entregado, el del cliente ya no está en Pedidos ni en Finanzas");
      assert.ok((await (await history.GET()).text()).includes("3110000000"), "queda solo en el Historial de hoy (31/12)");
    });
  });

  describe("GET /api/m/home", () => {
    it("trae solo lo suyo, en el orden de su ruta, y no muestra al cliente antes de recoger", async () => {
      const courier = await withApp({ status: "busy" });
      const other = await createCourier({ phone: "573007778899", status: "busy" });
      const mine = await knownTrip(courier.id, { code: "A-24", originRestaurantName: "La Esquina", deliveryAddress: "Cra 9 # 4-4", customerName: "Laura", customerPhone: "573110000000", deliveryZone: "San Fernando" });
      await assignedTrip(other.id, { code: "A-99" });
      await signIn("3001112233");

      const res = await home.GET();
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.deepEqual(data.trips.map((t: { code: string }) => t.code), ["A-24"]);
      const trip = data.trips[0];
      assert.equal(trip.id, mine.id);
      assert.equal(trip.pickup.restaurant, "La Esquina");
      assert.equal(trip.delivery.zone, "San Fernando");
      // Antes de recoger sabe a dónde va (dirección con barrio, solo texto) y el teléfono del cliente, pero no su nombre ni el punto.
      assert.equal(trip.delivery.place, "Cra 9 # 4-4, San Fernando");
      assert.equal(trip.delivery.address, null);
      assert.equal(trip.delivery.location, null);
      assert.equal(trip.delivery.notes, null);
      assert.equal(trip.delivery.customerName, null);
      assert.equal(trip.delivery.customerPhone, "573110000000");
      assert.deepEqual(trip.actions.map((a: { id: string }) => a.id), ["picked", "decline"]);
      assert.equal(trip.current, true);
    });

    it("con varios pedidos solo el que le toca trae botones, y trae las paradas en el orden de la ruta", async () => {
      const courier = await withApp({ status: "busy" });
      const a = await knownTrip(courier.id, { code: "A-31", deliveryZone: "Granada" });
      const b = await knownTrip(courier.id, { code: "A-32", deliveryZone: "Ciudad Jardín" });
      const stops: { tipo: "R" | "C"; pedido: number }[] = [{ tipo: "R", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: a.id }, { tipo: "C", pedido: b.id }];
      await db.insert(schema.courierRoutes).values({ courierId: courier.id, stops });
      await signIn("3001112233");

      const data = await (await home.GET()).json();
      // El que no le toca solo trae «Cancelar pedido»: a veces miran el otro y dicen «a ese no puedo».
      assert.deepEqual(data.trips.map((t: { code: string; current: boolean; actions: { id: string }[] }) => [t.code, t.current, t.actions.map((a) => a.id)]), [["A-31", true, ["picked", "decline"]], ["A-32", false, ["decline"]]]);
      assert.deepEqual(data.steps.map((s: { key: string }) => s.key), stops.map((s) => `${s.tipo}:${s.pedido}`));
      assert.match(data.steps[0].text, /^Recoge A-31/);
      assert.match(data.steps[3].text, /^Entrega A-32 \(Ciudad Jardín\)/);
      // Ningún paso lleva la dirección exacta ni al cliente.
      assert.doesNotMatch(JSON.stringify(data.steps), /Calle 1 # 2-3/);
    });

    it("tocar fuera de turno vuelve el mensaje del bot (409) y no cambia nada", async () => {
      const courier = await withApp({ status: "busy" });
      const b = await knownTrip(courier.id, { code: "A-42" });
      bot.reply({ status: 409, body: { ok: false, message: "Todavía no te toca." } });
      await signIn("3001112233");
      const res = await action.POST(request("POST", "/api/m/action", { body: { action: "picked", tripId: b.id } }));
      assert.equal(res.status, 409);
      assert.equal((await res.json()).error, "Todavía no te toca.");
    });
  });

  describe("GET /api/m/historial", () => {
    const HOUR = 3600_000;
    const patchTrip = (id: number, patch: Partial<typeof schema.trips.$inferInsert>) => db.update(schema.trips).set(patch).where(eq(schema.trips.id, id));

    /** Un servicio de este domiciliario, ya cerrado hace `ago` ms. */
    async function closed(courierId: number, code: string, kind: "delivered" | "gate" | "cancelled" | "undelivered", ago = 0.5 * HOUR, extra: Partial<typeof schema.trips.$inferInsert> = {}, picked = true) {
      const trip = await knownTrip(courierId, { code, customerName: "Laura Gómez", customerPhone: "3157894561", deliveryAddress: "Calle 16 # 100-50 · Apto 402", deliveryZone: "Sur", deliveryFee: 7000 });
      const at = new Date(Date.now() - ago);
      if (picked) await setAssignment(trip.id, { pickedUpAt: new Date(at.getTime() - 0.2 * HOUR) });
      if (kind === "delivered" || kind === "gate") {
        await patchTrip(trip.id, { status: "delivered", ...extra });
        await setAssignment(trip.id, { deliveredAt: at, deliveryPlace: kind === "gate" ? "gate" : "customer" });
      } else if (kind === "cancelled") {
        await patchTrip(trip.id, { status: "cancelled", cancelledAt: at, ...extra });
      } else {
        await setAssignment(trip.id, { undeliveredAt: at });
        if (Object.keys(extra).length) await patchTrip(trip.id, extra);
      }
      return trip;
    }

    it("trae lo que cerró hoy, lo más reciente primero, con el cobro y la ganancia de cada uno", async () => {
      const courier = await withApp({ status: "busy" });
      await signIn("3001112233");
      await closed(courier.id, "A-41", "delivered", 3 * HOUR, { paymentMethod: "efectivo", valueToCollect: 42_000, notes: "Portón negro" });
      await closed(courier.id, "A-42", "delivered", 2 * HOUR, { paymentMethod: "datafono", valueToCollect: 58_000, datafonoSurcharge: 1500 });
      await closed(courier.id, "A-43", "gate", 1 * HOUR, { paymentMethod: "transferencia" });
      await closed(courier.id, "A-44", "undelivered", 0.2 * HOUR, { paymentMethod: "efectivo", valueToCollect: 30_000 });

      const items = await (await history.GET()).json();
      assert.deepEqual(items.map((i: { code: string }) => i.code), ["A-44", "A-43", "A-42", "A-41"]);
      const byCode = Object.fromEntries(items.map((i: { code: string }) => [i.code, i]));

      assert.equal(byCode["A-41"].status, "delivered");
      assert.equal(byCode["A-41"].deliveryFee, 7000);
      assert.equal(byCode["A-41"].collectAmount, 42_000);
      assert.equal(byCode["A-41"].paymentMethod, "efectivo");
      assert.equal(byCode["A-41"].notes, "Portón negro");
      assert.equal(byCode["A-41"].restaurant, "Resto");
      assert.equal(byCode["A-41"].customerPhone, "3157894561", "lo entregado trae el número del cliente");

      assert.equal(byCode["A-42"].deliveryFee, 8500, "el recargo del datáfono es del domiciliario, como en Finanzas");
      assert.equal(byCode["A-42"].paymentMethod, "datafono");

      assert.equal(byCode["A-43"].status, "gate");
      assert.equal(byCode["A-43"].collectAmount, null, "ya venía pagado");
      assert.equal(byCode["A-43"].customerPhone, "3157894561", "en portería también es entregado");

      assert.equal(byCode["A-44"].status, "undelivered");
      assert.equal(byCode["A-44"].deliveryFee, 0, "devuelto sin entregar no gana");
      assert.equal(byCode["A-44"].collectAmount, null, "no llegó a cobrar");
      assert.equal(byCode["A-44"].customerPhone, null, "sin entregarlo no trae el teléfono");
      assert.equal(byCode["A-44"].customerName, "Laura Gómez", "ya lo había recogido: sabe quién es el cliente");
    });

    it("un cancelado antes de recoger muestra el cobro de cancelación, pero no al cliente ni su dirección", async () => {
      const courier = await withApp({ status: "busy" });
      await signIn("3001112233");
      await closed(courier.id, "A-45", "cancelled", 0.5 * HOUR, { cancelFee: 3000 }, false);
      const [item] = await (await history.GET()).json();
      assert.equal(item.status, "cancelled");
      assert.equal(item.deliveryFee, 3000);
      assert.equal(item.customerName, null);
      assert.equal(item.customerPhone, null, "sin entregarlo no trae el teléfono");
      assert.equal(item.deliveryAddress, "Sur", "solo la zona");
      assert.equal(item.notes, null);
    });

    it("no cuenta lo de otro domiciliario, lo de ayer ni lo que todavía está abierto, y suma igual que Finanzas", async () => {
      const courier = await withApp({ status: "busy" });
      const other = await createCourier({ phone: "573009998877" });
      await signIn("3001112233");
      await closed(courier.id, "A-46", "delivered", 0.5 * HOUR);
      await closed(other.id, "A-47", "delivered", 0.5 * HOUR);
      await closed(courier.id, "A-48", "delivered", 30 * HOUR);
      await knownTrip(courier.id, { code: "A-49" });

      const items = await (await history.GET()).json();
      assert.deepEqual(items.map((i: { code: string }) => i.code), ["A-46"]);

      const fin = await (await finance.GET()).json();
      assert.deepEqual(fin.today.lines.map((l: { code: string }) => l.code), ["A-46"]);
      assert.equal(fin.today.total, items.reduce((n: number, i: { deliveryFee: number }) => n + i.deliveryFee, 0));
    });
  });

  describe("POST /api/m/action", () => {
    it("manda el paso al bot con el id del domiciliario de la sesión, no el del cuerpo", async () => {
      const courier = await withApp({ status: "busy" });
      const trip = await assignedTrip(courier.id, {});
      await signIn("3001112233");

      const res = await action.POST(request("POST", "/api/m/action", { body: { action: "picked", tripId: trip.id, courierId: 999 } }));
      assert.equal(res.status, 200);
      assert.equal(botCalls.length, 1);
      assert.equal(botCalls[0].path, "/api/internal/courier-action");
      assert.equal(botCalls[0].secret, process.env.INTERNAL_SECRET);
      assert.deepEqual(botCalls[0].body, { courierId: courier.id, action: "picked", tripId: trip.id });
    });

    it("si el paso ya no aplica, el bot responde 409 y el domiciliario lee el motivo", async () => {
      const courier = await withApp({ status: "busy" });
      const trip = await assignedTrip(courier.id, {});
      await signIn("3001112233");
      bot.reply({ status: 409, body: { ok: false, message: "Ese paso ya no aplica: el pedido cambió." } });
      const res = await action.POST(request("POST", "/api/m/action", { body: { action: "delivered", tripId: trip.id } }));
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /ya no aplica/);
    });

    it("si el bot no responde, se dice que no quedó registrado", async () => {
      const courier = await withApp({ status: "busy" });
      const trip = await assignedTrip(courier.id, {});
      await signIn("3001112233");
      bot.reply("network");
      const res = await action.POST(request("POST", "/api/m/action", { body: { action: "picked", tripId: trip.id } }));
      assert.equal(res.status, 503);
      assert.match((await res.json()).error, /central/);
    });

    it("acciones inventadas o sin pedido: 400 y el bot no se entera", async () => {
      await withApp();
      await signIn("3001112233");
      for (const body of [{ action: "borrar", tripId: 1 }, { action: "picked" }, { action: "picked", tripId: "1" }, { action: "debt_done" }, {}]) {
        const res = await action.POST(request("POST", "/api/m/action", { body }));
        assert.equal(res.status, 400, JSON.stringify(body));
      }
      assert.equal(botCalls.length, 0);
    });

    it("conectarse y terminar el turno también pasan por el bot", async () => {
      const courier = await withApp({ status: "offline" });
      await signIn("3001112233");
      for (const name of ["shift_on", "shift_off"]) assert.equal((await action.POST(request("POST", "/api/m/action", { body: { action: name } }))).status, 200);
      assert.deepEqual(botCalls.map((c) => c.body), [
        { courierId: courier.id, action: "shift_on" },
        { courierId: courier.id, action: "shift_off" },
      ]);
    });
  });

  describe("POST /api/m/logout", () => {
    it("borra la sesión de la base y la cookie deja de servir", async () => {
      await withApp();
      await signIn("3001112233");
      assert.equal((await home.GET()).status, 200);
      assert.equal((await logout.POST()).status, 200);
      forgetSessions();
      (globalThis as { __courierSessions?: Map<number, unknown> }).__courierSessions?.clear();
      assert.equal((await db.select().from(schema.courierAppSessions)).length, 0);
      assert.equal((await home.GET()).status, 401);
    });
  });

  describe("copia de la sesión (GET /api/m/respaldo y POST /api/m/restaurar)", () => {
    const restoreWith = (token: unknown) => restore.POST(request("POST", "/api/m/restaurar", { body: { token } }));
    const cookieOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith(`${COURIER_COOKIE}=`));

    it("sin sesión no entrega nada; con ella entrega la misma que trae la cookie", async () => {
      await withApp();
      assert.equal((await backup.GET()).status, 401);
      await signIn("3001112233");
      const res = await backup.GET();
      assert.equal(res.status, 200);
      assert.equal((await res.json()).token, browser.courierCookie);
    });

    it("si el celular borró la cookie, la copia la devuelve y la app vuelve a abrir", async () => {
      await withApp();
      await signIn("3001112233");
      const token = (await (await backup.GET()).json()).token as string;

      browser.courierCookie = undefined;
      assert.equal((await home.GET()).status, 401, "sin cookie no entra");

      const res = await restoreWith(token);
      assert.equal(res.status, 200);
      const cookie = cookieOf(res);
      assert.ok(cookie, "vuelve a guardar la cookie");
      assert.match(cookie!, /HttpOnly/i);
      assert.ok(Number(/Max-Age=(\d+)/i.exec(cookie!)![1]) > 364 * 24 * 3600 - 60, "con lo que le queda a la sesión");
      browser.courierCookie = cookie!.split(";")[0].slice(COURIER_COOKIE.length + 1);
      assert.equal((await home.GET()).status, 200);
      assert.equal((await db.select().from(schema.courierAppSessions)).length, 1, "es la misma sesión, no abre otra");
    });

    it("una sesión cerrada, una inventada o una mal firmada no vuelven", async () => {
      await withApp();
      await signIn("3001112233");
      const token = (await (await backup.GET()).json()).token as string;
      assert.equal((await restoreWith("inventada")).status, 401);
      assert.equal((await restoreWith(`${token.split(".")[0]}.firma`)).status, 401);
      assert.equal((await restoreWith(undefined)).status, 401);

      assert.equal((await logout.POST()).status, 200);
      (globalThis as { __courierSessions?: Map<number, unknown> }).__courierSessions?.clear();
      assert.equal((await restoreWith(token)).status, 401, "salir cierra la sesión de verdad");
    });
  });

  describe("el acceso, desde Flota (PUT/DELETE /api/couriers/:id/app)", () => {
    it("una clave de antes se valida y al cambiarla cierra sus sesiones; quitar el acceso también", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const where = params({ id: courier.id });
      const put = (body: unknown) => access.PUT(request("PUT", `/api/couriers/${courier.id}/app`, { body }), where);

      assert.equal((await put({ password: "123" })).status, 400);
      const created = await put({ password: PASSWORD });
      assert.equal(created.status, 200);
      assert.equal((await created.json()).enabled, true);

      await signIn("3001112233");
      assert.equal((await home.GET()).status, 200);
      assert.equal((await put({ password: "otra-clave-nueva" })).status, 200);
      (globalThis as { __courierSessions?: Map<number, unknown> }).__courierSessions?.clear();
      assert.equal((await home.GET()).status, 401, "con la clave nueva tiene que volver a entrar");

      assert.equal((await signIn("3001112233", "otra-clave-nueva")).status, 200);
      assert.equal((await access.DELETE(request("DELETE", `/api/couriers/${courier.id}/app`), where)).status, 200);
      (globalThis as { __courierSessions?: Map<number, unknown> }).__courierSessions?.clear();
      assert.equal((await home.GET()).status, 401);
      assert.equal((await signIn("3001112233", "otra-clave-nueva")).status, 401);
    });

    it("elegir que no reemplaza a WhatsApp no toca la clave", async () => {
      const courier = await withApp();
      const res = await access.PUT(request("PUT", `/api/couriers/${courier.id}/app`, { body: { replacesWhatsapp: false } }), params({ id: courier.id }));
      assert.equal((await res.json()).replacesWhatsapp, false);
      assert.equal((await signIn("3001112233")).status, 200);
    });

    it("una moto simulada no tiene acceso", async () => {
      const sim = await createCourier({ simulated: true });
      const res = await access.GET(request("GET", `/api/couriers/${sim.id}/app`), params({ id: sim.id }));
      assert.equal(res.status, 404);
    });
  });
  describe("el enlace de WhatsApp (POST /api/m/entrar)", () => {
    const open = (token: string, body: Record<string, unknown> = {}) => enter.POST(request("POST", "/api/m/entrar", { body: { token, ...body } }));
    const cookieOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith(`${COURIER_COOKIE}=`));

    it("entra una vez con el enlace, queda la sesión por un año y no hace falta clave", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const token = await createCourierAppLink(courier.id);
      const res = await open(token);
      assert.equal(res.status, 200);
      const cookie = cookieOf(res);
      assert.ok(cookie, "guarda la cookie");
      assert.match(cookie!, /HttpOnly/i);
      assert.ok(Number(/Max-Age=(\d+)/i.exec(cookie!)![1]) >= 364 * 24 * 3600, "dura un año");
      browser.courierCookie = cookie!.split(";")[0].slice(COURIER_COOKIE.length + 1);
      assert.equal((await home.GET()).status, 200);
      const [session] = await db.select().from(schema.courierAppSessions);
      assert.equal(session.courierId, courier.id);
      assert.ok(session.expiresAt.getTime() - Date.now() > 364 * 24 * 3600 * 1000);
    });

    it("el enlace sirve una sola vez: el segundo toque, o el de otro celular, no entra", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const token = await createCourierAppLink(courier.id);
      const [a, b] = await Promise.all([open(token), open(token)]);
      assert.deepEqual([a.status, b.status].sort(), [200, 401]);
      assert.equal((await db.select().from(schema.courierAppSessions)).length, 1);
    });

    it("uno vencido, uno inventado y uno de un domiciliario quitado de la flota no entran", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const old = await createCourierAppLink(courier.id, new Date(Date.now() - 3 * 24 * 3600 * 1000));
      assert.equal((await open(old)).status, 401);
      assert.equal((await open("x".repeat(32))).status, 401);
      assert.equal((await open("")).status, 401);
      const gone = await createCourier({ phone: "573009998877", active: false });
      assert.equal((await open(await createCourierAppLink(gone.id))).status, 401);
      assert.equal((await db.select().from(schema.courierAppSessions)).length, 0);
    });

    it("uno nuevo anula el anterior sin usar", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const first = await createCourierAppLink(courier.id);
      const second = await createCourierAppLink(courier.id);
      assert.equal((await open(first)).status, 401);
      assert.equal((await open(second)).status, 200);
    });

    describe("con el número y el código de 6 números (la app instalada)", () => {
      const withCode = (phone: string, code: string) => enter.POST(request("POST", "/api/m/entrar", { body: { phone, code, installed: true } }));

      it("entra una vez, deja la sesión como de app instalada y gasta también el enlace", async () => {
        const courier = await createCourier({ phone: "573001112233" });
        const { token, code } = await createCourierAppLinkWithCode(courier.id);
        assert.match(code, /^\d{6}$/);
        const res = await withCode("300 111 2233", code);
        assert.equal(res.status, 200);
        assert.ok(cookieOf(res));
        const [session] = await db.select().from(schema.courierAppSessions);
        assert.equal(session.courierId, courier.id);
        assert.equal(session.installed, true);
        assert.equal((await withCode("3001112233", code)).status, 401, "el código sirve una vez");
        assert.equal((await open(token)).status, 401, "y con él se gastó el enlace");
      });

      it("usar el enlace gasta el código", async () => {
        const courier = await createCourier({ phone: "573001112233" });
        const { token, code } = await createCourierAppLinkWithCode(courier.id);
        assert.equal((await open(token)).status, 200);
        assert.equal((await withCode("3001112233", code)).status, 401);
      });

      it("el número de otro domiciliario, un código mal escrito o uno de otro enlace no entran", async () => {
        const mine = await createCourier({ phone: "573001112233" });
        const other = await createCourier({ phone: "573009998877" });
        const { code } = await createCourierAppLinkWithCode(mine.id);
        await createCourierAppLinkWithCode(other.id);
        assert.equal((await withCode("3009998877", code)).status, 401);
        assert.equal((await withCode("3001112233", "12345")).status, 401);
        assert.equal((await withCode("3001112233", "abcdef")).status, 401);
        assert.equal((await withCode("3000000000", code)).status, 401, "un número que no es de la flota");
        assert.equal((await db.select().from(schema.courierAppSessions)).length, 0);
      });

      it("con 5 códigos equivocados el enlace deja de servir, aunque el sexto sea el bueno", async () => {
        const courier = await createCourier({ phone: "573001112233" });
        const { code } = await createCourierAppLinkWithCode(courier.id);
        const wrong = code === "000000" ? "111111" : "000000";
        for (let i = 0; i < 5; i++) assert.equal((await withCode("3001112233", wrong)).status, 401);
        assert.equal((await withCode("3001112233", code)).status, 401);
        // Pedir uno nuevo lo arregla: trae su propio código y su propio contador.
        const fresh = await createCourierAppLinkWithCode(courier.id);
        assert.equal((await withCode("3001112233", fresh.code)).status, 200);
      });

      it("un enlace vencido no entra con su código", async () => {
        const courier = await createCourier({ phone: "573001112233" });
        const { code } = await createCourierAppLinkWithCode(courier.id, new Date(Date.now() - 3 * 24 * 3600 * 1000));
        assert.equal((await withCode("3001112233", code)).status, 401);
      });
    });

    it("crea la cuenta sin clave y la clave no entra por /api/m/login", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      await createCourierAppLink(courier.id);
      const [account] = await db.select().from(schema.courierAppAccounts);
      assert.equal(account.passwordHash, null);
      assert.equal(account.replacesWhatsapp, true);
      assert.equal((await signIn("3001112233", "cualquiera-123")).status, 401);
    });

    it("la sesión se renueva sola cuando le queda menos de 300 días", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const res = await open(await createCourierAppLink(courier.id));
      browser.courierCookie = cookieOf(res)!.split(";")[0].slice(COURIER_COOKIE.length + 1);
      const fresh = await home.GET();
      assert.equal(fresh.headers.getSetCookie().length, 0, "recién abierta no se renueva");
      await db.update(schema.courierAppSessions).set({ expiresAt: new Date(Date.now() + 100 * 24 * 3600 * 1000) });
      // La cookie firmada también lleva el vencimiento: se emite una de 100 días como la de la base.
      const { createCourierToken } = await import("@/lib/courier-session");
      const [row] = await db.select().from(schema.courierAppSessions);
      browser.courierCookie = createCourierToken(courier.id, row.id, Math.floor(Date.now() / 1000) + 100 * 24 * 3600);
      (globalThis as { __courierSessions?: Map<number, unknown> }).__courierSessions?.clear();
      const renewed = await home.GET();
      assert.equal(renewed.status, 200);
      const set = renewed.headers.getSetCookie().find((c) => c.startsWith(`${COURIER_COOKIE}=`));
      assert.ok(set, "manda una cookie nueva");
      const [after] = await db.select().from(schema.courierAppSessions);
      assert.ok(after.expiresAt.getTime() - Date.now() > 364 * 24 * 3600 * 1000);
    });
  });

  describe("pedir el enlace con el número (POST /api/m/enlace)", () => {
    const ask = (phone: string) => askLink.POST(request("POST", "/api/m/enlace", { body: { phone }, headers: { "x-forwarded-for": freshIp() } }));

    it("a un número de la flota le pide al bot que mande el enlace, en cualquier formato", async () => {
      const courier = await createCourier({ phone: "573001112233" });
      const res = await ask("300 111 2233");
      assert.equal(res.status, 200);
      assert.deepEqual(bot.calls.map((c) => [c.path, c.body]), [["/api/internal/app-link", { courierId: courier.id }]]);
    });

    it("responde lo mismo si el número no está, y no le pide nada al bot", async () => {
      await createCourier({ phone: "573001112233" });
      const known = await (await ask("3001112233")).json();
      bot.calls.length = 0;
      const unknown = await ask("3170000000");
      assert.equal(unknown.status, 200);
      assert.deepEqual(await unknown.json(), known);
      assert.equal(bot.calls.length, 0);
    });

    it("una moto simulada o quitada de la flota no recibe nada", async () => {
      await createCourier({ phone: "573005550001", simulated: true });
      await createCourier({ phone: "573005550002", active: false });
      await ask("3005550001");
      await ask("3005550002");
      assert.equal(bot.calls.length, 0);
    });

    it("el mismo número no puede pedirlo más de cinco veces en 15 minutos", async () => {
      await createCourier({ phone: "573007776655" });
      for (let i = 0; i < 5; i++) assert.equal((await ask("3007776655")).status, 200);
      assert.equal((await ask("3007776655")).status, 429);
      assert.equal(bot.calls.length, 5);
    });
  });
});

