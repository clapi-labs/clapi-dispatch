import type { Settlement, SettlementDay, SettlementRow } from "@/lib/types";
import { bogotaDate, weekRange } from "@/lib/week";

import { AGENCY_RATE } from "@dispatch/shared/domain/courier-day-report";

/** La parte de la agencia sobre lo que generan los domicilios (la misma del reporte a los domiciliarios). */
export { AGENCY_RATE };

/** Un viaje entregado, lo mínimo para el cierre. */
export type DeliveredRow = {
  courierId: number | null;
  courierName: string;
  deliveryFee: number;
  /** Recargo por datáfono: suma a lo generado como el domicilio. */
  surcharge?: number;
  deliveredAt: Date;
};

/** Lo que cuenta de un viaje: el domicilio más el recargo por datáfono. */
const charged = (row: DeliveredRow) => row.deliveryFee + (row.surcharge ?? 0);

/** Total, promedio y parte de la agencia, por moto (de la que más generó a la que menos). */
export function summarize(rows: DeliveredRow[]): Settlement {
  const byCourier = new Map<string, SettlementRow>();
  let total = 0;
  let surcharges = 0;
  for (const row of rows) {
    total += charged(row);
    surcharges += row.surcharge ?? 0;
    const entry = byCourier.get(row.courierName) ?? { courierId: row.courierId ?? 0, courierName: row.courierName, deliveredCount: 0, earned: 0, agencyShare: 0 };
    entry.deliveredCount += 1;
    entry.earned += charged(row);
    byCourier.set(row.courierName, entry);
  }
  for (const entry of byCourier.values()) entry.agencyShare = Math.round(entry.earned * AGENCY_RATE);

  return {
    total,
    surchargeTotal: surcharges,
    deliveredCount: rows.length,
    averageFee: rows.length ? Math.round(total / rows.length) : 0,
    agencyRate: AGENCY_RATE,
    agencyShare: Math.round(total * AGENCY_RATE),
    couriers: Array.from(byCourier.values()).sort((a, b) => b.earned - a.earned),
  };
}

/** Lunes a domingo de la semana de `ymd`: viajes, total y parte de la agencia de cada día (los días sin entregas, en cero). */
export function byDay(rows: DeliveredRow[], ymd: string): SettlementDay[] {
  const week = weekRange(ymd);
  const days: SettlementDay[] = week.days.map((d) => ({ date: d.date, deliveredCount: 0, total: 0, agencyShare: 0 }));
  const index = new Map(days.map((d, i) => [d.date, i]));
  for (const row of rows) {
    const i = index.get(bogotaDate(row.deliveredAt));
    if (i === undefined) continue; // fuera de la semana
    days[i].deliveredCount += 1;
    days[i].total += charged(row);
  }
  for (const d of days) d.agencyShare = Math.round(d.total * AGENCY_RATE);
  return days;
}

/** Los viajes de un día (hora de Colombia). */
export function onDay(rows: DeliveredRow[], day: string): DeliveredRow[] {
  return rows.filter((r) => bogotaDate(r.deliveredAt) === day);
}
