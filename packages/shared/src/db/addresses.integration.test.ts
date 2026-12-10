import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import {
  addressesForReview,
  addressId,
  addressReviewCount,
  expireGooglePoints,
  findAddress,
  learnFromDelivery,
  markForReview,
  rememberAddress,
  resolveAddressReview,
  type DirectoryKey,
} from "./addresses";
import { db } from "./client";
import { addresses, addressObservations } from "./schema";
import { closeTestDatabase, createAssignment, createCourier, createTrip, integrationSkip, resetDatabase } from "./test-db";

/** El directorio de direcciones contra Postgres de verdad. */

const DAY = 86_400_000;
const NOW = new Date("2026-12-10T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

const KEY: DirectoryKey = { kind: "street", key: "KR 5 # 38-50", municipality: "cali", text: "Carrera 5 # 38-50" };
const A = { lat: 3.45, lng: -76.53 };
const B = { lat: 3.46, lng: -76.54 };

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
});

after(async () => {
  if (!integrationSkip) await closeTestDatabase();
});

describe("directorio de direcciones (Postgres)", { skip: integrationSkip }, () => {
  it("lo guardado se encuentra por su clave y cuenta el uso", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google", neighborhood: "San Fernando", unit: true }, NOW);
    const row = await findAddress(KEY, NOW);
    assert.equal(row?.id, id);
    assert.deepEqual(row?.location, A);
    assert.equal(row?.neighborhood, "San Fernando");
    assert.equal(row?.unit, true);
    const [after] = await db.select().from(addresses);
    assert.equal(after.uses, 1);
    assert.equal(await findAddress({ ...KEY, municipality: "jamundi" }, NOW), null, "la misma clave en otro municipio es otra dirección");
  });

  it("un punto no pisa a otro que manda más: Google no cambia un pin, la central sí", async () => {
    await rememberAddress(KEY, { location: A, source: "pin" }, NOW);
    await rememberAddress(KEY, { location: B, source: "google" }, NOW);
    assert.deepEqual((await findAddress(KEY, NOW))?.location, A, "Google no cambia el pin");
    await rememberAddress(KEY, { location: B, source: "central" }, NOW);
    const row = await findAddress(KEY, NOW);
    assert.deepEqual(row?.location, B);
    assert.equal(row?.source, "central");
    await rememberAddress(KEY, { location: A, source: "pin" }, NOW);
    assert.deepEqual((await findAddress(KEY, NOW))?.location, B, "un pin no cambia lo que marcó la central");
    assert.equal((await db.select().from(addresses)).length, 1);
  });

  it("el punto de Google vale 30 días; luego se borra la coordenada y la fila queda", async () => {
    await rememberAddress(KEY, { location: A, source: "google", place: "Edificio", neighborhood: "Centro" }, daysAgo(29));
    assert.ok(await findAddress(KEY, NOW), "29 días: vale");
    assert.equal(await findAddress(KEY, new Date(NOW.getTime() + 2 * DAY)), null, "31 días: ya no se usa");

    assert.equal(await expireGooglePoints(NOW), 0);
    assert.equal(await expireGooglePoints(new Date(NOW.getTime() + 2 * DAY)), 1);
    const [row] = await db.select().from(addresses);
    assert.equal(row.location, null);
    assert.equal(row.place, null);
    assert.equal(row.neighborhood, null);
    assert.equal(row.source, null);
    assert.equal(row.text, "Carrera 5 # 38-50", "la dirección queda");
    assert.ok(row.uses >= 1, "y su historia");
  });

  it("los puntos nuestros (pin, central, entrega) no vencen", async () => {
    await rememberAddress(KEY, { location: A, source: "pin" }, daysAgo(400));
    assert.equal(await expireGooglePoints(NOW), 0);
    assert.deepEqual((await findAddress(KEY, NOW))?.location, A);
  });

  it("addressId crea la fila sin punto una sola vez", async () => {
    const one = await addressId(KEY);
    const two = await addressId(KEY);
    assert.equal(one, two);
    assert.equal(await findAddress(KEY, NOW), null, "sin punto no sirve para ubicar");
    assert.equal(await rememberAddress(KEY, { location: A, source: "google" }, NOW), one);
  });
});

const north = (p: { lat: number; lng: number }, m: number) => ({ lat: p.lat + m / 111_320, lng: p.lng });
const MIN = 60_000;

/** Un viaje a esa dirección, con la parada del domiciliario: quieto `stayed` ms, hasta `endedAgo` ms antes de NOW. */
async function deliveredTo(id: number, stop: { lat: number; lng: number }, { stayed = 2 * MIN, endedAgo = MIN, simulated = false, tripLocation = A as { lat: number; lng: number } | null } = {}) {
  const courier = await createCourier({ simulated });
  const trip = await createTrip({ addressId: id, deliveryLocation: tripLocation, status: "delivered" });
  const last = new Date(NOW.getTime() - endedAgo);
  await createAssignment({ tripId: trip.id, courierId: courier.id, deliveryStop: stop, deliveryStopSince: new Date(last.getTime() - stayed), deliveryStopLast: last });
  return trip;
}

describe("las entregas confirman el punto (Postgres)", { skip: integrationSkip }, () => {
  it("a 50 m o menos lo confirma: el punto pasa a ser el de las entregas, la mediana, y no vence", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google", neighborhood: "Centro" }, NOW);
    const t1 = await deliveredTo(id, north(A, 20));
    const lesson = await learnFromDelivery(t1.id, NOW);
    assert.equal(lesson?.outcome, "confirmed");
    assert.ok(Math.abs(lesson!.distanceM! - 20) < 0.5, `${lesson?.distanceM}`);
    let [row] = await db.select().from(addresses);
    assert.equal(row.source, "delivery");
    assert.ok(Math.abs(row.location!.lat - north(A, 20).lat) < 1e-9);
    assert.equal(row.neighborhood, "Centro", "lo que ya se sabía queda");

    await learnFromDelivery((await deliveredTo(id, north(A, 30))).id, NOW);
    await learnFromDelivery((await deliveredTo(id, north(A, 40))).id, NOW);
    [row] = await db.select().from(addresses);
    assert.ok(Math.abs(row.location!.lat - north(A, 30).lat) < 1e-9, "la mediana de 20, 30 y 40 m es 30 m");
    assert.equal(await expireGooglePoints(new Date(NOW.getTime() + 400 * 24 * 60 * MIN)), 0, "ya no es de Google: no vence");
    assert.equal(row.review, null);
  });

  it("entre 50 y 300 m no lo cambia: va a la central como «no coincide»", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    const lesson = await learnFromDelivery((await deliveredTo(id, north(A, 150))).id, NOW);
    assert.equal(lesson?.outcome, "review");
    const [row] = await db.select().from(addresses);
    assert.deepEqual(row.location, A);
    assert.equal(row.review, "mismatch");
    assert.equal(await addressReviewCount(), 1);
  });

  it("a más de 300 m no se usa", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    assert.equal((await learnFromDelivery((await deliveredTo(id, north(A, 800))).id, NOW))?.outcome, "ignored");
    const [row] = await db.select().from(addresses);
    assert.deepEqual(row.location, A);
    assert.equal(row.review, null);
  });

  it("una parada corta (un semáforo) o de hace rato no cuenta", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    assert.equal(await learnFromDelivery((await deliveredTo(id, A, { stayed: 30_000 })).id, NOW), null, "30 s quieto");
    assert.equal(await learnFromDelivery((await deliveredTo(id, A, { endedAgo: 20 * MIN })).id, NOW), null, "marcó entregado 20 min después");
    assert.equal((await db.select().from(addressObservations)).length, 0);
  });

  it("lo que marcó la central no se mueve con las entregas", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "central" }, NOW);
    assert.equal((await learnFromDelivery((await deliveredTo(id, north(A, 30))).id, NOW))?.outcome, "confirmed");
    const [row] = await db.select().from(addresses);
    assert.deepEqual(row.location, A);
    assert.equal(row.source, "central");
  });

  it("sin punto (la central dio solo el precio): la parada queda como propuesta para la central", async () => {
    const id = await addressId(KEY);
    const lesson = await learnFromDelivery((await deliveredTo(id, B, { tripLocation: null })).id, NOW);
    assert.deepEqual(lesson, { outcome: "review", distanceM: null });
    const [review] = await addressesForReview(NOW);
    assert.equal(review.review, "no_point");
    assert.equal(review.stops.length, 1);
    assert.deepEqual(review.stops[0].location, B);
    assert.equal(review.trips.length, 1);
  });

  it("las motos simuladas no enseñan nada", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    assert.equal(await learnFromDelivery((await deliveredTo(id, north(A, 20), { simulated: true })).id, NOW), null);
  });
});

describe("la central revisa (Postgres)", { skip: integrationSkip }, () => {
  it("elegir el punto lo deja de la central y sale de la revisión", async () => {
    const id = await addressId(KEY);
    await markForReview(id, "not_found", NOW);
    assert.equal(await addressReviewCount(), 1);
    assert.equal(await resolveAddressReview(id, { action: "point", location: B }, NOW), true);
    assert.equal(await addressReviewCount(), 0);
    const row = await findAddress(KEY, NOW);
    assert.deepEqual(row?.location, B);
    assert.equal(row?.source, "central");
    await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    assert.deepEqual((await findAddress(KEY, NOW))?.location, B, "Google ya no la cambia");
  });

  it("marcarla no válida la saca de la revisión, no se usa para ubicar y no vuelve a entrar", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    await markForReview(id, "guessed", NOW);
    await resolveAddressReview(id, { action: "invalid" }, NOW);
    assert.equal(await findAddress(KEY, NOW), null);
    await markForReview(id, "not_found", NOW);
    assert.equal(await addressReviewCount(), 0);
    const [row] = await db.select().from(addresses).where(eq(addresses.id, id));
    assert.ok(row.invalidAt);
  });

  it("una dirección ya en revisión conserva su motivo y su fecha", async () => {
    const id = await addressId(KEY);
    await markForReview(id, "not_found", NOW);
    await markForReview(id, "mismatch", new Date(NOW.getTime() + MIN));
    const [row] = await db.select().from(addresses);
    assert.equal(row.review, "not_found");
    assert.equal(row.reviewSince?.getTime(), NOW.getTime());
  });
});
