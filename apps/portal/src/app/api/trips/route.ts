import { listTrips, listTripsWithCouriers } from "@/db/queries/trips";

export const dynamic = "force-dynamic";

/** Los viajes del tablero. Con `?motos=1` (el mapa de Viajes está abierto),
 *  `{ trips, couriers }`: también las motos en turno, en la misma llamada. */
export async function GET(request?: Request) {
  if (request && new URL(request.url).searchParams.get("motos") === "1") return Response.json(await listTripsWithCouriers());
  return Response.json(await listTrips());
}
