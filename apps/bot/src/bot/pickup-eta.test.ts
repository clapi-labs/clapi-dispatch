import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { courierAssignedText, estimatePickup, expectedPickupAt, looksLikeTimeObjection, pickupEtaText, promiseText, timeExplanationText } from "./status";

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

describe("la promesa dicha como hora (docs/TIEMPOS-Y-RUTA.md)", () => {
  const now = at("12:00");
  const hour = (m: number) => inMinutes(now, m);

  it("con la hora, dice «a más tardar» y deja los minutos entre paréntesis", () => {
    assert.equal(promiseText({ kind: "ok", minutes: 10, food: false }, { at: hour(10) }), "🕒 El domiciliario estaría ahí a más tardar a las 12:10 (máximo 10 minutos).");
    assert.equal(promiseText({ kind: "ok", minutes: 15, food: false }, { at: hour(15) }), "🕒 El domiciliario estaría ahí a más tardar a las 12:15 (10 - 15 minutos).");
    assert.equal(promiseText({ kind: "ok", minutes: 20, food: false }, { at: hour(20), readyInMin: 0 }), "🕒 El domiciliario estaría ahí a más tardar a las 12:20 (unos 20 minutos).");
    assert.equal(promiseText({ kind: "ok", minutes: 30, food: true }, { at: hour(30), readyInMin: 30 }), "🕒 El domiciliario estaría ahí a las 12:30, para cuando la comida esté lista (en 30 min).");
  });

  it("sin la hora, queda como antes (solo minutos)", () => {
    assert.equal(promiseText({ kind: "ok", minutes: 10, food: false }), "🕒 El domiciliario estaría ahí en máximo 10 minutos.");
    assert.equal(promiseText({ kind: "ok", minutes: 15, food: false }), "🕒 El domiciliario estaría ahí en 10 - 15 minutos.");
  });

  it("con alta demanda dice la hora real, por qué y que no confirme si no le sirve", () => {
    // La comida lista en 10 y la moto a las 12:30: 20 min después de que esté lista.
    assert.equal(
      promiseText({ kind: "ok", minutes: 30, food: false }, { at: hour(30), readyInMin: 10 }),
      "🕒 El domiciliario llegaría a las 12:30, unos 20 min después de que la comida esté lista, porque tenemos alta demanda. Si no te sirve, no confirmes.",
    );
    // Comida ya lista: cuenta desde ahora.
    assert.equal(
      promiseText({ kind: "ok", minutes: 30, food: false }, { at: hour(30), readyInMin: 0 }),
      "🕒 El domiciliario llegaría a las 12:30, en unos 30 minutos, porque tenemos alta demanda. Si no te sirve, no confirmes.",
    );
  });

  it("si la moto llega casi cuando la comida está lista, no hay nada que explicar", () => {
    const text = promiseText({ kind: "ok", minutes: 30, food: false }, { at: hour(30), readyInMin: 25 });
    assert.doesNotMatch(text, /no confirmes/);
    assert.match(text, /a más tardar a las 12:30 \(unos 30 minutos\)/);
  });

  it("ya confirmado se dice en firme, sin el «si no te sirve»", () => {
    const text = promiseText({ kind: "ok", minutes: 30, food: false }, { at: hour(30), readyInMin: 0, firm: true });
    assert.equal(text, "🕒 El domiciliario estará ahí a más tardar a las 12:30 (unos 30 minutos). Tenemos mucha demanda en este momento.");
  });
});

describe("el aviso de quién va dice si la hora sigue en pie", () => {
  const now = at("12:00");
  const promisedAt = inMinutes(now, 15);

  it("sin hora prometida, solo quién va", () => {
    assert.equal(courierAssignedText("A-12", "Juan"), "🛵 Pedido A-12: va Juan.");
  });

  it("llega a tiempo: repite la hora «como te dijimos»", () => {
    assert.equal(courierAssignedText("A-12", "Juan", { promisedAt, expectedAt: inMinutes(now, 12) }, now), "🛵 Pedido A-12: va Juan. Llega a las 12:15, como te dijimos.");
    // Un par de minutos de más cabe en el margen.
    assert.match(courierAssignedText("A-12", "Juan", { promisedAt, expectedAt: inMinutes(now, 19) }, now), /como te dijimos/);
  });

  it("la moto que tocó llega después: lo dice ahí mismo, con la hora nueva y la disculpa", () => {
    assert.equal(
      courierAssignedText("A-12", "Juan", { promisedAt, expectedAt: inMinutes(now, 26) }, now),
      "🛵 Pedido A-12: va Juan. Llegará a las 12:30, unos 11 min después de lo que te dijimos (12:15). Disculpa la demora.",
    );
  });

  it("sin GPS no se sabe si va tarde: repite lo prometido; con la hora ya vencida, solo quién va", () => {
    assert.match(courierAssignedText("A-12", "Juan", { promisedAt, expectedAt: null }, now), /Llega a las 12:15, como te dijimos/);
    assert.equal(courierAssignedText("A-12", "Juan", { promisedAt, expectedAt: null }, inMinutes(now, 20)), "🛵 Pedido A-12: va Juan.");
  });
});

describe("expectedPickupAt: cuándo llegaría la moto según su GPS", () => {
  const now = at("12:00");
  const fresh = new Date(now.getTime() - 20_000);

  it("sin GPS al día no hay hora", () => {
    assert.equal(expectedPickupAt({ courier: null, pickup: PICKUP, readyAt: null, now }), null);
    assert.equal(expectedPickupAt({ courier: { lat: 3.45, lng: -76.5, locationUpdatedAt: new Date(now.getTime() - 30 * 60_000) }, pickup: PICKUP, readyAt: null, now }), null);
  });

  it("con GPS, la hora desde ahora; nunca antes de que la comida esté lista", () => {
    const courier = { lat: 3.45, lng: -76.5, locationUpdatedAt: fresh };
    const arrives = expectedPickupAt({ courier, pickup: PICKUP, readyAt: null, now })!;
    assert.ok(arrives.getTime() > now.getTime());
    const later = inMinutes(now, 40);
    assert.equal(expectedPickupAt({ courier, pickup: PICKUP, readyAt: later, now })!.getTime(), later.getTime());
  });
});

describe("«¿por qué tanto?» ante el tiempo mostrado", () => {
  it("reconoce la reacción al tiempo, con o sin tildes ni signos", () => {
    for (const text of ["¿por qué tanto?", "Porque tanto", "uy es mucho", "se demora mucho eso", "tarda demasiado", "mucho tiempo", "está muy largo", "no hay uno más rápido?", "es demasiado"]) {
      assert.equal(looksLikeTimeObjection(text), true, text);
    }
  });

  it("no confunde un pedido, un dato ni otra pregunta con una queja", () => {
    for (const text of ["ya está listo", "Calle 10 # 5-20 apto 301", "¿cuánto cuesta?", "dale", "sale en 10 minutos", "mándame otra moto para la Carrera 80", "no llega el domi", "gracias"]) {
      assert.equal(looksLikeTimeObjection(text), false, text);
    }
    assert.equal(looksLikeTimeObjection("necesito que me hagan un domicilio a la Calle 5 con carrera 30 y no se demora mucho porque queda cerca"), false, "un mensaje largo trae otra cosa");
    assert.equal(looksLikeTimeObjection(null), false);
  });

  it("la explicación dice cómo se calcula, la hora y que si no le sirve no confirme", () => {
    const text = timeExplanationText({ kind: "ok", minutes: 25, food: false }, at("12:25"));
    assert.match(text, /alta demanda/);
    assert.match(text, /El sistema calcula el tiempo con las motos disponibles y lo que cada una ya lleva/);
    assert.match(text, /llegaría a las 12:25/);
    assert.match(text, /no confirmes: hacemos lo que está en nuestras manos/);
    // Con un tiempo corto no se habla de alta demanda.
    assert.doesNotMatch(timeExplanationText({ kind: "ok", minutes: 15, food: false }, at("12:15")), /alta demanda/);
  });
});
