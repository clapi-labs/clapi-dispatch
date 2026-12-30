import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { courierAppHome, db, declareReturnDebt, openReturnDebts, reorderCourierRoute, restoreSuggestedRoute, saveCourierRoute, schema, setCourierAppAccess } from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, createTrip, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, getAssignment, getCourier, getTrip, installMocks, outbox, plain, resetMocks, restoreMocks, sentTo, setAssignment, world, type World } from "@/test-support/bot-env";

/**
 * El orden de la ruta en la app de los domiciliarios (docs/APP-MOTORIZADOS.md,
 * «La ruta sugerida»): solo marca la primera parada que le falta (todo lo demás
 * se rechaza en el servidor) y, para hacer otra antes, cambia el orden en
 * «Ruta»; los tiempos van siempre con el orden que hace. Incluye muchos
 * domiciliarios a la vez. WhatsApp y OpenAI son simulados; el resto es el
 * Postgres de pruebas. Sin `TEST_DATABASE_URL` se salta.
 */

type Actions = typeof import("./courier-app-actions");
let actions: Actions;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  actions = await import("./courier-app-actions");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

type Stop = { tipo: "R" | "C" | "W" | "V"; pedido: number };

/** Un domiciliario con la app (reemplaza a WhatsApp). */
async function appWorld() {
  const w = await world();
  await setCourierAppAccess({ courierId: w.courier.id, password: "clave-de-prueba" });
  await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) });
  return w;
}

/** Un pedido asignado y ya avisado, como lo deja `notifyAssigned`. */
async function knownTrip(w: World, over: Parameters<typeof assignedTrip>[1] = {}) {
  const made = await assignedTrip(w, over);
  await setAssignment(made.trip.id, { notifiedAt: new Date() });
  return made.trip;
}

/** El plan de la ruta que dejó el algoritmo. */
async function setPlan(courierId: number, stops: Stop[]) {
  await db
    .insert(schema.courierRoutes)
    .values({ courierId, stops })
    .onConflictDoUpdate({ target: schema.courierRoutes.courierId, set: { stops, updatedAt: new Date() } });
}

const act = (courierId: number, action: Parameters<Actions["performCourierAppAction"]>[1]) => actions.performCourierAppAction(courierId, action);
const reason = (r: Awaited<ReturnType<Actions["performCourierAppAction"]>>) => (r.ok ? "ok" : r.reason);

// ---------------------------------------------------------------------------
// Un generador con semilla: las pruebas con azar se repiten igual
// ---------------------------------------------------------------------------

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Una ruta válida al azar: cada pedido se recoge antes de entregarse. */
function randomPlan(ids: number[], random: () => number): Stop[] {
  const toPick = [...ids];
  const carrying: number[] = [];
  const plan: Stop[] = [];
  while (toPick.length || carrying.length) {
    const options = [...toPick.map((id) => ({ tipo: "R" as const, id })), ...carrying.map((id) => ({ tipo: "C" as const, id }))];
    const choice = options[Math.floor(random() * options.length)];
    plan.push({ tipo: choice.tipo, pedido: choice.id });
    if (choice.tipo === "R") {
      toPick.splice(toPick.indexOf(choice.id), 1);
      carrying.push(choice.id);
    } else carrying.splice(carrying.indexOf(choice.id), 1);
  }
  return plan;
}

describe("courier-app-route-order.ts: el orden de la ruta (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  describe("un domiciliario con dos pedidos", () => {
    it("solo la primera parada tiene botones; recoger el segundo antes se rechaza con lo que sí toca", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-11" });
      const b = await knownTrip(w, { code: "A-12" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: a.id }, { tipo: "C", pedido: b.id }]);

      const home = await courierAppHome(w.courier.id);
      // El segundo solo trae «Cancelar pedido»: no recoge ni entrega antes de su turno, pero lo puede soltar.
      assert.deepEqual(home?.trips.map((t) => [t.code, t.current, t.actions.map((a) => a.id)]), [["A-11", true, ["picked", "decline"]], ["A-12", false, ["decline"]]]);
      assert.deepEqual(home?.steps.map((s) => s.key), [`R:${a.id}`, `R:${b.id}`, `C:${a.id}`, `C:${b.id}`]);

      for (const action of ["going", "picked", "picked_datafono", "picked_plata"] as const) {
        const result = await act(w.courier.id, { action, tripId: b.id });
        assert.equal(reason(result), "out_of_turn", action);
        assert.match(!result.ok ? result.message : "", /recoge A-11/i, "le dice cuál sigue");
      }
      assert.equal((await getAssignment(b.id)).pickedUpAt, null);
      assert.equal((await getAssignment(b.id)).seenAt, null);
      assert.equal((await getCourier(w.courier.id)).status, "busy");
    });

    it("no entrega el primero antes de recoger el segundo si la ruta no lo dice (el caso del cliente)", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-21" });
      const b = await knownTrip(w, { code: "A-22" });
      // La ruta: recoger A, recoger B, entregar A, entregar B.
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: a.id }, { tipo: "C", pedido: b.id }]);

      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: a.id })), "ok");
      // A ya lo lleva. Podría irse a entregarlo, pero la ruta dice recoger B primero.
      const early = await act(w.courier.id, { action: "delivered", tripId: a.id });
      assert.equal(reason(early), "out_of_turn");
      assert.match(!early.ok ? early.message : "", /recoge A-22/i);
      assert.equal((await getAssignment(a.id)).deliveredAt, null);
      assert.equal((await getTrip(a.id)).status, "en_route");

      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "ok");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: b.id })), "out_of_turn", "B no se entrega antes que A");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: a.id })), "ok");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: b.id })), "ok");
      assert.equal((await getCourier(w.courier.id)).status, "available");
    });

    it("con la ruta «recoger A, entregar A, recoger B» no recoge B antes de entregar A", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-31" });
      const b = await knownTrip(w, { code: "A-32" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      await act(w.courier.id, { action: "picked", tripId: a.id });
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "out_of_turn");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: a.id })), "ok");
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "ok");
    });

    it("si el algoritmo cambia la ruta, el turno cambia con ella", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-41" });
      const b = await knownTrip(w, { code: "A-42" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "out_of_turn");
      await setPlan(w.courier.id, [{ tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }, { tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }]);
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: a.id })), "out_of_turn", "ahora A es el que espera");
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "ok");
    });

    it("un pedido que a WhatsApp le llega después ya está en la app, en su ruta, y se puede cancelar (29/12)", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-41" });
      const later = (await assignedTrip(w, { code: "A-42" })).trip; // sin notifiedAt: el aviso por WhatsApp espera su momento
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: later.id }, { tipo: "C", pedido: later.id }]);
      const home = await courierAppHome(w.courier.id);
      assert.deepEqual(home?.trips.map((t) => t.id), [a.id, later.id]);
      assert.deepEqual(home?.steps.map((s) => s.key), [`R:${a.id}`, `C:${a.id}`, `R:${later.id}`, `C:${later.id}`]);
      assert.deepEqual(home?.trips.find((t) => t.id === later.id)?.actions.map((x) => x.id), ["decline"]);
      assert.equal(reason(await act(w.courier.id, { action: "decline", tripId: later.id })), "ok");
    });

    it("un pedido que todavía no le toca (llega después por WhatsApp) no se puede tocar, solo cancelar", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-51" });
      const hidden = (await assignedTrip(w, { code: "A-52" })).trip; // sin notifiedAt
      const result = await act(w.courier.id, { action: "picked", tripId: hidden.id });
      assert.equal(reason(result), "out_of_turn");
      assert.equal((await getAssignment(hidden.id)).pickedUpAt, null);
      const home = await courierAppHome(w.courier.id);
      assert.deepEqual(home?.trips.find((t) => t.id === hidden.id)?.actions.map((a) => a.id), ["decline"]);
      assert.equal(home?.trips.find((t) => t.id === a.id)?.current, true);
    });

    it("la central puede marcar lo que quiera: el orden solo ata al domiciliario (la fase manda en la base)", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-61" });
      const b = await knownTrip(w, { code: "A-62" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: a.id }, { tipo: "C", pedido: b.id }]);
      // La central marca B como recogido a mano; la ruta se arma sola sin la parada hecha.
      await setAssignment(b.id, { seenAt: new Date(), pickedUpAt: new Date() });
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.steps[0].key, `R:${a.id}`, "A sigue primero");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: b.id })), "out_of_turn");
    });
  });

  describe("«Ruta»: el domiciliario cambia el orden (la ruta sugerida)", () => {
    it("entrega el cercano antes de seguir con el lejano (Alejandra, 20/12): reordena y luego marca", async () => {
      const w = await appWorld();
      const far = await knownTrip(w, { code: "B-01" });
      const near = await knownTrip(w, { code: "B-02" });
      await saveCourierRoute(w.courier.id, [{ tipo: "R", pedido: far.id }, { tipo: "C", pedido: far.id }, { tipo: "R", pedido: near.id }, { tipo: "C", pedido: near.id }]);
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: far.id })), "ok");
      // Sin reordenar no puede ir por el cercano.
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: near.id })), "out_of_turn");

      assert.deepEqual(await reorderCourierRoute(w.courier.id, [{ tipo: "R", pedido: near.id }, { tipo: "C", pedido: near.id }, { tipo: "C", pedido: far.id }]), { ok: true });
      const home = await courierAppHome(w.courier.id);
      assert.deepEqual(home?.steps.map((s) => s.key), [`R:${near.id}`, `C:${near.id}`, `C:${far.id}`]);
      assert.equal(home?.route.edited, true);
      assert.deepEqual(home?.route.suggested?.map((s) => `${s.tipo}:${s.pedido}`), [`C:${far.id}`, `R:${near.id}`, `C:${near.id}`]);
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: near.id })), "ok");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: near.id })), "ok");
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: far.id })), "ok");
    });

    it("no deja entregar antes de recoger, ni guardar si la ruta cambió mientras ordenaba", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "B-11" });
      const b = await knownTrip(w, { code: "B-12" });
      await saveCourierRoute(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      assert.deepEqual(await reorderCourierRoute(w.courier.id, [{ tipo: "C", pedido: a.id }, { tipo: "R", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]), { ok: false, reason: "deliver_before_pickup" });
      assert.deepEqual(await reorderCourierRoute(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }]), { ok: false, reason: "changed" });
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.route.edited, false);
      assert.equal(home?.steps[0].key, `R:${a.id}`);
    });

    it("un pedido nuevo del algoritmo respeta lo suyo y «Volver a la sugerida» trae el del sistema", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "B-21" });
      const b = await knownTrip(w, { code: "B-22" });
      await saveCourierRoute(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      await reorderCourierRoute(w.courier.id, [{ tipo: "R", pedido: b.id }, { tipo: "R", pedido: a.id }, { tipo: "C", pedido: b.id }, { tipo: "C", pedido: a.id }]);
      await restoreSuggestedRoute(w.courier.id);
      const home = await courierAppHome(w.courier.id);
      assert.deepEqual(home?.steps.map((s) => s.key), [`R:${a.id}`, `C:${a.id}`, `R:${b.id}`, `C:${b.id}`]);
      assert.equal(home?.route.edited, false);
    });

    it("un pedido que a WhatsApp le llega después también se reordena: la ruta es toda suya", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "B-31" });
      const b = await knownTrip(w, { code: "B-32" });
      const later = (await assignedTrip(w, { code: "B-33" })).trip; // sin notifiedAt
      await saveCourierRoute(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: later.id }, { tipo: "C", pedido: later.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.steps.length, 6, "la app le enseña los tres pedidos");
      assert.deepEqual(await reorderCourierRoute(w.courier.id, [{ tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }, { tipo: "R", pedido: later.id }, { tipo: "C", pedido: later.id }, { tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }]), { ok: true });
      const [saved] = await db.select().from(schema.courierRoutes).where(eq(schema.courierRoutes.courierId, w.courier.id));
      assert.deepEqual(saved.stops.map((s) => `${s.tipo}:${s.pedido}`), [`R:${b.id}`, `C:${b.id}`, `R:${later.id}`, `C:${later.id}`, `R:${a.id}`, `C:${a.id}`]);
    });
  });

  describe("encargos y pendientes", () => {
    it("un encargo no tiene paradas: se cierra cuando quiera sin importar la ruta", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-71" });
      const errand = await knownTrip(w, { code: "E-72", kind: "errand", notes: "Comprar pañales" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }]);
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.trips.find((t) => t.id === errand.id)?.current, true);
      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: errand.id })), "ok");
      assert.equal((await getTrip(errand.id)).status, "delivered");
      assert.equal((await getTrip(a.id)).status, "en_route", "el pedido sigue su ruta");
    });

    it("el datáfono se devuelve cuando la ruta lo pone primero, no antes", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-81" });
      const b = await knownTrip(w, { code: "A-82" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: a.id }, { tipo: "C", pedido: a.id }, { tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      assert.equal(reason(await act(w.courier.id, { action: "picked_datafono", tripId: a.id })), "ok");
      const [debt] = await openReturnDebts(w.courier.id);
      assert.ok(debt);

      // Con A a bordo no se devuelve nada.
      assert.equal(reason(await act(w.courier.id, { action: "debt_done", debtId: debt.id })), "out_of_turn");
      assert.equal((await openReturnDebts(w.courier.id)).length, 1);

      assert.equal(reason(await act(w.courier.id, { action: "delivered", tripId: a.id })), "ok");
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.steps[0].kind, "B", "el regreso entra antes de la siguiente recogida");
      assert.equal(home?.debts[0].canClose, true);
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "out_of_turn", "primero el datáfono");
      assert.equal(reason(await act(w.courier.id, { action: "debt_done", debtId: debt.id })), "ok");
      assert.equal((await openReturnDebts(w.courier.id)).length, 0);
      assert.equal(reason(await act(w.courier.id, { action: "picked", tripId: b.id })), "ok");
    });

    it("con la ruta vacía un pendiente se cierra sin más", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-91" });
      await act(w.courier.id, { action: "picked_datafono", tripId: a.id });
      await act(w.courier.id, { action: "delivered", tripId: a.id });
      const [debt] = await openReturnDebts(w.courier.id);
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.debts[0].canClose, true);
      assert.equal(reason(await act(w.courier.id, { action: "debt_done", debtId: debt.id })), "ok");
    });

    it("la plata que la central no ha pedido pasar a pagar espera si el domiciliario tiene pedidos", async () => {
      const w = await appWorld();
      const a = await knownTrip(w, { code: "A-101" });
      const b = await knownTrip(w, { code: "A-102" });
      await setPlan(w.courier.id, [{ tipo: "R", pedido: b.id }, { tipo: "C", pedido: b.id }]);
      await declareReturnDebt({ courierId: w.courier.id, reason: "plata", restaurantName: w.restaurant.name, restaurantId: w.restaurant.id, tripId: a.id, declaredBy: "courier" });
      const [debt] = await openReturnDebts(w.courier.id);
      const home = await courierAppHome(w.courier.id);
      assert.equal(home?.debts[0].inRoute, false);
      assert.equal(home?.debts[0].canClose, false);
      assert.equal(reason(await act(w.courier.id, { action: "debt_done", debtId: debt.id })), "out_of_turn");
    });
  });

  describe("varios toques a la vez", () => {
    it("un doble toque simultáneo en «Ya recogí» marca una vez y avisa una vez al restaurante", async () => {
      const w = await appWorld();
      const t = await knownTrip(w, { code: "A-111" });
      outbox.length = 0;
      const results = await Promise.all([act(w.courier.id, { action: "picked", tripId: t.id }), act(w.courier.id, { action: "picked", tripId: t.id }), act(w.courier.id, { action: "picked", tripId: t.id })]);
      assert.ok(results.every((r) => r.ok || r.reason === "stale"), JSON.stringify(results));
      assert.ok((await getAssignment(t.id)).pickedUpAt);
      const toRestaurant = sentTo(w.restaurantConversation.phone).filter((m) => /recog/i.test(plain(m.text)));
      assert.ok(toRestaurant.length <= 1, `el restaurante recibió ${toRestaurant.length} avisos de recogida`);
    });

    it("un doble toque simultáneo en «Entregado» entrega una vez y no repite el aviso", async () => {
      const w = await appWorld();
      const t = await knownTrip(w, { code: "A-121" });
      await act(w.courier.id, { action: "picked", tripId: t.id });
      outbox.length = 0;
      const results = await Promise.all([act(w.courier.id, { action: "delivered", tripId: t.id }), act(w.courier.id, { action: "delivered", tripId: t.id })]);
      // Uno entrega; el otro, según quién llegue primero, ve «listo» o que ya no le toca. Nunca un error.
      assert.ok(results.every((r) => r.ok || r.reason === "stale" || r.reason === "out_of_turn"), JSON.stringify(results));
      assert.equal(results.filter((r) => r.ok).length >= 1, true, "al menos uno entregó");
      assert.equal((await getTrip(t.id)).status, "delivered");
      const delivered = sentTo(w.restaurantConversation.phone).filter((m) => /entregad/i.test(plain(m.text)));
      assert.equal(delivered.length, 1, "un solo «entregado» al restaurante");
    });

    it("la central reasigna el pedido mientras el domiciliario toca: el toque tardío no hace nada", async () => {
      const w = await appWorld();
      const other = await createCourier({ status: "available" });
      const t = await knownTrip(w, { code: "A-131" });
      await db.update(schema.assignments).set({ courierId: other.id, courierName: other.name }).where(eq(schema.assignments.tripId, t.id));
      const result = await act(w.courier.id, { action: "picked", tripId: t.id });
      assert.equal(reason(result), "not_mine");
      assert.equal((await getAssignment(t.id)).pickedUpAt, null);
    });
  });

  describe("muchos domiciliarios usando la app a la vez", () => {
    /** Hace la ruta paso a paso, intentando cada vez algo fuera de turno que debe rechazarse. */
    async function drive(courierId: number, ids: number[], random: () => number, log: string[]) {
      const rejected: string[] = [];
      for (let guard = 0; guard < 40; guard++) {
        const home = await courierAppHome(courierId);
        if (!home) throw new Error("sin home");
        const first = home.steps[0];
        if (!first) break;
        // Un toque fuera de turno sobre otro pedido de su ruta.
        const others = home.trips.filter((t) => t.id !== first.tripId && t.kind === "delivery");
        if (others.length) {
          const wrong = others[Math.floor(random() * others.length)];
          const action = wrong.phase === "carrying" ? "delivered" : random() < 0.5 ? "picked" : "going";
          const before = await getAssignment(wrong.id);
          const result = await act(courierId, { action, tripId: wrong.id });
          if (result.ok) log.push(`SE DEJÓ ${action} fuera de turno en ${wrong.code}`);
          else rejected.push(result.reason);
          const after = await getAssignment(wrong.id);
          if (JSON.stringify(before) !== JSON.stringify(after)) log.push(`SE TOCÓ ${wrong.code} fuera de turno`);
        }
        // Lo que toca.
        if (first.kind === "R") {
          if (random() < 0.5) assert.equal(reason(await act(courierId, { action: "going", tripId: first.tripId! })), "ok");
          const result = await act(courierId, { action: "picked", tripId: first.tripId! });
          if (!result.ok) log.push(`NO DEJÓ RECOGER ${first.text}: ${result.message}`);
        } else if (first.kind === "C") {
          const result = await act(courierId, { action: random() < 0.2 ? "gate" : "delivered", tripId: first.tripId! });
          if (!result.ok) log.push(`NO DEJÓ ENTREGAR ${first.text}: ${result.message}`);
        } else break;
      }
      return rejected;
    }

    for (const [couriers, perCourier] of [[12, 2], [30, 3]] as const) {
      it(`${couriers} domiciliarios con ${perCourier} pedidos cada uno, a la vez: cada quien sigue su ruta y nadie toca lo de otro`, async () => {
        const random = prng(couriers * 100 + perCourier);
        const fleet: { w: World; ids: number[]; plan: Stop[] }[] = [];
        for (let i = 0; i < couriers; i++) {
          const w = await appWorld();
          const ids: number[] = [];
          for (let k = 0; k < perCourier; k++) ids.push((await knownTrip(w)).id);
          const plan = randomPlan(ids, random);
          await setPlan(w.courier.id, plan);
          fleet.push({ w, ids, plan });
        }

        const logs: string[] = [];
        const rejected = await Promise.all(fleet.map((f, i) => drive(f.w.courier.id, f.ids, prng(i + 7), logs)));
        assert.deepEqual(logs, [], logs.join("\n"));
        assert.ok(rejected.flat().length >= couriers, "cada uno intentó salirse de la ruta al menos una vez y se lo negaron");
        assert.ok(rejected.flat().every((r) => r === "out_of_turn"), [...new Set(rejected.flat())].join(","));

        for (const f of fleet) {
          // Todo entregado, a su nombre, y la moto libre.
          for (const id of f.ids) {
            const [row] = await db.select().from(schema.assignments).where(eq(schema.assignments.tripId, id));
            assert.equal(row.courierId, f.w.courier.id);
            assert.ok(row.deliveredAt, `entregado ${id}`);
            assert.equal((await getTrip(id)).status, "delivered");
          }
          assert.equal((await getCourier(f.w.courier.id)).status, "available");
          // Las horas respetan el orden de su ruta: lo que la ruta pone antes pasó antes.
          const times = new Map<string, number>();
          for (const id of f.ids) {
            const row = await getAssignment(id);
            times.set(`R:${id}`, row.pickedUpAt!.getTime());
            times.set(`C:${id}`, row.deliveredAt!.getTime());
          }
          const seq = f.plan.map((s) => times.get(`${s.tipo}:${s.pedido}`)!);
          assert.deepEqual(seq, [...seq].sort((a, b) => a - b), `las horas siguen el plan ${JSON.stringify(f.plan)}`);
        }
      });
    }

    it("el mismo restaurante con muchas motos: cada aviso va al pedido correcto", async () => {
      const shared = await world({ restaurantName: "Burger Compartido" });
      const couriers = await Promise.all(Array.from({ length: 10 }, () => createCourier({ status: "available" })));
      await Promise.all(couriers.map((c) => setCourierAppAccess({ courierId: c.id, password: "clave-de-prueba" })));
      await db.insert(schema.courierAppSessions).values(couriers.map((c) => ({ courierId: c.id, expiresAt: new Date(Date.now() + 86_400_000) })));
      const trips: { courierId: number; id: number; code: string }[] = [];
      for (const [i, c] of couriers.entries()) {
        const made = await assignedTrip(shared, { code: `B-${i + 1}` }, { courier: c });
        await setAssignment(made.trip.id, { notifiedAt: new Date() });
        trips.push({ courierId: c.id, id: made.trip.id, code: `B-${i + 1}` });
      }
      outbox.length = 0;
      await Promise.all(trips.map((t) => act(t.courierId, { action: "picked", tripId: t.id })));
      await Promise.all(trips.map((t) => act(t.courierId, { action: "delivered", tripId: t.id })));
      for (const t of trips) {
        assert.equal((await getTrip(t.id)).status, "delivered");
        const mine = sentTo(shared.restaurantConversation.phone).filter((m) => plain(m.text).includes(t.code));
        assert.ok(mine.length >= 1, `el restaurante se enteró de ${t.code}`);
      }
    });

    it("un domiciliario no puede mover el pedido de otro aunque conozca su id", async () => {
      const a = await appWorld();
      const b = await appWorld();
      const tb = await knownTrip(b, { code: "A-201" });
      for (const action of ["going", "picked", "delivered", "gate", "no_answer", "returned"] as const) {
        assert.equal(reason(await act(a.courier.id, { action, tripId: tb.id })), "not_mine", action);
      }
      assert.equal((await getAssignment(tb.id)).pickedUpAt, null);
      assert.equal((await getAssignment(tb.id)).seenAt, null);
    });
  });
});
