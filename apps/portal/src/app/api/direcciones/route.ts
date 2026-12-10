import { addressesForReview, addressLearning, addressReviewCount, searchAddresses } from "@dispatch/shared/db";

export const dynamic = "force-dynamic";

/**
 * «Direcciones» (docs/DIRECCIONES-Y-ZONAS.md, «La central revisa»):
 * - sin parámetros: las que esperan a la central, con sus últimos pedidos y
 *   las paradas de las entregas, y «Cómo va aprendiendo» por semana;
 * - `?count=1`: solo cuántas esperan, para el menú;
 * - `?buscar=texto&excluir=id`: direcciones parecidas, para unir una a otra.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  if (params.has("count")) return Response.json({ count: await addressReviewCount() });
  const query = params.get("buscar");
  if (query !== null) {
    const exclude = Number(params.get("excluir"));
    return Response.json({ matches: await searchAddresses(query.slice(0, 200), { excludeId: Number.isInteger(exclude) && exclude > 0 ? exclude : null }) });
  }
  const [addresses, learning] = await Promise.all([addressesForReview(), addressLearning()]);
  return Response.json({ addresses, learning });
}
