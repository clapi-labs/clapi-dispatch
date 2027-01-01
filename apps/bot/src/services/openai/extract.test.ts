import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { emptyDraft } from "@dispatch/shared";

import { interpretMessage, parseDelivery } from "./extract";

/**
 * Lo que el código hace con lo que devuelve el modelo (#86): la torre y el
 * apartamento van completos a la puerta aunque el modelo los deje en la
 * dirección, y preguntar el precio a un conjunto por su nombre no es confuso.
 * El modelo se reemplaza por una respuesta fija: no se llama a OpenAI.
 */

describe("parseDelivery: el valor a cobrar", () => {
  it("«34.000» leído como 34 vuelve a pesos; un valor normal no cambia", () => {
    assert.equal(parseDelivery({ valorACobrar: 34 }).valorACobrar, 34000);
    assert.equal(parseDelivery({ valorACobrar: 34.5 }).valorACobrar, 34500);
    assert.equal(parseDelivery({ valorACobrar: 34000 }).valorACobrar, 34000);
    assert.equal(parseDelivery({ valorACobrar: "$34.000" }).valorACobrar, 34000);
    assert.equal(parseDelivery({ valorACobrar: 0 }).valorACobrar, null);
  });
});

describe("parseDelivery: el teléfono del cliente", () => {
  it("un número de otro país con su indicativo es válido y no se duda de él", () => {
    for (const phone of ["+49 1512 3456789", "4915123456789", "+1 305 555 0101", "+58 414 1234567"]) {
      const d = parseDelivery({ telefonoCliente: phone });
      assert.equal(d.telefonoCliente, phone.replace(/\D/g, ""), phone);
      assert.equal(d.dudas, null, phone);
    }
  });

  it("un celular colombiano con un dígito de más o de menos sigue dudoso", () => {
    for (const phone of ["30012345671", "300123456"]) assert.deepEqual(parseDelivery({ telefonoCliente: phone }).dudas, ["telefonoCliente"], phone);
    assert.equal(parseDelivery({ telefonoCliente: "+57 300 1234567" }).dudas, null);
  });
});

describe("parseDelivery: una hora la convierte el código, no el modelo", () => {
  // Lunes 14/12, 14:37 en Cali (19:37 UTC).
  const at = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00-05:00`);

  it("«Hora 6:00pm» a las 14:37 son 203 min, no 23 (14/12)", () => {
    assert.equal(parseDelivery({ listoALas: "18:00", listoEnMinutos: 23 }, at("14:37")).listoEnMinutos, 203);
  });

  it("«a las 4 pm» a las 14:19 son 101 min (Tortas del Gordo, 13/12)", () => {
    assert.equal(parseDelivery({ listoALas: "16:00" }, at("14:19")).listoEnMinutos, 101);
  });

  it("una hora de la mañana que ya pasó es de la tarde; una que acaba de pasar es «ya»", () => {
    assert.equal(parseDelivery({ listoALas: "7:00" }, at("14:00")).listoEnMinutos, 300);
    assert.equal(parseDelivery({ listoALas: "14:30" }, at("14:37")).listoEnMinutos, 0);
  });

  it("para otro día no hay tiempo de hoy, aunque traiga hora", () => {
    assert.equal(parseDelivery({ listoALas: "18:00", otroDia: true, listoEnMinutos: 23 }, at("14:37")).listoEnMinutos, null);
  });

  it("en minutos sigue igual", () => {
    assert.equal(parseDelivery({ listoEnMinutos: 15 }, at("14:37")).listoEnMinutos, 15);
  });
});

describe("parseDelivery: la puerta no se queda en la dirección", () => {
  it("el caso real de staging", () => {
    const d = parseDelivery({
      direccionEntrega: "Unidad Reserva campestre, Torre 4 apto 803",
      nombreCliente: "Carlos Gómez",
      telefonoCliente: "300 765 4321",
      listoEnMinutos: 5,
    });
    assert.equal(d.direccionEntrega, "Unidad Reserva campestre");
    assert.equal(d.detalleDireccion, "Torre 4 apto 803");
    assert.equal(d.esConjunto, true);
    assert.equal(d.telefonoCliente, "3007654321");
    assert.equal(d.listoEnMinutos, 5);
  });

  it("si el modelo ya la separó, no cambia", () => {
    const d = parseDelivery({ direccionEntrega: "Unidad Reserva campestre", detalleDireccion: "Torre 4 apto 803", esConjunto: true });
    assert.equal(d.direccionEntrega, "Unidad Reserva campestre");
    assert.equal(d.detalleDireccion, "Torre 4 apto 803");
  });

  it("el nombre del edificio se queda y la puerta sale", () => {
    const d = parseDelivery({ direccionEntrega: "Calle 5 # 66-20, Edificio Torre Alta apto 1203, El Refugio" });
    assert.equal(d.direccionEntrega, "Calle 5 # 66-20, Edificio Torre Alta, El Refugio");
    assert.equal(d.detalleDireccion, "Apto 1203");
  });

  it("la dirección sin tipo de vía se confirma aunque tenga puerta, y la puerta no cuenta como número de la calle", () => {
    assert.equal(parseDelivery({ direccionEntrega: "Unidad Reserva campestre, Torre 4 apto 803" }).dudas, null);
    assert.deepEqual(parseDelivery({ direccionEntrega: "la 42 con 83E-15 apto 302" }).dudas, ["direccionEntrega"]);
  });
});

describe("interpretMessage: el modelo marca confuso o no devuelve la dirección", () => {
  const realFetch = globalThis.fetch;
  const keys = { OPENAI_API_KEY: process.env.OPENAI_API_KEY };

  beforeEach(() => {
    process.env.OPENAI_API_KEY = "prueba";
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    mock.restoreAll();
    if (keys.OPENAI_API_KEY === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = keys.OPENAI_API_KEY;
  });

  /** El modelo contesta `answer`, y se guarda lo que se le mandó. */
  function modelSays(answer: object) {
    const sent: unknown[] = [];
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      sent.push(JSON.parse(init?.body ?? "{}"));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
    }) as typeof fetch;
    return sent;
  }

  const QUESTION = "hola buenas que cuesta hasta la unidad de reserva campestre ?";

  it("«hola buenas que cuesta hasta la unidad de reserva campestre ?» es una cotización, no un mensaje confuso", async () => {
    // Lo que pasó en staging: el modelo lo marcó confuso y no devolvió ninguna entrega.
    modelSays({ origenRestaurante: null, entregas: [], intencion: null, confuso: true });
    const out = await interpretMessage(QUESTION, emptyDraft());
    assert.equal(out.confused, false);
    assert.equal(out.intent, "cotizar");
    assert.equal(out.fields.entregas.length, 1);
    assert.equal(out.fields.entregas[0].direccionEntrega, "Unidad de reserva campestre");
    assert.equal(out.fields.entregas[0].esConjunto, true);
  });

  it("si el modelo sí leyó la dirección pero lo marcó confuso, tampoco escala", async () => {
    modelSays({ entregas: [{ direccionEntrega: "Unidad Reserva Campestre", esConjunto: true }], intencion: "cotizar", confuso: true });
    const out = await interpretMessage(QUESTION, emptyDraft());
    assert.equal(out.confused, false);
    assert.equal(out.fields.entregas[0].direccionEntrega, "Unidad Reserva Campestre");
  });

  it("el modelo quita el «+» de un número de otro país: vuelve el del mensaje y no se duda de él", async () => {
    modelSays({ entregas: [{ telefonoCliente: "35796123456", dudas: ["telefonoCliente"] }] });
    const [read] = (await interpretMessage("+357 96123456", emptyDraft())).fields.entregas;
    assert.equal(read.telefonoCliente, "+35796123456");
    assert.equal(read.dudas, null);
    const [bare] = (await interpretMessage("35796123456", emptyDraft())).fields.entregas;
    assert.equal(bare.telefonoCliente, "35796123456");
    assert.deepEqual(bare.dudas, ["telefonoCliente"]);
  });

  it("lo que de verdad es confuso sigue escalando", async () => {
    modelSays({ entregas: [], intencion: null, confuso: true });
    const out = await interpretMessage("quiero hablar con una persona", emptyDraft());
    assert.equal(out.confused, true);
    assert.deepEqual(out.fields.entregas, []);
  });

  it("un enojo con un conjunto por medio sigue siendo confuso", async () => {
    modelSays({ entregas: [], confuso: true });
    const out = await interpretMessage("llevo una hora esperando la moto para la unidad reserva campestre y nadie responde", emptyDraft());
    assert.equal(out.confused, true);
  });

  it("el mensaje completo del caso real: torre, apto, cliente y tiempo en una sola entrega, con la puerta aparte", async () => {
    modelSays({
      entregas: [{ direccionEntrega: "Unidad Reserva campestre, Torre 4 apto 803", nombreCliente: "Carlos Gómez", telefonoCliente: "3007654321", listoEnMinutos: 5 }],
      intencion: "pedir",
      confuso: false,
    });
    const out = await interpretMessage("Unidad Reserva campestre, Torre 4 Apto 803\nCliente Carlos Gómez 300 765 4321\nen 5", emptyDraft());
    assert.equal(out.fields.entregas.length, 1);
    assert.equal(out.fields.entregas[0].direccionEntrega, "Unidad Reserva campestre");
    assert.equal(out.fields.entregas[0].detalleDireccion, "Torre 4 apto 803");
    assert.equal(out.confused, false);
    assert.equal(out.intent, "pedir");
  });

  it("el prompt le explica al modelo el caso: puerta aparte y precio a un conjunto por su nombre", async () => {
    const sent = modelSays({ entregas: [], confuso: false });
    await interpretMessage("hola", emptyDraft());
    const system = (sent[0] as { messages: { role: string; content: string }[] }).messages.find((m) => m.role === "system")!.content;
    assert.match(system, /Unidad Reserva campestre, Torre 4 Apto 803/);
    assert.match(system, /que cuesta hasta la unidad de reserva campestre/);
  });

  it("una hora se cuenta desde la hora de ahora, no desde las 7 pm (15/12: «A las 2.40 p.» a la 1:57 salía «ya está lista»)", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T18:57:00Z") });
    try {
      modelSays({ entregas: [{ direccionEntrega: "Calle 5 # 10-20", listoEnMinutos: null, listoALas: "14:40" }] });
      assert.equal((await interpretMessage("A las 2.40 p.", emptyDraft())).fields.entregas[0].listoEnMinutos, 43);
      modelSays({ entregas: [{ direccionEntrega: "Calle 5 # 10-20", listoEnMinutos: null, listoALas: "18:00" }] });
      assert.equal((await interpretMessage("para las 6 pm", emptyDraft())).fields.entregas[0].listoEnMinutos, 243);
      // La segunda entrega del mismo mensaje también.
      modelSays({ entregas: [{ direccionEntrega: "Calle 5 # 10-20", listoALas: "14:40" }, { direccionEntrega: "Calle 6 # 10-20", listoALas: "15:00" }] });
      assert.deepEqual((await interpretMessage("a las 2:40 y a las 3", emptyDraft())).fields.entregas.map((e) => e.listoEnMinutos), [43, 63]);
    } finally {
      mock.timers.reset();
    }
  });

  it("de noche también: «a las 9» a las 8:30 pm son 30 min", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-16T01:30:00Z") });
    try {
      modelSays({ entregas: [{ direccionEntrega: "Calle 5 # 10-20", listoALas: "21:00" }] });
      assert.equal((await interpretMessage("a las 9", emptyDraft())).fields.entregas[0].listoEnMinutos, 30);
    } finally {
      mock.timers.reset();
    }
  });

  it("un pedido para otro día queda marcado, sin tiempo de hoy", async () => {
    modelSays({ entregas: [{ direccionEntrega: "Calle 9 # 40-10", listoALas: "16:40", otroDia: true }] });
    const out = await interpretMessage("Para mañana a las 4:40 pm", emptyDraft());
    assert.equal(out.otherDay, true);
    assert.equal(out.fields.entregas[0].listoEnMinutos, null);
  });

  it("con la fecha de hoy no es otro día y la hora cuenta (16/12)", async () => {
    // Miércoles 16 de diciembre, 2:50 pm en Cali.
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-16T19:50:00Z") });
    try {
      modelSays({ entregas: [{ direccionEntrega: "Carrera 8 # 9-10", listoALas: "19:30", otroDia: true }] });
      const out = await interpretMessage("Hoy miercoles 16 de diciembre\n7:30 pm\nCarrera 8 #9-10", emptyDraft());
      assert.equal(out.otherDay, false);
      assert.equal(out.fields.entregas[0].listoEnMinutos, 280);
    } finally {
      mock.timers.reset();
    }
  });

  it("si OpenAI falla, no se confunde con un mensaje confuso", async () => {
    globalThis.fetch = (async () => new Response("no", { status: 400 })) as typeof fetch;
    const out = await interpretMessage(QUESTION, emptyDraft());
    assert.equal(out.failed, true);
    assert.equal(out.confused, false);
  });
});
