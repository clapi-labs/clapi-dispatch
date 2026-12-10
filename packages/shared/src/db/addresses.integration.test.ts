import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { addressId, expireGooglePoints, findAddress, rememberAddress, type DirectoryKey } from "./addresses";
import { db } from "./client";
import { addresses } from "./schema";
import { closeTestDatabase, integrationSkip, resetDatabase } from "./test-db";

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
