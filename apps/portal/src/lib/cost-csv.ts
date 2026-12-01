import {
  bucketsTotal,
  peakHour,
  SIGNAL_LABEL,
  totalCop,
  totalUsd,
  USAGE_FIELDS,
  type CsvValue,
  type DayUsage,
  type UsageField,
  type UsageSignal,
} from "@dispatch/shared";
import type { RestaurantUsage, ServiceUsage } from "@dispatch/shared/db";

/** Las tablas del reporte de costos que se descargan (docs/METRICAS-Y-COSTOS.md). */

export type CsvTable = { header: string[]; rows: CsvValue[][] };

const FIELD_LABEL: Record<UsageField, string> = {
  sentRestaurant: "Bot al restaurante",
  sentCourier: "Bot al domiciliario",
  sentAgentRestaurant: "Central al restaurante",
  sentAgentCourier: "Central al domiciliario",
  receivedRestaurant: "Recibidos del restaurante",
  receivedCourier: "Recibidos del domiciliario",
  billed: "Cobrados por Meta",
  billedService: "Cobrados: servicio",
  billedUtility: "Cobrados: utilidad",
  billedMarketing: "Cobrados: marketing",
  unreported: "Sin informe de Meta",
  openaiCalls: "Llamadas a OpenAI",
  openaiNoTokens: "Llamadas a OpenAI sin tokens",
  inputTokens: "Tokens de entrada",
  cachedTokens: "Tokens en caché",
  outputTokens: "Tokens de salida",
  images: "Imágenes",
  geocodeCalls: "Google: direcciones",
  routeCalls: "Google: rutas",
  fallbackOsrm: "Respaldo OSRM",
  fallbackStraight: "Respaldo línea recta",
  waUsd: "WhatsApp USD",
  openaiUsd: "OpenAI USD",
  googleUsd: "Google USD (estimado)",
  waCop: "WhatsApp COP",
  openaiCop: "OpenAI COP",
  googleCop: "Google COP (estimado)",
  unpriced: "Eventos sin precio",
};

export const OUTCOME_LABEL: Record<ServiceUsage["outcome"], string> = {
  delivered: "Entregado",
  cancelled_restaurant: "Cancelado por el restaurante",
  cancelled_central: "Cancelado por la central",
  cancelled: "Cancelado",
  undelivered: "Cerrado sin entregar",
  open: "En curso",
};

const PRICE_SOURCE: Record<ServiceUsage["priceSource"], string> = {
  tabla: "Tabla por km",
  ajuste: "Tabla más ajuste de zona",
  regla: "Regla de precio",
  central: "Central o sin desglose",
};

/** «2026-12-01 14:05:09», hora de Cali. */
const localTime = (at: Date | null) => (at ? new Date(at.getTime() - 5 * 3600_000).toISOString().slice(0, 19).replace("T", " ") : null);
const yesNo = (value: boolean) => (value ? "Sí" : "No");

/** Cada columna con su título al lado, para que no se corran. */
type Column<T> = [title: string, value: (row: T) => CsvValue];

const table = <T>(columns: Column<T>[], rows: T[]): CsvTable => ({
  header: columns.map(([title]) => title),
  rows: rows.map((row) => columns.map(([, value]) => value(row))),
});

export function servicesCsv(services: ServiceUsage[], restaurants: RestaurantUsage[]): CsvTable {
  const names = new Map(restaurants.map((r) => [r.restaurantId, r.name]));
  return table<ServiceUsage>(
    [
      ["Código", (s) => s.code],
      ["Tipo", (s) => (s.kind === "errand" ? "Encargo" : "Domicilio")],
      ["Restaurante", (s) => (s.restaurantId === null ? null : (names.get(s.restaurantId) ?? null))],
      ["Cómo terminó", (s) => OUTCOME_LABEL[s.outcome]],
      ["Primer mensaje", (s) => localTime(s.firstMessageAt)],
      ["Confirmado", (s) => localTime(s.confirmedAt)],
      ["Asignado", (s) => localTime(s.assignedAt)],
      ["Recogido", (s) => localTime(s.pickedUpAt)],
      ["Entregado", (s) => localTime(s.deliveredAt)],
      ["Cancelado", (s) => localTime(s.cancelledAt)],
      ["Precio cobrado COP", (s) => s.price],
      ["De dónde salió el precio", (s) => PRICE_SOURCE[s.priceSource]],
      ["Pasó por la central", (s) => yesNo(s.viaCentral)],
      ["El bot se equivocó", (s) => yesNo(s.botMistake)],
      ...(Object.keys(SIGNAL_LABEL) as UsageSignal[]).map((signal): Column<ServiceUsage> => [SIGNAL_LABEL[signal], (s) => s.signals[signal] ?? 0]),
      ["Costo del servicio USD", (s) => totalUsd(s.service)],
      ["Costo de posventa USD", (s) => totalUsd(s.postsale)],
      ["Costo total USD", (s) => totalUsd(s.service) + totalUsd(s.postsale)],
      ["Costo total COP", (s) => totalCop(s.service) + totalCop(s.postsale)],
      ...USAGE_FIELDS.map((field): Column<ServiceUsage> => [FIELD_LABEL[field], (s) => s.service[field]]),
      ...USAGE_FIELDS.map((field): Column<ServiceUsage> => [`Posventa: ${FIELD_LABEL[field]}`, (s) => s.postsale[field]]),
      ["Tiene medición", (s) => yesNo(s.measured)],
    ],
    services,
  );
}

export function daysCsv(days: DayUsage[]): CsvTable {
  return table<DayUsage>(
    [
      ["Día", (d) => d.day],
      ["Servicios creados", (d) => d.created],
      ["Entregados", (d) => d.delivered],
      ["Cancelados", (d) => d.cancelled],
      ["Restaurantes activos", (d) => d.restaurants],
      ["Motos activas", (d) => d.couriers],
      ["Hora más cargada", (d) => peakHour(d.hours)?.hour ?? null],
      ["Servicios en esa hora", (d) => peakHour(d.hours)?.created ?? null],
      ["Mensajes en esa hora", (d) => peakHour(d.hours)?.messages ?? null],
      ["Costo en servicios USD", (d) => totalUsd(d.usage.service)],
      ["Costo en posventa USD", (d) => totalUsd(d.usage.postsale)],
      ["Gasto sin servicio USD", (d) => totalUsd(d.usage.none)],
      ["Costo total USD", (d) => totalUsd(bucketsTotal(d.usage))],
      ["Gasto sin servicio COP", (d) => totalCop(d.usage.none)],
      ["Costo total COP", (d) => totalCop(bucketsTotal(d.usage))],
      ...USAGE_FIELDS.map((field): Column<DayUsage> => [FIELD_LABEL[field], (d) => bucketsTotal(d.usage)[field]]),
    ],
    days,
  );
}

type HourRow = { day: string; hour: number } & DayUsage["hours"][number];

export function hoursCsv(days: DayUsage[]): CsvTable {
  return table<HourRow>(
    [
      ["Día", (h) => h.day],
      ["Hora", (h) => h.hour],
      ["Servicios creados", (h) => h.created],
      ["Entregados", (h) => h.delivered],
      ["Cancelados", (h) => h.cancelled],
      ["Mensajes enviados", (h) => h.sent],
      ["Mensajes recibidos", (h) => h.received],
      ["Cobrados por Meta", (h) => h.billed],
      ["Gasto sin servicio USD", (h) => h.noneUsd],
    ],
    days.flatMap(({ day, hours }) => hours.map((h, hour) => ({ day, hour, ...h }))),
  );
}

export function restaurantsCsv(restaurants: RestaurantUsage[]): CsvTable {
  return table<RestaurantUsage>(
    [
      ["Restaurante", (r) => r.name],
      ["Servicios", (r) => r.services],
      ["Mensajes enviados", (r) => r.sent],
      ["Mensajes recibidos", (r) => r.received],
      ["Costo en servicios USD", (r) => r.serviceUsd],
      ["Gasto sin servicio USD", (r) => r.noneUsd],
      ["Costo total COP", (r) => r.cop],
    ],
    restaurants,
  );
}
