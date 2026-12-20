import { claimCourierDayReport, courierDayTotals, pushCentralMessage } from "@dispatch/shared/db";
import { courierDayReportText } from "@dispatch/shared/domain/courier-day-report";

import { say } from "@/bot/messaging";
import { conversationForOutbound } from "@/db/queries/conversation";

export type DayReportResult = { sent: number; failed: string[] };

/**
 * El reporte de la jornada `ymd` a cada moto que trabajó (Finanzas, «Reporte a
 * domiciliarios»): viajes, lo que generó y la parte de la agencia. Uno por
 * moto; si WhatsApp no lo acepta (por ejemplo, fuera de la ventana de 24 h),
 * sigue con las demás y devuelve a quién no le salió.
 */
export async function sendCourierDayReports(ymd: string): Promise<DayReportResult> {
  const result: DayReportResult = { sent: 0, failed: [] };
  for (const c of await courierDayTotals(ymd)) {
    try {
      const conversation = await conversationForOutbound(c.phone);
      const text = courierDayReportText(c, ymd);
      await pushCentralMessage(c.phone, text);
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
  console.log(`[reporte] jornada ${day}: ${result.sent} enviados${result.failed.length ? `, sin enviar: ${result.failed.join(", ")}` : ""}`);
  return result;
}
