/**
 * En cuánto llega el domiciliario, dicho al restaurante antes de confirmar
 * (#160, docs/BOT.md, «Flujo básico», punto 4). Sale de simular el pedido
 * en el engine sin asignarlo: cuándo llegaría al restaurante la moto que lo
 * ganaría, con lo que ya lleva cada una.
 *
 * Se dice siempre por rangos y redondeado hacia arriba: el restaurante
 * recibe un tope, no un cálculo. «Máximo 10» solo cuando estamos muy seguros.
 */

/** Pasado esto ninguna moto llega a tiempo y el pedido no se recibe. */
export const MAX_PICKUP_MIN = 40;

/** «Máximo 10 minutos» solo si el cálculo da esto o menos, con la moto libre y
 *  su GPS al día: queda margen para lo que el cálculo no ve. */
export const SURE_PICKUP_MIN = 7;

/** Hasta aquí se dice «10 - 15 minutos». */
export const STANDARD_PICKUP_MIN = 15;

/** «Vuelve a escribir en X min», acotado a esto. */
export const RETRY_MIN = 10;
export const RETRY_MAX = 20;

export type PickupPromise =
  /** Llega a tiempo. `minutes` es el tope que se le dice (10, 15, 20… 40) o,
   *  con `food`, cuándo estará lista la comida: la moto llega para entonces. */
  | { kind: "ok"; minutes: number; food: boolean }
  /** Ninguna moto llega en `MAX_PICKUP_MIN`: no se recibe, y debería bajar en `retryMin`. */
  | { kind: "full"; retryMin: number };

const ceil5 = (n: number) => Math.ceil(n / 5) * 5;

/**
 * El rango que se le dice al restaurante.
 * - `arrivalMin`: minutos hasta que la mejor moto llega al restaurante.
 * - `free`: esa moto no lleva nada y tiene GPS al día.
 * - `readyInMin`: minutos hasta que la comida esté lista (0 si ya lo está).
 */
export function pickupPromise({ arrivalMin, free, readyInMin }: { arrivalMin: number; free: boolean; readyInMin: number }): PickupPromise {
  const ready = Math.max(0, Math.ceil(readyInMin));
  // Con la comida lista en más de 40 min, la moto tiene hasta entonces: solo no
  // se recibe si llega después (16/12: lista en 90, la moto
  // llegaba en 74 y se rechazó por demanda).
  const limit = Math.max(MAX_PICKUP_MIN, ready);
  if (arrivalMin > limit) {
    // Un pedido que entre en X min espera lo mismo menos X: la moto sigue su ruta igual.
    return { kind: "full", retryMin: Math.min(RETRY_MAX, Math.max(RETRY_MIN, ceil5(arrivalMin - limit))) };
  }
  // La comida tarda más que la moto: llega para cuando esté lista. No es una demora nuestra.
  if (ready > STANDARD_PICKUP_MIN && ready >= arrivalMin) return { kind: "ok", minutes: ready, food: true };
  const t = Math.max(arrivalMin, ready);
  if (t <= SURE_PICKUP_MIN && free) return { kind: "ok", minutes: 10, food: false };
  if (t <= STANDARD_PICKUP_MIN) return { kind: "ok", minutes: STANDARD_PICKUP_MIN, food: false };
  return { kind: "ok", minutes: ceil5(t), food: false };
}

/** Cuánto puede subir el tiempo entre mostrarlo y confirmar sin volver a preguntar. */
export const PROMISE_SLACK_MIN = 5;

/**
 * Si el tiempo empeoró tanto que hay que preguntar otra vez antes de pedir la
 * moto. Subir un rango (15 → 20) no: se confirma y se le dice el tiempo nuevo
 * (12/12: 7 restaurantes tuvieron que tocar «Confirmar» dos veces).
 */
export function promiseGotMuchWorse(shown: PickupPromise, now: PickupPromise): boolean {
  if (!promiseGotWorse(shown, now)) return false;
  if (shown.kind === "full" || now.kind === "full") return true;
  return now.minutes - shown.minutes > PROMISE_SLACK_MIN;
}

/** Si el tiempo nuevo es peor que el que se le mostró: hay que decírselo antes de confirmar. */
export function promiseGotWorse(shown: PickupPromise, now: PickupPromise): boolean {
  if (now.kind === "full") return true;
  if (shown.kind === "full") return false;
  return now.minutes > shown.minutes;
}

// ---------------------------------------------------------------------------
// La promesa como hora, y qué tan tarde va (docs/TIEMPOS-Y-RUTA.md)
// ---------------------------------------------------------------------------

/** Desde cuántos minutos entre «comida lista» y «llega la moto» se le dice al restaurante la hora real y por qué, antes de que confirme. */
export const FRANK_GAP_MIN = 10;

/** Cuánto se puede pasar de la hora prometida sin decir que va tarde. */
export const LATE_GRACE_MIN = 5;

/** Cuántos minutos se pasa `expectedAt` de la hora prometida, contando el margen: 0 mientras no pase de `LATE_GRACE_MIN`. */
export function minutesPastPromise(promisedAt: Date, expectedAt: Date): number {
  const over = Math.ceil((expectedAt.getTime() - promisedAt.getTime()) / 60_000);
  return over > LATE_GRACE_MIN ? over : 0;
}

/** La hora, redondeada hacia arriba de a 5 minutos: «llega a las 19:45» y no «a las 19:43», que suena a cálculo. */
export function ceilToFiveMin(at: Date): Date {
  const step = 5 * 60_000;
  return new Date(Math.ceil(at.getTime() / step) * step);
}
