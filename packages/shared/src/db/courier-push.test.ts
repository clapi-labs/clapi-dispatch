import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { courierNoticePush, newOrderPush } from "./courier-push";

describe("aviso de pedido nuevo al domiciliario", () => {
  it("dice el código y el restaurante, y abre la app", () => {
    const push = newOrderPush({ id: 7, code: "L-80", kind: "delivery", originRestaurantName: "Italy Food" }, 1);
    assert.equal(push.title, "Pedido nuevo L-80");
    assert.match(push.body, /Italy Food/);
    assert.equal(push.url, "/m");
    assert.equal(push.tag, "pedido-7");
    assert.equal(push.order, true);
  });

  it("un encargo lo dice", () => {
    assert.equal(newOrderPush({ id: 8, code: "M-2", kind: "errand", originRestaurantName: "Koi" }, 1).title, "Tienes un encargo M-2");
  });
});

describe("otros avisos al domiciliario", () => {
  it("quita las marcas de WhatsApp y recorta lo largo", () => {
    const push = courierNoticePush("Pedido L-80 cancelado", "*Ojo*\n\nno vayas " + "x".repeat(300), "pedido-7", 1);
    assert.ok(push.body.startsWith("Ojo no vayas"));
    assert.equal(push.body.length, 180);
    assert.equal(push.tag, "pedido-7");
  });
});
