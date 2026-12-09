import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { db, schema, usageDay, type PriceView, type UsageReport } from "@dispatch/shared/db";
import { closeTestDatabase, createConversation, createCourier, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, createRestaurant, createTrip, installMocks, params, request, resetMocks, restoreMocks, signedIn } from "@/test-support/portal-env";

/** El reporte de costos (#154): quién lo ve, los precios, la descarga y las
 *  señales que anota el portal. Los cálculos: `usage-report.integration.test.ts`. */

const ADMIN = "jefe@clapi.test";
const today = usageDay(new Date());
const range = `desde=${today}&hasta=${today}`;

describe("costos (#154)", { skip: integrationSkip }, () => {
  let report: typeof import("./route");
  let prices: typeof import("./precios/route");
  let csv: typeof import("./csv/route");
  let assign: typeof import("../trips/[id]/assign/route");
  let queries: typeof import("@/db/queries/conversations");
  const originalAdmins = process.env.PORTAL_ADMIN_EMAILS;

  before(async () => {
    await installMocks();
    report = await import("./route");
    prices = await import("./precios/route");
    csv = await import("./csv/route");
    assign = await import("../trips/[id]/assign/route");
    queries = await import("@/db/queries/conversations");
  });
  after(async () => {
    restoreMocks();
    if (originalAdmins === undefined) delete process.env.PORTAL_ADMIN_EMAILS;
    else process.env.PORTAL_ADMIN_EMAILS = originalAdmins;
    await closeTestDatabase();
  });
  beforeEach(async () => {
    await resetDatabase();
    resetMocks();
    process.env.PORTAL_ADMIN_EMAILS = ADMIN;
  });

  const everyRoute = () => [
    report.GET(request("GET", `/api/costos?${range}`)),
    prices.GET(),
    prices.POST(request("POST", "/api/costos/precios", { body: { key: "wa:service", value: 1 } })),
    csv.GET(request("GET", `/api/costos/csv?tabla=servicios&${range}`)),
  ];

  it("sin sesión o sin ser Admin, nada se ve ni se cambia", async () => {
    for (const response of await Promise.all(everyRoute())) assert.equal(response.status, 403);
    await signedIn();
    for (const response of await Promise.all(everyRoute())) assert.equal(response.status, 403);
    assert.equal((await db.select().from(schema.usagePrices)).length, 0);
  });

  it("sin PORTAL_ADMIN_EMAILS no lo ve nadie", async () => {
    delete process.env.PORTAL_ADMIN_EMAILS;
    await signedIn({ email: ADMIN });
    for (const response of await Promise.all(everyRoute())) assert.equal(response.status, 403);
  });

  it("el Admin ve el reporte; un rango inválido es un 400", async () => {
    await signedIn({ email: ADMIN });
    const response = await report.GET(request("GET", `/api/costos?${range}`));
    assert.equal(response.status, 200);
    const body = (await response.json()) as UsageReport;
    assert.equal(body.services.created, 0);
    assert.equal(body.since, null);
    for (const bad of ["", "desde=2026-02-30&hasta=2026-03-01", "desde=2026-03-02&hasta=2026-03-01", "desde=2020-01-01&hasta=2026-01-01"]) {
      assert.equal((await report.GET(request("GET", `/api/costos?${bad}`))).status, 400, bad);
      assert.equal((await csv.GET(request("GET", `/api/costos/csv?tabla=dias&${bad}`))).status, 400, bad);
    }
  });

  it("guardar un precio agrega una versión con quién lo hizo, y valida lo que llega", async () => {
    const { user } = await signedIn({ email: ADMIN });
    const post = (body: unknown) => prices.POST(request("POST", "/api/costos/precios", { body }));
    assert.equal((await post({ key: "wa:service", value: 0.01 })).status, 201);
    const response = await post({ key: "wa:service", value: 0.02 });
    const list = ((await response.json()) as { prices: PriceView[] }).prices;
    assert.equal(list.find((p) => p.key === "wa:service")?.value, 0.02);
    const rows = await db.select().from(schema.usagePrices);
    assert.deepEqual(rows.map((r) => [r.value, r.userId]), [
      [0.01, user.id],
      [0.02, user.id],
    ]);
    for (const bad of [null, [], {}, { key: "inventado", value: 1 }, { key: "wa:service", value: "1" }, { key: "wa:service", value: -1 }]) {
      assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
    }
  });

  it("se descargan las cuatro tablas, sin datos del cliente final ni fórmulas", async () => {
    await signedIn({ email: ADMIN });
    const restaurant = await createRestaurant({ name: "=Restaurante; Uno" });
    await createTrip({ restaurantId: restaurant.id, code: "A-15", customerName: "Cliente Privado", customerPhone: "3009998877", deliveryAddress: "Calle Privada 1", notes: "Nota privada" });
    for (const table of ["servicios", "dias", "horas", "restaurantes"]) {
      const response = await csv.GET(request("GET", `/api/costos/csv?tabla=${table}&${range}`));
      assert.equal(response.status, 200, table);
      assert.match(response.headers.get("content-disposition") ?? "", new RegExp(`costos-${table}-`));
      const text = await response.text();
      const lines = text.trim().split("\r\n");
      assert.equal(lines.length, table === "horas" ? 25 : 2, table);
      assert.doesNotMatch(text, /Privad|3009998877/, table);
      if (table === "servicios" || table === "restaurantes") assert.ok(text.includes("\"'=Restaurante; Uno\""), table);
    }
    for (const bad of ["", "otra", "constructor"]) assert.equal((await csv.GET(request("GET", `/api/costos/csv?tabla=${bad}&${range}`))).status, 400, bad);
  });

  it("asignar a mano, reasignar e intervenir quedan en el servicio", async () => {
    await signedIn();
    const [first, second] = [await createCourier(), await createCourier()];
    const conversation = await createConversation();
    const trip = await createTrip({ conversationId: conversation.id });
    const press = (courierId: number) => assign.POST(request("POST", `/api/trips/${trip.id}/assign`, { body: { courierId } }), params({ id: trip.id }));
    assert.equal((await press(first.id)).status, 200);
    assert.equal((await press(second.id)).status, 200);
    // Es el único pedido abierto de ese chat.
    await queries.takeOver(conversation.id);

    const events = await db.select().from(schema.usageEvents).orderBy(schema.usageEvents.id);
    assert.deepEqual(events.map((e) => e.signal), ["manual_assign", "reassigned", "takeover"]);
    const allocations = await db.select().from(schema.usageAllocations);
    assert.deepEqual(allocations.map((a) => a.tripId), [trip.id, trip.id, trip.id]);
  });

  it("con varios pedidos abiertos no se adivina de cuál es la intervención", async () => {
    const courier = await createCourier();
    const conversation = await createConversation();
    await createTrip({ conversationId: conversation.id });
    await assignedTrip(courier.id, { conversationId: conversation.id });
    await queries.takeOver(conversation.id);
    assert.equal((await db.select().from(schema.usageEvents)).length, 1);
    assert.equal((await db.select().from(schema.usageAllocations)).length, 0);
  });
});
