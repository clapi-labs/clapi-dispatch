import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";

import { hashPassword } from "../auth/password";
import { AGENCY_RATE } from "../domain/courier-day-report";
import { appActionsFor, APP_PHASE, debtFree, needsCollection, revealsCustomer, tripInTurn, type AppAction, type AppTone, type TurnStop } from "../domain/courier-app";
import { phaseSince, tripPhase, type TripPhase } from "../domain/phase";
import { routeLineText } from "../domain/route";
import { DEBT_REASON_LABEL, type ReturnDebtReason } from "../domain/return-debts";
import { duesDeadline, duesStatus, type DuesStatus } from "../domain/weekly-dues";
import { bogotaDate, dayStart, DAY_NAMES, weekRange } from "../domain/week";
import { db } from "./client";
import { knownCourierRoute, openReturnStops, type CourierRouteStop } from "./courier-route";
import { assignments, courierAdjustments, courierAppAccounts, courierWeekPayments, couriers, restaurants, trips } from "./schema";
import { openTripCondition } from "./trip-lifecycle";

/**
 * La app web del domiciliario (docs/APP-MOTORIZADOS.md): su cuenta y lo que ve
 * en cada pantalla. Los pasos (voy, recogí, entregué…) no se hacen aquí: los
 * atiende el bot, para que avisen al restaurante y a la central igual que los
 * botones de WhatsApp.
 */

export const MIN_APP_PASSWORD_LENGTH = 6;

// ---------------------------------------------------------------------------
// La cuenta
// ---------------------------------------------------------------------------

export type CourierAppAccount = typeof courierAppAccounts.$inferSelect;

/** Los últimos 10 dígitos: «3001234567» y el wa_id «573001234567» son el mismo número. */
const samePhone = (phone: string) => sql`right(regexp_replace(${couriers.phone}, '\\D', '', 'g'), 10) = ${phone.replace(/\D/g, "").slice(-10)}`;

/** El domiciliario activo y real con ese número, con su cuenta si la tiene. */
export async function findCourierForAppLogin(phone: string) {
  if (phone.replace(/\D/g, "").length < 7) return null;
  const [row] = await db
    .select({ courier: couriers, account: courierAppAccounts })
    .from(couriers)
    .leftJoin(courierAppAccounts, eq(courierAppAccounts.courierId, couriers.id))
    .where(and(eq(couriers.active, true), eq(couriers.simulated, false), samePhone(phone)))
    .orderBy(desc(couriers.createdAt))
    .limit(1);
  return row ?? null;
}

export async function courierAppAccount(courierId: number): Promise<CourierAppAccount | null> {
  const [row] = await db.select().from(courierAppAccounts).where(eq(courierAppAccounts.courierId, courierId)).limit(1);
  return row ?? null;
}

/** La central le fija o le cambia la clave, y elige si la app reemplaza a WhatsApp. */
export async function setCourierAppAccess(input: { courierId: number; password?: string; replacesWhatsapp?: boolean }): Promise<CourierAppAccount | null> {
  const existing = await courierAppAccount(input.courierId);
  if (!existing && !input.password) return null;
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  if (!existing) {
    const [row] = await db
      .insert(courierAppAccounts)
      .values({ courierId: input.courierId, passwordHash: passwordHash!, replacesWhatsapp: input.replacesWhatsapp ?? true })
      .returning();
    return row;
  }
  const [row] = await db
    .update(courierAppAccounts)
    .set({
      ...(passwordHash ? { passwordHash, passwordSetAt: new Date() } : {}),
      ...(input.replacesWhatsapp === undefined ? {} : { replacesWhatsapp: input.replacesWhatsapp }),
    })
    .where(eq(courierAppAccounts.courierId, input.courierId))
    .returning();
  return row;
}

/** Quita el acceso: vuelve a WhatsApp como antes (sus sesiones se cierran con la cuenta, en el portal). */
export async function removeCourierAppAccess(courierId: number): Promise<boolean> {
  const rows = await db.delete(courierAppAccounts).where(eq(courierAppAccounts.courierId, courierId)).returning({ id: courierAppAccounts.courierId });
  return rows.length > 0;
}

/** Los domiciliarios cuyos pedidos van por la app: con cuenta y con «reemplaza a WhatsApp». */
export async function couriersUsingApp(courierIds: number[]): Promise<Set<number>> {
  if (!courierIds.length) return new Set();
  const rows = await db
    .select({ id: courierAppAccounts.courierId })
    .from(courierAppAccounts)
    .where(and(inArray(courierAppAccounts.courierId, courierIds), eq(courierAppAccounts.replacesWhatsapp, true)));
  return new Set(rows.map((r) => r.id));
}

export async function courierUsesApp(courierId: number): Promise<boolean> {
  return (await couriersUsingApp([courierId])).has(courierId);
}

// ---------------------------------------------------------------------------
// Pedidos
// ---------------------------------------------------------------------------

type LatLng = { lat: number; lng: number };

export type AppTrip = {
  id: number;
  code: string;
  kind: "delivery" | "errand";
  phase: TripPhase;
  phaseLabel: string;
  tone: AppTone;
  /** Desde cuándo está en esa fase (ISO). */
  since: string | null;
  /** Todavía no se le avisó por WhatsApp porque entrega otro antes: sale como siguiente. */
  waiting: boolean;
  pickup: {
    restaurant: string;
    address: string | null;
    detail: string | null;
    location: LatLng | null;
    /** wa_id del restaurante, para llamar. */
    phone: string | null;
    readyAt: string | null;
  };
  delivery: {
    /** El barrio o la zona: lo único que ve antes de recoger. */
    zone: string | null;
    address: string | null;
    location: LatLng | null;
    customerName: string | null;
    customerPhone: string | null;
    notes: string | null;
  };
  money: {
    /** Lo que gana por el domicilio (lo paga el restaurante). */
    fee: number;
    /** Lo que le cobra al cliente, si hay que cobrar. */
    collect: number | null;
    method: string | null;
    /** El restaurante dijo que paga con datáfono: lo recoge allá. */
    needsDatafono: boolean;
  };
  /** Un encargo: lo que pidió el restaurante, tal cual. */
  errandText: string | null;
  /** Es el pedido al que le toca (su parada es la primera de la ruta). Solo en ese hay botones: la
   *  ruta manda, no el domiciliario. Un encargo no tiene paradas y siempre se puede cerrar. */
  current: boolean;
  actions: AppAction[];
};

/** Una parada de la ruta, para decirle qué sigue y en qué orden. */
export type AppStep = {
  key: string;
  kind: TurnStop["tipo"];
  /** Del pedido; `null` en un regreso al restaurante. */
  tripId: number | null;
  /** «Recoge A-08 en Donde Lucho», «Entrega A-07 (El Caney)»: sin dirección del cliente. */
  text: string;
};

export type AppDebt = {
  /** Cualquiera de los del grupo: cierra a todos juntos. */
  id: number;
  reason: ReturnDebtReason;
  label: string;
  restaurant: string;
  /** «A-07 y A-08». */
  codes: string;
  /** Va en la ruta: es una parada con su lugar. */
  inRoute: boolean;
  /** Es su turno (primera parada) o no tiene nada más por hacer: solo entonces se cierra. */
  canClose: boolean;
};

export type AppHome = {
  courier: { id: number; name: string; photo: string | null; status: "available" | "busy" | "paused" | "offline" };
  gps: { updatedAt: string | null; moving: boolean | null };
  /** En el orden de su ruta: el primero es el de ahora. */
  trips: AppTrip[];
  /** Lo que le falta, parada por parada y en orden: la primera es lo que hace ahora. */
  steps: AppStep[];
  debts: AppDebt[];
  now: string;
};

function tripView(
  row: { trip: typeof trips.$inferSelect; assignment: typeof assignments.$inferSelect; restaurant: { phone: string | null; detail: string | null } | null },
  route: readonly TurnStop[],
): AppTrip {
  const { trip, assignment } = row;
  const phase = tripPhase({ ...assignment, status: trip.status });
  const kind = trip.kind;
  const customer = revealsCustomer(phase) || kind === "errand";
  const since = phaseSince({ ...assignment, status: trip.status });
  const collects = needsCollection(trip);
  const current = kind === "errand" ? phase !== "delivered" && phase !== "cancelled" : tripInTurn(route, trip.id);
  return {
    id: trip.id,
    code: trip.code,
    kind,
    phase,
    phaseLabel: APP_PHASE[phase].label,
    tone: APP_PHASE[phase].tone,
    since: since?.toISOString() ?? null,
    waiting: assignment.notifiedAt === null,
    pickup: {
      restaurant: trip.originRestaurantName,
      address: trip.pickupAddress,
      detail: row.restaurant?.detail ?? null,
      location: trip.pickupLocation ?? null,
      phone: row.restaurant?.phone ?? null,
      readyAt: trip.readyAt?.toISOString() ?? null,
    },
    delivery: {
      zone: trip.deliveryZone,
      address: customer ? trip.deliveryAddress : null,
      location: customer ? (trip.deliveryLocation ?? null) : null,
      customerName: customer ? trip.customerName : null,
      customerPhone: customer ? trip.customerPhone : null,
      notes: customer ? trip.notes : null,
    },
    money: {
      fee: trip.deliveryFee,
      collect: collects ? (trip.valueToCollect ?? null) : null,
      method: collects ? trip.paymentMethod : null,
      needsDatafono: trip.paymentMethod === "datafono",
    },
    errandText: kind === "errand" ? trip.notes : null,
    current,
    actions: current ? appActionsFor(phase, kind) : [],
  };
}

/** Los pedidos abiertos del domiciliario en el orden de su ruta; el resto, por asignación. */
export async function courierAppTrips(courierId: number, knownRoute?: CourierRouteStop[]): Promise<AppTrip[]> {
  const [rows, route] = await Promise.all([
    db
      .select({ trip: trips, assignment: assignments, restaurantPhone: restaurants.phone, restaurantDetail: restaurants.pickupDetail })
      .from(assignments)
      .innerJoin(trips, eq(trips.id, assignments.tripId))
      .leftJoin(restaurants, eq(restaurants.id, trips.restaurantId))
      .where(and(eq(assignments.courierId, courierId), openTripCondition()))
      .orderBy(asc(assignments.assignedAt)),
    knownRoute ?? knownCourierRoute(courierId),
  ]);
  const position = new Map<number, number>();
  route.forEach((s, i) => {
    if (s.tipo !== "B" && !position.has(s.pedido)) position.set(s.pedido, i);
  });
  const views = rows.map((r) => tripView({ trip: r.trip, assignment: r.assignment, restaurant: { phone: r.restaurantPhone, detail: r.restaurantDetail } }, route));
  // Lo que la ruta conoce, en su orden; lo demás (un encargo, un pedido que espera) al final, por asignación.
  return views
    .map((v, i) => ({ v, at: position.get(v.id) ?? Number.MAX_SAFE_INTEGER, i }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map((x) => x.v);
}

/** Lo que le falta devolver a los restaurantes (datáfono, plata, pedido), agrupado como la ruta. */
export async function courierAppDebts(courierId: number, route: readonly TurnStop[]): Promise<AppDebt[]> {
  const stops = (await openReturnStops([courierId])).get(courierId) ?? [];
  return stops.map((s) => ({
    id: s.id,
    reason: s.reason,
    label: DEBT_REASON_LABEL[s.reason],
    restaurant: s.restaurantName,
    codes: s.codes,
    inRoute: route.some((r) => r.tipo === "B" && s.debtIds.includes(r.pedido)),
    canClose: debtFree(route, s.debtIds),
  }));
}

/** Las paradas que le faltan, en el orden de la ruta. */
export function courierAppSteps(route: readonly CourierRouteStop[]): AppStep[] {
  return route.map((s) => ({ key: `${s.tipo}:${s.pedido}`, kind: s.tipo, tripId: s.tipo === "B" ? null : s.pedido, text: routeLineText(s.line) }));
}

export async function courierAppHome(courierId: number): Promise<AppHome | null> {
  const [courier] = await db.select().from(couriers).where(and(eq(couriers.id, courierId), eq(couriers.active, true))).limit(1);
  if (!courier) return null;
  // La ruta se arma una vez: de ella salen el pedido que le toca, las paradas y los pendientes.
  const route = await knownCourierRoute(courierId);
  const [tripList, debts] = await Promise.all([courierAppTrips(courierId, route), courierAppDebts(courierId, route)]);
  return {
    courier: { id: courier.id, name: courier.name, photo: courier.photo, status: courier.status },
    gps: { updatedAt: courier.locationUpdatedAt?.toISOString() ?? null, moving: courier.locationMoving },
    trips: tripList,
    steps: courierAppSteps(route),
    debts,
    now: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Finanzas
// ---------------------------------------------------------------------------

export type AppFinanceLine = {
  code: string;
  at: string;
  /** Lo que generó: el domicilio más el recargo del datáfono, o lo cobrado de un cancelado. */
  amount: number;
  kind: "entregado" | "cancelado";
};

export type AppFinance = {
  /** La jornada que se mira (YYYY-MM-DD) y su semana. */
  day: string;
  week: { start: string; end: string };
  today: { total: number; trips: number; lines: AppFinanceLine[] };
  /** De lunes a domingo, con el día de hoy marcado. */
  days: { date: string; label: string; total: number; trips: number; today: boolean }[];
  weekTotal: { total: number; trips: number };
  month: { total: number; trips: number };
  agencyRate: number;
  /** Lo que le toca a la agencia de la semana (su parte del generado, con los ajustes de la central). */
  agencyShare: number;
  adjustments: { id: number; reason: string; amount: number }[];
  dues: { status: DuesStatus; deadline: string; paidAt: string | null };
};

/** Lo que generó el domiciliario entre dos instantes, viaje por viaje (entregados y cancelados con cobro). */
async function earnings(courierId: number, from: Date, to: Date): Promise<(AppFinanceLine & { instant: Date })[]> {
  const [delivered, cancelled] = await Promise.all([
    db
      .select({ code: trips.code, at: assignments.deliveredAt, amount: sql<number>`${trips.deliveryFee} + ${trips.datafonoSurcharge}` })
      .from(assignments)
      .innerJoin(trips, eq(trips.id, assignments.tripId))
      .where(and(eq(assignments.courierId, courierId), eq(trips.status, "delivered"), isNotNull(assignments.deliveredAt), gte(assignments.deliveredAt, from), lt(assignments.deliveredAt, to))),
    db
      .select({ code: trips.code, at: trips.cancelledAt, amount: sql<number>`${trips.cancelFee}` })
      .from(assignments)
      .innerJoin(trips, eq(trips.id, assignments.tripId))
      .where(and(eq(assignments.courierId, courierId), eq(trips.status, "cancelled"), isNotNull(trips.cancelFee), isNotNull(trips.cancelledAt), gte(trips.cancelledAt, from), lt(trips.cancelledAt, to))),
  ]);
  const lines = [
    ...delivered.map((r) => ({ code: r.code, instant: r.at!, amount: Number(r.amount) || 0, kind: "entregado" as const })),
    ...cancelled.map((r) => ({ code: r.code, instant: r.at!, amount: Number(r.amount) || 0, kind: "cancelado" as const })),
  ];
  return lines.sort((a, b) => b.instant.getTime() - a.instant.getTime()).map((l) => ({ code: l.code, at: l.instant.toISOString(), amount: l.amount, kind: l.kind, instant: l.instant }));
}

const sum = (lines: { amount: number }[]) => lines.reduce((total, l) => total + l.amount, 0);

/**
 * Lo que ve en «Finanzas»: lo de hoy viaje por viaje, la semana por día, el mes
 * y lo que le toca a la agencia, con lo mismo que cuenta Finanzas en el portal.
 * El mes es el calendario del día que se mira.
 */
export async function courierAppFinance(courierId: number, now = new Date()): Promise<AppFinance> {
  const day = bogotaDate(now);
  const week = weekRange(day);
  const monthFirst = `${day.slice(0, 7)}-01`;
  // Del primer día del mes o el lunes de la semana, lo que quede antes: una sola consulta para todo.
  const from = dayStart(monthFirst) < week.from ? dayStart(monthFirst) : week.from;
  const [lines, adjustments, [paid]] = await Promise.all([
    earnings(courierId, from, week.to),
    db
      .select({ id: courierAdjustments.id, reason: courierAdjustments.reason, amount: courierAdjustments.amount })
      .from(courierAdjustments)
      .where(and(eq(courierAdjustments.courierId, courierId), eq(courierAdjustments.weekStart, week.start)))
      .orderBy(asc(courierAdjustments.id)),
    db
      .select({ paidAt: courierWeekPayments.paidAt })
      .from(courierWeekPayments)
      .where(and(eq(courierWeekPayments.courierId, courierId), eq(courierWeekPayments.weekStart, week.start)))
      .limit(1),
  ]);

  const byDay = (date: string) => lines.filter((l) => bogotaDate(new Date(l.at)) === date);
  const today = byDay(day);
  const days = week.days.map((d) => {
    const own = byDay(d.date);
    return { date: d.date, label: DAY_NAMES[d.index], total: sum(own), trips: own.length, today: d.date === day };
  });
  const inWeek = lines.filter((l) => new Date(l.at) >= week.from && new Date(l.at) < week.to);
  const inMonth = lines.filter((l) => bogotaDate(new Date(l.at)).startsWith(day.slice(0, 7)));
  const weekSum = sum(inWeek);
  const adjusted = adjustments.reduce((total, a) => total + a.amount, 0);

  return {
    day,
    week: { start: week.start, end: week.end },
    today: { total: sum(today), trips: today.length, lines: today.map(({ code, at, amount, kind }) => ({ code, at, amount, kind })) },
    days,
    weekTotal: { total: weekSum, trips: inWeek.length },
    month: { total: sum(inMonth), trips: inMonth.length },
    agencyRate: AGENCY_RATE,
    agencyShare: Math.round(weekSum * AGENCY_RATE) + adjusted,
    adjustments,
    dues: {
      status: duesStatus(week.start, Boolean(paid), now),
      deadline: duesDeadline(week.start).toISOString(),
      paidAt: paid?.paidAt.toISOString() ?? null,
    },
  };
}
