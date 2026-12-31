import { createHash, randomBytes, randomInt } from "node:crypto";

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";

import { hashPassword } from "../auth/password";
import { AGENCY_RATE } from "../domain/courier-day-report";
import { appActionsFor, appActionsOutOfTurn, APP_PHASE, debtFree, deliveryPlace, needsCollection, revealsCustomer, tripInTurn, type AppAction, type AppTone, type TurnStop } from "../domain/courier-app";
import { isBeforePickup, phaseSince, tripPhase, type TripPhase } from "../domain/phase";
import { TIMING, travelMinutes, type StepTiming } from "../domain/courier-timing";
import { routeLineText } from "../domain/route";
import { isMovable, type StopEta } from "../domain/route-edit";
import { DEBT_REASON_LABEL, type ReturnDebtReason } from "../domain/return-debts";
import { duesDeadline, duesStatus, type DuesStatus } from "../domain/weekly-dues";
import { bogotaDate, dayStart, DAY_NAMES, weekRange } from "../domain/week";
import { db } from "./client";
import { courierRoute, openReturnStops, type CourierRouteStop } from "./courier-route";
import { getFinanceConfig } from "./finance";
import { recentCourierNotices, type CourierNotice } from "./courier-push";
import { courierRouteEtas, routeEditState } from "./route-edit";
import { getServiceSchedule } from "./service-hours";
import { assignments, courierAdjustments, dispatchOffers, courierAppAccounts, courierAppLinks, courierAppSessions, courierWeekPayments, couriers, restaurants, trips } from "./schema";
import { openTripCondition, returnTripToDispatch } from "./trip-lifecycle";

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

/**
 * Crea la cuenta (sin clave: entra con el enlace que le llega por WhatsApp) o
 * cambia si la app le reemplaza a WhatsApp. Con `password` también guarda una
 * clave, para las cuentas de antes del enlace.
 */
export async function setCourierAppAccess(input: { courierId: number; password?: string; replacesWhatsapp?: boolean }): Promise<CourierAppAccount> {
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const changes = {
    ...(passwordHash ? { passwordHash, passwordSetAt: new Date() } : {}),
    ...(input.replacesWhatsapp === undefined ? {} : { replacesWhatsapp: input.replacesWhatsapp }),
  };
  const insert = db.insert(courierAppAccounts).values({ courierId: input.courierId, passwordHash, replacesWhatsapp: input.replacesWhatsapp ?? true });
  // Sin nada que cambiar, la cuenta que ya existe se queda como está.
  if (!Object.keys(changes).length) await insert.onConflictDoNothing();
  else await insert.onConflictDoUpdate({ target: courierAppAccounts.courierId, set: changes });
  return (await courierAppAccount(input.courierId))!;
}

/** Quita el acceso: vuelve a WhatsApp como antes (sus sesiones se cierran con la cuenta, en el portal). */
export async function removeCourierAppAccess(courierId: number): Promise<boolean> {
  const rows = await db.delete(courierAppAccounts).where(eq(courierAppAccounts.courierId, courierId)).returning({ id: courierAppAccounts.courierId });
  return rows.length > 0;
}

/**
 * Los domiciliarios cuyos pedidos van por la app: con cuenta, con «reemplaza a
 * WhatsApp» y con la app ya abierta en algún celular. Mientras no ha tocado el
 * enlace, WhatsApp sigue como siempre: un pedido no se le puede quedar en un
 * aviso corto que no sabe abrir.
 */
export async function couriersUsingApp(courierIds: number[], now = new Date()): Promise<Set<number>> {
  if (!courierIds.length) return new Set();
  const rows = await db
    .selectDistinct({ id: courierAppAccounts.courierId })
    .from(courierAppAccounts)
    .innerJoin(courierAppSessions, and(eq(courierAppSessions.courierId, courierAppAccounts.courierId), gte(courierAppSessions.expiresAt, now)))
    .where(and(inArray(courierAppAccounts.courierId, courierIds), eq(courierAppAccounts.replacesWhatsapp, true)));
  return new Set(rows.map((r) => r.id));
}

export async function courierUsesApp(courierId: number): Promise<boolean> {
  return (await couriersUsingApp([courierId])).has(courierId);
}

// ---------------------------------------------------------------------------
// El enlace de acceso
// ---------------------------------------------------------------------------

/** Cuánto sirve un enlace sin tocar. Uno por WhatsApp se abre casi enseguida; un día basta. */
export const APP_LINK_TTL_MS = 24 * 60 * 60_000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Cuántos códigos equivocados aguanta un enlace antes de dejar de servir: 5 de un millón de posibles. */
export const APP_CODE_MAX_ATTEMPTS = 5;

const hashCode = (courierId: number, code: string) => createHash("sha256").update(`${courierId}:${code}`).digest("hex");

/**
 * Un enlace nuevo para que el domiciliario entre a la app: crea la cuenta si no
 * la tenía y anula los enlaces anteriores sin usar. Devuelve el enlace y un
 * código de 6 números para escribirlo en la app instalada (los dos sirven una
 * sola vez y para el mismo acceso); solo existen aquí, en la base van sus hashes.
 * Quien lo manda arma `<portal>/m/entrar?t=<token>`.
 */
export async function createCourierAppLinkWithCode(courierId: number, now = new Date()): Promise<{ token: string; code: string }> {
  await setCourierAppAccess({ courierId });
  await db.delete(courierAppLinks).where(and(eq(courierAppLinks.courierId, courierId), isNull(courierAppLinks.usedAt)));
  const token = randomBytes(24).toString("base64url");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.insert(courierAppLinks).values({ courierId, tokenHash: hashToken(token), codeHash: hashCode(courierId, code), expiresAt: new Date(now.getTime() + APP_LINK_TTL_MS) });
  return { token, code };
}

/** Lo mismo, solo con el enlace. */
export async function createCourierAppLink(courierId: number, now = new Date()): Promise<string> {
  return (await createCourierAppLinkWithCode(courierId, now)).token;
}

/**
 * Entrar con el número y el código de 6 números que venía con el enlace. Es el
 * mismo acceso que el enlace: se gasta una vez, vence igual, y si se usa uno ya
 * no sirve el otro. Con 5 códigos equivocados el enlace deja de servir y hay que
 * pedir otro (no se puede probar un millón de códigos). `null` si el número no es
 * de un domiciliario, no hay enlace vigente, el código no es o ya se agotaron los intentos.
 */
export async function consumeCourierAppCode(phone: string, code: string, now = new Date()): Promise<{ id: number; name: string } | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const found = await findCourierForAppLogin(phone);
  if (!found) return null;
  const courierId = found.courier.id;
  const [link] = await db
    .select({ id: courierAppLinks.id })
    .from(courierAppLinks)
    .where(and(eq(courierAppLinks.courierId, courierId), isNull(courierAppLinks.usedAt), gte(courierAppLinks.expiresAt, now), isNotNull(courierAppLinks.codeHash)))
    .orderBy(desc(courierAppLinks.createdAt))
    .limit(1);
  if (!link) return null;
  // Una sola sentencia: el código correcto, con intentos disponibles, y sin usar.
  const [used] = await db
    .update(courierAppLinks)
    .set({ usedAt: now })
    .where(and(eq(courierAppLinks.id, link.id), isNull(courierAppLinks.usedAt), eq(courierAppLinks.codeHash, hashCode(courierId, code)), lt(courierAppLinks.codeAttempts, APP_CODE_MAX_ATTEMPTS)))
    .returning({ id: courierAppLinks.id });
  if (!used) {
    await db
      .update(courierAppLinks)
      .set({ codeAttempts: sql`${courierAppLinks.codeAttempts} + 1` })
      .where(and(eq(courierAppLinks.id, link.id), isNull(courierAppLinks.usedAt)));
    return null;
  }
  return { id: found.courier.id, name: found.courier.name };
}

/**
 * Gasta el enlace: devuelve al domiciliario al que pertenece, o `null` si el
 * código no existe, ya se usó, venció o el domiciliario ya no está en la flota.
 * Es una sola sentencia, así que dos toques seguidos no entran los dos.
 */
export async function consumeCourierAppLink(token: string, now = new Date()): Promise<{ id: number; name: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [link] = await db
    .update(courierAppLinks)
    .set({ usedAt: now })
    .where(and(eq(courierAppLinks.tokenHash, hashToken(token)), isNull(courierAppLinks.usedAt), gte(courierAppLinks.expiresAt, now)))
    .returning({ courierId: courierAppLinks.courierId });
  if (!link) return null;
  const [courier] = await db
    .select({ id: couriers.id, name: couriers.name })
    .from(couriers)
    .where(and(eq(couriers.id, link.courierId), eq(couriers.active, true), eq(couriers.simulated, false)));
  return courier ?? null;
}

/** Cuántos celulares tienen abierta su app (el enlace de WhatsApp solo se manda a quien no la tiene). */
export async function courierHasAppSession(courierId: number, now = new Date()): Promise<boolean> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(courierAppSessions)
    .where(and(eq(courierAppSessions.courierId, courierId), gte(courierAppSessions.expiresAt, now)));
  return (row?.n ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Cancelar un pedido
// ---------------------------------------------------------------------------

/**
 * El domiciliario no va a hacer el pedido («Cancelar pedido» en la app): si
 * todavía no lo recogió, vuelve a despacho para que el engine se lo dé a otra
 * moto, y queda anotado que esta no lo quiso (`dispatch_offers` con
 * `rejected`), para no devolvérselo. Con el pedido ya recogido no se suelta:
 * devuelve `picked` y lo resuelve la central.
 */
export async function declineTrip(courierId: number, tripId: number): Promise<"returned" | "picked" | "gone"> {
  const returned = await returnTripToDispatch(tripId);
  if (!returned) {
    const [still] = await db
      .select({ pickedUpAt: assignments.pickedUpAt })
      .from(assignments)
      .where(and(eq(assignments.tripId, tripId), eq(assignments.courierId, courierId)));
    return still?.pickedUpAt ? "picked" : "gone";
  }
  const now = new Date();
  await db.insert(dispatchOffers).values({ tripId, courierId, rank: 0, offeredAt: now, expiresAt: now, respondedAt: now, outcome: "rejected" });
  return "returned";
}

/** Las motos que ya cancelaron este pedido: el engine no se lo vuelve a dar. */
export async function couriersWhoDeclined(tripId: number): Promise<Set<number>> {
  const rows = await db
    .select({ courierId: dispatchOffers.courierId })
    .from(dispatchOffers)
    .where(and(eq(dispatchOffers.tripId, tripId), eq(dispatchOffers.outcome, "rejected")));
  return new Set(rows.map((r) => r.courierId));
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
    readyAt: string | null;
    /** El WhatsApp del restaurante, para llamarlo o escribirle (demoras, el local cerrado). */
    phone: string | null;
  };
  delivery: {
    /** El barrio o la zona: lo único que ve antes de recoger. */
    zone: string | null;
    /** Solo el texto «dirección, barrio» para saber a dónde va el pedido: sin cliente, teléfono, notas ni punto.
     *  Lo ve desde el principio; `address` y lo demás siguen saliendo solo al recoger. */
    place: string | null;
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
    /** Marcó el botón «Datáfono»: el pedido lleva el recargo y Finanzas lo suma a su domicilio. */
    datafono: boolean;
    /** Lo que suma a su domicilio si lo marca (`settings.finance_config`); 0 = sin recargo, y el botón no sale. */
    datafonoFee: number;
  };
  /** La nota que él mismo le puso al pedido. */
  courierNote: string | null;
  /** Un encargo: lo que pidió el restaurante, tal cual. */
  errandText: string | null;
  /** Es el pedido al que le toca (su parada es la primera de la ruta). Solo en ese hay botones: la
   *  ruta manda, no el domiciliario. Los demás solo traen «Cancelar pedido» si aún no los recogió. Un encargo no tiene paradas y siempre se puede cerrar. */
  current: boolean;
  actions: AppAction[];
  /** El reloj de la parada de ahora: a qué hora debe estar allá y los minutos de viaje desde
   *  donde está (domain/courier-timing.ts). Null en un encargo o sin hora. */
  timing: StepTiming | null;
};

/** Una parada de la ruta, para decirle qué sigue y en qué orden. */
export type AppStep = {
  key: string;
  kind: TurnStop["tipo"];
  /** Del pedido; `null` en un regreso al restaurante. */
  tripId: number | null;
  /** «Recoge A-08 en Donde Lucho», «Entrega A-07 (El Caney)»: sin dirección del cliente. */
  text: string;
  /** Se puede mover en «Ruta»: recoger, entregar o regresar al restaurante. */
  movable: boolean;
  /** Recoger: cuándo está lista la comida y qué se le prometió al restaurante (ISO). */
  readyAt: string | null;
  promisedAt: string | null;
  /** A qué hora llegaría en este orden (ISO), cuánto esperaría la comida y cuántos minutos
   *  después de lo prometido (positivo: tarde). Nulo sin GPS o sin punto. */
  eta: { arriveAt: string; waitMin: number; lateMin: number | null } | null;
};

/** El orden de la ruta: si lo cambió él y a qué hora terminaría. */
export type AppRouteInfo = {
  /** El orden de ahora es el suyo, no el sugerido. */
  edited: boolean;
  /** Las paradas del sugerido, para «Volver a la sugerida»; nulo si sigue el sugerido. */
  suggested: { tipo: TurnStop["tipo"]; pedido: number }[] | null;
  endsAt: string | null;
  /** Con qué se midió: por calle o en línea recta × 1,3. */
  source: "calle" | "linea_recta";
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
  courier: { id: number; name: string; /** Su número de WhatsApp, como lo tiene la central. */ phone: string; photo: string | null; status: "available" | "busy" | "paused" | "offline"; /** Pidió desconectarse: termina lo que lleva y no recibe más. */ endingShift: boolean };
  gps: { updatedAt: string | null; moving: boolean | null };
  /** En el orden de su ruta: el primero es el de ahora. */
  trips: AppTrip[];
  /** Lo que le falta, parada por parada y en orden: la primera es lo que hace ahora. */
  steps: AppStep[];
  route: AppRouteInfo;
  debts: AppDebt[];
  /** Lo que se le avisó en el último día (cancelaciones, cambios, «comida lista», la central…), el más nuevo primero. */
  notices: CourierNotice[];
  now: string;
};

function tripView(
  row: { trip: typeof trips.$inferSelect; assignment: typeof assignments.$inferSelect; restaurant: { detail: string | null; phone?: string | null } | null },
  route: readonly TurnStop[],
  position: LatLng | null = null,
  datafonoFee = 0,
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
      readyAt: trip.readyAt?.toISOString() ?? null,
      phone: row.restaurant?.phone ?? null,
    },
    delivery: {
      zone: trip.deliveryZone,
      place: kind === "delivery" ? deliveryPlace(trip.deliveryAddress, trip.deliveryZone) : null,
      address: customer ? trip.deliveryAddress : null,
      location: customer ? (trip.deliveryLocation ?? null) : null,
      customerName: customer ? trip.customerName : null,
      // El teléfono del cliente se ve siempre, también antes de recoger (para avisarle o confirmar la entrega).
      customerPhone: trip.customerPhone,
      notes: customer ? trip.notes : null,
    },
    money: {
      fee: trip.deliveryFee,
      collect: collects ? (trip.valueToCollect ?? null) : null,
      method: collects ? trip.paymentMethod : null,
      needsDatafono: trip.paymentMethod === "datafono",
      datafono: trip.datafonoSurcharge > 0,
      datafonoFee,
    },
    courierNote: assignment.courierNote,
    errandText: kind === "errand" ? trip.notes : null,
    current,
    actions: current ? appActionsFor(phase, kind) : appActionsOutOfTurn(phase, kind),
    timing: stepTiming(trip, assignment, phase, position, since),
  };
}

/**
 * La hora a la que tiene que estar en la parada de ahora y cuánto le falta de
 * viaje. Para recoger, lo que se le prometió al restaurante (o, sin promesa,
 * cuándo está lista la comida). Para entregar no hay promesa: desde que
 * recogió, el viaje del restaurante al cliente más un margen para entregar.
 */
function stepTiming(trip: typeof trips.$inferSelect, assignment: typeof assignments.$inferSelect, phase: TripPhase, position: LatLng | null, since: Date | null): StepTiming | null {
  if (trip.kind === "errand") return null;
  const minutesTo = (to: LatLng | null | undefined) => (position && to ? Math.round(travelMinutes(position, to) * 10) / 10 : null);
  if (isBeforePickup(phase)) {
    const target = trip.promisedPickupAt ?? trip.readyAt;
    return {
      stop: "pickup",
      target: target?.toISOString() ?? null,
      travelMin: minutesTo(trip.pickupLocation),
      since: since?.toISOString() ?? null,
      arrivedAt: phase === "at_pickup" ? (assignment.atPickupAt?.toISOString() ?? null) : null,
      waitingSince: null,
    };
  }
  if (phase === "carrying" || phase === "at_delivery" || phase === "waiting_customer") {
    const direct = trip.pickupLocation && trip.deliveryLocation ? travelMinutes(trip.pickupLocation, trip.deliveryLocation) : null;
    const target = assignment.pickedUpAt && direct !== null ? new Date(assignment.pickedUpAt.getTime() + (direct + TIMING.deliveryAllowanceMin) * 60_000) : null;
    return {
      stop: "delivery",
      target: target?.toISOString() ?? null,
      travelMin: minutesTo(trip.deliveryLocation),
      since: since?.toISOString() ?? null,
      arrivedAt: phase === "at_delivery" ? (assignment.atDeliveryAt?.toISOString() ?? null) : null,
      waitingSince: phase === "waiting_customer" ? (assignment.customerWaitAt?.toISOString() ?? null) : null,
    };
  }
  return null;
}

/** Los pedidos abiertos del domiciliario en el orden de su ruta; el resto, por asignación. */
export async function courierAppTrips(courierId: number, knownRoute?: CourierRouteStop[], at?: LatLng | null): Promise<AppTrip[]> {
  const [rows, route, [me], finance] = await Promise.all([
    db
      .select({ trip: trips, assignment: assignments, restaurantDetail: restaurants.pickupDetail, restaurantPhone: restaurants.phone })
      .from(assignments)
      .innerJoin(trips, eq(trips.id, assignments.tripId))
      .leftJoin(restaurants, eq(restaurants.id, trips.restaurantId))
      .where(and(eq(assignments.courierId, courierId), openTripCondition()))
      .orderBy(asc(assignments.assignedAt)),
    knownRoute ?? courierRoute(courierId),
    at !== undefined ? Promise.resolve([at]) : db.select({ lat: couriers.lat, lng: couriers.lng }).from(couriers).where(eq(couriers.id, courierId)).limit(1),
    getFinanceConfig(),
  ]);
  // Sin posición no se calcula el viaje: el reloj dice solo la hora.
  const here = me && me.lat !== null && me.lng !== null ? { lat: me.lat, lng: me.lng } : null;
  const position = new Map<number, number>();
  route.forEach((s, i) => {
    if (s.tipo !== "B" && !position.has(s.pedido)) position.set(s.pedido, i);
  });
  const views = rows.map((r) => tripView({ trip: r.trip, assignment: r.assignment, restaurant: { detail: r.restaurantDetail, phone: r.restaurantPhone } }, route, here, finance.datafonoSurcharge));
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

/** Las paradas que le faltan, en el orden de la ruta, con la hora a la que llegaría a cada una. */
export function courierAppSteps(route: readonly CourierRouteStop[], etas: Map<string, StopEta> = new Map(), promised: Map<number, Date | null> = new Map()): AppStep[] {
  return route.map((s) => {
    const key = `${s.tipo}:${s.pedido}`;
    const eta = etas.get(key);
    const pickup = s.line.tipo === "R" ? s.line : null;
    return {
      key,
      kind: s.tipo,
      tripId: s.tipo === "B" ? null : s.pedido,
      text: routeLineText(s.line),
      movable: isMovable(s),
      readyAt: pickup?.readyAt ? new Date(pickup.readyAt).toISOString() : null,
      promisedAt: s.tipo === "R" ? (promised.get(s.pedido)?.toISOString() ?? null) : null,
      eta: eta?.arriveAt ? { arriveAt: eta.arriveAt.toISOString(), waitMin: Math.round(eta.waitMin), lateMin: eta.lateMin } : null,
    };
  });
}

export async function courierAppHome(courierId: number): Promise<AppHome | null> {
  const [courier] = await db.select().from(couriers).where(and(eq(couriers.id, courierId), eq(couriers.active, true))).limit(1);
  if (!courier) return null;
  // La ruta se arma una vez: de ella salen el pedido que le toca, las paradas y los pendientes.
  const route = await courierRoute(courierId);
  // La ruta y la posición se cargan una vez y sirven para todo: la app pregunta cada 4 s.
  const here = courier.lat !== null && courier.lng !== null ? { lat: courier.lat, lng: courier.lng } : null;
  const [tripList, debts, timed, editState, notices] = await Promise.all([
    courierAppTrips(courierId, route, here),
    courierAppDebts(courierId, route),
    courierRouteEtas(courierId, undefined, new Date(), { known: route, start: here }),
    routeEditState(courierId, route),
    recentCourierNotices(courierId),
  ]);
  // Que la app le traiga el pedido es que lo vio: el aviso por WhatsApp de respaldo (`sendMissedOrderPointers`) ya no
  // hace falta, y el recordatorio de «no ha leído el pedido» tampoco.
  if (tripList.length) {
    await db
      .update(assignments)
      .set({ readAt: new Date() })
      .where(and(eq(assignments.courierId, courierId), isNull(assignments.readAt), isNotNull(assignments.notifiedAt), isNull(assignments.deliveredAt), inArray(assignments.tripId, tripList.map((t) => t.id))));
  }
  return {
    courier: { id: courier.id, name: courier.name, phone: courier.phone, photo: courier.photo, status: courier.status, endingShift: courier.shiftEndingAt !== null },
    gps: { updatedAt: courier.locationUpdatedAt?.toISOString() ?? null, moving: courier.locationMoving },
    trips: tripList,
    steps: courierAppSteps(route, timed.etas, timed.promised),
    route: { edited: editState.edited, suggested: editState.suggested, endsAt: timed.endsAt?.toISOString() ?? null, source: timed.source },
    debts,
    notices,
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

// ---------------------------------------------------------------------------
// Historial del día
// ---------------------------------------------------------------------------

/** Cómo terminó un servicio de hoy: entregado, en portería, devuelto sin entregar o cancelado. */
export type HistoryStatus = "delivered" | "gate" | "undelivered" | "cancelled";

/** Un servicio ya cerrado de la jornada, para la pestaña «Historial» de la app. */
export type AppHistoryItem = {
  id: number;
  code: string;
  restaurant: string;
  customerName: string | null;
  /** El número del cliente, solo de lo que entregó. */
  customerPhone: string | null;
  deliveryAddress: string;
  /** Lo que ganó con este servicio: el domicilio (con el recargo del datáfono) si lo entregó, el cobro de cancelación si lo cancelaron con cobro, 0 si no. */
  deliveryFee: number;
  /** Lo que cobró al cliente; nulo si ya venía pagado o no llegó a cobrarlo. */
  collectAmount: number | null;
  paymentMethod: "efectivo" | "datafono" | "transferencia" | null;
  status: HistoryStatus;
  /** Cuándo se cerró (ISO). */
  at: string;
  notes: string | null;
  /** La nota que él mismo le puso. */
  courierNote: string | null;
};

/** Guarda (o quita, con `null`) su nota en un pedido suyo, abierto o ya cerrado. `false` si no es suyo. */
export async function saveCourierNote(courierId: number, tripId: number, note: string | null): Promise<boolean> {
  const saved = await db
    .update(assignments)
    .set({ courierNote: note })
    .where(and(eq(assignments.tripId, tripId), eq(assignments.courierId, courierId)))
    .returning({ id: assignments.id });
  return saved.length > 0;
}

/**
 * Los servicios de este domiciliario que se cerraron en la jornada de `now` (la misma de «Finanzas»,
 * con el corte a la 1:30 a. m.): entregados, dejados en portería, devueltos porque el cliente no
 * contestó y cancelados. El más reciente primero. Lo que no llegó a recoger no enseña al cliente
 * ni su dirección exacta, igual que en «Pedidos».
 */
export async function courierAppHistory(courierId: number, now = new Date()): Promise<AppHistoryItem[]> {
  const from = dayStart(bogotaDate(now));
  const to = new Date(from.getTime() + 24 * 60 * 60_000);
  const rows = await db
    .select({ trip: trips, assignment: assignments })
    .from(assignments)
    .innerJoin(trips, eq(trips.id, assignments.tripId))
    .where(
      and(
        eq(assignments.courierId, courierId),
        or(
          and(eq(trips.status, "delivered"), gte(assignments.deliveredAt, from), lt(assignments.deliveredAt, to)),
          and(eq(trips.status, "cancelled"), gte(trips.cancelledAt, from), lt(trips.cancelledAt, to)),
          and(inArray(trips.status, ["assigned", "en_route"]), gte(assignments.undeliveredAt, from), lt(assignments.undeliveredAt, to)),
        ),
      ),
    );

  const items = rows.map(({ trip, assignment }): AppHistoryItem => {
    const status: HistoryStatus = trip.status === "delivered" ? (assignment.deliveryPlace === "gate" ? "gate" : "delivered") : trip.status === "cancelled" ? "cancelled" : "undelivered";
    const at = (status === "cancelled" ? trip.cancelledAt : status === "undelivered" ? assignment.undeliveredAt : assignment.deliveredAt)!;
    const delivered = status === "delivered" || status === "gate";
    // Un pedido que nunca recogió no le enseña quién es el cliente (la regla de «Pedidos»); uno que entregó, sí.
    const seen = delivered || assignment.pickedUpAt !== null || trip.kind === "errand";
    const collects = delivered && needsCollection(trip);
    return {
      id: trip.id,
      code: trip.code,
      restaurant: trip.originRestaurantName,
      customerName: seen ? trip.customerName : null,
      customerPhone: delivered ? trip.customerPhone : null,
      deliveryAddress: seen ? trip.deliveryAddress : (trip.deliveryZone ?? "Sin recoger"),
      deliveryFee: delivered ? trip.deliveryFee + trip.datafonoSurcharge : status === "cancelled" ? (trip.cancelFee ?? 0) : 0,
      collectAmount: collects ? (trip.valueToCollect ?? null) : null,
      paymentMethod: collects ? trip.paymentMethod : null,
      status,
      at: at.toISOString(),
      notes: seen ? trip.notes : null,
      courierNote: assignment.courierNote,
    };
  });
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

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
  const [lines, adjustments, [paid], schedule] = await Promise.all([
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
    getServiceSchedule(),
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
      status: duesStatus(week.start, Boolean(paid), now, schedule),
      deadline: duesDeadline(week.start, schedule).toISOString(),
      paidAt: paid?.paidAt.toISOString() ?? null,
    },
  };
}
