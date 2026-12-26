import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { duesDeadline, duesStatus, lastDueWeek, nextWeekStart } from "./weekly-dues";

/** Hora de Colombia (UTC−5) a instante. */
const bogota = (iso: string) => new Date(`${iso}-05:00`);

describe("cuadre semanal: el plazo", () => {
  it("la semana del lunes 30 nov al domingo 6 dic se cuadra hasta que termina el turno del martes 8 dic (por defecto, 11:30 p. m.)", () => {
    assert.equal(duesDeadline("2026-11-30").toISOString(), bogota("2026-12-08T23:30:00").toISOString());
    // Cualquier día de esa semana da el mismo plazo.
    assert.equal(duesDeadline("2026-12-06").getTime(), duesDeadline("2026-11-30").getTime());
  });

  it("el plazo sigue la hora límite del martes: si ese día cierra a las 11 p. m., hasta las 11 p. m.", () => {
    assert.equal(duesDeadline("2026-11-30", { opensAt: "11:00", defaultDeadline: "23:00" }).toISOString(), bogota("2026-12-08T23:00:00").toISOString());
  });

  it("si el turno del martes pasa la medianoche, el plazo llega hasta el miércoles", () => {
    assert.equal(duesDeadline("2026-11-30", { opensAt: "11:00", defaultDeadline: "01:30" }).toISOString(), bogota("2026-12-09T01:30:00").toISOString());
  });

  it("si el martes es una fecha especial, el plazo termina con el horario de esa fecha", () => {
    const special = { opensAt: "11:00", defaultDeadline: "23:00", special: [{ date: "2026-12-08", opensAt: "11:00", defaultDeadline: "20:00" }] };
    assert.equal(duesDeadline("2026-11-30", special).toISOString(), bogota("2026-12-08T20:00:00").toISOString());
    assert.equal(duesDeadline("2026-12-07", special).toISOString(), bogota("2026-12-15T23:00:00").toISOString(), "la semana siguiente sigue con el horario normal");
  });

  it("la última semana vencida cambia justo cuando termina el turno del martes", () => {
    const tuesday = { opensAt: "11:00", defaultDeadline: "23:00" };
    // El martes a las 22:59 todavía está en plazo: la vencida es la anterior.
    assert.equal(lastDueWeek(bogota("2026-12-08T01:30:00"), tuesday), "2026-11-23");
    assert.equal(lastDueWeek(bogota("2026-12-08T22:59:59"), tuesday), "2026-11-23");
    assert.equal(lastDueWeek(bogota("2026-12-08T23:00:00"), tuesday), "2026-11-30");
    assert.equal(lastDueWeek(bogota("2026-12-13T23:59:00"), tuesday), "2026-11-30");
    // Sin horario propio, el del martes por defecto (11:30 p. m.).
    assert.equal(lastDueWeek(bogota("2026-12-08T23:29:59")), "2026-11-23");
    assert.equal(lastDueWeek(bogota("2026-12-08T23:30:00")), "2026-11-30");
  });

  it("el estado de una semana: abierta, en plazo, vencida o pagada", () => {
    const tuesday = { opensAt: "11:00", defaultDeadline: "23:00" };
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-06T23:00:00"), tuesday), "open");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-07T01:00:00"), tuesday), "open", "hasta la 1:30 a. m. del lunes sigue la jornada del domingo");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-07T01:30:00"), tuesday), "pending");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-08T22:59:00"), tuesday), "pending", "el martes durante el turno todavía puede cuadrar");
    assert.equal(duesStatus("2026-11-30", false, bogota("2026-12-08T23:00:00"), tuesday), "overdue");
    assert.equal(duesStatus("2026-11-30", true, bogota("2026-12-20T06:00:00"), tuesday), "paid");
  });

  it("al subirlo, cuenta desde la semana siguiente (aunque se suba un lunes)", () => {
    assert.equal(nextWeekStart(bogota("2026-12-06T12:00:00")), "2026-12-07");
    assert.equal(nextWeekStart(bogota("2026-12-07T00:30:00")), "2026-12-07", "a las 00:30 del lunes todavía es la jornada del domingo");
    assert.equal(nextWeekStart(bogota("2026-12-07T02:00:00")), "2026-12-14");
  });
});
