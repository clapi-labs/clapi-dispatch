import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { browser, createUser, installMocks, openSession, request, resetMocks, restoreMocks } from "@/test-support/portal-env";

/** «Tiempos» (#163) es solo para los desarrolladores: las cuentas de `PORTAL_ADMIN_EMAILS`. */
type Route = typeof import("./route");
let route: Route;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  route = await import("./route");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
  delete process.env.PORTAL_ADMIN_EMAILS;
});

describe("GET /api/tiempos (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    delete process.env.PORTAL_ADMIN_EMAILS;
    await closeTestDatabase();
  });

  const get = (dia = "2026-12-07") => route.GET(request("GET", `/api/tiempos?dia=${dia}`));

  it("el usuario dev la ve; Admin (la central) recibe 403", async () => {
    process.env.PORTAL_ADMIN_EMAILS = "dev";
    const dev = await createUser({ email: "dev" });
    const william = await createUser({ email: "admin" });

    browser.cookie = (await openSession(dev.id)).token;
    const res = await get();
    assert.equal(res.status, 200);
    assert.equal((await res.json()).dia, "2026-12-07");

    browser.cookie = (await openSession(william.id)).token;
    assert.equal((await get()).status, 403);
  });

  it("sin PORTAL_ADMIN_EMAILS no la ve nadie", async () => {
    const dev = await createUser({ email: "dev" });
    browser.cookie = (await openSession(dev.id)).token;
    assert.equal((await get()).status, 403);
  });

  it("una fecha inválida da 400", async () => {
    process.env.PORTAL_ADMIN_EMAILS = "dev";
    const dev = await createUser({ email: "dev" });
    browser.cookie = (await openSession(dev.id)).token;
    assert.equal((await get("ayer")).status, 400);
  });
});
