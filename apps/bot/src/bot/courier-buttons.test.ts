import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCourierText } from "./courier-text";
import {
  deliveryButtons,
  onboardingCheckButtons,
  onboardingConsentButtons,
  onboardingRetryButtons,
  parseCourierButton,
  pickupButtons,
} from "./courier-buttons";

/**
 * Los botones del domiciliario (docs/FLUJO-DOMICILIARIO.md): tres para recoger
 * (lo normal, o recoger y declarar un pendiente de regreso) y tres para
 * entregar, sin «vuelvo».
 */

/** WhatsApp: máximo 3 botones de respuesta, con títulos de hasta 20 caracteres. */
function fitsWhatsApp(buttons: { id: string; title: string }[]) {
  assert.ok(buttons.length <= 3, `${buttons.length} botones`);
  for (const b of buttons) assert.ok([...b.title].length <= 20, `«${b.title}» tiene ${[...b.title].length} caracteres`);
}

describe("los botones caben en WhatsApp", () => {
  it("al recoger: «Recogí», «Llevo datáfono», «Quedé debiendo»", () => {
    const buttons = pickupButtons(12);
    fitsWhatsApp(buttons);
    assert.deepEqual(
      buttons.map((b) => parseCourierButton(b.id)),
      [
        { kind: "picked", tripId: 12, debt: null },
        { kind: "picked", tripId: 12, debt: "datafono" },
        { kind: "picked", tripId: 12, debt: "plata" },
      ],
    );
  });

  const paid = { id: 12, paymentMethod: "transferencia", valueToCollect: null };

  it("al entregar: «Entregado», «En portería», «Cliente no contesta»; el pedido termina ahí", () => {
    const buttons = deliveryButtons(paid);
    fitsWhatsApp(buttons);
    assert.deepEqual(
      buttons.map((b) => parseCourierButton(b.id)),
      [
        { kind: "delivered", tripId: 12, place: "customer" },
        { kind: "delivered", tripId: 12, place: "gate" },
        { kind: "no_answer", tripId: 12 },
      ],
    );
  });

  it("esperando a un cliente que no contesta, sin esa opción", () => {
    assert.equal(deliveryButtons(paid, { waiting: true }).length, 2);
  });

  it("con plata por cobrar también se ofrece «En portería» (decisión del 13/12)", () => {
    for (const trip of [
      { id: 12, paymentMethod: "efectivo", valueToCollect: 27_000 },
      { id: 12, paymentMethod: "datafono", valueToCollect: null },
      { id: 12, paymentMethod: null, valueToCollect: 40_000 },
    ]) {
      assert.deepEqual(deliveryButtons(trip).map((b) => parseCourierButton(b.id)), [{ kind: "delivered", tripId: 12, place: "customer" }, { kind: "delivered", tripId: 12, place: "gate" }, { kind: "no_answer", tripId: 12 }], JSON.stringify(trip));
    }
  });

  it("cerrar un pendiente", () => {
    assert.deepEqual(parseCourierButton("debtok:5"), { kind: "debt_done", debtId: 5 });
  });

  it("los botones de activación inicial (onboarding) caben en WhatsApp y se reconocen", () => {
    for (const group of [onboardingConsentButtons(), onboardingConsentButtons({ testNumber: true }), onboardingCheckButtons(), onboardingRetryButtons()]) {
      fitsWhatsApp(group);
    }
    assert.deepEqual(parseCourierButton("onboard:accept"), { kind: "onboarding", action: "accept" });
    assert.deepEqual(parseCourierButton("onboard:check"), { kind: "onboarding", action: "check" });
    assert.deepEqual(parseCourierButton("onboard:help"), { kind: "onboarding", action: "help" });
    assert.deepEqual(parseCourierButton("onboard:test"), { kind: "onboarding", action: "test" });
    // «Número de prueba» solo existe en staging.
    assert.equal(onboardingConsentButtons().length, 2);
    assert.equal(onboardingConsentButtons({ testNumber: true }).at(-1)?.id, "onboard:test");
    assert.equal(parseCourierButton("onboard:otro"), null);
  });

  it("los botones ya enviados siguen sirviendo: el «vuelvo» de la lista vieja solo marca la entrega", () => {
    assert.deepEqual(parseCourierButton("done:customer:return:9"), { kind: "delivered", tripId: 9, place: "customer" });
    assert.deepEqual(parseCourierButton("done:gate:finish:9"), { kind: "delivered", tripId: 9, place: "gate" });
    assert.deepEqual(parseCourierButton("back:9"), { kind: "back", tripId: 9 });
    assert.equal(parseCourierButton("pickdebt:otra:9"), null);
  });
});

describe("lo que escribe al entregar", () => {
  it("«entregué», «lo dejé en portería»: la entrega; un «y vuelvo» ya no cambia nada", () => {
    assert.deepEqual(parseCourierText("ya entregué"), { kind: "delivered", place: "customer" });
    assert.deepEqual(parseCourierText("entregado y vuelvo"), { kind: "delivered", place: "customer" });
    assert.deepEqual(parseCourierText("lo dejé en portería"), { kind: "delivered", place: "gate" });
  });

  it("«ya volví» ya no es un paso del servicio", () => {
    assert.equal(parseCourierText("ya volví"), null);
  });
});
