import { fullAddress, type ManualServiceInput } from "@dispatch/shared";
import { type ManualServiceQuote, type Quote, type Restaurant } from "@dispatch/shared/db";

import { askBot } from "@/lib/bot";

type Point = { lat: number; lng: number };

export type ServiceQuote = {
  found: boolean;
  location: Point | null;
  neighborhood: string | null;
  /** Lo que valdría el domicilio por la tabla: la sugerencia, que la central cambia. */
  price: number | null;
  km: number | null;
  /** `fuera`: la entrega queda fuera de las zonas de servicio; `cerca`: en el borde. */
  coverage: Quote["coverage"] | null;
  quote: ManualServiceQuote | null;
};

/** La cotización del bot de un punto, o nada si el bot no responde. El portal no
 *  tiene la llave de Google: pregunta lo mismo que cotiza un pedido real. */
export async function quoteAt(restaurant: Pick<Restaurant, "id" | "knownPickupLocation">, point: Point): Promise<Quote | null> {
  if (!restaurant.knownPickupLocation) return null;
  const answer = await askBot<Quote>("/api/internal/quote", { pickup: restaurant.knownPickupLocation, point, restaurantId: restaurant.id });
  return answer.ok ? answer.data : null;
}

/** Lo que se guarda en el viaje de una cotización: los km y, si el precio es el calculado, su desglose. */
export function savedQuote(quote: Quote): ManualServiceQuote {
  const b = quote.breakdown;
  return {
    km: quote.routable ? quote.km : null,
    source: quote.routable ? quote.source : null,
    fare: b ? { table: b.table, adjustment: b.adjustment, zone: b.zone?.name ?? null, rule: b.rule?.name ?? null, total: b.total } : null,
  };
}

/**
 * «Ubicar y cotizar» del servicio manual: pone la dirección en el mapa y dice
 * lo que valdría el domicilio. Es una ayuda: si el bot no responde, o no la
 * ubica, la central escribe el valor ella.
 */
export async function locateAndQuote(restaurant: Pick<Restaurant, "id" | "knownPickupLocation">, input: Pick<ManualServiceInput, "address" | "detail">): Promise<ServiceQuote> {
  const none: ServiceQuote = { found: false, location: null, neighborhood: null, price: null, km: null, coverage: null, quote: null };
  // El mapa ubica la calle; la torre o el apartamento no cambian el punto ni el precio.
  const geocoded = await askBot<{ found: boolean; location?: Point; neighborhood?: string | null }>("/api/internal/geocode", {
    address: fullAddress({ direccionEntrega: input.address, detalleDireccion: null }),
  });
  if (!geocoded.ok || !geocoded.data.found || !geocoded.data.location) return none;
  const location = geocoded.data.location;
  const neighborhood = geocoded.data.neighborhood ?? null;

  const quote = await quoteAt(restaurant, location);
  if (!quote) return { ...none, found: true, location, neighborhood };
  return {
    found: true,
    location,
    neighborhood,
    price: quote.routable ? quote.price : null,
    km: quote.routable ? quote.km : null,
    coverage: quote.coverage,
    quote: savedQuote(quote),
  };
}
