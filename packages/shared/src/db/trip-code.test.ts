import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { tripCodesInText } from "./trip-code";

describe("tripCodesInText", () => {
  it("pegados, con guion, tras «pedido» o «#»", () => {
    assert.deepEqual(tripCodesInText("¿ya llegó el B-12?"), ["B-12"]);
    assert.deepEqual(tripCodesInText("el b12 ya está listo"), ["B-12"]);
    assert.deepEqual(tripCodesInText("PEDIDO A-66"), ["A-66"]);
    assert.deepEqual(tripCodesInText("pedido B 12"), ["B-12"]);
  });

  it("con espacio y sueltos (12/12): «B 30», «b 79 pedido listo», «D 08 listo»", () => {
    assert.deepEqual(tripCodesInText("B 30"), ["B-30"]);
    assert.deepEqual(tripCodesInText("b 79 pedido listo"), ["B-79"]);
    assert.deepEqual(tripCodesInText("Demora en b 30?"), ["B-30"]);
    assert.deepEqual(tripCodesInText("Información del b 30"), ["B-30"]);
  });

  it("palabras de una letra, minutos y direcciones no son códigos", () => {
    for (const text of [
      "a 20 minutos",
      "listo en 15 y 20",
      "o 30 min",
      "Calle 45 b 30-20",
      "Cra 83 c 12 # 4-10",
      "Kr 26 b 20",
      "en 20",
    ]) {
      assert.deepEqual(tripCodesInText(text), [], text);
    }
  });
});
