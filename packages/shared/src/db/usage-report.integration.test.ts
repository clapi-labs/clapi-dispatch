import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { bucketsTotal, totalUsd } from "../domain/usage-stats";
import { db } from "./client";
import { usageAllocations, usageDaily, usageEvents, usagePrices } from "./schema";
import { closeTestDatabase, createRestaurant, createTrip, integrationSkip, resetDatabase } from "./test-db";
import { addUsagePrice, listUsagePrices } from "./usage-prices";
import { listServiceUsage, listUsageDays, purgeUsageEvents, refreshUsageDaily, usageReport } from "./usage-report";

/** El cálculo de costos contra Postgres de verdad (docs/METRICAS-Y-COSTOS.md). */

/** Las 12 del día en Cali. */
const noon = (day: string) => new Date(`${day}T17:00:00Z`);
type Event = Partial<typeof usageEvents.$inferInsert>;

async function event(at: Date, values: Event, tripIds: number[] = []) {
  const [row] = await db
    .insert(usageEvents)
    .values({ kind: "openai", model: "modelo", inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 0, at, ...values })
    .returning();
  if (tripIds.length) await db.insert(usageAllocations).values(tripIds.map((tripId) => ({ eventId: row.id, tripId, share: 1 / tripIds.length, phase: "service" as const })));
  return row;
}

const price = (key: string, value: number, effectiveFrom: Date) => db.insert(usagePrices).values({ key, value, effectiveFrom });
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual}, se esperaba ${expected}`);
const google = (kind: "geocode" | "route", billable = true): Event => ({ kind, model: null, inputTokens: null, billable });

describe("costos (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  it("cambiar un precio o la tasa cambia lo que sigue, no lo que ya pasó", async () => {
    await price("openai:modelo:input", 2, noon("2026-11-05"));
    await price("fx:usd_cop", 4_000, noon("2026-11-05"));
    // Antes del primer precio: usa ese primero.
    await event(noon("2026-11-01"), {});
    await event(noon("2026-11-06"), {});
    const before = (await listUsageDays("2026-11-01", "2026-11-06")).days;

    await price("openai:modelo:input", 10, noon("2026-11-07"));
    await price("fx:usd_cop", 5_000, noon("2026-11-07"));
    await event(noon("2026-11-07"), {});
    assert.deepEqual((await listUsageDays("2026-11-01", "2026-11-06")).days, before);

    const usage = (await listUsageDays("2026-11-01", "2026-11-07")).days.map((day) => bucketsTotal(day.usage));
    near(usage[0].openaiUsd, 2);
    near(usage[5].openaiUsd, 2);
    near(usage[5].openaiCop, 8_000);
    near(usage[6].openaiUsd, 10);
    near(usage[6].openaiCop, 50_000);
  });

  it("addUsagePrice agrega una versión y el vigente es el último", async () => {
    await addUsagePrice({ key: "wa:service", value: 1 }, null);
    await addUsagePrice({ key: "wa:service", value: 2 }, null);
    const item = (await listUsagePrices()).find((p) => p.key === "wa:service");
    assert.equal(item?.value, 2);
    assert.deepEqual(item?.history.map((h) => h.value), [1, 2]);
  });

  it("OpenAI: entrada, caché y salida, cada una a su precio; sin alguno, queda sin precio", async () => {
    const since = noon("2026-11-01");
    await price("fx:usd_cop", 4_000, since);
    await price("openai:modelo:input", 1, since);
    await price("openai:modelo:output", 8, since);
    await event(since, { inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 500_000 });
    await event(since, { inputTokens: 0, cachedTokens: 1_000_000, outputTokens: 0 });
    const { total } = await usageReport("2026-11-01", "2026-11-01");
    near(total.openaiUsd, 5);
    assert.equal(total.unpriced, 1);
    await price("openai:modelo:cached", 0.25, since);
    const priced = (await usageReport("2026-11-01", "2026-11-01")).total;
    near(priced.openaiUsd, 5.25);
    assert.equal(priced.unpriced, 0);
  });

  it("Google: gratis hasta el cupo del mes de Cali, por tipo, y solo cuenta lo que se cobra", async () => {
    const since = noon("2026-10-01");
    for (const kind of ["geocode", "route"]) {
      await price(`google:${kind}`, 1_000, since);
      await price(`google:${kind}:free`, 2, since);
    }
    // 31 de octubre a las 11 p. m. en Cali: en UTC ya es noviembre.
    await event(new Date("2026-11-01T04:00:00Z"), google("geocode"));
    await event(noon("2026-11-02"), google("geocode"));
    await event(noon("2026-11-03"), google("geocode", false));
    await event(noon("2026-11-04"), google("geocode"));
    await event(noon("2026-11-10"), google("geocode"));
    await event(noon("2026-11-10"), google("route"));

    // Aunque el rango empiece el 10, sabe que las dos gratis ya se usaron.
    const report = await usageReport("2026-11-10", "2026-11-10");
    near(report.total.googleUsd, 1);
    assert.deepEqual(report.quota, [
      { kind: "geocode", used: 3, free: 2, remaining: 0 },
      { kind: "route", used: 1, free: 2, remaining: 1 },
    ]);
    near((await usageReport("2026-11-01", "2026-11-04")).total.googleUsd, 0);
    assert.equal((await usageReport("2026-12-01", "2026-12-31")).quota[0].used, 0, "diciembre empieza de cero");
  });

  it("WhatsApp: solo lo que Meta cobra y ya entregó, al precio de su categoría", async () => {
    const at = noon("2026-11-02");
    await price("wa:utility", 0.5, at);
    const message = (over: Event): Event => ({ kind: "message", model: null, inputTokens: null, sender: "bot", category: "utility", billable: true, deliveredAt: at, ...over });
    await event(at, message({}));
    await event(at, message({ deliveredAt: null }));
    await event(at, message({ billable: false }));
    await event(at, message({ ok: false }));
    await event(at, message({ category: "marketing" }));
    await event(at, message({ billable: null, deliveredAt: null, category: null }));
    const { total } = await usageReport("2026-11-02", "2026-11-02");
    near(total.waUsd, 0.5);
    assert.equal(total.billed, 2);
    assert.equal(total.billedUtility, 1);
    assert.equal(total.unreported, 1);
    // Marketing no tiene precio; a utilidad le falta la tasa a pesos.
    assert.equal(total.unpriced, 2);
  });

  it("los días, los servicios y los restaurantes suman lo mismo, con un evento repartido entre tres", async () => {
    const at = noon("2026-11-02");
    await price("openai:modelo:input", 3, at);
    const restaurant = await createRestaurant();
    const trips = [];
    for (let i = 0; i < 3; i++) trips.push(await createTrip({ restaurantId: restaurant.id, createdAt: at, fareTablePrice: 5_000, fareAdjustment: i }));
    await event(at, {}, trips.map((t) => t.id));
    await event(new Date(at.getTime() + 3_600_000), { restaurantId: restaurant.id });
    // Sin nada medido: no baja el promedio.
    await createTrip({ createdAt: at });

    const report = await usageReport("2026-11-02", "2026-11-02");
    near(totalUsd(report.total), 6);
    near(totalUsd(report.usage.service), 3);
    near(totalUsd(report.usage.none), 3);
    near(report.restaurants.reduce((sum, r) => sum + r.serviceUsd + r.noneUsd, 0), 6);
    near(report.days[0].hours[13].noneUsd, 3);
    assert.equal(report.days[0].hours[12].created, 4);
    assert.equal(report.days[0].restaurants, 1);
    assert.equal(report.services.created, 4);
    assert.equal(report.services.measured, 3);
    near(report.perService.usd.average!, 1);
    near(report.allInUsd!, 1.5);
    const services = await listServiceUsage("2026-11-02", "2026-11-02");
    near(services.reduce((sum, s) => sum + totalUsd(s.service), 0), 3);
    assert.deepEqual(services.map((s) => s.priceSource), ["tabla", "ajuste", "ajuste", "central"]);
  });

  it("el detalle se borra por meses completos y los totales por día quedan iguales", async () => {
    await price("openai:modelo:input", 2, noon("2026-01-01"));
    await event(noon("2026-01-10"), {});
    await event(noon("2026-01-31"), {});
    await event(noon("2026-02-01"), {});
    const before = await listUsageDays("2026-01-01", "2026-02-28");

    assert.equal(await purgeUsageEvents(noon("2026-02-20")), 2, "febrero no está completo: se queda");
    assert.equal((await db.select().from(usageEvents)).length, 1);
    assert.deepEqual(await listUsageDays("2026-01-01", "2026-02-28"), before);
    assert.equal(before.since, "2026-01-10");

    // Volver a contar no pisa con ceros los días que ya no tienen detalle.
    await refreshUsageDaily(noon("2026-02-01"));
    assert.deepEqual(await listUsageDays("2026-01-01", "2026-02-28"), before);
    assert.equal(await purgeUsageEvents(noon("2026-02-20")), 0);
  });

  it("refreshUsageDaily guarda los últimos días; sin nada medido no guarda nada", async () => {
    await refreshUsageDaily(noon("2026-11-10"));
    assert.equal((await db.select().from(usageDaily)).length, 0);
    await event(noon("2026-11-09"), {});
    await refreshUsageDaily(noon("2026-11-10"));
    assert.deepEqual((await db.select({ day: usageDaily.day }).from(usageDaily)).map((r) => r.day).sort(), ["2026-11-09", "2026-11-10"]);
  });
});
