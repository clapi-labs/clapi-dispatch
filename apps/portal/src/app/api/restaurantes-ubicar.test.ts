import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { closeTestDatabase, integrationSkip } from "@dispatch/shared/db/test-db";

import { bot, installMocks, request, resetMocks, restoreMocks } from "@/test-support/portal-env";

/**
 * «Ubicar con Google» al agregar un restaurante (`/api/restaurants/ubicar`): con
 * la dirección escrita, el bot la ubica y el portal devuelve el punto para
 * mostrarlo en el mapa del formulario. No guarda nada. El bot (que tiene la
 * llave de Google) es de mentiras. Sin `TEST_DATABASE_URL` se salta.
 */

type Route = typeof import("./restaurants/ubicar/route");
let route: Route;

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  route = await import("./restaurants/ubicar/route");
});

beforeEach(() => {
  if (integrationSkip) return;
  resetMocks();
});

after(async () => {
  if (integrationSkip) return;
  restoreMocks();
  await closeTestDatabase();
});

const locate = (body: unknown) => route.POST(request("POST", "/api/restaurants/ubicar", { body }));
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
const INSIDE = { lat: 3.3727, lng: -76.5302 };

describe("«Ubicar con Google» (/api/restaurants/ubicar)", { skip: integrationSkip }, () => {
  it("con una dirección que Google encuentra devuelve el punto, el barrio y el lugar", async () => {
    bot.reply({ status: 200, body: { found: true, location: INSIDE, neighborhood: "Valle del Lili", place: "Cra. 98 #16-50, Cali" } });
    const res = await locate({ address: "Cra. 98 #16-50, Valle del Lili", name: "Monkeys" });
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { found: true, location: INSIDE, neighborhood: "Valle del Lili", place: "Cra. 98 #16-50, Cali" });
    assert.deepEqual(bot.calls.map((c) => [c.path, c.body]), [["/api/internal/geocode", { address: "Cra. 98 #16-50, Valle del Lili" }]], "la dirección sola alcanzó: no se gasta una segunda consulta");
  });

  it("si la dirección sola no la encuentra, prueba con el nombre delante", async () => {
    bot.reply((call) =>
      (call.body as { address: string }).address.startsWith("Monkeys")
        ? { status: 200, body: { found: true, location: INSIDE, neighborhood: null } }
        : { status: 200, body: { found: false, reason: "not_found" } },
    );
    const res = await locate({ address: "Cra. 98 #16-50", name: "Monkeys" });
    assert.equal(res.status, 200);
    assert.deepEqual((await json(res)).location, INSIDE);
    assert.deepEqual(bot.calls.map((c) => (c.body as { address: string }).address), ["Cra. 98 #16-50", "Monkeys, Cra. 98 #16-50"]);
  });

  it("sin nombre no hay segunda consulta; si no la encuentra: 404 y que marque el local en el mapa", async () => {
    bot.reply({ status: 200, body: { found: false, reason: "not_found" } });
    const res = await locate({ address: "Calle inventada" });
    assert.equal(res.status, 404);
    assert.match(String((await json(res)).error), /Marca el local en el mapa/);
    assert.equal(bot.calls.length, 1);
  });

  it("si Google la ubica fuera de Cali y Jamundí no se ofrece ese punto", async () => {
    bot.reply({ status: 200, body: { found: true, location: { lat: 6.2442, lng: -75.5812 } } });
    const res = await locate({ address: "Calle 10 # 5-20" });
    assert.equal(res.status, 404);
    assert.match(String((await json(res)).error), /fuera de Cali y Jamundí/);
  });

  it("si el mapa no responde o el bot no está: 502 con el motivo, sin romper el formulario", async () => {
    bot.reply({ status: 500, body: {} });
    assert.equal((await locate({ address: "Calle 10 # 5-20" })).status, 502);
    bot.reply("network");
    assert.equal((await locate({ address: "Calle 10 # 5-20" })).status, 502);
    bot.reply({ status: 401, body: {} });
    assert.equal((await locate({ address: "Calle 10 # 5-20" })).status, 502);
    delete process.env.BOT_URL;
    const noBot = await locate({ address: "Calle 10 # 5-20" });
    assert.equal(noBot.status, 502);
    assert.match(String((await json(noBot)).error), /BOT_URL o INTERNAL_SECRET/);
  });

  it("sin dirección o con un cuerpo que no es JSON: 400, y no consulta al bot", async () => {
    for (const body of [{}, { address: "   " }, { address: 42 }, null]) assert.equal((await locate(body)).status, 400, JSON.stringify(body));
    assert.equal((await route.POST(request("POST", "/api/restaurants/ubicar", { raw: "no es json" }))).status, 400);
    assert.equal(bot.calls.length, 0);
  });

  it("recorta lo que se le manda al mapa (una dirección enorme no se paga entera)", async () => {
    bot.reply({ status: 200, body: { found: true, location: INSIDE } });
    await locate({ address: "x".repeat(5_000) });
    assert.equal(((bot.calls[0].body as { address: string }).address).length, 200);
  });
});
