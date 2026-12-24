import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  HELP_ASKS,
  SALUTATIONS,
  asksHowItWorks,
  asksWhoIAm,
  dayGreeting,
  firstOfDay,
  helpText,
  isBareGreeting,
  isBareThanks,
  isPlainYes,
  onlyAsksWhoIAm,
  salutation,
  startOfCaliDay,
  withGreeting,
} from "./greeting";

/** Una hora de Cali (UTC−5) como Date. */
const cali = (iso: string) => new Date(`${iso}-05:00`);

describe("dayGreeting: según la hora de Cali", () => {
  it("de 00:00 a 11:59, buenos días", () => {
    for (const at of ["2026-11-20T00:00:00", "2026-11-20T06:30:00", "2026-11-20T11:59:59"]) {
      assert.equal(dayGreeting(cali(at)), "Buenos días", at);
    }
  });

  it("de 12:00 a 18:59, buenas tardes", () => {
    for (const at of ["2026-11-20T12:00:00", "2026-11-20T15:00:00", "2026-11-20T18:59:59"]) {
      assert.equal(dayGreeting(cali(at)), "Buenas tardes", at);
    }
  });

  it("de 19:00 a 23:59, buenas noches", () => {
    for (const at of ["2026-11-20T19:00:00", "2026-11-20T23:59:59"]) {
      assert.equal(dayGreeting(cali(at)), "Buenas noches", at);
    }
  });

  it("usa la hora de Cali, no la del servidor (UTC)", () => {
    // 02:00 UTC del 21 son las 21:00 del 20 en Cali.
    assert.match(dayGreeting(new Date("2026-11-21T02:00:00Z")), /^Buenas noches/);
  });
});

describe("firstOfDay: el día es el de Cali", () => {
  const now = cali("2026-11-20T15:00:00");

  it("si nunca se le escribió, es el primero", () => {
    assert.equal(firstOfDay(null, now), true);
  });

  it("si se le escribió ayer (aunque sea a las 23:59), es el primero", () => {
    assert.equal(firstOfDay(cali("2026-11-19T23:59:00"), now), true);
  });

  it("si ya se le escribió hoy, no", () => {
    assert.equal(firstOfDay(cali("2026-11-20T00:01:00"), now), false);
    assert.equal(firstOfDay(cali("2026-11-20T14:59:00"), now), false);
  });

  it("la medianoche es la de Cali: las 20:00 de Cali ya son otro día en UTC, pero no aquí", () => {
    assert.equal(startOfCaliDay(cali("2026-11-20T20:00:00")).toISOString(), "2026-11-20T05:00:00.000Z");
    assert.equal(firstOfDay(cali("2026-11-20T08:00:00"), cali("2026-11-20T20:30:00")), false);
  });
});

describe("isBareGreeting", () => {
  it("reconoce saludos sueltos, con emojis, signos y letras alargadas", () => {
    for (const t of ["Hola", "hola!", "Holaaa 👋", "Buenas", "buenas tardes", "Buenos días", "Buen día", "buenas noches, ¿cómo va?", "Hola, buenas.", "Qué más pues", "Saludos", "Buenaaas"]) {
      assert.equal(isBareGreeting(t), true, t);
    }
  });

  it("no confunde un saludo con un pedido o una pregunta", () => {
    for (const t of [
      "Hola, tenemos domi: Marta, 3001234567, Calle 10 # 5-20",
      "buenas, me regalas un domi",
      "hola el pedido ya está listo",
      "todo bien",
      "ok",
      "gracias",
      "Calle 10 # 5-20",
      "",
    ]) {
      assert.equal(isBareGreeting(t), false, t);
    }
  });
});

describe("asksWhoIAm", () => {
  it("reconoce las formas de preguntar con quién se habla", () => {
    for (const t of ["¿Quién eres?", "quien es usted", "¿Con quién hablo?", "con quien tengo el gusto", "¿eres un bot?", "Es un bot?", "usted es una persona?", "¿Qué es esto?", "estoy hablando con un robot?", "quien me escribe?"]) {
      assert.equal(asksWhoIAm(t), true, t);
    }
  });

  it("no lo confunde con el resto de la conversación", () => {
    for (const t of ["el cliente es una persona mayor", "¿quién va por el pedido?", "domi para un bot de cumpleaños", "hola", "¿ya llegó el domi?"]) {
      assert.equal(asksWhoIAm(t), false, t);
    }
  });

  it("sabe si el mensaje solo preguntaba eso o si trae algo más", () => {
    assert.equal(onlyAsksWhoIAm("Buenas, ¿con quién hablo?"), true);
    assert.equal(onlyAsksWhoIAm("¿eres un bot?"), true);
    assert.equal(onlyAsksWhoIAm("¿eres un bot? necesito un domi a la calle 10"), false);
  });
});

describe("withGreeting", () => {
  it("el saludo va arriba, separado por una línea; sin saludo, el texto tal cual", () => {
    assert.equal(withGreeting("¡Hola!", "Texto"), "¡Hola!\n\nTexto");
    assert.equal(withGreeting(null, "Texto"), "Texto");
  });
});

describe("salutation y helpText: saludos según la hora, sin nombre ni «¡!», alternando", () => {
  const at = (iso: string) => new Date(`2026-11-29T${iso}-05:00`);
  it("de mañana, de tarde y de noche, su saludo, sin signos de exclamación", () => {
    assert.ok((SALUTATIONS.dia as readonly string[]).includes(salutation(at("08:00:00"), 1)));
    assert.ok((SALUTATIONS.tarde as readonly string[]).includes(salutation(at("15:00:00"), 1)));
    assert.ok((SALUTATIONS.noche as readonly string[]).includes(salutation(at("21:30:00"), 1)));
    for (const list of Object.values(SALUTATIONS)) for (const t of list) assert.doesNotMatch(t, /[¡!]/);
  });
  it("cambia de un minuto al siguiente y es la misma en el mismo minuto", () => {
    const seen = new Set([0, 1, 2].map((m) => helpText(at(`21:3${m}:00`), 7)));
    assert.ok(seen.size > 1, [...seen].join(" | "));
    assert.equal(helpText(at("21:30:05"), 7), helpText(at("21:30:50"), 7));
  });
  it("«Buenas noches, ¿en qué te puedo ayudar?»; con el saludo del día encima, solo la pregunta", () => {
    assert.match(helpText(at("21:30:00"), 7), /^(Hola, )?[Bb]uenas noches, ¿en qué te/);
    assert.ok(HELP_ASKS.map((a) => a.charAt(0).toUpperCase() + a.slice(1)).includes(helpText(at("21:30:00"), 7, { greeted: true })));
  });
  it("la bienvenida solo la primera vez", () => {
    assert.equal(dayGreeting(at("21:30:00"), { firstEver: true }), "Buenas noches, bienvenido a Express Cali");
    assert.equal(dayGreeting(at("21:30:00")), "Buenas noches");
  });
});

describe("asksHowItWorks: pregunta cómo se pide", () => {
  it("sí", () => {
    for (const t of ["¿cómo hago un pedido?", "Hola, como pido un domicilio", "cómo funciona?", "qué datos te mando?", "como se hace el pedido"]) assert.equal(asksHowItWorks(t), true, t);
  });
  it("no", () => {
    for (const t of ["necesito un domi", "hola buenas noches", "cómo va el pedido A-12?", "cuánto vale"]) assert.equal(asksHowItWorks(t), false, t);
  });
});

describe("isBareThanks: un gracias o un ok que no pide nada", () => {
  it("se calla", () => {
    for (const t of ["gracias", "Muchas gracias!!", "mil gracias 🙏", "ok", "Ok 👍", "👍", "🙏🙏", "dale gracias", "listo, gracias", "perfecto", "de acuerdo", "Gracias, buenas noches", "graciaaas"]) {
      assert.equal(isBareThanks(t), true, t);
    }
  });
  it("no se calla si trae algo más, o si «listo» va solo (la comida ya está)", () => {
    for (const t of ["gracias, otro a la calle 10", "ok el cliente es Marta 3001234567", "listo", "ya está listo", "gracias por el domi, ¿cuánto fue?", "", "  "]) {
      assert.equal(isBareThanks(t), false, t);
    }
  });
  it("un agradecimiento que se alarga con cortesías también se calla (21/12)", () => {
    for (const t of ["Muchas gracias expréss 🥭🙏🏻🛵 todos los domis de hoy", "Gracias por todo el servicio de hoy", "Muchas gracias por la ayuda, buenas noches", "Gracias a todo el equipo"]) {
      assert.equal(isBareThanks(t), true, t);
    }
  });
  it("pero no si trae algo que la central o el modelo deben leer", () => {
    for (const t of ["Gracias, pasan por el reintegro del dinero", "Gracias ya el señor canceló", "Muchas gracias. Ya está listo", "Gracias, necesito otro domi", "Gracias por todo, mándame otro a la Cra 98 # 45-30", "Gracias por comunicarte con Darfresas. En este momento no podemos responder"]) {
      assert.equal(isBareThanks(t), false, t);
    }
  });
  it("con un pedido a medio armar, solo agradecer: «dale», «ok» o un 👍 pueden ser confirmar", () => {
    assert.equal(isBareThanks("muchas gracias", { strict: true }), true);
    for (const t of ["dale", "ok", "👍", "listo gracias", "perfecto gracias"]) assert.equal(isBareThanks(t, { strict: true }), false, t);
  });
});

describe("isPlainYes: aceptar con palabras (12/12)", () => {
  it("acepta sin datos nuevos", () => {
    for (const text of ["Si", "Sí", "siii", "Okk", "ok 👍", "Perfecto", "Correcto", "Perfecto, correcto", "Todo esta bien", "Todo está bien", "Ya puede pasar el domi", "Dale", "Listo", "Confirmo", "de una"]) {
      assert.equal(isPlainYes(text), true, text);
    }
  });

  it("con datos, dudas o un no, no es aceptar", () => {
    for (const text of ["", "No", "si pero cambia la dirección", "Calle 10 # 5-20", "listo en 15", "¿cuánto vale?", "gracias", "Hola", "ya no", "todo bien?"]) {
      assert.equal(isPlainYes(text), false, text);
    }
  });
});
