/** Estimación sin red: km en línea recta sobre una velocidad promedio de
 *  moto en tráfico urbano. */
export function estimateEtaMinutes(distanceKm: number, avgSpeedKmh = 22): number {
  return Math.max(1, Math.round((distanceKm / avgSpeedKmh) * 60));
}
