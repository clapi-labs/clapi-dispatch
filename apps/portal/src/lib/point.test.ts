import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCoordinates } from "@dispatch/shared/domain/coordinates";

import { formatPoint } from "./point";

describe("formatPoint", () => {
  it("deja el punto como el campo de coordenadas lo lee, con ~10 cm de precisión", () => {
    assert.equal(formatPoint({ lat: 3.37261, lng: -76.53012 }), "3.372610, -76.530120");
    assert.equal(formatPoint({ lat: 3.4372000001, lng: -76.52250049 }), "3.437200, -76.522500");
  });

  it("ida y vuelta: lo que se escribe en el campo es el mismo punto que salió del mapa", () => {
    const point = { lat: 3.372615, lng: -76.530124 };
    const back = parseCoordinates(formatPoint(point));
    assert.ok(back);
    assert.ok(Math.abs(back.lat - point.lat) < 1e-6 && Math.abs(back.lng - point.lng) < 1e-6);
  });
});
