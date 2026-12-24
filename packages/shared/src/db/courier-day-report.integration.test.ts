import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { dayStart } from "../domain/week";
import { claimCourierDayReport, courierDayTotals, getCourierDayReportConfig, setCourierDayReportTime, validateReportTime } from "./courier-day-report";
import { closeTestDatabase, createAssignment, createCourier, createTrip, integrationSkip, resetDatabase } from "./test-db";

/** Lunes 14/12 a las 12:00 en Cali (la jornada empieza a la 1:30): sale la del domingo 13. */
const NOON = new Date(dayStart("2026-12-14").getTime() + 10.5 * 3600_000);
const BEFORE_NOON = new Date(NOON.getTime() - 60_000);
const NIGHT = new Date(dayStart("2026-12-14").getTime() + 22 * 3600_000);
const NEXT_NOON = new Date(NOON.getTime() + 24 * 3600_000);

describe("reporte del día a los domiciliarios (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  it("sale sola a las 12:00 con la jornada que cerró esa madrugada, una vez al día, sin tener que prenderla", async () => {
    assert.equal(await claimCourierDayReport(BEFORE_NOON), null, "a las 11:59 todavía no");
    assert.equal(await claimCourierDayReport(NOON), "2026-12-13");
    assert.equal(await claimCourierDayReport(NOON), null, "la misma jornada no sale dos veces");
    assert.equal(await claimCourierDayReport(NIGHT), null, "en la noche no manda la jornada que sigue abierta");
    assert.equal(await claimCourierDayReport(NEXT_NOON), "2026-12-14", "al otro día, la siguiente");
  });

  it("la hora se puede cambiar: rige desde ahí, no acepta antes de las 2:00 y no repite lo ya enviado", async () => {
    assert.equal((await getCourierDayReportConfig()).sendAt, "12:00", "por defecto, el mediodía");
    assert.ok("error" in validateReportTime("01:00"), "antes de las 2:00 la jornada apenas cerró");
    assert.ok("error" in validateReportTime("25:00"));
    assert.ok("error" in validateReportTime("mediodía"));
    assert.deepEqual(validateReportTime("15:30"), { sendAt: "15:30" });

    await setCourierDayReportTime("15:00");
    assert.equal(await claimCourierDayReport(NOON), null, "a las 12:00 ya no sale: ahora es a las 3");
    const three = new Date(NOON.getTime() + 3 * 3600_000);
    assert.equal(await claimCourierDayReport(three), "2026-12-13");

    await setCourierDayReportTime("13:00");
    assert.equal((await getCourierDayReportConfig()).lastSent, "2026-12-13", "cambiar la hora no borra lo ya enviado");
    assert.equal(await claimCourierDayReport(new Date(NOON.getTime() + 3600_000)), null, "la jornada de hoy ya salió: no se repite por mover la hora");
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
