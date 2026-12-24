import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import {
  addressesForReview,
  addressId,
  addressLearning,
  mergeAddress,
  purgeOldAddressLookups,
  recordAddressLookup,
  resolvedAddress,
  searchAddresses,
  addressReviewCount,
  expireGooglePoints,
  findAddress,
  flagContradictedAddresses,
  gridReferences,
  learnFromDelivery,
  markForReview,
  pointMoveMeters,
  rememberAddress,
  resolveAddressReview,
  type DirectoryKey,
} from "./addresses";
import { db } from "./client";
import { addresses, addressLookups, addressObservations, addressPointChanges, trips } from "./schema";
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
async function deliveredTo(
  id: number,
  stop: { lat: number; lng: number },
  { stayed = 2 * MIN, endedAgo = MIN, simulated = false, tripLocation = A as { lat: number; lng: number } | null, pickup = null as { lat: number; lng: number } | null } = {},
) {
  const courier = await createCourier({ simulated });
  const trip = await createTrip({ addressId: id, deliveryLocation: tripLocation, pickupLocation: pickup, status: "delivered" });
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

  it("a más de 1 km del punto y lejos del restaurante: sigue sin cambiarlo, pero va a la central como «lejos» (Calle 48 # 94-80, 23/12)", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "central" }, NOW);
    const stop = north(A, 4_200);
    const lesson = await learnFromDelivery((await deliveredTo(id, stop, { pickup: north(stop, 380) })).id, NOW);
    assert.equal(lesson?.outcome, "ignored");
    const [row] = await db.select().from(addresses);
    assert.deepEqual(row.location, A, "lo que marcó la central no se mueve");
    assert.equal(row.review, "far");
    assert.equal(await addressReviewCount(), 1);
  });

  it("la parada lejos del punto pero en el restaurante (donde recogió) no prueba nada: no va a la central", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    const stop = north(A, 2_000);
    await learnFromDelivery((await deliveredTo(id, stop, { pickup: north(stop, 60) })).id, NOW);
    const [row] = await db.select().from(addresses);
    assert.equal(row.review, null);
    assert.equal((await db.select().from(addressObservations))[0].outcome, "ignored", "igual queda anotada");
  });

  it("entre 300 m y 1 km sigue ignorándose sin avisar", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    await learnFromDelivery((await deliveredTo(id, north(A, 900), { pickup: north(A, 3_000) })).id, NOW);
    assert.equal((await db.select().from(addresses))[0].review, null);
  });

  it("flagContradictedAddresses: pone en revisión lo que ya estaba contradicho, sin mover puntos, y no repite", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "central" }, NOW);
    const stop = north(A, 4_000);
    await learnFromDelivery((await deliveredTo(id, stop, { pickup: north(stop, 300) })).id, NOW);
    await db.update(addresses).set({ review: null, reviewSince: null });
    const other = await rememberAddress({ ...KEY, key: "KR 7 # 38-50", text: "Carrera 7 # 38-50" }, { location: A, source: "google" }, NOW);
    await learnFromDelivery((await deliveredTo(other, north(A, 2_000), { pickup: north(A, 2_020) })).id, NOW);
    const plan = await flagContradictedAddresses({ now: NOW });
    assert.deepEqual(plan.map((f) => [f.id, f.stops]), [[id, 1]], "la parada en el restaurante no cuenta");
    assert.equal((await db.select().from(addresses).where(eq(addresses.id, id)))[0].review, null, "sin aplicar no cambia nada");
    await flagContradictedAddresses({ apply: true, now: NOW });
    const [row] = await db.select().from(addresses).where(eq(addresses.id, id));
    assert.equal(row.review, "far");
    assert.deepEqual(row.location, A);
    assert.deepEqual(await flagContradictedAddresses({ now: NOW }), [], "ya en revisión: no se repite");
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

  it("cada punto que fija la central queda anotado: el anterior, a cuánto se movió y quién", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "google" }, NOW);
    await resolveAddressReview(id, { action: "point", location: B }, NOW, 7);
    const [change] = await db.select().from(addressPointChanges);
    assert.equal(change.addressId, id);
    assert.deepEqual(change.oldLocation, A);
    assert.equal(change.oldSource, "google");
    assert.deepEqual(change.newLocation, B);
    assert.ok(change.movedM! > 1_000);
    assert.equal(change.userId, 7);
    await resolveAddressReview(id, { action: "invalid" }, NOW);
    assert.equal((await db.select().from(addressPointChanges)).length, 1, "marcarla no válida no es mover un punto");
  });

  it("pointMoveMeters: a cuánto queda un punto nuevo del vigente; sin punto vigente, nada", async () => {
    const id = await rememberAddress(KEY, { location: A, source: "central" }, NOW);
    const moved = await pointMoveMeters(id, north(A, 4_000), NOW);
    assert.ok(Math.abs(moved! - 4_000) < 10, `${moved}`);
    const noPoint = await addressId({ ...KEY, key: "KR 9 # 9-9", text: "Carrera 9 # 9-9" });
    assert.equal(await pointMoveMeters(noPoint, A, NOW), null);
    assert.equal(await pointMoveMeters(99_999, A, NOW), null);
  });

  it("gridReferences: solo las de calle y carrera que confirmaron las entregas", async () => {
    await rememberAddress(KEY, { location: A, source: "delivery" }, NOW);
    await rememberAddress({ ...KEY, key: "KR 6 # 38-50", text: "Carrera 6 # 38-50" }, { location: B, source: "google" }, NOW);
    await rememberAddress({ kind: "name", key: "unidad sol", municipality: "cali", text: "Unidad Sol" }, { location: B, source: "delivery" }, NOW);
    assert.deepEqual(await gridReferences(), [{ key: KEY.key, location: A }]);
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

const NAME: DirectoryKey = { kind: "name", key: "reserva campestre", municipality: "cali", text: "Unidad Reserva Campestre" };
const NAME_PANCE: DirectoryKey = { kind: "name", key: "reserva campestre pance", municipality: "cali", text: "Reserva Campestre Pance" };

describe("alias: la misma dirección escrita de otra forma (Postgres)", { skip: integrationSkip }, () => {
  it("unirla deja la otra como alias: usa su punto, y sus pedidos y paradas pasan a la otra", async () => {
    const target = await rememberAddress(NAME, { location: A, source: "central" }, NOW);
    const alias = await addressId(NAME_PANCE);
    await markForReview(alias, "not_found", NOW);
    const trip = await createTrip({ addressId: alias });
    await db.insert(addressObservations).values({ addressId: alias, location: B, outcome: "review" });

    assert.equal(await mergeAddress(alias, target, NOW), true);
    assert.equal((await findAddress(NAME_PANCE, NOW))?.id, target, "escrita como el alias, sale con el punto de la otra");
    assert.deepEqual((await findAddress(NAME_PANCE, NOW))?.location, A);
    assert.equal(await addressId(NAME_PANCE), target, "los pedidos nuevos quedan con la otra");
    const [movedTrip] = await db.select().from(trips).where(eq(trips.id, trip.id));
    assert.equal(movedTrip.addressId, target);
    assert.equal((await db.select().from(addressObservations))[0].addressId, target);
    assert.equal(await addressReviewCount(), 0, "sale de la revisión");
  });

  it("lo que ubica Google escrito como el alias va a la otra, sin pisar un punto que manda más", async () => {
    const target = await addressId(NAME);
    const alias = await addressId(NAME_PANCE);
    await mergeAddress(alias, target, NOW);
    assert.equal(await rememberAddress(NAME_PANCE, { location: B, source: "google" }, NOW), target);
    assert.deepEqual((await resolvedAddress(NAME))?.location, B);
    await rememberAddress(NAME, { location: A, source: "central" }, NOW);
    await rememberAddress(NAME_PANCE, { location: B, source: "google" }, NOW);
    assert.deepEqual((await resolvedAddress(NAME))?.location, A);
  });

  it("no hay cadenas: unir a un alias es unir a su dirección, y los alias de la que se une se mueven", async () => {
    const a = await addressId(KEY);
    const b = await addressId(NAME);
    const c = await addressId(NAME_PANCE);
    await mergeAddress(c, b, NOW);
    await mergeAddress(b, a, NOW);
    const rows = await db.select().from(addresses);
    assert.equal(rows.find((r) => r.id === c)?.aliasOf, a);
    assert.equal(rows.find((r) => r.id === b)?.aliasOf, a);
    assert.equal(await mergeAddress(a, c, NOW), false, "una dirección no se une a sí misma");
  });

  it("las parecidas se encuentran por su clave, sin tildes ni «unidad»; no salen la misma, los alias ni las no válidas", async () => {
    const target = await rememberAddress(NAME, { location: A, source: "google" }, NOW);
    const self = await addressId(NAME_PANCE);
    const other = await addressId({ kind: "name", key: "bosques lili", municipality: "cali", text: "Bosques del Lili" });
    const found = await searchAddresses("Unidad Reserva Campestre Pance", { excludeId: self, now: NOW });
    assert.deepEqual(found.map((m) => m.id), [target]);
    assert.ok(found[0].similarity > 0.3);
    assert.deepEqual((await searchAddresses("Urbanización Résérva Campestre", { now: NOW })).map((m) => m.id)[0], target);
    assert.ok(!(await searchAddresses("reserva campestre", { now: NOW })).some((m) => m.id === other));
    await resolveAddressReview(target, { action: "invalid" }, NOW);
    assert.deepEqual(await searchAddresses("reserva campestre", { excludeId: self, now: NOW }), []);
  });
});

describe("cómo va aprendiendo (Postgres)", { skip: integrationSkip }, () => {
  it("por semana: de dónde salió cada punto y cuántas confirmaron las entregas", async () => {
    const lastWeek = new Date(NOW.getTime() - 7 * DAY);
    for (const outcome of ["directory", "directory", "google", "places", "not_found"] as const) await recordAddressLookup(outcome, null, NOW);
    await recordAddressLookup("google", null, lastWeek);
    const id = await rememberAddress(KEY, { location: A, source: "delivery" }, NOW);
    await db.insert(addressObservations).values([
      { addressId: id, location: A, outcome: "confirmed", at: NOW },
      { addressId: id, location: B, outcome: "review", at: NOW },
    ]);

    const learning = await addressLearning(8, NOW);
    assert.equal(learning.weeks.length, 2);
    const [thisWeek, before] = learning.weeks;
    assert.deepEqual(
      { ...thisWeek, week: undefined },
      { week: undefined, lookups: 5, directory: 2, google: 1, places: 1, central: 1, failed: 0, confirmed: 1, mismatched: 1 },
    );
    assert.equal(before.lookups, 1);
    assert.ok(thisWeek.week > before.week);
    assert.equal(learning.confirmedAddresses, 1);
    assert.equal(learning.knownAddresses, 1);
  });

  it("las consultas de más de 180 días se borran", async () => {
    await recordAddressLookup("google", null, new Date(NOW.getTime() - 181 * DAY));
    await recordAddressLookup("google", null, NOW);
    assert.equal(await purgeOldAddressLookups(NOW), 1);
    assert.equal((await db.select().from(addressLookups)).length, 1);
  });
});
