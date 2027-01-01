import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { customerPhoneDigits, parseManualService, parseOrderText } from "./manual-service";

const VALID = { address: "Carrera 12 # 34-56", phone: "300 123 4567", price: 6000, readyInMinutes: 10 };

describe("parseManualService", () => {
  it("lo mínimo es la dirección, el teléfono del cliente, el valor del domicilio y en cuánto está lista la comida", () => {
    const parsed = parseManualService(VALID);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, {
      address: "Carrera 12 # 34-56",
      detail: null,
      phone: "3001234567",
      name: null,
      readyInMinutes: 10,
      price: 6000,
      payment: null,
      collect: null,
      notes: null,
      location: null,
      neighborhood: null,
    });
  });

  it("limpia espacios, acepta el 57 y trae lo opcional", () => {
    const parsed = parseManualService({
      ...VALID,
      address: "  Cra 8   #20-30 ",
      phone: "+57 300 123 45 67",
      detail: "Torre 3 apto 702",
      name: " Ana ",
      readyInMinutes: 10,
      payment: "transferencia",
      collect: 0,
      notes: "Casa blanca",
      location: { lat: 3.37, lng: -76.53 },
      neighborhood: "Caserío de Lili",
    });
    assert.ok(parsed.ok);
    assert.equal(parsed.value.address, "Cra 8 #20-30");
    assert.equal(parsed.value.phone, "3001234567");
    assert.equal(parsed.value.name, "Ana");
    assert.equal(parsed.value.readyInMinutes, 10);
    assert.equal(parsed.value.payment, "transferencia");
    assert.equal(parsed.value.collect, null, "cobrar 0 es no cobrar");
    assert.deepEqual(parsed.value.location, { lat: 3.37, lng: -76.53 });
  });

  it("«ya está lista» es 0 minutos, no «sin dato»", () => {
    const parsed = parseManualService({ ...VALID, readyInMinutes: 0 });
    assert.ok(parsed.ok);
    assert.equal(parsed.value.readyInMinutes, 0);
  });

  it("dice qué falta, en palabras de la central", () => {
    const error = (body: unknown) => {
      const parsed = parseManualService(body);
      assert.equal(parsed.ok, false);
      return parsed.ok ? "" : parsed.error;
    };
    assert.match(error({ ...VALID, address: "  " }), /dirección/);
    assert.match(error({ ...VALID, phone: "12345" }), /teléfono/);
    assert.match(error({ ...VALID, phone: undefined }), /teléfono/);
    assert.match(error({ ...VALID, price: 0 }), /domicilio/);
    assert.match(error({ ...VALID, price: "6000" }), /domicilio/);
    assert.match(error({ ...VALID, readyInMinutes: undefined }), /minutos está lista/);
    assert.match(error({ ...VALID, readyInMinutes: null }), /minutos está lista/);
    assert.match(error({ ...VALID, readyInMinutes: -5 }), /tiempo/);
    assert.match(error({ ...VALID, readyInMinutes: 999 }), /tiempo/);
    assert.match(error(null), /dirección/);
  });

  it("ignora la forma de pago y la ubicación que no son válidas, sin fallar", () => {
    const parsed = parseManualService({ ...VALID, payment: "bitcoin", location: { lat: "x", lng: 1 } });
    assert.ok(parsed.ok);
    assert.equal(parsed.value.payment, null);
    assert.equal(parsed.value.location, null);
  });
});

describe("customerPhoneDigits", () => {
  it("deja los 10 dígitos, venga como venga", () => {
    for (const phone of ["3001234567", "300 123 4567", "+57 300 123 4567", "573001234567", "(300) 123-4567"]) {
      assert.equal(customerPhoneDigits(phone), "3001234567", phone);
    }
  });

  it("lo que no es un teléfono completo no pasa", () => {
    for (const phone of ["", "300123", "30012345671", "hola"]) assert.equal(customerPhoneDigits(phone), null, phone);
  });

  it("un número de otro país con su indicativo se guarda completo", () => {
    assert.equal(customerPhoneDigits("+49 1512 3456789"), "4915123456789");
    assert.equal(customerPhoneDigits("+357 96 123456"), "+35796123456");
    assert.equal(customerPhoneDigits("+35796123456"), "+35796123456");
  });
});

describe("parseOrderText", () => {
  it("el ticket con etiquetas del restaurante", () => {
    const parsed = parseOrderText(`*NUEVO PEDIDO - Restaurante Demo*
Sede: Cali
Cliente: Ana María Pérez
Teléfono: 3001234567
Dirección: Cra 8 #20-30
Pago: Transferencia

*Pedido:*
- 1x La Chingona (Compartir) — $53.000
- 1x Cascada de queso — $14.000

*TOTAL productos: $67.000*
(El domicilio es adicional y se confirma por este chat según la ubicación)`);
    assert.deepEqual(parsed, { name: "Ana María Pérez", phone: "3001234567", address: "Cra 8 #20-30", payment: "transferencia" });
  });

  it("las etiquetas con asteriscos de WhatsApp", () => {
    const parsed = parseOrderText("*Cliente:* Ana\n*Celular:* 311 222 3344\n*Dirección:* Calle 5 # 40-12\n*Torre:* 3 apto 702");
    assert.deepEqual(parsed, { name: "Ana", phone: "3112223344", address: "Calle 5 # 40-12", detail: "3 apto 702" });
  });

  it("una frase suelta: la dirección sale desde «dirección»", () => {
    const parsed = parseOrderText("Soy Marta la que le llamo a hora está es la dirección caserío de lili carrera 12 número 34.56");
    assert.deepEqual(parsed, { address: "caserío de lili carrera 12 número 34.56" });
  });

  it("sin la palabra «dirección», desde la vía", () => {
    assert.deepEqual(parseOrderText("para la Calle 17a # 26-29 por favor"), { address: "Calle 17a # 26-29 por favor" });
  });

  it("un celular suelto en el mensaje", () => {
    assert.equal(parseOrderText("el cliente es 3009876543, gracias").phone, "3009876543");
    assert.equal(parseOrderText("llámalo al +57 300 987 6543").phone, "3009876543");
  });

  it("la forma de pago dicha sin etiqueta", () => {
    assert.equal(parseOrderText("ya pagó por nequi").payment, "transferencia");
    assert.equal(parseOrderText("cobra con datáfono").payment, "datafono");
    assert.equal(parseOrderText("paga en efectivo").payment, "efectivo");
  });

  it("la vía pegada al número: «CR12», «Cl5»", () => {
    assert.equal(parseOrderText("CR12 # 34-56 · Apartamento 101 Torre A").address, "CR12 # 34-56 · Apartamento 101 Torre A");
    assert.equal(parseOrderText("Cl5 # 40-12").address, "Cl5 # 40-12");
  });

  it("el tiempo: «en 10», «En 15 minutos está listo», «ya está»", () => {
    assert.equal(parseOrderText("Carrera 8 9-10 torre A apto 101\nAna 3001234567\nen 10").readyInMinutes, 10);
    assert.equal(parseOrderText("En 15 minutos está listo").readyInMinutes, 15);
    assert.equal(parseOrderText("20 min").readyInMinutes, 20);
    assert.equal(parseOrderText("Ya está listo").readyInMinutes, 0);
    assert.equal(parseOrderText("Ya esta").readyInMinutes, 0);
    // Los números de la dirección no son minutos.
    assert.equal(parseOrderText("Calle 10 # 5-20").readyInMinutes, undefined);
    assert.equal(parseOrderText("Cra 12 34 56 apto 101").readyInMinutes, undefined);
  });

  it("no inventa lo que no hay", () => {
    assert.deepEqual(parseOrderText("hola buenas tardes"), {});
    assert.deepEqual(parseOrderText(""), {});
    // Un número que no es celular no se toma por teléfono.
    assert.equal(parseOrderText("el pedido 2150 está listo").phone, undefined);
  });
});
