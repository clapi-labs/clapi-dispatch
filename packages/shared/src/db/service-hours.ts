import { eq } from "drizzle-orm";

import { hoursAt, normalizeSchedule, validateSchedule, type ServiceHours, type ServiceHoursNow, type ServiceSchedule } from "../domain/service-hours";
import { db } from "./client";
import type { Restaurant } from "./restaurants";
import { settings } from "./schema";

export const SERVICE_HOURS_KEY = "service_hours";

/** El horario como lo dejó la central: el general y los de los días que tienen el suyo. */
export async function getServiceSchedule(): Promise<ServiceSchedule> {
  const [row] = await db.select().from(settings).where(eq(settings.key, SERVICE_HOURS_KEY));
  return normalizeSchedule(row?.value);
}

/** La hora de inicio y la hora límite por defecto que rigen en ese momento (hoy, si no se dice otro). */
export async function getServiceHours(now = new Date()): Promise<ServiceHoursNow> {
  return hoursAt(await getServiceSchedule(), now);
}

/** Guarda el horario; sin `byDay` ni `special`, el mismo para todos los días. */
export async function setServiceHours(input: ServiceHours & { byDay?: ServiceSchedule["byDay"]; special?: ServiceSchedule["special"] }): Promise<ServiceSchedule> {
  const value = normalizeSchedule(input);
  await db.insert(settings).values({ key: SERVICE_HOURS_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  return value;
}

/** Revisa lo que manda el portal. */
export const validateServiceHours = validateSchedule;

/** El horario de un restaurante: el inicio de todos y su hora límite, o la de
 *  por defecto si no tiene una propia (o no está registrado). */
export function hoursFor(restaurant: Pick<Restaurant, "orderDeadline"> | null, hours: ServiceHoursNow) {
  return { opensAt: hours.opensAt, deadline: restaurant?.orderDeadline ?? hours.defaultDeadline, closed: hours.closed };
}
