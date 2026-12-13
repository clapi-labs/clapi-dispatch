import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { duesDeadline, duesStatus, lastDueWeek, nextWeekStart } from "./weekly-dues";

/** Hora de Colombia (UTC−5) a instante. */
const bogota = (iso: string) => new Date(`${iso}-05:00`);

describe("cuadre semanal: el plazo", () => {
  it("la semana del lunes 30 nov al domingo 6 dic se cuadra hasta el miércoles 9 dic a las 6:00 a. m.", () => {
    assert.equal(duesDeadline("2026-11-30").toISOString(), bogota("2026-12-09T06:00:00").toISOString());
    // Cualquier día de esa semana da el mismo plazo.
    assert.equal(duesDeadline("2026-12-06").getTime(), duesDeadline("2026-11-30").getTime());
  });

  it("la última semana vencida cambia justo el miércoles a las 6:00 a. m.", () => {
    // El martes 1:30 a. m. y el miércoles 5:59 a. m. todavía están en plazo: la vencida es la anterior.
    assert.equal(lastDueWeek(bogota("2026-12-08T01:30:00")), "2026-11-23");
    assert.equal(lastDueWeek(bogota("2026-12-09T05:59:59")), "2026-11-23");
    assert.equal(lastDueWeek(bogota("2026-12-09T06:00:00")), "2026-11-30");
    assert.equal(lastDueWeek(bogota("2026-12-13T23:59:00")), "2026-11-30");
  });

  it("el estado de una semana: abierta, en plazo, vencida o pagada", () => {
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-06T23:00:00")), "open");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-07T01:00:00")), "open", "hasta la 1:30 a. m. del lunes sigue la jornada del domingo");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-07T01:30:00")), "pending");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-09T05:59:00")), "pending");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-09T06:00:00")), "overdue");
    assert.equal(duesStatus("2026-11-30", true, bogota("2026-12-20T06:00:00")), "paid");
  });

  it("al subirlo, cuenta desde la semana siguiente (aunque se suba un lunes)", () => {
    assert.equal(nextWeekStart(bogota("2026-12-06T12:00:00")), "2026-12-07");
    assert.equal(nextWeekStart(bogota("2026-12-07T00:30:00")), "2026-12-07", "a las 00:30 del lunes todavía es la jornada del domingo");
    assert.equal(nextWeekStart(bogota("2026-12-07T02:00:00")), "2026-12-14");
  });
});
