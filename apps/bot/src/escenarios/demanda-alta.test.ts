import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import type { Interpretation, OrderDraft } from "@dispatch/shared";
import { courierRoutesFor, db, deliverTrip, saveFareRanges, schema, setServiceHours } from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, createRestaurant, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { findPython, startRealEngine } from "@/test-support/bot-env";
import type { IncomingMessage } from "@/services/whatsapp/types";

/**
 * Demanda alta sostenida, de punta a punta: restaurantes que piden por el bot
 * durante horas simuladas (con un pico fuerte en el medio), el engine DE VERDAD
 * despachando, y motos que se mueven: van a recoger en el orden de su ruta,
 * esperan si la comida no está, entregan y quedan libres. Al final revisa que
 * todo lo que hizo el sistema tenga sentido con la información que tenía.
 *
 * A diferencia de las ráfagas de `escenarios.test.ts` (motos quietas, solo la
 * primera asignación), aquí el engine reasigna una y otra vez con la flota en
 * movimiento, que es la demanda alta de verdad. Tarda varios minutos: solo corre
 * con `DEMANDA_ALTA=1`.
 *
 *   TEST_DATABASE_URL=… DEMANDA_ALTA=1 npm run bot:demanda-alta
 *
 * Ajustes: `DEMANDA_SEMILLA` (otra corrida al azar, repetible), `DEMANDA_MOTOS`,
 * `DEMANDA_RESTAURANTES`, `DEMANDA_PICO` (pedidos por hora en el pico), `DEMANDA_ESCALA`
 * (multiplica el ritmo: 0,05 es una prueba rápida de que todo arranca).
 *
 * Perfil de un día de 350 pedidos (`npm run bot:demanda-350`): la curva por hora del
 * sábado 12/12 (179 pedidos) llevada al doble, con los restaurantes pidiendo en la
 * proporción de ese día y, a veces, otro pedido seguido del mismo restaurante. Solo
 * se usaron conteos y tiempos; ningún nombre, teléfono ni dirección real. Por
 * defecto 20 restaurantes y 16 motos (las del sábado); `DEMANDA_MOTOS=30` para ver
 * cuántas hacen falta. Con `DEMANDA_OPENAI_PCT=15` ese porcentaje de los pedidos lo
 * lee OpenAI de verdad (gasta la llave de `.env.local`: ~0,2 centavos de dólar por
 * pedido) con mensajes escritos como los restaurantes; el resto va con la lectura
 * simulada. Cuesta unos 5 dólares como máximo por corrida completa con 100 %.
 */

const python = findPython();
const skip = integrationSkip || (python ? false : "no hay Python 3") || (process.env.DEMANDA_ALTA === "1" ? false : "solo con DEMANDA_ALTA=1");

const SEED = Number(process.env.DEMANDA_SEMILLA ?? 7);
const DIA_350 = process.env.DEMANDA_PERFIL === "dia350";
const MOTOS = Number(process.env.DEMANDA_MOTOS ?? (DIA_350 ? 16 : 10));
const RESTAURANTES = Number(process.env.DEMANDA_RESTAURANTES ?? (DIA_350 ? 20 : 6));
const PICO_POR_HORA = Number(process.env.DEMANDA_PICO ?? 120);
/** Multiplica el ritmo (0,05 para una prueba rápida de que todo arranca). */
const ESCALA = Number(process.env.DEMANDA_ESCALA ?? 1);
/** Cuántos de cada 100 pedidos los lee OpenAI de verdad (0: todos simulados). */
const OPENAI_PCT = Number(process.env.DEMANDA_OPENAI_PCT ?? 0);

/** El ritmo de pedidos por hora, minuto a minuto: arranque, pico y bajada. */
const RITMO: { hasta: number; porHora: number }[] = DIA_350
  ? // Sábado 12/12 por hora (pedidos), al doble: 17 antes de las 18, y de ahí 27, 84, 70, 72, 55 y 25 = 350.
    [
      { hasta: 60, porHora: 17 },
      { hasta: 120, porHora: 27 },
      { hasta: 180, porHora: 84 },
      { hasta: 240, porHora: 70 },
      { hasta: 300, porHora: 72 },
      { hasta: 360, porHora: 55 },
      { hasta: 420, porHora: 25 },
    ]
  : [
      { hasta: 30, porHora: 40 },
      { hasta: 75, porHora: PICO_POR_HORA },
      { hasta: 120, porHora: 50 },
    ];
/** Cuántos pedidos hizo cada restaurante el sábado (solo la proporción; sin nombres). Se reparte entre los restaurantes simulados. */
const PESOS_SABADO = [49, 19, 12, 9, 8, 7, 7, 5, 4, 4, 3, 3, 2, 2, 2, 2, 2, 1, 1, 1];
/** Probabilidad de que, tras un pedido, el mismo restaurante haga otro a los 1–5 minutos (los que repiten el sábado). */
const REPITE_PROB = DIA_350 ? 0.25 : 0;
/** Los mensajes con los que los restaurantes escriben, para la muestra con OpenAI de verdad. */
const MENSAJES = [
  (dir: string, listo: number) => `Domi a ${dir}, listo en ${listo}`,
  (dir: string, listo: number) => `Buenas, domicilio para ${dir}. Cliente Carlos 3001234567. Listo en ${listo} min`,
  (dir: string, listo: number) => `Ayúdame con un domicilio por favor\nDirección: ${dir}\nTeléfono: 3001234567\nListo en ${listo} minutos`,
  (dir: string, listo: number) => `${dir} - 3001234567 - sale en ${listo}`,
];
const LLEGADAS_MIN = RITMO[RITMO.length - 1].hasta;
/** Después de que dejan de llegar pedidos, hasta cuánto se espera a que se entregue todo. */
const CIERRE_MAX_MIN = 120;
/** Velocidad en línea recta. Por defecto, la que supone el engine: 25 km/h por calle,
 *  con calles 1,3 veces más largas que la recta (≈ 0,32 km por minuto). Con
 *  `DEMANDA_VELOCIDAD=0.8` las motos van un 20 % más lentas que eso (tráfico). */
const KM_POR_MIN = (25 / 1.3 / 60) * Number(process.env.DEMANDA_VELOCIDAD ?? 1);
/** A esta distancia ya llegó. */
const LLEGO_KM = 0.06;
/** Lo que la moto se queda en cada parada (parquear, recoger o entregar, cobrar), como en la calle.
 *  Con `DEMANDA_PARADA_MIN=0` no se demora nada, como supone el engine. */
const PARADA_MIN = Number(process.env.DEMANDA_PARADA_MIN ?? 2);

// ---------------------------------------------------------------------------
// Azar repetible
// ---------------------------------------------------------------------------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const between = (a: number, b: number) => a + (b - a) * rand();
const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)];
/** Cuántos llegan en un minuto con `porMinuto` en promedio (Poisson). */
function poisson(porMinuto: number) {
  const limit = Math.exp(-porMinuto);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > limit);
  return k - 1;
}

// ---------------------------------------------------------------------------
// El mapa
// ---------------------------------------------------------------------------

type Point = { lat: number; lng: number };
const BASE: Point = { lat: 3.45, lng: -76.53 };
const km = (north: number, east = 0): Point => ({ lat: BASE.lat + north / 111.195, lng: BASE.lng + east / 111.195 });
const distKm = (a: Point, b: Point) => Math.hypot((a.lat - b.lat) * 111.195, (a.lng - b.lng) * 111.195);
function toward(from: Point, to: Point, stepKm: number): Point {
  const d = distKm(from, to);
  if (d <= stepKm) return to;
  const f = stepKm / d;
  return { lat: from.lat + (to.lat - from.lat) * f, lng: from.lng + (to.lng - from.lng) * f };
}

const addresses = new Map<string, Point>();
let addressSeq = 0;
function address(p: Point) {
  const text = `Calle ${100 + ++addressSeq} # ${addressSeq}-10`;
  addresses.set(text.toLowerCase(), p);
  return text;
}

// ---------------------------------------------------------------------------
// Lo que sale del proceso, simulado (WhatsApp, Google y OpenAI)
// ---------------------------------------------------------------------------

type Sent = { phone: string; text: string; buttons: { id: string; title: string }[] };
const outbox: Sent[] = [];
const modelQueue: Interpretation[] = [];
/** Mientras es verdadero, el siguiente mensaje lo lee OpenAI de verdad en vez de la cola simulada. */
let readForReal = false;
let realCalls = 0;
let sentSeq = 0;

type Order = typeof import("@/bot/order");
type Tick = typeof import("@/app/api/internal/tick/route");
let order: Order;
let tick: Tick;
let engine: Awaited<ReturnType<typeof startRealEngine>>;
const SECRET = "secreto-de-la-demanda-alta";

before(async () => {
  if (skip) return;
  delete process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.OSRM_URL;
  if (OPENAI_PCT === 0) delete process.env.OPENAI_API_KEY;
  else if (!process.env.OPENAI_API_KEY) throw new Error("DEMANDA_OPENAI_PCT necesita OPENAI_API_KEY (en .env.local)");

  const whatsapp = await import("@/services/whatsapp/client");
  const record = (phone: string, text: string, buttons: { id: string; title: string }[] = []) => {
    outbox.push({ phone, text, buttons });
    return { ok: true as const, messageId: `wamid.alta.${++sentSeq}` };
  };
  mock.module("@/services/whatsapp/client", {
    namedExports: {
      ...whatsapp,
      sendText: async (phone: string, text: string) => record(phone, text),
      sendButtons: async (phone: string, text: string, buttons: { id: string; title: string }[]) => record(phone, text, buttons),
      sendList: async (phone: string, text: string) => record(phone, text),
      sendRequestContact: async (phone: string, text: string) => record(phone, text),
      sendVideo: async (phone: string, _video: unknown, caption?: string) => record(phone, caption ?? ""),
      markRead: async () => {},
      markReadAndTyping: async () => {},
    },
  });
  const geocode = await import("@/services/google/geocode");
  mock.module("@/services/google/geocode", {
    namedExports: {
      ...geocode,
      geocodeAddress: async (text: string) => {
        const key = [...addresses.keys()].find((a) => text.toLowerCase().includes(a));
        return { kind: "found", location: key ? addresses.get(key)! : km(-1), neighborhood: "Barrio de prueba" };
      },
    },
  });
  const extract = await import("@/services/openai/extract");
  mock.module("@/services/openai/extract", {
    namedExports: {
      ...extract,
      interpretMessage: async (text: string, draft: OrderDraft) => {
        if (readForReal) {
          realCalls++;
          return extract.interpretMessage(text, draft);
        }
        const next = modelQueue.shift();
        if (!next) throw new Error(`Sin interpretación preparada para «${text}»`);
        return next;
      },
    },
  });
  const match = await import("@/services/openai/restaurant-match");
  mock.module("@/services/openai/restaurant-match", { namedExports: { ...match, scoreRestaurantName: async () => null } });

  engine = await startRealEngine();
  order = await import("@/bot/order");
  tick = await import("@/app/api/internal/tick/route");
});

after(async () => {
  if (skip) return;
  await engine?.stop?.();
  await closeTestDatabase();
});

const understood = (direccion: string, listoEnMinutos: number): Interpretation =>
  ({
    fields: {
      origenRestaurante: null,
      nombreRestaurante: null,
      entregas: [
        {
          direccionEntrega: direccion,
          telefonoCliente: "3001234567",
          nombreCliente: "Cliente de prueba",
          valorACobrar: null,
          metodoPago: null,
          listoEnMinutos,
          notas: null,
          detalleDireccion: null,
          esConjunto: false,
          barrio: null,
          dudas: null,
        },
      ],
    },
    query: null,
    intent: "pedir",
    confirms: false,
    confused: false,
    failed: false,
    claim: null,
    errand: null,
    cancel: null,
  }) as unknown as Interpretation;

// ---------------------------------------------------------------------------
// La simulación
// ---------------------------------------------------------------------------

describe("demanda alta sostenida con el engine de verdad y motos en movimiento (Postgres)", { skip }, () => {
  it(`${RESTAURANTES} restaurantes, ${MOTOS} motos, pico de ${DIA_350 ? 84 : PICO_POR_HORA} pedidos por hora${DIA_350 ? " (día de 350)" : ""}: todo lo que hace tiene sentido`, { timeout: 60 * 60_000 }, async () => {
    await resetDatabase();
    process.env.ENGINE_URL = engine.url;
    process.env.INTERNAL_SECRET = SECRET;
    await setServiceHours({ opensAt: "00:00", defaultDeadline: "23:59" });
    // Base desechable (`test-db` exige que se llame «test»): nunca la tabla del cliente.
    await saveFareRanges([
      { upToKm: 3, price: 5_000 },
      { upToKm: 8, price: 8_000 },
      { upToKm: null, price: 12_000 },
    ]);

    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-12T16:00:00Z") });
    try {
      await simulate();
    } finally {
      mock.timers.reset();
    }
  });
});

type Anomaly = { minuto: number; tipo: string; detalle: string };

async function simulate() {
  const started = Date.now();
  const minuteOf = (d: Date | null | undefined) => (d ? Math.round((d.getTime() - started) / 60_000) : null);

  // Restaurantes repartidos en unos 6 km, motos repartidas en la misma zona.
  const restaurants: Awaited<ReturnType<typeof createRestaurant>>[] = [];
  for (let i = 0; i < RESTAURANTES; i++) {
    const at = km(between(-3, 3), between(-3, 3));
    restaurants.push(await createRestaurant({ name: `Restaurante ${i + 1}`, phone: `5730091${String(i).padStart(5, "0")}`, knownPickupAddress: `Local ${i + 1}`, knownPickupLocation: at }));
  }
  const couriers: Awaited<ReturnType<typeof createCourier>>[] = [];
  for (let i = 0; i < MOTOS; i++) {
    const at = km(between(-3, 3), between(-3, 3));
    couriers.push(await createCourier({ name: `Moto ${i + 1}`, phone: `5730092${String(i).padStart(5, "0")}`, status: "available", lat: at.lat, lng: at.lng, locationUpdatedAt: new Date(), locationMoving: true }));
  }
  const position = new Map(couriers.map((c) => [c.id, { lat: c.lat!, lng: c.lng! }]));
  /** Cuándo llegó cada moto a la parada en la que está («moto:tipo:pedido»). */
  const arrivedAt = new Map<string, number>();

  const anomalies: Anomaly[] = [];
  let pedidos = 0;
  let rechazados = 0;
  let maxPendientes = 0;
  let maxCarga = 0;
  let inbound = 0;
  const ticks: number[] = [];
  /** Minutos en cada nivel de demanda, como lo dejó el tick. */
  const minutesAt = new Map<string, number>();
  /** Cuándo se confirmó cada pedido, en el reloj simulado (la base anota `created_at` con el reloj real). */
  const placedAt = new Map<number, number>();

  /** Un pedido por el bot, como lo haría el restaurante: pide, ve el tiempo y confirma. */
  async function placeOrder(r: (typeof restaurants)[number]) {
    const from = r.knownPickupLocation!;
    // Entregas entre 0,8 y 5 km del restaurante, en cualquier dirección.
    const angle = between(0, Math.PI * 2);
    const dist = between(0.8, 5);
    const to = { lat: from.lat + (Math.sin(angle) * dist) / 111.195, lng: from.lng + (Math.cos(angle) * dist) / 111.195 };
    const listo = pick([0, 0, 5, 10, 10, 15, 20, 25]);
    const direccion = address(to);
    const { upsertConversationOnInbound } = await import("@/db/queries/conversation");
    const head = () => ({ waMessageId: `wamid.in.alta.${++inbound}`, phone: r.phone!, profileName: r.name, timestamp: new Date(), replyTo: null });
    const deliver = async (message: IncomingMessage) => {
      const conversation = await upsertConversationOnInbound(r.phone!, r.name);
      await order.handleRestaurant({ conversation, message, restaurant: r });
    };
    const real = OPENAI_PCT > 0 && rand() * 100 < OPENAI_PCT;
    if (!real) modelQueue.push(understood(direccion, listo));
    const since = outbox.length;
    readForReal = real;
    try {
      await deliver({ ...head(), kind: "text", text: real ? pick(MENSAJES)(direccion, listo) : `Domi a ${direccion}, listo en ${listo}` } as IncomingMessage);
    } finally {
      readForReal = false;
    }
    const reply = outbox.slice(since).filter((m) => m.phone === r.phone).at(-1);
    pedidos++;
    if (!reply?.buttons.length) {
      if (/mucha demanda/.test(reply?.text ?? "")) rechazados++;
      else anomalies.push({ minuto: minuteOf(new Date())!, tipo: real ? "lectura real inesperada" : "respuesta inesperada", detalle: `${r.name}: «${reply?.text?.slice(0, 120) ?? "(nada)"}»` });
      return;
    }
    await deliver({ ...head(), kind: "button", buttonId: order.CONFIRM_BUTTON_ID, title: "Confirmar servicio" } as IncomingMessage);
    const [created] = await db.select({ id: schema.trips.id }).from(schema.trips).where(eq(schema.trips.restaurantId, r.id)).orderBy(desc(schema.trips.id)).limit(1);
    if (created && !placedAt.has(created.id)) placedAt.set(created.id, Date.now());
  }

  async function runTick() {
    await db.update(schema.couriers).set({ locationUpdatedAt: new Date() });
    const t0 = performance.now();
    const res = await tick.POST(new Request("http://bot.test/api/internal/tick", { method: "POST", headers: { "x-internal-secret": SECRET } }));
    ticks.push(performance.now() - t0);
    assert.equal(res.status, 200);
  }

  /** Cada moto avanza hacia su primera parada; al llegar, recoge (si ya está lista) o entrega. */
  async function moveCouriers() {
    const now = new Date();
    // «Voy en camino» un minuto después de recibir el pedido, como lo hacen.
    await db.update(schema.assignments).set({ readAt: now, seenAt: now }).where(and(isNull(schema.assignments.seenAt), isNull(schema.assignments.deliveredAt)));
    const routes = await courierRoutesFor(couriers.map((c) => c.id));
    for (const c of couriers) {
      const stop = routes.get(c.id)?.find((s) => s.point);
      const here = position.get(c.id)!;
      if (!stop?.point) {
        // Libre: vuelve despacio hacia el restaurante más cercano, como hacen en la calle
        // (si no, una moto que entrega lejos se queda fuera del radio del engine para siempre).
        const near = restaurants.map((r) => r.knownPickupLocation!).sort((a, b) => distKm(here, a) - distKm(here, b))[0];
        if (near && distKm(here, near) > 0.3) {
          const next = toward(here, near, KM_POR_MIN / 2);
          position.set(c.id, next);
          await db.update(schema.couriers).set({ lat: next.lat, lng: next.lng, locationUpdatedAt: now, locationMoving: true }).where(eq(schema.couriers.id, c.id));
        }
        continue;
      }
      const next = toward(here, stop.point, KM_POR_MIN);
      position.set(c.id, next);
      await db.update(schema.couriers).set({ lat: next.lat, lng: next.lng, locationUpdatedAt: now, locationMoving: true }).where(eq(schema.couriers.id, c.id));
      if (distKm(next, stop.point) > LLEGO_KM) continue;
      const [trip] = await db.select().from(schema.trips).where(eq(schema.trips.id, stop.pedido));
      if (!trip) continue;
      const key = `${c.id}:${stop.tipo}:${stop.pedido}`;
      if (!arrivedAt.has(key)) arrivedAt.set(key, now.getTime());
      if (stop.tipo === "R") await db.update(schema.assignments).set({ atPickupAt: now }).where(and(eq(schema.assignments.tripId, trip.id), isNull(schema.assignments.atPickupAt)));
      // Se queda en la parada lo que tarda parquear, recoger o entregar y cobrar.
      if (now.getTime() - arrivedAt.get(key)! < PARADA_MIN * 60_000) continue;
      if (stop.tipo === "R") {
        if (trip.readyAt && trip.readyAt.getTime() <= now.getTime()) {
          await db.update(schema.assignments).set({ pickedUpAt: now }).where(and(eq(schema.assignments.tripId, trip.id), isNull(schema.assignments.pickedUpAt)));
        }
      } else if (stop.tipo === "C") {
        await deliverTrip(trip.id, { place: "customer" });
      }
    }
  }

  /** Lo que se revisa cada minuto: cupo, motos libres con pedidos esperando. */
  async function watch(minute: number) {
    const open = await db
      .select({ tripId: schema.assignments.tripId, courierId: schema.assignments.courierId })
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(isNull(schema.assignments.deliveredAt), inArray(schema.trips.status, ["assigned", "en_route"])));
    const load = new Map<number, number>();
    for (const a of open) if (a.courierId) load.set(a.courierId, (load.get(a.courierId) ?? 0) + 1);
    for (const [id, n] of load) {
      maxCarga = Math.max(maxCarga, n);
      if (n > 5) anomalies.push({ minuto: minute, tipo: "cupo pasado", detalle: `moto ${id} lleva ${n}` });
    }
    const pending = await db.select().from(schema.trips).where(eq(schema.trips.status, "pending"));
    maxPendientes = Math.max(maxPendientes, pending.length);
    const free = couriers.filter((c) => !load.has(c.id));
    const evaluations = await db.select().from(schema.engineEvaluations);
    for (const t of pending) {
      // Una moto libre y un pedido cuya hora de despachar ya pasó hace más de 3 minutos: no tiene sentido esperar.
      const e = evaluations.find((x) => x.tripId === t.id);
      const due = e?.dispatchAt ?? t.readyAt;
      if (free.length && due && Date.now() - due.getTime() > 3 * 60_000) {
        anomalies.push({ minuto: minute, tipo: "moto libre y pedido esperando", detalle: `${t.code} debía salir hace ${Math.round((Date.now() - due.getTime()) / 60_000)} min con ${free.length} motos libres (motivo: ${e?.reason ?? "sin evaluar"})` });
      }
    }
  }

  let repeats: { minuto: number; r: (typeof restaurants)[number] }[] = [];
  /** Un restaurante al azar, en la proporción de pedidos que hizo cada uno el sábado. */
  const pickWeighted = (list: typeof restaurants) => {
    const weights = list.map((_, i) => PESOS_SABADO[i % PESOS_SABADO.length]);
    let x = rand() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) if ((x -= weights[i]) < 0) return list[i];
    return list[list.length - 1];
  };

  // Llegan pedidos durante LLEGADAS_MIN minutos; después solo se termina lo que hay.
  let minute = 0;
  for (; minute < LLEGADAS_MIN + CIERRE_MAX_MIN; minute++) {
    // Las motos reportan GPS cada pocos segundos: al cotizar, su posición está al día.
    await db.update(schema.couriers).set({ locationUpdatedAt: new Date() });
    if (minute < LLEGADAS_MIN) {
      const porHora = RITMO.find((r) => minute < r.hasta)!.porHora * ESCALA;
      const toPlace: (typeof restaurants)[number][] = [...repeats.filter((x) => x.minuto <= minute).map((x) => x.r)];
      repeats = repeats.filter((x) => x.minuto > minute);
      for (let n = poisson((porHora * (1 - REPITE_PROB)) / 60); n > 0; n--) toPlace.push(DIA_350 ? pickWeighted(restaurants) : pick(restaurants));
      for (const r of toPlace) {
        await placeOrder(r);
        if (rand() < REPITE_PROB) repeats.push({ minuto: minute + Math.ceil(between(1, 5)), r });
      }
    }
    await runTick();
    const [state] = await db.select({ level: schema.demandState.level }).from(schema.demandState);
    if (minute < LLEGADAS_MIN) minutesAt.set(state?.level ?? "—", (minutesAt.get(state?.level ?? "—") ?? 0) + 1);
    await moveCouriers();
    await watch(minute);
    mock.timers.tick(60_000);
    if (minute >= LLEGADAS_MIN) {
      const left = await db.select({ id: schema.trips.id }).from(schema.trips).where(inArray(schema.trips.status, ["pending", "assigned", "en_route"]));
      if (!left.length) break;
    }
  }

  // ---------------------------------------------------------------------------
  // Lo que pasó, y si tiene sentido
  // ---------------------------------------------------------------------------
  const trips = await db.select().from(schema.trips);
  const assignments = await db.select().from(schema.assignments);
  const evaluations = await db.select().from(schema.engineEvaluations);
  const byTrip = new Map(assignments.map((a) => [a.tripId, a]));

  const stuck = trips.filter((t) => t.status !== "delivered" && t.status !== "cancelled");
  const finalRoutes = await courierRoutesFor(couriers.map((c) => c.id));
  for (const t of stuck) {
    const a = byTrip.get(t.id);
    const route = a?.courierId ? (finalRoutes.get(a.courierId) ?? []) : [];
    const here = a?.courierId ? position.get(a.courierId) : undefined;
    const stops = route.map((s) => `${s.tipo}${s.pedido}${s.point && here ? `@${distKm(here, s.point).toFixed(2)}km` : s.point ? "" : "(sin punto)"}`).join(" ");
    anomalies.push({
      minuto: minute,
      tipo: "sin terminar",
      detalle: `${t.code} (#${t.id}) quedó ${t.status}, moto ${a?.courierId ?? "—"}, recogido ${a?.pickedUpAt ? "sí" : "no"}, lista ${minuteOf(t.readyAt)}, ruta: ${stops || "vacía"}`,
    });
  }

  // Llegada al restaurante contra lo prometido; espera por la comida; tiempo en la maleta.
  const late: number[] = [];
  const early: number[] = [];
  const bag: number[] = [];
  const total: number[] = [];
  const toPickup: number[] = [];
  for (const t of trips) {
    const a = byTrip.get(t.id);
    if (!a?.atPickupAt) continue;
    if (t.promisedPickupAt) late.push((a.atPickupAt.getTime() - t.promisedPickupAt.getTime()) / 60_000);
    if (t.readyAt) early.push((t.readyAt.getTime() - a.atPickupAt.getTime()) / 60_000);
    toPickup.push((a.atPickupAt.getTime() - (placedAt.get(t.id) ?? a.assignedAt.getTime())) / 60_000);
    if (a.pickedUpAt && a.deliveredAt) bag.push((a.deliveredAt.getTime() - a.pickedUpAt.getTime()) / 60_000);
    if (a.deliveredAt) total.push((a.deliveredAt.getTime() - (placedAt.get(t.id) ?? a.assignedAt.getTime())) / 60_000);
    if (t.promisedPickupMin != null && t.promisedPickupMin > 40) anomalies.push({ minuto: minuteOf(new Date(placedAt.get(t.id) ?? started))!, tipo: "promesa de más de 40", detalle: `${t.code}: ${t.promisedPickupMin} min` });
  }
  for (const t of trips) {
    const a = byTrip.get(t.id);
    if (a?.pickedUpAt && a.deliveredAt) {
      const minutes = (a.deliveredAt.getTime() - a.pickedUpAt.getTime()) / 60_000;
      if (minutes > 45) {
        // Qué más llevaba la moto mientras tanto: en qué orden recogió y entregó.
        const mates = assignments
          .filter((x) => x.courierId === a.courierId && x.pickedUpAt && x.deliveredAt && x.pickedUpAt <= a.deliveredAt! && x.deliveredAt >= a.pickedUpAt!)
          .sort((x, y) => x.pickedUpAt!.getTime() - y.pickedUpAt!.getTime())
          .map((x) => `${trips.find((tt) => tt.id === x.tripId)?.code} R${minuteOf(x.pickedUpAt)}→C${minuteOf(x.deliveredAt)}`);
        anomalies.push({
          minuto: minuteOf(a.pickedUpAt)!,
          tipo: "mucho tiempo en la maleta",
          detalle: `${t.code}: ${minutes.toFixed(0)} min con el pedido recogido${process.env.DEMANDA_DETALLE === "1" ? ` · moto ${a.courierId}: ${mates.join(", ")}` : ""}`,
        });
      }
    }
    if (a?.atPickupAt && t.promisedPickupAt) {
      const over = (a.atPickupAt.getTime() - t.promisedPickupAt.getTime()) / 60_000;
      if (over > 15) {
        // ¿El engine ya asignó tarde, o el plan se corrió después (más pedidos a esa moto)?
        const e = evaluations.find((x) => x.tripId === t.id && x.status === "decided");
        const response = e?.response as { ganador?: string | null; motos?: { id: string; t_a_min?: number }[] } | null;
        const planned = response?.motos?.find((m) => m.id === response.ganador)?.t_a_min;
        const plannedAt = e?.decidedAt && planned != null ? e.decidedAt.getTime() + planned * 60_000 : null;
        const why =
          plannedAt === null
            ? "sin evaluación del engine"
            : `asignado en el min ${minuteOf(e!.decidedAt)} a la moto ${response!.ganador}, que según el engine llegaba en el min ${minuteOf(new Date(plannedAt))} (${((plannedAt - t.promisedPickupAt.getTime()) / 60_000).toFixed(0)} min contra lo prometido); llegó en el min ${minuteOf(a.atPickupAt)}`;
        anomalies.push({
          minuto: minuteOf(t.promisedPickupAt)!,
          tipo: "promesa muy incumplida",
          detalle: `${t.code}: llegó ${over.toFixed(0)} min después de lo prometido (${t.promisedPickupMin} min, pedido en el min ${minuteOf(new Date(placedAt.get(t.id) ?? started))})${process.env.DEMANDA_DETALLE === "1" ? ` · ${why}` : ""}`,
        });
      }
    }
  }

  // ¿Eligió una moto mucho peor que otra que tenía a mano? (según lo que el mismo engine calculó)
  for (const e of evaluations) {
    const response = e.response as { ganador?: string | null; motos?: { id: string; t_a_min?: number; g_min?: number; elegible?: boolean }[] } | null;
    if (e.status !== "decided" || !response?.ganador || !response.motos?.length) continue;
    const winner = response.motos.find((m) => m.id === response.ganador);
    // Lo que importa es llegar cuando la comida está lista (`g_min`: minutos después de
    // la hora de listo; negativo es llegar antes y esperar). Llegar antes no gana nada:
    // solo cuenta lo que llega tarde a la comida.
    const tardeAComida = (m: { g_min?: number }) => Math.max(0, m.g_min ?? 0);
    const alternatives = response.motos.filter((m) => m.t_a_min != null && m.elegible !== false);
    if (winner?.t_a_min == null || !alternatives.length) continue;
    const best = Math.min(...alternatives.map((m) => m.t_a_min!));
    const bestLateness = Math.min(...alternatives.map(tardeAComida));
    if (tardeAComida(winner) - bestLateness > 10) {
      const t = trips.find((x) => x.id === e.tripId);
      const why = (response as { explicacion?: unknown }).explicacion;
      const motos = (response.motos as Record<string, unknown>[])
        .filter((m) => m.elegible)
        .map((m) => `${m.id}: llega ${Number(m.t_a_min).toFixed(1)}, ${JSON.stringify(Object.fromEntries(Object.entries(m).filter(([k]) => !["id", "t_a_min", "elegible", "motivo", "motivo_texto", "plan", "secuencia"].includes(k))))}`)
        .join("\n        ");
      anomalies.push({
        minuto: minuteOf(e.decidedAt)!,
        tipo: "eligió una moto que llega tarde a la comida",
        detalle: `${t?.code}: la elegida (${response.ganador}) llega ${tardeAComida(winner).toFixed(1)} min después de que la comida está lista (en ${winner.t_a_min.toFixed(1)}) y otra llegaba a tiempo (en ${best.toFixed(1)})${process.env.DEMANDA_DETALLE === "1" ? `\n        porqué: ${JSON.stringify(why)}\n        ${motos}` : ""}`,
      });
    }
  }

  // ¿Ganó una moto que ya llevaba pedidos teniendo una libre que también podía?
  type Ranked = { id: string; elegible?: boolean; desvio_min?: number | null };
  const decisions = new Map<string, { total: number; busy: number; busyWithFree: number }>();
  for (const e of evaluations) {
    const response = e.response as { ganador?: string | null; motos?: Ranked[] } | null;
    if (e.status !== "decided" || !response?.ganador || !response.motos) continue;
    const level = (e.demand as { level?: string } | null)?.level ?? "—";
    const d = decisions.get(level) ?? { total: 0, busy: 0, busyWithFree: 0 };
    const winner = response.motos.find((m) => m.id === response.ganador);
    const busy = winner?.desvio_min != null;
    d.total++;
    if (busy) d.busy++;
    if (busy && response.motos.some((m) => m.elegible && m.desvio_min == null)) d.busyWithFree++;
    decisions.set(level, d);
  }
  const allDecisions = [...decisions.values()].reduce((a, d) => ({ total: a.total + d.total, busy: a.busy + d.busy, busyWithFree: a.busyWithFree + d.busyWithFree }), { total: 0, busy: 0, busyWithFree: 0 });

  const deliveredBy = new Map<number, number>();
  for (const a of assignments) if (a.deliveredAt && a.courierId) deliveredBy.set(a.courierId, (deliveredBy.get(a.courierId) ?? 0) + 1);
  const stats = (xs: number[]) => {
    if (!xs.length) return "—";
    const s = [...xs].sort((a, b) => a - b);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    return `mediana ${q(0.5).toFixed(1)} · p90 ${q(0.9).toFixed(1)} · máx ${s[s.length - 1].toFixed(1)}`;
  };
  const byType = new Map<string, Anomaly[]>();
  for (const a of anomalies) byType.set(a.tipo, [...(byType.get(a.tipo) ?? []), a]);

  console.log(
    [
      "",
      `=== Demanda alta${DIA_350 ? " (día de 350)" : ""}: ${RESTAURANTES} restaurantes, ${MOTOS} motos, pico de ${DIA_350 ? 84 : PICO_POR_HORA}/h, velocidad ×${process.env.DEMANDA_VELOCIDAD ?? 1}, semilla ${SEED} ===`,
      `Paradas de ${PARADA_MIN} min · reloj desde las 11:00`,
      `Pedidos pedidos ${pedidos} · no recibidos por demanda ${rechazados} · creados ${trips.length} · entregados ${trips.filter((t) => t.status === "delivered").length} · sin terminar ${stuck.length}`,
      ...(OPENAI_PCT ? [`Lecturas con OpenAI de verdad: ${realCalls} (${OPENAI_PCT} % de los pedidos); costo aproximado ${(realCalls * 0.002).toFixed(2)} dólares`] : []),
      `Minutos simulados ${minute} · pendientes a la vez (máx) ${maxPendientes} · pedidos a la vez por moto (máx) ${maxCarga}`,
      `Del pedido a la moto en el restaurante (min): ${stats(toPickup)}`,
      `Llegada al restaurante contra lo prometido (min, + es tarde): ${stats(late)} · tarde > 5 min: ${late.filter((x) => x > 5).length} de ${late.length}`,
      `La moto llegó antes de que la comida estuviera (min de espera): ${stats(early.filter((x) => x > 0))}`,
      `Tiempo en la maleta (min): ${stats(bag)}`,
      `Del pedido a la entrega (min): ${stats(total)}`,
      `Entregas por moto: ${couriers.map((c) => `${c.name.replace("Moto ", "M")}:${deliveredBy.get(c.id) ?? 0}`).join(" ")}`,
      `Vuelta del tick (ms): ${stats(ticks)}`,
      `Minutos en cada nivel de demanda: ${[...minutesAt].map(([l, n]) => `${l} ${n}`).join(" · ")}`,
      `Ganó una moto ocupada teniendo una libre: ${allDecisions.busyWithFree} de ${allDecisions.total} (${allDecisions.total ? Math.round((100 * allDecisions.busyWithFree) / allDecisions.total) : 0} %) · ocupada en total ${allDecisions.busy}`,
      ...[...decisions].map(([l, d]) => `    en ${l}: ${d.busyWithFree} de ${d.total} con libre · ocupada ${d.busy}`),
      `Cosas raras: ${anomalies.length ? "" : "ninguna"}`,
      ...[...byType].map(([tipo, list]) => `  · ${tipo}: ${list.length}\n${list.slice(0, 5).map((a) => `      min ${a.minuto}: ${a.detalle}`).join("\n")}`),
    ].join("\n"),
  );

  // Lo que nunca debe pasar, ni en el peor caso.
  assert.equal(byType.get("cupo pasado")?.length ?? 0, 0, "ninguna moto con más de 5 pedidos a la vez");
  assert.equal(byType.get("promesa de más de 40")?.length ?? 0, 0, "nunca se promete más de 40 minutos");
  assert.equal(byType.get("respuesta inesperada")?.length ?? 0, 0, "cada pedido se cotiza o se rechaza con aviso");
  assert.equal(stuck.length, 0, "todo pedido recibido se entrega");
  assert.equal(new Set(assignments.map((a) => a.tripId)).size, assignments.length, "ningún pedido con dos motos");
}
