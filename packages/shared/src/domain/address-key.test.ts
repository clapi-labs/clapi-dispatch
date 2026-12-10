import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalAddress } from "./address-key";
import { PIN_ADDRESS } from "./extraction";

const key = (text: string) => canonicalAddress(text)?.key ?? null;

/** Todas estas formas son la misma dirección. */
function same(expected: string, ...forms: string[]) {
  for (const form of forms) assert.equal(key(form), expected, form);
}

describe("canonicalAddress", () => {
  it("la misma dirección escrita de cualquier forma da la misma clave", () => {
    same("KR 5 # 38-50", "Cra 5 #38-50", "carrera 5 No. 38 - 50", "kr5 38 50", "KRA 5 # 38-50", "Carerra 5 N° 38-50", "cr 5 # 38 - 50", "Carrera 5 número 38-50");
    same("CL 45 # 97A-15", "Cl 45 # 97A-15", "Calle 45 No. 97A - 15", "cll 45 # 97 a - 15", "Cale 45 #97a-15");
    same("CL 48 BIS # 92-27", "Cll 48 Bis #92-27", "cll 48bis 92-27", "Calle 48 bis # 92 - 27");
    same("KR 83C # 48A-8", "CRA 83C 48A 08", "Cra 83 C # 48 A - 08", "Carrera 83C No. 48A-8");
  });

  it("sin la puerta, el barrio ni la ciudad", () => {
    same("KR 5 # 38-50", "Cra 5 # 38-50 apto 201", "Cra 5 # 38-50, Torre 2 apto 503", "Cra 5 # 38-50 San Fernando", "Cra 5 # 38-50, Cali, Valle del Cauca", "Cra 5 # 38-50 casa 3");
  });

  it("el cuadrante cuenta, donde se escriba", () => {
    same("CL 16 # 84A-31 SUR", "Calle 16 Sur # 84A-31", "Calle 16 # 84A-31 sur");
    same("AV 6 # 23-45 N", "Av 6N # 23-45", "Avenida 6 Norte # 23-45", "av 6 nte # 23-45");
    assert.notEqual(key("Calle 16 # 84A-31"), key("Calle 16 Sur # 84A-31"));
    same("CL 1 # 3-20 OE", "Calle 1 Oeste # 3-20", "Calle 1 oe # 3-20");
  });

  it("direcciones distintas nunca comparten clave", () => {
    const distinct = [
      "Calle 5 # 38-50",
      "Carrera 5 # 38-50",
      "Calle 5A # 38-50",
      "Calle 5 # 38A-50",
      "Calle 5 bis # 38-50",
      "Calle 5 # 38-51",
      "Calle 5 # 3-850",
      "Diagonal 5 # 38-50",
      "Transversal 5 # 38-50",
      "Calle 5 Sur # 38-50",
      "Calle 5 # 38-50 Oeste",
      "Calle 5 bis A # 38-50",
      "Calle 5 A bis # 38-50",
    ];
    const keys = distinct.map(key);
    assert.ok(keys.every(Boolean), JSON.stringify(keys));
    assert.equal(new Set(keys).size, distinct.length, JSON.stringify(keys));
  });

  it("los ceros a la izquierda no cuentan", () => {
    same("CL 5 # 36-8", "Cl 5 # 36-08", "Cl 05 # 36-008");
  });

  it("el cruce de dos vías es el mismo en cualquier orden", () => {
    same("CL 42 X KR 85C", "calle 42 con cra 85 c", "Cl 42 con Cra 85C", "Carrera 85C con Calle 42", "cl 42 y kr 85c");
  });

  it("una avenida con nombre", () => {
    same("AV ROOSEVELT # 30-10", "Avenida Roosevelt # 30-10", "Av. Roosevelt #30 - 10");
  });

  it("lo que tiene vía pero no se deja leer no se adivina", () => {
    for (const text of ["Cra 98 # 42", "Cra 86", "Cra 84A, El Ingenio", "la 42 con 83", "42 # 83-15", "Cl 45 #9710", "Cl 56 # 85C1-78", "calle 5 con 38"]) {
      assert.equal(canonicalAddress(text), null, text);
    }
  });

  it("un lugar por su nombre, sin las palabras que lo anuncian", () => {
    const name = (t: string) => canonicalAddress(t);
    assert.deepEqual(name("Unidad Reserva Campestre"), { kind: "name", key: "reserva campestre" });
    for (const t of ["unidad de reserva campestre", "Conjunto residencial Reserva Campestre", "Reserva Campestre, Cali", "Urbanización Reserva Campestre", "Unidad Reserva Campestre torre 4 apto 803"]) {
      assert.equal(key(t), "reserva campestre", t);
    }
    assert.equal(key("Valle del Lili"), "valle lili", "«Valle» es parte del nombre");
    assert.equal(key("Clínica Valle del Lili"), "clinica valle lili");
    assert.notEqual(key("Bosques del Lili"), key("Valle del Lili"));
  });

  it("el pin, los enlaces, lo vacío y una frase larga no tienen clave", () => {
    for (const text of [PIN_ADDRESS, "https://maps.app.goo.gl/abc", "", "Conjunto residencial", "lo dejas en la porteria con el señor que esta afuera de la casa azul"]) {
      assert.equal(canonicalAddress(text), null, text);
    }
  });

  it("no confunde un nombre que termina en «no» con «número»", () => {
    assert.equal(key("Torino 12-40"), null);
  });

  it("cada dirección real de los casos da siempre la misma clave y las de vía con placa se leen", () => {
    const data = JSON.parse(readFileSync(new URL("../../../../apps/bot/direcciones/casos.json", import.meta.url), "utf8")) as { casos: { texto: string; direccion?: string }[] };
    let streets = 0;
    for (const c of data.casos) {
      const text = c.direccion ?? c.texto;
      assert.deepEqual(canonicalAddress(text), canonicalAddress(text));
      const k = canonicalAddress(text);
      if (/^(?:cl|cll|calle|cra|kra|carrera|carerra|cale)\.?\s*\d+\s*[a-z]?(?:\s*bis)?\s*(?:#|no\.)\s*\d+\s*[a-z]?\s*-\s*\d+/i.test(text)) {
        assert.equal(k?.kind, "street", text);
        streets++;
      }
    }
    assert.ok(streets > 50, `casos con vía y placa: ${streets}`);
  });
});
