import { getServiceSchedule, setServiceHours } from "@dispatch/shared/db";
import { nextOccurrence, specialDateNotice } from "@dispatch/shared/domain/service-hours";

import { askBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";
import { bogotaDate } from "@/lib/week";

export const dynamic = "force-dynamic";

type Broadcast = { sent: string[]; failed: string[]; outside: { name: string; phone: string | null }[] };

/**
 * «Avisar a los restaurantes» de una fecha especial del horario: le pide al bot
 * que mande el aviso a todos los restaurantes activos (solo les llega a quienes
 * escribieron en las últimas 24 horas) y deja anotado cuándo y a cuántos.
 * `{ date, yearly? }` identifica la fecha tal como está guardada.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const schedule = await getServiceSchedule();
  const special = schedule.special.find((s) => s.date === body.date && !!s.yearly === (body.yearly === true));
  if (!special) return Response.json({ error: "Esa fecha especial no está guardada: guarda el horario primero" }, { status: 404 });

  const text = specialDateNotice(special, nextOccurrence(special, bogotaDate(Date.now())));
  const asked = await askBot<Broadcast>("/api/internal/broadcast", { text }, { timeoutMs: 60_000 });
  if (!asked.ok) return Response.json({ error: "No se pudo avisar: el bot no respondió. Intenta de nuevo." }, { status: 502 });

  // Se vuelve a leer: el horario pudo cambiar mientras salían los mensajes.
  const fresh = await getServiceSchedule();
  const notified = { at: new Date().toISOString(), sent: asked.data.sent.length, skipped: asked.data.failed.length + asked.data.outside.length };
  const saved = await setServiceHours({
    ...fresh,
    special: fresh.special.map((s) => (s.date === special.date && !!s.yearly === !!special.yearly ? { ...s, notified } : s)),
  });
  return Response.json({ schedule: saved, text, ...asked.data });
}
