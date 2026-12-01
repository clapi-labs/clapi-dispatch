import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parsePrice } from "./price-input";

describe("parsePrice", () => {
  it("acepta coma o punto decimal", () => {
    assert.equal(parsePrice(" 4000 "), 4000);
    assert.equal(parsePrice("0,0125"), 0.0125);
    assert.equal(parsePrice("0.075"), 0.075);
    assert.equal(parsePrice("2.5"), 2.5);
    assert.equal(parsePrice("4000,125"), 4000.125);
  });
  it("no adivina lo que puede ser separador de miles, ni lo que no es un número", () => {
    for (const text of ["4.000", "4,000", "10.000", "1.234,5", "10.000.000", "", "-1", "1e3", "$ 5", ".5"]) assert.equal(parsePrice(text), null, text);
  });
});
