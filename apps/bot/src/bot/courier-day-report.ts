import { claimCourierDayReport, courierDayTotals, dayReportPush, pushCourier } from "@dispatch/shared/db";
import { courierDayReportText, reportDate } from "@dispatch/shared/domain/courier-day-report";

import { say } from "@/bot/messaging";
import { conversationForOutbound, recordMessage } from "@/db/queries/conversation";

/** `viaApp`: cuántos de los `sent` salieron solo como aviso al celular (el reporte lo tienen en la app). */
export type DayReportResult = { sent: number; viaApp: number; failed: string[] };

/**
 * El reporte de la jornada `ymd` a cada moto que trabajó (Finanzas, «Reporte a
 * domiciliarios»): viajes, lo que generó y la parte de la agencia. Uno por
 * moto. A quien tiene los avisos de la app activos le llega «Mira tu reporte de
 * hoy» al celular (el reporte lo tiene completo en Finanzas) y no se le escribe
 * por WhatsApp; a los demás, el mensaje de siempre. Si WhatsApp no lo acepta
 * (por ejemplo, fuera de la ventana de 24 h), sigue con las demás y devuelve a
 * quién no le salió.
 */
export async function sendCourierDayReports(ymd: string): Promise<DayReportResult> {
  const result: DayReportResult = { sent: 0, viaApp: 0, failed: [] };
  for (const c of await courierDayTotals(ymd)) {
    try {
      const conversation = await conversationForOutbound(c.phone);
      const pushed = (await pushCourier(c.courierId, dayReportPush(c))).includes("sent");
      if (pushed) {
        await recordMessage(conversation.id, "bot", `🔔 Aviso en la app: reporte del ${reportDate(ymd)}`, { sent: false });
        result.sent += 1;
        result.viaApp += 1;
        continue;
      }
      const text = courierDayReportText(c, ymd);
      const sent = await say(conversation.id, c.phone, text);
      if (sent.ok) result.sent += 1;
      else result.failed.push(c.name);
    } catch (error) {
      console.error(`[reporte] no se pudo enviar a ${c.name}:`, error);
      result.failed.push(c.name);
    }
  }
  return result;
}

/** Lo corre el tick: con el envío solo prendido, a la 1:00 a. m. manda la jornada que termina, una sola vez. */
export async function runCourierDayReports(now = new Date()): Promise<DayReportResult | null> {
  const day = await claimCourierDayReport(now);
  if (!day) return null;
  const result = await sendCourierDayReports(day);
  console.log(`[reporte] jornada ${day}: ${result.sent} enviados (${result.viaApp} por la app)${result.failed.length ? `, sin enviar: ${result.failed.join(", ")}` : ""}`);
  return result;
}
