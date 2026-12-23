import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";

import { eq } from "drizzle-orm";

import type { Interpretation, OrderDraft } from "@dispatch/shared";
import { assignTripTo, db, saveFareRanges, schema, setServiceHours } from "@dispatch/shared/db";
import { closeTestDatabase, createCourier, createRestaurant, createTrip, integrationSkip, resetDatabase } from "@dispatch/shared/db/test-db";

import { findPython, startRealEngine } from "@/test-support/bot-env";
import type { IncomingMessage } from "@/services/whatsapp/types";

/**
 * Escenarios de punta a punta (#169): el restaurante escribe, ve el tiempo,
 * confirma, y el engine DE VERDAD (el proceso Python de `apps/engine`) despacha,
 * contra una base desechable. Reemplaza pedir a mano por WhatsApp en staging
 * para todo lo de tiempos, asignación y demanda alta (#159–#163).
 *
 * WhatsApp y Google van simulados. OpenAI también, salvo con `ESCENARIOS_OPENAI=1`:
 * ahí el bot interpreta los mensajes con el modelo de verdad (gasta la llave de
 * `.env.local`, y el resultado puede variar un poco de una corrida a otra).
 *
 *   TEST_DATABASE_URL=… npm run bot:escenarios
 *   TEST_DATABASE_URL=… ESCENARIOS_OPENAI=1 npm run bot:escenarios
 *
 * Al final imprime el reporte: cada escenario con lo que contestó el bot, y el
 * resumen de la ráfaga de demanda alta. Sin `TEST_DATABASE_URL` o sin Python se
 * salta; en CI corre con las pruebas de integración (`REQUIRE_REAL_ENGINE=1`).
 */

const python = findPython();
if (!python && process.env.REQUIRE_REAL_ENGINE === "1") throw new Error("REQUIRE_REAL_ENGINE=1 pero no hay Python 3 para levantar el engine real");
const skip = integrationSkip || (python ? false : "no hay Python 3");
const withOpenAI = process.env.ESCENARIOS_OPENAI === "1";

// ---------------------------------------------------------------------------
// El mapa: puntos inventados alrededor de una base, en km al norte y al este
// ---------------------------------------------------------------------------

type Point = { lat: number; lng: number };
const BASE: Point = { lat: 3.45, lng: -76.53 };
const km = (north: number, east = 0): Point => ({ lat: BASE.lat + north / 111.195, lng: BASE.lng + east / 111.195 });

/** Lo que el mapa simulado contesta para cada dirección (por la parte que la distingue). */
const addresses = new Map<string, Point>();
let addressSeq = 0;
/** Una dirección inventada que el mapa simulado ubica en `p`. */
function address(p: Point) {
  const text = `Calle ${100 + ++addressSeq} # ${addressSeq}-10`;
  addresses.set(text.toLowerCase(), p);
  return text;
}

// ---------------------------------------------------------------------------
// Lo que sale del proceso, simulado
// ---------------------------------------------------------------------------

type Sent = { phone: string; text: string; buttons: { id: string; title: string }[] };
const outbox: Sent[] = [];
const modelQueue: Interpretation[] = [];
let sentSeq = 0;

type Order = typeof import("@/bot/order");
type Tick = typeof import("@/app/api/internal/tick/route");
let order: Order;
let tick: Tick;
let engine: Awaited<ReturnType<typeof startRealEngine>>;
const SECRET = "secreto-de-los-escenarios";
const saved: Record<string, string | undefined> = {};

before(async () => {
  if (skip) return;
  for (const key of ["ENGINE_URL", "INTERNAL_SECRET", "GOOGLE_MAPS_API_KEY", "OSRM_URL", "OPENAI_API_KEY"]) saved[key] = process.env[key];
  delete process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.OSRM_URL;
  if (!withOpenAI) delete process.env.OPENAI_API_KEY;
  else if (!process.env.OPENAI_API_KEY) throw new Error("ESCENARIOS_OPENAI=1 necesita OPENAI_API_KEY (en .env.local)");

  const whatsapp = await import("@/services/whatsapp/client");
  const record = (phone: string, text: string, buttons: { id: string; title: string }[] = []) => {
    outbox.push({ phone, text, buttons });
    return { ok: true as const, messageId: `wamid.esc.${++sentSeq}` };
  };
  mock.module("@/services/whatsapp/client", {
    namedExports: {
      ...whatsapp,
      sendText: async (phone: string, text: string) => record(phone, text),
      sendButtons: async (phone: string, text: string, buttons: { id: string; title: string }[]) => record(phone, text, buttons),
      sendList: async (phone: string, text: string) => record(phone, text),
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
  if (!withOpenAI) {
    const extract = await import("@/services/openai/extract");
    mock.module("@/services/openai/extract", {
      namedExports: {
        ...extract,
        interpretMessage: async (text: string, _draft: OrderDraft) => {
          const next = modelQueue.shift();
          if (!next) throw new Error(`Sin interpretación preparada para «${text}»`);
          return next;
        },
      },
    });
    const match = await import("@/services/openai/restaurant-match");
    mock.module("@/services/openai/restaurant-match", { namedExports: { ...match, scoreRestaurantName: async () => null } });
  }

  engine = await startRealEngine();
  order = await import("@/bot/order");
  tick = await import("@/app/api/internal/tick/route");
});

beforeEach(async () => {
  if (skip) return;
  await resetDatabase();
  outbox.length = 0;
  modelQueue.length = 0;
  addresses.clear();
  process.env.ENGINE_URL = engine.url;
  process.env.INTERNAL_SECRET = SECRET;
  // Abierto todo el día: los escenarios corren a cualquier hora.
  await setServiceHours({ opensAt: "00:00", defaultDeadline: "23:59" });
  // Base desechable (`test-db` exige que se llame «test»): nunca la tabla del cliente.
  await saveFareRanges([
    { upToKm: 3, price: 5_000 },
    { upToKm: 8, price: 8_000 },
    { upToKm: null, price: 12_000 },
  ]);
});

// ---------------------------------------------------------------------------
// El mundo de cada escenario
// ---------------------------------------------------------------------------

let phoneSeq = 0;
const newPhone = () => `57300900${String(++phoneSeq).padStart(4, "0")}`;

async function restaurant(name: string, at: Point) {
  return createRestaurant({ name, phone: newPhone(), knownPickupAddress: `${name}, local 1`, knownPickupLocation: at });
}

/** Una moto conectada, con GPS recién reportado. */
async function moto(name: string, at: Point) {
  return createCourier({ name, phone: newPhone(), status: "available", lat: at.lat, lng: at.lng, locationUpdatedAt: new Date(), locationMoving: true });
}

/** Las motos reportan GPS cada pocos segundos: sin esto, a los 30 s el engine las daría por perdidas. */
const keepAlive = () => db.update(schema.couriers).set({ locationUpdatedAt: new Date() });

/** Un pedido que la moto ya lleva: asignado y, con `pickedUp`, ya recogido. */
async function carrying(courier: { id: number }, from: { id: number; name: string; knownPickupLocation: Point | null }, to: Point, { pickedUp = true, readyInMin = 0 } = {}) {
  const trip = await createTrip({
    restaurantId: from.id,
    originRestaurantName: from.name,
    pickupLocation: from.knownPickupLocation,
    deliveryAddress: address(to),
    deliveryLocation: to,
    readyAt: new Date(Date.now() + readyInMin * 60_000),
    deliveryFee: 5_000,
  });
  if (!(await assignTripTo(trip.id, courier.id))) throw new Error("no se pudo asignar el pedido que ya lleva");
  if (pickedUp) await db.update(schema.assignments).set({ readAt: new Date(), pickedUpAt: new Date() }).where(eq(schema.assignments.tripId, trip.id));
  return trip;
}

const runTick = async () => {
  await keepAlive();
  const res = await tick.POST(new Request("http://bot.test/api/internal/tick", { method: "POST", headers: { "x-internal-secret": SECRET } }));
  assert.equal(res.status, 200);
};

/** Lo que diría el modelo de un pedido completo. */
const understood = (direccion: string, listoEnMinutos: number, confirms = false): Interpretation =>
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
    confirms,
    confused: false,
    failed: false,
    claim: null,
    errand: null,
    cancel: null,
  }) as unknown as Interpretation;

const plain = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

/** El chat de un restaurante con el bot. Guarda la conversación para el reporte. */
function chat(r: { phone: string | null; name: string }) {
  const phone = r.phone!;
  const log: string[] = [];
  let inbound = 0;
  async function deliver(message: IncomingMessage, shown: string) {
    await keepAlive();
    const { upsertConversationOnInbound } = await import("@/db/queries/conversation");
    const { findRestaurantByPhone } = await import("@dispatch/shared/db");
    const since = outbox.length;
    const conversation = await upsertConversationOnInbound(phone, r.name);
    await order.handleRestaurant({ conversation, message, restaurant: await findRestaurantByPhone(phone) });
    log.push(`  ${r.name}: ${shown}`);
    for (const m of outbox.slice(since).filter((m) => m.phone === phone)) log.push(`  Bot: ${plain(m.text)}${m.buttons.length ? ` [${m.buttons.map((b) => b.title).join(" | ")}]` : ""}`);
  }
  const head = () => ({ waMessageId: `wamid.in.${phone}.${++inbound}`, phone, profileName: r.name, timestamp: new Date(), replyTo: null });
  return {
    log,
    /** Un pedido completo, en el texto que mandaría el restaurante. */
    async pide(to: Point, listoEnMinutos: number) {
      const direccion = address(to);
      const text = `Domi para Cliente de prueba, 3001234567, ${direccion}. Listo en ${listoEnMinutos}`;
      if (!withOpenAI) modelQueue.push(understood(direccion, listoEnMinutos));
      await deliver({ ...head(), kind: "text", text } as IncomingMessage, text);
    },
    async confirma() {
      await deliver({ ...head(), kind: "button", buttonId: order.CONFIRM_BUTTON_ID, title: "Confirmar servicio" } as IncomingMessage, "[Confirmar servicio]");
    },
    get last() {
      const mine = outbox.filter((m) => m.phone === phone);
      return plain(mine[mine.length - 1]?.text ?? "");
    },
    get lastButtons() {
      const mine = outbox.filter((m) => m.phone === phone);
      return mine[mine.length - 1]?.buttons ?? [];
    },
  };
}

/**
 * El reloj de las ráfagas: `Date` simulado, que solo avanza con `advance`. El bot y el engine
 * miden todo con la hora que les llega (el engine, con `ahora` de la petición), así que se puede
 * dejar pasar media hora en segundos. Las esperas reales (`setTimeout`) no se tocan.
 */
const clock = {
  start: () => mock.timers.enable({ apis: ["Date"], now: Date.now() }),
  advance: (ms: number) => mock.timers.tick(ms),
  stop: () => mock.timers.reset(),
};

const tripsOf = (restaurantId: number) => db.select().from(schema.trips).where(eq(schema.trips.restaurantId, restaurantId));
const assignmentOf = async (tripId: number) => (await db.select().from(schema.assignments).where(eq(schema.assignments.tripId, tripId)))[0];

// ---------------------------------------------------------------------------
// El reporte
// ---------------------------------------------------------------------------

const report: string[] = [];
/** Corre el escenario y deja en el reporte la conversación, con ✅ o ❌. */
async function scenario(name: string, run: (log: string[]) => Promise<void> | Promise<unknown>) {
  const log: string[] = [];
  try {
    await run(log);
    report.push(`✅ ${name}`);
  } catch (error) {
    report.push(`❌ ${name}\n${log.join("\n")}\n  → ${error instanceof Error ? error.message : error}`);
    throw error;
  }
}

describe(`escenarios del bot con el engine de verdad${withOpenAI ? " y OpenAI" : ""} (Postgres)`, { skip }, () => {
  after(async () => {
    console.log(`\n===== Escenarios (${withOpenAI ? "con OpenAI de verdad" : "sin OpenAI"}) =====\n${report.join("\n")}\n`);
    await engine?.stop();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await closeTestDatabase();
  });

  const CLIENTE = km(-1.5, 0.5);

  it("moto libre a unos 4 min: «máximo 10 minutos» antes del botón, y al confirmar sale con ella", () =>
    scenario("Moto libre a 4 min → «máximo 10 minutos»", async (log) => {
      const r = await restaurant("Pizzería Uno", BASE);
      const m = await moto("Ana", km(1.2));
      const c = chat(r);
      await c.pide(CLIENTE, 0);
      log.push(...c.log);
      assert.match(c.last, /estaría ahí a más tardar a las \d{2}:\d{2} \(máximo 10 minutos\)/);
      assert.equal(c.lastButtons.length, 1, "con el botón de confirmar");
      await c.confirma();
      await runTick();
      log.length = 0;
      log.push(...c.log);
      const [trip] = await tripsOf(r.id);
      assert.equal(trip.promisedPickupMin, 10);
      assert.equal((await assignmentOf(trip.id))?.courierId, m.id);
    }));

  it("moto libre a unos 9 min: «10 - 15 minutos»", () =>
    scenario("Moto libre a 9 min → «10 - 15 minutos»", async (log) => {
      const r = await restaurant("Pizzería Dos", BASE);
      await moto("Beto", km(2.9));
      const c = chat(r);
      await c.pide(CLIENTE, 0);
      log.push(...c.log);
      assert.match(c.last, /estaría ahí a más tardar a las \d{2}:\d{2} \(10 - 15 minutos\)/);
    }));

  it("flota ocupada, la mejor llega en unos 27 min: «unos 30 minutos» y mucha demanda", () =>
    scenario("Flota ocupada → «unos 30 minutos» con mucha demanda", async (log) => {
      const r = await restaurant("Asadero Tres", BASE);
      const otro = await restaurant("Pollo Norte", km(1.5));
      const m = await moto("Carla", km(1.5));
      await carrying(m, otro, km(3.0));
      await carrying(m, otro, km(5.0));
      const c = chat(r);
      await c.pide(CLIENTE, 0);
      log.push(...c.log);
      assert.match(c.last, /llegaría a las \d{2}:\d{2}, en unos 30 minutos, porque tenemos alta demanda\. Si no te sirve, no confirmes/);
      await c.confirma();
      const [trip] = await tripsOf(r.id);
      assert.equal(trip.promisedPickupMin, 30, "lo que se le dijo queda como promesa");
    }));

  it("ninguna moto llega en 40 min: no se recibe y se le avisa cuando haya", () =>
    scenario("Más de 40 min → no se recibe, «te escribo apenas se libere uno»", async (log) => {
      const r = await restaurant("Arepas Cuatro", BASE);
      const otro = await restaurant("Sushi Lejos", km(3));
      const m = await moto("Dani", km(3));
      for (const n of [5, 6.5, 8, 9.5]) await carrying(m, otro, km(n));
      const c = chat(r);
      await c.pide(CLIENTE, 0);
      log.push(...c.log);
      assert.match(c.last, /mucha demanda/);
      assert.match(c.last, /Apenas se libere uno te escribo por aquí/);
      assert.equal(c.lastButtons.length, 0, "sin botón");
      assert.equal((await tripsOf(r.id)).length, 0);
      assert.equal((await db.select().from(schema.demandRejections)).length, 1, "queda para la central");
    }));

  it("otro pedido se lleva la moto entre la cotización y el «sí» y el tiempo sube un rango: se confirma igual", () =>
    scenario("El tiempo sube un rango antes del «sí» → confirma con el tiempo nuevo", async (log) => {
      const r = await restaurant("Empanadas Cinco", BASE);
      const otro = await restaurant("Pizza Sur", km(-2.0));
      const m = await moto("Elena", km(2.9));
      const c = chat(r);
      await c.pide(CLIENTE, 0);
      assert.match(c.last, /10 - 15 minutos/);
      // Mientras el restaurante lo piensa, la moto recoge un pedido que va lejos al norte.
      await carrying(m, otro, km(4.0));
      await c.confirma();
      log.push(...c.log);
      // 12/12: subir un rango ya no obliga a tocar «Confirmar» otra vez.
      assert.doesNotMatch(c.last, /El tiempo cambió mientras confirmabas/);
      const trips = await tripsOf(r.id);
      assert.equal(trips.length, 1, "se crea con el primer «sí»");
      assert.ok((trips[0].promisedPickupMin ?? 0) > 15, "con el tiempo nuevo, no el que se mostró");
    }));

  it("otro pedido se lleva la moto entre la cotización y el «sí» y el tiempo sube mucho: se le muestra el tiempo nuevo", () =>
    scenario("El tiempo sube mucho antes del «sí» → «El tiempo cambió»", async (log) => {
      const r = await restaurant("Empanadas Siete", BASE);
      const otro = await restaurant("Pizza Norte", km(-3.0));
      const m = await moto("Elena", km(2.9));
      const c = chat(r);
      await c.pide(CLIENTE, 0);
      assert.match(c.last, /10 - 15 minutos/);
      // Esta vez el pedido que recoge va mucho más lejos.
      await carrying(m, otro, km(6.0));
      await c.confirma();
      log.push(...c.log);
      assert.match(c.last, /El tiempo cambió mientras confirmabas/);
      assert.equal((await tripsOf(r.id)).length, 0, "todavía no se crea");
      await c.confirma();
      assert.equal((await tripsOf(r.id)).length, 1);
    }));

  it("una moto con 2 pedidos del mismo restaurante se lleva el tercero, de camino", () =>
    scenario("Tercer pedido de camino → misma moto", async (log) => {
      const r = await restaurant("Hamburguesas Seis", BASE);
      const m = await moto("Fabio", km(0.3));
      for (const n of [1.0, 1.2]) await carrying(m, r, km(n, 0.2), { pickedUp: false, readyInMin: 6 });
      const c = chat(r);
      await c.pide(km(1.3, 0.2), 6);
      await c.confirma();
      await runTick();
      log.push(...c.log);
      const trips = await tripsOf(r.id);
      const nuevo = trips.find((t) => t.promisedPickupMin !== null);
      assert.ok(nuevo, "el pedido nuevo se creó");
      assert.equal((await assignmentOf(nuevo.id))?.courierId, m.id);
    }));

  /**
   * 15 pedidos seguidos de 3 restaurantes con 6 motos libres, sin que pase el
   * tiempo: el peor momento de un pico. Al final la comida de todos se da por
   * lista y se despacha, y se mide con el engine cuántas promesas ya quedan
   * vencidas (la moto que le tocó llega después de la hora que se le dijo).
   */
  async function rafaga(nombre: string, listoEnMinutos: number, { pedidos = 15, motosN = 6, separacion = 1, tolerancia = 0 } = {}) {
    clock.start();
    try {
      await rafagaCon(nombre, listoEnMinutos, { pedidos, motosN, separacion, tolerancia });
    } finally {
      clock.stop();
    }
  }

  async function rafagaCon(
    nombre: string,
    listoEnMinutos: number,
    { pedidos, motosN, separacion, tolerancia }: { pedidos: number; motosN: number; separacion: number; tolerancia: number },
  ) {
    const lugar = (n: number, e: number) => km(n * separacion, e * separacion);
    const restaurants = [await restaurant(`${nombre} Centro`, BASE), await restaurant(`${nombre} Este`, lugar(0.5, 2)), await restaurant(`${nombre} Norte`, lugar(2, -0.5))];
    const motos = [];
    for (const [i, p] of [km(0.5), km(-1, 1), km(1.5, 1.5), km(2.5), km(-0.5, -1), km(1, 3)].slice(0, motosN).entries()) motos.push(await moto(`Moto ${i + 1}`, p));
    // Destinos fijos (sin azar): la ráfaga da lo mismo en cada corrida.
    const destinos = Array.from({ length: pedidos }, (_, i) => lugar(-2 + ((i * 7) % 11) * 0.5, -1.5 + ((i * 5) % 9) * 0.5));
    const chats = restaurants.map(chat);
    let confirmed = 0;
    for (const [i, to] of destinos.entries()) {
      const c = chats[i % 3];
      await c.pide(to, listoEnMinutos);
      if (/mucha demanda/.test(c.last) && !c.lastButtons.length) continue;
      await c.confirma();
      confirmed++;
      await runTick();
    }
    // Pasa el tiempo, minuto a minuto, y el engine despacha cada pedido cuando le toca, como en la
    // calle. Las motos libres esperan quietas, como supone el engine.
    for (let minute = 0; minute < listoEnMinutos + 5; minute++) {
      clock.advance(60_000);
      await runTick();
    }

    const trips = await db.select().from(schema.trips);
    const assignments = await db.select().from(schema.assignments);
    const evaluations = await db.select().from(schema.engineEvaluations);
    const load = new Map<number, number>();
    for (const a of assignments) if (a.courierId) load.set(a.courierId, (load.get(a.courierId) ?? 0) + 1);
    const promised = new Map<number, number>();
    for (const t of trips) if (t.promisedPickupMin != null) promised.set(t.promisedPickupMin, (promised.get(t.promisedPickupMin) ?? 0) + 1);
    const rejected = (await db.select().from(schema.demandRejections)).length;
    // Llegada según el engine al asignar, contra la hora prometida (con 30 s de holgura).
    const late: string[] = [];
    const detail: string[] = [];
    for (const t of trips) {
      const e = evaluations.find((x) => x.tripId === t.id && x.status === "decided");
      const response = e?.response as { ganador: string | null; motos: { id: string; t_a_min?: number }[] } | null;
      const arrival = response?.motos.find((m) => m.id === response.ganador)?.t_a_min;
      if (!t.promisedPickupAt || !e?.decidedAt || arrival == null) continue;
      const overBy = (e.decidedAt.getTime() + arrival * 60_000 - t.promisedPickupAt.getTime()) / 60_000;
      if (overBy > 0.5) late.push(`${t.code} (+${overBy.toFixed(0)} min)`);
      detail.push(`    ${t.code}: dicho ${t.promisedPickupMin} min, calculado ${t.estimatedPickupMin?.toFixed(1) ?? "—"}, al asignar ${arrival.toFixed(1)} (moto ${response?.ganador}), ${overBy > 0.5 ? `tarde ${overBy.toFixed(0)} min` : "a tiempo"}`);
    }

    report.push(
      [
        `  Resumen (${nombre}: ${pedidos} pedidos, ${motosN} motos, comida en ${listoEnMinutos} min):`,
        `    confirmados ${confirmed} · no recibidos ${rejected} · asignados ${assignments.length} · esperando moto ${trips.filter((t) => t.status === "pending").length}`,
        `    pedidos por moto: ${motos.map((m) => `${m.name} ${load.get(m.id) ?? 0}`).join(", ")}`,
        `    tiempos dichos: ${[...promised].sort((a, b) => a[0] - b[0]).map(([m, n]) => `${m} min ×${n}`).join(", ")}`,
        `    promesas que el engine ya ve vencidas: ${late.length ? late.join(", ") : "ninguna"}`,
        ...(process.env.ESCENARIOS_DETALLE === "1" ? detail : []),
      ].join("\n"),
    );

    for (const [id, n] of load) assert.ok(n <= 3, `la moto ${id} lleva ${n} (tope 3)`);
    assert.equal(confirmed + rejected, pedidos, "cada pedido se confirmó o se rechazó con aviso");
    for (const t of trips) assert.ok(t.promisedPickupMin === null || t.promisedPickupMin <= 40, "nunca se promete más de 40");
    assert.ok(late.length <= Math.floor(confirmed * tolerancia), `promesas vencidas: ${late.length} de ${confirmed} (se aceptan hasta ${Math.round(tolerancia * 100)} %)`);
  }

  it("ráfaga con la comida lista: 15 pedidos seguidos con 6 motos", () => scenario("Ráfaga con la comida lista: 15 pedidos, 6 motos", () => rafaga("Ráfaga", 0)));

  // Con el tope en 3 pedidos por moto (13/12) el cupo es 18 para 15 pedidos: se acepta hasta un 15 % vencido.
  it("ráfaga con la comida en 10 min: 15 pedidos seguidos con 6 motos", () =>
    scenario("Ráfaga con la comida en 10 min: 15 pedidos, 6 motos", () => rafaga("Pico", 10, { tolerancia: 0.15 })));

  // Más pedidos que motos: cada cotización cuenta las motos ya comprometidas con los pedidos
  // anteriores (reservas, #161), así que los últimos ven un tiempo más largo o no se reciben, en vez
  // de «10 - 15» para todos. Con el cupo justo (20 pedidos para 4 motos de 5), la asignación pedido a
  // pedido no siempre sigue el plan de la cotización: se acepta hasta un 10 % de promesas vencidas.
  it("ráfaga fuerte: 25 pedidos, 4 motos, restaurantes separados", () =>
    scenario("Ráfaga fuerte: 25 pedidos, 4 motos", () => rafaga("Fuerte", 10, { pedidos: 25, motosN: 4, separacion: 1.8, tolerancia: 0.1 })));
});
