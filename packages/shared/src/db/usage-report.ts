import { and, asc, eq, gte, inArray, lt, min, sql, type SQL } from "drizzle-orm";

import { CENTRAL_SIGNALS, MISTAKE_SIGNALS, type AllocationPhase, type UsageSignal } from "../domain/metering";
import {
  bucketsTotal,
  distribution,
  emptyBuckets,
  emptyDay,
  emptyUsage,
  receivedMessages,
  sentMessages,
  sumUsage,
  totalCop,
  totalUsd,
  USAGE_FIELDS,
  type DayUsage,
  type Distribution,
  type Usage,
  type UsageBuckets,
} from "../domain/usage-stats";
import { db } from "./client";
import { assignments, restaurants, trips, usageAllocations, usageDaily, usageEvents } from "./schema";
import { listUsagePrices } from "./usage-prices";

/**
 * El reporte de costos y volumen (docs/METRICAS-Y-COSTOS.md). Solo conteos y
 * costos: nunca lee el contenido de los mensajes.
 *
 * El costo no se guarda: sale de cada evento y del precio vigente cuando
 * ocurrió (`usage_prices` solo crece), así que siempre da lo mismo. Los días
 * cuyo detalle ya se borró salen de `usage_daily`.
 */

const BOGOTA_OFFSET_MS = 5 * 3600_000;
const DAY_MS = 86_400_000;

/** El día de Cali (AAAA-MM-DD) de un instante. Colombia no cambia de hora. */
export const usageDay = (at: Date) => new Date(at.getTime() - BOGOTA_OFFSET_MS).toISOString().slice(0, 10);
/** Cuándo empieza ese día en Cali. */
export const usageDayStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + BOGOTA_OFFSET_MS);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = nextDay(day)) days.push(day);
  return days;
}

const ts = (date: Date) => sql`${date.toISOString()}::timestamptz`;
const local = (column: SQL) => sql`(${column} at time zone 'America/Bogota')`;

type Row = Record<string, unknown>;

async function query(statement: SQL): Promise<Row[]> {
  return (await db.execute<Row>(statement)).rows;
}

// ---------------------------------------------------------------------------
// Cuánto costó cada evento
// ---------------------------------------------------------------------------

/**
 * `costed`: los eventos que cumplen `where` (sobre `e`), con su costo.
 *
 * - WhatsApp: lo que Meta dijo que cobra y ya entregó, al precio de su categoría.
 * - OpenAI: los tokens que reportó, al precio de su modelo.
 * - Google: las respuestas que se cobran, desde que se acaba el cupo gratis del
 *   mes (de Cali). Para saber el puesto de cada una en su mes se cuentan todas
 *   las del mes, no solo las de `where`; `since` es desde cuándo buscarlas.
 *
 * Sin precio (o sin tasa), el costo es 0 y el evento cuenta en `unpriced`.
 *
 * `materialized`: si no, Postgres repite el cálculo del costo en cada columna
 * que lo usa, y el reporte tarda segundos aunque haya pocos datos.
 */
function costed(where: SQL, since: Date): SQL {
  const price = (key: SQL) => sql`(select p.value from prices p where p.key = ${key} and e.at >= p.from_at and e.at < p.to_at)`;
  const tokens = (column: SQL, type: string) =>
    sql`case when coalesce(${column}, 0) = 0 then 0 else ${column} * ${price(sql`'openai:' || e.model || ${`:${type}`}::text`)} / 1000000 end`;
  return sql`
    prices as materialized (
      select key, value,
        case when row_number() over w = 1 then '-infinity'::timestamptz else effective_from end as from_at,
        coalesce(lead(effective_from) over w, 'infinity'::timestamptz) as to_at
      from usage_prices
      window w as (partition by key order by effective_from, id)
    ),
    google as materialized (
      select id, row_number() over (partition by kind, date_trunc('month', ${local(sql`at`)}) order by at, id) as place
      from usage_events
      where kind in ('geocode', 'route') and billable and at >= date_trunc('month', ${local(ts(since))}) at time zone 'America/Bogota'
    ),
    priced as materialized (
      select e.*,
        (e.kind = 'message' and e.sender <> 'contact' and e.ok and e.delivered_at is not null and coalesce(e.billable, false)) as billed,
        case
          when e.kind = 'message' then
            case when e.sender <> 'contact' and e.ok and e.delivered_at is not null and coalesce(e.billable, false)
              then ${price(sql`'wa:' || e.category`)} else 0 end
          when e.kind = 'openai' then
            case when e.input_tokens is null then 0
              else ${tokens(sql`e.input_tokens`, "input")} + ${tokens(sql`e.cached_tokens`, "cached")} + ${tokens(sql`e.output_tokens`, "output")} end
          when e.kind in ('geocode', 'route') and coalesce(e.billable, false) then
            case when g.place <= coalesce(${price(sql`'google:' || e.kind || ':free'`)}, 0) then 0
              else ${price(sql`'google:' || e.kind`)} / 1000 end
          else 0
        end as usd,
        ${price(sql`'fx:usd_cop'::text`)} as fx
      from usage_events e
      left join google g on g.id = e.id
      where ${where}
    ),
    costed as (select *, (usd is null or (usd > 0 and fx is null)) as unpriced from priced)`;
}

/** Cada campo de `Usage`, sumado sobre `c` (un evento con su costo) por la
 *  parte `share` que le toca. */
function usageColumns(share: SQL): SQL {
  const add = (value: SQL, condition: SQL) => sql`coalesce(sum((${value}) * ${share}) filter (where ${condition}), 0)::float8`;
  const n = sql`1`;
  const bot = sql`c.kind = 'message' and c.ok and c.sender = 'bot'`;
  const agent = sql`c.kind = 'message' and c.ok and c.sender = 'agent'`;
  const inbound = sql`c.kind = 'message' and c.sender = 'contact'`;
  const courier = sql`c.audience is not distinct from 'courier'`;
  const other = sql`c.audience is distinct from 'courier'`;
  const openai = sql`c.kind = 'openai'`;
  const google = sql`c.kind in ('geocode', 'route')`;
  const message = sql`c.kind = 'message'`;
  const columns: Record<(typeof USAGE_FIELDS)[number], SQL> = {
    sentRestaurant: add(n, sql`${bot} and ${other}`),
    sentCourier: add(n, sql`${bot} and ${courier}`),
    sentAgentRestaurant: add(n, sql`${agent} and ${other}`),
    sentAgentCourier: add(n, sql`${agent} and ${courier}`),
    receivedRestaurant: add(n, sql`${inbound} and ${other}`),
    receivedCourier: add(n, sql`${inbound} and ${courier}`),
    billed: add(n, sql`c.billed`),
    billedService: add(n, sql`c.billed and c.category = 'service'`),
    billedUtility: add(n, sql`c.billed and c.category = 'utility'`),
    billedMarketing: add(n, sql`c.billed and c.category = 'marketing'`),
    unreported: add(n, sql`${message} and c.ok and c.sender <> 'contact' and c.billable is null`),
    openaiCalls: add(n, openai),
    openaiNoTokens: add(n, sql`${openai} and c.input_tokens is null`),
    inputTokens: add(sql`c.input_tokens`, openai),
    cachedTokens: add(sql`c.cached_tokens`, openai),
    outputTokens: add(sql`c.output_tokens`, openai),
    images: add(sql`c.images`, openai),
    geocodeCalls: add(n, sql`c.kind = 'geocode'`),
    routeCalls: add(n, sql`c.kind = 'route' and c.called`),
    fallbackOsrm: add(n, sql`c.fallback = 'calle'`),
    fallbackStraight: add(n, sql`c.fallback = 'linea_recta'`),
    waUsd: add(sql`c.usd`, message),
    openaiUsd: add(sql`c.usd`, openai),
    googleUsd: add(sql`c.usd`, google),
    waCop: add(sql`c.usd * c.fx`, message),
    openaiCop: add(sql`c.usd * c.fx`, openai),
    googleCop: add(sql`c.usd * c.fx`, google),
    unpriced: add(n, sql`c.unpriced`),
  };
  return sql.join(
    USAGE_FIELDS.map((field) => sql`${columns[field]} as ${sql.identifier(field)}`),
    sql`, `,
  );
}

const usageOf = (row: Row): Usage => Object.fromEntries(USAGE_FIELDS.map((f) => [f, Number(row[f] ?? 0)])) as Usage;

const SHARE = sql`coalesce(a.share, 1)`;

// ---------------------------------------------------------------------------
// Por día y por hora
// ---------------------------------------------------------------------------

/** Los días de `from` a `to` (los dos incluidos), contados desde el detalle. */
async function measureDays(from: string, to: string): Promise<DayUsage[]> {
  const start = usageDayStart(from);
  const end = usageDayStart(nextDay(to));
  const days = new Map(daysBetween(from, to).map((day) => [day, emptyDay(day)]));
  const inRange = sql`e.at >= ${ts(start)} and e.at < ${ts(end)}`;
  const dayOf = (column: SQL) => sql`to_char(${local(column)}, 'YYYY-MM-DD')`;
  const hourOf = (column: SQL) => sql`extract(hour from ${local(column)})::int`;

  const byHour = await query(sql`
    with ${costed(inRange, start)}
    select ${dayOf(sql`c.at`)} as day, ${hourOf(sql`c.at`)} as hour, coalesce(a.phase, 'none') as bucket, ${usageColumns(SHARE)}
    from costed c left join usage_allocations a on a.event_id = c.id
    group by 1, 2, 3`);
  for (const row of byHour) {
    const day = days.get(String(row.day));
    if (!day) continue;
    const usage = usageOf(row);
    const bucket = row.bucket as keyof UsageBuckets;
    day.usage[bucket] = sumUsage([day.usage[bucket], usage]);
    const hour = day.hours[Number(row.hour)];
    hour.sent += sentMessages(usage);
    hour.received += receivedMessages(usage);
    hour.billed += usage.billed;
    if (bucket === "none") hour.noneUsd += totalUsd(usage);
  }

  // Cada cosa, en el día y la hora en que pasó.
  const counted = await query(sql`
    with marks as (
      select 'created' as what, t.created_at as at from trips t
      union all
      select 'delivered', coalesce(a.delivered_at, t.updated_at) from trips t left join assignments a on a.trip_id = t.id where t.status = 'delivered'
      union all
      select 'cancelled', coalesce(t.cancelled_at, t.updated_at) from trips t where t.status = 'cancelled'
    )
    select what, ${dayOf(sql`at`)} as day, ${hourOf(sql`at`)} as hour, count(*)::int as n
    from marks where at >= ${ts(start)} and at < ${ts(end)}
    group by 1, 2, 3`);
  for (const row of counted) {
    const day = days.get(String(row.day));
    const what = row.what as "created" | "delivered" | "cancelled";
    if (!day) continue;
    day[what] += Number(row.n);
    day.hours[Number(row.hour)][what] += Number(row.n);
  }

  const active = await query(sql`
    select ${dayOf(sql`t.created_at`)} as day, count(distinct t.restaurant_id)::int as restaurants, 0 as couriers
    from trips t where t.created_at >= ${ts(start)} and t.created_at < ${ts(end)} group by 1
    union all
    select ${dayOf(sql`s.assigned_at`)}, 0, count(distinct s.courier_id)::int
    from assignments s where s.assigned_at >= ${ts(start)} and s.assigned_at < ${ts(end)} group by 1`);
  for (const row of active) {
    const day = days.get(String(row.day));
    if (!day) continue;
    day.restaurants += Number(row.restaurants);
    day.couriers += Number(row.couriers);
  }
  return [...days.values()];
}

async function firstEventAt(): Promise<Date | null> {
  const [row] = await db.select({ at: min(usageEvents.at) }).from(usageEvents);
  return row?.at ?? null;
}

/** Guarda los totales de esos días. Los que ya no tienen detalle no se tocan. */
async function saveDays(from: string, to: string) {
  const first = await firstEventAt();
  if (!first) return;
  const start = from > usageDay(first) ? from : usageDay(first);
  if (start > to) return;
  for (const data of await measureDays(start, to)) {
    const updatedAt = new Date();
    await db.insert(usageDaily).values({ day: data.day, data, updatedAt }).onConflictDoUpdate({ target: usageDaily.day, set: { data, updatedAt } });
  }
}

/** Cuántos días hacia atrás se vuelven a contar: los acuses de Meta y la
 *  posventa siguen llegando después. */
const REFRESH_DAYS = 3;

/** Los totales por día, al día. Lo corre el tick del bot una vez por hora. */
export async function refreshUsageDaily(now = new Date()) {
  await saveDays(usageDay(new Date(now.getTime() - REFRESH_DAYS * DAY_MS)), usageDay(now));
}

const PURGE_BATCH = 5000;

/**
 * Borra el detalle de antes de `cutoff`, por meses completos (el cupo gratis de
 * Google se cuenta por mes). Antes cierra los totales de esos días: si eso
 * falla, no se borra nada. Devuelve cuántos eventos borró.
 */
export async function purgeUsageEvents(cutoff: Date): Promise<number> {
  const limit = usageDayStart(`${usageDay(cutoff).slice(0, 7)}-01`);
  const first = await firstEventAt();
  if (!first || first >= limit) return 0;
  await saveDays(usageDay(first), usageDay(new Date(limit.getTime() - 1)));
  let total = 0;
  for (;;) {
    const ids = db.select({ id: usageEvents.id }).from(usageEvents).where(lt(usageEvents.at, limit)).limit(PURGE_BATCH);
    const deleted = await db.delete(usageEvents).where(inArray(usageEvents.id, ids)).returning({ id: usageEvents.id });
    total += deleted.length;
    if (deleted.length < PURGE_BATCH) return total;
  }
}

// ---------------------------------------------------------------------------
// Por servicio
// ---------------------------------------------------------------------------

export type ServiceOutcome = "delivered" | "cancelled_restaurant" | "cancelled_central" | "cancelled" | "undelivered" | "open";
export type PriceSource = "tabla" | "ajuste" | "regla" | "central";

export type ServiceUsage = {
  tripId: number;
  code: string;
  kind: "delivery" | "errand";
  restaurantId: number | null;
  outcome: ServiceOutcome;
  firstMessageAt: Date | null;
  confirmedAt: Date;
  assignedAt: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  /** Lo que se le cobró al restaurante, en COP, y de dónde salió. */
  price: number;
  priceSource: PriceSource;
  /** Cuántas veces pasó cada cosa. */
  signals: Partial<Record<UsageSignal, number>>;
  viaCentral: boolean;
  botMistake: boolean;
  /** Hasta que terminó, y lo que llegó después. */
  service: Usage;
  postsale: Usage;
  /** Tiene algo medido. Los de antes de medir no entran en los promedios. */
  measured: boolean;
};

function outcomeOf(trip: Pick<typeof trips.$inferSelect, "status" | "cancelledBy">): ServiceOutcome {
  if (trip.status === "delivered") return "delivered";
  if (trip.status !== "cancelled") return "open";
  if (trip.cancelledBy === "undelivered") return "undelivered";
  return trip.cancelledBy ? `cancelled_${trip.cancelledBy}` : "cancelled";
}

function priceSourceOf(trip: typeof trips.$inferSelect): PriceSource {
  if (trip.fareRuleName) return "regla";
  if (trip.fareTablePrice === null) return "central";
  return trip.fareAdjustment ? "ajuste" : "tabla";
}

/** Los servicios que se confirmaron de `from` a `to`, con todo lo suyo, aunque
 *  haya pasado otro día. */
export async function listServiceUsage(from: string, to: string): Promise<ServiceUsage[]> {
  const start = usageDayStart(from);
  const end = usageDayStart(nextDay(to));
  const rows = await db
    .select({ trip: trips, assignment: assignments })
    .from(trips)
    .leftJoin(assignments, eq(assignments.tripId, trips.id))
    .where(and(gte(trips.createdAt, start), lt(trips.createdAt, end)))
    .orderBy(asc(trips.createdAt), asc(trips.id));

  const ofRange = sql`select a.event_id from usage_allocations a join trips t on t.id = a.trip_id where t.created_at >= ${ts(start)} and t.created_at < ${ts(end)}`;
  const usageRows = await query(sql`
    with ${costed(sql`e.id in (${ofRange})`, new Date(start.getTime() - 7 * DAY_MS))}
    select a.trip_id as "tripId", a.phase as phase,
      (extract(epoch from min(c.at) filter (where c.kind = 'message' and c.sender = 'contact' and c.audience is distinct from 'courier')) * 1000)::float8 as "firstAt",
      ${usageColumns(sql`a.share`)}
    from costed c
    join usage_allocations a on a.event_id = c.id
    join trips t on t.id = a.trip_id and t.created_at >= ${ts(start)} and t.created_at < ${ts(end)}
    group by 1, 2`);
  const signalRows = await db
    .select({ tripId: usageAllocations.tripId, signal: usageEvents.signal, n: sql<number>`count(*)::int` })
    .from(usageEvents)
    .innerJoin(usageAllocations, eq(usageAllocations.eventId, usageEvents.id))
    .innerJoin(trips, eq(trips.id, usageAllocations.tripId))
    .where(and(eq(usageEvents.kind, "signal"), gte(trips.createdAt, start), lt(trips.createdAt, end)))
    .groupBy(usageAllocations.tripId, usageEvents.signal);

  const usage = new Map<string, { usage: Usage; firstAt: number | null }>();
  for (const row of usageRows) usage.set(`${row.tripId}:${row.phase}`, { usage: usageOf(row), firstAt: row.firstAt === null ? null : Number(row.firstAt) });
  const signals = new Map<number, Partial<Record<UsageSignal, number>>>();
  for (const { tripId, signal, n } of signalRows) if (signal) signals.set(tripId, { ...signals.get(tripId), [signal]: n });

  return rows.map(({ trip, assignment }) => {
    const part = (phase: AllocationPhase) => usage.get(`${trip.id}:${phase}`);
    const own = signals.get(trip.id) ?? {};
    const service = part("service");
    const all = sumUsage([service?.usage ?? {}, part("postsale")?.usage ?? {}]);
    const firstAt = service?.firstAt ?? null;
    return {
      tripId: trip.id,
      code: trip.code,
      kind: trip.kind,
      restaurantId: trip.restaurantId,
      outcome: outcomeOf(trip),
      firstMessageAt: firstAt === null ? null : new Date(firstAt),
      confirmedAt: trip.createdAt,
      assignedAt: assignment?.assignedAt ?? null,
      pickedUpAt: assignment?.pickedUpAt ?? null,
      deliveredAt: assignment?.deliveredAt ?? null,
      cancelledAt: trip.cancelledAt,
      price: trip.deliveryFee,
      priceSource: priceSourceOf(trip),
      signals: own,
      // Un encargo siempre lo coordina la central.
      viaCentral: trip.kind === "errand" || all.sentAgentRestaurant + all.sentAgentCourier > 0 || CENTRAL_SIGNALS.some((s) => own[s]),
      botMistake: MISTAKE_SIGNALS.some((s) => own[s]),
      service: service?.usage ?? emptyUsage(),
      postsale: part("postsale")?.usage ?? emptyUsage(),
      measured: !!service,
    };
  });
}

// ---------------------------------------------------------------------------
// El reporte
// ---------------------------------------------------------------------------

export type RestaurantUsage = { restaurantId: number | null; name: string; services: number; sent: number; received: number; serviceUsd: number; noneUsd: number; cop: number };
export type QuotaUsage = { kind: "geocode" | "route"; used: number; free: number | null; remaining: number | null };

export type UsageReport = {
  from: string;
  to: string;
  /** El primer día medido. Nulo: todavía no se ha medido nada. */
  since: string | null;
  days: DayUsage[];
  /** Todo lo gastado en esos días: la suma de `days`. */
  usage: UsageBuckets;
  total: Usage;
  /** Servicios confirmados en esos días, y cuántos tienen medición. */
  services: {
    created: number;
    measured: number;
    outcomes: Partial<Record<ServiceOutcome, number>>;
    viaCentral: number;
    botMistake: number;
    signals: Partial<Record<UsageSignal, number>>;
    postsale: number;
  };
  /** Por servicio medido, con su posventa. */
  perService: Record<
    "usd" | "cop" | "messages" | "messagesRestaurant" | "messagesCourier" | "openaiCalls" | "tokens" | "geocodeCalls" | "routeCalls" | "withImage",
    Distribution
  >;
  /** El total de los días entre los servicios confirmados en ellos: ya trae
   *  repartido el gasto sin servicio. */
  allInUsd: number | null;
  allInCop: number | null;
  /** Minutos entre un paso y el siguiente. */
  times: Record<"toConfirm" | "toAssign" | "toPickUp" | "toDeliver", Distribution>;
  restaurants: RestaurantUsage[];
  /** Del mes del último día. */
  quotaMonth: string;
  quota: QuotaUsage[];
};

const minutes = (from: Date | null, to: Date | null) => (from && to && to >= from ? (to.getTime() - from.getTime()) / 60_000 : null);

/** Lo de cada restaurante en esos días: sus servicios y su gasto sin servicio. */
export async function listUsageRestaurants(from: string, to: string): Promise<RestaurantUsage[]> {
  const start = usageDayStart(from);
  const end = usageDayStart(nextDay(to));
  const rows = await query(sql`
    with ${costed(sql`e.at >= ${ts(start)} and e.at < ${ts(end)}`, start)}
    select coalesce(t.restaurant_id, c.restaurant_id) as "restaurantId", coalesce(a.phase, 'none') as bucket, ${usageColumns(SHARE)}
    from costed c
    left join usage_allocations a on a.event_id = c.id
    left join trips t on t.id = a.trip_id
    group by 1, 2`);
  const created = await db
    .select({ restaurantId: trips.restaurantId, n: sql<number>`count(*)::int` })
    .from(trips)
    .where(and(gte(trips.createdAt, start), lt(trips.createdAt, end)))
    .groupBy(trips.restaurantId);
  const names = new Map((await db.select({ id: restaurants.id, name: restaurants.name }).from(restaurants)).map((r) => [r.id, r.name]));

  const list = new Map<number | null, RestaurantUsage>();
  const entry = (id: number | null) => {
    const name = id === null ? "Sin restaurante (domiciliarios y otros)" : (names.get(id) ?? `Restaurante borrado (${id})`);
    const found = list.get(id) ?? { restaurantId: id, name, services: 0, sent: 0, received: 0, serviceUsd: 0, noneUsd: 0, cop: 0 };
    list.set(id, found);
    return found;
  };
  for (const row of rows) {
    const usage = usageOf(row);
    const item = entry(row.restaurantId === null ? null : Number(row.restaurantId));
    item.sent += sentMessages(usage);
    item.received += receivedMessages(usage);
    item.cop += totalCop(usage);
    if (row.bucket === "none") item.noneUsd += totalUsd(usage);
    else item.serviceUsd += totalUsd(usage);
  }
  for (const { restaurantId, n } of created) entry(restaurantId).services += n;
  return [...list.values()].sort((a, b) => b.services - a.services || b.serviceUsd + b.noneUsd - (a.serviceUsd + a.noneUsd));
}

/** Cuánto va del cupo gratis de Google en ese mes (AAAA-MM). */
async function quotaUsage(month: string): Promise<QuotaUsage[]> {
  const start = usageDayStart(`${month}-01`);
  const [year, number] = month.split("-").map(Number);
  // `Date.UTC` cuenta los meses desde 0: `number` ya es el siguiente.
  const end = new Date(Date.UTC(year, number, 1) + BOGOTA_OFFSET_MS);
  const [rows, prices] = await Promise.all([
    db
      .select({ kind: usageEvents.kind, n: sql<number>`count(*)::int` })
      .from(usageEvents)
      .where(and(inArray(usageEvents.kind, ["geocode", "route"]), eq(usageEvents.billable, true), gte(usageEvents.at, start), lt(usageEvents.at, end)))
      .groupBy(usageEvents.kind),
    listUsagePrices(),
  ]);
  return (["geocode", "route"] as const).map((kind) => {
    const used = rows.find((r) => r.kind === kind)?.n ?? 0;
    const free = prices.find((p) => p.key === `google:${kind}:free`)?.value ?? null;
    return { kind, used, free, remaining: free === null ? null : Math.max(0, free - used) };
  });
}

/** Los días del rango: del detalle, y de `usage_daily` los que ya no lo
 *  tienen. `since`: el primer día medido, tenga o no detalle. */
export async function listUsageDays(from: string, to: string): Promise<{ days: DayUsage[]; since: string | null }> {
  const first = await firstEventAt();
  const detailSince = first ? usageDay(first) : null;
  const [live, saved, [oldest]] = await Promise.all([
    measureDays(from, to),
    db
      .select()
      .from(usageDaily)
      .where(and(gte(usageDaily.day, from), sql`${usageDaily.day} <= ${to}`)),
    db.select({ day: min(usageDaily.day) }).from(usageDaily),
  ]);
  const kept = new Map(saved.map((row) => [row.day, row.data]));
  return {
    since: [detailSince, oldest?.day ?? null].filter((d): d is string => d !== null).sort()[0] ?? null,
    days: live.map((day) => (detailSince === null || day.day < detailSince ? (kept.get(day.day) ?? day) : day)),
  };
}

export async function usageReport(from: string, to: string): Promise<UsageReport> {
  const [{ days, since }, services, byRestaurant, quota] = await Promise.all([
    listUsageDays(from, to),
    listServiceUsage(from, to),
    listUsageRestaurants(from, to),
    quotaUsage(to.slice(0, 7)),
  ]);

  const usage = days.reduce<UsageBuckets>(
    (sum, { usage: day }) => ({
      service: sumUsage([sum.service, day.service]),
      postsale: sumUsage([sum.postsale, day.postsale]),
      none: sumUsage([sum.none, day.none]),
    }),
    emptyBuckets(),
  );
  const total = bucketsTotal(usage);
  const created = days.reduce((sum, day) => sum + day.created, 0);
  // Los de antes de medir no tienen costo: contarlos lo bajaría.
  const costedServices = days.reduce((sum, day) => sum + (since !== null && day.day >= since ? day.created : 0), 0);

  const measured = services.filter((s) => s.measured);
  const whole = measured.map((s) => sumUsage([s.service, s.postsale]));
  const of = (value: (u: Usage) => number) => distribution(whole.map(value));
  const toRestaurant = (u: Usage) => u.sentRestaurant + u.sentAgentRestaurant + u.receivedRestaurant;
  const toCourier = (u: Usage) => u.sentCourier + u.sentAgentCourier + u.receivedCourier;

  const outcomes: UsageReport["services"]["outcomes"] = {};
  const signals: UsageReport["services"]["signals"] = {};
  for (const service of services) outcomes[service.outcome] = (outcomes[service.outcome] ?? 0) + 1;
  // Cuántos servicios tuvieron cada señal, no cuántas veces.
  for (const service of measured) for (const signal of Object.keys(service.signals) as UsageSignal[]) signals[signal] = (signals[signal] ?? 0) + 1;

  return {
    from,
    to,
    since,
    days,
    usage,
    total,
    services: {
      created,
      measured: measured.length,
      outcomes,
      viaCentral: measured.filter((s) => s.viaCentral).length,
      botMistake: measured.filter((s) => s.botMistake).length,
      signals,
      postsale: measured.filter((s) => USAGE_FIELDS.some((f) => s.postsale[f] > 0)).length,
    },
    perService: {
      usd: of(totalUsd),
      cop: of(totalCop),
      messages: of((u) => toRestaurant(u) + toCourier(u)),
      messagesRestaurant: of(toRestaurant),
      messagesCourier: of(toCourier),
      openaiCalls: of((u) => u.openaiCalls),
      tokens: of((u) => u.inputTokens + u.cachedTokens + u.outputTokens),
      geocodeCalls: of((u) => u.geocodeCalls),
      routeCalls: of((u) => u.routeCalls),
      withImage: of((u) => (u.images > 0 ? 1 : 0)),
    },
    allInUsd: costedServices ? totalUsd(total) / costedServices : null,
    allInCop: costedServices ? totalCop(total) / costedServices : null,
    times: {
      toConfirm: distribution(measured.map((s) => minutes(s.firstMessageAt, s.confirmedAt))),
      toAssign: distribution(measured.map((s) => minutes(s.confirmedAt, s.assignedAt))),
      toPickUp: distribution(measured.map((s) => minutes(s.assignedAt, s.pickedUpAt))),
      toDeliver: distribution(measured.map((s) => minutes(s.pickedUpAt, s.deliveredAt))),
    },
    restaurants: byRestaurant,
    quotaMonth: to.slice(0, 7),
    quota,
  };
}
