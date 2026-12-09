import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chargesOnCancel, courierCancelledText, restaurantCancelledText } from "./trip-cancel";

const plain = (s: string) => s.replace(/\s+/g, " ");

describe("chargesOnCancel", () => {
  it("se cobra si la moto ya salió del restaurante con el pedido; antes, no", () => {
    assert.equal(chargesOnCancel({ kind: "delivery", pickedUpAt: new Date() }), true);
    assert.equal(chargesOnCancel({ kind: "delivery", pickedUpAt: "2026-11-26T20:00:00Z" }), true);
    assert.equal(chargesOnCancel({ kind: "delivery", pickedUpAt: null }), false);
    assert.equal(chargesOnCancel({}), false);
  });

  it("un encargo no marca recogida: no se cobra por regla", () => {
    assert.equal(chargesOnCancel({ kind: "errand", pickedUpAt: new Date() }), false);
  });
});

describe("textos de la cancelación", () => {
  it("a la moto, según si ya tenía el pedido", () => {
    assert.equal(courierCancelledText({ code: "A-57", errand: false, pickedUp: false }), "❌ Cancelaron el A-57: ya no lo llevas, no vayas a recogerlo 🙏");
    // Con el pedido en la mano: lo devuelve apenas pueda, le dice si cobra y cuánto, y que lo marque.
    assert.match(
      courierCancelledText({ code: "A-57", errand: false, pickedUp: true, charged: 6000, restaurant: "Donde Lucho" }),
      /^❌ \*Cancelaron el A-57\*\.\n\n📦 Devuelve el pedido en Donde Lucho apenas puedas y cobra el domicilio: \$\s?6\.000\. Cuando lo entregues, toca «Ya lo devolví» 👇$/,
    );
    assert.equal(
      courierCancelledText({ code: "A-57", errand: false, pickedUp: true, charged: null }),
      "❌ *Cancelaron el A-57*.\n\n📦 Devuelve el pedido al restaurante apenas puedas. Este domicilio no se cobra. Cuando lo entregues, toca «Ya lo devolví» 👇",
    );
    // El cliente no lo recibió y se llevó el datáfono: el motivo y los dos regresos.
    assert.match(
      courierCancelledText({ code: "A-57", errand: false, pickedUp: true, charged: null, reason: "El cliente no recibió el pedido", datafono: true }),
      /^❌ \*Cancelaron el A-57\*: el cliente no recibió el pedido\.\n\n📦 Devuelve el pedido y el datáfono al restaurante/,
    );
    // Un motivo interno no se le dice.
    assert.doesNotMatch(courierCancelledText({ code: "A-57", errand: false, pickedUp: true, reason: "Pedido duplicado o de prueba" }), /duplicado/);
    assert.equal(courierCancelledText({ code: "A-15", errand: true, pickedUp: false }), "❌ Cancelaron el encargo A-15: ya no lo hagas 🙏");
  });

  it("al restaurante, con lo que se cobra si se cobra", () => {
    assert.equal(restaurantCancelledText({ code: "A-57", errand: false, charged: null }), "❌ Tu pedido A-57 quedó cancelado.");
    assert.equal(restaurantCancelledText({ code: "A-15", errand: true, charged: null }), "❌ Tu encargo A-15 quedó cancelado.");
    assert.equal(
      plain(restaurantCancelledText({ code: "A-57", errand: false, charged: 8_000 })),
      "❌ Tu pedido A-57 quedó cancelado. Como el domiciliario ya había salido, se cobra el domicilio: $ 8.000.",
    );
  });

  it("al restaurante, el motivo si es de su cliente", () => {
    assert.equal(
      restaurantCancelledText({ code: "A-57", errand: false, charged: null, reason: "El cliente no recibió el pedido" }),
      "❌ Tu pedido A-57 quedó cancelado. Motivo: el cliente no recibió el pedido.",
    );
    assert.equal(restaurantCancelledText({ code: "A-57", errand: false, charged: null, reason: "Accidente o novedad de la moto" }), "❌ Tu pedido A-57 quedó cancelado.");
  });
});
