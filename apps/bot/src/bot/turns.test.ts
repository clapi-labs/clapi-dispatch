import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { schema } from "@dispatch/shared/db";

import { mergeTurns } from "./turns";

type Payload = schema.IncomingPayload;

let id = 0;
const row = (incoming: Payload) => {
  id++;
  const text = incoming.kind === "text" ? incoming.text : `[${incoming.kind}]`;
  return { id, waMessageId: `wamid-${id}`, createdAt: new Date(1_700_000_000_000 + id * 1000), text, incoming };
};

const FROM = { phone: "573000000001", profileName: null };
const isPick = (buttonId: string) => buttonId.startsWith("pedido:");

const text = (t: string, replyTo: string | null = null): Payload => ({ kind: "text", text: t, replyTo });
const pin: Payload = { kind: "location", lat: 3.46, lng: -76.53, label: "Conjunto Residencial Los Almendros", replyTo: null };
const confirm: Payload = { kind: "button", buttonId: "confirmar", title: "Confirmar servicio", replyTo: null };
const audio: Payload = { kind: "unsupported", type: "audio", replyTo: null };

describe("mergeTurns", () => {
  it("un pin y un texto seguidos son un solo turno", () => {
    const rows = [row(pin), row(text("Buenas me das un domi para esta direccion"))];
    const turns = mergeTurns(rows, FROM, isPick);
    assert.equal(turns.length, 1);
    const [turn] = turns;
    assert.equal(turn.kind, "text");
    if (turn.kind !== "text") return;
    assert.equal(turn.text, "Buenas me das un domi para esta direccion");
    assert.deepEqual(turn.pins, [{ lat: 3.46, lng: -76.53, label: "Conjunto Residencial Los Almendros", beforeText: true }]);
    assert.equal(turn.waMessageId, rows[0].waMessageId, "se cita el primer mensaje");
    assert.equal(turn.timestamp, rows[0].createdAt);
  });

  it("cuatro mensajes de todo tipo son un solo turno, en su orden", () => {
    const rows = [row(text("Domi a la Cra 98 # 45-30")), row(pin), row(confirm), row(text("cliente Ana 3001234567")), row(audio)];
    const turns = mergeTurns(rows, FROM, isPick);
    assert.equal(turns.length, 1);
    const [turn] = turns;
    if (turn.kind !== "text") return assert.fail("debía ser un texto");
    assert.equal(turn.text, "Domi a la Cra 98 # 45-30\n(Ubicación de WhatsApp: Conjunto Residencial Los Almendros)\ncliente Ana 3001234567", "el pin queda marcado donde llegó");
    assert.equal(turn.pins?.[0].beforeText, false, "el pin llegó después del texto");
    assert.deepEqual(turn.buttons, [{ buttonId: "confirmar", title: "Confirmar servicio" }]);
    assert.equal(turn.unsupported, true);
  });

  it("textos y fotos se juntan como antes", () => {
    const photo: Payload = { kind: "image", mediaId: "media-1", caption: "este pedido", replyTo: null };
    const [turn] = mergeTurns([row(text("Hola")), row(photo), row(text("en 10"))], FROM, isPick);
    if (turn.kind !== "text") return assert.fail("debía ser un texto");
    assert.equal(turn.text, "Hola\neste pedido\nen 10");
    assert.deepEqual(turn.images, ["media-1"]);
    assert.equal(turn.pins, undefined);
  });

  it("se cita el mensaje con los datos: la foto, no el «hola» de antes; varias fotos, cada una con su wamid", () => {
    const rows = [row(text("Hola, un domi porfa")), row({ kind: "image", mediaId: "m-1", caption: null, replyTo: null }), row({ kind: "image", mediaId: "m-2", caption: null, replyTo: null })];
    const [turn] = mergeTurns(rows, FROM, isPick);
    if (turn.kind !== "text") return assert.fail("debía ser un texto");
    assert.equal(turn.waMessageId, rows[0].waMessageId, "la hora y el wamid del turno siguen siendo los del primero");
    assert.equal(turn.dataMessageId, rows[1].waMessageId);
    assert.deepEqual(turn.imageMessageIds, [rows[1].waMessageId, rows[2].waMessageId]);
  });

  it("sin fotos, el primer texto con datos (la dirección), no el saludo; sin datos, el primero", () => {
    const rows = [row(text("Buenas tardes")), row(text("Calle 48 # 98-20")), row(text("Marta 3001234567"))];
    const [turn] = mergeTurns(rows, FROM, isPick);
    assert.equal(turn.kind === "text" && turn.dataMessageId, rows[1].waMessageId);
    const bare = [row(text("hola")), row(text("necesito un domi"))];
    const [other] = mergeTurns(bare, FROM, isPick);
    assert.equal(other.kind === "text" && other.dataMessageId, bare[0].waMessageId);
  });

  it("se cita el primer mensaje que citó algo", () => {
    const [turn] = mergeTurns([row(text("ya está")), row(text("el de la 42", "wamid-pedido"))], FROM, isPick);
    assert.equal(turn.replyTo, "wamid-pedido");
  });

  it("un mensaje suelto queda tal cual llegó", () => {
    const [location] = mergeTurns([row(pin)], FROM, isPick);
    assert.equal(location.kind, "location");
    const [button] = mergeTurns([row(confirm)], FROM, isPick);
    assert.equal(button.kind, "button");
    const [other] = mergeTurns([row(audio)], FROM, isPick);
    assert.equal(other.kind, "unsupported");
    const [photo] = mergeTurns([row({ kind: "image", mediaId: "m", caption: null, replyTo: null })], FROM, isPick);
    assert.deepEqual(photo.kind === "text" && { text: photo.text, images: photo.images }, { text: "", images: ["m"] });
  });

  it("el botón para elegir el pedido parte el turno", () => {
    const pick: Payload = { kind: "button", buttonId: "pedido:12", title: "A-12", replyTo: null };
    const turns = mergeTurns([row(text("ya está listo")), row(pick), row(text("y otro a la Cra 5"))], FROM, isPick);
    assert.deepEqual(
      turns.map((t) => t.kind),
      ["text", "button", "text"],
    );
  });
});

describe("mergeTurns: qué cita vale en un lote", () => {
  const old = "wamid.entregado-de-ayer";
  const price = "wamid.precio";

  it("el «Gracias» que señala un pedido entregado no se pega al pedido nuevo del mismo lote (747, 21/12)", () => {
    const [turn] = mergeTurns([row(text("Gracias", old)), row(text("Calle 5 # 38-10 apto 301 Cliente Ana 3001234567"))], FROM, isPick);
    assert.equal(turn.replyTo, null);
  });

  it("un «ok» o un agradecimiento largo tampoco aportan cita", () => {
    const [turn] = mergeTurns([row(text("Ok 👍", old)), row(text("Muchas gracias por todo", old)), row(text("Cra 98 # 45-30 torre 2"))], FROM, isPick);
    assert.equal(turn.replyTo, null);
  });

  it("si el mensaje con los datos cita algo, esa es la cita aunque otro antes citara otra cosa", () => {
    const [turn] = mergeTurns([row(text("sí", old)), row(text("este en 10 minutos", price))], FROM, isPick);
    assert.equal(turn.replyTo, price);
  });

  it("sin datos en ningún mensaje, queda la del primero que cita (como antes)", () => {
    const [turn] = mergeTurns([row(text("Listo")), row(text("pueden pasar", price))], FROM, isPick);
    assert.equal(turn.replyTo, price);
  });

  it("la foto del pedido que cita el precio conserva su cita", () => {
    const photo: Payload = { kind: "image", mediaId: "media-1", caption: "este", replyTo: price };
    const [turn] = mergeTurns([row(text("Gracias", old)), row(photo)], FROM, isPick);
    assert.equal(turn.replyTo, price);
  });
});

