import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { closeTestDatabase, createConversation, createRestaurant, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { installMocks, outbox, resetMocks, restoreMocks, sentTo } from "@/test-support/bot-env";

type Broadcast = typeof import("./broadcast");
let broadcast: Broadcast;

before(async () => {
  await installMocks();
  broadcast = await import("./broadcast");
});

after(restoreMocks);

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);

/**
 * El aviso masivo a los restaurantes (botón de las fechas especiales del
 * horario): solo a quien escribió en las últimas 24 horas, sin intervenir su
 * chat, y diciendo a quién no se le pudo escribir.
 */
describe("aviso a todos los restaurantes (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(async () => {
    await resetDatabase();
    resetMocks();
  });
  after(closeTestDatabase);

  it("le llega a quien tiene la ventana de 24 horas abierta; a los demás no se les intenta y salen en la lista", async () => {
    const abierta = await createRestaurant({ name: "Pizza Nona" });
    const cerrada = await createRestaurant({ name: "Sushi Koi" });
    const nuncaEscribio = await createRestaurant({ name: "Arepas Ya" });
    const inactivo = await createRestaurant({ name: "Cerrado", active: false });
    await createConversation({ phone: abierta.phone!, lastInboundAt: hoursAgo(3) });
    await createConversation({ phone: cerrada.phone!, lastInboundAt: hoursAgo(30) });
    await createConversation({ phone: inactivo.phone!, lastInboundAt: hoursAgo(1) });

    const result = await broadcast.broadcastToRestaurants("Horario especial");

    assert.deepEqual(result.sent, ["Pizza Nona"]);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.outside.map((r) => r.name).sort(), ["Arepas Ya", "Sushi Koi"]);
    assert.equal(nuncaEscribio.phone !== null, true);
    assert.deepEqual(sentTo(abierta.phone!).map((m) => m.text), ["Horario especial"]);
    assert.equal(outbox.length, 1, "a nadie más se le escribe");
  });

  it("no interviene el chat: el bot sigue atendiendo al restaurante", async () => {
    const r = await createRestaurant();
    const c = await createConversation({ phone: r.phone!, lastInboundAt: hoursAgo(1), botPaused: false });
    await broadcast.broadcastToRestaurants("Aviso");
    const { db, schema } = await import("@dispatch/shared/db");
    const { eq } = await import("drizzle-orm");
    const [after] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, c.id));
    assert.equal(after.botPaused, false);
    const messages = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, c.id));
    assert.deepEqual(messages.map((m) => m.text), ["Aviso"], "queda en el hilo del restaurante");
  });
});
