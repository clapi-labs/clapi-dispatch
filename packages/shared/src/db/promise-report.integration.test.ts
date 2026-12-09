import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { closeTestDatabase, createAssignment, createCourier, createTrip, integrationSkip, resetDatabase } from "./test-db";
import { getPromiseReport } from "./promise-report";

/** Lo prometido contra lo real (#163), con los datos como quedan en la base. */
const T0 = Date.parse("2026-12-07T20:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);

describe("getPromiseReport (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  async function delivered(courierId: number, code: string, times: { promised?: number; estimated?: number; assigned: number; atPickup?: number; pickedUp: number; delivered: number }) {
    const trip = await createTrip({
      code,
      status: "delivered",
      createdAt: at(0),
      promisedPickupMin: times.promised ?? null,
      promisedPickupAt: times.promised != null ? at(times.promised) : null,
      estimatedPickupMin: times.estimated ?? null,
    });
    await createAssignment({
      tripId: trip.id,
      courierId,
      assignedAt: at(times.assigned),
      atPickupAt: times.atPickup != null ? at(times.atPickup) : null,
      pickedUpAt: at(times.pickedUp),
      deliveredAt: at(times.delivered),
    });
  }

  it("cumplimiento, diferencia con lo calculado, maleta y cuántos llevaba al recoger", async () => {
    const moto = await createCourier();
    // A: prometido 15, llegó en 12 (calculó 9). B: prometido 10, sin «Llegué»: cuenta «Recogí» en 13, tarde.
    await delivered(moto.id, "A-01", { promised: 15, estimated: 9, assigned: 1, atPickup: 12, pickedUp: 14, delivered: 30 });
    await delivered(moto.id, "A-02", { promised: 10, estimated: 8, assigned: 2, pickedUp: 13, delivered: 25 });
    // Otro día: no cuenta.
    await delivered(moto.id, "A-03", { promised: 10, assigned: 60 * 24 - 30, pickedUp: 60 * 24 - 20, delivered: 60 * 24 });

    const report = await getPromiseReport(at(-60), at(60 * 12));
    assert.equal(report.measured, 2);
    assert.deepEqual(report.byRange, [
      { minutes: 10, total: 1, onTime: 0 },
      { minutes: 15, total: 1, onTime: 1 },
    ]);
    assert.deepEqual(report.estimateDiff, { count: 2, avg: 4, avgAbs: 4 });
    assert.equal(report.bag.count, 2);
    // A en la maleta 16 min; al recogerlo (14) la moto llevaba A y B (B asignado en 2 y entregado en 25).
    assert.deepEqual(report.bag.longest[0], { code: "A-01", minutes: 16, load: 2 });
  });
});
