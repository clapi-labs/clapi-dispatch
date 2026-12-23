/** Un punto del mapa como texto, con la precisión que importa (~10 cm): «3.372610, -76.530120». Es lo que lleva el campo de coordenadas. */
export function formatPoint(point: { lat: number; lng: number }): string {
  return `${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}`;
}
