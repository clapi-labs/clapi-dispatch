import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseClientCard, parseClientName } from "./client-card";

describe("parseClientCard: nombre, teléfono y tiempo, una cosa por línea", () => {
  it("las tarjetas de las pruebas del 2/12", () => {
    assert.deepEqual(parseClientCard("José \n3005550101\n10 minutos"), { nombreCliente: "José", telefonoCliente: "3005550101", listoEnMinutos: 10 });
    assert.deepEqual(parseClientCard("3005550103\nManuel\nEn 15min"), { nombreCliente: "Manuel", telefonoCliente: "3005550103", listoEnMinutos: 15 });
    assert.deepEqual(parseClientCard("Gustavo \n3005550102\n10 minutos"), { nombreCliente: "Gustavo", telefonoCliente: "3005550102", listoEnMinutos: 10 });
    assert.deepEqual(parseClientCard("Pedro Rojas\n+57 300 5550107\nEn 15min"), { nombreCliente: "Pedro Rojas", telefonoCliente: "3005550107", listoEnMinutos: 15 });
    assert.deepEqual(parseClientCard("3005550108\nEn 15min"), { nombreCliente: null, telefonoCliente: "3005550108", listoEnMinutos: 15 });
  });

  it("el nombre y el tiempo en la misma línea: «Mauricio en 15min»", () => {
    assert.deepEqual(parseClientCard("Mauricio en 15min"), { nombreCliente: "Mauricio", telefonoCliente: null, listoEnMinutos: 15 });
  });

  it("con etiquetas: «Cliente / Laura Díaz / Teléfono / +57 3005550109»", () => {
    assert.deepEqual(parseClientCard("Cliente\nLaura Díaz\n\nTeléfono\n+57 3005550109"), { nombreCliente: "Laura Díaz", telefonoCliente: "3005550109", listoEnMinutos: null });
    assert.deepEqual(parseClientCard("Nombre: Ana Ruiz\nCel: 300 123 4567"), { nombreCliente: "Ana Ruiz", telefonoCliente: "3001234567", listoEnMinutos: null });
  });

  it("no es tarjeta si trae una dirección, una nota o algo que no sea nombre", () => {
    assert.equal(parseClientCard("Sofía Mejía\n3005550110\nCarrera 1 2-34\nUnidad Las Nubes apto 415"), null);
    assert.equal(parseClientCard("A la unidad Los Almendros\n3005550111 Apto 608 torre 2"), null);
    assert.equal(parseClientCard("Los wueros\n5 minutos"), null, "«Los wueros» no es un nombre de persona");
    assert.equal(parseClientCard("Es casa, no es unidad\nEn 15min"), null);
    assert.equal(parseClientCard("Salsa y ají bochalema\n10 minutos"), null);
    assert.equal(parseClientCard("Transferencia o pago con tarjeta\n3005550112"), null);
  });

  it("con un solo dato no hace falta: lo lee el modelo", () => {
    assert.equal(parseClientCard("Juan"), null);
    assert.equal(parseClientCard("10 minutos"), null);
    assert.equal(parseClientCard("3005550113"), null);
  });

  it("dos teléfonos o dos nombres distintos: no se sabe cuál, no es tarjeta", () => {
    assert.equal(parseClientCard("3001112233\n3004445566"), null);
    assert.equal(parseClientCard("Ana\nLuis\n3001112233"), null);
  });

  it("un teléfono de menos dígitos no se toma (lo marca el modelo como dudoso)", () => {
    assert.equal(parseClientCard("Tomás\n300555011"), null);
  });
});

describe("parseClientName: un nombre solo (3/12)", () => {
  it("«Hector», «Héctor», «Juanito», «Andy Paz»", () => {
    for (const n of ["Hector", "Héctor", "Juanito", "Andy Paz"]) assert.equal(parseClientName(n), n);
  });
  it("palabras que no son un nombre", () => {
    for (const t of ["Dale", "Casa", "Listo", "Gracias", "Los wueros", "Juan\n3001234567", "20 minutos"]) assert.equal(parseClientName(t), null, t);
  });
});
