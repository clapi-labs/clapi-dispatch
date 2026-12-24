import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gridCell, gridDeviation, isGridOutlier, type GridReference } from "./grid-check";

// Una malla de juguete: la calle sube hacia el sur (la latitud baja) y la carrera hacia el este.
const at = (cal: number, car: number) => ({ lat: 3.4 - cal * 0.001, lng: -76.55 + car * 0.0004 });
const refs: GridReference[] = [];
for (const cal of [44, 46, 48, 50, 52]) for (const car of [90, 92, 94, 96, 98]) refs.push({ key: `CL ${cal} # ${car}-10`, location: at(cal, car) });

describe("gridCell", () => {
  it("lee la calle y la carrera sea cual sea la vía escrita primero", () => {
    assert.deepEqual(gridCell("CL 48 # 94-80"), { cal: 48, car: 94 });
    assert.deepEqual(gridCell("KR 94 # 48-80"), { cal: 48, car: 94 });
    assert.deepEqual(gridCell("KR 98B # 48-52"), { cal: 48, car: 98 });
    assert.deepEqual(gridCell("KR 82 BIS # 48A-29"), { cal: 48, car: 82 });
  });
  it("no opina de avenidas, nombres, oeste/norte ni placas absurdas", () => {
    for (const key of ["AV 3N # 10-20", "unidad sol", "CL 48", "CL 200 # 94-80"]) assert.equal(gridCell(key), null, key);
    assert.equal(gridCell("CL 13 # 15-115", "Calle 13 Oeste # 15D-115"), null);
  });
});

describe("gridDeviation", () => {
  it("un punto donde caen sus vecinas está bien", () => {
    const dev = gridDeviation("CL 48 # 94-80", at(48, 94), refs);
    assert.ok(dev && dev.meters < 500, `${dev?.meters}`);
    assert.equal(isGridOutlier("CL 48 # 94-80", at(48, 94), refs), false);
  });
  it("el punto fijado a 4 km (Calle 48 # 94-80) es un valor atípico", () => {
    const far = { lat: at(48, 94).lat + 0.036, lng: at(48, 94).lng - 0.026 };
    assert.equal(isGridOutlier("CL 48 # 94-80", far, refs), true);
    assert.ok(gridDeviation("CL 48 # 94-80", far, refs)!.meters > 3_000);
  });
  it("sin suficientes vecinas no opina", () => {
    assert.equal(gridDeviation("CL 10 # 10-10", at(10, 10), refs), null);
    assert.equal(gridDeviation("CL 48 # 94-80", at(48, 94), refs.slice(0, 3)), null);
    assert.equal(isGridOutlier("CL 48 # 94-80", { lat: 0, lng: 0 }, []), false);
  });
  it("no se compara consigo misma", () => {
    const mine: GridReference = { key: "CL 48 # 94-80", location: { lat: 5, lng: -70 } };
    assert.ok(gridDeviation("CL 48 # 94-80", at(48, 94), [mine, ...refs])!.meters < 500);
  });
});
