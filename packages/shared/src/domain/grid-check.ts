import { haversineKm } from "./dispatch/haversine";

/**
 * ¿El punto que dio Google cae donde caen las direcciones parecidas? Cali es una
 * malla de calles y carreras: «Calle 48 # 94-80» queda cerca de otras calles 4x
 * con carreras 9x. Con los puntos que los domiciliarios ya confirmaron en la
 * puerta (`source = 'delivery'`) se ve cuál es el lugar esperado, y un punto a
 * kilómetros de ahí es un error de Google, de la central o de quien escribió
 * (Calle 48 # 94-80, 13/12: un punto fijado a mano a 4 km cobró $15.000 en vez
 * de $5.000; Calle 56 # 109-105: Google la puso a 10 km).
 *
 * Solo avisa cuando hay con qué comparar: sin suficientes vecinos no opina.
 */

export type GridPoint = { lat: number; lng: number };
export type GridReference = { key: string; location: GridPoint };

/** Cuánto se aleja el punto de lo esperado para que haya que mirarlo. */
export const GRID_OUTLIER_M = 3_000;
/** Los vecinos cuentan si están a esto o menos (en números de calle y carrera). */
const NEIGHBOR_RADIUS = 6;
const NEIGHBORS = 5;
const MIN_NEIGHBORS = 4;

/** «CL 48 # 94-80» → calle 48, carrera 94. `null` con otra vía, sin placa o en el oeste. */
export function gridCell(key: string, written = ""): { cal: number; car: number } | null {
  if (/\b(oeste|este|norte|sur)\b/i.test(written)) return null;
  const m = key.toUpperCase().match(/^(CL|KR)\s+(\d+)[A-Z]*(?:\s+BIS)?\s*#\s*(\d+)/);
  if (!m) return null;
  const first = Number(m[2]);
  const second = Number(m[3]);
  const [cal, car] = m[1] === "CL" ? [first, second] : [second, first];
  return cal >= 1 && cal <= 140 && car >= 1 && car <= 140 ? { cal, car } : null;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** A cuántos metros queda el punto de lo que dicen sus vecinos de la malla, y dónde se esperaba; `null` si no hay con qué comparar. */
export function gridDeviation(key: string, point: GridPoint, references: GridReference[], written = ""): { meters: number; expected: GridPoint } | null {
  const cell = gridCell(key, written);
  if (!cell) return null;
  const near = references
    .flatMap((r) => {
      if (r.key === key) return [];
      const other = gridCell(r.key);
      if (!other) return [];
      const distance = Math.hypot(other.cal - cell.cal, other.car - cell.car);
      return distance <= NEIGHBOR_RADIUS ? [{ distance, location: r.location }] : [];
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, NEIGHBORS);
  if (near.length < MIN_NEIGHBORS) return null;
  const expected = { lat: median(near.map((n) => n.location.lat)), lng: median(near.map((n) => n.location.lng)) };
  return { meters: haversineKm(point, expected) * 1000, expected };
}

/** El punto está lejos de donde caen sus vecinos de la malla. */
export function isGridOutlier(key: string, point: GridPoint, references: GridReference[], written = ""): boolean {
  const deviation = gridDeviation(key, point, references, written);
  return !!deviation && deviation.meters > GRID_OUTLIER_M;
}
