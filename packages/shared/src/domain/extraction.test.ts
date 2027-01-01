import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  cleanCustomerName,
  isAbandonedSummary,
  notADeliveryAddress,
  dropLastOf,
  notResidential,
  saysNotAUnit,
  ambiguousAddress,
  DRAFT_TTL_MS,
  emptyDelivery,
  foldPieces,
  missingFields,
  isUsablePhone,
  withForeignPlus,
  DEFAULT_REQUIRED_FIELDS,
  emptyDraft,
  fixPaymentMethod,
  isStaleDraft,
  mentionsCardOnDelivery,
  mergeTripFields,
  removeDeliveries,
  shouldStaySilentAfterQuote,
  type DeliveryDraft,
  type Interpretation,
  type OrderDraft,
} from "./extraction";

type DeliveryFields = Interpretation["entregas"][number];

const ALMENDROS = "Conjunto Residencial Los Almendros, Cl. 15 Nte. #8, Cali, 760045, Valle Del Cauca, CO";

/** Una entrega que llegó como pin: dirección, coordenadas y precio, sin cliente. */
const pin = (address = ALMENDROS): DeliveryDraft => ({
  ...emptyDelivery(),
  direccionEntrega: address,
  direccionUbicada: address,
  ubicacionEntrega: { lat: 3.47, lng: -76.525 },
  cotizacion: { precio: 15000, km: 13.4 },
});

const fields = (patch: Partial<DeliveryFields>): DeliveryFields => ({ ...emptyDelivery(), ...patch });

const draftWith = (...entregas: DeliveryDraft[]): OrderDraft => ({ etapa: "confirmado", origenRestaurante: "prueba", entregas });

const MARTA = { nombreCliente: "Marta Ríos", telefonoCliente: "3009998877", detalleDireccion: "Torre 4 apto 902", listoEnMinutos: 10 };

describe("mergeTripFields", () => {
  it("las notas no se repiten aunque el modelo devuelva la ya guardada con lo nuevo (A-12, 10/12)", () => {
    const first = mergeTripFields(draftWith(), { origenRestaurante: null, entregas: [fields({ direccionEntrega: ALMENDROS, notas: "Avisar en portería · Efectivo 50.000" })] });
    const merged = mergeTripFields(first, { origenRestaurante: null, entregas: [fields({ direccionEntrega: ALMENDROS, notas: "Avisar en portería · Efectivo 50.000 · Enviar salsas de piña también" })] });
    assert.equal(merged.entregas[0].notas, "Avisar en portería · Efectivo 50.000 · Enviar salsas de piña también");
  });

  it("los datos del cliente que el modelo pone en otra entrega a la misma dirección completan la que ya estaba", () => {
    // Lo que devolvió el modelo el 8/11 con «Esta listo en 10 min, Marta Ríos 3009998877 para torre4 apto 902».
    const merged = mergeTripFields(draftWith(pin()), {
      origenRestaurante: null,
      entregas: [fields({ direccionEntrega: ALMENDROS }), fields({ direccionEntrega: ALMENDROS, ...MARTA })],
    });
    assert.equal(merged.entregas.length, 1);
    assert.equal(merged.entregas[0].nombreCliente, "Marta Ríos");
    assert.equal(merged.entregas[0].detalleDireccion, "Torre 4 apto 902");
    assert.deepEqual(merged.entregas[0].ubicacionEntrega, { lat: 3.47, lng: -76.525 });
  });

  it("también si la entrega de más llega sin dirección", () => {
    const merged = mergeTripFields(draftWith(pin()), {
      origenRestaurante: null,
      entregas: [fields({ listoEnMinutos: 10 }), fields(MARTA)],
    });
    assert.equal(merged.entregas.length, 1);
    assert.equal(merged.entregas[0].telefonoCliente, "3009998877");
  });

  it("la misma dirección escrita distinto cuenta como la misma", () => {
    const merged = mergeTripFields(draftWith(pin()), {
      origenRestaurante: null,
      entregas: [fields({}), fields({ direccionEntrega: "conjunto residencial los almendros cl 15 nte 8 cali 760045 valle del cauca co", ...MARTA })],
    });
    assert.equal(merged.entregas.length, 1);
  });

  it("dos clientes del mismo conjunto siguen siendo dos entregas", () => {
    const ana = { ...pin(), nombreCliente: "Ana Ruiz", detalleDireccion: "Torre 1 apto 101" };
    const merged = mergeTripFields(draftWith(ana), {
      origenRestaurante: null,
      entregas: [fields({}), fields({ direccionEntrega: ALMENDROS, ...MARTA })],
    });
    assert.equal(merged.entregas.length, 2);
    assert.equal(merged.entregas[0].nombreCliente, "Ana Ruiz");
    assert.equal(merged.entregas[1].nombreCliente, "Marta Ríos");
  });

  it("otra dirección es otra entrega", () => {
    const merged = mergeTripFields(draftWith(pin()), {
      origenRestaurante: null,
      entregas: [fields({}), fields({ direccionEntrega: "Cra 98 # 45-30, Valle del Lili" })],
    });
    assert.equal(merged.entregas.length, 2);
  });

  it("sin entregas capturadas, cada una del modelo es nueva", () => {
    const merged = mergeTripFields(draftWith(), {
      origenRestaurante: null,
      entregas: [fields({ direccionEntrega: "Cra 98 # 45-30" }), fields({ direccionEntrega: "Cl 18 # 83-45" })],
    });
    assert.equal(merged.entregas.length, 2);
  });

  it("una puerta suelta («casa 14») no es otra dirección: es el detalle de la entrega", () => {
    const lili = { ...pin("Cra 98 # 45-30, Valle del Lili") };
    const merged = mergeTripFields(draftWith(lili), {
      origenRestaurante: null,
      entregas: [fields({}), fields({ direccionEntrega: "casa 14", nombreCliente: "Ana Ruiz", telefonoCliente: "3001234567" })],
    });
    assert.equal(merged.entregas.length, 1);
    assert.equal(merged.entregas[0].direccionEntrega, "Cra 98 # 45-30, Valle del Lili");
    assert.equal(merged.entregas[0].detalleDireccion, "casa 14");
  });

  it("tampoco sobrescribe la dirección de su misma entrega", () => {
    const merged = mergeTripFields(draftWith(pin()), { origenRestaurante: null, entregas: [fields({ direccionEntrega: "Torre 4 apto 902" })] });
    assert.equal(merged.entregas[0].direccionEntrega, ALMENDROS);
    assert.equal(merged.entregas[0].detalleDireccion, "Torre 4 apto 902");
  });

  it("la puerta repetida en las notas no se guarda como nota", () => {
    const merged = mergeTripFields(draftWith(pin()), {
      origenRestaurante: null,
      entregas: [fields({ ...MARTA, notas: "Para Torre 4 apto 902" })],
    });
    assert.equal(merged.entregas[0].notas, null);
    const kept = mergeTripFields(draftWith(pin()), { origenRestaurante: null, entregas: [fields({ ...MARTA, notas: "Dejar en portería" })] });
    assert.equal(kept.entregas[0].notas, "Dejar en portería");
  });

  it("una dirección con vía o conjunto sigue siendo dirección", () => {
    const merged = mergeTripFields(draftWith(), {
      origenRestaurante: null,
      entregas: [fields({ direccionEntrega: "Torre 2 del Conjunto Los Pinos, Cl 5 # 10-20" }), fields({ direccionEntrega: "Local 3, Cra 50 # 10-20" })],
    });
    assert.deepEqual(
      merged.entregas.map((d) => d.direccionEntrega),
      ["Torre 2 del Conjunto Los Pinos, Cl 5 # 10-20", "Local 3, Cra 50 # 10-20"],
    );
  });

  it("la dirección del pin reescrita en otro orden se conserva, con su punto", () => {
    const merged = mergeTripFields(draftWith(pin()), {
      origenRestaurante: null,
      entregas: [fields({ direccionEntrega: "Cl. 15 Nte. #8, Conjunto Residencial Los Almendros, Cali", ...MARTA })],
    });
    assert.equal(merged.entregas[0].direccionEntrega, ALMENDROS);
    assert.equal(merged.entregas[0].direccionUbicada, ALMENDROS, "no se vuelve a buscar en el mapa");
  });

  it("una dirección corregida sí cambia", () => {
    const merged = mergeTripFields(draftWith(pin()), { origenRestaurante: null, entregas: [fields({ direccionEntrega: "Cl 15 Nte # 8-45, Santa Mónica" })] });
    assert.equal(merged.entregas[0].direccionEntrega, "Cl 15 Nte # 8-45, Santa Mónica");
  });

  it("una entrega que el modelo olvide no se pierde", () => {
    const merged = mergeTripFields(draftWith(pin(), pin("Cra 98 # 45-30")), { origenRestaurante: null, entregas: [fields({ nombreCliente: "Ana" })] });
    assert.equal(merged.entregas.length, 2);
  });
});

describe("removeDeliveries", () => {
  it("«solo es 1» con el pin en una y los datos en otra deja una sola, completa", () => {
    const { draft, removed } = removeDeliveries(draftWith(pin(), { ...pin(), ...MARTA }), [2]);
    assert.equal(removed, true);
    assert.equal(draft.entregas.length, 1);
    assert.equal(draft.entregas[0].nombreCliente, "Marta Ríos");
    assert.equal(draft.entregas[0].listoEnMinutos, 10);
  });

  it("quita la que pide y deja las demás como estaban", () => {
    const pance = pin("Cra 105 # 14-30, Pance");
    const { draft } = removeDeliveries(draftWith(pin(), pance, pin("Cra 98 # 45-30")), [2]);
    assert.deepEqual(
      draft.entregas.map((d) => d.direccionEntrega),
      [ALMENDROS, "Cra 98 # 45-30"],
    );
    assert.equal(draft.entregas[0].nombreCliente, null);
  });

  it("nunca quita todas ni posiciones que no existen", () => {
    const base = draftWith(pin(), pin("Cra 98 # 45-30"));
    assert.equal(removeDeliveries(base, [1, 2]).removed, false);
    assert.equal(removeDeliveries(base, [0, 3, 1.5]).removed, false);
    assert.equal(removeDeliveries(base, []).draft, base);
  });

  it("no cambia el borrador que recibe", () => {
    const base = draftWith(pin(), { ...pin(), ...MARTA });
    removeDeliveries(base, [2]);
    assert.equal(base.entregas.length, 2);
    assert.equal(base.entregas[0].nombreCliente, null);
  });
});

describe("datáfono y tarjeta", () => {
  it("«datáfono», «lleve datáfono» y «paga con tarjeta» son pago con datáfono", () => {
    assert.equal(mentionsCardOnDelivery("lleve datáfono"), true);
    assert.equal(mentionsCardOnDelivery("Llevar datafono por favor"), true);
    assert.equal(mentionsCardOnDelivery("el cliente paga con tarjeta"), true);
    assert.equal(mentionsCardOnDelivery("crédito o débito"), true);
  });

  it("lo que ya está pagado con tarjeta no lo es", () => {
    assert.equal(mentionsCardOnDelivery("ya está pagado con tarjeta"), false);
    assert.equal(mentionsCardOnDelivery("pagó con tarjeta por la página"), false);
    assert.equal(mentionsCardOnDelivery("pago en efectivo, billete de 50"), false);
  });

  it("una entrega leída como transferencia pasa a datáfono si el mensaje lo dice", () => {
    const [e] = fixPaymentMethod([fields({ metodoPago: "transferencia" })], "paga con tarjeta, lleve datáfono");
    assert.equal(e.metodoPago, "datafono");
  });

  it("una sola entrega sin método también; con varias, la que no dijo nada se queda sin método", () => {
    assert.equal(fixPaymentMethod([fields({ metodoPago: null })], "lleve datáfono")[0].metodoPago, "datafono");
    const two = fixPaymentMethod([fields({ metodoPago: null }), fields({ metodoPago: "efectivo" })], "lleve datáfono");
    assert.deepEqual(two.map((e) => e.metodoPago), [null, "efectivo"]);
  });

  it("sin mencionarlo no se toca nada", () => {
    const [e] = fixPaymentMethod([fields({ metodoPago: "transferencia" })], "ya está pagado por Nequi");
    assert.equal(e.metodoPago, "transferencia");
  });
});

describe("ambiguousAddress: sin tipo de vía se confirma", () => {
  it("«la 42 con 83» o «42 # 83-15» no dicen si es calle o carrera", () => {
    for (const a of ["la 42 con 83", "42 # 83-15", "La 42 con 83E-15", "760004, Cali"]) assert.equal(ambiguousAddress(a), true, a);
  });

  it("con el tipo de vía pegado al número o mal escrito, no se pregunta de más", () => {
    for (const a of ["cra97#45-11 loc 102", "Carerra 98 # 42-55", "cll 48bis 92-27", "kra 95a 42 141", "Kr 91 # 34 - 110", "cale 5 # 40-20", "cl.42 #81-15"]) {
      assert.equal(ambiguousAddress(a), false, a);
    }
  });

  it("un lugar con nombre y sin número de calle no es dudoso", () => {
    for (const a of ["Clínica Farallones", "Unicentro local 12", "Conjunto Bosques del Lili, torre 3"]) assert.equal(ambiguousAddress(a), false, a);
  });

  it("una palabra que empieza como un tipo de vía no cuenta como tipo de vía", () => {
    assert.equal(ambiguousAddress("Callejón 4 casa 2"), true);
  });
});

describe("isStaleDraft: borradores viejos expiran", () => {
  const now = new Date("2026-11-18T19:30:00Z");

  it("descarta un borrador sin actividad tras DRAFT_TTL_MS", () => {
    const old = new Date(now.getTime() - DRAFT_TTL_MS - 60_000).toISOString();
    assert.equal(isStaleDraft({ ...emptyDraft(), entregas: [emptyDelivery()], actualizadoEn: old }, now), true);
    assert.equal(isStaleDraft({ ...emptyDraft(), entregas: [{ ...emptyDelivery(), listoDesde: old }] }, now), true);
  });

  it("conserva un borrador reciente o con consulta abierta al asesor", () => {
    const recent = new Date(now.getTime() - 10 * 60_000).toISOString();
    const old = new Date(now.getTime() - DRAFT_TTL_MS - 60_000).toISOString();
    assert.equal(isStaleDraft({ ...emptyDraft(), entregas: [emptyDelivery()], actualizadoEn: recent }, now), false);
    assert.equal(
      isStaleDraft({ ...emptyDraft(), entregas: [emptyDelivery()], actualizadoEn: old, consultaAsesor: { entregas: [0], desde: old } }, now),
      false,
    );
  });
});

describe("shouldStaySilentAfterQuote", () => {
  it("calla solo tras haber dado ya la cotización y ante un «ok»/«gracias» neutro", () => {
    assert.equal(
      shouldStaySilentAfterQuote({ hadPriceBefore: true, priceChanged: false, progressed: false, query: null, intent: null, text: "gracias" }),
      true,
    );
  });

  it("no calla en la primera consulta, ni si pregunta cobertura, ni ante un saludo", () => {
    assert.equal(
      shouldStaySilentAfterQuote({ hadPriceBefore: false, priceChanged: false, progressed: false, query: "cobertura", intent: "cotizar", text: "tienen servicio hasta palmira?" }),
      false,
    );
    assert.equal(
      shouldStaySilentAfterQuote({ hadPriceBefore: true, priceChanged: false, progressed: false, query: "cobertura", intent: null, text: "llegan allá?" }),
      false,
    );
    assert.equal(
      shouldStaySilentAfterQuote({ hadPriceBefore: true, priceChanged: false, progressed: false, query: null, intent: null, text: "Hola.." }),
      false,
    );
  });
});

describe("saysNotAUnit y notResidential: torre y apto donde no aplica (pruebas del 2/12)", () => {
  it("«Casa» a secas, «es una clínica», «no lleva torre» dicen que no es una unidad", () => {
    for (const t of ["Casa", "casa.", "Es una casa", "No hay torre y apartamento, es una clínica", "no lleva torre", "es una universidad"]) assert.equal(saysNotAUnit(t), true, t);
    for (const t of ["Casa 14", "Torre 1-202", "casa campestre los pinos 3", "no se"]) assert.equal(saysNotAUnit(t), false, t);
  });

  it("una clínica o una universidad no es de vivienda; un conjunto sí", () => {
    for (const a of ["Clínica Los Robles, entrada de urgencias", "Universidad Autónoma, portería 3", "Centro Comercial Jardín Plaza"]) assert.equal(notResidential(a), true, a);
    for (const a of ["Conjunto Residencial Los Almendros", "Calle 5 # 10-20", "Unidad Las Palmas"]) assert.equal(notResidential(a), false, a);
  });
});

describe("dropLastOf: «ya ese no» quita la última entrega (2/12)", () => {
  const two = [{}, {}];
  it("las formas de decirlo", () => {
    for (const t of ["Ya ese no", "ese no", "Esa ya no", "el último no", "quita ese", "bórrame el último", "no, ese no"]) assert.deepEqual(dropLastOf(t, two), [2], t);
  });
  it("con una sola entrega, u otra frase, no", () => {
    assert.deepEqual(dropLastOf("Ya ese no", [{}]), []);
    for (const t of ["ese no es el teléfono, es 3001234567", "no cancelalo", "ya no gracias"]) assert.deepEqual(dropLastOf(t, two), [], t);
  });
});

describe("missingFields: la puerta sin número no basta (3/12)", () => {
  const base = { ...emptyDelivery(), direccionEntrega: "Carrera 9A # 8-76, Conjunto Los Pinos", nombreCliente: "Ana", telefonoCliente: "3001234567", listoEnMinutos: 10 };
  it("«Torre» sola pide la torre y el apartamento", () => {
    assert.ok(missingFields({ ...base, detalleDireccion: "Torre" }, DEFAULT_REQUIRED_FIELDS).includes("detalleDireccion"));
  });
  it("con número, o la portería, está completa", () => {
    for (const door of ["Torre 3 apto 702", "C202", "Portería"]) assert.ok(!missingFields({ ...base, detalleDireccion: door, esConjunto: true }, DEFAULT_REQUIRED_FIELDS).includes("detalleDireccion"), door);
  });
});

describe("foldPieces: un pedido de texto partido en dos (12/12)", () => {
  it("el barrio suelto que nombra el mismo lugar va con la dirección con número", () => {
    const out = foldPieces([fields({ direccionEntrega: "Calle 45 # 83d-37", barrio: "El Caney" }), fields({ direccionEntrega: "Parques del Caney" })]);
    assert.equal(out.length, 1);
    assert.equal(out[0].direccionEntrega, "Calle 45 # 83d-37, Parques del Caney");
  });

  it("el conjunto sin cliente va con la única entrega que trae al cliente", () => {
    const out = foldPieces([fields({ direccionEntrega: "Cra 96 # 53-172", telefonoCliente: "3001234567", nombreCliente: "Ana" }), fields({ direccionEntrega: "Avril Santa Catalina", detalleDireccion: "apto 104" })]);
    assert.equal(out.length, 1);
    assert.equal(out[0].direccionEntrega, "Cra 96 # 53-172, Avril Santa Catalina");
    assert.equal(out[0].detalleDireccion, "apto 104");
  });

  it("dos direcciones con número, dos barrios o un barrio con su propio cliente siguen separados", () => {
    assert.equal(foldPieces([fields({ direccionEntrega: "Calle 5 # 10-20" }), fields({ direccionEntrega: "Cra 80 # 2-15" })]).length, 2);
    assert.equal(foldPieces([fields({ direccionEntrega: "Ciudad Jardín" }), fields({ direccionEntrega: "Pance" })]).length, 2);
    assert.equal(
      foldPieces([fields({ direccionEntrega: "Calle 5 # 10-20", telefonoCliente: "3001112233" }), fields({ direccionEntrega: "Pance", telefonoCliente: "3004445566" })]).length,
      2,
    );
    assert.equal(foldPieces([fields({ direccionEntrega: "Calle 5 # 10-20", barrio: "San Fernando" }), fields({ direccionEntrega: "Pance" })]).length, 2);
  });
});

describe("isUsablePhone", () => {
  it("acepta un celular de Colombia completo y uno de otro país con su indicativo", () => {
    for (const phone of ["3001234567", "573001234567", "4915123456789", "+49 1512 3456789", "13055550101"]) assert.equal(isUsablePhone(phone), true, phone);
  });

  it("rechaza lo que le falta o le sobra un dígito", () => {
    for (const phone of ["300123456", "30012345671", "123", "57300123"]) assert.equal(isUsablePhone(phone), false, phone);
  });

  it("con el «+» vale el de cualquier país, aunque sin él parezca un celular con un dígito de más", () => {
    for (const phone of ["+357 96 123456", "+31612345678", "+4512345678", "+306912345678"]) assert.equal(isUsablePhone(phone), true, phone);
    for (const phone of ["35796123456", "31612345678", "+57300123", "+30012345671", "+123"]) assert.equal(isUsablePhone(phone), false, phone);
  });

  it("withForeignPlus: recupera el «+» del mensaje, de lo ya anotado o porque dicen que es extranjero", () => {
    assert.equal(withForeignPlus("35796123456", "+357 96-123456"), "+35796123456");
    assert.equal(withForeignPlus("35796123456", "Ana\n+35796123456\n3001234567"), "+35796123456");
    assert.equal(withForeignPlus("35796123456", "20 minutos", ["+35796123456"]), "+35796123456");
    assert.equal(withForeignPlus("35796123456", "sí, es extranjero"), "+35796123456");
    assert.equal(withForeignPlus("35796123456", "no es extranjero"), "35796123456");
    assert.equal(withForeignPlus("35796123456", "35796123456"), "35796123456");
    assert.equal(withForeignPlus("3001234567", "+573001234567, el cliente es extranjero"), "3001234567");
    assert.equal(withForeignPlus("4915123456789", "+49 1512 3456789"), "4915123456789");
  });

  it("un pedido con teléfono extranjero ya no pide el teléfono completo", () => {
    const d = { ...emptyDelivery(), direccionEntrega: "Calle 13b # 85c-9", telefonoCliente: "4915123456789", listoEnMinutos: 20 };
    assert.deepEqual(missingFields(d, ["direccionEntrega", "telefonoCliente", "listoEnMinutos"]), []);
  });
});

describe("cleanCustomerName: una palabra suelta no es un nombre", () => {
  it("«Esta» (de «Esta en 10 minutos») y «Ayuda» no son nombres", () => {
    for (const name of ["Esta", "esta", "Está", "Ayuda", "listo", "Ya", "Efectivo", "Nequi", "Datáfono", "Pagado", "Ya pagado", "Hola", "Puedes pasar", "Pasar", "puedes pasar en 25min", "Recojan en 20 minutos"]) {
      assert.equal(cleanCustomerName(name), null, name);
    }
  });
  it("un nombre de verdad se queda", () => {
    for (const name of ["Marta Ríos", "Estafany", "Ayala", "Lorena", "Juan José Rueda", "Yaneth", "Pasarela Ruiz", "Paz"]) {
      assert.equal(cleanCustomerName(name), name, name);
    }
  });
  it("vacío es sin nombre", () => {
    assert.equal(cleanCustomerName(null), null);
    assert.equal(cleanCustomerName("  "), null);
  });
});

describe("notADeliveryAddress: la puerta o «recoger en el punto» no se busca en el mapa", () => {
  it("portería y recoger en el local no son direcciones", () => {
    assert.deepEqual(notADeliveryAddress("Portería"), { not: true, door: "Portería" });
    assert.deepEqual(notADeliveryAddress("Es para portería"), { not: true, door: "Portería" });
    assert.deepEqual(notADeliveryAddress("recepción"), { not: true, door: "Recepción" });
    assert.deepEqual(notADeliveryAddress("Recoger en el Punto"), { not: true, door: null });
    assert.deepEqual(notADeliveryAddress("para llevar"), { not: true, door: null });
  });
  it("una dirección de verdad no", () => {
    for (const a of ["Calle 10 # 5-20", "Conjunto Portería Real", "Casa Blanca", "Cra 5 # 4-3 portería", null, ""]) assert.equal(notADeliveryAddress(a).not, false, String(a));
  });
});

describe("isAbandonedSummary: el resumen que nadie confirmó (Corner, 18/12)", () => {
  const at = (iso: string) => new Date(`2026-12-18T${iso}:00-05:00`);
  const shown = { ...emptyDraft(), etapa: "cotizado" as const, resumenMostrado: "Por favor confírmame…", actualizadoEn: at("21:43").toISOString(), entregas: [emptyDelivery()] };
  it("a los 10 min sin confirmar, sí", () => {
    assert.equal(isAbandonedSummary(shown, at("22:23")), true);
    assert.equal(isAbandonedSummary(shown, at("21:55")), true);
  });
  it("recién mostrado, no: el restaurante puede estar mandando otro pedido seguido", () => {
    assert.equal(isAbandonedSummary(shown, at("21:46")), false);
  });
  it("sin resumen mostrado o con una consulta a la central abierta, no", () => {
    assert.equal(isAbandonedSummary({ ...shown, resumenMostrado: null }, at("22:23")), false);
    assert.equal(isAbandonedSummary({ ...shown, consultaAsesor: { entregas: [0], desde: at("21:44").toISOString(), razon: "x" } }, at("22:23")), false);
  });
});
