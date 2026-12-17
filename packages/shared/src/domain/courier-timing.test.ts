import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TIMING, timingView, travelMinutes, type StepTiming } from "./courier-timing";

/**
 * El reloj del domiciliario: a qué hora tiene que estar allá, cuándo salir y
 * si va a tiempo, justo o atrasado (docs/APP-MOTORIZADOS.md, «A tiempo o atrasado»).
 */

const NOW = new Date("2026-12-17T16:30:00Z"); // 11:30 a. m. en Cali
const inMin = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
const pickup = (over: Partial<StepTiming> = {}): StepTiming => ({ stop: "pickup", target: inMin(10), travelMin: 5, arrivedAt: null, waitingSince: null, ...over });

describe("travelMinutes: como el engine", () => {
  it("línea recta × 1,3 a 25 km/h: 1 km son ~3,1 min", () => {
    const a = { lat: 3.4, lng: -76.5 };
    const b = { lat: 3.4 + 1 / 111.2, lng: -76.5 };
    assert.ok(Math.abs(travelMinutes(a, b) - 3.12) < 0.05);
  });
});

describe("antes de salir a recoger", () => {
  it("con tiempo de sobra: a qué hora salir y en cuánto", () => {
    const v = timingView(pickup({ target: inMin(20), travelMin: 5 }), "unread", NOW)!;
    assert.equal(v.tone, "ok");
    // 20 − 5 de viaje − 2 de colchón: sale a las 11:43, en 13 min.
    assert.equal(v.title, "Sal a las 11:43 a. m.");
    assert.equal(v.countdown, "en 13 min");
    assert.equal(v.detail, "Debes estar en el restaurante a las 11:50 a. m.");
    assert.equal(v.blink, false);
  });

  it("ya es hora: se le dice con calma y el borde pulsa", () => {
    const v = timingView(pickup({ target: inMin(6), travelMin: 5 }), "read", NOW)!;
    assert.equal(v.tone, "go");
    assert.equal(v.title, "Ya es hora de salir");
    assert.equal(v.blink, true);
  });

  it("ni saliendo ya llega: atrasado, suave mientras sean pocos minutos", () => {
    const v = timingView(pickup({ target: inMin(2), travelMin: 9 }), "unread", NOW)!;
    assert.equal(v.tone, "late");
    assert.equal(v.title, "Vas 7 min tarde: sal ya");
    assert.equal(v.blink, true);
  });
});

describe("en camino", () => {
  it("llega antes de la hora: a tiempo, con la hora estimada", () => {
    const v = timingView(pickup({ target: inMin(10), travelMin: 6 }), "going", NOW)!;
    assert.equal(v.tone, "ok");
    assert.equal(v.title, "A tiempo");
    assert.equal(v.countdown, "llegas 11:36 a. m.");
  });

  it(`hasta ${TIMING.graceMin} min tarde es «justo», no atrasado: el margen del domiciliario`, () => {
    const v = timingView(pickup({ target: inMin(5), travelMin: 5 + TIMING.graceMin }), "going", NOW)!;
    assert.equal(v.tone, "tight");
    assert.equal(v.blink, false);
  });

  it(`más de ${TIMING.veryLateMin} min tarde: el único caso fuerte`, () => {
    assert.equal(timingView(pickup({ target: inMin(0), travelMin: TIMING.veryLateMin + 2 }), "going", NOW)!.tone, "urgent");
    assert.equal(timingView(pickup({ target: inMin(0), travelMin: TIMING.veryLateMin }), "going", NOW)!.tone, "late");
    assert.equal(timingView(pickup({ target: inMin(-15), travelMin: null }), "going", NOW)!.tone, "urgent");
  });

  it("más que el margen: atrasado y el borde pulsa; quieto, se le dice", () => {
    const v = timingView(pickup({ target: inMin(5), travelMin: 12 }), "going", NOW, false)!;
    assert.equal(v.tone, "late");
    assert.equal(v.title, "Vas 7 min tarde · no te estás moviendo");
    assert.equal(v.blink, true);
  });

  it("justo dice «Vas justo», sin alarmar; quieto, el borde pulsa", () => {
    assert.equal(timingView(pickup({ target: inMin(5), travelMin: 7 }), "going", NOW)!.title, "Vas justo");
    assert.equal(timingView(pickup({ target: inMin(5), travelMin: 7 }), "going", NOW, false)!.blink, true);
  });

  it("sin GPS: solo la hora y cuánto falta", () => {
    const ok = timingView(pickup({ target: inMin(8), travelMin: null }), "going", NOW)!;
    assert.equal(ok.tone, "ok");
    assert.equal(ok.countdown, "faltan 8 min");
    const late = timingView(pickup({ target: inMin(-6), travelMin: null }), "going", NOW)!;
    assert.equal(late.tone, "late");
    assert.equal(late.countdown, "6 min pasado");
  });
});

describe("ya en la parada", () => {
  it("dice si llegó a tiempo y no lo apura más", () => {
    const ok = timingView(pickup({ target: inMin(0), arrivedAt: inMin(1) }), "at_pickup", NOW)!;
    assert.equal(ok.title, "Llegaste a tiempo");
    const late = timingView(pickup({ target: inMin(-10), arrivedAt: inMin(0) }), "at_pickup", NOW)!;
    assert.equal(late.title, "Llegaste 10 min tarde");
    assert.equal(late.blink, false);
  });
});

describe("entregar", () => {
  it("la hora de la entrega se dice donde el cliente", () => {
    const v = timingView({ stop: "delivery", target: inMin(12), travelMin: 4, arrivedAt: null, waitingSince: null }, "carrying", NOW)!;
    assert.equal(v.detail, "Debes estar donde el cliente a las 11:42 a. m.");
    assert.equal(v.tone, "ok");
  });

  it("esperando al cliente: cuánto lleva", () => {
    const v = timingView({ stop: "delivery", target: inMin(-2), travelMin: 0, arrivedAt: null, waitingSince: inMin(-4) }, "waiting_customer", NOW)!;
    assert.equal(v.title, "Esperando al cliente");
    assert.equal(v.countdown, "hace 4 min");
  });
});

describe("sin hora", () => {
  it("no hay reloj", () => {
    assert.equal(timingView(pickup({ target: null }), "going", NOW), null);
    assert.equal(timingView(null, "going", NOW), null);
  });
});
