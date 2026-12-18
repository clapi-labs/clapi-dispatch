import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ceilToFiveMin, LATE_GRACE_MIN, minutesPastPromise, pickupPromise, promiseGotMuchWorse, promiseGotWorse } from "./pickup-promise";

/** El tiempo que se le dice al restaurante antes de confirmar (#160). */
describe("pickupPromise", () => {
  const ok = (minutes: number, food = false) => ({ kind: "ok", minutes, food });

  it("máximo 10 solo con la moto libre y 7 min o menos", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 4, free: true, readyInMin: 0 }), ok(10));
    assert.deepEqual(pickupPromise({ arrivalMin: 7, free: true, readyInMin: 0 }), ok(10));
    // Ocupada, aunque llegue en 4: no estamos tan seguros.
    assert.deepEqual(pickupPromise({ arrivalMin: 4, free: false, readyInMin: 0 }), ok(15));
  });

  it("de 7 a 15 se dice 10 - 15", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 9, free: true, readyInMin: 0 }), ok(15));
    assert.deepEqual(pickupPromise({ arrivalMin: 15, free: false, readyInMin: 0 }), ok(15));
  });

  it("de ahí en adelante, redondeado hacia arriba a 5, hasta 40", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 15.2, free: false, readyInMin: 0 }), ok(20));
    assert.deepEqual(pickupPromise({ arrivalMin: 27, free: false, readyInMin: 0 }), ok(30));
    assert.deepEqual(pickupPromise({ arrivalMin: 40, free: false, readyInMin: 0 }), ok(40));
  });

  it("la comida en preparación cuenta: no se promete antes de que esté lista", () => {
    // Lista en 12 y la moto a 3: la moto llega para cuando esté, dentro de 10 - 15.
    assert.deepEqual(pickupPromise({ arrivalMin: 3, free: true, readyInMin: 12 }), ok(15));
  });

  it("si la comida tarda más de 15 y más que la moto, para cuando esté lista", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 8, free: true, readyInMin: 25 }), ok(25, true));
    // Un pedido programado no se rechaza por la comida.
    assert.deepEqual(pickupPromise({ arrivalMin: 8, free: true, readyInMin: 60 }), ok(60, true));
  });

  it("si la moto tarda más que la comida, manda la moto", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 33, free: false, readyInMin: 20 }), ok(35));
  });

  it("pasado 40 no se recibe, y vuelve en lo que falta para bajar de 40, entre 10 y 20", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 52, free: false, readyInMin: 0 }), { kind: "full", retryMin: 15 });
    assert.deepEqual(pickupPromise({ arrivalMin: 41, free: false, readyInMin: 0 }), { kind: "full", retryMin: 10 });
    assert.deepEqual(pickupPromise({ arrivalMin: 75, free: false, readyInMin: 0 }), { kind: "full", retryMin: 20 });
  });

  it("con la comida lista en más de 40, la moto tiene hasta entonces (16/12)", () => {
    assert.deepEqual(pickupPromise({ arrivalMin: 74.4, free: false, readyInMin: 90 }), ok(90, true));
    assert.deepEqual(pickupPromise({ arrivalMin: 45, free: false, readyInMin: 50 }), ok(50, true));
    // Si llega después de que esté lista y pasados los 40, no se recibe.
    assert.deepEqual(pickupPromise({ arrivalMin: 102, free: false, readyInMin: 90 }), { kind: "full", retryMin: 15 });
  });
});

describe("promiseGotWorse", () => {
  const ok = (minutes: number) => ({ kind: "ok" as const, minutes, food: false });

  it("empeora si sube de rango o ya no se puede", () => {
    assert.equal(promiseGotWorse(ok(15), ok(20)), true);
    assert.equal(promiseGotWorse(ok(15), { kind: "full", retryMin: 10 }), true);
  });

  it("igual o mejor no empeora", () => {
    assert.equal(promiseGotWorse(ok(15), ok(15)), false);
    assert.equal(promiseGotWorse(ok(20), ok(10)), false);
  });
});

describe("promiseGotMuchWorse (12/12)", () => {
  const ok = (minutes: number) => ({ kind: "ok" as const, minutes, food: false });

  it("subir un rango no obliga a confirmar otra vez; más, o ya no se puede, sí", () => {
    assert.equal(promiseGotMuchWorse(ok(15), ok(20)), false);
    assert.equal(promiseGotMuchWorse(ok(10), ok(15)), false);
    assert.equal(promiseGotMuchWorse(ok(15), ok(25)), true);
    assert.equal(promiseGotMuchWorse(ok(15), { kind: "full", retryMin: 10 }), true);
    assert.equal(promiseGotMuchWorse(ok(20), ok(15)), false);
  });
});

describe("la hora prometida y qué tan tarde va", () => {
  const promised = new Date("2026-12-18T12:15:00-05:00");
  const after = (min: number) => new Date(promised.getTime() + min * 60_000);

  it("se pasa solo si excede el margen: hasta 5 min de más no es tarde", () => {
    assert.equal(minutesPastPromise(promised, after(-10)), 0);
    assert.equal(minutesPastPromise(promised, after(0)), 0);
    assert.equal(minutesPastPromise(promised, after(LATE_GRACE_MIN)), 0);
    assert.equal(minutesPastPromise(promised, after(LATE_GRACE_MIN + 1)), LATE_GRACE_MIN + 1);
    assert.equal(minutesPastPromise(promised, after(11)), 11);
  });

  it("la hora nueva se redondea hacia arriba de a 5 minutos", () => {
    assert.equal(ceilToFiveMin(new Date("2026-12-18T12:31:00-05:00")).toISOString(), new Date("2026-12-18T12:35:00-05:00").toISOString());
    assert.equal(ceilToFiveMin(new Date("2026-12-18T12:30:00-05:00")).toISOString(), new Date("2026-12-18T12:30:00-05:00").toISOString());
  });
});
