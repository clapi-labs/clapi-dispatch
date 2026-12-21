import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RouteStop } from "./phase";
import { checkReorder, legKm, mergeReorder, restoreSuggested, routeEtas } from "./route-edit";

const R = (pedido: number): RouteStop => ({ tipo: "R", pedido });
const C = (pedido: number): RouteStop => ({ tipo: "C", pedido });
const W = (pedido: number): RouteStop => ({ tipo: "W", pedido });

describe("checkReorder", () => {
  const current = [R(1), C(1), R(2), C(2)];

  it("acepta entregar el cercano antes de seguir con el lejano", () => {
    assert.deepEqual(checkReorder(current, [R(1), R(2), C(2), C(1)]), { ok: true });
  });

  it("no deja entregar antes de recoger", () => {
    assert.deepEqual(checkReorder(current, [C(1), R(1), R(2), C(2)]), { ok: false, reason: "deliver_before_pickup" });
  });

  it("un pedido ya recogido (solo su entrega) va donde quiera", () => {
    assert.deepEqual(checkReorder([C(1), R(2), C(2)], [R(2), C(2), C(1)]), { ok: true });
  });

  it("si la ruta cambió mientras ordenaba, no se guarda", () => {
    assert.deepEqual(checkReorder(current, [R(1), C(1)]), { ok: false, reason: "changed" });
    assert.deepEqual(checkReorder(current, [R(1), C(1), R(2), C(2), R(3), C(3)]), { ok: false, reason: "changed" });
    assert.deepEqual(checkReorder(current, [R(1), C(1), R(2), R(2)]), { ok: false, reason: "changed" });
  });

  it("la espera al cliente no se mueve: no viene en el orden", () => {
    assert.deepEqual(checkReorder([W(9), R(1), C(1)], [R(1), C(1)]), { ok: true });
  });
});

describe("mergeReorder", () => {
  it("lo urgente primero y luego su orden", () => {
    assert.deepEqual(mergeReorder([W(9), R(1), C(1), R(2), C(2)], [W(9), R(1), C(1), R(2), C(2)], [R(2), R(1), C(2), C(1)]), [W(9), R(2), R(1), C(2), C(1)]);
  });

  it("un pedido que todavía no conoce se queda detrás de la misma parada", () => {
    // El 3 (oculto) iba después de entregar el 1.
    const plan = [R(1), C(1), R(3), C(3), R(2), C(2)];
    const known = [R(1), C(1), R(2), C(2)];
    assert.deepEqual(mergeReorder(plan, known, [R(1), R(2), C(2), C(1)]), [R(1), R(2), C(2), C(1), R(3), C(3)]);
  });

  it("uno oculto sin nada delante va al principio", () => {
    assert.deepEqual(mergeReorder([R(3), C(3), R(1), C(1)], [R(1), C(1)], [R(1), C(1)]), [R(3), C(3), R(1), C(1)]);
  });
});

describe("restoreSuggested", () => {
  it("vuelve al orden del sistema sin lo ya hecho, y al final lo que no conocía", () => {
    assert.deepEqual(restoreSuggested([R(1), C(1), R(2), C(2)], [C(1), C(2), R(2), R(5), C(5)]), [C(1), R(2), C(2), R(5), C(5)]);
  });
});

describe("legKm", () => {
  it("una vuelta por una vía de un solo sentido no cuenta: Salsa y Ají → Bochalema (20/12)", () => {
    assert.equal(legKm(3.1, 0.5, 0.25), 0.5);
  });
  it("si las dos direcciones se parecen, se toma la ida", () => {
    assert.equal(legKm(2.3, 2.1, 1.5), 2.3);
  });
  it("nunca menos que la línea recta", () => {
    assert.equal(legKm(0.2, null, 0.4), 0.4);
  });
});

describe("routeEtas", () => {
  const now = new Date("2026-12-20T19:00:00-05:00");
  const p = { lat: 3.4, lng: -76.5 };

  it("suma el viaje a 25 km/h y 1 min por parada, y espera la comida", () => {
    const etas = routeEtas(
      [
        { point: p, readyAt: new Date(now.getTime() + 10 * 60_000), promisedAt: new Date(now.getTime() + 5 * 60_000) },
        { point: p },
      ],
      now,
      true,
      () => 2.5, // 6 min a 25 km/h
    );
    assert.equal(etas[0].arriveAt!.getTime(), now.getTime() + 6 * 60_000);
    assert.equal(Math.round(etas[0].waitMin), 4);
    assert.equal(etas[0].lateMin, 1);
    // Sale cuando la comida está lista (min 10) y llega 6 min después.
    assert.equal(etas[1].arriveAt!.getTime(), now.getTime() + 16 * 60_000);
  });

  it("sin GPS no inventa horas", () => {
    assert.deepEqual(routeEtas([{ point: p }], now, false, () => 1), [{ arriveAt: null, waitMin: 0, lateMin: null }]);
  });
});
