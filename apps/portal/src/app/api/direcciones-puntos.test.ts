import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { addressId, db, rememberAddress, schema } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { installMocks, request, resetMocks, restoreMocks } from "@/test-support/portal-env";

/**
 * Fijar el punto de una dirección desde «Direcciones» (`/api/direcciones/[id]`):
 * un punto a más de 1,5 km del que tenía no se guarda sin confirmar (un toque mal
 * puesto en el mapa del celular movió «Calle 48 # 94-80» 4 km y cobró $15.000 en
 * vez de $5.000, 13/12), y cada cambio queda anotado. Sin `TEST_DATABASE_URL` se salta.
 */

type Route = typeof import("./direcciones/[id]/route");
let route: Route;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  route = await import("./direcciones/[id]/route");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

after(async () => {
  if (integrationSkip) return;
  restoreMocks();
  await closeTestDatabase();
});

const KEY = { kind: "street" as const, key: "CL 48 # 94-80", municipality: "cali", text: "Calle 48 # 94-80" };
const HERE = { lat: 3.3743, lng: -76.5167 };
const north = (m: number) => ({ lat: HERE.lat + m / 111_320, lng: HERE.lng });

const decide = (id: number, body: unknown) => route.POST(request("POST", `/api/direcciones/${id}`, { body }), { params: Promise.resolve({ id: String(id) }) });
const rowOf = async (id: number) => (await db.select().from(schema.addresses).where(eq(schema.addresses.id, id)))[0];

describe("fijar el punto de una dirección (/api/direcciones/[id])", { skip: integrationSkip }, () => {
  it("un punto cerca del que tenía se guarda y queda anotado", async () => {
    const id = await rememberAddress(KEY, { location: HERE, source: "google" });
    const res = await decide(id, { action: "point", ...north(300) });
    assert.equal(res.status, 200);
    assert.equal((await rowOf(id)).source, "central");
    const changes = await db.select().from(schema.addressPointChanges);
    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0].oldLocation, HERE);
    assert.ok(changes[0].movedM! > 250 && changes[0].movedM! < 350);
  });

  it("a más de 1,5 km del que tenía no se guarda: pide confirmar, con la distancia", async () => {
    const id = await rememberAddress(KEY, { location: HERE, source: "central" });
    const res = await decide(id, { action: "point", ...north(4_200) });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: string; distanceM: number };
    assert.equal(body.error, "far");
    assert.ok(Math.abs(body.distanceM - 4_200) < 20, `${body.distanceM}`);
    assert.deepEqual((await rowOf(id)).location, HERE, "el punto no se movió");
    assert.equal((await db.select().from(schema.addressPointChanges)).length, 0);
  });

  it("confirmando, se guarda y queda anotado", async () => {
    const id = await rememberAddress(KEY, { location: HERE, source: "central" });
    const res = await decide(id, { action: "point", ...north(4_200), confirm: true });
    assert.equal(res.status, 200);
    assert.ok(Math.abs((await rowOf(id)).location!.lat - north(4_200).lat) < 1e-9);
    assert.equal((await db.select().from(schema.addressPointChanges)).length, 1);
  });

  it("sin punto vigente no hay con qué comparar: se guarda sin pedir confirmar", async () => {
    const id = await addressId(KEY);
    assert.equal((await decide(id, { action: "point", ...north(9_000) })).status, 200);
  });

  it("fuera del área de servicio sigue rechazándose", async () => {
    const id = await rememberAddress(KEY, { location: HERE, source: "google" });
    assert.equal((await decide(id, { action: "point", lat: 4.7, lng: -74.1 })).status, 400);
  });
});
