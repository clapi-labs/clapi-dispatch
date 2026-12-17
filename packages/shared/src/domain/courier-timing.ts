import { haversineKm } from "./dispatch/haversine";
import type { TripPhase } from "./phase";
import { ROUTE_FACTOR } from "./road-distance";

/**
 * El reloj del domiciliario en la app (docs/APP-MOTORIZADOS.md, «A tiempo o
 * atrasado»): a qué hora tiene que estar en la parada de ahora, cuándo tiene
 * que salir y si va a tiempo, justo o atrasado. Mide igual que el algoritmo
 * (línea recta × 1,3 a 25 km/h) para que lo que se le dice al domiciliario y
 * lo que se le prometió al restaurante salgan de la misma cuenta. Puro: el
 * portal lo usa para pintar cada segundo; la hora objetivo y los minutos de
 * viaje los arma `db/courier-app.ts` en cada sondeo.
 */

/** La misma velocidad que supone el engine (`VELOCIDAD_KMH`). */
export const COURIER_SPEED_KMH = 25;

export const TIMING = {
  /** Llegar hasta esto después de la hora todavía cuenta como «justo», no como atrasado:
   *  el margen del domiciliario (parquear, un semáforo). El 16/12 el cálculo se quedó
   *  corto unos 3 a 4 min parejo (docs/TIEMPOS-Y-RUTA.md). */
  graceMin: 3,
  /** Se le pide salir este tanto antes de lo justo: el viaje real casi nunca es el calculado. */
  leaveBufferMin: 2,
  /** Lo que se le da para entregar además del viaje: parquear, subir, encontrar al cliente. */
  deliveryAllowanceMin: 5,
  /** Desde aquí el retraso es serio y se le muestra fuerte. Antes, suave: un minuto tarde no
   *  puede estresar a nadie. */
  veryLateMin: 10,
};

type Point = { lat: number; lng: number };

/** Minutos de moto entre dos puntos, como el engine sin OSRM. */
export function travelMinutes(from: Point, to: Point): number {
  return (haversineKm(from, to) * ROUTE_FACTOR * 60) / COURIER_SPEED_KMH;
}

/** Lo que arma el servidor para la parada de ahora. */
export type StepTiming = {
  /** Recoger o entregar. */
  stop: "pickup" | "delivery";
  /** A qué hora tiene que estar allá (ISO): lo prometido al restaurante, o lo calculado para la entrega. */
  target: string | null;
  /** Minutos de viaje desde donde estaba en el último reporte de GPS; null sin GPS o sin el punto. */
  travelMin: number | null;
  /** Cuándo llegó, si ya está en la parada (ISO). */
  arrivedAt: string | null;
  /** Desde cuándo espera al cliente (ISO). */
  waitingSince: string | null;
};

/** De menos a más: a tiempo, justo, hora de salir, tarde y muy tarde (el único fuerte). */
export type TimingTone = "ok" | "tight" | "go" | "late" | "urgent";

export type TimingView = {
  tone: TimingTone;
  /** Lo grande: «A tiempo», «Sal ya», «Vas 4 min tarde». */
  title: string;
  /** La hora: «Debes estar allá a las 11:40 a. m.». */
  detail: string;
  /** La cuenta: «faltan 7 min», «llegas 11:38 a. m.». */
  countdown: string | null;
  /** El borde pulsa despacio: tiene que hacer algo ya. Nunca toda la barra. */
  blink: boolean;
};

const MIN = 60_000;

/** «11:40 a. m.», en Colombia. */
function at(date: Date): string {
  return date.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Bogota" }).replace(/\s/g, " ");
}

const plural = (n: number) => `${n} min`;

/** Tarde de verdad (más que el margen): suave hasta `veryLateMin`, fuerte después. */
const lateTone = (minutes: number): TimingTone => (minutes > TIMING.veryLateMin ? "urgent" : "late");

/**
 * Cómo va en la parada de ahora. `null` si no hay con qué decirlo (sin hora
 * objetivo). `moving` es lo que dice el GPS: quieto con el tiempo encima se le
 * recuerda.
 */
export function timingView(t: StepTiming | null, phase: TripPhase, now: Date, moving: boolean | null = null): TimingView | null {
  if (!t) return null;

  if (phase === "waiting_customer" && t.waitingSince) {
    const waited = Math.max(0, Math.floor((now.getTime() - new Date(t.waitingSince).getTime()) / MIN));
    return { tone: "tight", title: "Esperando al cliente", detail: "Llámalo. Si no sale, la central te dice qué hacer.", countdown: `hace ${plural(waited)}`, blink: false };
  }
  if (!t.target) return null;

  const target = new Date(t.target);
  const where = t.stop === "pickup" ? "en el restaurante" : "donde el cliente";
  const detail = `Debes estar ${where} a las ${at(target)}`;
  const grace = TIMING.graceMin * MIN;

  // Ya llegó: se dice si llegó a tiempo y no se le apura más.
  if (t.arrivedAt) {
    const late = Math.round((new Date(t.arrivedAt).getTime() - target.getTime()) / MIN);
    return late * MIN > grace
      ? { tone: "late", title: `Llegaste ${plural(late)} tarde`, detail, countdown: null, blink: false }
      : { tone: "ok", title: "Llegaste a tiempo", detail, countdown: null, blink: false };
  }

  const left = Math.round((target.getTime() - now.getTime()) / MIN);
  const countdown = left >= 0 ? `faltan ${plural(left)}` : `${plural(-left)} pasado`;
  const travel = t.travelMin;

  // Sin GPS: solo la hora y cuánto falta.
  if (travel === null) {
    if (left * MIN < -grace) return { tone: lateTone(-left), title: `Vas ${plural(-left)} tarde`, detail, countdown, blink: true };
    return { tone: left < 0 ? "tight" : "ok", title: left < 0 ? "Vas justo" : "A tiempo", detail, countdown, blink: false };
  }

  const eta = new Date(now.getTime() + travel * MIN);
  const lateBy = Math.round((eta.getTime() - target.getTime()) / MIN);
  const arrive = `llegas ${at(eta)}`;
  const stopped = moving === false ? " · no te estás moviendo" : "";

  // Todavía no sale a recoger: cuándo tiene que salir.
  if (t.stop === "pickup" && (phase === "unread" || phase === "read")) {
    const leaveAt = new Date(target.getTime() - (travel + TIMING.leaveBufferMin) * MIN);
    if (lateBy * MIN > grace) return { tone: lateTone(lateBy), title: `Vas ${plural(lateBy)} tarde: sal ya`, detail, countdown: arrive, blink: true };
    if (now >= leaveAt) return { tone: "go", title: "Ya es hora de salir", detail, countdown: arrive, blink: true };
    const wait = Math.max(1, Math.round((leaveAt.getTime() - now.getTime()) / MIN));
    return { tone: "ok", title: `Sal a las ${at(leaveAt)}`, detail, countdown: `en ${plural(wait)}`, blink: false };
  }

  if (lateBy * MIN > grace) return { tone: lateTone(lateBy), title: `Vas ${plural(lateBy)} tarde${stopped}`, detail, countdown: arrive, blink: true };
  if (lateBy > 0) return { tone: "tight", title: `Vas justo${stopped}`, detail, countdown: arrive, blink: moving === false };
  return { tone: "ok", title: "A tiempo", detail, countdown: arrive, blink: false };
}
