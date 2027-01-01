import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { courierAppHome, db, openReturnDebts, saveCourierRoute, schema, setCourierAppAccess, setWebPushSenderForTests } from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, engineCalls, getAssignment, getConversation, getCourier, getTrip, installMocks, liveCourier, minutesAgo, outbox, plain, resetMocks, restoreMocks, sentTo, setAssignment, world } from "@/test-support/bot-env";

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

/** Le escribió al bot hace poco: la ventana de 24 h de WhatsApp está abierta. */
async function openWindow(phone: string, at = new Date()) {
  await db.insert(schema.conversations).values({ phone, lastInboundAt: at }).onConflictDoUpdate({ target: schema.conversations.phone, set: { lastInboundAt: at } });
}

/** El celular del domiciliario con los avisos activados. */
async function addPush(courierId: number) {
  const [session] = await db.select().from(schema.courierAppSessions).where(eq(schema.courierAppSessions.courierId, courierId));
  await db.insert(schema.courierPushSubscriptions).values({ sessionId: session.id, endpoint: `https://push.test/${courierId}`, p256dh: "p", auth: "a", origin: "https://x.test" });
}

/** Un domiciliario con acceso a la app (reemplaza a WhatsApp por defecto). */
async function appWorld(over: { replacesWhatsapp?: boolean; window?: boolean } = {}) {
  const w = await world();
  await setCourierAppAccess({ courierId: w.courier.id, password: "clave-de-prueba", replacesWhatsapp: over.replacesWhatsapp });
  // Ya abrió la app: sin sesión abierta, WhatsApp sigue como siempre.
  await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) });
  if (over.window !== false) await openWindow(w.courier.phone);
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

  describe("el botón «Datáfono»", () => {
    it("se marca y se quita al recoger y al entregar; entregar no cambia lo marcado y la app lo muestra", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      const mark = (on: boolean) => actions.performCourierAppAction(w.courier.id, { action: "datafono", tripId: trip.id, on });
      const shown = async () => (await courierAppHome(w.courier.id))!.trips[0].money;

      assert.deepEqual(await shown(), { ...(await shown()), datafono: false, datafonoFee: 1_000 });
      // Antes de recoger.
      assert.deepEqual(await mark(true), { ok: true });
      assert.equal((await getTrip(trip.id)).datafonoSurcharge, 1_000);
      assert.equal((await shown()).datafono, true);
      assert.deepEqual(await mark(false), { ok: true });
      assert.equal((await getTrip(trip.id)).datafonoSurcharge, 0);
      assert.equal((await shown()).datafono, false);
      // Al entregar, sin esperar su turno en la ruta.
      await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: trip.id });
      assert.deepEqual(await mark(true), { ok: true });
      assert.deepEqual(await mark(true), { ok: true }, "un doble toque deja lo mismo");
      assert.equal((await getTrip(trip.id)).datafonoSurcharge, 1_000);
      await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      assert.equal((await getTrip(trip.id)).datafonoSurcharge, 1_000, "entregar no lo recalcula");
    });

    it("sin marcarlo no hay recargo, aunque el restaurante haya dicho datáfono", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w, { paymentMethod: "datafono" });
      await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: trip.id });
      await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      assert.equal((await getTrip(trip.id)).datafonoSurcharge, 0);
    });

    it("no se puede en un servicio ya entregado ni en uno de otro", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: trip.id });
      await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      const late = await actions.performCourierAppAction(w.courier.id, { action: "datafono", tripId: trip.id, on: true });
      assert.deepEqual(late, { ok: true }, "ya cerrado: como cualquier toque tardío, no hay nada que hacer");
      assert.equal((await getTrip(trip.id)).datafonoSurcharge, 0);
      const other = await createCourier({ name: "Otro", phone: "573009998877" });
      assert.equal((await actions.performCourierAppAction(other.id, { action: "datafono", tripId: trip.id, on: true })).ok, false);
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

  describe("cancelar pedido", () => {
    it("antes de recoger: vuelve a despacho, la moto queda libre y queda anotado que no lo quiso", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "decline", tripId: trip.id }), { ok: true });
      assert.equal((await getTrip(trip.id)).status, "pending");
      assert.equal((await db.select().from(schema.assignments).where(eq(schema.assignments.tripId, trip.id))).length, 0);
      assert.equal((await getCourier(w.courier.id)).status, "available");
      const offers = await db.select().from(schema.dispatchOffers).where(eq(schema.dispatchOffers.tripId, trip.id));
      assert.deepEqual(offers.map((o) => [o.courierId, o.outcome]), [[w.courier.id, "rejected"]]);
    });

    it("se puede cancelar aunque no sea su turno en la ruta (no es un paso de la ruta)", async () => {
      const w = await appWorld();
      const first = await knownTrip(w);
      const second = await knownTrip(w);
      await saveCourierRoute(w.courier.id, [{ tipo: "R", pedido: first.trip.id }, { tipo: "C", pedido: first.trip.id }, { tipo: "R", pedido: second.trip.id }, { tipo: "C", pedido: second.trip.id }]);
      // El segundo no es el turno: «Ya recogí» se negaría, cancelar no.
      assert.equal((await actions.performCourierAppAction(w.courier.id, { action: "picked", tripId: second.trip.id })).ok, false);
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "decline", tripId: second.trip.id }), { ok: true });
      assert.equal((await getTrip(second.trip.id)).status, "pending");
      assert.equal((await getTrip(first.trip.id)).status, "en_route");
    });

    it("el engine no se lo vuelve a dar a quien lo canceló", async () => {
      const saved = process.env.ENGINE_URL;
      process.env.ENGINE_URL = "http://engine.test:3003/";
      try {
        const w = await appWorld();
        await db.update(schema.couriers).set({ ...liveCourier(), status: "busy" } as never).where(eq(schema.couriers.id, w.courier.id));
        const other = await createCourier(liveCourier({ name: "Otra moto" }));
        const { trip } = await knownTrip(w);
        await db.update(schema.trips).set({ readyAt: new Date(), pickupLocation: { lat: 3.4516, lng: -76.532 }, deliveryLocation: { lat: 3.44, lng: -76.53 } }).where(eq(schema.trips.id, trip.id));
        await actions.performCourierAppAction(w.courier.id, { action: "decline", tripId: trip.id });
        engineCalls.length = 0;
        const { runEngine } = await import("@/dispatch/engine");
        await runEngine();
        const asked = engineCalls.find((c) => c.pedido.id === trip.id);
        assert.ok(asked, "el engine evaluó el pedido devuelto");
        const ids = asked.motos.map((m) => m.id);
        assert.ok(!ids.includes(String(w.courier.id)), "quien lo canceló no está entre las candidatas");
        assert.ok(ids.includes(String(other.id)));
      } finally {
        if (saved === undefined) delete process.env.ENGINE_URL;
        else process.env.ENGINE_URL = saved;
      }
    });

    it("con el pedido ya recogido no se suelta: se le dice que espere y su chat pasa a la central", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      await setAssignment(trip.id, { seenAt: minutesAgo(8), pickedUpAt: minutesAgo(2) });
      const result = await actions.performCourierAppAction(w.courier.id, { action: "decline", tripId: trip.id });
      assert.equal(result.ok, false);
      assert.match(!result.ok ? result.message : "", /ya lo recogiste/);
      assert.equal((await getTrip(trip.id)).status, "en_route");
      assert.ok((await getAssignment(trip.id)).pickedUpAt);
      const chat = await getConversation(w.courierConversation.id);
      assert.equal(chat.botPaused, true);
      assert.match(chat.escalationReason ?? "", new RegExp(`cancelar el ${trip.code}`));
    });
  });

  describe("el turno", () => {
    it("con un pedido abierto, el interruptor deja terminar lo que lleva; sin pedidos se desconecta ya", async () => {
      const w = await appWorld();
      const { trip } = await knownTrip(w);
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "shift_off" }), { ok: true });
      const ending = await getCourier(w.courier.id);
      assert.notEqual(ending.status, "offline");
      assert.ok(ending.shiftEndingAt);
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.courier.endingShift, true);

      await setAssignment(trip.id, { seenAt: minutesAgo(8), pickedUpAt: minutesAgo(2) });
      await actions.performCourierAppAction(w.courier.id, { action: "delivered", tripId: trip.id });
      assert.equal((await getCourier(w.courier.id)).status, "offline", "al entregar lo último queda desconectado");
    });

    it("terminando, tocar el interruptor otra vez la deja seguir en turno", async () => {
      const w = await appWorld();
      await knownTrip(w);
      await actions.performCourierAppAction(w.courier.id, { action: "shift_off" });
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "shift_on" }), { ok: true });
      assert.equal((await getCourier(w.courier.id)).shiftEndingAt, null);
    });

    it("quien usa la app se pone en turno aunque no tenga los avisos activados", async () => {
      const w = await appWorld();
      await db.update(schema.couriers).set({ status: "offline", simulated: false, lat: 3.45, lng: -76.53, locationUpdatedAt: new Date(), locationMoving: true }).where(eq(schema.couriers.id, w.courier.id));
      await db.insert(schema.courierProfiles).values({ courierId: w.courier.id, onboardingCompletedAt: new Date(), gpsConsentAt: new Date() });
      assert.deepEqual(await actions.performCourierAppAction(w.courier.id, { action: "shift_on" }), { ok: true });
      assert.equal((await getCourier(w.courier.id)).status, "available");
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

    describe("con el aviso en el celular (push): no se gasta el WhatsApp", () => {
      const pushes: unknown[] = [];
      /** El celular del domiciliario con los avisos activados; `works` dice si el envío sale. */
      async function withPush(w: Awaited<ReturnType<typeof appWorld>>, works = true) {
        const [session] = await db.select().from(schema.courierAppSessions).where(eq(schema.courierAppSessions.courierId, w.courier.id));
        await db.insert(schema.courierPushSubscriptions).values({ sessionId: session.id, endpoint: "https://push.test/abc", p256dh: "p", auth: "a", origin: "https://x.test" });
        pushes.length = 0;
        setWebPushSenderForTests((async (_sub: unknown, payload: string) => {
          if (!works) throw new Error("sin red");
          pushes.push(JSON.parse(payload));
          return {};
        }) as never);
      }
      // Lo normal: el aviso del celular reemplaza la línea de WhatsApp (el 26/12 se manda también: ver la prueba de abajo).
      beforeEach(() => notify.setAlsoByWhatsappForTests(false));
      afterEach(() => {
        setWebPushSenderForTests();
        notify.setAlsoByWhatsappForTests(null);
      });

      it("por hoy, con la ventana de 24 h abierta, además del aviso del celular le llega la línea por WhatsApp", async () => {
        notify.setAlsoByWhatsappForTests(true);
        const w = await appWorld();
        await withPush(w);
        const { trip } = await assignedTrip(w, { code: "A-23" });
        outbox.length = 0;
        await notify.notifyAssigned(trip.id);
        assert.equal(pushes.length, 1, "suena en el celular");
        assert.match(plain(toCourier(w)[0].text), /Pedido nuevo A-23\. Ábrelo en la app/);
        assert.equal(toCourier(w).length, 1);
      });

      it("por hoy, con la ventana cerrada no se intenta la línea (Meta la rechazaría)", async () => {
        notify.setAlsoByWhatsappForTests(true);
        const w = await appWorld({ window: false });
        await openWindow(w.courier.phone, new Date(Date.now() - 30 * 3_600_000));
        await withPush(w);
        const { trip } = await assignedTrip(w, { code: "A-22" });
        outbox.length = 0;
        await notify.notifyAssigned(trip.id);
        assert.equal(pushes.length, 1);
        assert.equal(toCourier(w).length, 0);
      });

      it("pasado el día de hoy, solo la app: la fecha límite está en `alsoByWhatsapp`", () => {
        notify.setAlsoByWhatsappForTests(null);
        assert.equal(notify.alsoByWhatsapp(Date.UTC(2026, 11, 26, 23, 0)), true);
        assert.equal(notify.alsoByWhatsapp(Date.UTC(2026, 11, 27, 7, 0)), false);
        assert.equal(notify.alsoByWhatsapp(Date.UTC(2026, 11, 28, 17, 0)), false);
      });

      it("si el aviso salió, al asignar no se le escribe por WhatsApp y queda anotado en el chat", async () => {
        const w = await appWorld();
        await withPush(w);
        const { trip } = await assignedTrip(w, { code: "A-24" });
        outbox.length = 0;
        await notify.notifyAssigned(trip.id);
        assert.equal(toCourier(w).length, 0, "ni una línea por WhatsApp");
        assert.equal(pushes.length, 1);
        assert.match((pushes[0] as { title: string }).title, /Nuevo A-24/);
        const notes = await db.select().from(schema.messages).where(eq(schema.messages.tripId, trip.id));
        assert.ok(notes.some((m) => m.text.startsWith(notify.APP_PING_NOTE)), "queda constancia de que se le avisó");
      });

      it("si el aviso no sale, el WhatsApp de una línea sigue saliendo", async () => {
        const w = await appWorld();
        await withPush(w, false);
        const { trip } = await assignedTrip(w, { code: "A-25" });
        outbox.length = 0;
        await notify.notifyAssigned(trip.id);
        assert.match(plain(toCourier(w)[0].text), /Pedido nuevo A-25\. Ábrelo en la app/);
      });

      it("respaldo: a los 90 s sin que la app abra el pedido, se le manda la línea por WhatsApp, una sola vez", async () => {
        const w = await appWorld();
        await withPush(w);
        const { trip } = await assignedTrip(w, { code: "A-26" });
        await notify.notifyAssigned(trip.id);
        outbox.length = 0;
        assert.deepEqual(await notify.sendMissedOrderPointers(), [], "recién avisado, todavía no");
        await setAssignment(trip.id, { notifiedAt: new Date(Date.now() - 2 * 60_000) });
        assert.deepEqual(await notify.sendMissedOrderPointers(), [trip.id]);
        assert.match(plain(toCourier(w)[0].text), /Pedido nuevo A-26\. Ábrelo en la app/);
        outbox.length = 0;
        assert.deepEqual(await notify.sendMissedOrderPointers(), [], "no se repite");
        assert.equal(toCourier(w).length, 0);
      });

      it("respaldo: si la app ya le trajo el pedido, no hace falta", async () => {
        const w = await appWorld();
        await withPush(w);
        const { trip } = await assignedTrip(w, { code: "A-27" });
        await notify.notifyAssigned(trip.id);
        await setAssignment(trip.id, { notifiedAt: new Date(Date.now() - 2 * 60_000) });
        const home = await courierAppHome(w.courier.id);
        assert.ok(home?.trips.some((t) => t.id === trip.id), "la app lo trae");
        assert.ok((await getAssignment(trip.id)).readAt, "y queda como visto");
        outbox.length = 0;
        assert.deepEqual(await notify.sendMissedOrderPointers(), []);
      });

      it("sin avisos y con la ventana de 24 h cerrada, la línea de WhatsApp no sale (no llegaría)", async () => {
        const w = await appWorld({ window: false });
        await openWindow(w.courier.phone, new Date(Date.now() - 30 * 3_600_000));
        const { trip } = await assignedTrip(w, { code: "A-29" });
        outbox.length = 0;
        await notify.notifyAssigned(trip.id);
        assert.equal(toCourier(w).length, 0, "ni un intento que Meta rechazaría");
        await setAssignment(trip.id, { notifiedAt: new Date(Date.now() - 2 * 60_000) });
        assert.deepEqual(await notify.sendMissedOrderPointers(), [], "tampoco el respaldo");
      });

      it("respaldo: con la ventana cerrada no se manda la línea aunque la app no abriera el pedido", async () => {
        const w = await appWorld();
        await withPush(w);
        const { trip } = await assignedTrip(w, { code: "A-30" });
        await notify.notifyAssigned(trip.id);
        await openWindow(w.courier.phone, new Date(Date.now() - 30 * 3_600_000));
        await setAssignment(trip.id, { notifiedAt: new Date(Date.now() - 2 * 60_000) });
        outbox.length = 0;
        assert.deepEqual(await notify.sendMissedOrderPointers(), []);
        assert.equal(toCourier(w).length, 0);
      });

      it("respaldo: a quien ya recibió la línea por WhatsApp no se la repite", async () => {
        const w = await appWorld();
        const { trip } = await assignedTrip(w, { code: "A-28" });
        await notify.notifyAssigned(trip.id);
        assert.equal(toCourier(w).length, 1, "sin aviso push, salió por WhatsApp");
        await setAssignment(trip.id, { notifiedAt: new Date(Date.now() - 2 * 60_000) });
        outbox.length = 0;
        assert.deepEqual(await notify.sendMissedOrderPointers(), []);
      });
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
