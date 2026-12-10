import { addressesForReview, addressReviewCount } from "@dispatch/shared/db";

export const dynamic = "force-dynamic";

/**
 * Las direcciones que esperan a la central (docs/DIRECCIONES-Y-ZONAS.md,
 * «La central revisa»), con sus últimos pedidos y las paradas de las
 * entregas. `?count=1`: solo cuántas, para el menú.
 */
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.has("count")) return Response.json({ count: await addressReviewCount() });
  return Response.json({ addresses: await addressesForReview() });
}
