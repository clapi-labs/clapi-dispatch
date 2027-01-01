import { haversineKm } from "./dispatch/haversine";
import type { TripPhase } from "./phase";
import { ROUTE_FACTOR } from "./road-distance";

/**
 * El reloj del domiciliario en la app (docs/APP-MOTORIZADOS.md, «A tiempo o
 * atrasado»): en cuánto, más o menos, debería estar en la parada de ahora, y un
 * contador de cuánto lleva en este paso. Los dos se pintan del mismo color:
 * verde mientras va bien, amarillo cuando se le acaba el tiempo, rojo cuando se
 * pasó. Sin horas exactas: sin tráfico ni Google no sabemos a qué minuto llega,
 * y una hora fija estresa. Mide igual que el algoritmo (línea recta × 1,3 a 25
 * km/h). Puro: el portal lo pinta cada segundo; la hora objetivo y los minutos
 * de viaje los arma `db/courier-app.ts` en cada sondeo.
 */

/** La misma velocidad que supone el engine (`VELOCIDAD_KMH`). */
export const COURIER_SPEED_KMH = 25;

export const TIMING = {
  /**
   * El margen del domiciliario: el algoritmo arma la ruta como si todo saliera
   * perfecto, y en la calle no. Todo lo que se le dice (en cuánto debería llegar,
   * si va a tiempo) ya cuenta estos minutos de más sobre la hora prometida, para
   * que quien sigue la ruta apenas se la dicen nunca salga «tarde». El 16/12 el
   * cálculo se quedó corto unos 3 a 4 min parejo (docs/TIEMPOS-Y-RUTA.md).
   */
  graceMin: 3,
  /** Se le pide salir este tanto antes de lo justo: el viaje real casi nunca es el calculado. */
  leaveBufferMin: 2,
  /** Lo que se le da para entregar además del viaje: parquear, subir, encontrar al cliente. */
  deliveryAllowanceMin: 5,
  /** Desde aquí el retraso es serio y se le muestra fuerte. Antes, suave: un minuto tarde no
   *  puede estresar a nadie. */
  veryLateMin: 10,
  /** Esperando al cliente: amarillo desde aquí, rojo al llegar a la espera completa. */
  customerWaitWarnMin: 5,
  customerWaitMin: 10,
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
  /** Cuándo debería estar allá (ISO): lo prometido al restaurante, o lo calculado para la entrega. No se le muestra como hora. */
  target: string | null;
  /** Minutos de viaje desde donde estaba en el último reporte de GPS; null sin GPS o sin el punto. */
  travelMin: number | null;
  /** Desde cuándo está en este paso (ISO): de aquí corre el contador. */
  since: string | null;
  /** Cuándo llegó, si ya está en la parada (ISO). */
  arrivedAt: string | null;
  /** Desde cuándo espera al cliente (ISO). */
  waitingSince: string | null;
};

/** De menos a más: bien, en espera, hora de salir, un poco tarde y tarde (el único rojo). */
export type TimingTone = "ok" | "tight" | "go" | "late" | "urgent";

export type TimingView = {
  tone: TimingTone;
  /** Cómo va, en una o dos palabras: «A tiempo», «Ya es hora de salir», «Vas un poco tarde». */
  title: string;
  /** En aproximado, sin horas: «Deberías llegar al restaurante en aprox. 10 min». */
  detail: string | null;
  /** Una línea más, si hace falta: «No te estás moviendo». */
  note: string | null;
  /** El contador de este paso: «06:32». */
  elapsed: string | null;
  /** Qué cuenta: «en camino», «con el pedido». */
  elapsedLabel: string | null;
  /** El borde pulsa despacio: tiene que hacer algo ya. Nunca toda la barra. */
  blink: boolean;
};

const MIN = 60_000;

/** «06:32», «1:04:10»: lo que lleva en el paso. */
export function clockCounter(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** «aprox. 3 min», «aprox. 10 min»: hacia arriba, y de a 5 desde los 10. Nunca una hora. */
export function aboutMinutes(minutes: number): string {
  const m = Math.max(1, Math.ceil(minutes));
  return `aprox. ${m >= 10 ? Math.ceil(m / 5) * 5 : m} min`;
}

/** Tarde de verdad (más que el margen): suave hasta `veryLateMin`, fuerte después. */
const lateTone = (minutes: number): TimingTone => (minutes > TIMING.veryLateMin ? "urgent" : "late");

const LABEL: Partial<Record<TripPhase, string>> = {
  unread: "desde que te llegó",
  read: "desde que te llegó",
  going: "en camino",
  at_pickup: "en el restaurante",
  carrying: "con el pedido",
  at_delivery: "en la entrega",
  waiting_customer: "esperando",
};

/**
 * Cómo va en la parada de ahora. `null` si no hay nada que contar. `moving` es
 * lo que dice el GPS: quieto con el tiempo encima se le recuerda.
 */
export function timingView(t: StepTiming | null, phase: TripPhase, now: Date, moving: boolean | null = null): TimingView | null {
  if (!t) return null;
  const elapsedFrom = (iso: string | null) => (iso ? clockCounter(now.getTime() - new Date(iso).getTime()) : null);
  const counter = { elapsed: elapsedFrom(t.since), elapsedLabel: LABEL[phase] ?? null };

  // Esperando al cliente: el contador es la espera.
  if (phase === "waiting_customer" && t.waitingSince) {
    const waited = (now.getTime() - new Date(t.waitingSince).getTime()) / MIN;
    const tone: TimingTone = waited >= TIMING.customerWaitMin ? "urgent" : waited >= TIMING.customerWaitWarnMin ? "tight" : "ok";
    return { tone, title: "Esperando al cliente", detail: "Llámalo. Si no sale, la central te dice qué hacer.", note: null, elapsed: elapsedFrom(t.waitingSince), elapsedLabel: "esperando", blink: false };
  }

  // Ya llegó a la parada: no se le apura más, solo cuánto lleva ahí.
  if (t.arrivedAt) {
    return { tone: "ok", title: t.stop === "pickup" ? "Ya estás en el restaurante" : "Ya estás donde el cliente", detail: null, note: null, elapsed: elapsedFrom(t.arrivedAt), elapsedLabel: "ahí", blink: false };
  }

  if (!t.target) return counter.elapsed ? { tone: "ok", title: t.stop === "pickup" ? "Ve al restaurante" : "Llévalo al cliente", detail: null, note: null, ...counter, blink: false } : null;

  // Lo que se le dice cuenta su margen: la hora prometida más `graceMin`.
  const promised = (new Date(t.target).getTime() - now.getTime()) / MIN;
  const remaining = promised + TIMING.graceMin;
  const travel = t.travelMin ?? 0;
  // Cuánto se pasaría de la hora con margen si sale o sigue ya: el viaje contra lo que le queda.
  const lateBy = travel - remaining;
  const stopped = moving === false ? "No te estás moviendo" : null;
  const goal = t.stop === "pickup" ? "llegar al restaurante" : "entregarlo";
  const eta = remaining > 0 ? `Deberías ${goal} en ${aboutMinutes(remaining)}` : t.stop === "pickup" ? "Ya deberías estar en el restaurante" : "Ya deberías haberlo entregado";
  const lateTitle = (m: number) => (lateTone(m) === "urgent" ? "Vas tarde" : "Vas un poco tarde");

  // Todavía no sale a recoger: en cuánto salir. Esto sí contra la hora prometida, con colchón:
  // si sale cuando se le dice, le sobra el margen aunque el cálculo se quede corto.
  if (t.stop === "pickup" && (phase === "unread" || phase === "read")) {
    const leaveIn = promised - travel - TIMING.leaveBufferMin;
    if (lateBy > 0) return { tone: lateTone(lateBy), title: lateTitle(lateBy), detail: "Sal ya: te están esperando", note: null, ...counter, blink: true };
    if (leaveIn <= 0) return { tone: "go", title: "Ya es hora de salir", detail: eta, note: null, ...counter, blink: true };
    return { tone: "ok", title: "A tiempo", detail: `Sal en ${aboutMinutes(leaveIn)}`, note: null, ...counter, blink: false };
  }

  if (lateBy > 0) return { tone: lateTone(lateBy), title: lateTitle(lateBy), detail: eta, note: stopped, ...counter, blink: true };
  return { tone: "ok", title: "A tiempo", detail: eta, note: null, ...counter, blink: false };
}
