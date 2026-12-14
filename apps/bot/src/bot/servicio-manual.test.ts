import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { assignTripTo } from "@dispatch/shared/db";
import { closeTestDatabase, createTrip, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import {
  getAssignment,
  getTrip,
  installMocks,
  liveCourier,
  pendingTrip,
  plain,
  resetMocks,
  restoreMocks,
  sentTo,
  world,
  type World,
} from "@/test-support/bot-env";

/**
 * Lo que hace el bot cuando la central crea un servicio a mano desde el chat
 * (docs/INTERVENCION-MANUAL.md, «Crear un servicio a mano»): despacha el viaje
 * y le confirma al restaurante, igual que al confirmar un pedido por el chat.
 * WhatsApp y el engine son de mentiras; la base es la de verdad. Sin
 * `TEST_DATABASE_URL` se salta.
 */

type Notify = typeof import("./notify");
let notify: Notify;
let savedUrl: string | undefined;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  savedUrl = process.env.ENGINE_URL;
  process.env.ENGINE_URL = "http://engine.test:3003/";
  notify = await import("./notify");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
  process.env.ENGINE_URL = "http://engine.test:3003/";
  delete process.env.SIMULATOR_ENABLED;
});

const toRestaurant = (w: World) => sentTo(w.restaurantConversation.phone).map((m) => plain(m.text));
const toCourier = (w: World) => sentTo(w.courier.phone).map((m) => plain(m.text));

describe("servicio manual: el aviso del bot (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    if (savedUrl === undefined) delete process.env.ENGINE_URL;
    else process.env.ENGINE_URL = savedUrl;
    restoreMocks();
    await closeTestDatabase();
  });

  it("sin moto libre: le confirma al restaurante con su código y el valor, y el viaje sigue pendiente", async () => {
    const w = await world();
    const trip = await pendingTrip(w, { deliveryFee: 6_000 });
    await notify.notifyServiceCreated(trip.id);

    const [confirmation, ...rest] = toRestaurant(w);
    assert.equal(rest.length, 0, "un solo mensaje");
    assert.match(confirmation, /^Listo, servicio confirmado ✅/);
    assert.match(confirmation, new RegExp(`Pedido ${trip.code} · \\$ ?6\\.000`));
    // Sin moto todavía: el tiempo estimado de recogida; quién va llega después (`notifyAssigned`).
    assert.match(confirmation, /El domiciliario estará ahí en \d+ ?- ?\d+ minutos/);
    assert.equal((await getTrip(trip.id)).status, "pending");
    assert.equal(toCourier(w).length, 0);
  });

  it("con una moto libre: se asigna en el acto, le llega su ficha y al restaurante un solo mensaje que dice quién va", async () => {
    const w = await world({ courier: liveCourier() });
    const trip = await pendingTrip(w, { deliveryFee: 6_000 });
    await notify.notifyServiceCreated(trip.id);

    assert.equal((await getAssignment(trip.id)).courierId, w.courier.id);
    assert.ok(toCourier(w).length > 0, "la moto recibe su ficha");
    const toResto = toRestaurant(w);
    assert.equal(toResto.length, 1, "el restaurante no recibe la confirmación dos veces");
    assert.match(toResto[0], /servicio confirmado/);
    assert.match(toResto[0], /Va Pedro Gómez/);
  });

  it("si el tick ya lo asignó justo antes: la confirmación dice quién va y no se le repite la ficha a la moto", async () => {
    const w = await world({ courier: liveCourier() });
    const trip = await pendingTrip(w, { deliveryFee: 6_000 });
    // El tick llegó primero y asignó (la ficha de la moto es cosa suya).
    assert.ok(await assignTripTo(trip.id, w.courier.id));
    await notify.notifyServiceCreated(trip.id);

    const toResto = toRestaurant(w);
    assert.equal(toResto.length, 1);
    assert.match(toResto[0], /servicio confirmado/);
    assert.match(toResto[0], /Va Pedro Gómez/);
    assert.equal(toCourier(w).length, 0, "no se le manda otra ficha");
  });

  it("una entrega sin ubicar en el mapa: el restaurante recibe la nota de que el domiciliario va con la dirección escrita", async () => {
    const w = await world();
    const trip = await pendingTrip(w, { deliveryFee: 6_000, deliveryLocation: null });
    await notify.notifyServiceCreated(trip.id);
    assert.match(toRestaurant(w)[0], /no aparece en el mapa/);
  });

  it("un encargo no se confirma por aquí, y un viaje sin chat del restaurante no avisa a nadie", async () => {
    const w = await world();
    const errand = await pendingTrip(w, { kind: "errand" });
    await notify.notifyServiceCreated(errand.id);
    const loose = await createTrip({ conversationId: null, restaurantId: w.restaurant.id });
    await notify.notifyServiceCreated(loose.id);
    await notify.notifyServiceCreated(999_999);
    assert.equal(toRestaurant(w).length, 0);
    assert.equal(toCourier(w).length, 0);
  });
});
