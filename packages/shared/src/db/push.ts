import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";

import {
  advisorQueryLateMessage,
  ALERT_TTL_S,
  CHAT_HELP_COOLDOWN_MIN,
  chatHelpMessage,
  courierEmergencyMessage,
  courierGpsLostMessage,
  courierSilentMessage,
  customerNoAnswerMessage,
  datafonoClosingMessage,
  datafonoLateMessage,
  debtClaimMessage,
  deliveryStalledMessage,
  isFresh,
  pickupLateMessage,
  PICKUP_PUSH_EXTRA_MIN,
  pushTopic,
  TAKEOVER_REASON,
  tripBlockage,
  unassignedAlertAt,
  unassignedMessage,
  type PushMessage,
  type TripBlockage,
} from "../domain/alerts";
import { GPS_LOST_NOTICE_MS, STILL_NO_SIGNAL_MS, lostNoticeAfterMs } from "../domain/gps";
import { phaseAlertAt, pickupLateAt, tripPhase } from "../domain/phase";
import { datafonoLateAt, matchRestaurant, type ReturnDebtReason } from "../domain/return-debts";
import { formatClock, isOpen, lastOpening } from "../domain/service-hours";
import { diskAlertLevel, diskAlertMessage, type DiskLevel, type DiskUsage } from "../domain/system-health";
import { getBotConfig } from "./bot-config";
import { courierRoutesFor } from "./courier-route";
import { db } from "./client";
import { listRestaurants } from "./restaurants";
import { openDebtClaims, openReturnDebts } from "./return-debts";
import { getServiceHours, hoursFor } from "./service-hours";
import { diskUsage } from "./system-health";
import {
  assignments,
  conversations,
  couriers,
  engineEvaluations,
  messages,
  portalSessions,
  pushAlertState,
  pushSubscriptions,
  settings,
  trips,
  users,
} from "./schema";

/**
 * Alertas al celular (docs/INTERVENCION-MANUAL.md, «Alertas al celular»).
 *
 * Solo avisa lo que necesita a la central (bloqueos reales y emergencias), no
 * la operación normal: una moto asignada o un pedido que espera moto (mientras
 * está a tiempo) se ven en el tablero y no suenan en el celular. Una moto que
 * no dice que va sí suena: sin eso, el pedido quedaba quieto si nadie miraba
 * el tablero (A-03, 10/12).
 * Naranja (`attention`) pide atención; rojo (`critical`) es una emergencia o un
 * bloqueo grave en la calle. Con el portal cerrado eso lo vigila
 * el tick del bot (`runPushAlerts`, cada 5 s): cada fuente de abajo dice qué
 * cumple hoy su condición, y lo que entra por primera vez se manda como
 * notificación a todos los celulares que activaron las alertas.
 *
 * Para que una alerta nueva del portal llegue también al celular, basta con
 * agregar su fuente a `ALERT_SOURCES`.
 */

type AlertSource<Row> = {
  /** Nombre corto y fijo: se guarda en `push_alert_state.kind`. */
  kind: string;
  /** Lo que hoy cumple la condición de la alerta. */
  current: () => Promise<Row[]>;
  ref: (row: Row) => number;
  /** Cuándo pasó: lo viejo entra en silencio (`isFresh`). */
  at: (row: Row) => Date;
  message: (row: Row) => PushMessage;
};

/** La regla de «pide ayuda» del portal (`needsHelp` en apps/portal/src/lib/chat.ts),
 *  en SQL: escalado por el bot, y lo último no lo escribió la central. */
export function needsHelpCondition() {
  const lastRole = sql`(select ${messages.role} from ${messages}
    where ${messages.conversationId} = ${conversations.id}
    order by ${messages.id} desc limit 1)`;
  return and(
    eq(conversations.botPaused, true),
    sql`${conversations.escalationReason} is distinct from ${TAKEOVER_REASON}`,
    sql`coalesce(${lastRole}, '') <> 'agent'`,
  )!;
}

/** `needsHelpCondition` para el celular: además, sin los mensajes que llegan
 *  justo después de que la central escribió. Si el restaurante o el motorizado
 *  contesta «ok gracias» dentro del enfriamiento, el operador ya está en el
 *  chat y no hace falta avisar; el chat se sigue viendo en el portal. */
export function chatHelpPushCondition() {
  return and(
    needsHelpCondition(),
    sql`not exists (select 1 from ${messages} m
      where m.conversation_id = ${conversations.id} and m.role = 'agent'
        and m.created_at > ${conversations.lastMessageAt} - make_interval(mins => ${CHAT_HELP_COOLDOWN_MIN}))`,
  )!;
}

const chatHelp: AlertSource<{
  id: number;
  phone: string;
  displayName: string | null;
  courierName: string | null;
  restaurantName: string | null;
  reason: string | null;
  lastText: string | null;
  at: Date;
}> = {
  kind: "chat_help",
  current: () =>
    db
      .select({
        id: conversations.id,
        phone: conversations.phone,
        displayName: conversations.displayName,
        // Como en el portal: a un motorizado o restaurante registrado se le ve
        // por su nombre en el sistema, no por su perfil de WhatsApp. Los
        // nombres van con su tabla escritos a mano: en la lista del SELECT
        // Drizzle deja las columnas sin tabla, y dentro de la subconsulta
        // "phone" o "id" serían los de couriers, restaurants o messages.
        courierName: sql<string | null>`(select c.name from couriers c
          where c.active
            and right(regexp_replace(c.phone, '\\D', '', 'g'), 10) = right(regexp_replace(conversations.phone, '\\D', '', 'g'), 10)
          limit 1)`,
        restaurantName: sql<string | null>`(select r.name from restaurants r
          where r.active and r.phone is not null
            and right(regexp_replace(r.phone, '\\D', '', 'g'), 10) = right(regexp_replace(conversations.phone, '\\D', '', 'g'), 10)
          limit 1)`,
        reason: conversations.escalationReason,
        // Lo último que escribió esa persona (no lo que le contestó el bot).
        lastText: sql<string | null>`(select m.text from messages m
          where m.conversation_id = conversations.id and m.role = 'restaurant'
          order by m.id desc limit 1)`,
        at: conversations.lastMessageAt,
      })
      .from(conversations)
      .where(chatHelpPushCondition()),
  ref: (c) => c.id,
  at: (c) => c.at,
  message: (c) => chatHelpMessage({ id: c.id, phone: c.phone, name: c.courierName ?? c.restaurantName ?? c.displayName, reason: c.reason, lastText: c.lastText, at: c.at, courier: c.courierName !== null }),
};

/**
 * El bot le preguntó algo a la central (una dirección que el mapa no ubica,
 * una entrega cerca del borde) y nadie ha respondido: segunda alerta, roja. La
 * primera es `chat_help`. Si la central ya escribió en el chat, la está
 * atendiendo y no suena.
 */
const advisorQueryLate: AlertSource<{ id: number; phone: string; name: string | null; minutes: number; at: Date }> = {
  kind: "advisor_query_late",
  current: async () => {
    const config = await getBotConfig();
    const minutes = config.advisorAlertMinutes;
    const since = sql`(${conversations.draft} -> 'consultaAsesor' ->> 'desde')::timestamptz`;
    const rows = await db
      .select({
        id: conversations.id,
        phone: conversations.phone,
        displayName: conversations.displayName,
        restaurantName: sql<string | null>`(select r.name from restaurants r
          where r.active and r.phone is not null
            and right(regexp_replace(r.phone, '\\D', '', 'g'), 10) = right(regexp_replace(conversations.phone, '\\D', '', 'g'), 10)
          limit 1)`,
        since: sql<Date>`${since}`,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.botPaused, true),
          sql`${conversations.escalationReason} is distinct from ${TAKEOVER_REASON}`,
          sql`jsonb_typeof(${conversations.draft} -> 'consultaAsesor') = 'object'`,
          sql`${since} <= now() - make_interval(mins => ${minutes})`,
          sql`not exists (select 1 from ${messages} m where m.conversation_id = ${conversations.id} and m.role = 'agent' and m.created_at > ${since})`,
        ),
      );
    return rows.map((r) => ({ id: r.id, phone: r.phone, name: r.restaurantName ?? r.displayName, minutes, at: new Date(new Date(r.since).getTime() + minutes * 60_000) }));
  },
  ref: (c) => c.id,
  at: (c) => c.at,
  message: advisorQueryLateMessage,
};

const courierEmergency: AlertSource<{ id: number; name: string; at: Date }> = {
  kind: "courier_emergency",
  // La emergencia se marca desde Flota: la moto queda en «Pausado». El estado
  // no guarda desde cuándo, así que `at` es ahora y `isFresh` lo deja pasar.
  current: async () => {
    // Si el motorizado reportó una novedad por su chat, el bot lo pausa y
    // escala ese chat: ya avisa `chat_help`. Aquí solo la emergencia marcada a
    // mano en Flota, para no mandar dos avisos por lo mismo.
    const rows = await db
      .select({ id: couriers.id, name: couriers.name })
      .from(couriers)
      .where(
        and(
          eq(couriers.active, true),
          eq(couriers.status, "paused"),
          sql`not exists (select 1 from ${conversations}
            where right(regexp_replace(${conversations.phone}, '\\D', '', 'g'), 10) = right(regexp_replace(${couriers.phone}, '\\D', '', 'g'), 10)
              and ${conversations.botPaused}
              and ${conversations.escalationReason} is distinct from ${TAKEOVER_REASON})`,
        ),
      );
    const now = new Date();
    return rows.map((r) => ({ ...r, at: now }));
  },
  ref: (c) => c.id,
  at: (c) => c.at,
  message: (c) => courierEmergencyMessage(c),
};

type TripAlertRow = {
  id: number;
  code: string;
  restaurant: string;
  deliveryAddress: string;
  courierName: string;
  blockage: TripBlockage;
  minutes: number;
};

/** Viajes con moto que se atascaron. Cada tipo de bloqueo es su propia fuente
 *  (su propio `kind`): un viaje que pasa de uno a otro vuelve a avisar. */
function tripBlockages(kind: TripBlockage["kind"], build: (row: TripAlertRow) => PushMessage): AlertSource<TripAlertRow> {
  return {
    kind,
    current: async () => {
      const [config, rows] = await Promise.all([
        getBotConfig(),
        db
          .select({
            id: trips.id,
            code: trips.code,
            restaurant: trips.originRestaurantName,
            deliveryAddress: trips.deliveryAddress,
            courierName: assignments.courierName,
            status: trips.status,
            assignedAt: assignments.assignedAt,
            readyAt: trips.readyAt,
            atPickupAt: assignments.atPickupAt,
            pickedUpAt: assignments.pickedUpAt,
            customerWaitAt: assignments.customerWaitAt,
            undeliveredAt: assignments.undeliveredAt,
            deliveredAt: assignments.deliveredAt,
          })
          .from(trips)
          .innerJoin(assignments, eq(assignments.tripId, trips.id))
          // Un encargo no tiene recogida ni plazos de domicilio: lo sigue la central por su chat.
          .where(and(inArray(trips.status, ["assigned", "en_route"]), eq(trips.kind, "delivery"))),
      ]);
      const now = Date.now();
      // Al celular, la recogida tarde suena `PICKUP_PUSH_EXTRA_MIN` después de
      // ponerse en rojo en el tablero: la moto ya recibió su recordatorio.
      const pushConfig = { ...config, pickupLateMinutes: config.pickupLateMinutes + PICKUP_PUSH_EXTRA_MIN };
      return rows.flatMap((r) => {
        const blockage = tripBlockage(r, pushConfig);
        if (blockage?.kind !== kind || blockage.at.getTime() > now) return [];
        // Ya está en el restaurante: espera la comida, no hay nada que resolver.
        if (kind === "pickup_late" && r.atPickupAt) return [];
        const minutes = kind === "return_late" ? config.returnAlertMinutes : config.deliveryAlertMinutes;
        return [{ id: r.id, code: r.code, restaurant: r.restaurant, deliveryAddress: r.deliveryAddress, courierName: r.courierName, blockage, minutes }];
      });
    },
    ref: (t) => t.id,
    at: (t) => t.blockage.at,
    message: build,
  };
}

/**
 * Un pedido confirmado sigue sin domiciliario pasada su hora
 * (`unassignedAlertAt`): sin motos libres, una entrega sin punto que nadie
 * libre puede tomar, el engine caído o en manual. Antes solo se veía en el
 * tablero; si nadie lo miraba, el pedido se quedaba quieto.
 */
const unassigned: AlertSource<{ id: number; code: string; restaurant: string; deliveryAddress: string; at: Date }> = {
  kind: "trip_unassigned",
  current: async () => {
    const [config, rows] = await Promise.all([
      getBotConfig(),
      db
        .select({ id: trips.id, code: trips.code, restaurant: trips.originRestaurantName, deliveryAddress: trips.deliveryAddress, createdAt: trips.createdAt, readyAt: trips.readyAt, dispatchAt: engineEvaluations.dispatchAt })
        .from(trips)
        .leftJoin(assignments, eq(assignments.tripId, trips.id))
        // El plan del engine: moto elegida que espera a que deba salir. Con plan, la alerta cuenta desde su hora.
        .leftJoin(engineEvaluations, and(eq(engineEvaluations.tripId, trips.id), eq(engineEvaluations.status, "waiting"), isNotNull(engineEvaluations.courierId)))
        // Un encargo lo asigna siempre la central: no es un pedido olvidado.
        .where(and(eq(trips.status, "pending"), eq(trips.kind, "delivery"), isNull(assignments.tripId))),
    ]);
    const now = Date.now();
    return rows.flatMap((r) => {
      const at = unassignedAlertAt(r, config.unassignedAlertMinutes);
      return at.getTime() > now ? [] : [{ id: r.id, code: r.code, restaurant: r.restaurant, deliveryAddress: r.deliveryAddress, at }];
    });
  },
  ref: (t) => t.id,
  at: (t) => t.at,
  message: unassignedMessage,
};

/**
 * La moto no ha dicho que va (#47): ni leyó el pedido ni tocó «Voy en camino»
 * después del recordatorio. Suena cuando el tablero lo pone en rojo
 * (`phaseAlertAt`: `seenAlertMinutes` después de asignar, o más tarde si la
 * comida tarda). No suena si tiene otras paradas antes de esta recogida (no ir
 * todavía no es una demora), igual que el recordatorio, ni cuando ya va tarde
 * para recoger: entonces suena `pickup_late`, que es más grave.
 */
const courierSilent: AlertSource<{ id: number; code: string; restaurant: string; courierName: string; read: boolean; minutes: number; at: Date }> = {
  kind: "courier_silent",
  current: async () => {
    const [config, rows] = await Promise.all([
      getBotConfig(),
      db
        .select({
          id: trips.id,
          code: trips.code,
          restaurant: trips.originRestaurantName,
          status: trips.status,
          readyAt: trips.readyAt,
          courierId: assignments.courierId,
          courierName: assignments.courierName,
          assignedAt: assignments.assignedAt,
          notifiedAt: assignments.notifiedAt,
          readAt: assignments.readAt,
          seenAt: assignments.seenAt,
        })
        .from(trips)
        .innerJoin(assignments, eq(assignments.tripId, trips.id))
        .where(
          and(
            inArray(trips.status, ["assigned", "en_route"]),
            eq(trips.kind, "delivery"),
            isNull(assignments.seenAt),
            isNull(assignments.atPickupAt),
            isNull(assignments.pickedUpAt),
            isNull(assignments.deliveredAt),
          ),
        ),
    ]);
    const now = Date.now();
    const courierIds = [...new Set(rows.flatMap((r) => (r.courierId ? [r.courierId] : [])))];
    const routes = await courierRoutesFor(courierIds);
    return rows.flatMap((r) => {
      const first = r.courierId ? routes.get(r.courierId)?.[0] : undefined;
      // Como el recordatorio (`remindCouriers`): la primera parada tiene que ser este pedido.
      const notNext = !!first && (first.tipo === "B" || first.pedido !== r.id);
      const phase = tripPhase(r);
      if (phase !== "unread" && phase !== "read") return [];
      const at = phaseAlertAt(r, config, { notNext });
      if (!at || at.getTime() > now) return [];
      // Ya sonó la recogida tarde (`pickup_late`, en rojo): ese aviso manda.
      if (pickupLateAt(r, { ...config, pickupLateMinutes: config.pickupLateMinutes + PICKUP_PUSH_EXTRA_MIN }).getTime() <= now) return [];
      const minutes = Math.max(1, Math.round((now - (r.notifiedAt ?? r.assignedAt).getTime()) / 60_000));
      return [{ id: r.id, code: r.code, restaurant: r.restaurant, courierName: r.courierName, read: phase === "read", minutes, at }];
    });
  },
  ref: (t) => t.id,
  at: (t) => t.at,
  message: courierSilentMessage,
};

/**
 * Una moto conectada que lleva pedidos y no manda ubicación hace
 * `GPS_LOST_NOTICE_MS` (#36). Sin pedidos no suena: el bot ya le escribió a
 * ella (`noticeLostGps`) y el engine le da los pedidos a las que sí reportan.
 */
const courierGpsLost: AlertSource<{ id: number; name: string; codes: string[]; since: string; at: Date }> = {
  kind: "courier_gps_lost",
  current: async () => {
    const rows = await lostGpsCouriers();
    const carrying = rows.filter((r) => r.codes.length > 0);
    return carrying.map((r) => ({ id: r.id, name: r.name, codes: r.codes, since: caliClock(r.lastReport), at: new Date(r.lastReport.getTime() + lostNoticeAfterMs(r.moving)) }));
  },
  ref: (c) => c.id,
  at: (c) => c.at,
  message: courierGpsLostMessage,
};

/** «17:43»: la hora de Cali, en 24 horas. */
export function caliClock(date: Date): string {
  return date.toLocaleTimeString("es-CO", { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZone: "America/Bogota" });
}

/**
 * Las motos conectadas (libres u ocupadas) que tenían ubicación y llevan
 * `GPS_LOST_NOTICE_MS` sin reportar, con los pedidos que llevan. Las que nunca
 * configuraron Traccar no entran: eso es otro problema y lo ve Flota.
 */
export async function lostGpsCouriers(now = new Date()): Promise<{ id: number; name: string; phone: string; lastReport: Date; moving: boolean | null; codes: string[] }[]> {
  const rows = await db
    .select({
      id: couriers.id,
      name: couriers.name,
      phone: couriers.phone,
      lastReport: couriers.locationUpdatedAt,
      moving: couriers.locationMoving,
      // Con la tabla escrita a mano: en la lista del SELECT Drizzle deja las
      // columnas sin tabla, y aquí "id" sería ambiguo.
      codes: sql<string[]>`coalesce((select array_agg(t.code order by a.assigned_at) from assignments a join trips t on t.id = a.trip_id
        where a.courier_id = couriers.id and a.delivered_at is null and t.status in ('assigned', 'en_route')), '{}')`,
    })
    .from(couriers)
    .where(
      and(
        eq(couriers.active, true),
        eq(couriers.simulated, false),
        inArray(couriers.status, ["available", "busy"]),
        sql`${couriers.lat} is not null`,
        // Una moto que reportó estar quieta no perdió el GPS por callar unos minutos.
        or(
          lt(couriers.locationUpdatedAt, new Date(now.getTime() - STILL_NO_SIGNAL_MS)),
          and(lt(couriers.locationUpdatedAt, new Date(now.getTime() - GPS_LOST_NOTICE_MS)), sql`${couriers.locationMoving} is not false`),
        ),
      ),
    );
  return rows.flatMap((r) => (r.lastReport ? [{ ...r, lastReport: r.lastReport }] : []));
}

/**
 * Lo que entra hoy en una condición que se avisa una sola vez (la misma
 * memoria de las alertas al celular): devuelve las referencias que acaban de
 * entrar y saca las que ya no están. Para avisos que no son al celular, como el
 * WhatsApp a la moto que perdió el GPS.
 */
export async function newlyIn(kind: string, refs: number[]): Promise<Set<number>> {
  const entered = await enter(kind, refs);
  await leave(kind, refs);
  return entered;
}

const customerNoAnswer = tripBlockages("customer_no_answer", (t) => customerNoAnswerMessage({ ...t, at: t.blockage.at }));
const pickupLate = tripBlockages("pickup_late", (t) => pickupLateMessage({ ...t, at: t.blockage.at }));
const deliveryLate = tripBlockages("delivery_late", (t) => deliveryStalledMessage({ ...t, returning: false, at: t.blockage.at }));
const returnLate = tripBlockages("return_late", (t) => deliveryStalledMessage({ ...t, returning: true, at: t.blockage.at }));

const datafonoLate: AlertSource<{ id: number; courierName: string; restaurant: string; tripCode: string | null; minutes: number; at: Date }> = {
  kind: "datafono_late",
  // Un datáfono que lleva más de `datafonoAlertMinutes` afuera desde que se
  // entregó su pedido, y no se ha devuelto. Reemplaza la alerta de «Volviendo».
  current: async () => {
    const [debts, { datafonoAlertMinutes: minutes }] = await Promise.all([openReturnDebts(), getBotConfig()]);
    const now = Date.now();
    return debts.flatMap((d) => {
      const at = datafonoLateAt(d, minutes);
      return at && at.getTime() <= now ? [{ id: d.id, courierName: d.courierName, restaurant: d.restaurantName, tripCode: d.tripCode, minutes, at }] : [];
    });
  },
  ref: (d) => d.id,
  at: (d) => d.at,
  message: (d) => datafonoLateMessage(d),
};

const debtClaim: AlertSource<{
  id: number;
  restaurant: string;
  reason: ReturnDebtReason | null;
  closing: boolean;
  why: string;
  at: Date;
}> = {
  kind: "debt_claim",
  current: async () => {
    const claims = await openDebtClaims();
    return claims.map((c) => ({
      id: c.id,
      restaurant: c.restaurantName,
      reason: c.reason,
      closing: c.closing,
      why: c.why,
      at: c.updatedAt,
    }));
  },
  ref: (c) => c.id,
  at: (c) => c.at,
  message: (c) => debtClaimMessage(c),
};

const datafonoClosing: AlertSource<{
  id: number;
  courierName: string;
  restaurant: string;
  tripCode: string | null;
  deadline: string;
  at: Date;
}> = {
  kind: "datafono_closing",
  // A la hora límite del restaurante todavía hay un datáfono afuera (#61).
  // La plata puede quedar para el día siguiente, sin alerta.
  current: async () => {
    const now = new Date();
    const [debts, hours, restaurants] = await Promise.all([openReturnDebts(), getServiceHours(now), listRestaurants()]);
    const byId = new Map(restaurants.map((r) => [r.id, r]));
    return debts.flatMap((d) => {
      if (d.reason !== "datafono") return [];
      const r = (d.restaurantId ? byId.get(d.restaurantId) : null) ?? matchRestaurant(d.restaurantName, restaurants);
      const h = hoursFor(r ?? null, hours);
      if (isOpen(now, h)) return [];
      const opening = lastOpening(now, h.opensAt);
      if (d.createdAt.getTime() < opening.getTime()) return [];
      return [{ id: d.id, courierName: d.courierName, restaurant: d.restaurantName, tripCode: d.tripCode, deadline: formatClock(h.deadline), at: now }];
    });
  },
  ref: (d) => d.id,
  at: (d) => d.at,
  message: (d) => datafonoClosingMessage(d),
};

/** Una por nivel: pasar de advertencia a crítico vuelve a sonar. */
const DISK_REF: Record<Exclude<DiskLevel, "ok">, number> = { warning: 1, critical: 2 };

const diskFull: AlertSource<{ level: Exclude<DiskLevel, "ok">; disk: DiskUsage; at: Date }> = {
  kind: "disk_full",
  // El disco del servidor pasó el 75 % (advertencia) o el 85 % (crítico),
  // issue #103. Lo que ya estaba avisado se mantiene hasta que baje un margen.
  current: async () => {
    // Las pruebas la apagan (db/test-db.ts): el disco del CI no es el del servidor.
    if (process.env.DISK_ALERTS === "off") return [];
    let disk: DiskUsage;
    try {
      disk = await diskUsage();
    } catch {
      return [];
    }
    const active = await db
      .select({ ref: pushAlertState.ref })
      .from(pushAlertState)
      .where(and(eq(pushAlertState.kind, "disk_full"), eq(pushAlertState.active, true)));
    const refs = new Set(active.map((r) => r.ref));
    const previous: DiskLevel = refs.has(DISK_REF.critical) ? "critical" : refs.has(DISK_REF.warning) ? "warning" : "ok";
    const level = diskAlertLevel(disk.usedPct, previous);
    if (level === "ok") return [];
    if (level !== previous) console.warn(`[salud] disco al ${disk.usedPct} % (${level}) en ${disk.path}`);
    return [{ level, disk, at: new Date() }];
  },
  ref: (d) => DISK_REF[d.level],
  at: (d) => d.at,
  message: (d) => diskAlertMessage(d.disk, d.level, d.at),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ALERT_SOURCES: AlertSource<any>[] = [
  diskFull,
  chatHelp,
  advisorQueryLate,
  courierEmergency,
  unassigned,
  courierSilent,
  courierGpsLost,
  customerNoAnswer,
  pickupLate,
  deliveryLate,
  returnLate,
  datafonoLate,
  debtClaim,
  datafonoClosing,
];

/**
 * Marca como dentro de la condición `refs` y devuelve las que acaban de
 * entrar. El UPDATE solo pasa si estaba fuera: entre dos ticks en paralelo,
 * solo uno ve cada entrada.
 */
async function enter(kind: string, refs: number[]): Promise<Set<number>> {
  if (refs.length === 0) return new Set();
  const rows = await db
    .insert(pushAlertState)
    .values(refs.map((ref) => ({ kind, ref, active: true })))
    .onConflictDoUpdate({
      target: [pushAlertState.kind, pushAlertState.ref],
      set: { active: true, changedAt: sql`now()` },
      setWhere: eq(pushAlertState.active, false),
    })
    .returning({ ref: pushAlertState.ref });
  return new Set(rows.map((r) => r.ref));
}

/** Lo que ya no cumple la condición queda fuera: si vuelve a entrar, suena otra vez. */
async function leave(kind: string, refs: number[]) {
  await db
    .update(pushAlertState)
    .set({ active: false, changedAt: sql`now()` })
    .where(
      and(
        eq(pushAlertState.kind, kind),
        eq(pushAlertState.active, true),
        refs.length > 0 ? notInArray(pushAlertState.ref, refs) : undefined,
      ),
    );
}

/** Revisa todas las fuentes y manda lo nuevo. Devuelve lo que se avisó. */
export async function runPushAlerts(now = new Date()): Promise<PushMessage[]> {
  await cleanupOnceAnHour();
  const fresh: PushMessage[] = [];
  for (const source of ALERT_SOURCES) {
    const rows = await source.current();
    const refs = rows.map(source.ref);
    const entered = await enter(source.kind, refs);
    await leave(source.kind, refs);
    for (const row of rows) {
      if (entered.has(source.ref(row)) && isFresh(source.at(row), now)) fresh.push(source.message(row));
    }
  }
  if (fresh.length === 0) return [];

  const subscriptions = await activeSubscriptions();
  if (subscriptions.length > 0) {
    await Promise.all(fresh.flatMap((message) => subscriptions.map((s) => sendOne(s, message))));
  }
  return fresh;
}

let lastCleanup = 0;

/** Sesiones vencidas (y con ellas sus suscripciones) y estados viejos fuera. */
async function cleanupOnceAnHour() {
  if (Date.now() - lastCleanup < 60 * 60 * 1000) return;
  lastCleanup = Date.now();
  await db.delete(portalSessions).where(lt(portalSessions.expiresAt, sql`now()`));
  // Esta fuente ya no existe: sus filas activas se quedarían para siempre.
  await db.delete(pushAlertState).where(eq(pushAlertState.kind, "trip_assigned"));
  await db
    .delete(pushAlertState)
    .where(and(eq(pushAlertState.active, false), lt(pushAlertState.changedAt, sql`now() - interval '3 days'`)));
}

// ---------------------------------------------------------------------------
// Envío (Web Push con VAPID)
// ---------------------------------------------------------------------------

const VAPID_SETTING = "web_push_vapid";

type VapidKeys = { publicKey: string; privateKey: string };

let vapid: VapidKeys | null = null;

/**
 * Las llaves con que el servidor firma cada aviso. Se crean solas la primera
 * vez y quedan en `settings`: el portal da la pública al celular al activar
 * las alertas y el bot firma con la privada. Si se borran, cada celular tiene
 * que volver a activarlas (el portal lo hace solo al abrirse).
 */
export async function getVapidKeys(): Promise<VapidKeys> {
  if (vapid) return vapid;
  const read = async () => {
    const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, VAPID_SETTING));
    const value = row?.value as Partial<VapidKeys> | undefined;
    return value?.publicKey && value.privateKey ? { publicKey: value.publicKey, privateKey: value.privateKey } : null;
  };
  let keys = await read();
  if (!keys) {
    // Si dos procesos las crean a la vez, gana la primera y ambos leen esa.
    await db.insert(settings).values({ key: VAPID_SETTING, value: generateVAPIDKeys() }).onConflictDoNothing();
    keys = await read();
  }
  if (!keys) throw new Error("No se pudieron guardar las llaves de las alertas.");
  vapid = keys;
  return keys;
}

export type Subscription = { id: number; endpoint: string; p256dh: string; auth: string; origin: string };

const subscriptionColumns = {
  id: pushSubscriptions.id,
  endpoint: pushSubscriptions.endpoint,
  p256dh: pushSubscriptions.p256dh,
  auth: pushSubscriptions.auth,
  origin: pushSubscriptions.origin,
};

/** Los celulares con alertas activas y sesión vigente, de usuarios activos. */
async function activeSubscriptions(sessionId?: number): Promise<Subscription[]> {
  return db
    .select(subscriptionColumns)
    .from(pushSubscriptions)
    .innerJoin(portalSessions, eq(portalSessions.id, pushSubscriptions.sessionId))
    .innerJoin(users, eq(users.id, portalSessions.userId))
    .where(
      and(
        gt(portalSessions.expiresAt, sql`now()`),
        eq(users.active, true),
        sessionId === undefined ? undefined : eq(portalSessions.id, sessionId),
      ),
    )
    .orderBy(desc(pushSubscriptions.id));
}

/** Apple exige como remitente una dirección https:// o mailto:. */
function subject(origin: string) {
  return origin.startsWith("https://") ? origin : "https://localhost";
}

export type SendResult = "sent" | "gone" | "failed";

/** El envío real; las pruebas lo cambian por uno simulado (`setWebPushSenderForTests`). */
let deliver: typeof sendNotification = sendNotification;

/** Solo para pruebas: sin argumentos, vuelve al envío real. */
export function setWebPushSenderForTests(fn?: typeof sendNotification) {
  deliver = fn ?? sendNotification;
}

/** `remove` borra de su tabla la suscripción que el navegador ya no acepta. */
export async function sendOne(
  s: Subscription,
  message: PushMessage,
  remove: (id: number) => Promise<unknown> = (id) => db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id)),
): Promise<SendResult> {
  const keys = await getVapidKeys();
  try {
    await deliver({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message), {
      TTL: ALERT_TTL_S,
      // Alta: Android la entrega enseguida aunque el celular esté en reposo.
      urgency: "high",
      topic: pushTopic(message.tag),
      timeout: 10_000,
      vapidDetails: { subject: subject(s.origin), publicKey: keys.publicKey, privateKey: keys.privateKey },
    });
    return "sent";
  } catch (error) {
    // 404/410: el celular ya no la acepta (desinstaló, bloqueó o cambió de
    // navegador). Se borra; si las vuelve a activar se crea otra.
    if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
      await remove(s.id);
      return "gone";
    }
    const detail = error instanceof WebPushError ? `${error.statusCode} ${error.body}` : String(error);
    console.error(`[alertas] no se pudo avisar a la suscripción ${s.id}: ${detail}`);
    return "failed";
  }
}

/** El aviso de prueba del portal: solo a los celulares de esa sesión. */
export async function sendPushToSession(sessionId: number, message: PushMessage): Promise<SendResult[]> {
  const subscriptions = await activeSubscriptions(sessionId);
  return Promise.all(subscriptions.map((s) => sendOne(s, message)));
}

// ---------------------------------------------------------------------------
// Suscripciones (las guarda el portal)
// ---------------------------------------------------------------------------

/** Guarda o mueve a esta sesión la suscripción de un navegador. */
export async function saveSubscription(input: {
  sessionId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  origin: string;
}) {
  await db
    .insert(pushSubscriptions)
    .values(input)
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { sessionId: input.sessionId, p256dh: input.p256dh, auth: input.auth, origin: input.origin },
    });
}

/** Quita una suscripción, solo si es de esta sesión. */
export async function deleteSubscription(sessionId: number, endpoint: string) {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.sessionId, sessionId), eq(pushSubscriptions.endpoint, endpoint)));
}

/** Cuántas sesiones tienen alertas activas, por id de sesión. */
export async function subscriptionCounts(sessionIds: number[]): Promise<Map<number, number>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .select({ sessionId: pushSubscriptions.sessionId, n: sql<number>`count(*)::int` })
    .from(pushSubscriptions)
    .where(inArray(pushSubscriptions.sessionId, sessionIds))
    .groupBy(pushSubscriptions.sessionId);
  return new Map(rows.map((r) => [r.sessionId, r.n]));
}
