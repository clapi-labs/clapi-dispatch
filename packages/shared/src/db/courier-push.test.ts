import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { courierNoticePush, newOrderPush } from "./courier-push";

describe("aviso de pedido nuevo al domiciliario", () => {
  it("el código va en el título corto (que el celular no lo corte) y en el cuerpo", () => {
    const push = newOrderPush({ id: 7, code: "L-80", kind: "delivery", originRestaurantName: "Italy Food" }, 1);
    assert.equal(push.title, "Nuevo L-80");
    assert.ok(push.title.length <= 12, "cabe sin cortarse");
    assert.match(push.body, /^Tienes un nuevo pedido L-80\./);
    assert.doesNotMatch(push.body, /Italy Food/);
    assert.equal(push.url, "/m");
    assert.equal(push.tag, "pedido-7");
    assert.equal(push.order, true);
  });

  it("un encargo lo dice", () => {
    const push = newOrderPush({ id: 8, code: "M-2", kind: "errand", originRestaurantName: "Koi" }, 1);
    assert.equal(push.title, "Encargo M-2");
    assert.match(push.body, /nuevo encargo M-2/);
  });
});

describe("otros avisos al domiciliario", () => {
  it("quita las marcas de WhatsApp y recorta lo largo", () => {
    const push = courierNoticePush("Pedido L-80 cancelado", "*Ojo*\n\nno vayas " + "x".repeat(300), "pedido-7", 1);
    assert.ok(push.body.startsWith("Ojo no vayas"));
    assert.equal(push.body.length, 180);
    assert.equal(push.tag, "pedido-7");
  });

  it("quita el emoji con que empieza el texto de WhatsApp", () => {
    assert.equal(courierNoticePush("L-80 quitado", "📢 El pedido L-80 ya no está a tu nombre", "pedido-7", 1).body, "El pedido L-80 ya no está a tu nombre");
  });
});
