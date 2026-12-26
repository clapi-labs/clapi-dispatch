import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { closeTestDatabase, createAssignment, createCourier, createTrip, integrationSkip, resetDatabase } from "./test-db";
import { db } from "./client";
import { couriers, settings } from "./schema";
import { SERVICE_HOURS_KEY } from "./service-hours";
import { disconnectOwing, getDuesStart, owedWeeks, owesDues, setWeekPaid, WEEKLY_DUES_KEY } from "./weekly-dues";

/**
 * El cuadre semanal contra Postgres (docs/FLUJO-DOMICILIARIO.md, «Cuadre
 * semanal»): qué semanas debe cada moto y quién queda desconectada al vencer.
 * La semana del 30 nov al 6 dic se cuadra hasta que termina el turno del martes
 * 8 dic: a las 11:30 p. m. con el horario por defecto.
 */

const bogota = (iso: string) => new Date(`${iso}-05:00`);
const WEEK = "2026-11-30";
const BEFORE_DEADLINE = bogota("2026-12-08T23:29:00");
const AFTER_DEADLINE = bogota("2026-12-08T23:30:00");

async function countFrom(desde: string) {
  await db.insert(settings).values({ key: WEEKLY_DUES_KEY, value: { desde } });
}

/** Una entrega de esa moto a esa hora (o un pedido abierto, sin hora de entrega). */
async function delivered(courierId: number, at: Date | null, status: "delivered" | "en_route" | "cancelled" = "delivered", cancelFee?: number) {
  const trip = await createTrip({ status, deliveryFee: 6000, cancelFee: cancelFee ?? null, cancelledAt: status === "cancelled" ? at : null });
  await createAssignment({ tripId: trip.id, courierId, deliveredAt: status === "delivered" ? at : null });
  return trip;
}

describe("cuadre semanal (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  it("la primera vez que se lee, cuenta desde la semana siguiente: nadie amanece debiendo semanas viejas", async () => {
    assert.equal(await getDuesStart(bogota("2026-12-06T12:00:00")), "2026-12-07");
    // Ya guardada, no se mueve.
    assert.equal(await getDuesStart(bogota("2026-12-20T12:00:00")), "2026-12-07");
    const moto = await createCourier();
    await delivered(moto.id, bogota("2026-12-02T13:00:00"));
    assert.equal(await owesDues(moto.id, AFTER_DEADLINE), false);
  });

  it("debe la semana en que generó algo solo cuando vence el plazo, y deja de deberla al marcar «Pagó»", async () => {
    await countFrom(WEEK);
    const moto = await createCourier();
    const sinEntregas = await createCourier();
    await delivered(moto.id, bogota("2026-12-06T23:30:00"));

    assert.equal(await owesDues(moto.id, BEFORE_DEADLINE), false, "el martes, mientras dura el turno, todavía está en plazo");
    assert.deepEqual([...(await owedWeeks({ now: AFTER_DEADLINE }))], [[moto.id, [WEEK]]]);
    assert.equal(await owesDues(sinEntregas.id, AFTER_DEADLINE), false, "sin entregas no debe nada");

    await setWeekPaid(moto.id, WEEK, true, null);
    assert.equal(await owesDues(moto.id, AFTER_DEADLINE), false);
    await setWeekPaid(moto.id, WEEK, false);
    assert.equal(await owesDues(moto.id, AFTER_DEADLINE), true, "quitar el pago la vuelve a dejar debiendo");
  });

  it("lo entregado el lunes antes de la 1:30 es de la semana anterior, como en Finanzas: al marcarla queda al día", async () => {
    await countFrom(WEEK);
    const moto = await createCourier();
    const cancelada = await createCourier();
    await delivered(moto.id, bogota("2026-12-07T00:30:00"));
    await delivered(cancelada.id, bogota("2026-12-07T01:29:00"), "cancelled", 3000);

    // Ni la semana que apenas empieza ni otra: la del domingo.
    assert.deepEqual((await owedWeeks({ ids: [moto.id], now: AFTER_DEADLINE })).get(moto.id), [WEEK]);
    assert.deepEqual((await owedWeeks({ ids: [cancelada.id], now: AFTER_DEADLINE })).get(cancelada.id), [WEEK]);
    await setWeekPaid(moto.id, WEEK, true);
    await setWeekPaid(cancelada.id, WEEK, true);
    assert.equal(await owesDues(moto.id, AFTER_DEADLINE), false);
    assert.equal(await owesDues(cancelada.id, AFTER_DEADLINE), false);

    // Desde la 1:30 ya es la semana siguiente.
    await delivered(moto.id, bogota("2026-12-07T01:30:00"));
    assert.deepEqual((await owedWeeks({ ids: [moto.id], now: bogota("2026-12-16T06:00:00") })).get(moto.id), ["2026-12-07"]);
  });

  it("el plazo termina con la hora límite que tenga el martes en el horario, no con la de otros días", async () => {
    await countFrom(WEEK);
    await db.insert(settings).values({
      key: SERVICE_HOURS_KEY,
      value: { opensAt: "11:00", defaultDeadline: "23:30", byDay: [{ days: [1], opensAt: "11:00", defaultDeadline: "22:00" }] },
    });
    const moto = await createCourier();
    await delivered(moto.id, bogota("2026-12-04T12:00:00"));

    assert.equal(await owesDues(moto.id, bogota("2026-12-08T21:59:00")), false);
    assert.equal(await owesDues(moto.id, bogota("2026-12-08T22:00:00")), true, "a las 10 p. m. del martes ya no puede conectarse");
  });

  it("un cancelado con cobro cuenta; uno sin cobro o un pedido abierto no", async () => {
    await countFrom(WEEK);
    const conCobro = await createCourier();
    const sinCobro = await createCourier();
    const abierto = await createCourier();
    await delivered(conCobro.id, bogota("2026-12-03T12:00:00"), "cancelled", 3000);
    await delivered(sinCobro.id, bogota("2026-12-03T12:00:00"), "cancelled");
    await delivered(abierto.id, null, "en_route");
    assert.deepEqual([...(await owedWeeks({ now: AFTER_DEADLINE })).keys()], [conCobro.id]);
  });

  it("los administradores que también salen no cuadran", async () => {
    await countFrom(WEEK);
    const admin = await createCourier({ isAdmin: true });
    await delivered(admin.id, bogota("2026-12-03T12:00:00"));
    assert.equal(await owesDues(admin.id, AFTER_DEADLINE), false);
  });

  it("al vencer, la moto libre que debe queda desconectada; la que lleva un pedido termina, y la que la central conectó igual sigue", async () => {
    await countFrom(WEEK);
    const libre = await createCourier({ status: "available" });
    const ocupada = await createCourier({ status: "busy" });
    const conPedidoYLibre = await createCourier({ status: "available" });
    const perdonada = await createCourier({ status: "available", duesWaivedAt: bogota("2026-12-09T07:00:00") });
    const alDia = await createCourier({ status: "available" });
    for (const c of [libre, ocupada, conPedidoYLibre, perdonada, alDia]) await delivered(c.id, bogota("2026-12-04T12:00:00"));
    await delivered(ocupada.id, null, "en_route");
    await delivered(conPedidoYLibre.id, null, "en_route");
    await setWeekPaid(alDia.id, WEEK, true);

    assert.deepEqual(await disconnectOwing(BEFORE_DEADLINE), [], "antes del plazo no pasa nada");
    const now = bogota("2026-12-09T08:00:00");
    assert.deepEqual(
      (await disconnectOwing(now)).map((c) => c.id),
      [libre.id],
    );
    const status = async (id: number) => (await db.select().from(couriers).where(eq(couriers.id, id)))[0].status;
    assert.equal(await status(libre.id), "offline");
    assert.equal(await status(ocupada.id), "busy");
    assert.equal(await status(conPedidoYLibre.id), "available");
    assert.equal(await status(perdonada.id), "available");
    assert.equal(await status(alDia.id), "available");

    // La excepción de la central no cubre la semana siguiente: al vencer esa, también queda fuera.
    await delivered(perdonada.id, bogota("2026-12-10T12:00:00"));
    assert.deepEqual((await disconnectOwing(bogota("2026-12-16T06:00:00"))).map((c) => c.id), [perdonada.id]);
    // Al escribir «hola» no se mira la excepción: debe las dos.
    assert.deepEqual((await owedWeeks({ ids: [perdonada.id], now: bogota("2026-12-16T06:00:00") })).get(perdonada.id), [WEEK, "2026-12-07"]);
  });
});
