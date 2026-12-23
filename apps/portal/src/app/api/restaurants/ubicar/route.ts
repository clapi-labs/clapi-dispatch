import { inServiceArea } from "@dispatch/shared/domain/coordinates";

import { askBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

type Geocoded = { found: boolean; reason?: string; location?: { lat: number; lng: number }; neighborhood?: string | null; place?: string | null };

const REASONS: Record<string, string> = {
  not_found: "Google no encontró esa dirección con precisión. Marca el local en el mapa.",
  failed: "El mapa no respondió. Intenta de nuevo en un momento o marca el local en el mapa.",
  disabled: "El bot no tiene configurado el mapa de Google. Marca el local en el mapa.",
  no_bot: "El portal no tiene cómo hablar con el bot (BOT_URL o INTERNAL_SECRET). Marca el local en el mapa.",
};

/**
 * «Ubicar con Google» al agregar un restaurante: con la dirección escrita (y,
 * si no la encuentra sola, el nombre delante: «Monkeys, Cra. 98 #16-50») el
 * bot la ubica igual que una entrega y devuelve el punto, el barrio y el lugar
 * según Google. El portal no tiene la llave de Google: la usa el bot. No
 * guarda nada: el punto se ve en el mapa del formulario y se ajusta antes de
 * guardar el restaurante.
 */
export async function POST(request: Request) {
  const body = (await readJsonObject(request)) ?? {};
  const address = typeof body.address === "string" ? body.address.trim().slice(0, 200) : "";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
  if (!address) return Response.json({ error: "Falta la dirección" }, { status: 400 });

  let reason = "not_found";
  for (const query of name ? [address, `${name}, ${address}`] : [address]) {
    const geocoded = await askBot<Geocoded>("/api/internal/geocode", { address: query });
    if (!geocoded.ok) return Response.json({ error: REASONS[geocoded.reason] ?? "No se pudo consultar el mapa. Marca el local en el mapa." }, { status: 502 });
    const { found, location } = geocoded.data;
    if (found && location) {
      if (!inServiceArea(location)) {
        return Response.json({ error: "Google la ubicó fuera de Cali y Jamundí. Revisa la dirección o marca el local en el mapa." }, { status: 404 });
      }
      return Response.json({ found: true, location, neighborhood: geocoded.data.neighborhood ?? null, place: geocoded.data.place ?? null });
    }
    reason = geocoded.data.reason ?? "not_found";
  }
  return Response.json({ error: REASONS[reason] ?? REASONS.not_found }, { status: 404 });
}
