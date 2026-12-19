import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { asksCourierMessage, asksCourierPhone, asksForHelp, looksLikeAutoReply, saysWaitAMoment } from "./side-messages";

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

describe("asksForHelp: pide ayuda o un asesor (Corner, 18/12)", () => {
  it("como lo piden", () => {
    for (const t of ["Ayuda", "ayuda", "hola necesito ayuda", "Necesito un asesor porfavor", "me ayudan porfa", "Necesito un favor", "buenas, necesito ayuda", "ayuda urgente"]) {
      assert.equal(asksForHelp(t), true, t);
    }
  });
  it("un pedido o una pregunta con otra cosa no es pedir ayuda", () => {
    for (const t of ["me ayudas con un domi para la calle 5 # 38-10", "ayuda con el pedido J-12 que no ha llegado", "Calle 10 # 5-20, Marta 3001234567", "gracias por la ayuda con el domicilio que pedimos ayer", "", null]) {
      assert.equal(asksForHelp(t), false, String(t));
    }
  });
});

describe("asksCourierMessage: un recado para el domiciliario (Benditarepa, 17 y 18/12)", () => {
  it("como lo piden", () => {
    for (const t of [
      "Hola, me ayudas avisándole al compañero domiciliario del pedido I-27, a nombre de Gabriela que arrime al restaurante porfa 🙏🏼",
      "hola, necesito que porfavor contacten al mensajero del pedido J-51, no ha venido a pagarlo y ya casi cerramos. que venga a pagar",
      "Es que necesito que por favor el mensajero lo venga a cancelar",
      "avísale al domi que se le olvidó el datáfono",
      "J-12 dile que vuelva al restaurante",
      "Hola, que pena molestarlos pero me gustaria saber si el mensajero del pedido J-51 se demora mucho en venir a cancelar el pedido",
    ]) {
      assert.equal(asksCourierMessage(t), true, t);
    }
  });
  it("preguntar por un pedido o pedir que le avisen a él no es un recado", () => {
    for (const t of ["¿ya llegó el domi?", "avísame cuando llegue el domiciliario", "el domiciliario no ha llegado", "J-12 como va", "Calle 10 # 5-20, Marta 3001234567", "gracias por avisar al domi", "", null]) {
      assert.equal(asksCourierMessage(t), false, String(t));
    }
  });
});

describe("saysWaitAMoment: «ya te confirmo» (Fritanga Buen Frito, Rollz y L'mangue)", () => {
  it("frases de espera", () => {
    for (const t of ["ya te confirmo", "Dame un momento te confirmo si sale, gracias", "un momento", "Ya te aviso tiempo", "dame un segundo", "ahorita te confirmo", "ok ya te confirmo"]) {
      assert.equal(saysWaitAMoment(t), true, t);
    }
  });
  it("un pedido o un dato no es una espera", () => {
    for (const t of ["Calle 10 # 5-20, Marta, en 10", "ya te confirmo en 10 minutos", "un momento, es la torre 4 apto 303", "ya llegó el domi", "", null]) {
      assert.equal(saysWaitAMoment(t), false, String(t));
    }
  });
});
