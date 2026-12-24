import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { db, schema, setCourierAppAccess, setWebPushSenderForTests } from "@dispatch/shared/db";
import { closeTestDatabase, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { assignedTrip, installMocks, outbox, plain, resetMocks, restoreMocks, sentTo, setAssignment, world } from "@/test-support/bot-env";

/**
 * El reporte del día a cada domiciliario: a quien tiene los avisos de la app
 * activos le llega «Mira tu reporte de ayer» al celular (lo tiene completo en
 * Finanzas) y no se le escribe por WhatsApp; a los demás, el mensaje de siempre.
 * Sin `TEST_DATABASE_URL` se salta.
 */

type Report = typeof import("./courier-day-report");
let report: Report;
const DAY = "2026-12-10";

before(async () => {
  if (integrationSkip) return;
  await installMocks();
  report = await import("./courier-day-report");
});

beforeEach(async () => {
  if (integrationSkip) return;
  await resetDatabase();
  resetMocks();
});

afterEach(() => setWebPushSenderForTests());

/** Un domiciliario real que entregó un viaje ese día; con o sin los avisos del celular activados. */
async function deliveredDay(withPush: boolean, pushWorks = true) {
  const w = await world({ courier: { simulated: false } });
  await setCourierAppAccess({ courierId: w.courier.id, password: "clave-de-prueba" });
  const [session] = await db.insert(schema.courierAppSessions).values({ courierId: w.courier.id, expiresAt: new Date(Date.now() + 86_400_000) }).returning();
  const { trip } = await assignedTrip(w, { code: "A-24" });
  await db.update(schema.trips).set({ status: "delivered", deliveryFee: 6000, datafonoSurcharge: 0 }).where(eq(schema.trips.id, trip.id));
  await setAssignment(trip.id, { deliveredAt: new Date(`${DAY}T15:00:00-05:00`) });
  const pushes: { title: string; body: string; url: string }[] = [];
  if (withPush) {
    await db.insert(schema.courierPushSubscriptions).values({ sessionId: session.id, endpoint: "https://push.test/abc", p256dh: "p", auth: "a", origin: "https://x.test" });
    setWebPushSenderForTests((async (_sub: unknown, payload: string) => {
      if (!pushWorks) throw new Error("sin red");
      pushes.push(JSON.parse(payload));
      return {};
    }) as never);
  }
  outbox.length = 0;
  return { w, pushes };
}

describe("courier-day-report.ts: reporte del día (Postgres)", { skip: integrationSkip }, () => {
  after(async () => {
    restoreMocks();
    await closeTestDatabase();
  });

  it("con los avisos activados: llega «Mira tu reporte de ayer» al celular y no se escribe por WhatsApp", async () => {
    const { w, pushes } = await deliveredDay(true);
    const result = await report.sendCourierDayReports(DAY);
    assert.deepEqual({ sent: result.sent, viaApp: result.viaApp, failed: result.failed }, { sent: 1, viaApp: 1, failed: [] });
    assert.equal(sentTo(w.courier.phone).length, 0, "ni un mensaje por WhatsApp");
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].title, "Tu reporte");
    assert.match(pushes[0].body, /Mira tu reporte de ayer: 1 viaje y \$ 6\.000 generados/);
    assert.equal(pushes[0].url, "/m/finanzas");
    const notes = await db.select().from(schema.messages).where(eq(schema.messages.role, "bot"));
    assert.ok(notes.some((m) => m.text.startsWith("🔔 Aviso en la app: reporte del")), "queda anotado en el chat");
  });

  it("si el aviso no sale, el reporte sale por WhatsApp como siempre", async () => {
    const { w } = await deliveredDay(true, false);
    const result = await report.sendCourierDayReports(DAY);
    assert.deepEqual({ sent: result.sent, viaApp: result.viaApp }, { sent: 1, viaApp: 0 });
    assert.match(plain(sentTo(w.courier.phone)[0].text), /Cierre del jueves 10 de diciembre/);
  });

  it("sin avisos activados, el reporte sale por WhatsApp como siempre", async () => {
    const { w } = await deliveredDay(false);
    const result = await report.sendCourierDayReports(DAY);
    assert.deepEqual({ sent: result.sent, viaApp: result.viaApp }, { sent: 1, viaApp: 0 });
    assert.match(plain(sentTo(w.courier.phone)[0].text), /Completaste 1 viaje/);
  });
});
