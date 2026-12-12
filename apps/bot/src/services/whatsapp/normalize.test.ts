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

describe("extractIncomingMessages: nombres de usuario de WhatsApp (#38)", () => {
  const BSUID = "CO.13491208655302741918";

  it("sin teléfono, solo con el ID de usuario: ya no se descarta, llega con ese ID", () => {
    const [m] = extractIncomingMessages(payload({ from: undefined, from_user_id: BSUID, type: "text", text: { body: "Hola" } }));
    assert.deepEqual([m.phone, m.userId, m.kind === "text" && m.text], [BSUID, BSUID, "Hola"]);
  });

  it("con teléfono e ID: el teléfono, y el ID para recordar la pareja", () => {
    const [m] = extractIncomingMessages(payload({ from_user_id: BSUID, type: "text", text: { body: "Hola" } }));
    assert.deepEqual([m.phone, m.userId], ["573001112233", BSUID]);
  });

  it("el nombre de perfil llega aunque falte el teléfono", () => {
    const p = payload({ from: undefined, from_user_id: BSUID, type: "text", text: { body: "Hola" } }) as unknown as { entry: { changes: { value: Record<string, unknown> }[] }[] };
    p.entry[0].changes[0].value.contacts = [{ user_id: BSUID, profile: { name: "Jesús", username: "JEPC01" } }];
    const [m] = extractIncomingMessages(p as unknown as WaWebhookPayload);
    assert.equal(m.profileName, "Jesús");
  });

  it("tocó «Compartir mi número»: es su número, no un cliente", () => {
    const [m] = extractIncomingMessages(payload({ from: undefined, from_user_id: BSUID, type: "contacts", contacts: [{ origin: "contact_request", phones: [{ phone: "+57 300 123 4567", wa_id: "573001234567" }] }] }));
    assert.deepEqual([m.kind, m.kind === "unsupported" && m.type, m.kind === "unsupported" && m.sharedPhone], ["unsupported", "contact_request", "573001234567"]);
  });

  it("sin teléfono ni ID no hay a quién atribuirlo", () => {
    assert.deepEqual(extractIncomingMessages(payload({ from: undefined, type: "text", text: { body: "Hola" } })), []);
  });
});
