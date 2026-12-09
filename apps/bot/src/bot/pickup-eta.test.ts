import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { estimatePickup, pickupEtaText } from "./status";

/**
 * Cuánto se le dice al restaurante que tarda el domiciliario (`estimatePickup`
 * en `status.ts`), en hora pico y fuera de ella. Caso real de staging (A-69):
 * pedido a las 12:10, comida lista en 10 minutos y el engine esperando para
 * despachar a las 12:15. Se le dijo «unos 20 minutos. Disculpa la demora: la
 * moto disponible más cercana viene de otro sector» sin que hubiera ninguna
 * moto medida.
 */

const at = (hhmm: string) => new Date(`2026-11-30T${hhmm}:00-05:00`);
const PICKUP = { lat: 3.45, lng: -76.53 };
const inMinutes = (from: Date, m: number) => new Date(from.getTime() + m * 60_000);

describe("estimatePickup sin moto todavía (el engine espera o la asigna la central)", () => {
  it("el caso del A-69, en hora pico: «para cuando esté lista», sin disculpa", () => {
    const now = at("12:10");
    const e = estimatePickup({ readyAt: inMinutes(now, 10), pickup: PICKUP, noCourierYet: true, now });
    assert.deepEqual(e, { minutes: 10, reason: "food" });
    assert.equal(pickupEtaText(e), "El domiciliario estará ahí para cuando esté lista (en 10 min).");
  });

  it("la comida casi lista o sin hora: el tiempo de siempre, sin disculpa, en pico o no", () => {
    for (const hhmm of ["12:10", "15:00", "19:30"]) {
      const now = at(hhmm);
      for (const readyAt of [inMinutes(now, 3), null]) {
        const text = pickupEtaText(estimatePickup({ readyAt, pickup: PICKUP, noCourierYet: true, now }));
        assert.equal(text, "El domiciliario estará ahí en 10 - 15 minutos.", `${hhmm} ${readyAt}`);
      }
    }
  });

  it("nunca dice que una moto viene de otro sector ni que todas están ocupadas", () => {
    for (const hhmm of ["08:00", "12:10", "13:59", "18:30", "20:59", "22:00"]) {
      for (const ready of [0, 5, 9, 10, 25, 45]) {
        const now = at(hhmm);
        const text = pickupEtaText(estimatePickup({ readyAt: inMinutes(now, ready), pickup: PICKUP, noCourierYet: true, now }));
        assert.doesNotMatch(text, /Disculpa/, `${hhmm}, lista en ${ready}: ${text}`);
      }
    }
  });
});

describe("estimatePickup con una moto de verdad", () => {
  it("una moto lejos, con posición reciente: ahí sí la disculpa con su razón", () => {
    const now = at("12:10");
    const far = { lat: 3.37, lng: -76.53, locationUpdatedAt: now };
    const text = pickupEtaText(estimatePickup({ readyAt: inMinutes(now, 5), pickup: PICKUP, courier: far, now }));
    assert.match(text, /Disculpa la demora: la moto disponible más cercana viene de otro sector\./);
  });

  it("una moto cerca: el tiempo de siempre", () => {
    const now = at("15:00");
    const near = { lat: 3.451, lng: -76.531, locationUpdatedAt: now };
    assert.doesNotMatch(pickupEtaText(estimatePickup({ readyAt: inMinutes(now, 5), pickup: PICKUP, courier: near, now })), /Disculpa/);
  });
});
