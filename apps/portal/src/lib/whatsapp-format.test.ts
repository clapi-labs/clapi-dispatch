import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseInline, parseWhatsapp } from "./whatsapp-format";

describe("formato de WhatsApp en el chat", () => {
  it("negrita, cursiva, tachado y código", () => {
    assert.deepEqual(parseInline("*hola* _que_ ~tal~ `x`"), [
      { type: "bold", children: [{ type: "text", text: "hola" }] },
      { type: "text", text: " " },
      { type: "italic", children: [{ type: "text", text: "que" }] },
      { type: "text", text: " " },
      { type: "strike", children: [{ type: "text", text: "tal" }] },
      { type: "text", text: " " },
      { type: "code", text: "x" },
    ]);
  });

  it("las marcas se anidan", () => {
    assert.deepEqual(parseInline("*a _b_*"), [
      {
        type: "bold",
        children: [
          { type: "text", text: "a " },
          { type: "italic", children: [{ type: "text", text: "b" }] },
        ],
      },
    ]);
  });

  it("deja tal cual lo que WhatsApp no formatea", () => {
    for (const t of ["* así*", "así *", "snake_case_name", "2 * 3 * 4", "**", "*sin cierre", "*a\nb*", "5*6*7"]) {
      assert.deepEqual(parseInline(t), [{ type: "text", text: t }], t);
    }
  });

  it("emoji pegado a la marca sí abre la negrita", () => {
    const [, bold] = parseInline("🛵 *Juan, tienes un pedido E-94*");
    assert.equal(bold.type, "bold");
  });

  it("los enlaces se vuelven tocables y no pierden la puntuación final", () => {
    const url = "https://www.google.com/maps/dir/?api=1&destination=3.3793962,-76.5209730";
    assert.deepEqual(parseInline(`Ruta: ${url}.`), [
      { type: "text", text: "Ruta: " },
      { type: "link", href: url, text: url },
      { type: "text", text: "." },
    ]);
    assert.deepEqual(parseInline("(https://a.co/x_y_z)"), [
      { type: "text", text: "(" },
      { type: "link", href: "https://a.co/x_y_z", text: "https://a.co/x_y_z" },
      { type: "text", text: ")" },
    ]);
  });

  it("un enlace en negrita no se come el asterisco de cierre", () => {
    assert.deepEqual(parseInline("*https://a.co/x*"), [
      { type: "bold", children: [{ type: "link", href: "https://a.co/x", text: "https://a.co/x" }] },
    ]);
  });

  it("www sin protocolo abre con https y la palabra «www» sola no es enlace", () => {
    assert.deepEqual(parseInline("www.clapi.co"), [{ type: "link", href: "https://www.clapi.co", text: "www.clapi.co" }]);
    assert.deepEqual(parseInline("www. hola"), [{ type: "text", text: "www. hola" }]);
  });

  it("con links=false el enlace queda como texto", () => {
    assert.deepEqual(parseInline("https://a.co", false), [{ type: "text", text: "https://a.co" }]);
  });

  it("listas, citas y bloques de código", () => {
    assert.deepEqual(
      parseWhatsapp("- uno\n1. dos\n> cita\n```\ncódigo\n_x_\n```\nfin").map((l) => l.kind),
      ["item", "item", "quote", "block", "line"],
    );
    const block = parseWhatsapp("```a\nb```")[0];
    assert.deepEqual(block, { kind: "block", text: "a\nb" });
  });

  it("un asterisco con espacio no es lista cuando es negrita", () => {
    assert.equal(parseWhatsapp("*Recoge en:* algo")[0].kind, "line");
    assert.equal(parseWhatsapp("* algo")[0].kind, "item");
  });
});
