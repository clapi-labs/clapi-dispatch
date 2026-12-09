import { NEAR_ZONE_M, hasZoneHours, serviceVerdictAt, zoneOpen } from "@dispatch/shared";
import { db, listServiceZones, quoteByDistance, schema, type Quote } from "@dispatch/shared/db";
import { eq } from "drizzle-orm";

import { askBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";

export const dynamic = "force-dynamic";

type Geocoded = { found: boolean; reason?: string; location?: { lat: number; lng: number }; neighborhood?: string | null };

const REASONS: Record<string, string> = {
  not_found: "El mapa no encontró esa dirección con precisión de puerta. Escríbela como la mandaría el restaurante.",
  failed: "El mapa no respondió. Intenta de nuevo en un momento.",
  disabled: "El bot no tiene configurado el mapa de Google.",
  no_bot: "El portal no tiene cómo hablar con el bot (BOT_URL o INTERNAL_SECRET).",
};

/**
 * «Probar» del mapa de zonas: con una dirección escrita (la ubica el bot,
 * igual que una entrega) o un punto del mapa, responde qué pasa con una
 * entrega ahí (`serviceVerdictAt`): dentro de una zona, cerca del borde (la
 * central decide), lejos (no hay servicio) o sin zonas marcadas (no se
 * restringe nada). Lee las zonas guardadas: es lo que usaría el bot.
 *
 * Con `restaurantId`, también la cotización real desde ese restaurante
 * (`quoteByDistance` vía el bot, la misma de un pedido): km, precio de la tabla, ajuste de la
 * zona, la regla de precio si manda, y total. Fuera de las zonas o del mapa de calles no hay precio: el bot
 * no lo toma. No crea pedidos ni manda mensajes.
 */
export async function POST(request: Request) {
  const body = ((await readJsonObject(request)) ?? {}) as { address?: unknown; lat?: unknown; lng?: unknown; restaurantId?: unknown };

  let pickup: { lat: number; lng: number } | null = null;
  let restaurantName: string | null = null;
  let restaurantId: number | null = null;
  if (body.restaurantId != null && body.restaurantId !== "") {
    const id = Number(body.restaurantId);
    const [restaurant] = Number.isInteger(id) ? await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, id)).limit(1) : [];
    if (!restaurant) return Response.json({ error: "Ese restaurante ya no existe" }, { status: 404 });
    if (!restaurant.knownPickupLocation) return Response.json({ error: "Ese restaurante no tiene ubicación de recogida: ubícalo en Restaurantes." }, { status: 400 });
    pickup = restaurant.knownPickupLocation;
    restaurantName = restaurant.name;
    restaurantId = restaurant.id;
  }

  let point: { lat: number; lng: number };
  let neighborhood: string | null = null;
  if (typeof body.address === "string" && body.address.trim()) {
    const geocoded = await askBot<Geocoded>("/api/internal/geocode", { address: body.address });
    if (!geocoded.ok) return Response.json({ error: REASONS[geocoded.reason] ?? "No se pudo consultar el bot." }, { status: 502 });
    if (!geocoded.data.found || !geocoded.data.location) {
      return Response.json({ error: REASONS[geocoded.data.reason ?? "not_found"] ?? REASONS.not_found }, { status: 404 });
    }
    point = geocoded.data.location;
    neighborhood = geocoded.data.neighborhood ?? null;
  } else {
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Response.json({ error: "Falta la dirección o el punto" }, { status: 400 });
    point = { lat, lng };
  }

  const zones = await listServiceZones();
  const verdict = serviceVerdictAt(point, zones);
  const zoneOf = (z: { id: number; name: string }) => ({ id: z.id, name: z.name });
  // Lo mismo que hace el bot: fuera y lejos no se cotiza.
  let quote = null;
  if (pickup && verdict.kind !== "fuera") {
    // Los km salen igual que en un pedido real (Google Routes): la llave solo
    // la tiene el bot. Si no responde, se mide aquí con OSRM (sin Google).
    const viaBot = await askBot<Quote>("/api/internal/quote", { pickup, point, restaurantId });
    if (!viaBot.ok) console.warn(`[portal] el bot no cotizó (${viaBot.reason}): se mide con OSRM local`);
    const q = viaBot.ok ? viaBot.data : await quoteByDistance(pickup, point, { zones, restaurantId });
    quote = {
      restaurant: restaurantName,
      pickup,
      km: q.km,
      source: q.source,
      routable: q.routable,
      table: q.breakdown?.table ?? null,
      adjustment: q.breakdown?.adjustment ?? 0,
      zone: q.breakdown?.zone ?? null,
      rule: q.breakdown?.rule ?? null,
      total: q.price,
    };
  }
  // El horario que manda ahí (la zona más pequeña con horario) y si a esta hora se toma.
  const ruling = verdict.kind === "dentro" ? verdict.zones.find((z) => hasZoneHours(z)) : undefined;
  const hours = ruling && hasZoneHours(ruling) ? { zone: ruling.name, opensAt: ruling.opensAt, closesAt: ruling.closesAt, openNow: zoneOpen(new Date(), ruling) } : null;
  return Response.json({
    quote,
    hours,
    point,
    neighborhood,
    nearM: NEAR_ZONE_M,
    kind: verdict.kind,
    zones: verdict.kind === "dentro" ? verdict.zones.map(zoneOf) : [],
    nearest: verdict.kind === "cerca" || verdict.kind === "fuera" ? { ...zoneOf(verdict.zone), distanceM: Math.round(verdict.distanceM) } : null,
  });
}
