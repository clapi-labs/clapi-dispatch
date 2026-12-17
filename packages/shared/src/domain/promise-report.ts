/**
 * Lo prometido contra lo real (#163): con los pedidos entregados de un día,
 * qué parte llegó al restaurante dentro de lo que se le dijo, qué tan lejos
 * quedó el cálculo del engine y cuánto pasó la comida en la maleta. Con esto
 * se ajustan la velocidad, el margen, el tiempo por parada y la escala
 * («máximo 10» solo si estamos muy seguros). Puro: los datos salen de
 * `db/promise-report.ts`.
 */

export type PromiseRow = {
  code: string;
  /** Cuándo se confirmó: desde ahí corre lo prometido. */
  createdAt: Date;
  /** El tope que se le dijo (10, 15, 20…); nulo si no se le dijo. */
  promisedMin: number | null;
  promisedAt: Date | null;
  /** Lo que calculó el engine al confirmar. */
  estimatedMin: number | null;
  /** Cuándo llegó la moto al restaurante: «Llegué», o «Recogí» si no lo marcó. */
  arrivedAt: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  /** Cuántos pedidos llevaba la moto al recoger este, contándolo. */
  loadAtPickup: number | null;
  /** Algún paso lo marcó el domiciliario desde la app. */
  viaApp?: boolean;
};

export type RangeResult = { minutes: number; total: number; onTime: number };

/**
 * Cuánto se pasó de la hora prometida (o llegó antes): lo que dice si el margen
 * de la app (`TIMING.graceMin`) alcanza. «0–3» es lo que el margen cubre.
 */
export const LATE_BUCKETS = ["early", "0-3", "3-5", "5-10", "10+"] as const;
export type LateBucket = (typeof LATE_BUCKETS)[number];

export function lateBucket(lateMin: number): LateBucket {
  if (lateMin <= 0) return "early";
  if (lateMin <= 3) return "0-3";
  if (lateMin <= 5) return "3-5";
  if (lateMin <= 10) return "5-10";
  return "10+";
}

export type ChannelResult = { total: number; buckets: Record<LateBucket, number> };

export type PromiseReport = {
  /** Entregados del día con tiempo dicho y llegada conocida. */
  measured: number;
  /** Por rango dicho, de menor a mayor. */
  byRange: RangeResult[];
  /** Cuánto se pasó de la hora prometida, de lo hecho con la app y de lo hecho por WhatsApp. */
  byChannel: { app: ChannelResult; whatsapp: ChannelResult };
  /** Real menos calculado, en minutos (positivo: llegó después de lo calculado). */
  estimateDiff: { count: number; avg: number | null; avgAbs: number | null };
  /** De recoger a entregar. */
  bag: { count: number; avgMin: number | null; longest: { code: string; minutes: number; load: number | null }[] };
};

const minutesBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 60_000;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Cuántos de los más largos en la maleta se muestran. */
export const LONGEST_BAG = 5;

export function promiseReport(rows: PromiseRow[]): PromiseReport {
  const ranges = new Map<number, RangeResult>();
  const diffs: number[] = [];
  let measured = 0;
  const empty = (): ChannelResult => ({ total: 0, buckets: { early: 0, "0-3": 0, "3-5": 0, "5-10": 0, "10+": 0 } });
  const byChannel = { app: empty(), whatsapp: empty() };
  for (const r of rows) {
    if (r.promisedMin == null || !r.promisedAt || !r.arrivedAt) continue;
    measured++;
    const range = ranges.get(r.promisedMin) ?? { minutes: r.promisedMin, total: 0, onTime: 0 };
    range.total++;
    if (r.arrivedAt.getTime() <= r.promisedAt.getTime()) range.onTime++;
    ranges.set(r.promisedMin, range);
    const channel = byChannel[r.viaApp ? "app" : "whatsapp"];
    channel.total++;
    channel.buckets[lateBucket(minutesBetween(r.promisedAt, r.arrivedAt))]++;
    if (r.estimatedMin != null) diffs.push(minutesBetween(r.createdAt, r.arrivedAt) - r.estimatedMin);
  }

  const bag = rows
    .filter((r) => r.pickedUpAt && r.deliveredAt)
    .map((r) => ({ code: r.code, minutes: minutesBetween(r.pickedUpAt!, r.deliveredAt!), load: r.loadAtPickup }));

  return {
    measured,
    byRange: [...ranges.values()].sort((a, b) => a.minutes - b.minutes),
    byChannel,
    estimateDiff: { count: diffs.length, avg: avg(diffs), avgAbs: avg(diffs.map(Math.abs)) },
    bag: {
      count: bag.length,
      avgMin: avg(bag.map((b) => b.minutes)),
      longest: [...bag].sort((a, b) => b.minutes - a.minutes).slice(0, LONGEST_BAG),
    },
  };
}
