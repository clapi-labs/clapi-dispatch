import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { saysReadyNow } from "./ready-now";

describe("saysReadyNow", () => {
  it("«ya está listo» sin cifras en esa línea", () => {
    for (const t of ["Esta listo", "Ya está listo lo antes posible por favor", "Ya está listooooo", "listo ya", "ya sale", "pueden venir", "Calle 30 # 12-20\nYa esta listo", "Ya esta", "ya está."]) assert.equal(saysReadyNow(t), true, t);
    for (const t of ["Listo", "listo gracias", "ya está listo en 10", "en 15 min", "Calle 30 # 12-20", "ya está bien así"]) assert.equal(saysReadyNow(t), false, t);
  });
});
