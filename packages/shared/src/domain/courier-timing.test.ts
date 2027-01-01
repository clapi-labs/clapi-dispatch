import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { aboutMinutes, clockCounter, TIMING, timingView, travelMinutes, type StepTiming } from "./courier-timing";

/**
 * El reloj del domiciliario: en cuánto, más o menos, debería estar allá, y un
 * contador de cuánto lleva en el paso, del mismo color (docs/APP-MOTORIZADOS.md,
 * «A tiempo o atrasado»). Sin horas exactas.
 */

const NOW = new Date("2026-12-17T16:30:00Z");
const inMin = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
const pickup = (over: Partial<StepTiming> = {}): StepTiming => ({ stop: "pickup", target: inMin(10), travelMin: 5, since: inMin(-2), arrivedAt: null, waitingSince: null, ...over });
const delivery = (over: Partial<StepTiming> = {}): StepTiming => ({ ...pickup(over), stop: "delivery", ...over });

describe("medidas", () => {
  it("el viaje como el engine: 1 km son ~3,1 min", () => {
    const a = { lat: 3.4, lng: -76.5 };
    assert.ok(Math.abs(travelMinutes(a, { lat: 3.4 + 1 / 111.2, lng: -76.5 }) - 3.12) < 0.05);
  });

  it("el contador: minutos y segundos, y horas si pasa de una", () => {
    assert.equal(clockCounter(0), "00:00");
    assert.equal(clockCounter((6 * 60 + 32) * 1000), "06:32");
    assert.equal(clockCounter((64 * 60 + 10) * 1000), "1:04:10");
  });

  it("los minutos van hacia arriba y de a 5 desde los 10, siempre «aprox.»", () => {
    assert.equal(aboutMinutes(0.2), "aprox. 1 min");
    assert.equal(aboutMinutes(6.1), "aprox. 7 min");
    assert.equal(aboutMinutes(11), "aprox. 15 min");
  });
});

describe("nunca una hora exacta", () => {
  it("ningún texto lleva «a. m.» ni «p. m.»", () => {
    const cases: [StepTiming, Parameters<typeof timingView>[1]][] = [
      [pickup({ target: inMin(30) }), "unread"],
      [pickup({ target: inMin(6) }), "read"],
      [pickup(), "going"],
      [pickup({ target: inMin(-8) }), "going"],
      [delivery(), "carrying"],
    ];
    for (const [t, phase] of cases) {
      const v = timingView(t, phase, NOW)!;
      assert.doesNotMatch(`${v.title} ${v.detail ?? ""}`, /[ap]\. m\./);
    }
  });
});

describe("antes de salir a recoger", () => {
  it("con tiempo de sobra: en cuánto salir, contra la hora prometida y con colchón", () => {
    // 20 − 5 de viaje − 2 de colchón: sale en 13 min.
    const v = timingView(pickup({ target: inMin(20), travelMin: 5 }), "unread", NOW)!;
    assert.equal(v.tone, "ok");
    assert.equal(v.title, "A tiempo");
    assert.equal(v.detail, "Sal en aprox. 15 min");
    assert.equal(v.elapsed, "02:00");
    assert.equal(v.elapsedLabel, "desde que te llegó");
  });

  it("ya es hora: se le dice con calma y el borde pulsa", () => {
    const v = timingView(pickup({ target: inMin(6), travelMin: 5 }), "read", NOW)!;
    assert.equal(v.tone, "go");
    assert.equal(v.title, "Ya es hora de salir");
    assert.equal(v.blink, true);
  });

  it("ni saliendo ya llega dentro del margen: «Sal ya»", () => {
    const v = timingView(pickup({ target: inMin(2), travelMin: 2 + TIMING.graceMin + 3 }), "unread", NOW)!;
    assert.equal(v.tone, "late");
    assert.equal(v.title, "Vas un poco tarde");
    assert.equal(v.detail, "Sal ya: te están esperando");
  });
});

describe("el margen del domiciliario", () => {
  it("quien sale cuando se le dice y el cálculo se queda corto unos minutos sigue en verde", () => {
    // Sale justo con el colchón (llegaría 2 min antes) y la calle le cuesta 4 min más: llega 2 min después de la promesa.
    const v = timingView(pickup({ target: inMin(9), travelMin: 11 }), "going", NOW)!;
    assert.equal(v.tone, "ok");
    assert.equal(v.blink, false);
  });

  it(`lo que se le dice ya cuenta los ${TIMING.graceMin} min: con la promesa en 5 min, ${aboutMinutes(5 + TIMING.graceMin)}`, () => {
    assert.equal(timingView(pickup({ target: inMin(5), travelMin: 3 }), "going", NOW)!.detail, `Deberías llegar al restaurante en ${aboutMinutes(5 + TIMING.graceMin)}`);
  });

  it("pasada la promesa pero dentro del margen: todavía en verde", () => {
    const v = timingView(pickup({ target: inMin(-2), travelMin: 1 }), "going", NOW)!;
    assert.equal(v.tone, "ok");
    assert.equal(v.title, "A tiempo");
    assert.equal(v.detail, `Deberías llegar al restaurante en ${aboutMinutes(-2 + TIMING.graceMin)}`);
  });
});

describe("en camino", () => {
  it("con tiempo: en cuánto debería llegar y el contador en verde", () => {
    const v = timingView(pickup({ target: inMin(10), travelMin: 6 }), "going", NOW)!;
    assert.equal(v.tone, "ok");
    assert.equal(v.title, "A tiempo");
    assert.equal(v.detail, "Deberías llegar al restaurante en aprox. 15 min");
    assert.equal(v.elapsedLabel, "en camino");
  });

  it("más allá del margen: rojo suave y el borde pulsa; quieto, se le dice", () => {
    const v = timingView(pickup({ target: inMin(5), travelMin: 5 + TIMING.graceMin + 4 }), "going", NOW, false)!;
    assert.equal(v.tone, "late");
    assert.equal(v.title, "Vas un poco tarde");
    assert.equal(v.note, "No te estás moviendo");
    assert.equal(v.blink, true);
  });

  it(`más de ${TIMING.veryLateMin} min sobre el margen: el único caso fuerte`, () => {
    const over = (m: number) => timingView(pickup({ target: inMin(0), travelMin: TIMING.graceMin + m }), "going", NOW)!.tone;
    assert.equal(over(TIMING.veryLateMin + 2), "urgent");
    assert.equal(timingView(pickup({ target: inMin(0), travelMin: TIMING.graceMin + TIMING.veryLateMin + 2 }), "going", NOW)!.title, "Vas tarde");
    assert.equal(over(TIMING.veryLateMin), "late");
  });

  it("pasada la hora con margen: «Ya deberías estar en el restaurante»", () => {
    const v = timingView(pickup({ target: inMin(-TIMING.graceMin - 4), travelMin: 2 }), "going", NOW)!;
    assert.equal(v.detail, "Ya deberías estar en el restaurante");
    assert.equal(v.tone, "late");
  });

  it("sin GPS cuenta solo el tiempo que le queda", () => {
    assert.equal(timingView(pickup({ target: inMin(8), travelMin: null }), "going", NOW)!.tone, "ok");
    assert.equal(timingView(pickup({ target: inMin(-20), travelMin: null }), "going", NOW)!.tone, "urgent");
  });
});

describe("en la parada y entregando", () => {
  it("ya en la parada no se le apura: cuánto lleva ahí", () => {
    const v = timingView(pickup({ arrivedAt: inMin(-3) }), "at_pickup", NOW)!;
    assert.equal(v.title, "Ya estás en el restaurante");
    assert.equal(v.elapsed, "03:00");
    assert.equal(v.tone, "ok");
  });

  it("entregando: en cuánto entregarlo y cuánto lleva con el pedido", () => {
    const v = timingView(delivery({ target: inMin(12), travelMin: 4, since: inMin(-7.5) }), "carrying", NOW)!;
    assert.equal(v.title, "A tiempo");
    assert.equal(v.detail, `Deberías entregarlo en ${aboutMinutes(12 + TIMING.graceMin)}`);
    assert.equal(v.elapsed, "07:30");
    assert.equal(v.elapsedLabel, "con el pedido");
  });

  it("esperando al cliente: el contador es la espera y cambia de color con ella", () => {
    const wait = (m: number) => timingView(delivery({ waitingSince: inMin(-m) }), "waiting_customer", NOW)!;
    assert.equal(wait(2).tone, "ok");
    assert.equal(wait(TIMING.customerWaitWarnMin).tone, "tight");
    assert.equal(wait(TIMING.customerWaitMin).tone, "urgent");
    assert.equal(wait(4).elapsed, "04:00");
  });

  it("sin hora objetivo solo cuenta el tiempo; sin nada, no hay reloj", () => {
    assert.equal(timingView(pickup({ target: null }), "going", NOW)!.title, "Ve al restaurante");
    assert.equal(timingView(pickup({ target: null, since: null }), "going", NOW), null);
    assert.equal(timingView(null, "going", NOW), null);
  });
});
