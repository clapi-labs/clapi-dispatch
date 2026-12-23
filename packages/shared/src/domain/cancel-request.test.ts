import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CANCEL_ASK_PREFIX, cancelAskText, cancelKeptText, cancelReason, cancelReceivedText, confirmsCancel, keepsOrder, looksLikeCancelRequest, looksLikeDropDraft, mentionsCancelNotAsOrder } from "./cancel-request";

describe("looksLikeCancelRequest", () => {
  it("reconoce que pide cancelar un pedido ya creado", () => {
    for (const text of [
      "ahn no se demora mucho me lo cancelas ?",
      "cancelame el a57",
      "Cancélame el A-57 porfa",
      "cancela el pedido",
      "cancelen ese domi, ya no va",
      "por favor cancelarlo",
      "ya no lo mandes, cancélalo",
      "quiero cancelar el domicilio",
      "anula el servicio",
      "el cliente canceló",
      "el cliente ya lo canceló, no lo manden",
      "nos la cancelan porfa",
      "j-29 cancele",
      "K-40 cancelen porfa",
      "j29 cancelar",
    ]) {
      assert.equal(looksLikeCancelRequest(text), true, text);
    }
  });

  it("«cancelar» como pagar no es cancelar el pedido", () => {
    for (const text of [
      "el cliente cancela en efectivo",
      "cancela con billete de 50",
      "el cliente cancela 35 mil",
      "el cliente ya canceló por Nequi",
      "le cancela al domi cuando llegue",
      "cancela el domicilio en efectivo",
      "cancela contra entrega",
      "Calle 10 # 5-20, Marta 3001234567, cancela con tarjeta, lleve datáfono",
      "Es que necesito que por favor lo venga a cancelar",
      "me ayudas diciéndole al mensajero del J-51 que venga a cancelar el pedido",
      "que pase a cancelar la cuenta porfa",
      "I-60 cancela en efectivo",
    ]) {
      assert.equal(looksLikeCancelRequest(text), false, text);
    }
  });

  it("quitar una entrega del pedido que se está armando, o un mensaje normal, no", () => {
    for (const text of ["quita la 2", "el de Pance ya no va", "cancela la 2", "Necesito un domi", "¿ya llegó el A-57?", "", null]) {
      assert.equal(looksLikeCancelRequest(text), false, String(text));
    }
  });
});

describe("mentionsCancelNotAsOrder (B-10, 12/12)", () => {
  it("pagar o una nota del ticket no es cancelar el pedido, aunque el modelo lo marque", () => {
    for (const text of [
      "Te cancelo por transferencia",
      "Calle 10 # 5-20, Marta, te cancelo por transferencia",
      "el cliente cancela en efectivo",
      "Cancelar sólo los artículos agotados",
      "cancelar los productos agotados",
    ]) {
      assert.equal(mentionsCancelNotAsOrder(text), true, text);
      assert.equal(looksLikeCancelRequest(text), false, text);
    }
  });

  it("pedir cancelar sí cuenta", () => {
    for (const text of ["cancela el pedido", "cancélame el B-10", "el cliente canceló", "Cancelar"]) {
      assert.equal(mentionsCancelNotAsOrder(text), false, text);
    }
  });
});

describe("textos de la cancelación", () => {
  it("con un pedido nombra el código; con varios abiertos, la central decide cuál", () => {
    assert.equal(cancelReason(["A-57"]), "Pidió cancelar el pedido A-57.");
    assert.equal(cancelReason(["A-56", "A-57", "A-58"]), "Pidió cancelar un pedido sin decir cuál: tiene abiertos A-56, A-57 y A-58.");
    assert.match(cancelReceivedText(["A-57"]), /ya recogió el A-57: le paso a la central para coordinar la devolución/);
    assert.match(cancelReceivedText(["A-56", "A-57"]), /Tienes abiertos A-56 y A-57: le paso a la central/);
  });
});

describe("looksLikeDropDraft", () => {
  it("desiste de lo que se estaba armando o cotizando", () => {
    for (const text of ["ya no gracias", "Ya no", "no gracias", "mejor no", "olvídalo", "nono, déjalo así", "cancélalo", "cancela", "ya no lo necesito", "ok ya no va", "bueno no importa", "Olvidar pedido", "olvidar", "olvida el pedido", "Ya no quiero ese pedido", "NO , SEÑOR LO CANCELARON", "CANCELADO", "Este no, pedido cancelado", "ese tampoco", "no ya no"]) {
      assert.equal(looksLikeDropDraft(text), true, text);
    }
  });

  it("una corrección, un dato, un «no» suelto o un agradecimiento no son desistir", () => {
    for (const text of [
      "ya no es para la calle 10, es para la 12",
      "no",
      "gracias",
      "listo gracias",
      "no, el teléfono es otro",
      "ya no está en la torre 2 sino en la 3",
      "cancela en efectivo",
      "este no es el teléfono",
      "",
      null,
    ]) {
      assert.equal(looksLikeDropDraft(text), false, String(text));
    }
  });
});

describe("confirmar la cancelación", () => {
  it("la pregunta empieza con el prefijo que el bot reconoce", () => {
    assert.ok(cancelAskText("J-02", false).startsWith(CANCEL_ASK_PREFIX));
    assert.match(cancelAskText("J-02", false), /se cancela y le aviso al domiciliario/);
    assert.match(cancelAskText("J-02", true), /ya lo recogió.*central/);
    assert.equal(cancelKeptText("J-02"), "Listo, el J-02 sigue en pie 👍");
  });

  it("«sí» escrito confirma", () => {
    for (const text of ["Sí", "si", "siii", "sí, cancélalo", "Si cancelar", "dale", "cancélalo", "confirmo", "sí porfa"]) assert.equal(confirmsCancel(text), true, text);
  });

  it("lo que no es un «sí» claro no confirma (un «ok» o un «gracias» no cancelan)", () => {
    for (const text of ["ok", "gracias", "no", "no cancelar", "sí pero que llegue rápido", "cancela en efectivo", "", null]) assert.equal(confirmsCancel(text), false, String(text));
  });

  it("«no» escrito mantiene el pedido", () => {
    for (const text of ["No", "No cancelar", "no, gracias", "nooo", "mejor no", "Déjalo así", "no lo cancelen", "mantenlo", "que siga"]) assert.equal(keepsOrder(text), true, text);
  });

  it("una frase con más contenido no es un «no»", () => {
    for (const text of ["no tengo el teléfono del cliente", "sí", "cancélalo", "No cancelar, cambió la dirección a la calle 5", ""]) assert.equal(keepsOrder(text), false, text);
  });
});
