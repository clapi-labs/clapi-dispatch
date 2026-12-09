import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { promiseReport, type PromiseRow } from "./promise-report";

/** Lo prometido contra lo real (#163). */
const T0 = Date.parse("2026-12-07T20:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);

const row = (over: Partial<PromiseRow>): PromiseRow => ({
  code: "A-01",
  createdAt: at(0),
  promisedMin: 15,
  promisedAt: at(15),
  estimatedMin: 9,
  arrivedAt: at(12),
  pickedUpAt: at(14),
  deliveredAt: at(24),
  loadAtPickup: 1,
  ...over,
});

describe("promiseReport", () => {
  it("cumplimiento por rango: llegó a la hora prometida o antes", () => {
    const r = promiseReport([
      row({ promisedMin: 10, promisedAt: at(10), arrivedAt: at(8) }),
      row({ promisedMin: 10, promisedAt: at(10), arrivedAt: at(11) }),
      row({ promisedMin: 15, promisedAt: at(15), arrivedAt: at(15) }),
      row({ promisedMin: 30, promisedAt: at(30), arrivedAt: at(25) }),
    ]);
    assert.equal(r.measured, 4);
    assert.deepEqual(r.byRange, [
      { minutes: 10, total: 2, onTime: 1 },
      { minutes: 15, total: 1, onTime: 1 },
      { minutes: 30, total: 1, onTime: 1 },
    ]);
  });

  it("sin tiempo dicho o sin llegada, no cuenta para el cumplimiento", () => {
    const r = promiseReport([row({ promisedMin: null, promisedAt: null }), row({ arrivedAt: null })]);
    assert.equal(r.measured, 0);
    assert.deepEqual(r.byRange, []);
  });

  it("diferencia entre la llegada real y lo calculado", () => {
    // Calculó 9 y llegó en 12 (+3); calculó 10 y llegó en 9 (−1).
    const r = promiseReport([row({}), row({ estimatedMin: 10, arrivedAt: at(9) })]);
    assert.deepEqual(r.estimateDiff, { count: 2, avg: 1, avgAbs: 2 });
  });

  it("tiempo en la maleta: promedio y los más largos, con cuántos llevaba", () => {
    const r = promiseReport([
      row({ code: "A-01", pickedUpAt: at(10), deliveredAt: at(20), loadAtPickup: 1 }),
      row({ code: "A-02", pickedUpAt: at(10), deliveredAt: at(45), loadAtPickup: 4 }),
      row({ code: "A-03", pickedUpAt: at(10), deliveredAt: null }),
    ]);
    assert.equal(r.bag.count, 2);
    assert.equal(r.bag.avgMin, 22.5);
    assert.deepEqual(r.bag.longest, [
      { code: "A-02", minutes: 35, load: 4 },
      { code: "A-01", minutes: 10, load: 1 },
    ]);
  });

  it("sin datos, todo vacío", () => {
    const r = promiseReport([]);
    assert.deepEqual(r, { measured: 0, byRange: [], estimateDiff: { count: 0, avg: null, avgAbs: null }, bag: { count: 0, avgMin: null, longest: [] } });
  });
});
