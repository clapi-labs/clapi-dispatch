import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { db, openReturnDebts, schema, setCourierAppAccess } from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, getAssignment, getCourier, getTrip, installMocks, minutesAgo, outbox, plain, resetMocks, restoreMocks, sentTo, setAssignment, world } from "@/test-support/bot-env";

/**
 * Lo que el domiciliario toca en la app (`courier-app-actions.ts`, docs/APP-MOTORIZADOS.md):
 * los mismos pasos que los botones de WhatsApp, con el mismo código, y el aviso
 * corto que reemplaza al mensaje largo para quien usa la app. WhatsApp y OpenAI
 * son simulados (`test-support/bot-env.ts`); el viaje, la asignación, el
 * motorizado y los pendientes son los de verdad, en el Postgres de pruebas. Sin
 * `TEST_DATABASE_URL` se salta.
 */

type Actions = typeof import("./courier-app-actions");
type Notify = typeof import("./notify");
let actions: Actions;
let notify: Notify;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  actions = await import("./courier-app-actions");
  notify = await import("./notify");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

/** Un domiciliario con acceso a la app (reemplaza a WhatsApp por defecto). */
async function appWorld(over: { replacesWhatsapp?: boolean } = {}) {
  const w = await world();
  await setCourierAppAccess({ courierId: w.courier.id, password: "clave-de-prueba", replacesWhatsapp: over.replacesWhatsapp });
  // Ya abrió la app: sin sesión abierta, WhatsApp sigue como siempre.
  await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) });
  return w;
}

/** Un pedido asignado y ya avisado: la ruta solo muestra lo avisado, como en producción tras `notifyAssigned`. */
async function knownTrip(w: Awaited<ReturnType<typeof world>>, over: Parameters<typeof assignedTrip>[1] = {}, who: Parameters<typeof assignedTrip>[2] = {}) {
  const made = await assignedTrip(w, over, who);
  await setAssignment(made.trip.id, { notifiedAt: new Date() });
  return { trip: made.trip, assignment: await getAssignment(made.trip.id) };
}

const toRestaurant = (w: Awaited<ReturnType<typeof world>>) => sentTo(w.restaurantConversation.phone);
const toCourier = (w: Awaited<ReturnType<typeof world>>) => sentTo(w.courier.phone);

describe("courier-app-actions.ts: pasos de la app (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  describe("el recorrido de un pedido", () => {
    it("voy en camino → recogí → entregado: marca cada hora, entrega el viaje y avisa al restaurante", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);

      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "going", tripId: trip.id }), { ok: true });
      assert.ok((await getAssignment(trip.id)).seenAt);

      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: trip.id }), { ok: true });
      assert.ok((await getAssignment(trip.id)).pickedUpAt);

      outbox.length = 0;
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id }), { ok: true });
      assert.equal((await getTrip(trip.id)).status, "delivered");
      assert.equal((await getAssignment(trip.id)).deliveryPlace, "customer");
      assert.equal((await getCourier(w.courier.id)).status, "available");
      assert.ok(toRestaurant(w).some((m) => /entregado/i.test(plain(m.text))), "el restaurante se entera igual que con el botón");
    });

    it("«en portería» deja el viaje entregado en portería y se lo dice al restaurante", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await setAssignment(trip.id, { seenAt: minutesAgo(8), pickedUpAt: minutesAgo(2) });
      outbox.length = 0;
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "gate", tripId: trip.id }), { ok: true });
      assert.equal((await getAssignment(trip.id)).deliveryPlace, "gate");
      assert.ok(toRestaurant(w).some((m) => /portería/i.test(plain(m.text))));
    });

    it("«el cliente no contesta» empieza la espera", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await setAssignment(trip.id, { seenAt: minutesAgo(8), pickedUpAt: minutesAgo(2) });
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "no_answer", tripId: trip.id }), { ok: true });
      assert.ok((await getAssignment(trip.id)).customerWaitAt);
    });

    it("recoger llevando el datáfono o quedando debiendo cuenta como «Recogí» y deja el pendiente", async () => {
      const w = await appWorld();
      const a = await knownTrip(w);
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "picked_datafono", tripId: a.trip.id }), { ok: true });
      assert.ok((await getAssignment(a.trip.id)).pickedUpAt);
      assert.deepEqual((await openReturnDebts(w.courier.id)).map((d) => d.reason), ["datafono"]);
      // Un doble toque no crea otro.
      await actions.performCourierAppAction(w.courier.id, { action: "picked_datafono", tripId: a.trip.id });
      assert.equal((await openReturnDebts(w.courier.id)).length, 1);
    });
  });

  describe("lo que no aplica", () => {
    it("un paso que no es de la fase de ahora se rechaza sin tocar nada", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      const early = await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      assert.equal(early.ok, false);
      assert.equal(!early.ok && early.reason, "stale");
      assert.equal((await getTrip(trip.id)).status, "en_route");
      assert.equal((await getAssignment(trip.id)).deliveredAt, null);
    });

    it("el pedido de otro domiciliario no se toca", async () => {
      const w = await appWorld();
      const other = await createCourier({ status: "available" });
      const { trip } = await knownTrip(w, {}, { courier: other });
      const result = await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: trip.id });
      assert.equal(result.ok, false);
      assert.equal(!result.ok && result.reason, "not_mine");
      assert.equal((await getAssignment(trip.id)).pickedUpAt, null);
    });

    it("un segundo toque sobre un pedido ya entregado no hace nada ni falla", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await setAssignment(trip.id, { seenAt: minutesAgo(8), pickedUpAt: minutesAgo(2) });
      await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      outbox.length = 0;
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id }), { ok: true });
      assert.equal(outbox.length, 0);
    });

    it("un domiciliario quitado de la flota ya no puede nada", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await db.update(schema.couriers).set({ active: false }).where(eq(schema.couriers.id, w.courier.id));
      const result = await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: trip.id });
      assert.equal(!result.ok && result.reason, "unknown");
    });
  });

  describe("el turno", () => {
    it("no termina el turno con un pedido abierto, y sí sin pedidos", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      const blocked = await actions.performCourierAppAction(w.courier.id, { action: "shift_off" });
      assert.equal(!blocked.ok && blocked.reason, "blocked");
      assert.notEqual((await getCourier(w.courier.id)).status, "offline");

      await setAssignment(trip.id, { seenAt: minutesAgo(8), pickedUpAt: minutesAgo(2) });
      await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "shift_off" }), { ok: true });
      assert.equal((await getCourier(w.courier.id)).status, "offline");
    });

    it("no se conecta sin ubicación reciente; con ella, sí", async () => {
      const w = await world({ courier: { status: "offline", simulated: false } });
      // Activación ya hecha: solo falta la señal.
      await db.insert(schema.courierProfiles).values({ courierId: w.courier.id, onboardingCompletedAt: new Date(), gpsConsentAt: new Date() });
      const noGps = await actions.performCourierAppAction(w.courier.id, { action: "shift_on" });
      assert.equal(!noGps.ok && noGps.reason, "blocked");
      assert.equal((await getCourier(w.courier.id)).status, "offline");

      await db.update(schema.couriers).set({ lat: 3.45, lng: -76.53, locationUpdatedAt: new Date(), locationMoving: true }).where(eq(schema.couriers.id, w.courier.id));
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "shift_on" }), { ok: true });
      assert.equal((await getCourier(w.courier.id)).status, "available");
    });
  });

  describe("el aviso por WhatsApp cuando la app reemplaza a WhatsApp", () => {
    it("al asignar le llega una línea que lo manda a la app, sin la ficha ni botones", async () => {
      const w = await appWorld();
      const { trip } = await assignedTrip(w, { code: "A-24" });
      outbox.length = 0;
      await notify.notifyAssigned(trip.id);
      const [only, ...rest] = toCourier(w);
      assert.equal(rest.length, 0);
      assert.match(plain(only.text), /Pedido nuevo A-24\. Ábrelo en la app/);
      assert.deepEqual(only.buttons, []);
      assert.doesNotMatch(only.text, /Calle 10/, "la dirección del cliente no va por WhatsApp");
    });

    it("con la app como vista más (no reemplaza), sale la ficha de siempre con sus botones", async () => {
      const w = await appWorld({ replacesWhatsapp: false });
      const { trip } = await assignedTrip(w);
      outbox.length = 0;
      await notify.notifyAssigned(trip.id);
      assert.ok(toCourier(w)[0].buttons.length > 0);
    });

    it("sin cuenta de la app, todo sigue igual que siempre", async () => {
      const w = await world();
      const { trip } = await assignedTrip(w);
      outbox.length = 0;
      await notify.notifyAssigned(trip.id);
      assert.ok(toCourier(w)[0].buttons.length > 0);
    });

    it("lo importante sí sale por WhatsApp: cancelar el pedido avisa aunque use la app", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await db.update(schema.trips).set({ status: "cancelled", cancelledAt: new Date() }).where(eq(schema.trips.id, trip.id));
      outbox.length = 0;
      await notify.notifyCancelled(trip.id, w.courier.id, { toRestaurant: false });
      assert.ok(toCourier(w).length > 0);
    });
  });
});
