/**
 * Las cuentas del reporte de costos (docs/METRICAS-Y-COSTOS.md), sin base: sumar
 * días, promedio, mediana y percentil 90, y el CSV.
 */

/** Lo que se suma. Los conteos pueden traer decimales: un mensaje repartido
 *  entre dos servicios es medio mensaje en cada uno. */
export const USAGE_FIELDS = [
  // Enviados por el bot y por la central. Un número sin registrar cuenta como restaurante.
  "sentRestaurant",
  "sentCourier",
  "sentAgentRestaurant",
  "sentAgentCourier",
  "receivedRestaurant",
  "receivedCourier",
  // Lo que cobró Meta, y los enviados de los que todavía no ha informado.
  "billed",
  "billedService",
  "billedUtility",
  "billedMarketing",
  "unreported",
  "openaiCalls",
  // Llamadas sin tokens reportados: fallaron o se agotó el tiempo.
  "openaiNoTokens",
  "inputTokens",
  "cachedTokens",
  "outputTokens",
  "images",
  "geocodeCalls",
  "routeCalls",
  "fallbackOsrm",
  "fallbackStraight",
  "waUsd",
  "openaiUsd",
  "googleUsd",
  "waCop",
  "openaiCop",
  "googleCop",
  // Cosas que cuestan y no tienen precio (o tasa) configurado.
  "unpriced",
] as const;
export type UsageField = (typeof USAGE_FIELDS)[number];
export type Usage = Record<UsageField, number>;

export function emptyUsage(): Usage {
  return Object.fromEntries(USAGE_FIELDS.map((f) => [f, 0])) as Usage;
}

export function sumUsage(list: Partial<Usage>[]): Usage {
  const total = emptyUsage();
  for (const usage of list) for (const field of USAGE_FIELDS) total[field] += usage[field] ?? 0;
  return total;
}

export const totalUsd = (u: Usage) => u.waUsd + u.openaiUsd + u.googleUsd;
export const totalCop = (u: Usage) => u.waCop + u.openaiCop + u.googleCop;
export const sentMessages = (u: Usage) => u.sentRestaurant + u.sentCourier + u.sentAgentRestaurant + u.sentAgentCourier;
export const receivedMessages = (u: Usage) => u.receivedRestaurant + u.receivedCourier;

/** Lo gastado, por dónde cae: en servicios, en su posventa, o sin servicio. */
export type UsageBuckets = { service: Usage; postsale: Usage; none: Usage };

export const emptyBuckets = (): UsageBuckets => ({ service: emptyUsage(), postsale: emptyUsage(), none: emptyUsage() });
export const bucketsTotal = (b: UsageBuckets) => sumUsage([b.service, b.postsale, b.none]);

export type HourUsage = { created: number; delivered: number; cancelled: number; sent: number; received: number; billed: number; noneUsd: number };

export type DayUsage = {
  /** AAAA-MM-DD, de Cali. */
  day: string;
  created: number;
  delivered: number;
  cancelled: number;
  restaurants: number;
  couriers: number;
  usage: UsageBuckets;
  /** 24 horas, de Cali. */
  hours: HourUsage[];
};

const emptyHour = (): HourUsage => ({ created: 0, delivered: 0, cancelled: 0, sent: 0, received: 0, billed: 0, noneUsd: 0 });

export function emptyDay(day: string): DayUsage {
  return {
    day,
    created: 0,
    delivered: 0,
    cancelled: 0,
    restaurants: 0,
    couriers: 0,
    usage: emptyBuckets(),
    hours: Array.from({ length: 24 }, emptyHour),
  };
}

/** La hora más cargada: la de más servicios y, si empatan, la de más mensajes.
 *  Nula si no pasó nada. */
export function peakHour(hours: HourUsage[]): { hour: number; created: number; messages: number } | null {
  const busy = hours
    .map((h, hour) => ({ hour, created: h.created, messages: h.sent + h.received }))
    .filter((h) => h.created > 0 || h.messages > 0)
    .sort((a, b) => b.created - a.created || b.messages - a.messages || a.hour - b.hour);
  return busy[0] ?? null;
}

/** Interpolado entre los dos más cercanos. Nulo sin datos. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.ceil(at)] - sorted[low]) * (at - low);
}

export type Distribution = { count: number; average: number | null; median: number | null; p90: number | null };

/** Los nulos (sin dato) no cuentan. */
export function distribution(values: (number | null)[]): Distribution {
  const known = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return {
    count: known.length,
    average: known.length ? known.reduce((sum, v) => sum + v, 0) / known.length : null,
    median: percentile(known, 0.5),
    p90: percentile(known, 0.9),
  };
}

export type CsvValue = string | number | null;

const BOM = String.fromCharCode(0xfeff);

function csvCell(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? value.toFixed(8).replace(/\.?0+$/, "").replace(".", ",") : "";
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * Para Excel en español: separado por «;», con coma decimal y BOM para las
 * tildes. Un texto que empieza como una fórmula se escapa: el nombre de un
 * restaurante no puede ejecutar nada al abrir el archivo.
 */
export function toCsv(header: string[], rows: CsvValue[][]): string {
  return `${BOM}${[header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}
