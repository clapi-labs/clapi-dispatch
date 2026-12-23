/**
 * La demanda de la operación (docs/ALGORITMO.md, «Demanda»): cuatro niveles,
 * medidos con la foto de este momento (motos libres, pedidos por moto, pedidos
 * en el aire) y no con el reloj ni con lo que entró hace un rato. Es como la
 * mide la central a mano: con motos sentadas es baja, con todas ocupadas es
 * normal, con todas cargadas y siguen saliendo es alta, y con todas en tres y
 * muchos en el aire es muy alta. Decide las reglas con que el algoritmo
 * asigna; es una sola para toda la operación.
 *
 * Aquí solo está el cálculo, puro: la medición sale de la base en
 * `db/demand.ts` y el tick la corre cada pocos segundos.
 */

export type DemandLevel = "baja" | "normal" | "alta" | "muy_alta";

/** De menos a más. */
export const DEMAND_LEVELS: readonly DemandLevel[] = ["baja", "normal", "alta", "muy_alta"];

const rank = (level: DemandLevel) => DEMAND_LEVELS.indexOf(level);

/** El nivel que pide la foto de este momento, antes de esperar a que se mantenga. */
export type DemandSignal = DemandLevel;

/** Los números de un momento. Son los que se muestran y se guardan con cada cambio. */
export type DemandMetrics = {
  /** En el aire: pendientes sin moto cuya comida está lista o lo estará dentro del horizonte. */
  waiting: number;
  /** Pendientes con la comida para más tarde: no cuentan todavía. */
  scheduled: number;
  /** Pedidos que entraron en la ventana (sin los cancelados). Solo se muestra: no decide el nivel. */
  arrivals: number;
  windowMin: number;
  /** Conectadas: disponibles u ocupadas, activas. */
  connected: number;
  /** Conectadas con el GPS en vivo. */
  live: number;
  /** Las que cuentan para la operación: las de GPS en vivo; si ninguna lo tiene
   *  (operación sin GPS todavía), todas las conectadas. */
  counted: number;
  /** De las que cuentan, las que no llevan ningún pedido. */
  free: number;
  /** Los pedidos abiertos que llevan las que cuentan, entre todas. Las mediciones
   *  de antes de los cuatro niveles no lo tienen. */
  carried?: number;
};

/** Los umbrales. Se cambian desde el portal; el siguiente cálculo ya los usa. */
export type DemandConfig = {
  /** Alta: las motos llevan esto en promedio, o hay más pedidos en el aire que motos. */
  highLoad: number;
  /** Muy alta: las motos llevan esto en promedio… */
  veryHighLoad: number;
  /** …y hay en el aire esto por cada moto… */
  veryHighWaitingPerCourier: number;
  /** …y como mínimo esto (con pocas motos, unos pocos en el aire no son muy alta). */
  veryHighMinWaiting: number;
  /** La ventana para contar los pedidos que entran, en minutos (solo se muestra). */
  windowMin: number;
  /** Un pendiente cuenta como en el aire si su comida está lista dentro de estos minutos. */
  horizonMin: number;
  /** Minutos seguidos pidiendo un nivel más alto para subir. Sube directo al que pide. */
  riseMin: number;
  /** Minutos seguidos pidiendo uno más bajo para bajar. Baja de a un nivel. */
  fallMin: number;
};

export const DEFAULT_DEMAND_CONFIG: DemandConfig = {
  highLoad: 2,
  veryHighLoad: 2.5,
  veryHighWaitingPerCourier: 1,
  veryHighMinWaiting: 8,
  windowMin: 15,
  horizonMin: 10,
  riseMin: 1,
  fallMin: 3,
};

/** Si el tick deja de medir más que esto, lo que venía acumulando no cuenta:
 *  no se sabe qué pasó en el hueco. */
export const MAX_GAP_MS = 60_000;

/** Pedidos por moto en promedio, entre las que cuentan. */
export const demandLoad = (m: Pick<DemandMetrics, "counted" | "carried">) => (m.counted ? (m.carried ?? 0) / m.counted : 0);

/** Desde cuántos en el aire es muy alta, con las motos de ahora. */
export const veryHighWaiting = (m: Pick<DemandMetrics, "counted">, c: DemandConfig) =>
  Math.max(c.veryHighMinWaiting, Math.ceil(c.veryHighWaitingPerCourier * m.counted));

/**
 * El nivel de la foto de ahora:
 * - muy alta: llevan `veryHighLoad` o más en promedio y hay muchos en el aire;
 * - baja: hay motos sentadas (libres) para lo que está en el aire, y las demás no van cargadas;
 * - alta: más en el aire que motos, o llevan `highLoad` o más en promedio;
 * - normal: lo demás (casi todas ocupadas, con lo que está en el aire cubierto).
 */
export function demandSignal(m: DemandMetrics, c: DemandConfig): DemandSignal {
  if (!m.counted) return m.waiting >= c.veryHighMinWaiting ? "muy_alta" : m.waiting ? "alta" : "baja";
  const load = demandLoad(m);
  if (load >= c.veryHighLoad && m.waiting >= veryHighWaiting(m, c)) return "muy_alta";
  if (m.free >= 1 && m.waiting <= m.free && load < c.highLoad) return "baja";
  if (m.waiting > m.counted || load >= c.highLoad) return "alta";
  return "normal";
}

export type DemandState = {
  level: DemandLevel;
  /** Desde cuándo está en este nivel. */
  since: Date;
  /** Desde cuándo la medición pide otro nivel hacia el mismo lado, sin cortarse. Nulo si no lo pide. */
  candidateSince: Date | null;
  /** La última medición: si quedó muy atrás, lo acumulado no cuenta. */
  measuredAt: Date | null;
  /** Lo que pidió la última medición: dice hacia qué lado va la cuenta. */
  signal?: DemandSignal | null;
};

export const INITIAL_DEMAND_STATE = (now: Date): DemandState => ({ level: "baja", since: now, candidateSince: null, measuredAt: null, signal: null });

const side = (level: DemandLevel, signal: DemandSignal | null | undefined) => (signal ? Math.sign(rank(signal) - rank(level)) : 0);

/**
 * Un paso: con la medición de ahora, el estado que sigue. Sube si la medición
 * pide un nivel más alto sin cortarse durante `riseMin`, y sube directo al que
 * pide; baja si pide uno más bajo durante `fallMin`, y baja de a uno. Un
 * momento en el que no lo pide, o que pide hacia el otro lado, vuelve a
 * empezar la cuenta.
 */
export function stepDemand(
  state: DemandState,
  metrics: DemandMetrics,
  config: DemandConfig,
  now: Date,
): { state: DemandState; signal: DemandSignal; changed: boolean } {
  const signal = demandSignal(metrics, config);
  const way = side(state.level, signal);
  const gap = state.measuredAt ? now.getTime() - state.measuredAt.getTime() : Infinity;

  if (!way) return { state: { ...state, candidateSince: null, measuredAt: now, signal }, signal, changed: false };

  const sameWay = side(state.level, state.signal) === way;
  const candidateSince = state.candidateSince && sameWay && gap <= MAX_GAP_MS ? state.candidateSince : now;
  const needMs = (way > 0 ? config.riseMin : config.fallMin) * 60_000;
  if (now.getTime() - candidateSince.getTime() >= needMs) {
    const level = way > 0 ? signal : DEMAND_LEVELS[rank(state.level) - 1];
    return { state: { level, since: now, candidateSince: null, measuredAt: now, signal }, signal, changed: true };
  }
  return { state: { ...state, candidateSince, measuredAt: now, signal }, signal, changed: false };
}

/** Si la medición viene pidiendo otro nivel: a cuál pasa y cuántos minutos le faltan. */
export function pendingDemandChange(state: Pick<DemandState, "level" | "candidateSince" | "signal">, config: DemandConfig, now: Date) {
  const way = side(state.level, state.signal);
  if (!state.candidateSince || !way || !state.signal) return null;
  const to = way > 0 ? state.signal : DEMAND_LEVELS[rank(state.level) - 1];
  const needMs = (way > 0 ? config.riseMin : config.fallMin) * 60_000;
  const leftMs = Math.max(0, needMs - (now.getTime() - state.candidateSince.getTime()));
  return { to, minutesLeft: Math.ceil(leftMs / 60_000) };
}

/** Alta o muy alta: hay que darse prisa. Es lo que mira lo que solo distingue dos
 *  casos (cuándo se vuelve al restaurante, quién atiende un reclamo). */
export const isBusyDemand = (level: DemandLevel) => level === "alta" || level === "muy_alta";

/** Los regresos al restaurante y los reclamos conocen dos casos: baja y normal van como baja. */
export const returnsDemand = (level: DemandLevel): "alta" | "baja" => (isBusyDemand(level) ? "alta" : "baja");

/** Los pesos del algoritmo para cada nivel: valle reparte parejo, pico va por la rapidez. */
export const modeForDemand = (level: DemandLevel): "pico" | "normal" | "valle" =>
  isBusyDemand(level) ? "pico" : level === "normal" ? "normal" : "valle";

export const DEMAND_LABEL: Record<DemandLevel, string> = {
  baja: "Demanda baja",
  normal: "Demanda normal",
  alta: "Demanda alta",
  muy_alta: "Demanda muy alta",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** El porqué, como lo lee la central: «3 motos libres de 10 · 1 pedido en el aire · 1,2 pedidos por moto». */
export function demandSummary(m: DemandMetrics) {
  const free = `${plural(m.free, "moto libre", "motos libres")} de ${m.counted}`;
  const waiting = plural(m.waiting, "pedido en el aire", "pedidos en el aire");
  const load = `${demandLoad(m).toFixed(1).replace(".", ",")} pedidos por moto`;
  return `${free} · ${waiting} · ${load}`;
}

/** Revisa los umbrales que manda el portal. */
export function validateDemandConfig(body: unknown): { config: DemandConfig } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const fields: { key: keyof DemandConfig; label: string; min: number; max: number; integer: boolean }[] = [
    { key: "highLoad", label: "Pedidos por moto para alta", min: 0.5, max: 10, integer: false },
    { key: "veryHighLoad", label: "Pedidos por moto para muy alta", min: 0.5, max: 10, integer: false },
    { key: "veryHighWaitingPerCourier", label: "En el aire por moto para muy alta", min: 0.1, max: 10, integer: false },
    { key: "veryHighMinWaiting", label: "Mínimo en el aire para muy alta", min: 1, max: 200, integer: true },
    { key: "windowMin", label: "Ventana de pedidos que entran", min: 5, max: 60, integer: true },
    { key: "horizonMin", label: "Horizonte de comida lista", min: 0, max: 60, integer: true },
    { key: "riseMin", label: "Minutos para subir", min: 0, max: 60, integer: true },
    { key: "fallMin", label: "Minutos para bajar", min: 0, max: 120, integer: true },
  ];
  const config = { ...DEFAULT_DEMAND_CONFIG };
  for (const f of fields) {
    const value = typeof b[f.key] === "string" ? Number(String(b[f.key]).replace(",", ".")) : b[f.key];
    if (typeof value !== "number" || !Number.isFinite(value)) return { error: `${f.label}: falta un número` };
    if (f.integer && !Number.isInteger(value)) return { error: `${f.label}: debe ser un número entero` };
    if (value < f.min || value > f.max) return { error: `${f.label}: entre ${f.min} y ${f.max}` };
    config[f.key] = value;
  }
  if (config.veryHighLoad < config.highLoad) return { error: "Pedidos por moto para muy alta: no puede ser menos que para alta" };
  return { config };
}

/** Lo guardado, con los valores por defecto en lo que falte o no sirva. Los
 *  umbrales de antes de los cuatro niveles no se usan. */
export function normalizeDemandConfig(saved: unknown): DemandConfig {
  const config = { ...DEFAULT_DEMAND_CONFIG };
  const values = (saved ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(config) as (keyof DemandConfig)[]) {
    const checked = validateDemandConfig({ ...config, [key]: values[key] });
    if ("config" in checked) config[key] = checked.config[key];
  }
  return config;
}
