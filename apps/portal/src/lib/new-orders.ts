/**
 * Los pedidos que acaban de aparecer en la app del domiciliario. La primera
 * carga (`known` nulo) solo aprende lo que ya tiene: abrir la app con un pedido
 * en curso, o tocando su aviso, no hace sonar nada.
 */
export function newTripIds(known: ReadonlySet<number> | null, current: readonly number[]): number[] {
  if (!known) return [];
  return current.filter((id) => !known.has(id));
}
