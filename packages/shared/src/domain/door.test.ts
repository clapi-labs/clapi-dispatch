import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { doorFromReply, fullerDoor } from "./door";

describe("la puerta dicha como sea", () => {
  for (const [text, door] of [
    ["503d", "Torre D Apto 503"],
    ["503 D", "Torre D Apto 503"],
    ["503-D", "Torre D Apto 503"],
    ["D-503", "Torre D Apto 503"],
    ["D 503", "Torre D Apto 503"],
    ["602-b", "Torre B Apto 602"],
    ["torre d 503", "Torre D Apto 503"],
    ["Torre C apto 301", "Torre C Apto 301"],
    ["106 torre 1", "Torre 1 Apto 106"],
    ["301 bloque c", "Torre C Apto 301"],
    ["La persona está en porteria", "Portería"],
    ["Esperaría ahí\nEn portería", "Portería"],
    ["portería 3", "Portería 3"],
  ] as const) {
    it(`«${text.replace("\n", " / ")}» → ${door}`, () => assert.equal(doorFromReply(text), door));
  }

  it("lo que no es una puerta no lo es", () => {
    for (const text of ["10", "10 minutos", "3003488103", "Pendiente por el", "Gracias", "Cra 85 # 45-72", "Listo en 15 min"]) {
      assert.equal(doorFromReply(text), null, text);
    }
  });

  it("la puerta suelta dentro de un turno con más líneas", () => {
    assert.equal(doorFromReply("Mariapaula\n3003488103\n503d\n10 min"), "Torre D Apto 503");
  });

  it("completa la torre con el apto cuando el modelo lo dejó afuera", () => {
    assert.equal(fullerDoor("Torre 1", "Masari\n106 torre 1\n3176581006\nEn 15 minutos esta"), "Torre 1 Apto 106");
    assert.equal(fullerDoor("Torre 1 Apto 106", "106 torre 1"), null);
    assert.equal(fullerDoor("Casa 4", "Calle 10\n106 torre 1"), null);
  });
});
