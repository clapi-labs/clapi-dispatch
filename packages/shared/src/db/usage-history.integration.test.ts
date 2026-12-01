import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";

import { db } from "./client";
import { messages } from "./schema";
import { closeTestDatabase, createConversation, createTrip, integrationSkip, resetDatabase } from "./test-db";
import { usageHistory } from "./usage-history";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 10, 20, minute));

describe("usageHistory (Postgres)", { skip: integrationSkip }, () => {
  beforeEach(resetDatabase);
  after(closeTestDatabase);

  it("sin servicios no inventa números", async () => {
    const history = await usageHistory();
    assert.equal(history.services, 0);
    assert.equal(history.sentByBot.average, null);
    assert.equal(history.withPhoto, null);
  });

  it("cuenta lo de cada viaje, reparte lo de antes de confirmar y deja por fuera lo ajeno", async () => {
    const [chat, courier] = [await createConversation(), await createConversation()];
    const say = (conversationId: number, role: "restaurant" | "bot" | "agent", minute: number, over: Partial<typeof messages.$inferInsert> = {}) =>
      db.insert(messages).values({ conversationId, role, createdAt: at(minute), ...over });

    await say(chat.id, "bot", 0); // de antes del pedido
    await say(chat.id, "restaurant", 1, { waMessageId: "wamid.pedido", incoming: { kind: "image", mediaId: "m", caption: null } });
    await say(chat.id, "bot", 2);
    await say(chat.id, "agent", 2);
    await say(chat.id, "restaurant", 3);
    const order = { conversationId: chat.id, sourceWaMessageId: "wamid.pedido", createdAt: at(4) };
    const [a, b] = [await createTrip(order), await createTrip(order)];
    await say(chat.id, "bot", 5, { tripId: a.id });
    await say(chat.id, "bot", 5, { tripId: b.id });
    await say(courier.id, "bot", 6, { tripId: a.id });
    await say(courier.id, "bot", 6, { tripId: b.id });
    await say(courier.id, "bot", 6, { tripId: b.id, text: "Hola\n\n⚠️ No se pudo enviar por WhatsApp (http_error)." });
    for (const trip of [a, b]) await say(courier.id, "restaurant", 7, { incoming: { kind: "button", buttonId: `done:customer:finish:${trip.id}`, title: "Entregado" } });
    // El número de este botón es de un pendiente, no de un viaje.
    await say(courier.id, "restaurant", 8, { incoming: { kind: "button", buttonId: `debtok:${a.id}`, title: "Devuelto" } });
    await say(chat.id, "restaurant", 9); // «gracias», ya creado el viaje
    // Sin el mensaje que lo abrió: no entra en los promedios.
    const old = await createTrip({ createdAt: at(4) });
    await say(old.conversationId!, "bot", 5, { tripId: old.id });

    const history = await usageHistory();
    assert.equal(history.services, 3);
    assert.equal(history.withStart, 2);
    assert.equal(history.sentToRestaurant.average, 1.5);
    assert.equal(history.sentToCourier.average, 1);
    assert.equal(history.sentByBot.average, 2.5);
    assert.equal(history.sentByCentral.average, 0.5);
    assert.equal(history.received.average, 2);
    assert.equal(history.withPhoto, 1);
  });
});
