import { and, eq, gt, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";

import { addDays, dayStart, JORNADA_CUTOFF_MS } from "../domain/week";
import { duesDeadline, lastDueWeek, nextWeekStart } from "../domain/weekly-dues";
import { db } from "./client";
import { assignments, courierWeekPayments, couriers, settings, trips } from "./schema";
import { getServiceSchedule } from "./service-hours";
import { openTripCondition } from "./trip-lifecycle";

/**
 * Cuadre semanal (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»): qué semanas
 * debe cada moto y el registro de «Pagó». Las fechas y el plazo (el fin del
 * turno del martes, según el horario de ese día) están en `domain/weekly-dues.ts`.
 *
 * Una moto debe una semana si generó algo en ella (entregados, o cancelados con
 * cobro, igual que Finanzas), ya venció el plazo y la central no marcó «Pagó».
 * No aplica a los administradores que también salen (`couriers.is_admin`) ni a
 * las motos del simulador.
 */

export const WEEKLY_DUES_KEY = "weekly_dues";

/**
 * Desde qué semana (lunes) cuenta el cuadre. La primera vez que se lee queda
 * la semana siguiente: al subir esto nadie amanece bloqueado por semanas que ya
 * pagó en efectivo antes de que existiera.
 */
export async function getDuesStart(now = new Date()): Promise<string> {
  const read = async () => {
    const [row] = await db.select().from(settings).where(eq(settings.key, WEEKLY_DUES_KEY));
    const desde = (row?.value as { desde?: unknown } | undefined)?.desde;
    return typeof desde === "string" ? desde : null;
  };
  const saved = await read();
  if (saved) return saved;
  await db
    .insert(settings)
    .values({ key: WEEKLY_DUES_KEY, value: { desde: nextWeekStart(now) } })
    .onConflictDoNothing();
  return (await read()) ?? nextWeekStart(now);
}

/**
 * El lunes (`YYYY-MM-DD`) de la semana de cada instante, en SQL, por jornada y
 * no por calendario: lo del lunes antes de la 1:30 es de la semana anterior,
 * como en Finanzas (`domain/week.ts`). Si las dos cuentas no coinciden, la moto
 * queda debiendo una semana distinta de la que la central marca como pagada.
 */
const mondayOf = (instant: unknown) =>
  sql<string>`to_char(date_trunc('week', (${instant} at time zone 'America/Bogota') - make_interval(secs => ${sql.raw(String(JORNADA_CUTOFF_MS / 1000))})), 'YYYY-MM-DD')`;

/**
 * Las semanas en que cada moto generó algo entre `from` (lunes) y `to` (lunes,
 * excluido). Sin administradores ni motos simuladas.
 */
async function chargedWeeks(from: string, to: string, ids?: number[]): Promise<Map<number, Set<string>>> {
  const fromAt = dayStart(from);
  const toAt = dayStart(to);
  const at = sql`coalesce(${assignments.deliveredAt}, ${trips.cancelledAt})`;
  const rows = await db
    .selectDistinct({ courierId: couriers.id, week: mondayOf(at) })
    .from(assignments)
    .innerJoin(trips, eq(trips.id, assignments.tripId))
    .innerJoin(couriers, eq(couriers.id, assignments.courierId))
    .where(
      and(
        eq(couriers.isAdmin, false),
        eq(couriers.simulated, false),
        ids ? inArray(couriers.id, ids) : undefined,
        or(
          and(eq(trips.status, "delivered"), isNotNull(assignments.deliveredAt), gte(assignments.deliveredAt, fromAt), lt(assignments.deliveredAt, toAt)),
          and(eq(trips.status, "cancelled"), gt(trips.cancelFee, 0), gte(trips.cancelledAt, fromAt), lt(trips.cancelledAt, toAt)),
        ),
      ),
    );
  const weeks = new Map<number, Set<string>>();
  for (const r of rows) weeks.set(r.courierId, (weeks.get(r.courierId) ?? new Set()).add(r.week));
  return weeks;
}

export type OwedWeeks = Map<number, string[]>;

/**
 * Las semanas vencidas sin pagar de cada moto (solo las que deben algo), de la
 * más vieja a la más nueva.
 *
 * Con `honorWaiver`, las semanas que ya estaban vencidas cuando la central la
 * conectó igual (`couriers.dues_waived_at`) no cuentan: así la desconexión al
 * vencer el plazo y el algoritmo respetan esa decisión. Al escribir «hola» y en Flota
 * se mira todo.
 */
export async function owedWeeks({ ids, now = new Date(), honorWaiver = false }: { ids?: number[]; now?: Date; honorWaiver?: boolean } = {}): Promise<OwedWeeks> {
  if (ids && !ids.length) return new Map();
  const [start, schedule] = await Promise.all([getDuesStart(now), getServiceSchedule()]);
  const last = lastDueWeek(now, schedule);
  if (last < start) return new Map();

  const charged = await chargedWeeks(start, addDays(last, 7), ids);
  if (!charged.size) return new Map();
  const owingIds = [...charged.keys()];
  const [paid, waivers] = await Promise.all([
    db
      .select({ courierId: courierWeekPayments.courierId, week: courierWeekPayments.weekStart })
      .from(courierWeekPayments)
      .where(and(inArray(courierWeekPayments.courierId, owingIds), gte(courierWeekPayments.weekStart, start))),
    honorWaiver
      ? db.select({ id: couriers.id, at: couriers.duesWaivedAt }).from(couriers).where(and(inArray(couriers.id, owingIds), isNotNull(couriers.duesWaivedAt)))
      : Promise.resolve([]),
  ]);
  const paidSet = new Set(paid.map((p) => `${p.courierId}|${p.week}`));
  const waivedAt = new Map(waivers.map((w) => [w.id, w.at]));

  const owed: OwedWeeks = new Map();
  for (const [courierId, weeks] of charged) {
    const waived = waivedAt.get(courierId);
    const list = [...weeks]
      .filter((w) => !paidSet.has(`${courierId}|${w}`))
      .filter((w) => !waived || duesDeadline(w, schedule) > waived)
      .sort();
    if (list.length) owed.set(courierId, list);
  }
  return owed;
}

/** Si la moto debe algún cuadre vencido (sin contar la excepción de la central). */
export async function owesDues(courierId: number, now = new Date()): Promise<boolean> {
  return (await owedWeeks({ ids: [courierId], now })).has(courierId);
}

/** Las semanas de esas motos que la central ya marcó como pagadas, con cuándo. */
export async function weekPayments(week: string, ids: number[]) {
  if (!ids.length) return new Map<number, Date>();
  const rows = await db
    .select({ courierId: courierWeekPayments.courierId, paidAt: courierWeekPayments.paidAt })
    .from(courierWeekPayments)
    .where(and(eq(courierWeekPayments.weekStart, week), inArray(courierWeekPayments.courierId, ids)));
  return new Map(rows.map((r) => [r.courierId, r.paidAt]));
}

/** «Pagó» en Finanzas: marca o desmarca la semana (lunes) de esa moto. */
export async function setWeekPaid(courierId: number, week: string, paid: boolean, userId: number | null = null) {
  if (paid) {
    await db.insert(courierWeekPayments).values({ courierId, weekStart: week, paidByUserId: userId }).onConflictDoNothing();
  } else {
    await db.delete(courierWeekPayments).where(and(eq(courierWeekPayments.courierId, courierId), eq(courierWeekPayments.weekStart, week)));
  }
}

/**
 * Al vencer el plazo: las motos conectadas que deben y no llevan nada encima
 * quedan desconectadas. La que lleva pedidos termina lo suyo (el algoritmo ya
 * no le da más) y queda desconectada en el tick siguiente a su última entrega.
 * La que está en pausa la maneja la central. Devuelve las que se desconectaron,
 * para avisarles.
 */
export async function disconnectOwing(now = new Date()): Promise<{ id: number; phone: string }[]> {
  const connected = await db
    .select({ id: couriers.id })
    .from(couriers)
    .where(and(eq(couriers.active, true), eq(couriers.status, "available"), eq(couriers.isAdmin, false), eq(couriers.simulated, false)));
  if (!connected.length) return [];
  const owed = await owedWeeks({ ids: connected.map((c) => c.id), now, honorWaiver: true });
  if (!owed.size) return [];

  const ids = [...owed.keys()];
  const carrying = await db
    .selectDistinct({ courierId: assignments.courierId })
    .from(assignments)
    .innerJoin(trips, eq(trips.id, assignments.tripId))
    .where(and(inArray(assignments.courierId, ids), openTripCondition()));
  const busy = new Set(carrying.map((r) => r.courierId));
  const idle = ids.filter((id) => !busy.has(id));
  if (!idle.length) return [];

  // Condicional: si en el medio le entró un pedido (queda `busy`) o ya se desconectó, no se toca.
  return db
    .update(couriers)
    .set({ status: "offline" })
    .where(and(inArray(couriers.id, idle), eq(couriers.status, "available"), eq(couriers.active, true)))
    .returning({ id: couriers.id, phone: couriers.phone });
}
