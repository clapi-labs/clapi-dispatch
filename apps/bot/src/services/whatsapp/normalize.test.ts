import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractIncomingMessages } from "./normalize";
import type { WaWebhookPayload } from "./types";

const payload = (message: Record<string, unknown>): WaWebhookPayload =>
  ({
    object: "whatsapp_business_account",
    entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", messages: [{ id: "wamid.1", from: "573001112233", timestamp: "1764770000", ...message }] } }] }],
  }) as unknown as WaWebhookPayload;

describe("extractIncomingMessages: contacto compartido (3/12)", () => {
  it("se lee como el nombre y el teléfono del cliente", () => {
    const [m] = extractIncomingMessages(payload({ type: "contacts", contacts: [{ name: { formatted_name: "Marta Ríos" }, phones: [{ phone: "+57 300 123 4567", wa_id: "573001234567" }] }] }));
    assert.deepEqual([m.kind, m.kind === "text" && m.text], ["text", "Marta Ríos\n+57 300 123 4567"]);
  });

  it("sin nombre ni teléfono sigue siendo algo que no se lee", () => {
    const [m] = extractIncomingMessages(payload({ type: "contacts", contacts: [{}] }));
    assert.equal(m.kind, "unsupported");
  });
});
