/**
 * Un pedido para otro día («para mañana», «el jueves a las 4 pm») no se
 * despacha hoy: el bot no lo cotiza ni pregunta el tiempo, pasa el chat a la
 * central para que lo programe con el restaurante, y le llega una alerta al
 * celular (15/12: el bot preguntaba «¿en cuánto tiempo está listo?» a un
 * pedido de mañana).
 */

export const OTHER_DAY_REASON_PREFIX = "Pedido para otro día:";

export function otherDayReason(text: string): string {
  return `${OTHER_DAY_REASON_PREFIX} «${text.trim().slice(0, 200)}»`;
}

export function isOtherDayReason(reason: string | null | undefined): boolean {
  return !!reason?.startsWith(OTHER_DAY_REASON_PREFIX);
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const WEEKDAYS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

/** El día de hoy en Cali: día del mes, mes (1–12) y día de la semana (0 = domingo). */
function caliToday(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Bogota", year: "numeric", month: "numeric", day: "numeric", weekday: "short" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: Number(get("day")), month: Number(get("month")), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")) };
}

/**
 * El texto nombra otro día que no es hoy: «mañana», «el jueves», «17 de
 * diciembre», «18/12». Con el modelo solo, una fecha impresa en un ticket podía
 * pasar por un pedido programado. La fecha de hoy no cuenta: los pedidos de las
 * páginas de pedidos traen «🗓️ 15/12/2026 ⏰ 06:12 pm» (Kiosco, 15/12: dos
 * pedidos de hoy pasaron a la central como si fueran para otro día).
 */
export function mentionsAnotherDay(text: string, now = new Date()): boolean {
  const t = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    // «de la mañana», «en la mañana» es la hora, no el día de mañana.
    .replace(/\b(?:de|en|por|esta|hoy en)\s+la\s+manana\b/g, " ");
  const today = caliToday(now);
  if (/\b(?:pasado\s+)?manana\b/.test(t)) return true;
  for (const m of t.matchAll(/\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/g)) if (WEEKDAYS.indexOf(m[1]) !== today.weekday) return true;
  // «17 de diciembre», «17 de dic», «17 dic».
  for (const m of t.matchAll(new RegExp(String.raw`\b(\d{1,2})\s+(?:de\s+)?(${MONTHS.join("|")}|setiembre|ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic)\b\.?`, "g"))) {
    const month = m[2] === "setiembre" ? 9 : MONTHS.findIndex((name) => name.startsWith(m[2].slice(0, 3))) + 1;
    if (Number(m[1]) !== today.day || month !== today.month) return true;
  }
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g)) {
    if (Number(m[1]) !== today.day || Number(m[2]) !== today.month) return true;
  }
  return false;
}

/** Lo que se le responde al restaurante cuando pide programarlo. */
export const OTHER_DAY_MESSAGE = "Listo 📅 Se lo paso a la central para programarlo; en un momento te escriben";

/** Va con la cotización de un pedido para otro día: todavía no pasa a la central. */
export const OTHER_DAY_QUOTE_NOTE = "📅 Es para otro día. Si lo quieres pedir, escríbeme «programarlo» y la central te lo deja agendado.";

/** Hay un pedido de hoy en curso y llega uno para otro día: no se juntan (17/12). */
export const OTHER_DAY_APART_NOTE =
  "📅 Ese otro es para otro día, así que lo cotizo aparte para no mezclarlo con el de hoy. Primero terminemos el pedido que tienes en curso; cuando quede, escríbeme de nuevo el de otro día y te doy el precio.";
