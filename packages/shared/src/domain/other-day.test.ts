import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatHelpMessage } from "./alerts";
import { isOtherDayReason, mentionsAnotherDay, otherDayReason } from "./other-day";

describe("pedido para otro día", () => {
  it("reconoce el día en el texto", () => {
    for (const t of ["Para mañana", "para manana a las 4", "el jueves a las 4:40 pm", "Jueves 17 de diciembre", "para el 18/12"]) assert.equal(mentionsAnotherDay(t), true, t);
    for (const t of ["A las 2.40 p.", "en 15 min", "ya está listo", "Pedido para las 8 pm", "Calle 12 # 10-20"]) assert.equal(mentionsAnotherDay(t), false, t);
  });

  it("le llega a la central como pedido para otro día, con lo que escribió", () => {
    const reason = otherDayReason("Para mañana: 30 empanadas a la Calle 9 # 40-10");
    assert.equal(isOtherDayReason(reason), true);
    const m = chatHelpMessage({ id: 1, phone: "573001112233", name: "Empanadas Prueba", reason, lastText: null, at: new Date() });
    assert.equal(m.title, "📅 Pedido para otro día · Empanadas Prueba");
    assert.match(m.body, /Para mañana: 30 empanadas.*Prográmalo con el restaurante\./);
  });
});
