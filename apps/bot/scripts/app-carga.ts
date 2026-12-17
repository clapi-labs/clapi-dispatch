/**
 * Prueba de carga de la app de los domiciliarios: muchos domiciliarios entran
 * por `/m` a la vez (portal y bot de verdad, por HTTP), siguen su ruta toque a
 * toque, intentan salirse de ella, y al final se revisa en la base que cada
 * quien hizo lo suyo en el orden que pedía la ruta.
 *
 *   npm run bot:app:carga                    # 40 domiciliarios con 3 pedidos cada uno
 *   npm run bot:app:carga -- --motos 100 --pedidos 4
 *
 * Necesita el portal (`npm run dev:portal`) y el bot (`npm run dev:bot`)
 * prendidos, con `BOT_ACTIVE=false` para que no salga nada por WhatsApp. Solo
 * corre contra una base local; crea sus propios domiciliarios («Carga N») y los
 * borra al terminar.
 */
import { eq, like } from "drizzle-orm";

import { db, schema, setCourierAppAccess } from "@dispatch/shared/db";

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const MOTOS = arg("motos", 40);
const PEDIDOS = arg("pedidos", 3);
const PORTAL = process.env.PORTAL_URL ?? "http://localhost:3002";
const PASSWORD = "clave-de-carga";

if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) {
  console.error("Esta prueba solo corre contra una base local.");
  process.exit(1);
}

type Stop = { tipo: "R" | "C"; pedido: number };

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomPlan(ids: number[], random: () => number): Stop[] {
  const toPick = [...ids];
  const carrying: number[] = [];
  const plan: Stop[] = [];
  while (toPick.length || carrying.length) {
    const options = [...toPick.map((id) => ({ tipo: "R" as const, id })), ...carrying.map((id) => ({ tipo: "C" as const, id }))];
    const choice = options[Math.floor(random() * options.length)];
    plan.push({ tipo: choice.tipo, pedido: choice.id });
    if (choice.tipo === "R") {
      toPick.splice(toPick.indexOf(choice.id), 1);
      carrying.push(choice.id);
    } else carrying.splice(carrying.indexOf(choice.id), 1);
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Un cliente HTTP con su cookie, como el navegador del celular
// ---------------------------------------------------------------------------

const latencies: Record<string, number[]> = {};
async function timed<T>(label: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await run();
  } finally {
    (latencies[label] ??= []).push(performance.now() - start);
  }
}

class Phone {
  private cookie = "";
  constructor(readonly number: string) {}

  private async call(method: "GET" | "POST", path: string, body?: unknown) {
    const res = await fetch(`${PORTAL}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* una página, no JSON */
    }
    return { status: res.status, json };
  }

  login = () => timed("login", () => this.call("POST", "/api/m/login", { phone: this.number, password: PASSWORD }));
  home = () => timed("home", () => this.call("GET", "/api/m/home"));
  route = () => timed("ruta", () => this.call("GET", "/api/m/ruta"));
  finance = () => timed("finanzas", () => this.call("GET", "/api/m/finanzas"));
  act = (body: Record<string, unknown>) => timed("paso", () => this.call("POST", "/api/m/action", body));
}

type HomeTrip = { id: number; code: string; kind: string; phase: string; current: boolean; actions: { id: string }[] };
type HomeStep = { key: string; kind: string; tripId: number | null; text: string };

// ---------------------------------------------------------------------------
// Armar el mundo
// ---------------------------------------------------------------------------

async function clean() {
  await db.delete(schema.trips).where(like(schema.trips.code, "CARGA-%"));
  await db.delete(schema.couriers).where(like(schema.couriers.name, "Carga %"));
  await db.delete(schema.restaurants).where(like(schema.restaurants.name, "Carga %"));
  await db.delete(schema.conversations).where(like(schema.conversations.phone, "57398%"));
}

async function build() {
  const random = prng(MOTOS * 1000 + PEDIDOS);
  const fleet: { courierId: number; phone: string; ids: number[]; plan: Stop[] }[] = [];
  for (let m = 0; m < MOTOS; m++) {
    const phone = `57399${String(m).padStart(5, "0")}`;
    const [courier] = await db
      .insert(schema.couriers)
      .values({ name: `Carga ${m + 1}`, phone, status: "available", lat: 3.4 + random() * 0.05, lng: -76.55 + random() * 0.05, locationUpdatedAt: new Date(), locationMoving: true })
      .returning();
    await setCourierAppAccess({ courierId: courier.id, password: PASSWORD, replacesWhatsapp: true });
    const restaurantPhone = `57398${String(m).padStart(5, "0")}`;
    const [restaurant] = await db.insert(schema.restaurants).values({ name: `Carga ${m + 1}`, phone: restaurantPhone }).returning();
    const [conversation] = await db.insert(schema.conversations).values({ phone: restaurantPhone, displayName: restaurant.name }).returning();
    const ids: number[] = [];
    for (let k = 0; k < PEDIDOS; k++) {
      const [trip] = await db
        .insert(schema.trips)
        .values({
          code: `CARGA-${m + 1}-${k + 1}`,
          status: "en_route",
          conversationId: conversation.id,
          restaurantId: restaurant.id,
          originRestaurantName: restaurant.name,
          pickupAddress: "Calle 5 # 38-10",
          pickupLocation: { lat: 3.42 + random() * 0.03, lng: -76.54 + random() * 0.03 },
          deliveryAddress: `Cra ${k + 10} # ${m + 1}-20`,
          deliveryLocation: { lat: 3.42 + random() * 0.03, lng: -76.54 + random() * 0.03 },
          deliveryZone: "Zona de carga",
          customerName: "Cliente de carga",
          customerPhone: "3001234567",
          deliveryFee: 6000,
          valueToCollect: k % 2 ? 25000 : null,
          paymentMethod: k % 2 ? "efectivo" : "transferencia",
        })
        .returning();
      await db.insert(schema.assignments).values({ tripId: trip.id, courierId: courier.id, courierName: courier.name, assignedAt: new Date(Date.now() - 60_000), notifiedAt: new Date() });
      ids.push(trip.id);
    }
    await db.update(schema.couriers).set({ status: "busy" }).where(eq(schema.couriers.id, courier.id));
    const plan = randomPlan(ids, random);
    await db.insert(schema.courierRoutes).values({ courierId: courier.id, stops: plan });
    fleet.push({ courierId: courier.id, phone, ids, plan });
  }
  return fleet;
}

// ---------------------------------------------------------------------------
// Cada domiciliario
// ---------------------------------------------------------------------------

type Report = { problems: string[]; rejected: number; steps: number; polls: number };

async function drive(f: Awaited<ReturnType<typeof build>>[number], index: number): Promise<Report> {
  const random = prng(index + 1);
  const report: Report = { problems: [], rejected: 0, steps: 0, polls: 0 };
  const phone = new Phone(f.phone.slice(-10));

  const signed = await phone.login();
  if (signed.status !== 200) {
    report.problems.push(`login ${signed.status}`);
    return report;
  }
  // Una clave equivocada no entra.
  if (index % 10 === 0 && (await new Phone(f.phone.slice(-10)).act({ action: "picked", tripId: f.ids[0] })).status !== 401) report.problems.push("un teléfono sin sesión pudo mandar un paso");

  for (let guard = 0; guard < PEDIDOS * 6 + 10; guard++) {
    const [home] = await Promise.all([phone.home(), random() < 0.3 ? phone.route() : Promise.resolve(null), random() < 0.1 ? phone.finance() : Promise.resolve(null)]);
    report.polls++;
    if (home.status !== 200) {
      report.problems.push(`home ${home.status}`);
      break;
    }
    const trips = home.json.trips as HomeTrip[];
    const steps = home.json.steps as HomeStep[];
    const first = steps[0];
    if (!first) break;

    // Solo el pedido de la primera parada tiene botones.
    for (const t of trips) {
      if (t.id !== first.tripId && t.actions.length) report.problems.push(`${t.code} tenía botones sin ser su turno`);
    }

    // Un toque fuera de turno, que se debe negar.
    const others = trips.filter((t) => t.id !== first.tripId);
    if (others.length) {
      const wrong = others[Math.floor(random() * others.length)];
      const res = await phone.act({ action: wrong.phase === "carrying" ? "delivered" : "picked", tripId: wrong.id });
      if (res.status === 409) report.rejected++;
      else report.problems.push(`un toque fuera de turno en ${wrong.code} devolvió ${res.status}`);
    }

    // Lo que toca (a veces con «voy en camino» antes; un doble toque a veces).
    if (first.kind === "R") {
      if (random() < 0.5) await phone.act({ action: "going", tripId: first.tripId });
      const res = await phone.act({ action: "picked", tripId: first.tripId });
      report.steps++;
      if (res.status !== 200) report.problems.push(`recoger ${first.text}: ${res.status} ${JSON.stringify(res.json)}`);
      if (random() < 0.2) await phone.act({ action: "picked", tripId: first.tripId });
    } else if (first.kind === "C") {
      const res = await phone.act({ action: random() < 0.2 ? "gate" : "delivered", tripId: first.tripId });
      report.steps++;
      if (res.status !== 200) report.problems.push(`entregar ${first.text}: ${res.status} ${JSON.stringify(res.json)}`);
    } else break;
  }
  return report;
}

// ---------------------------------------------------------------------------

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

async function main() {
  for (const url of [PORTAL, process.env.BOT_URL ?? "http://localhost:3001"]) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(5000) });
    } catch {
      console.error(`No responde ${url}: prende el portal y el bot (npm run dev:portal, npm run dev:bot).`);
      process.exit(1);
    }
  }
  await clean();
  console.log(`Armando ${MOTOS} domiciliarios con ${PEDIDOS} pedidos cada uno…`);
  const fleet = await build();

  console.log("Todos entran y siguen su ruta a la vez…");
  const start = performance.now();
  const reports = await Promise.all(fleet.map((f, i) => drive(f, i)));
  const seconds = (performance.now() - start) / 1000;

  // Lo que quedó en la base.
  const problems: string[] = reports.flatMap((r, i) => r.problems.map((p) => `moto ${i + 1}: ${p}`));
  for (const [i, f] of fleet.entries()) {
    const rows = await db.select().from(schema.assignments).where(eq(schema.assignments.courierId, f.courierId));
    const byTrip = new Map(rows.map((r) => [r.tripId, r]));
    const times = f.plan.map((s) => {
      const row = byTrip.get(s.pedido);
      return (s.tipo === "R" ? row?.pickedUpAt : row?.deliveredAt)?.getTime() ?? null;
    });
    if (times.some((t) => t === null)) problems.push(`moto ${i + 1}: quedó algo sin hacer (${f.plan.length - times.filter((t) => t !== null).length} paradas)`);
    else if (times.some((t, k) => k > 0 && t! < times[k - 1]!)) problems.push(`moto ${i + 1}: las horas no siguen el orden de la ruta`);
    const [courier] = await db.select().from(schema.couriers).where(eq(schema.couriers.id, f.courierId));
    if (courier.status !== "available") problems.push(`moto ${i + 1}: quedó ${courier.status}, no libre`);
  }

  const steps = reports.reduce((n, r) => n + r.steps, 0);
  const rejected = reports.reduce((n, r) => n + r.rejected, 0);
  console.log(`\n${MOTOS} domiciliarios, ${MOTOS * PEDIDOS} pedidos, ${steps} pasos en ${seconds.toFixed(1)} s · ${rejected} toques fuera de turno negados`);
  for (const [label, values] of Object.entries(latencies)) {
    console.log(`  ${label.padEnd(9)} n=${String(values.length).padStart(4)}  p50=${percentile(values, 50).toFixed(0)} ms  p95=${percentile(values, 95).toFixed(0)} ms  máx=${Math.max(...values).toFixed(0)} ms`);
  }
  await clean();
  if (problems.length) {
    console.error(`\n❌ ${problems.length} problemas:\n${problems.slice(0, 30).join("\n")}`);
    process.exit(1);
  }
  console.log("\n✅ Cada domiciliario hizo su ruta completa, en orden, y ningún toque fuera de turno pasó.");
  process.exit(0);
}

main().catch(async (error) => {
  console.error(error);
  await clean().catch(() => undefined);
  process.exit(1);
});
