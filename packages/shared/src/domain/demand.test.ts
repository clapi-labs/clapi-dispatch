import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_DEMAND_CONFIG,
  INITIAL_DEMAND_STATE,
  demandSignal,
  demandSummary,
  isBusyDemand,
  modeForDemand,
  normalizeDemandConfig,
  pendingDemandChange,
  returnsDemand,
  stepDemand,
  validateDemandConfig,
  type DemandMetrics,
  type DemandState,
} from "./demand";

/**
 * La demanda (docs/ALGORITMO.md, «Demanda»): cuatro niveles con la foto de
 * ahora, como la mide la central a mano. Sube rápido y directo al nivel que
 * pide; baja de a uno y solo si la calma se mantiene.
 */

const c = DEFAULT_DEMAND_CONFIG;
const T0 = new Date("2026-11-17T15:00:00-05:00"); // 3 p.m.: la hora no cuenta

/** 10 motos con GPS, todas libres, nada en el aire: se cambia lo que haga falta. */
const metrics = (m: Partial<DemandMetrics>): DemandMetrics => ({
  waiting: 0,
  scheduled: 0,
  arrivals: 0,
  windowMin: c.windowMin,
  connected: 10,
  live: 10,
  counted: 10,
  free: 10,
  carried: 0,
  ...m,
});

const calm = metrics({ free: 4, carried: 8, waiting: 1 });
const normal = metrics({ free: 0, carried: 12, waiting: 6 });
const high = metrics({ free: 0, carried: 22, waiting: 8 });
const veryHigh = metrics({ free: 0, carried: 28, waiting: 12 });

/** Corre un tick cada 5 s durante `seconds`, con la misma medición. */
function run(state: DemandState, m: DemandMetrics, from: Date, seconds: number) {
  let s = state;
  const changes: Date[] = [];
  for (let t = 0; t <= seconds; t += 5) {
    const now = new Date(from.getTime() + t * 1000);
    const r = stepDemand(s, m, c, now);
    if (r.changed) changes.push(now);
    s = r.state;
  }
  return { state: s, changes };
}

const at = (base: Date, seconds: number) => new Date(base.getTime() + seconds * 1000);
const stateAt = (level: DemandState["level"]): DemandState => ({ level, since: T0, candidateSince: null, measuredAt: T0, signal: level });

describe("la foto de un momento, con los ejemplos de la central", () => {
  it("tres motos desocupadas y un pedido en el aire: baja, nunca alta", () => {
    assert.equal(demandSignal(metrics({ counted: 8, free: 3, carried: 6, waiting: 1, arrivals: 12 }), c), "baja");
  });

  it("muchos pedidos entrando ya no la sube si hay motos sentadas", () => {
    assert.equal(demandSignal(metrics({ free: 5, carried: 6, waiting: 0, arrivals: 30 }), c), "baja");
  });

  it("10 motos, las 10 ocupadas y 10 o menos en el aire: normal", () => {
    assert.equal(demandSignal(metrics({ free: 0, carried: 12, waiting: 10 }), c), "normal");
    assert.equal(demandSignal(normal, c), "normal");
  });

  it("todas ocupadas y salen más pedidos que motos: alta", () => {
    assert.equal(demandSignal(metrics({ free: 0, carried: 12, waiting: 11 }), c), "alta");
  });

  it("todas cargadas (dos por moto o más): alta", () => {
    assert.equal(demandSignal(high, c), "alta");
  });

  it("todas con tres y muchos en el aire: muy alta", () => {
    // 15 motos con tres cada una y 25 en el aire.
    assert.equal(demandSignal(metrics({ counted: 15, free: 0, carried: 45, waiting: 25 }), c), "muy_alta");
    assert.equal(demandSignal(veryHigh, c), "muy_alta");
  });

  it("muy alta depende de cuántas motos hay, con un mínimo", () => {
    // Con 15 motos hacen falta 15 en el aire; con 4, el mínimo de 8.
    assert.equal(demandSignal(metrics({ counted: 15, free: 0, carried: 45, waiting: 14 }), c), "alta");
    assert.equal(demandSignal(metrics({ counted: 4, free: 0, carried: 12, waiting: 7 }), c), "alta");
    assert.equal(demandSignal(metrics({ counted: 4, free: 0, carried: 12, waiting: 8 }), c), "muy_alta");
  });

  it("una moto libre no la deja en baja si las demás van cargadas", () => {
    assert.equal(demandSignal(metrics({ free: 1, carried: 25, waiting: 0 }), c), "alta");
  });

  it("más en el aire que motos libres no es baja", () => {
    assert.equal(demandSignal(metrics({ free: 2, carried: 9, waiting: 3 }), c), "normal");
  });

  it("sin motos con GPS: según lo que está en el aire", () => {
    const none = { counted: 0, live: 0, connected: 0, free: 0, carried: 0 };
    assert.equal(demandSignal(metrics({ ...none, waiting: 0 }), c), "baja");
    assert.equal(demandSignal(metrics({ ...none, waiting: 2 }), c), "alta");
    assert.equal(demandSignal(metrics({ ...none, waiting: 8 }), c), "muy_alta");
  });
});

describe("sube rápido y directo", () => {
  it("después de riseMin seguidos, no antes", () => {
    const early = run(INITIAL_DEMAND_STATE(T0), high, T0, c.riseMin * 60 - 5);
    assert.equal(early.state.level, "baja");
    const { state, changes } = run(INITIAL_DEMAND_STATE(T0), high, T0, c.riseMin * 60);
    assert.equal(state.level, "alta");
    assert.equal(changes[0]!.getTime() - T0.getTime(), c.riseMin * 60_000);
  });

  it("de baja a muy alta de una vez", () => {
    assert.equal(run(INITIAL_DEMAND_STATE(T0), veryHigh, T0, c.riseMin * 60).state.level, "muy_alta");
  });

  it("sube al nivel que pide en el momento de subir", () => {
    let s = run(INITIAL_DEMAND_STATE(T0), high, T0, 30).state;
    s = run(s, normal, at(T0, 35), 40).state; // sigue pidiendo subir, ahora a normal
    assert.equal(s.level, "normal");
  });

  it("si se corta, la cuenta vuelve a empezar", () => {
    let s = run(INITIAL_DEMAND_STATE(T0), high, T0, 50).state;
    s = stepDemand(s, calm, c, at(T0, 55)).state;
    assert.equal(s.candidateSince, null);
    s = run(s, high, at(T0, 60), 50).state;
    assert.equal(s.level, "baja");
  });

  it("dice a qué nivel va y cuánto le falta", () => {
    const { state } = run(INITIAL_DEMAND_STATE(T0), high, T0, 20);
    assert.deepEqual(pendingDemandChange(state, c, at(T0, 20)), { to: "alta", minutesLeft: 1 });
  });
});

describe("baja de a uno", () => {
  it("después de fallMin seguidos, un nivel", () => {
    const early = run(stateAt("alta"), calm, T0, (c.fallMin - 1) * 60);
    assert.equal(early.state.level, "alta");
    const { state, changes } = run(stateAt("alta"), calm, T0, c.fallMin * 60);
    assert.equal(state.level, "normal");
    assert.equal(changes.length, 1);
  });

  it("de muy alta a baja pasa por alta y normal", () => {
    const { state, changes } = run(stateAt("muy_alta"), calm, T0, 3 * c.fallMin * 60 + 10);
    assert.equal(state.level, "baja");
    assert.equal(changes.length, 3);
  });

  it("un momento que pide subir corta la cuenta para bajar", () => {
    let s = run(stateAt("alta"), calm, T0, (c.fallMin - 1) * 60).state;
    s = stepDemand(s, veryHigh, c, at(T0, c.fallMin * 60 - 55)).state;
    s = run(s, calm, at(T0, c.fallMin * 60 - 50), 60).state;
    assert.equal(s.level, "alta");
  });

  it("dice a qué nivel baja", () => {
    const { state } = run(stateAt("alta"), calm, T0, 60);
    assert.deepEqual(pendingDemandChange(state, c, at(T0, 60)), { to: "normal", minutesLeft: c.fallMin - 1 });
  });
});

describe("no cambia a cada rato", () => {
  it("una situación que sube y baja cada 30 s no mueve el nivel", () => {
    let s = INITIAL_DEMAND_STATE(T0);
    let changes = 0;
    for (let i = 0; i < 120; i++) {
      const r = run(s, i % 2 ? high : calm, at(T0, i * 30), 25);
      s = r.state;
      changes += r.changes.length;
    }
    assert.equal(changes, 0);
    assert.equal(s.level, "baja");
  });

  it("si el tick deja de medir un rato, lo acumulado no cuenta", () => {
    let s = run(INITIAL_DEMAND_STATE(T0), high, T0, 30).state;
    const r = stepDemand(s, high, c, at(T0, 30 + 600));
    s = r.state;
    assert.equal(r.changed, false);
    assert.equal(s.candidateSince?.getTime(), at(T0, 630).getTime());
  });

  it("el estado guardado antes de los cuatro niveles sigue sirviendo", () => {
    const old: DemandState = { level: "alta", since: T0, candidateSince: null, measuredAt: T0, signal: "media" as never };
    assert.equal(run(old, calm, T0, c.fallMin * 60).state.level, "normal");
  });
});

describe("lo que ven los demás", () => {
  it("los pesos de cada nivel", () => {
    assert.equal(modeForDemand("baja"), "valle");
    assert.equal(modeForDemand("normal"), "normal");
    assert.equal(modeForDemand("alta"), "pico");
    assert.equal(modeForDemand("muy_alta"), "pico");
  });

  it("los regresos y los reclamos: baja y normal como baja", () => {
    assert.deepEqual((["baja", "normal", "alta", "muy_alta"] as const).map(returnsDemand), ["baja", "baja", "alta", "alta"]);
    assert.equal(isBusyDemand("normal"), false);
    assert.equal(isBusyDemand("muy_alta"), true);
  });

  it("el porqué con sus números", () => {
    assert.equal(demandSummary(metrics({ counted: 8, free: 3, carried: 6, waiting: 1 })), "3 motos libres de 8 · 1 pedido en el aire · 0,8 pedidos por moto");
  });

  it("los umbrales del portal se revisan", () => {
    assert.deepEqual(validateDemandConfig({ ...c, veryHighLoad: "2,8" }), { config: { ...c, veryHighLoad: 2.8 } });
    assert.ok("error" in validateDemandConfig({ ...c, riseMin: 1.5 }));
    assert.ok("error" in validateDemandConfig({ ...c, veryHighMinWaiting: 0 }));
    assert.ok("error" in validateDemandConfig({ ...c, fallMin: undefined }));
    assert.ok("error" in validateDemandConfig({ ...c, highLoad: 3, veryHighLoad: 2.5 }));
  });

  it("lo guardado que no sirve toma el valor por defecto, y los umbrales viejos no cuentan", () => {
    assert.deepEqual(normalizeDemandConfig({ veryHighMinWaiting: 10, riseMin: -1, minWaiting: 5 }), { ...c, veryHighMinWaiting: 10 });
    assert.deepEqual(normalizeDemandConfig(null), c);
  });
});
