import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { DeliveryDraft } from "@dispatch/shared";

import { carriesAddress, citedDeliveryIndex, isLiveCitation } from "./cited-order";

const delivery = (direccionEntrega: string, mensajeOrigen: string | null = null) => ({ direccionEntrega, mensajeOrigen }) as DeliveryDraft;

describe("carriesAddress", () => {
  it("una calle o carrera con número, o un «#», es un pedido", () => {
    for (const t of ["Camila / 3001112233 / Carrera 99A #45-200", "Cl 14 103 55", "calle 60b #107-148 conjunto acacias", "Av. 6N # 25-30", "Cra 83# 42-43", "Dirección: # 5-20"]) {
      assert.equal(carriesAddress(t), true, t);
    }
  });

  it("un saludo, un teléfono o un aviso no lo son", () => {
    for (const t of ["hola buenas", "+57 317 3757041 / Carolina", "Pedido listo", "Muchas gracias", "en 10 minutos", "", null, undefined]) {
      assert.equal(carriesAddress(t), false, String(t));
    }
  });
});

describe("isLiveCitation", () => {
  const draft = { mensajeOrigen: "wamid.in.1", entregas: [delivery("Calle 10 # 5-20", "wamid.in.1")] };

  it("el mensaje que abrió el pedido que arma es ese pedido", () => {
    assert.equal(isLiveCitation(draft, { id: "wamid.in.1", text: "lo que sea" }), true);
  });

  it("otro mensaje con la misma dirección (el pedido armado en varios mensajes) también", () => {
    assert.equal(isLiveCitation(draft, { id: "wamid.in.2", text: "Marta / 3001234567 / Calle 10 #5-20 apto 3" }), true);
  });

  it("un mensaje con otra dirección es otro pedido", () => {
    assert.equal(isLiveCitation(draft, { id: "wamid.in.3", text: "Luis / 3007654321 / Carrera 8 # 9-10" }), false);
  });

  it("sin nada armado, ninguno está vivo", () => {
    assert.equal(isLiveCitation({ mensajeOrigen: null, entregas: [] }, { id: "wamid.in.1", text: "Calle 10 # 5-20" }), false);
  });

  it("las cifras de otra dirección no se cuelan por ser parte de ellas («5-20» dentro de «15-20»)", () => {
    assert.equal(isLiveCitation({ mensajeOrigen: null, entregas: [delivery("Calle 5 # 20")] }, { id: "x", text: "Calle 15 # 20-30" }), false);
  });
});

describe("citedDeliveryIndex", () => {
  const two = { entregas: [delivery("Calle 10 # 5-20", "wamid.in.1"), delivery("Carrera 8 # 9-10", "wamid.in.2")] };

  it("la entrega señalada, por su dirección", () => {
    assert.equal(citedDeliveryIndex(two, { id: "wamid.in.9", text: "Marta / Calle 10 #5-20" }), 0);
    assert.equal(citedDeliveryIndex(two, { id: "wamid.in.9", text: "Luis / Carrera 8 #9-10" }), 1);
  });

  it("o por su mensaje, si es el único que salió de ese mensaje", () => {
    assert.equal(citedDeliveryIndex(two, { id: "wamid.in.2", text: "algo sin dirección" }), 1);
  });

  it("si el mensaje trae las dos direcciones no queda claro cuál", () => {
    assert.equal(citedDeliveryIndex(two, { id: "wamid.in.9", text: "Calle 10 #5-20 y Carrera 8 #9-10" }), null);
  });
});
