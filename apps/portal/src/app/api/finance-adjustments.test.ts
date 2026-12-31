import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { db, deliverTrip, saveFinanceConfig, schema, setTripDatafono } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, createCourier, getTrip, installMocks, params, request, resetMocks, restoreMocks, signedIn } from "@/test-support/portal-env";
import { bogotaDate, weekStart } from "@/lib/week";

/**
 * Ajustes en las cuentas (docs/INTERVENCION-MANUAL.md, «Ajustes en las
 * cuentas»): el recargo por datáfono al entregar, «Ajustar valor» de un viaje
 * y los ajustes por moto y semana en Finanzas. Las rutas se llaman tal cual,
 * contra la base de pruebas. Sin `TEST_DATABASE_URL` se salta.
 */

let config: typeof import("./settlement/config/route");
let adjustments: typeof import("./settlement/adjustments/route");
let adjustmentById: typeof import("./settlement/adjustments/[id]/route");
let charge: typeof import("./trips/[id]/charge/route");
let settlement: typeof import("./settlement/route");

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  config = await import("./settlement/config/route");
  adjustments = await import("./settlement/adjustments/route");
  adjustmentById = await import("./settlement/adjustments/[id]/route");
  charge = await import("./trips/[id]/charge/route");
  settlement = await import("./settlement/route");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

type Row = { courierId: number; courierName: string; earned: number; agencyShare: number; toPay?: number; adjustments?: { id: number; amount: number; reason: string }[] };
type Body = { total: number; surchargeTotal: number; agencyShare: number; adjustmentsTotal?: number; couriers: Row[] };
const today = async () => (await (await settlement.GET()).json()) as Body;
const week = async () => (await (await settlement.GET(new Request(`http://portal.test/api/settlement?semana=${weekStart(bogotaDate(Date.now()))}`))).json()) as Body;

/** Un pedido entregado de verdad (con `deliverTrip`); con `datafono` el domiciliario marcó el botón antes de entregar. */
async function deliveredWith(courierId: number, paymentMethod: "efectivo" | "datafono" | "transferencia", deliveryFee = 6_000) {
  const trip = await assignedTrip(courierId, { deliveryFee, paymentMethod });
  if (paymentMethod === "datafono") assert.notEqual(await setTripDatafono(trip.id, true), null);
  assert.ok(await deliverTrip(trip.id, { place: "customer" }));
  return getTrip(trip.id);
}

describe("ajustes en las cuentas (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  describe("recargo por datáfono", () => {
    it("por defecto $1.000, solo si el domiciliario marcó el datáfono, y suma a lo generado de la moto", async () => {
      const courier = await createCourier({ name: "Pedro", status: "available" });
      assert.equal((await deliveredWith(courier.id, "datafono")).datafonoSurcharge, 1_000);
      assert.equal((await deliveredWith(courier.id, "efectivo")).datafonoSurcharge, 0);
      // El restaurante dijo datáfono, pero nadie lo marcó: no es datáfono.
      const unmarked = await assignedTrip(courier.id, { deliveryFee: 0, paymentMethod: "datafono" });
      assert.ok(await deliverTrip(unmarked.id, { place: "customer" }));
      assert.equal((await getTrip(unmarked.id)).datafonoSurcharge, 0);
      const body = await today();
      assert.deepEqual([body.total, body.surchargeTotal], [13_000, 1_000]);
      assert.equal(body.couriers[0].earned, 13_000);
      assert.equal(body.couriers[0].agencyShare, 1_300);
    });

    it("la central lo cambia en Tarifas; aplica a lo que se marque desde ahí y 0 lo apaga", async () => {
      const courier = await createCourier({ status: "available" });
      const before = await deliveredWith(courier.id, "datafono");
      const put = (body: unknown) => config.PUT(request("PUT", "/api/settlement/config", { body }));
      assert.equal((await put({ datafonoSurcharge: 1_500 })).status, 200);
      assert.deepEqual(await (await config.GET()).json(), { datafonoSurcharge: 1_500 });
      assert.equal((await deliveredWith(courier.id, "datafono")).datafonoSurcharge, 1_500);
      assert.equal((await getTrip(before.id)).datafonoSurcharge, 1_000, "lo ya entregado no cambia");
      await saveFinanceConfig({ datafonoSurcharge: 0 });
      assert.equal((await deliveredWith(courier.id, "datafono")).datafonoSurcharge, 0);
      assert.equal((await put({ datafonoSurcharge: -1 })).status, 400);
      assert.equal((await put({ datafonoSurcharge: "mil" })).status, 400);
    });
  });

  describe("«Ajustar valor» de un viaje", () => {
    const adjust = (id: number, body: unknown) => charge.PATCH(request("PATCH", `/api/trips/${id}/charge`, { body }), params({ id }));

    it("cambia el domicilio y el recargo de uno entregado, deja el rastro con quién y por qué, y Finanzas toma el nuevo", async () => {
      const { user } = await signedIn({ name: "Laura" });
      const courier = await createCourier({ status: "available" });
      const trip = await deliveredWith(courier.id, "datafono");
      const res = await adjust(trip.id, { deliveryFee: 8_000, datafonoSurcharge: 1_000, reason: "El cliente pagó 8.000" });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { changed: 1 }, "el recargo no cambió: no se anota");
      assert.equal((await getTrip(trip.id)).deliveryFee, 8_000);
      const log = await db.select().from(schema.tripChargeAdjustments).where(eq(schema.tripChargeAdjustments.tripId, trip.id));
      assert.deepEqual(
        log.map((l) => [l.field, l.before, l.after, l.reason, l.userId]),
        [["domicilio", 6_000, 8_000, "El cliente pagó 8.000", user.id]],
      );
      assert.equal((await today()).total, 9_000);
    });

    it("de un cancelado solo se ajusta lo cobrado; sin motivo o con valores raros no", async () => {
      const courier = await createCourier({ status: "available" });
      const trip = await assignedTrip(courier.id, { deliveryFee: 6_000 });
      await db.update(schema.trips).set({ status: "cancelled", cancelFee: 6_000, cancelledAt: new Date() }).where(eq(schema.trips.id, trip.id));
      assert.equal((await adjust(trip.id, { deliveryFee: 3_000, reason: "x" })).status, 400);
      assert.equal((await adjust(trip.id, { cancelFee: 3_000 })).status, 400, "sin motivo");
      assert.equal((await adjust(trip.id, { cancelFee: -5, reason: "x" })).status, 400);
      assert.equal((await adjust(trip.id, { cancelFee: 3_000, reason: "Se cobró la mitad" })).status, 200);
      assert.equal((await getTrip(trip.id)).cancelFee, 3_000);
      assert.equal((await today()).total, 3_000);
      assert.equal((await adjust(99_999, { cancelFee: 1, reason: "x" })).status, 404);
    });
  });

  describe("ajustes por moto y semana en Finanzas", () => {
    const add = (body: unknown) => adjustments.POST(request("POST", "/api/settlement/adjustments", { body }));
    const semana = () => bogotaDate(Date.now());

    it("suman o restan a lo que la moto debe esa semana; una moto sin viajes sale igual; quitarlo lo deshace", async () => {
      const pedro = await createCourier({ name: "Pedro", status: "available" });
      const luis = await createCourier({ name: "Luis", status: "available" });
      await deliveredWith(pedro.id, "efectivo", 50_000);
      assert.equal((await add({ courierId: pedro.id, semana: semana(), amount: -2_000, reason: "Descuento por accidente" })).status, 201);
      assert.equal((await add({ courierId: luis.id, semana: semana(), amount: 3_000, reason: "Debía de la semana pasada" })).status, 201);

      const body = await week();
      const byName = Object.fromEntries(body.couriers.map((c) => [c.courierName, c]));
      assert.deepEqual([byName.Pedro.agencyShare, byName.Pedro.toPay], [5_000, 3_000]);
      assert.deepEqual([byName.Luis.earned, byName.Luis.toPay], [0, 3_000]);
      assert.equal(body.adjustmentsTotal, 1_000);
      // La vista de hoy no trae ajustes: son de la semana.
      assert.equal((await today()).couriers[0].adjustments, undefined);

      const id = byName.Pedro.adjustments![0].id;
      assert.equal((await adjustmentById.DELETE(request("DELETE", `/api/settlement/adjustments/${id}`), params({ id }))).status, 200);
      assert.equal((await week()).couriers.find((c) => c.courierName === "Pedro")?.toPay, 5_000);
      assert.equal((await adjustmentById.DELETE(request("DELETE", `/api/settlement/adjustments/${id}`), params({ id }))).status, 404);
    });

    it("sin motivo, en 0 o sin moto: 400", async () => {
      const courier = await createCourier({ status: "available" });
      assert.equal((await add({ courierId: courier.id, semana: semana(), amount: 1_000, reason: " " })).status, 400);
      assert.equal((await add({ courierId: courier.id, semana: semana(), amount: 0, reason: "x" })).status, 400);
      assert.equal((await add({ courierId: courier.id, semana: semana(), amount: 1.5, reason: "x" })).status, 400);
      assert.equal((await add({ semana: semana(), amount: 1_000, reason: "x" })).status, 400);
    });
  });
});
