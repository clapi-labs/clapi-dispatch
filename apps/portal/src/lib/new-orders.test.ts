import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { newTripIds } from "./new-orders";

describe("newTripIds: qué pedidos hacen sonar el timbre", () => {
  it("la primera carga solo aprende, no suena", () => {
    assert.deepEqual(newTripIds(null, [1, 2]), []);
  });
  it("un pedido que no estaba suena", () => {
    assert.deepEqual(newTripIds(new Set([1]), [1, 2]), [2]);
  });
  it("lo que ya tenía, o que se entregó, no suena", () => {
    assert.deepEqual(newTripIds(new Set([1, 2]), [2]), []);
    assert.deepEqual(newTripIds(new Set([1, 2]), []), []);
  });
});
