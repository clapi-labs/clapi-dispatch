import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  aboardBefore,
  idlePayText,
  orderRoute,
  routeChanged,
  routeKey,
  routeMessage,
  sameRestaurant,
  sameTripReturnText,
  type RouteLine,
} from "./route";

/**
 * La ruta del domiciliario con sus regresos (#60): dónde entra un regreso
 * según la demanda, cuál es del mismo restaurante y cómo se le escribe.
 */

const key = (stops: { tipo: string; pedido: number }[]) => stops.map((s) => `${s.tipo}${s.pedido}`);
const datafono = { id: 40, inRoute: true };

describe("orderRoute: solo regresos reales", () => {
  it("sin pendientes no hay regreso", () => {
    const trips = [{ id: 7, stops: ["C" as const] }, { id: 8, stops: ["R" as const, "C" as const] }];
    assert.deepEqual(key(orderRoute(null, trips, [], "baja")), ["C7", "R8", "C8"]);
  });

  it("la plata que no está en la ruta no aparece", () => {
    assert.deepEqual(key(orderRoute(null, [{ id: 7, stops: ["C"] }], [{ id: 41, inRoute: false }], "baja")), ["C7"]);
  });
});

describe("orderRoute: dónde entra un regreso nuevo", () => {
  const trips = [
    { id: 7, stops: ["C" as const] },
    { id: 8, stops: ["R" as const, "C" as const] },
  ];

  it("con demanda baja, apenas entrega lo que lleva y antes de la siguiente recogida", () => {
    assert.deepEqual(key(orderRoute(null, trips, [datafono], "baja")), ["C7", "B40", "R8", "C8"]);
  });

  it("con demanda alta, al final", () => {
    assert.deepEqual(key(orderRoute(null, trips, [datafono], "alta")), ["C7", "R8", "C8", "B40"]);
  });

  it("nunca con comida a bordo: si recoge antes de entregar lo que lleva, espera a entregar los dos", () => {
    const plan = [
      { tipo: "R" as const, pedido: 8 },
      { tipo: "C" as const, pedido: 7 },
      { tipo: "C" as const, pedido: 8 },
    ];
    assert.deepEqual(key(orderRoute(plan, trips, [datafono], "baja")), ["R8", "C7", "C8", "B40"]);
  });

  it("libre: el regreso es lo primero", () => {
    assert.deepEqual(key(orderRoute(null, [{ id: 8, stops: ["R", "C"] }], [datafono], "baja")), ["B40", "R8", "C8"]);
  });

  it("el que el plan ya conoce se queda donde el engine lo puso", () => {
    const plan = [
      { tipo: "C" as const, pedido: 7 },
      { tipo: "R" as const, pedido: 8 },
      { tipo: "C" as const, pedido: 8 },
      { tipo: "B" as const, pedido: 40 },
    ];
    assert.deepEqual(key(orderRoute(plan, trips, [datafono], "baja")), ["C7", "R8", "C8", "B40"]);
  });

  it("un regreso cerrado sale de la ruta aunque el plan lo tenga", () => {
    const plan = [{ tipo: "B" as const, pedido: 40 }, { tipo: "C" as const, pedido: 7 }];
    assert.deepEqual(key(orderRoute(plan, [{ id: 7, stops: ["C"] }], [], "baja")), ["C7"]);
  });
});

describe("sameRestaurant", () => {
  it("por id si los dos lo tienen", () => {
    assert.ok(sameRestaurant({ restaurantId: 3, restaurantName: "A" }, { restaurantId: 3, restaurantName: "B" }));
    assert.ok(!sameRestaurant({ restaurantId: 3, restaurantName: "Donde Lucho" }, { restaurantId: 4, restaurantName: "Donde Lucho" }));
  });

  it("si no, por el nombre sin tildes ni mayúsculas", () => {
    assert.ok(sameRestaurant({ restaurantId: null, restaurantName: "Café Óscar" }, { restaurantId: 4, restaurantName: "cafe oscar" }));
    assert.ok(!sameRestaurant({ restaurantId: null, restaurantName: "" }, { restaurantId: null, restaurantName: "" }));
  });
});

describe("routeMessage: la ruta en un mensaje aparte", () => {
  const NOW = new Date("2026-12-13T23:17:00Z"); // 18:17 en Cali
  const tres: RouteLine[] = [
    { tipo: "C", code: "A-07", restaurant: "Donde Lucho", zone: "San Fernando" },
    { tipo: "R", code: "A-08", restaurant: "La Brasa", zone: "El Peñón", readyAt: new Date("2026-12-13T23:28:00Z") },
    { tipo: "C", code: "A-08", restaurant: "La Brasa", zone: "El Peñón" },
    { tipo: "B", reason: "datafono", restaurant: "Donde Lucho" },
  ];
  const steps = (text: string | null) => text!.split("\n\n")[1];

  it("pasos numerados con flechas, y en las recogidas la hora a la que está la comida", () => {
    assert.equal(
      routeMessage(tres, { now: NOW }),
      [
        "🧭 *Tu ruta recomendada*",
        "",
        "1️⃣ Entrega A-07 (San Fernando)",
        "⬇️",
        "2️⃣ Recoge A-08 en La Brasa · lista a las 18:28",
        "⬇️",
        "3️⃣ Entrega A-08 (El Peñón)",
        "⬇️",
        "4️⃣ Devuelve el datáfono en Donde Lucho",
        "",
        "Hazla en este orden. Si cambia, te la mandamos otra vez.",
      ].join("\n"),
    );
  });

  it("actualizada, y la comida que ya está lista", () => {
    const text = routeMessage(tres, { updated: true, now: new Date("2026-12-13T23:40:00Z") });
    assert.ok(text?.startsWith("🔄 *Tu ruta actualizada*"));
    assert.match(steps(text), /Recoge A-08 en La Brasa · ya está lista/);
  });

  it("con tres paradas sale; con una sola no", () => {
    assert.match(steps(routeMessage(tres.slice(0, 3), { now: NOW })), /^1️⃣ Entrega A-07/);
    assert.equal(routeMessage(tres.slice(0, 1)), null);
    assert.equal(routeMessage([]), null);
  });

  it("un solo pedido (recoger y entregar) no lleva ruta: el mensaje ya lo dice", () => {
    assert.equal(routeMessage(tres.slice(1, 3)), null);
  });

  it("un pedido y un regreso sí", () => {
    assert.equal(steps(routeMessage([tres[0], tres[3]])), "1️⃣ Entrega A-07 (San Fernando)\n⬇️\n2️⃣ Devuelve el datáfono en Donde Lucho");
  });

  it("la plata, la espera y la devolución del pedido", () => {
    const text = routeMessage([
      { tipo: "W", code: "A-09", restaurant: "X", zone: null },
      { tipo: "V", code: "A-09", restaurant: "X", zone: null },
      { tipo: "B", reason: "plata", restaurant: "La Brasa" },
    ]);
    assert.equal(steps(text), "1️⃣ Espera al cliente de A-09\n⬇️\n2️⃣ Devuelve A-09 en X\n⬇️\n3️⃣ Paga en La Brasa");
  });

  it("cada paso es corto para leerlo en el celular", () => {
    for (const line of steps(routeMessage(tres, { now: NOW })).split("\n")) assert.ok(line.length <= 50, line);
  });
});

describe("routeChanged: cuándo se manda la ruta otra vez", () => {
  const keys = (...k: string[]) => k;
  it("la primera vez, sí", () => assert.ok(routeChanged(null, keys("R:A-1", "C:A-1"))));
  it("si avanza (se van las que hizo), no", () => assert.ok(!routeChanged(keys("R:A-1", "R:A-2", "C:A-1", "C:A-2"), keys("C:A-1", "C:A-2"))));
  it("si entra una parada nueva, sí", () => assert.ok(routeChanged(keys("R:A-1", "C:A-1"), keys("R:A-1", "C:A-1", "R:A-3"))));
  it("si cambia el orden, sí", () => assert.ok(routeChanged(keys("C:A-1", "C:A-2"), keys("C:A-2", "C:A-1"))));
  it("la clave de un regreso es por motivo y restaurante", () =>
    assert.equal(routeKey({ tipo: "B", reason: "plata", restaurant: "La Brasa" }), "B:plata:La Brasa"));
});

describe("mensajes de los regresos", () => {
  it("«Aprovecha y…» cuando recoge donde tiene un pendiente", () => {
    assert.equal(sameTripReturnText(["datafono"], "Donde Lucho"), "♻️ *Aprovecha y devuelve el datáfono en Donde Lucho.*");
    assert.equal(sameTripReturnText(["plata"], "Donde Lucho"), "♻️ *Aprovecha y paga en Donde Lucho.*");
    assert.equal(sameTripReturnText(["plata", "datafono"], "X"), "♻️ *Aprovecha y devuelve el datáfono y paga en X.*");
    assert.equal(sameTripReturnText([], "X"), null);
  });

  it("«Aprovecha: pasa por X a pagar» con la moto libre", () => {
    assert.equal(idlePayText("Donde Lucho", "A-07 y A-08"), "💵 Aprovecha: pasa por Donde Lucho a pagar (A-07 y A-08). Cuando lo hagas, toca «Ya pagué».");
  });
});

describe("aboardBefore: se devuelve a recoger con comida encima", () => {
  it("lo recogido (solo queda su entrega) que va después de la recogida nueva", () => {
    const route = [{ tipo: "R" as const, pedido: 2 }, { tipo: "C" as const, pedido: 1 }, { tipo: "C" as const, pedido: 2 }];
    assert.deepEqual(aboardBefore(route, 2), [1]);
  });

  it("si entrega primero, o si lo otro tampoco lo ha recogido, nada", () => {
    assert.deepEqual(aboardBefore([{ tipo: "C", pedido: 1 }, { tipo: "R", pedido: 2 }, { tipo: "C", pedido: 2 }], 2), []);
    assert.deepEqual(aboardBefore([{ tipo: "R", pedido: 2 }, { tipo: "R", pedido: 1 }, { tipo: "C", pedido: 1 }, { tipo: "C", pedido: 2 }], 2), []);
    assert.deepEqual(aboardBefore([{ tipo: "C", pedido: 1 }], 2), []);
  });
});
