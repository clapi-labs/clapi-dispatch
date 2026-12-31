/**
 * Modo demo: datos de ejemplo para ver el portal sin base de datos.
 *
 * Se enciende con `NEXT_PUBLIC_DEMO=1` (por ejemplo en apps/portal/.env.local)
 * y solo existe en el navegador: reemplaza `fetch` para las rutas `/api/*` y
 * responde desde memoria. Las acciones (intervenir, enviar, entregar, guardar
 * tarifas) cambian esos datos hasta recargar la página. Sin la variable, este
 * archivo no hace nada.
 *
 * A los 20 s de abrir, un restaurante pide hablar con una persona: sirve para
 * ver llegar la burbuja amarilla y oír la alerta.
 */
import { needsHelp, TAKEOVER_REASON } from "@/lib/chat";
import { playAlarm, playChime } from "@/lib/sound";
import { byDay, onDay, summarize, type DeliveredRow } from "@/lib/settlement-calc";
import { bogotaDate, weekRange } from "@/lib/week";
import type {
  ChatMessage,
  ConversationSummary,
  Courier,
  CourierProfile,
  FareRange,
  MapCourier,
  MapRoute,
  Settlement,
  Trip,
} from "@/lib/types";

export const DEMO = process.env.NEXT_PUBLIC_DEMO === "1";

const T0 = Date.now();
const ago = (min: number) => new Date(T0 - min * 60_000).toISOString();

// ---------------------------------------------------------------------------
// Flota
// ---------------------------------------------------------------------------

const couriers: Courier[] = [
  { id: 1, name: "Juan Rodríguez", phone: "573001112233", photo: null, status: "busy", lat: 3.4372, lng: -76.5422, locationUpdatedAt: ago(1), deliveriesThisShift: 6, lastAssignedAt: ago(18), active: true, createdAt: ago(600) },
  { id: 2, name: "Carlos Mejía", phone: "573104445566", photo: null, status: "available", lat: 3.4583, lng: -76.5322, locationUpdatedAt: ago(3), deliveriesThisShift: 4, lastAssignedAt: ago(95), active: true, createdAt: ago(600) },
  { id: 3, name: "Andrés Gómez", phone: "573207778899", photo: null, status: "available", lat: 3.3609, lng: -76.5352, locationUpdatedAt: ago(26), deliveriesThisShift: 5, lastAssignedAt: ago(60), active: true, createdAt: ago(600) },
  { id: 4, name: "Mateo Vargas", phone: "573156667788", photo: null, status: "busy", lat: 3.4764, lng: -76.5281, locationUpdatedAt: ago(2), deliveriesThisShift: 3, lastAssignedAt: ago(31), active: true, createdAt: ago(600) },
  { id: 5, name: "Luis Torres", phone: "573012223344", photo: null, status: "paused", lat: null, lng: null, locationUpdatedAt: null, deliveriesThisShift: 2, lastAssignedAt: ago(180), active: true, createdAt: ago(600) },
  { id: 6, name: "Diego Ramírez", phone: "573189990011", photo: null, status: "offline", lat: 3.4224, lng: -76.5405, locationUpdatedAt: ago(240), deliveriesThisShift: 0, lastAssignedAt: null, active: true, createdAt: ago(600) },
];

const profiles = new Map<number, CourierProfile>([[1, { gpsDeviceId: "moto-demo-1", gpsConsentAt: ago(300), onboardingCompletedAt: ago(300) }]]);

// ---------------------------------------------------------------------------
// Viajes
// ---------------------------------------------------------------------------

let business: { paused: boolean; pausedAt: string | null } = { paused: false, pausedAt: null };

let nextTripId = 200;
function trip(partial: Partial<Trip> & Pick<Trip, "originRestaurantName" | "deliveryAddress" | "status">): Trip {
  const id = nextTripId++;
  return {
    id,
    // Mismo formato que los reales (packages/shared/src/db/trip-code.ts): letra y dos cifras.
    code: `${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[Math.floor(id / 100) % 26]}-${String(id % 100).padStart(2, "0")}`,
    pickupAddress: "Calle 16 #100-50, Ciudad Jardín",
    customerName: "Laura Gómez",
    customerPhone: "3157894561",
    notes: "Portón negro · Llamar al llegar",
    valueToCollect: 45_000,
    paymentMethod: "efectivo",
    requiresCashReturn: true,
    deliveryFee: 6_000,
    distanceKm: 2,
    createdAt: ago(10),
    updatedAt: ago(5),
    courierName: null,
    courierId: null,
    courierPhone: null,
    assignedAt: null,
    deliveredAt: null,
    ...partial,
  };
}

const courierOf = (id: number) => {
  const c = couriers.find((x) => x.id === id)!;
  return { courierId: c.id, courierName: c.name, courierPhone: c.phone };
};

const trips: Trip[] = [
  // Por asignar: uno recién llegado y uno que ya pasa de 2 min (urgente).
  trip({ status: "pending", originRestaurantName: "Pizzería Napoli", deliveryAddress: "Cra 66 #10-45, El Limonar", createdAt: ago(0.6), valueToCollect: 52_000 }),
  trip({ status: "pending", originRestaurantName: "Sushi Cali", deliveryAddress: "Calle 5 #38-20, Apto 502, Torre B", paymentMethod: "transferencia", requiresCashReturn: false, createdAt: ago(3.5), valueToCollect: 88_000, deliveryFee: 7_000, fareTablePrice: 6_000, fareAdjustment: 1_000, fareZoneName: "Ciudad Jardín", routeSource: "calle" }),
  // En ruta: uno normal, uno que ya va largo (amarillo) y uno muy largo (rojo).
  trip({ status: "en_route", originRestaurantName: "Donde Lucho", deliveryAddress: "Calle 18 #122-35, Valle del Lili", createdAt: ago(20), assignedAt: ago(9), seenAt: ago(8), ...courierOf(1) }),
  trip({ status: "en_route", originRestaurantName: "La Brasa Roja", deliveryAddress: "Av. 6N #28-10, Granada", paymentMethod: "transferencia", requiresCashReturn: false, createdAt: ago(40), assignedAt: ago(28), seenAt: ago(26), pickedUpAt: ago(14), valueToCollect: 64_500, deliveryFee: 8_000, ...courierOf(4) }),
  // Entregados hoy.
  trip({ status: "delivered", originRestaurantName: "Donde Lucho", deliveryAddress: "Cra 100 #11-60, Ciudad Jardín", createdAt: ago(130), assignedAt: ago(125), deliveredAt: ago(104), ...courierOf(1) }),
  trip({ status: "delivered", originRestaurantName: "Pizzería Napoli", deliveryAddress: "Calle 9 #43-12, San Fernando", paymentMethod: "transferencia", requiresCashReturn: false, createdAt: ago(160), assignedAt: ago(155), deliveredAt: ago(131), deliveryPlace: "gate", courierNote: "Lo recibió el portero de la noche", valueToCollect: 39_000, ...courierOf(2) }),
  trip({ status: "delivered", originRestaurantName: "Sushi Cali", deliveryAddress: "Cra 4 #12-41, Centro", createdAt: ago(200), assignedAt: ago(196), deliveredAt: ago(170), valueToCollect: 72_000, deliveryFee: 7_000, ...courierOf(3) }),
  trip({ status: "delivered", originRestaurantName: "La Brasa Roja", deliveryAddress: "Calle 70N #2A-30, Chipichape", createdAt: ago(250), assignedAt: ago(245), deliveredAt: ago(220), valueToCollect: 56_000, deliveryFee: 8_000, ...courierOf(4) }),
];

// ---------------------------------------------------------------------------
// Conversaciones
// ---------------------------------------------------------------------------

type DemoConversation = Omit<ConversationSummary, "lastText" | "lastRole">;

const conversations: DemoConversation[] = [
  // El bot escaló: pide ayuda (fijado, amarillo).
  { id: 1, phone: "573164441234", displayName: "Donde Lucho", kind: "restaurant", courierName: null, botPaused: true, escalationReason: "El restaurante dio datos confusos o pidió hablar con una persona.", draft: null, lastMessageAt: ago(2) },
  // Un motorizado escalado: también pide ayuda.
  { id: 2, phone: "573001112233", displayName: "Juancho", kind: "courier", courierName: "Juan Rodríguez", botPaused: true, escalationReason: "3 mensajes seguidos sin datos nuevos del pedido.", draft: null, lastMessageAt: ago(6) },
  // La central ya respondió: fijado, "Tú atiendes", sin amarillo.
  { id: 3, phone: "573175556677", displayName: "La Brasa Roja", kind: "restaurant", courierName: null, botPaused: true, escalationReason: TAKEOVER_REASON, draft: null, lastMessageAt: ago(12) },
  // El bot está armando un pedido.
  { id: 4, phone: "573128889900", displayName: "Pizzería Napoli", kind: "restaurant", courierName: null, botPaused: false, escalationReason: null, draft: { origenRestaurante: "Pizzería Napoli", direccionEntrega: "Cra 66 #10-45", telefonoCliente: null, valorACobrar: 52_000, metodoPago: null }, lastMessageAt: ago(15) },
  { id: 5, phone: "573104445566", displayName: "Carlos M", kind: "courier", courierName: "Carlos Mejía", botPaused: false, escalationReason: null, draft: null, lastMessageAt: ago(95) },
  { id: 6, phone: "573159993311", displayName: "Sushi Cali", kind: "restaurant", courierName: null, botPaused: false, escalationReason: null, draft: null, lastMessageAt: ago(60 * 26) },
];

let nextMessageId = 1000;
const msg = (role: ChatMessage["role"], text: string, minutesAgo: number): ChatMessage => ({ id: nextMessageId++, role, text, createdAt: ago(minutesAgo) });

/** Una foto de ejemplo (una imagen incrustada: en el demo no hay servidor de fotos). */
function demoPhoto(width: number, height: number, label: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 55%)"/><stop offset="1" stop-color="hsl(${hue + 50} 70% 35%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${width * 0.7}" cy="${height * 0.35}" r="${Math.min(width, height) * 0.18}" fill="rgba(255,255,255,.25)"/><text x="50%" y="55%" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(width / 14)}" fill="#fff">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
const photoMsg = (role: ChatMessage["role"], text: string, minutesAgo: number, media: NonNullable<ChatMessage["media"]>): ChatMessage => ({ ...msg(role, text, minutesAgo), media });

const threads = new Map<number, ChatMessage[]>([
  [
    1,
    [
      // Ayer: para ver el separador de día.
      msg("restaurant", "Buenas noches, ¿todavía tienen motos disponibles?", 60 * 22),
      msg("bot", "¡Hola! Sí, claro. Mándame el pedido: dirección de entrega, teléfono del cliente, valor y forma de pago.", 60 * 22 - 1),
      msg("restaurant", "Listo, ya no, gracias", 60 * 21),
      // Hoy.
      msg("restaurant", "Hola, necesito un domicilio para Valle del Lili", 9),
      msg("bot", "Con gusto. ¿Cuál es la dirección exacta y el teléfono del cliente?", 8),
      msg("restaurant", "Calle 18 #122-35 pero el cliente dice que mejor se lo lleven a la oficina, no sé la dirección todavía, y si se puede que lleven datáfono porque no tiene efectivo, o si no que pague por transferencia pero a nombre de otra persona", 4),
      msg("bot", "Te paso con una persona de la central para ayudarte con esto. Ya te escriben.", 3),
      msg("restaurant", "ok", 2),
    ],
  ],
  [
    2,
    [
      msg(
        "bot",
        "🛵 *Juan, tienes un nuevo pedido E-94*\n\n*Recoge en:* Tortas del Gordo · zona comercial Altos del Caney, Cra. 86 #38 111 Local 11, Comuna 17, Cali, Valle del Cauca\nhttps://www.google.com/maps/dir/?api=1&destination=3.3793962041312406,-76.52097309563567\n\n*Está listo:* ya, desde las 11:02.\n\n*Llévalo a:* Univ. Autónoma\n\n*Cliente:* Paula Delgado · 310 891 6201\n\n💵 *Tu domicilio:* $ 9.000, te lo paga el restaurante.\n\n*Indicaciones:* _cuando llegue por la portería, pregunta por Paula_. Si no contesta, escribe ~cancelado~ aquí.\n- Pide la factura\n- Cobra solo el domicilio",
        40,
      ),
      msg("restaurant", "Ya recogí en Donde Lucho", 14),
      msg("bot", "¡Perfecto! Entrega en Calle 18 #122-35, Valle del Lili. Cobra $45.000 en efectivo.", 14),
      msg("restaurant", "El cliente no contesta", 9),
      msg("bot", "¿Me confirmas en qué parte del pedido necesitas ayuda?", 9),
      msg("restaurant", "No contesta y la portería no me deja subir", 7),
      msg("bot", "Te paso con la central para que te ayuden.", 6),
    ],
  ],
  [
    3,
    [
      msg("restaurant", "Necesito cambiar el valor del pedido DSP-0203", 20),
      msg("bot", "Te paso con una persona de la central.", 19),
      msg("agent", "Hola, ya lo cambio. ¿Cuál es el valor nuevo?", 15),
      msg("restaurant", "$64.500", 14),
      msg("agent", "Listo, quedó en $64.500. El motorizado ya va en camino 🛵", 12),
    ],
  ],
  [
    4,
    [
      // Fotos de ejemplo: una vigente, una vertical con pie y una que ya expiró por retención.
      photoMsg("restaurant", "[Imagen]", 60 * 24 * 31, { status: "expired", reason: "ttl", retentionDays: 30 }),
      photoMsg("restaurant", "[Imagen] Así quedó el pedido", 40, { status: "stored", mime: "image/webp", width: 1200, height: 800, bytes: 61_000, src: demoPhoto(1200, 800, "Pedido listo", 20) }),
      photoMsg("restaurant", "[Imagen] La dirección del cliente", 30, { status: "stored", mime: "image/webp", width: 675, height: 1200, bytes: 48_000, src: demoPhoto(675, 1200, "Calle 66 #10-45", 200) }),
      photoMsg("restaurant", "[Imagen]", 20, { status: "expired", reason: "space", retentionDays: 30 }),
      msg("restaurant", "Domicilio para Cra 66 #10-45, cobrar 52 mil", 16),
      msg("bot", "¡Listo! Ya tengo la dirección y el valor. ¿Cuál es el teléfono del cliente y cómo va a pagar?", 15),
    ],
  ],
  [
    5,
    [
      msg("restaurant", "Ya entregué en San Fernando", 96),
      msg("bot", "¡Gracias, Carlos! Quedas libre para el siguiente viaje.", 95),
    ],
  ],
  [
    6,
    [
      msg("restaurant", "¿A qué hora cierran hoy?", 60 * 27),
      msg("bot", "Atendemos hasta las 23:00 todos los días.", 60 * 26),
    ],
  ],
]);

function summaries(): ConversationSummary[] {
  return conversations
    .map((c) => {
      const thread = threads.get(c.id) ?? [];
      const last = thread[thread.length - 1];
      return { ...c, lastText: last?.text ?? null, lastRole: last?.role ?? null };
    })
    .sort((a, b) => {
      const rank = (c: ConversationSummary) => (needsHelp(c) ? 2 : c.botPaused ? 1 : 0);
      return rank(b) - rank(a) || b.lastMessageAt.localeCompare(a.lastMessageAt);
    });
}

function pushMessage(conversationId: number, role: ChatMessage["role"], text: string) {
  const message: ChatMessage = { id: nextMessageId++, role, text, createdAt: new Date().toISOString() };
  threads.set(conversationId, [...(threads.get(conversationId) ?? []), message]);
  const c = conversations.find((x) => x.id === conversationId);
  if (c) c.lastMessageAt = message.createdAt;
}

// ---------------------------------------------------------------------------
// Tarifas
// ---------------------------------------------------------------------------

let fareRanges: FareRange[] = [
  { upToKm: 1.5, price: 5_000 },
  { upToKm: 3, price: 6_000 },
  { upToKm: 4, price: 7_000 },
  { upToKm: null, price: 7_000, perKm: 1_000 },
];

/** Zonas de ejemplo con su ajuste, para Tarifas. */
const fareZones = [
  { id: 1, name: "Granada", fareAdjustment: 0 },
  { id: 2, name: "San Fernando", fareAdjustment: 0 },
  { id: 3, name: "Ciudad Jardín", fareAdjustment: 1_000 },
  { id: 4, name: "Pance", fareAdjustment: 2_000 },
];

// ---------------------------------------------------------------------------
// Finanzas
// ---------------------------------------------------------------------------

function settlement(params: URLSearchParams): Settlement {
  const rows: DeliveredRow[] = trips
    .filter((t) => t.status === "delivered" && t.deliveredAt)
    .map((t) => ({ courierId: t.courierId, courierName: t.courierName ?? "—", deliveryFee: t.deliveryFee, deliveredAt: new Date(t.deliveredAt!) }));
  const semana = params.get("semana");
  const dia = params.get("dia");
  if (!semana && !dia) return summarize(onDay(rows, bogotaDate(Date.now())));

  const week = weekRange(semana ?? dia!);
  return {
    ...summarize(dia ? onDay(rows, dia) : rows),
    week: { start: week.start, end: week.end },
    days: byDay(rows, week.start),
    day: dia,
  };
}

// ---------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

async function handle(method: string, path: string, body: string | null, params: URLSearchParams): Promise<Response | null> {
  const data = body ? JSON.parse(body) : {};
  let m: RegExpMatchArray | null;

  if (path === "/api/business") {
    if (method === "PUT") business = { paused: !!data.paused, pausedAt: data.paused ? new Date().toISOString() : null };
    return json(business);
  }
  if (path === "/api/trips" && method === "GET") {
    if (params.get("motos") !== "1") return json(trips);
    // El mapa de Viajes: las motos en turno con posición, hacia su primera parada.
    const mapCouriers: MapCourier[] = couriers
      .filter((c) => c.active && c.status !== "offline" && c.lat != null && c.lng != null)
      .map((c) => {
        const open = trips.find((t) => t.courierId === c.id && (t.status === "assigned" || t.status === "en_route"));
        const next = open ? ((open.status === "assigned" ? open.pickupLocation : open.deliveryLocation) ?? null) : null;
        return { id: c.id, name: c.name, status: c.status, lat: c.lat!, lng: c.lng!, locationUpdatedAt: c.locationUpdatedAt, locationMoving: null, next };
      });
    return json({ trips, couriers: mapCouriers });
  }
  if ((m = path.match(/^\/api\/couriers\/(\d+)\/ruta$/))) {
    const c = couriers.find((x) => x.id === Number(m![1]));
    if (!c) return json({ error: "No existe" }, 404);
    const stops: MapRoute["stops"] = trips
      .filter((t) => t.courierId === c.id && (t.status === "assigned" || t.status === "en_route"))
      .flatMap((t) => [
        ...(t.status === "assigned" ? [{ kind: "R" as const, text: `Recoge ${t.code} en ${t.originRestaurantName}`, at: "restaurant" as const, point: t.pickupLocation ?? null }] : []),
        { kind: "C" as const, text: `Entrega ${t.code}`, at: "customer" as const, point: t.deliveryLocation ?? null },
      ]);
    const here = c.lat != null && c.lng != null ? [[c.lat, c.lng] as [number, number]] : [];
    const path = [...here, ...stops.flatMap((s) => (s.point ? [[s.point.lat, s.point.lng] as [number, number]] : []))];
    return json({ photo: c.photo, stops, path: path.length < 2 ? [] : path, source: "linea_recta" } satisfies MapRoute);
  }
  if (path === "/api/dispatch/auto-assign") return json({ assigned: 0 });
  if ((m = path.match(/^\/api\/trips\/(\d+)\/deliver$/))) {
    const t = trips.find((x) => x.id === Number(m![1]));
    if (t && t.status === "en_route") {
      const now = new Date().toISOString();
      t.status = "delivered";
      t.deliveredAt = t.updatedAt = now;
      t.deliveryPlace = data.place === "gate" ? "gate" : "customer";
      t.finishedAt = now;
      const c = couriers.find((x) => x.id === t.courierId);
      if (c) c.status = "available";
    }
    return json({ ok: true });
  }
  if (path.match(/^\/api\/trips\/\d+\/assign$/)) return json({ ok: true });

  if (path === "/api/conversations/needs-help") {
    const ids = summaries().filter(needsHelp).map((c) => c.id);
    return json({ count: ids.length, ids });
  }
  if (path === "/api/conversations") return json(summaries());
  if ((m = path.match(/^\/api\/conversations\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === "GET") {
      const all = threads.get(id) ?? [];
      if (!params.has("limit") && !params.has("before") && !params.has("after")) return json(all);
      return json({ messages: all, hasOlder: false });
    }
    const c = conversations.find((x) => x.id === id);
    if (!c) return json({ error: "No existe" }, 404);
    if (data.action === "pause") Object.assign(c, { botPaused: true, escalationReason: TAKEOVER_REASON, draft: null });
    if (data.action === "resume") {
      if (!data.onlyIfTakeover || c.escalationReason === TAKEOVER_REASON) {
        Object.assign(c, { botPaused: false, escalationReason: null, draft: null });
      }
    }
    if (data.action === "send" && typeof data.text === "string") {
      c.botPaused = true;
      c.escalationReason ??= TAKEOVER_REASON;
      pushMessage(id, "agent", data.text.trim());
    }
    return json({ ok: true });
  }

  if (path === "/api/couriers" && method === "GET") return json(couriers.filter((c) => c.active));
  if (path === "/api/couriers" && method === "POST") {
    const c: Courier = { id: couriers.length + 100, name: data.name, phone: data.phone, photo: null, status: "available", lat: null, lng: null, locationUpdatedAt: null, deliveriesThisShift: 0, lastAssignedAt: null, active: true, createdAt: new Date().toISOString() };
    couriers.unshift(c);
    return json(c, 201);
  }
  if ((m = path.match(/^\/api\/couriers\/(\d+)\/profile$/))) {
    return json(profiles.get(Number(m[1])) ?? { gpsDeviceId: null, gpsConsentAt: null, onboardingCompletedAt: null });
  }
  if ((m = path.match(/^\/api\/couriers\/(\d+)$/))) {
    const c = couriers.find((x) => x.id === Number(m![1]));
    if (c && typeof data.status === "string") c.status = data.status;
    if (c && data.active === false) c.active = false;
    if (c && "photo" in data) c.photo = data.photo;
    if (c && typeof data.name === "string") c.name = data.name;
    if (c && typeof data.phone === "string") c.phone = data.phone;
    return json(c ?? {});
  }

  if (path === "/api/settlement") return json(settlement(params));

  if (path === "/api/fares/ajustes" && method === "GET") return json(fareZones.map((z) => ({ id: z.id, name: z.name, fareAdjustment: z.fareAdjustment })));

  if (path === "/api/fares/ajustes" && method === "PUT") {
    for (const a of data.adjustments as { id: number; fareAdjustment: number }[]) {
      const z = fareZones.find((x) => x.id === a.id);
      if (z) z.fareAdjustment = a.fareAdjustment;
    }
    return json({ ok: true, missing: [] });
  }
  if (path === "/api/fares/reglas") return method === "GET" ? json([]) : json({ error: "En la demostración no se guardan reglas." }, 400);
  if (path === "/api/fares/ranges") {
    if (method === "PUT") fareRanges = data.ranges;
    return json(method === "PUT" ? { ok: true } : fareRanges);
  }

  return null;
}

/** Reemplaza `fetch` en el navegador para las rutas `/api/*`. Se llama una sola vez. */
let installed = false;
export function installDemo() {
  if (!DEMO || installed || typeof window === "undefined") return;
  installed = true;
  const realFetch = window.fetch.bind(window);

  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    if (url.origin === window.location.origin && url.pathname.startsWith("/api/")) {
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const body = typeof init?.body === "string" ? init.body : null;
      const response = await handle(method, url.pathname, body, url.searchParams);
      if (response) return response;
    }
    return realFetch(input, init);
  };

  // A los 20 s, Pizzería Napoli pide una persona: llega la burbuja y suena la alerta.
  setTimeout(() => {
    const c = conversations.find((x) => x.id === 4);
    if (!c || c.botPaused) return;
    pushMessage(4, "restaurant", "Mejor páseme con alguien, el cliente quiere pagar la mitad en efectivo y la mitad por Nequi");
    pushMessage(4, "bot", "Te paso con una persona de la central. Ya te escriben.");
    Object.assign(c, { botPaused: true, escalationReason: "El restaurante dio datos confusos o pidió hablar con una persona.", draft: null });
  }, 20_000);

  // A los 40 s, la entrega de Donde Lucho se atasca (bloqueo crítico): suena el aviso grave, distinto al timbre de los chats.
  setTimeout(() => {
    const t = trips.find((x) => x.status === "en_route" && x.originRestaurantName === "Donde Lucho");
    if (t) Object.assign(t, { blockageKind: "delivery_late", blockageAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    // El portal solo vuelve a pedir los viajes con un aviso en vivo o al volver a la pestaña: se simula ese aviso.
    document.dispatchEvent(new Event("visibilitychange"));
  }, 40_000);

  // Para oír los sonidos sin esperar: `__sonidos.chat()` y `__sonidos.critico()` en la consola del navegador.
  Object.assign(window, { __sonidos: { chat: playChime, critico: playAlarm } });
}
