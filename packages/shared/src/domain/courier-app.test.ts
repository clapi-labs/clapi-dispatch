import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { agoShort, appActionsFor, appActionsOutOfTurn, canDo, cleanCourierNote, COURIER_NOTE_MAX, debtFree, debtInTurn, deliveryPlace, isAppActionId, navigationLinks, needsCollection, outOfTurnMessage, pesos, revealsCustomer, telHref, tripInTurn, whatsappHref, type TurnStop } from "./courier-app";

describe("pasos del domiciliario en la app", () => {
  it("un pedido nuevo muestra «Ya recogí» y «Cancelar pedido», nada más: «en camino» lo marca el GPS", () => {
    for (const phase of ["unread", "read"] as const) {
      const list = appActionsFor(phase, "delivery");
      assert.deepEqual(list.map((a) => a.id), ["picked", "decline"]);
      assert.equal(list[0].primary, true);
    }
  });

  it("«Voy en camino» de una app vieja sigue valiendo antes de salir, y después ya no", () => {
    assert.equal(canDo("unread", "delivery", "going"), true);
    assert.equal(canDo("read", "delivery", "going"), true);
    assert.equal(canDo("going", "delivery", "going"), false);
    assert.equal(canDo("unread", "errand", "going"), false);
  });

  it("lo que la pantalla ya no muestra antes de recoger sigue valiendo en el servidor", () => {
    for (const action of ["picked", "picked_datafono", "picked_plata"] as const) {
      assert.equal(canDo("unread", "delivery", action), true, action);
      assert.equal(canDo("going", "delivery", action), true, action);
      assert.equal(canDo("carrying", "delivery", action), false, action);
    }
  });

  it("cancelar pide confirmar, y con el pedido ya recogido dice que lo resuelve la central", () => {
    const before = appActionsFor("going", "delivery").find((a) => a.id === "decline")!;
    const after = appActionsFor("carrying", "delivery").find((a) => a.id === "decline")!;
    assert.match(before.confirm!, /otra moto/);
    assert.match(after.confirm!, /central/);
    assert.equal(appActionsFor("undelivered", "delivery").some((a) => a.id === "decline"), false);
    assert.equal(appActionsFor("unread", "errand").some((a) => a.id === "decline"), false);
  });

  it("un pedido que no le toca todavía solo se puede cancelar, y solo antes de recoger", () => {
    for (const phase of ["unread", "read", "going", "at_pickup"] as const) {
      assert.deepEqual(appActionsOutOfTurn(phase, "delivery").map((a) => a.id), ["decline"], phase);
      assert.equal(canDo(phase, "delivery", "decline"), true, phase);
    }
    for (const phase of ["carrying", "at_delivery", "waiting_customer", "undelivered", "delivered"] as const) assert.deepEqual(appActionsOutOfTurn(phase, "delivery"), [], phase);
    assert.deepEqual(appActionsOutOfTurn("unread", "errand"), []);
    assert.equal(appActionsOutOfTurn("unread", "delivery")[0].primary, false);
  });

  it("de camino a la recogida, lo que sigue es «Ya recogí»", () => {
    for (const phase of ["going", "at_pickup"] as const) {
      const list = appActionsFor(phase, "delivery");
      assert.deepEqual(list.map((a) => a.id), ["picked", "decline"]);
      assert.equal(list.filter((a) => a.primary).length, 1);
    }
  });

  it("con el pedido encima: entregado, portería y cliente que no contesta; portería y no contesta piden confirmar", () => {
    const list = appActionsFor("carrying", "delivery");
    assert.deepEqual(
      list.map((a) => a.id),
      ["delivered", "gate", "no_answer", "decline"],
    );
    assert.equal(list[0].confirm, null);
    assert.ok(list[1].confirm);
    assert.ok(list[2].confirm);
  });

  it("esperando al cliente ya no ofrece avisar otra vez que no contesta", () => {
    assert.deepEqual(
      appActionsFor("waiting_customer", "delivery").map((a) => a.id),
      ["delivered", "gate", "decline"],
    );
  });

  it("un pedido no entregado solo se cierra devolviéndolo", () => {
    assert.deepEqual(
      appActionsFor("undelivered", "delivery").map((a) => a.id),
      ["returned"],
    );
  });

  it("un encargo solo tiene «Entregado»", () => {
    assert.deepEqual(
      appActionsFor("unread", "errand").map((a) => a.id),
      ["delivered"],
    );
    assert.deepEqual(appActionsFor("delivered", "errand"), []);
  });

  it("lo terminado o cancelado no tiene pasos", () => {
    for (const phase of ["delivered", "gate", "cancelled", "pending"] as const) assert.deepEqual(appActionsFor(phase, "delivery"), []);
  });

  it("un toque tardío se rechaza contra la fase de ahora", () => {
    assert.equal(canDo("carrying", "delivery", "picked"), false);
    assert.equal(canDo("carrying", "delivery", "delivered"), true);
    assert.equal(canDo("delivered", "delivery", "delivered"), false);
  });

  it("solo reconoce los pasos que existen", () => {
    assert.equal(isAppActionId("picked"), true);
    assert.equal(isAppActionId("borrar"), false);
    assert.equal(isAppActionId(5), false);
  });
});

describe("qué muestra la app del cliente final", () => {
  it("los datos del cliente salen solo con el pedido en la mano", () => {
    for (const phase of ["unread", "read", "going", "at_pickup"] as const) assert.equal(revealsCustomer(phase), false);
    for (const phase of ["carrying", "at_delivery", "waiting_customer", "undelivered"] as const) assert.equal(revealsCustomer(phase), true);
  });

  it("a dónde va: la dirección con el barrio, sin repetirlo si ya viene en ella", () => {
    assert.equal(deliveryPlace("Calle 16 # 100-50 · Apto 402", "Ciudad Jardín"), "Calle 16 # 100-50 · Apto 402, Ciudad Jardín");
    assert.equal(deliveryPlace("Calle 16 # 100-50, ciudad jardín", "Ciudad Jardín"), "Calle 16 # 100-50, ciudad jardín");
    assert.equal(deliveryPlace("Cra 9 # 4-4", null), "Cra 9 # 4-4");
    assert.equal(deliveryPlace(null, "Ciudad Jardín"), null);
    assert.equal(deliveryPlace("  ", "Sur"), null);
  });

  it("hay que cobrar en efectivo, con datáfono o si hay valor por cobrar; la transferencia no", () => {
    assert.equal(needsCollection({ paymentMethod: "efectivo", valueToCollect: null }), true);
    assert.equal(needsCollection({ paymentMethod: "datafono", valueToCollect: null }), true);
    assert.equal(needsCollection({ paymentMethod: null, valueToCollect: 27000 }), true);
    assert.equal(needsCollection({ paymentMethod: "transferencia", valueToCollect: 27000 }), false);
    assert.equal(needsCollection({ paymentMethod: null, valueToCollect: null }), false);
  });
});

describe("textos y enlaces", () => {
  it("la señal del GPS se dice en segundos, minutos u horas", () => {
    const now = new Date("2026-12-16T15:00:00Z").getTime();
    assert.equal(agoShort(new Date(now - 5_000), now), "hace 5 s");
    assert.equal(agoShort(new Date(now - 3 * 60_000), now), "hace 3 min");
    assert.equal(agoShort(new Date(now - 2 * 3600_000), now), "hace 2 h");
    assert.equal(agoShort(null, now), null);
  });

  it("los pesos llevan punto de miles", () => {
    assert.equal(pesos(86000), "$86.000");
    assert.equal(pesos(0), "$0");
  });

  it("el teléfono del restaurante se vuelve enlace de llamada", () => {
    assert.equal(telHref("573001234567"), "tel:+573001234567");
    assert.equal(telHref("3001234567"), "tel:+573001234567");
    assert.equal(telHref(null), null);
    assert.equal(telHref("123"), null);
    assert.equal(telHref("+45 12345678"), "tel:+4512345678");
  });

  it("la nota del pedido se guarda sin sobras, vacía la quita y tiene un límite", () => {
    assert.equal(cleanCourierNote("  Pagó en efectivo\r\n\n\nvuelto 5.000 "), "Pagó en efectivo\nvuelto 5.000");
    assert.equal(cleanCourierNote("  \n "), null);
    assert.equal(cleanCourierNote(null), null);
    assert.equal(cleanCourierNote("a".repeat(COURIER_NOTE_MAX))?.length, COURIER_NOTE_MAX);
    assert.equal(cleanCourierNote("a".repeat(COURIER_NOTE_MAX + 1)), undefined);
    assert.equal(cleanCourierNote(5), undefined);
  });

  it("WhatsApp abre el chat con el indicativo: el 57 si no trae, el suyo si es de otro país", () => {
    assert.equal(whatsappHref("300 123 4567"), "https://wa.me/573001234567");
    assert.equal(whatsappHref("573001234567"), "https://wa.me/573001234567");
    assert.equal(whatsappHref("+1 305 555 0100"), "https://wa.me/13055550100");
    assert.equal(whatsappHref("+45 12345678"), "https://wa.me/4512345678");
    assert.equal(whatsappHref(null), null);
    assert.equal(whatsappHref("123"), null);
  });

  it("Waze y el mapa usan el punto si lo hay, y la dirección si no", () => {
    const withPoint = navigationLinks({ lat: 3.45, lng: -76.53 }, "Cra 45 # 12-30");
    assert.match(withPoint.waze, /ll=3\.45,-76\.53/);
    assert.match(withPoint.maps, /destination=3\.45,-76\.53/);
    const without = navigationLinks(null, "Cra 45 # 12-30");
    assert.match(without.waze, /q=Cra%2045/);
  });
});

describe("la ruta manda: solo la primera parada se puede marcar", () => {
  const route: TurnStop[] = [
    { tipo: "R", pedido: 1 },
    { tipo: "R", pedido: 2 },
    { tipo: "C", pedido: 1 },
    { tipo: "C", pedido: 2 },
  ];

  it("le toca al pedido de la primera parada, a ningún otro", () => {
    assert.equal(tripInTurn(route, 1), true);
    assert.equal(tripInTurn(route, 2), false);
    assert.equal(tripInTurn(route, 99), false);
  });

  it("con la ruta vacía a nadie le toca nada", () => {
    assert.equal(tripInTurn([], 1), false);
  });

  it("un pedido con varias paradas solo se marca cuando la primera es suya, aunque su entrega esté más abajo", () => {
    assert.equal(tripInTurn(route.slice(1), 1), false, "A ya lo recogió, pero la ruta dice recoger B");
    assert.equal(tripInTurn(route.slice(1), 2), true);
    assert.equal(tripInTurn(route.slice(2), 1), true);
  });

  it("una parada de regreso (B) no es de ningún pedido: no habilita pedidos", () => {
    const withReturn: TurnStop[] = [{ tipo: "B", pedido: 7 }, ...route];
    assert.equal(tripInTurn(withReturn, 7), false, "el id de un pendiente no es un pedido");
    assert.equal(tripInTurn(withReturn, 1), false, "primero el regreso");
    assert.equal(debtInTurn(withReturn, [7, 8]), true);
    assert.equal(debtInTurn(withReturn, [9]), false);
  });

  it("un pendiente fuera de la ruta solo se cierra con la ruta vacía", () => {
    assert.equal(debtFree([], [5]), true);
    assert.equal(debtFree(route, [5]), false);
    assert.equal(debtFree([{ tipo: "B", pedido: 5 }, ...route], [5]), true);
    assert.equal(debtFree([...route, { tipo: "B", pedido: 5 }], [5]), false, "al final todavía no le toca");
  });

  it("el aviso de fuera de turno dice qué sigue, o espera a la central", () => {
    assert.equal(outOfTurnMessage("Recoge A-11 en La Esquina"), "Todavía no te toca: ahora recoge A-11 en La Esquina. Si te conviene hacer otra antes, cambia el orden en «Ruta».");
    assert.match(outOfTurnMessage(null), /la central te avisa/);
  });

  it("fuera de turno no hay botones, y el servidor lo revisa además de la fase", () => {
    // La fase dice qué botones tendría; el turno decide si los tiene. Las dos reglas son independientes.
    assert.equal(canDo("going", "delivery", "picked"), true);
    assert.equal(tripInTurn(route, 2), false);
  });
});
