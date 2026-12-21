import type { RouteStop } from "@dispatch/shared/domain/phase";

/** Las paradas que manda la app: `[{ tipo, pedido }]`, como mucho 40. */
export function readStops(value: unknown): RouteStop[] | null {
  if (!Array.isArray(value) || value.length > 40) return null;
  const stops: RouteStop[] = [];
  for (const s of value) {
    const tipo = (s as { tipo?: unknown })?.tipo;
    const pedido = (s as { pedido?: unknown })?.pedido;
    if ((tipo !== "R" && tipo !== "C" && tipo !== "B") || typeof pedido !== "number" || !Number.isInteger(pedido) || pedido <= 0) return null;
    stops.push({ tipo, pedido });
  }
  return stops;
}
