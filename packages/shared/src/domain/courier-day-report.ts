import { DAY_NAMES_LONG, parseYmd, weekdayIndex } from "./week";

/**
 * El reporte del día a cada domiciliario (Finanzas, «Reporte a domiciliarios»):
 * cuántos viajes completó en la jornada, lo que generó y la parte de la agencia.
 * Lo manda el bot (`apps/bot/src/bot/courier-day-report.ts`), con el botón o
 * solo al cierre de la jornada.
 */

/** La parte de la agencia sobre lo que generan los domicilios (la misma de Finanzas). */
export const AGENCY_RATE = 0.1;

const MONTHS_LONG = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** «sábado 13 de diciembre». */
export function reportDate(ymd: string): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  return `${DAY_NAMES_LONG[weekdayIndex(ymd)].toLowerCase()} ${p.d} de ${MONTHS_LONG[p.m - 1]}`;
}

/** «$ 84.000», como en el resto de los mensajes del bot. */
function pesos(n: number) {
  return new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
}

export type CourierDayTotals = {
  courierId: number;
  name: string;
  phone: string;
  trips: number;
  /** Domicilios más recargos por datáfono y cobros de cancelación, como en Finanzas. */
  earned: number;
};

export function agencyShareOf(earned: number) {
  return Math.round(earned * AGENCY_RATE);
}

/** El mensaje: ordenado y corto, con la fecha, los viajes y lo que va para la agencia. */
export function courierDayReportText(t: Pick<CourierDayTotals, "name" | "trips" | "earned">, ymd: string, agencyName = "Express Cali"): string {
  const first = t.name.trim().split(/\s+/)[0] ?? "";
  return [
    `🛵 *Cierre del ${reportDate(ymd)}*`,
    `Hola ${first}, gracias por tu turno de hoy 🙌`,
    [
      `✅ Completaste ${t.trips} ${t.trips === 1 ? "viaje" : "viajes"}`,
      `💵 Total generado: ${pesos(t.earned)}`,
      `🏢 Para ${agencyName} (${Math.round(AGENCY_RATE * 100)} %): ${pesos(agencyShareOf(t.earned))}`,
    ].join("\n"),
    "¡Buen descanso! Nos vemos en el próximo turno.",
  ].join("\n\n");
}
