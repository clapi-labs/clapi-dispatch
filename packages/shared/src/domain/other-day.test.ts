import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatHelpMessage } from "./alerts";
import { isOtherDayReason, mentionsAnotherDay, otherDayReason } from "./other-day";

describe("pedido para otro día", () => {
  // Martes 15 de diciembre de 2026, 6:30 pm en Cali.
  const TODAY = new Date("2026-12-15T23:30:00Z");

  it("reconoce otro día en el texto", () => {
    for (const t of ["Para mañana", "para manana a las 4", "el jueves a las 4:40 pm", "Jueves 17 de diciembre", "para el 18/12", "Entrega: 16/12/2026", "día 17 de dic a las 6 pm", "el 17 dic."]) assert.equal(mentionsAnotherDay(t, TODAY), true, t);
    for (const t of ["A las 2.40 p.", "en 15 min", "ya está listo", "Pedido para las 8 pm", "Calle 12 # 10-20", "a las 10 de la mañana"]) assert.equal(mentionsAnotherDay(t, TODAY), false, t);
  });

  it("la fecha de hoy no es otro día: el pedido de una página de pedidos trae la fecha (15/12)", () => {
    const ticket = "👋 Vengo de https://tienda.example.com\nCO-1234567890\n🗓️ 15/12/2026 ⏰ 06:12 pm\n\n*Tipo de servicio: Domicilio*\n\nNombre: Ana Prueba\nTeléfono: 57 3001234567\nDirección: Calle 11 #49b-27 - Casa";
    assert.equal(mentionsAnotherDay(ticket, TODAY), false);
    for (const t of ["hoy martes a las 7", "15 de diciembre a las 8 pm", "para el 15 de Dic a las 5 pm"]) assert.equal(mentionsAnotherDay(t, TODAY), false, t);
  });

  it("le llega a la central como pedido para otro día, con lo que escribió", () => {
    const reason = otherDayReason("Para mañana: 30 empanadas a la Calle 9 # 40-10");
    assert.equal(isOtherDayReason(reason), true);
    const m = chatHelpMessage({ id: 1, phone: "573001112233", name: "Empanadas Prueba", reason, lastText: null, at: new Date() });
    assert.equal(m.title, "📅 Pedido para otro día · Empanadas Prueba");
    assert.match(m.body, /Para mañana: 30 empanadas.*Prográmalo con el restaurante\./);
  });
});
