import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { allocationPhase, attributeTurn, correctedFields, equalShares, expectedPriceKeys, openAiTokens, priceUnit, validatePrice, waBillable } from "./metering";
import { distribution, emptyDay, peakHour, percentile, sumUsage, toCsv } from "./usage-stats";

describe("attributeTurn: de quién es un turno", () => {
  const turn = { created: [], mentioned: [], keyBefore: null, keyAfter: null, draftTouched: false, detached: false };

  it("si creó viajes, es de ellos, aunque hable de otros", () => {
    assert.deepEqual(attributeTurn({ ...turn, created: [7, 8], mentioned: [3], keyBefore: "a" }), { trips: [7, 8] });
  });
  it("un «gracias» suelto no es de nadie, ni con un pedido a medio armar", () => {
    assert.equal(attributeTurn({ ...turn, keyBefore: "a", keyAfter: "a", detached: true }), null);
  });
  it("si movió el pedido que se arma, es de ese pedido, aunque nombre un viaje", () => {
    assert.deepEqual(attributeTurn({ ...turn, keyAfter: "a", draftTouched: true, mentioned: [3] }), { orderKey: "a" });
  });
  it("si solo habló de viajes que ya existen, es de ellos, aunque haya otro a medio armar", () => {
    assert.deepEqual(attributeTurn({ ...turn, mentioned: [3], keyBefore: "a", keyAfter: "a" }), { trips: [3] });
  });
  it("el que abandona su pedido sigue en la clave de ese pedido", () => {
    assert.deepEqual(attributeTurn({ ...turn, keyBefore: "a" }), { orderKey: "a" });
  });
  it("sin pedido ni viajes, es gasto sin servicio", () => {
    assert.equal(attributeTurn(turn), null);
  });
});

describe("el reparto", () => {
  it("las partes siempre suman 1", () => {
    for (const n of [1, 2, 3, 6, 7, 11]) {
      const shares = equalShares(n);
      assert.equal(shares.length, n);
      assert.ok(Math.abs(shares.reduce((a, b) => a + b, 0) - 1) < 1e-15, `${n} partes`);
    }
    assert.deepEqual(equalShares(0), []);
  });
  it("es posventa solo si el viaje ya había terminado cuando empezó el turno", () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 10, 20, minute));
    assert.equal(allocationPhase(null, at(5)), "service");
    assert.equal(allocationPhase(at(6), at(5)), "service");
    assert.equal(allocationPhase(at(4), at(5)), "postsale");
  });
});

describe("lo que reportan Meta y OpenAI", () => {
  it("Meta: manda `type`; `billable` solo si no viene", () => {
    assert.equal(waBillable({ type: "regular", category: "utility" }), true);
    assert.equal(waBillable({ type: "free_customer_service", billable: true }), false);
    assert.equal(waBillable({ type: "free_entry_point" }), false);
    assert.equal(waBillable({ billable: true }), true);
    assert.equal(waBillable({ category: "service" }), null);
    assert.equal(waBillable(undefined), null);
  });
  it("OpenAI: los tokens de la caché salen de los de entrada", () => {
    assert.deepEqual(openAiTokens({ usage: { prompt_tokens: 6000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 4000 } } }), {
      inputTokens: 2000,
      cachedTokens: 4000,
      outputTokens: 200,
    });
    assert.deepEqual(openAiTokens({ usage: { prompt_tokens: 10, completion_tokens: 2 } }), { inputTokens: 10, cachedTokens: 0, outputTokens: 2 });
    for (const body of [null, {}, { usage: null }, { usage: { prompt_tokens: "6000", completion_tokens: 1 } }]) assert.equal(openAiTokens(body), null);
  });
});

describe("correctedFields: cuándo el restaurante corrigió un dato", () => {
  it("un valor por otro distinto", () => {
    assert.deepEqual(correctedFields({ telefonoCliente: "3000000001", valorACobrar: 20000 }, { telefonoCliente: "3000000002", valorACobrar: 25000 }), [
      "telefonoCliente",
      "valorACobrar",
    ]);
  });
  it("dar un dato que faltaba, completarlo o escribirlo distinto no es corregir", () => {
    assert.deepEqual(correctedFields({ nombreCliente: null }, { nombreCliente: "Ana" }), []);
    assert.deepEqual(correctedFields({ direccionEntrega: "Calle 5" }, { direccionEntrega: "Calle 5 # 38-10" }), []);
    assert.deepEqual(correctedFields({ nombreCliente: "JOSÉ  pérez" }, { nombreCliente: "Jose Perez" }), []);
  });
});

describe("los precios", () => {
  it("solo existen las claves conocidas", () => {
    for (const key of ["wa:service", "openai:gpt-4o-mini:cached", "google:route", "google:geocode:free", "fx:usd_cop"]) assert.ok(priceUnit(key), key);
    for (const key of ["", "wa:", "openai:gpt-4o-mini", "openai:x:otro", "google:otro", "constructor", "toString"]) assert.equal(priceUnit(key), null, key);
  });
  it("valida el valor", () => {
    assert.deepEqual(validatePrice({ key: " wa:service ", value: 0 }), { key: "wa:service", value: 0 });
    for (const value of [-1, NaN, Infinity, "5", null, undefined]) assert.ok("error" in validatePrice({ key: "wa:service", value }), String(value));
    assert.ok("error" in validatePrice({ key: "fx:usd_cop", value: 0 }));
    assert.ok("error" in validatePrice({ key: "google:route:free", value: 1.5 }));
    assert.ok("error" in validatePrice({ key: "inventada", value: 1 }));
    assert.ok("error" in validatePrice(null));
  });
  it("pide los de los modelos y categorías que ya se usaron", () => {
    const keys = expectedPriceKeys({ categories: ["authentication", "service"], models: ["gpt-4o-mini"] });
    for (const key of ["wa:authentication", "wa:utility", "openai:gpt-4o-mini:output", "fx:usd_cop"]) assert.ok(keys.includes(key), key);
    assert.equal(new Set(keys).size, keys.length);
  });
});

describe("las cuentas del reporte", () => {
  it("promedio, mediana y 90 %, sin contar los que no tienen dato", () => {
    assert.deepEqual(distribution([1, null, 2, 3, 4]), { count: 4, average: 2.5, median: 2.5, p90: percentile([1, 2, 3, 4], 0.9) });
    assert.deepEqual(distribution([null]), { count: 0, average: null, median: null, p90: null });
    assert.equal(percentile([10], 0.9), 10);
    assert.equal(percentile([0, 10], 0.9), 9);
  });
  it("suma campo por campo", () => {
    const sum = sumUsage([{ billed: 1, waUsd: 0.5 }, { billed: 0.5 }, {}]);
    assert.equal(sum.billed, 1.5);
    assert.equal(sum.waUsd, 0.5);
    assert.equal(sum.openaiCalls, 0);
  });
  it("la hora más cargada es la de más servicios; si empatan, la de más mensajes", () => {
    const { hours } = emptyDay("2026-12-01");
    assert.equal(peakHour(hours), null);
    Object.assign(hours[9], { sent: 50 });
    Object.assign(hours[12], { created: 2, sent: 5 });
    Object.assign(hours[19], { created: 2, sent: 4, received: 3 });
    assert.deepEqual(peakHour(hours), { hour: 19, created: 2, messages: 7 });
  });
  it("CSV: coma decimal, comillas y sin fórmulas", () => {
    const csv = toCsv(["a", "b"], [[1.5, "x;y"], [100, '=SUMA("A1")'], [null, "ñ"]]);
    assert.equal(csv.charCodeAt(0), 0xfeff);
    assert.deepEqual(csv.slice(1).split("\r\n"), ["a;b", '1,5;"x;y"', `100;"'=SUMA(""A1"")"`, ";ñ", ""]);
  });
});
