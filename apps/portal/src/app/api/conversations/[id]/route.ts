import { createErrandTrip, createManualErrand, createManualService, dismissErrand, restaurantOfChat } from "@dispatch/shared/db";
import { parseManualErrand } from "@dispatch/shared/domain/errand";
import { parseManualService } from "@dispatch/shared/domain/manual-service";

import { getThread, getThreadPage, resumeBot, takeOver, type ThreadQuery } from "@/db/queries/conversations";
import { askBot, callBot } from "@/lib/bot";
import { readJsonObject } from "@/lib/json";
import { locateAndQuote, quoteAt, savedQuote } from "@/lib/service-quote";

export const dynamic = "force-dynamic";

/** Un id o un tamaño de página: entero positivo, o nada. */
function positiveInt(raw: string | null): number | undefined | "invalid" {
  if (raw === null || raw === "") return undefined;
  return /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : "invalid";
}

/**
 * El hilo. Con `?limit=`, `?before=` o `?after=` va por páginas
 * (`getThreadPage`: `{ messages, hasOlder, reset }`); sin ninguno, el hilo
 * entero como lista, que es lo que piden las pestañas abiertas desde antes.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const conversationId = Number((await params).id);
  const search = new URL(request.url).searchParams;
  const limit = positiveInt(search.get("limit"));
  const before = positiveInt(search.get("before"));
  // `after=0` vale: es «desde el principio».
  const afterRaw = search.get("after");
  const after = afterRaw === "0" ? 0 : positiveInt(afterRaw);

  if (limit === undefined && before === undefined && after === undefined) {
    return Response.json(await getThread(conversationId));
  }
  if (limit === "invalid" || before === "invalid" || after === "invalid" || (before !== undefined && after !== undefined)) {
    return Response.json({ error: "Página inválida" }, { status: 400 });
  }
  const query: ThreadQuery = { limit, before, after };
  return Response.json(await getThreadPage(conversationId, query));
}

/**
 * - `pause`: el operador toma el chat (el bot se calla en ese número).
 * - `resume`: se lo devuelve al bot.
 * - `send`: el operador escribe; sale por WhatsApp a través del bot.
 * - `address`: responde la consulta de dirección del bot (si es válida y
 *   cuánto vale); el bot retoma la conversación con el restaurante.
 * - `errand`: el panel «Encargo» de un chat que el bot pasó por un encargo.
 *   Con `create: true` y `price` crea el viaje (pendiente, lo asigna la central
 *   en Viajes) y el bot le confirma al restaurante; con `create: false` no crea
 *   nada. En los dos casos el chat vuelve al bot. 409 si el chat ya no esperaba
 *   esa decisión.
 * - `manual_errand`: la central creó a mano un encargo desde un chat que tiene
 *   tomado. Crea el viaje, devuelve el chat al bot y el bot le confirma. 409 si
 *   el chat ya no estaba tomado.
 * - `quote`: ayuda del servicio manual: ubica la dirección y dice lo que valdría
 *   el domicilio. No cambia nada.
 * - `service`: la central creó el servicio a mano porque el bot se trabó. Crea
 *   el viaje (pendiente, lo despacha el engine), devuelve el chat al bot y el
 *   bot le confirma al restaurante. 409 si el chat ya no estaba tomado por la
 *   central; 422 si no es un restaurante con su recogida registrada.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const conversationId = Number((await params).id);
  const body = (await readJsonObject(request)) ?? {};

  if (body.action === "pause") {
    await takeOver(conversationId);
    return Response.json({ ok: true });
  }
  if (body.action === "resume") {
    // El bot retoma lo que el restaurante escribió mientras la central tenía el
    // chat (#43). Si no responde, el chat igual quedó con el bot.
    if (await resumeBot(conversationId, { onlyIfTakeover: body.onlyIfTakeover === true })) await callBot("/api/internal/resume", { conversationId });
    return Response.json({ ok: true });
  }
  if (body.action === "errand" && body.create === false) {
    const result = await dismissErrand(conversationId);
    return result.ok ? Response.json({ ok: true }) : Response.json({ error: "Este chat ya no espera un encargo" }, { status: 409 });
  }
  if (body.action === "errand" && body.create === true) {
    // El precio es el que la central acordó con el restaurante: no se calcula ni se valida.
    const price = typeof body.price === "number" && Number.isFinite(body.price) && body.price >= 0 ? Math.round(body.price) : null;
    if (price === null) return Response.json({ error: "Falta el precio del encargo" }, { status: 400 });
    const result = await createErrandTrip(conversationId, price);
    if (!result.ok) return Response.json({ error: "Este chat ya no espera un encargo" }, { status: 409 });
    // El viaje ya quedó: si el WhatsApp no sale, igual está en Viajes.
    await callBot("/api/internal/notify", { errandCreated: [result.value.id] });
    return Response.json({ ok: true, tripId: result.value.id, code: result.value.code });
  }
  if (body.action === "manual_errand") {
    const parsed = parseManualErrand(body);
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    const result = await createManualErrand(conversationId, parsed.value);
    if (!result.ok) return Response.json({ error: "Este chat ya no está contigo: otra persona lo devolvió al bot o ya se creó el encargo" }, { status: 409 });
    // El viaje ya quedó: si el WhatsApp no sale, igual está en Viajes.
    await callBot("/api/internal/notify", { errandCreated: [result.value.id] });
    return Response.json({ ok: true, tripId: result.value.id, code: result.value.code });
  }
  if (body.action === "read" && Array.isArray(body.messageIds)) {
    // Lo lee el bot con su mismo lector (texto e imágenes); el portal no tiene la llave de OpenAI.
    const messageIds = body.messageIds.filter((id): id is number => Number.isInteger(id));
    const result = await askBot<Record<string, unknown>>("/api/internal/read-order", { conversationId, messageIds }, { timeoutMs: 45_000 });
    return result.ok ? Response.json(result.data) : Response.json({ error: "No se pudieron leer los mensajes" }, { status: 502 });
  }
  if (body.action === "quote") {
    const address = typeof body.address === "string" ? body.address.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    if (!address) return Response.json({ error: "Falta la dirección de entrega" }, { status: 400 });
    const restaurant = await restaurantOfChat(conversationId);
    if (!restaurant?.knownPickupLocation) return Response.json({ error: "Este restaurante no tiene recogida registrada" }, { status: 422 });
    return Response.json(await locateAndQuote(restaurant, { address, detail: null }));
  }
  if (body.action === "service") {
    const parsed = parseManualService(body);
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    const input = parsed.value;
    // El desglose del precio, solo si hay punto y el bot responde: si no, el precio es el que puso la central.
    const restaurant = input.location ? await restaurantOfChat(conversationId) : null;
    const quote = restaurant && input.location ? await quoteAt(restaurant, input.location) : null;
    const result = await createManualService(conversationId, input, quote ? savedQuote(quote) : null);
    if (!result.ok) {
      const error = {
        not_paused: "Este chat ya no está contigo: otra persona lo devolvió al bot o ya se creó el servicio",
        not_restaurant: "Este chat no es de un restaurante registrado",
        no_pickup: "Este restaurante no tiene la dirección de recogida registrada: agrégala en Restaurantes",
      }[result.reason];
      return Response.json({ error, reason: result.reason }, { status: result.reason === "not_paused" ? 409 : 422 });
    }
    // El viaje ya quedó: si el WhatsApp no sale, igual está en Viajes.
    await callBot("/api/internal/notify", { serviceCreated: [result.value.id] });
    return Response.json({ ok: true, tripId: result.value.id, code: result.value.code });
  }
  if (body.action === "address" && Array.isArray(body.respuestas)) {
    const result = await callBot("/api/internal/address", { conversationId, respuestas: body.respuestas });
    return Response.json(result, { status: result.ok ? 200 : 502 });
  }
  if (body.action === "send" && typeof body.text === "string" && body.text.trim()) {
    const result = await callBot("/api/internal/send", { conversationId, text: body.text.trim() });
    return Response.json(result, { status: result.ok ? 200 : 502 });
  }
  return Response.json({ error: "Acción inválida" }, { status: 400 });
}
