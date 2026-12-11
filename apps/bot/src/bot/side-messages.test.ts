import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { asksCourierPhone, looksLikeAutoReply } from "./side-messages";

describe("asksCourierPhone: pide el número del domiciliario", () => {
  it("como lo piden", () => {
    for (const t of ["ME REGALAN EL NUMERO DE ALEJA PORFA", "pásame el cel del domi", "¿cuál es el número del domiciliario?", "me das el whatsapp de Jhon", "numero del domi?", "Me regala el contacto de la moto"]) {
      assert.equal(asksCourierPhone(t), true, t);
    }
  });

  it("dar un número, el del cliente o hablar del pedido no es pedirlo", () => {
    for (const t of ["el número del cliente es 3001234567", "pásame el número del cliente", "Teléfono: 3157464585", "el domi no ha llegado", "Marta 3001234567 en 10", "", null]) {
      assert.equal(asksCourierPhone(t), false, String(t));
    }
  });
});

describe("looksLikeAutoReply: la respuesta automática del restaurante", () => {
  it("la de Delicias de Isa y otras parecidas", () => {
    assert.equal(looksLikeAutoReply("¡Hola! 😊\n\nGracias por comunicarte con las delicias de Isa.\n\nEn este momento no estamos disponibles. Nuestro horario de atención es de 5:00 p.m."), true);
    assert.equal(looksLikeAutoReply("Gracias por escribirnos, te responderemos lo antes posible"), true);
  });

  it("un mensaje normal no", () => {
    for (const t of ["gracias", "listo gracias", "Calle 10 # 5-20, Marta 3001234567", "en este momento sale el pedido"]) assert.equal(looksLikeAutoReply(t), false, t);
  });
});
