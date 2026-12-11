import { courierMapRoute } from "@/db/queries/couriers";

export const dynamic = "force-dynamic";

/** Al tocar una moto en el mapa de Viajes: su foto y su ruta, con el trazado por
 *  calle (OSRM propio) o en línea recta si OSRM no responde. Solo lectura. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Moto inválida" }, { status: 400 });
  const route = await courierMapRoute(id);
  return route ? Response.json(route) : Response.json({ error: "No existe" }, { status: 404 });
}
