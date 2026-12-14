import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { courierDayReportText, reportDate } from "./courier-day-report";

describe("reporte del día al domiciliario", () => {
  it("la fecha larga, los viajes, lo generado y el 10 % para la agencia", () => {
    const text = courierDayReportText({ name: "Jaison Puertas", trips: 12, earned: 84_000 }, "2026-12-13");
    assert.match(text, /^🛵 \*Cierre del domingo 13 de diciembre\*/);
    assert.match(text, /Hola Jaison, gracias por tu turno de hoy/);
    assert.match(text, /Completaste 12 viajes/);
    assert.match(text, /Total generado: \$\s84\.000/);
    assert.match(text, /Para Express Cali \(10 %\): \$\s8\.400/);
  });

  it("un solo viaje en singular", () => {
    assert.match(courierDayReportText({ name: "Ana", trips: 1, earned: 5_000 }, "2026-12-14"), /Completaste 1 viaje\n/);
    assert.equal(reportDate("2026-12-14"), "lunes 14 de diciembre");
  });
});
