import { randomBytes } from "node:crypto";

import { and, desc, eq, gte, isNotNull, isNull, like, ne, or, sql } from "drizzle-orm";

import {
  courierRoute,
  courierRoutesFor,
  couriersUsingApp,
  couriersWithPush,
  db,
  listControls,
  openReturnDebtCounts,
  openTripCondition,
  osrmRouter,
  owedWeeks,
  releaseControlOf,
  returnUnpickedTrips,
  schema,
  simulatorEnabled,
} from "@dispatch/shared/db";
import { NEW_RESTAURANT_REASON_PREFIX, REMOVED_COURIER_REASON_PREFIX, routeLineText } from "@dispatch/shared";

import { bogotaDate, dayStart } from "@/lib/week";

/** "300 123 4567" → "573001234567": el formato en que WhatsApp identifica el
 *  número, para que el bot reconozca al motorizado cuando escriba. */
function toWaId(phone: string) {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 ? `57${digits}` : digits;
}

export type CourierRow = typeof schema.couriers.$inferSelect;

/** Cómo responde al mensaje en los últimos 7 días: cuánto tarda en tocar «Voy
 *  en camino» y cuántas veces hubo que recordárselo. */
export type SeenStats = { confirmed: number; avgMinutes: number | null; reminders: number };

const STATS_DAYS = 7;

/** Con el simulador: si es una moto simulada, un número de prueba o una moto
 *  real con GPS, y con quién está emparejada ahora (el número que la controla, o
 *  la moto que controla). */
export type SimulatorRole = { role: "simulated" | "test" | "real"; partner: string | null };

export async function listCouriers(): Promise<
  (CourierRow & {
    seenStats: SeenStats | null;
    assignable: boolean;
    hasGps: boolean;
    simulator: SimulatorRole | null;
    /** Pendientes de regreso abiertos, por motivo. */
    returnDebts: { datafono: number; plata: number; pedido: number } | null;
    /** Su ruta en orden, regresos incluidos: lo mismo que le llega por WhatsApp. */
    route: RouteStopView[];
    /** Debe un cuadre semanal vencido (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»). */
    owesDues: boolean;
    /** Usa la app en vez de WhatsApp y ningún celular suyo tiene los avisos activos: no se entera de un pedido con la app cerrada. */
    noAlerts: boolean;
  })[]
> {
  const a = schema.assignments;
  const simulator = simulatorEnabled();
  const [couriers, stats, controls, withGps, debts, owed, today] = await Promise.all([
    db.select().from(schema.couriers).where(eq(schema.couriers.active, true)).orderBy(desc(schema.couriers.createdAt)),
    db
      .select({
        courierId: a.courierId,
        confirmed: sql<number>`count(${a.seenAt})::int`,
        reminders: sql<number>`count(${a.seenReminderAt})::int`,
        avgSeconds: sql<number | null>`avg(extract(epoch from ${a.seenAt} - ${a.assignedAt}))::float`,
      })
      .from(a)
      .where(and(isNotNull(a.courierId), gte(a.assignedAt, new Date(Date.now() - STATS_DAYS * 24 * 60 * 60_000))))
      .groupBy(a.courierId),
    simulator ? listControls() : Promise.resolve([]),
    db.select({ id: schema.courierProfiles.courierId }).from(schema.courierProfiles).where(isNotNull(schema.courierProfiles.gpsDeviceId)),
    openReturnDebtCounts(),
    owedWeeks(),
    // Los viajes de la jornada de hoy (hasta la 1:30 a. m. sigue la de ayer): los que le
    // asignaron, sin los cancelados antes de recogerlos.
    db
      .select({ courierId: a.courierId, trips: sql<number>`count(*)::int` })
      .from(a)
      .innerJoin(schema.trips, eq(schema.trips.id, a.tripId))
      .where(
        and(
          isNotNull(a.courierId),
          gte(a.assignedAt, dayStart(bogotaDate(Date.now()))),
          or(ne(schema.trips.status, "cancelled"), isNotNull(a.pickedUpAt)),
        ),
      )
      .groupBy(a.courierId),
  ]);
  const tripsToday = new Map(today.map((r) => [r.courierId, r.trips]));
  const gps = new Set(withGps.map((r) => r.id));
  const routes = await courierRoutesFor(couriers.filter((c) => c.status !== "offline").map((c) => c.id));
  const realIds = couriers.filter((c) => !c.simulated).map((c) => c.id);
  const [usingApp, withPush] = await Promise.all([couriersUsingApp(realIds), couriersWithPush(realIds)]);
  const byCourier = new Map(stats.map((r) => [r.courierId, r]));
  const names = new Map(couriers.map((c) => [c.id, c.name]));
  const partnerOf = (c: CourierRow) => {
    const control = controls.find((x) => (c.simulated ? x.simCourierId === c.id : x.phoneCourierId === c.id));
    const other = c.simulated ? control?.phoneCourierId : control?.simCourierId;
    return other ? (names.get(other) ?? null) : null;
  };
  const role = (c: CourierRow): SimulatorRole["role"] => (c.simulated ? "simulated" : gps.has(c.id) ? "real" : "test");
  return couriers.map((c) => {
    const r = byCourier.get(c.id);
    const seenStats =
      r && (r.confirmed || r.reminders)
        ? { confirmed: r.confirmed, reminders: r.reminders, avgMinutes: r.avgSeconds == null ? null : Math.round((r.avgSeconds / 60) * 10) / 10 }
        : null;
    return {
      ...c,
      // «Viajes hoy» en Flota. El contador de la moto no vuelve a 0 cada día y sigue
      // siendo el que usa el engine para la equidad.
      deliveriesThisShift: tripsToday.get(c.id) ?? 0,
      seenStats,
      hasGps: gps.has(c.id),
      // A quién puede asignarle la central: con el simulador, a las simuladas y,
      // para un viaje de prueba, a las reales con GPS (simulator-flag.ts).
      assignable: c.simulated === simulator || (simulator && gps.has(c.id)),
      simulator: simulator ? { role: role(c), partner: partnerOf(c) } : null,
      returnDebts: debts.get(c.id) ?? null,
      route: (routes.get(c.id) ?? []).map((s) => ({ kind: s.tipo, text: routeLineText(s.line) })),
      owesDues: owed.has(c.id),
      noAlerts: usingApp.has(c.id) && !withPush.has(c.id),
    };
  });
}

/** Una parada de la ruta, como la ve Flota. `B`: un regreso al restaurante. */
export type RouteStopView = { kind: "R" | "C" | "W" | "V" | "B"; text: string };

/** Una parada en el mapa: en un restaurante (recoger, devolver, regresar) o
 *  donde el cliente (entregar, esperarlo). `point` nulo: no se sabe dónde
 *  queda; va en la lista pero no en el dibujo. */
export type MapRouteStop = RouteStopView & { at: "restaurant" | "customer"; point: { lat: number; lng: number } | null };

/**
 * Lo que muestra el mapa de Viajes al tocar una moto: su foto y su ruta en el
 * orden de su «Tu ruta» por WhatsApp (`courierRoute`; aquí van también los
 * pedidos que todavía no se le avisaron), con el trazado por calle desde donde está hasta la
 * última parada. El trazado sale del OSRM propio; si no responde, líneas
 * rectas. Nunca Google. `null` si la moto no existe.
 */
export async function courierMapRoute(courierId: number): Promise<{
  photo: string | null;
  stops: MapRouteStop[];
  path: [number, number][];
  source: "calle" | "linea_recta";
} | null> {
  const [[courier], stops] = await Promise.all([
    db
      .select({ photo: schema.couriers.photo, lat: schema.couriers.lat, lng: schema.couriers.lng })
      .from(schema.couriers)
      .where(eq(schema.couriers.id, courierId))
      .limit(1),
    courierRoute(courierId),
  ]);
  if (!courier) return null;
  const view = stops.map(
    (s): MapRouteStop => ({ kind: s.tipo, text: routeLineText(s.line), at: s.tipo === "C" || s.tipo === "W" ? "customer" : "restaurant", point: s.point }),
  );
  const here = courier.lat != null && courier.lng != null ? [{ lat: courier.lat, lng: courier.lng }] : [];
  const points = [...here, ...view.flatMap((s) => (s.point ? [s.point] : []))];
  const { points: path, source } = await osrmRouter().path(points);
  return { photo: courier.photo, stops: view, path: points.length < 2 ? [] : path, source };
}

/** Las filas con el mismo número: los últimos 10 dígitos, como `findCourier` en el bot. */
const samePhone = (column: typeof schema.couriers.phone | typeof schema.conversations.phone, phone: string) =>
  sql`right(regexp_replace(${column}, '\\D', '', 'g'), 10) = ${phone.replace(/\D/g, "").slice(-10)}`;

/**
 * Dar de alta. Si ese número ya estuvo en la flota y la central lo quitó, se
 * reactiva su ficha (historial, vehículo, consentimiento y GPS) en vez de
 * crear otra. Su chat, si quedó en la central porque escribió antes de estar
 * en la flota, vuelve al bot.
 */
export async function createCourier(input: { name: string; phone: string; lat?: number; lng?: number }) {
  const phone = toWaId(input.phone);
  const values = {
    name: input.name,
    phone,
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    // Gris hasta que escriba por primera vez: escribirle al bot es conectarse.
    status: "offline" as const,
    locationUpdatedAt: input.lat !== undefined ? new Date() : null,
    shiftStartedAt: new Date(),
  };
  const [former] = await db
    .select({ id: schema.couriers.id })
    .from(schema.couriers)
    .where(and(eq(schema.couriers.active, false), eq(schema.couriers.simulated, false), samePhone(schema.couriers.phone, phone)))
    .orderBy(desc(schema.couriers.createdAt))
    .limit(1);
  const [courier] = former
    ? await db
        .update(schema.couriers)
        .set({ ...values, active: true, deliveriesThisShift: 0 })
        .where(eq(schema.couriers.id, former.id))
        .returning()
    : await db.insert(schema.couriers).values(values).returning();
  // Su chat vuelve al bot si quedó en la central porque escribió antes de estar
  // en la flota: pidiendo volver, o como un número desconocido («Restaurante
  // nuevo», 10/12: Jhonatan escribió antes de que lo agregaran y su chat siguió
  // en pausa después de agregarlo).
  await db
    .update(schema.conversations)
    .set({ botPaused: false, escalationReason: null })
    .where(
      and(
        samePhone(schema.conversations.phone, phone),
        or(like(schema.conversations.escalationReason, `${REMOVED_COURIER_REASON_PREFIX}%`), like(schema.conversations.escalationReason, `${NEW_RESTAURANT_REASON_PREFIX}%`)),
      ),
    );
  return courier;
}

/** Encender o apagar desde Flota. Devuelve también los viajes que le quitó al
 *  desconectarse: lo que no ha recogido se asigna de nuevo y termina lo que ya
 *  lleva. Si se conecta llevando algo, queda ocupada. Con `waiveDues`, la
 *  central la conecta aunque deba el cuadre semanal: las semanas vencidas hasta
 *  ahora ya no la desconectan ni la sacan del algoritmo. */
export async function updateCourierStatus(id: number, status: schema.CourierStatus, { waiveDues = false } = {}) {
  const returned = status === "offline" ? await returnUnpickedTrips(id) : [];
  const [current] =
    status === "available"
      ? await db
          .select({ id: schema.trips.id })
          .from(schema.assignments)
          .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
          .where(and(eq(schema.assignments.courierId, id), openTripCondition()))
          .limit(1)
      : [];
  const [courier] = await db
    .update(schema.couriers)
    .set({ status: current ? "busy" : status, ...(waiveDues ? { duesWaivedAt: new Date() } : {}) })
    .where(eq(schema.couriers.id, id))
    .returning();
  return { courier, returned };
}

/** El identificador con que su celular reporta el GPS. Se genera una sola vez:
 *  cambiarlo obligaría a configurar la app otra vez. */
export async function ensureGpsDeviceId(courierId: number): Promise<string> {
  const generated = `moto-${randomBytes(9).toString("base64url")}`;
  await db.insert(schema.courierProfiles).values({ courierId, gpsDeviceId: generated }).onConflictDoNothing();
  await db
    .update(schema.courierProfiles)
    .set({ gpsDeviceId: generated })
    .where(and(eq(schema.courierProfiles.courierId, courierId), isNull(schema.courierProfiles.gpsDeviceId)));
  const [row] = await db.select({ id: schema.courierProfiles.gpsDeviceId }).from(schema.courierProfiles).where(eq(schema.courierProfiles.courierId, courierId)).limit(1);
  // En staging, con GPS deja de ser un número de prueba: suelta la moto simulada.
  if (simulatorEnabled()) await releaseControlOf(courierId);
  return row?.id ?? generated;
}

/** Administrador de la agencia que también domicilia (#120): queda exento del
 *  cuadre semanal y el algoritmo le da una ventaja pequeña en la asignación
 *  (`VENTAJA_ADMIN`, docs/ALGORITMO.md). */
export async function setCourierAdmin(id: number, isAdmin: boolean) {
  const [courier] = await db.update(schema.couriers).set({ isAdmin }).where(and(eq(schema.couriers.id, id), eq(schema.couriers.active, true))).returning();
  return courier ?? null;
}

/** Moto con prioridad en la asignación, sin ser administrador: la misma ventaja
 *  pequeña, pero sigue pagando el cuadre semanal. */
export async function setCourierPriority(id: number, isPriority: boolean) {
  const [courier] = await db.update(schema.couriers).set({ isPriority }).where(and(eq(schema.couriers.id, id), eq(schema.couriers.active, true))).returning();
  return courier ?? null;
}

/**
 * Cambiar el nombre o el número (por ejemplo un número de Venezuela que quedó
 * guardado con el 57). `taken`: ese número ya es de otra moto activa. El chat
 * viejo se queda con el número anterior; el bot la reconoce por el nuevo
 * apenas escriba.
 */
export async function updateCourierContact(id: number, input: { name: string; phone: string }): Promise<CourierRow | "taken" | null> {
  const phone = toWaId(input.phone);
  const [other] = await db
    .select({ id: schema.couriers.id })
    .from(schema.couriers)
    .where(and(eq(schema.couriers.active, true), ne(schema.couriers.id, id), samePhone(schema.couriers.phone, phone)))
    .limit(1);
  if (other) return "taken";
  const [courier] = await db.update(schema.couriers).set({ name: input.name, phone }).where(eq(schema.couriers.id, id)).returning();
  return courier ?? null;
}

export async function setCourierPhoto(id: number, photo: string | null) {
  const [courier] = await db.update(schema.couriers).set({ photo }).where(eq(schema.couriers.id, id)).returning();
  return courier ?? null;
}

export type CourierProfileWithGps = {
  gpsDeviceId: string | null;
  gpsConsentAt: Date | null;
  onboardingCompletedAt: Date | null;
};

/** La ficha de "Ver más": el GPS y la activación. Un motorizado que todavía no
 *  la tiene no tiene fila, y sale con todo vacío. */
export async function getCourierProfile(courierId: number): Promise<CourierProfileWithGps> {
  const [row] = await db.select().from(schema.courierProfiles).where(eq(schema.courierProfiles.courierId, courierId)).limit(1);
  return {
    gpsDeviceId: row?.gpsDeviceId ?? null,
    gpsConsentAt: row?.gpsConsentAt ?? null,
    onboardingCompletedAt: row?.onboardingCompletedAt ?? null,
  };
}

/** Quitar de la flota sin borrar: su nombre sigue en el arqueo de los viajes
 *  que ya hizo. Un motorizado en un viaje no se puede quitar. Dice si lo quitó. */
export async function removeCourier(id: number) {
  const removed = await db
    .update(schema.couriers)
    .set({ active: false, status: "offline" })
    .where(and(eq(schema.couriers.id, id), eq(schema.couriers.active, true), ne(schema.couriers.status, "busy")))
    .returning({ id: schema.couriers.id });
  return removed.length > 0;
}

export const EMERGENCY_REASON = "Emergencia marcada desde Flota.";

/**
 * Emergencia (rojo): un accidente, una moto varada. El despacho no le asigna
 * nada más (solo asigna a los libres) y lo que lleva sigue a su nombre para
 * que la central decida. Su chat queda en manos de la central, fijado arriba
 * en Conversaciones; si nunca había escrito, se le abre uno.
 *
 * Al quitarla vuelve el bot y queda en viaje si todavía lleva algo, o libre.
 */
export async function setCourierEmergency(id: number, on: boolean) {
  const [courier] = await db.select().from(schema.couriers).where(eq(schema.couriers.id, id)).limit(1);
  if (!courier) return null;

  let status: schema.CourierStatus = "paused";
  if (!on) {
    const [current] = await db
      .select({ id: schema.trips.id })
      .from(schema.assignments)
      .innerJoin(schema.trips, eq(schema.trips.id, schema.assignments.tripId))
      .where(and(eq(schema.assignments.courierId, id), openTripCondition()))
      .limit(1);
    status = current ? "busy" : "available";
  }

  const [updated] = await db.update(schema.couriers).set({ status }).where(eq(schema.couriers.id, id)).returning();
  const chat = on
    ? { botPaused: true, escalationReason: `${EMERGENCY_REASON} ${courier.name}`, lastMessageAt: new Date() }
    : { botPaused: false, escalationReason: null };
  await db
    .insert(schema.conversations)
    .values({ phone: courier.phone, displayName: courier.name, ...chat })
    .onConflictDoUpdate({ target: schema.conversations.phone, set: { ...chat, draft: null, failedAttempts: 0 } });
  return updated;
}
