import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { db, schema, WEEKLY_DUES_KEY } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";
import { duesDeadline } from "@dispatch/shared/domain/weekly-dues";

import { addDays, bogotaDate, dayStart, weekRange } from "@/lib/week";
import { assignedTrip, botCalls, createCourier, installMocks, request, resetMocks, restoreMocks, setAssignment } from "@/test-support/portal-env";

/**
 * El arqueo (`GET /api/settlement`): el cierre del día desde los viajes
 * ENTREGADOS hoy, con «hoy» medido en hora de Colombia (America/Bogota, UTC−5,
 * sin cambio de hora) y no en la del servidor, que es UTC. Se llama a la ruta
 * tal cual, contra la base de pruebas. Sin `TEST_DATABASE_URL` se salta.
 */

type Settlement = typeof import("./route");
let route: Settlement;
let paid: typeof import("./paid/route");

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  route = await import("./route");
  paid = await import("./paid/route");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

/** El inicio de la jornada de hoy (1:30 a. m. de Colombia): donde empieza «hoy» para el tablero y el arqueo. */
const bogotaMidnight = () => dayStart(bogotaDate(Date.now()));

type Body = {
  total: number;
  deliveredCount: number;
  averageFee: number;
  agencyRate: number;
  agencyShare: number;
  couriers: { courierId: number; courierName: string; deliveredCount: number; earned: number; agencyShare: number }[];
};
const settle = async () => (await (await route.GET()).json()) as Body;

/** Un viaje entregado a esa hora, de esa moto, con ese domicilio. */
async function delivered(courierId: number, fee: number, at: Date, status: "delivered" | "cancelled" | "en_route" | "pending" = "delivered") {
  const trip = await assignedTrip(courierId, { deliveryFee: fee });
  await setAssignment(trip.id, { deliveredAt: at, finishedAt: at, deliveryPlace: "customer" });
  if (status !== "en_route") await db.update(schema.trips).set({ status }).where(eq(schema.trips.id, trip.id));
  return trip;
}

describe("arqueo del portal (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  it("sin viajes entregados hoy: todo en cero", async () => {
    assert.deepEqual(await settle(), { total: 0, surchargeTotal: 0, deliveredCount: 0, averageFee: 0, agencyRate: 0.1, agencyShare: 0, couriers: [] });
  });

  describe("solo cuentan los viajes entregados hoy, hora de Colombia", () => {
    it("lo entregado un minuto antes de la 1:30 a. m. de Colombia es de ayer; un minuto después, de hoy", async () => {
      const courier = await createCourier({ status: "available" });
      const midnight = bogotaMidnight();
      await delivered(courier.id, 5_000, new Date(midnight.getTime() - 60_000));
      await delivered(courier.id, 7_000, new Date(midnight.getTime() + 60_000));
      const body = await settle();
      assert.deepEqual([body.deliveredCount, body.total], [1, 7_000]);
    });

    it("el límite exacto: la 1:30 a. m. misma ya es de hoy", async () => {
      const courier = await createCourier({ status: "available" });
      await delivered(courier.id, 6_000, bogotaMidnight());
      assert.equal((await settle()).deliveredCount, 1);
    });

    it("«hoy» no es el día UTC: algo entregado a las 8 p. m. de Colombia (1 a. m. UTC de mañana) sigue siendo de hoy", async () => {
      const courier = await createCourier({ status: "available" });
      const midnight = bogotaMidnight();
      // 8:00 p. m. del día de Colombia que empezó en `midnight` (si todavía no llega esa hora, es una entrega en el «futuro» de hoy: igual es de hoy).
      await delivered(courier.id, 4_000, new Date(midnight.getTime() + 20 * 3600_000));
      assert.equal((await settle()).deliveredCount, 1);
    });

    it("y a las 11 p. m. de ayer en Colombia (4 a. m. UTC de hoy) ya es de ayer, aunque en UTC sea «hoy»", async () => {
      const courier = await createCourier({ status: "available" });
      const midnight = bogotaMidnight();
      const elevenPmYesterday = new Date(midnight.getTime() - 150 * 60_000);
      assert.equal(elevenPmYesterday.getUTCHours(), 4, "las 23:00 de Colombia son las 04:00 UTC");
      await delivered(courier.id, 4_000, elevenPmYesterday);
      assert.equal((await settle()).deliveredCount, 0);
    });

    it("lo que se entregó hace días no cuenta", async () => {
      const courier = await createCourier({ status: "available" });
      await delivered(courier.id, 4_000, new Date(Date.now() - 3 * 86400_000));
      assert.equal((await settle()).deliveredCount, 0);
    });

    it("lo que no está en estado «entregado» no cuenta, aunque tenga una hora de entrega de hoy", async () => {
      const courier = await createCourier({ status: "available" });
      const now = new Date();
      await delivered(courier.id, 1_000, now, "cancelled");
      await delivered(courier.id, 2_000, now, "en_route");
      await delivered(courier.id, 3_000, now, "pending");
      assert.equal((await settle()).deliveredCount, 0);
    });

    it("un viaje entregado sin hora de entrega en la asignación (datos viejos) no cuenta", async () => {
      const courier = await createCourier({ status: "available" });
      const trip = await assignedTrip(courier.id, { deliveryFee: 5_000 });
      await db.update(schema.trips).set({ status: "delivered" }).where(eq(schema.trips.id, trip.id));
      assert.equal((await settle()).deliveredCount, 0);
    });

    it("cuenta igual la entrega al cliente y la de portería", async () => {
      const courier = await createCourier({ status: "available" });
      const now = new Date();
      const gate = await delivered(courier.id, 5_000, now);
      await setAssignment(gate.id, { deliveryPlace: "gate" });
      await delivered(courier.id, 5_000, now);
      assert.equal((await settle()).deliveredCount, 2);
    });
  });

  describe("semana (lunes a domingo) y día, hora de Colombia", () => {
    const get = (query: string) => route.GET(new Request(`http://portal.test/api/settlement${query}`));
    type Week = Body & { week: { start: string; end: string }; days: { date: string; deliveredCount: number; total: number; agencyShare: number }[]; day: string | null };

    it("?semana=: el acumulado lunes–domingo y siete días; lo de otras semanas no entra", async () => {
      const courier = await createCourier({ status: "available" });
      const monday = weekRange(bogotaDate(Date.now()));
      await delivered(courier.id, 5_000, new Date(monday.from.getTime() + 60_000)); // lunes 00:01
      await delivered(courier.id, 7_000, new Date(monday.to.getTime() - 60_000)); // domingo 23:59
      await delivered(courier.id, 9_000, new Date(monday.to.getTime() + 60_000)); // lunes siguiente
      await delivered(courier.id, 3_000, new Date(monday.from.getTime() - 60_000)); // domingo anterior
      const body = (await (await get(`?semana=${monday.days[3].date}`)).json()) as Week;
      assert.deepEqual([body.week.start, body.week.end, body.day], [monday.start, monday.end, null]);
      assert.deepEqual([body.deliveredCount, body.total], [2, 12_000]);
      assert.equal(body.days.length, 7);
      assert.deepEqual(body.days.map((d) => d.deliveredCount), [1, 0, 0, 0, 0, 0, 1]);
    });

    it("&dia=: solo ese día en las tarjetas y en las motos, y los siete días siguen completos", async () => {
      const courier = await createCourier({ name: "Pedro", status: "available" });
      const monday = weekRange(bogotaDate(Date.now()));
      await delivered(courier.id, 5_000, new Date(monday.days[1].from.getTime() + 3600_000));
      await delivered(courier.id, 7_000, new Date(monday.days[2].from.getTime() + 3600_000));
      const body = (await (await get(`?semana=${monday.start}&dia=${monday.days[2].date}`)).json()) as Week;
      assert.deepEqual([body.day, body.deliveredCount, body.total], [monday.days[2].date, 1, 7_000]);
      assert.deepEqual(body.couriers.map((c) => [c.courierName, c.earned]), [["Pedro", 7_000]]);
      assert.equal(body.days.reduce((s, d) => s + d.deliveredCount, 0), 2);
    });

    it("fechas inválidas o un día fuera de la semana: 400", async () => {
      const monday = weekRange(bogotaDate(Date.now()));
      assert.equal((await get("?semana=ayer")).status, 400);
      assert.equal((await get("?dia=2026-02-30")).status, 400);
      assert.equal((await get(`?semana=${monday.start}&dia=${addDays(monday.start, 7)}`)).status, 400);
    });
  });

  describe("cuadre semanal: «Pagó» por moto en la vista de la semana", () => {
    const get = (query: string) => route.GET(new Request(`http://portal.test/api/settlement${query}`));
    type Dues = { courierId: number; courierName: string; dues?: { status: string; paidAt: string | null } };
    const lastWeek = () => weekRange(addDays(bogotaDate(Date.now()), -7));
    const countFrom = (desde: string) => db.insert(schema.settings).values({ key: WEEKLY_DUES_KEY, value: { desde } });

    it("la semana ya terminada trae el cuadre de cada moto (también el de los admin), y «Pagó» lo marca y avisa al bot solo si el plazo ya venció", async () => {
      const week = lastWeek();
      await countFrom(week.start);
      const pedro = await createCourier({ name: "Pedro", status: "available" });
      const admin = await createCourier({ name: "Admin", status: "available", isAdmin: true });
      await delivered(pedro.id, 6_000, new Date(week.days[2].from.getTime() + 3600_000));
      await delivered(admin.id, 5_000, new Date(week.days[2].from.getTime() + 3600_000));

      const before = (await (await get(`?semana=${week.start}`)).json()) as { couriers: Dues[] };
      const status = Object.fromEntries(before.couriers.map((c) => [c.courierName, c.dues?.status ?? null]));
      assert.ok(status.Pedro === "pending" || status.Pedro === "overdue", `Pedro debe la semana pasada (${status.Pedro})`);
      assert.ok(status.Admin === "pending" || status.Admin === "overdue", `el admin también lleva el botón (${status.Admin})`);
      // En la vista de un día no sale.
      const day = (await (await get(`?semana=${week.start}&dia=${week.days[2].date}`)).json()) as { couriers: Dues[] };
      assert.ok(day.couriers.every((c) => c.dues === undefined));

      const res = await paid.POST(request("POST", "/api/settlement/paid", { body: { courierId: pedro.id, semana: week.days[4].date, paid: true } }));
      assert.equal(res.status, 200);
      const expired = Date.now() >= duesDeadline(week.start).getTime();
      assert.deepEqual(botCalls.map((c) => c.body), expired ? [{ duesCleared: pedro.id }] : []);
      const after = (await (await get(`?semana=${week.start}`)).json()) as { couriers: Dues[] };
      const row = after.couriers.find((c) => c.courierName === "Pedro");
      assert.equal(row?.dues?.status, "paid");
      assert.ok(row?.dues?.paidAt);

      // Quitarlo no le avisa nada.
      const calls = botCalls.length;
      await paid.POST(request("POST", "/api/settlement/paid", { body: { courierId: pedro.id, semana: week.start, paid: false } }));
      assert.equal(botCalls.length, calls);
      const undone = (await (await get(`?semana=${week.start}`)).json()) as { couriers: Dues[] };
      assert.notEqual(undone.couriers.find((c) => c.courierName === "Pedro")?.dues?.status, "paid");
    });

    it("la semana en curso sale abierta, y las de antes de que contara el cuadre no traen nada", async () => {
      const courier = await createCourier({ name: "Pedro", status: "available" });
      const thisWeek = weekRange(bogotaDate(Date.now()));
      await countFrom(thisWeek.start);
      await delivered(courier.id, 6_000, new Date(thisWeek.from.getTime() + 60_000));
      await delivered(courier.id, 6_000, new Date(thisWeek.from.getTime() - 3600_000));
      const now = (await (await get(`?semana=${thisWeek.start}`)).json()) as { couriers: Dues[] };
      assert.equal(now.couriers[0].dues?.status, "open");
      const before = (await (await get(`?semana=${addDays(thisWeek.start, -7)}`)).json()) as { couriers: Dues[] };
      assert.equal(before.couriers[0].dues, undefined);
    });

    it("un cuerpo inválido: 400", async () => {
      const post = (body: unknown) => paid.POST(request("POST", "/api/settlement/paid", { body }));
      assert.equal((await post({ courierId: 1, semana: "ayer", paid: true })).status, 400);
      assert.equal((await post({ semana: "2026-12-01", paid: true })).status, 400);
      assert.equal((await post({ courierId: 1, semana: "2026-12-01", paid: "si" })).status, 400);
    });
  });

  describe("las cuentas", () => {
    it("suma los domicilios (lo que cobra la agencia), no lo que cobra el restaurante al cliente", async () => {
      const courier = await createCourier({ status: "available" });
      const trip = await delivered(courier.id, 5_000, new Date());
      await db.update(schema.trips).set({ valueToCollect: 80_000 }).where(eq(schema.trips.id, trip.id));
      assert.equal((await settle()).total, 5_000);
    });

    it("el 10 % es de la agencia, en total y por moto; el promedio, redondeado", async () => {
      const pedro = await createCourier({ name: "Pedro", status: "available" });
      const now = new Date();
      await delivered(pedro.id, 5_000, now);
      await delivered(pedro.id, 8_000, now);
      await delivered(pedro.id, 5_000, now);
      const body = await settle();
      assert.deepEqual([body.total, body.deliveredCount, body.agencyRate, body.agencyShare], [18_000, 3, 0.1, 1_800]);
      assert.equal(body.averageFee, 6_000);
      assert.deepEqual(body.couriers, [{ courierId: pedro.id, courierName: "Pedro", deliveredCount: 3, earned: 18_000, agencyShare: 1_800 }]);
    });

    it("el promedio se redondea al peso", async () => {
      const courier = await createCourier({ status: "available" });
      const now = new Date();
      for (const fee of [5_000, 5_000, 6_001]) await delivered(courier.id, fee, now);
      assert.equal((await settle()).averageFee, Math.round(16_001 / 3));
    });

    it("por moto: agrupa por nombre y ordena de la que más generó a la que menos", async () => {
      const pedro = await createCourier({ name: "Pedro", status: "available" });
      const luis = await createCourier({ name: "Luis", status: "available" });
      const ana = await createCourier({ name: "Ana", status: "available" });
      const now = new Date();
      await delivered(pedro.id, 5_000, now);
      await delivered(luis.id, 8_000, now);
      await delivered(luis.id, 8_000, now);
      await delivered(ana.id, 12_000, now);
      const body = await settle();
      assert.deepEqual(body.couriers.map((c) => [c.courierName, c.deliveredCount, c.earned]), [["Luis", 2, 16_000], ["Ana", 1, 12_000], ["Pedro", 1, 5_000]]);
      assert.deepEqual(body.couriers.map((c) => c.agencyShare), [1_600, 1_200, 500]);
      assert.equal(body.total, 33_000);
    });

    it("la parte de la agencia por moto se redondea sola, y la del total sale del total (por eso pueden no sumar igual)", async () => {
      const pedro = await createCourier({ name: "Pedro", status: "available" });
      const luis = await createCourier({ name: "Luis", status: "available" });
      const now = new Date();
      await delivered(pedro.id, 5, now);
      await delivered(luis.id, 5, now);
      const body = await settle();
      assert.deepEqual(body.couriers.map((c) => c.agencyShare), [1, 1], "0,5 se redondea a 1 en cada una");
      assert.equal(body.agencyShare, 1, "y 1 sobre el total de 10");
    });

    it("un motorizado quitado de la flota sigue en el arqueo de lo que ya hizo", async () => {
      const courier = await createCourier({ name: "Quitado", status: "available" });
      await delivered(courier.id, 5_000, new Date());
      await db.update(schema.couriers).set({ active: false, status: "offline" }).where(eq(schema.couriers.id, courier.id));
      const body = await settle();
      assert.deepEqual(body.couriers.map((c) => c.courierName), ["Quitado"]);
    });

    it("un domicilio de 0 pesos (la central lo puso gratis) cuenta como viaje pero no suma", async () => {
      const courier = await createCourier({ status: "available" });
      await delivered(courier.id, 0, new Date());
      await delivered(courier.id, 6_000, new Date());
      const body = await settle();
      assert.deepEqual([body.deliveredCount, body.total, body.averageFee], [2, 6_000, 3_000]);
    });
  });
});
