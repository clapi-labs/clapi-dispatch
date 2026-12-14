import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { dayStart } from "../domain/week";
import { claimCourierDayReport, courierDayTotals, getCourierDayReportConfig, setCourierDayReportAuto } from "./courier-day-report";
import { closeTestDatabase, createAssignment, createCourier, createTrip, integrationSkip, resetDatabase } from "./test-db";

/** Lunes 14/12, 01:00 en Cali: media hora antes del corte, se manda la jornada del domingo 13. */
const AFTER_CLOSE = new Date(dayStart("2026-12-14").getTime() - 30 * 60_000);
const BEFORE_ONE = new Date(dayStart("2026-12-14").getTime() - 31 * 60_000);
const AFTERNOON = new Date(dayStart("2026-12-13").getTime() + 14 * 3600_000);

describe("reporte del día a los domiciliarios (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  it("al prenderlo no envía la jornada anterior; al cerrar la del día la envía una sola vez", async () => {
    assert.equal(await claimCourierDayReport(AFTER_CLOSE), null, "apagado no envía");
    await setCourierDayReportAuto(true, AFTERNOON);
    assert.equal(await claimCourierDayReport(AFTERNOON), null, "prenderlo a media tarde no manda la de ayer");
    assert.equal(await claimCourierDayReport(BEFORE_ONE), null, "a las 12:59 todavía no");
    assert.equal(await claimCourierDayReport(AFTER_CLOSE), "2026-12-13");
    assert.equal(await claimCourierDayReport(AFTER_CLOSE), null, "la misma jornada no sale dos veces");
    await setCourierDayReportAuto(false, AFTER_CLOSE);
    assert.equal((await getCourierDayReportConfig()).auto, false);
  });

  it("los totales por moto de la jornada: entregados con recargo y cancelados con cobro; sin simuladas", async () => {
    const moto = await createCourier({ name: "Jaison Puertas" });
    const sim = await createCourier({ name: "Simulada", simulated: true });
    const at = new Date(dayStart("2026-12-13").getTime() + 18 * 3600_000);
    const a = await createTrip({ status: "delivered", deliveryFee: 6_000, datafonoSurcharge: 1_000 });
    const b = await createTrip({ status: "cancelled", deliveryFee: 9_000, cancelFee: 5_000, cancelledAt: at });
    const c = await createTrip({ status: "delivered", deliveryFee: 7_000 });
    const old = await createTrip({ status: "delivered", deliveryFee: 8_000 });
    await createAssignment({ tripId: a.id, courierId: moto.id, deliveredAt: at });
    await createAssignment({ tripId: b.id, courierId: moto.id });
    await createAssignment({ tripId: c.id, courierId: sim.id, deliveredAt: at });
    await createAssignment({ tripId: old.id, courierId: moto.id, deliveredAt: new Date(dayStart("2026-12-13").getTime() - 60_000) });
    const totals = await courierDayTotals("2026-12-13");
    assert.equal(totals.length, 1);
    assert.deepEqual({ trips: totals[0].trips, earned: totals[0].earned, name: totals[0].name }, { trips: 2, earned: 12_000, name: "Jaison Puertas" });
  });
});
