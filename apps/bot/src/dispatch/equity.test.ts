import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { planEquity, type EquityCourier } from "./equity";

const now = new Date("2026-03-10T22:00:00Z");
const day = "2026-03-10";
const ago = (min: number) => new Date(now.getTime() - min * 60_000);

const moto = (id: number, extra: Partial<EquityCourier> = {}): EquityCourier => ({
  id, status: "available", active: true, shiftEndingAt: null, lat: 3.45, lng: -76.53, locationUpdatedAt: now, locationMoving: true,
  equityDay: null, equityCredit: 0, equityJoinedAt: null, ...extra,
});
const inside = (id: number, extra: Partial<EquityCourier> = {}) => moto(id, { equityDay: day, equityJoinedAt: ago(240), ...extra });
const plan = (couriers: EquityCourier[], trips: Record<number, number> = {}) =>
  planEquity(couriers, new Map(Object.entries(trips).map(([id, n]) => [Number(id), n])), day, now);

describe("planEquity(): desde cuándo cuenta la equidad", () => {
  it("la primera del día arranca en 0", () => {
    assert.deepEqual(plan([moto(1)]), [{ id: 1, equityDay: day, equityCredit: 0, equityJoinedAt: now }]);
  });

  it("quien entra a las 5 arranca en el promedio, y a las 6 cuenta también lo que se le dio a la de las 5", () => {
    assert.equal(plan([inside(1), moto(2)], { 1: 5 })[0].equityCredit, 5);
    // La 2 entró con 5 y ya hizo 1: van 6 y 6.
    assert.equal(plan([inside(1), inside(2, { equityCredit: 5 }), moto(3)], { 1: 6, 2: 1 })[0].equityCredit, 6);
  });

  it("las que entran a la vez reciben el mismo promedio", () => {
    assert.deepEqual(plan([inside(1), moto(2), moto(3)], { 1: 4 }).map((u) => [u.id, u.equityCredit]), [[2, 4], [3, 4]]);
  });

  it("al volver queda con el mayor: ni gana prioridad por salir, ni se le borra lo que llevaba de más", () => {
    const back = (credit: number) => moto(2, { equityDay: day, equityCredit: credit });
    assert.equal(plan([inside(1), back(2)], { 1: 8, 2: 3 })[0].equityCredit, 5, "iba en 5 y el promedio en 8");
    assert.equal(plan([inside(1), back(2)], { 1: 4, 2: 5 })[0].equityCredit, 2, "iba en 7: sigue en 7");
  });

  it("sale la desconectada, la pausada, la inactiva y la que lleva 30 min sin GPS; conserva su cuenta", () => {
    const out = [inside(1, { status: "offline", equityCredit: 3 }), inside(2, { status: "paused" }), inside(3, { active: false }), inside(4, { locationUpdatedAt: ago(31) })];
    assert.deepEqual(plan(out).map((u) => [u.id, u.equityCredit, u.equityJoinedAt]), [[1, 3, null], [2, 0, null], [3, 0, null], [4, 0, null]]);
  });

  it("un corte corto de GPS no es salir, y sin señal todavía no se entra", () => {
    assert.deepEqual(plan([inside(1, { locationUpdatedAt: ago(5) }), moto(2, { locationUpdatedAt: ago(5) })]), []);
  });

  it("el promedio es el de las que pueden recibir: con señal y sin haber pedido salir", () => {
    const couriers = [inside(1), inside(2, { locationUpdatedAt: ago(5) }), inside(3, { shiftEndingAt: ago(1) }), moto(4)];
    assert.equal(plan(couriers, { 1: 2, 2: 10, 3: 10 })[0].equityCredit, 2);
  });

  it("con la jornada nueva todas vuelven a entrar desde 0", () => {
    const old = { equityDay: "2026-03-09", equityCredit: 7, equityJoinedAt: ago(600) };
    assert.deepEqual(plan([moto(1, old), moto(2, old)]).map((u) => [u.equityDay, u.equityCredit]), [[day, 0], [day, 0]]);
  });
});
