import { expireGooglePoints, purgeOldAddressLookups, purgeOldMedia, purgeOldPositions, refreshUsageDaily, runDemand, releaseIdleControls, runPushAlerts, runRetention, simulatorEnabled } from "@dispatch/shared/db";

import { handleClosing } from "@/bot/closing";
import { runCourierDayReports } from "@/bot/courier-day-report";
import { disconnectOwingCouriers, noticeLateRestaurants, noticeLostGps, notifyAssigned, notifyReassigned, nudgeIdlePayments, remindClosingDebts, remindCouriers, sendDeferredTickets, sendMissedOrderPointers } from "@/bot/notify";
import { offerFreedCapacity, remindUnconfirmed } from "@/bot/order";
import { recordWorkerTick } from "@/db/queries/worker-heartbeat";
import { closeSimulatedDebts } from "@/simulator/plan";
import { runEngine, runReassign } from "@/dispatch/engine";

import { isInternal } from "../auth";

export const dynamic = "force-dynamic";

/** Cada cuánto se borran las posiciones de más de 24 horas: no hace falta en cada tick. */
const PURGE_EVERY_MS = 10 * 60_000;
let lastPurge = 0;

/** Cada cuánto se revisa quién debe el cuadre semanal: el plazo es una vez por
 *  semana y la moto que debe ya no recibe pedidos, no hace falta en cada tick. */
const DUES_SWEEP_EVERY_MS = 60_000;
let lastDuesSweep = 0;
/** Cada cuánto se busca moto para los pedidos que no se recibieron por demanda. */
const FREED_OFFER_EVERY_MS = 60_000;
/** Cada cuánto se buscan resúmenes que el restaurante dejó sin confirmar. */
const UNCONFIRMED_EVERY_MS = 15_000;
let lastFreedOffer = 0;
let lastUnconfirmed = 0;

/** Cada cuánto se limpian las fotos de los chats (por días y por espacio): es barato, pero no hace falta en cada tick. */
const MEDIA_PURGE_EVERY_MS = 60 * 60_000;
let lastMediaPurge = 0;

/** Cada cuánto se aplica la retención de datos (db/retention.ts). */
const RETENTION_EVERY_MS = 60 * 60_000;
let lastRetention = 0;

/** Cada cuánto se ponen al día los totales de métricas y costos por día. */
const USAGE_EVERY_MS = 60 * 60_000;
let lastUsage = 0;

/**
 * Lo que tiene que pasar "cada tanto" aunque nadie esté mirando. Lo llama el
 * worker (scripts/worker.mjs) cada pocos segundos: mide la demanda y corre el
 * engine, que le da moto a los viajes que quedaron esperando; avisa por
 * WhatsApp y le recuerda al motorizado lo que le falta marcar.
 * Al final manda al celular de la central las alertas del portal que acaban
 * de pasar (chat que pide ayuda, moto asignada, datáfono sin devolver), aunque nadie tenga el portal
 * abierto.
 *
 * Es seguro llamarlo seguido y en paralelo: cada viaje se reclama con un
 * UPDATE condicional, así que dos ticks nunca asignan el mismo.
 */
export async function POST(request: Request) {
  if (!isInternal(request)) return new Response("Unauthorized", { status: 401 });

  // Primero la demanda: el engine evalúa en este mismo tick con el modo que
  // sale de ella (alta = pico, baja = valle).
  try {
    await runDemand();
  } catch (error) {
    console.error("[tick] no se pudo medir la demanda:", error);
  }

  // Cuadre semanal vencido (al terminar el turno del martes): la moto que debe y no lleva
  // nada queda desconectada; la que lleva pedidos, al entregar el último.
  // Antes del engine: así no alcanza a recibir uno nuevo en este tick.
  if (Date.now() - lastDuesSweep >= DUES_SWEEP_EVERY_MS) {
    lastDuesSweep = Date.now();
    try {
      const disconnected = await disconnectOwingCouriers();
      if (disconnected.length) console.log(`[tick] desconectadas por cuadre pendiente: ${disconnected.join(", ")}`);
    } catch (error) {
      console.error("[tick] no se pudo revisar el cuadre semanal:", error);
    }
  }

  // El engine es el único que asigna en automático.
  const assigned = await runEngineSafely();
  for (const id of assigned) {
    try {
      await notifyAssigned(id);
    } catch (error) {
      console.error(`[tick] no se pudo avisar del viaje ${id}:`, error);
    }
  }

  // Los que van a llegar muy tarde a recoger y otra moto recoge claramente antes (settings.engine_config.reasignacion).
  try {
    for (const change of await runReassign()) {
      try {
        await notifyReassigned(change);
      } catch (error) {
        console.error(`[tick] no se pudo avisar el cambio de moto del viaje ${change.tripId}:`, error);
      }
    }
  } catch (error) {
    console.error("[tick] no se pudo revisar la reasignación:", error);
  }

  // Los pedidos que no se recibieron por falta de motos: si ya alcanza una, se le ofrece al restaurante.
  if (Date.now() - lastFreedOffer >= FREED_OFFER_EVERY_MS) {
    lastFreedOffer = Date.now();
    try {
      const offered = await offerFreedCapacity();
      if (offered.length) console.log(`[tick] pedidos ofrecidos otra vez por cupo libre: ${offered.join(", ")}`);
    } catch (error) {
      console.error("[tick] no se pudo ofrecer el cupo libre:", error);
    }
  }

  // El resumen que el restaurante dejó sin confirmar: un recordatorio con el botón.
  if (Date.now() - lastUnconfirmed >= UNCONFIRMED_EVERY_MS) {
    lastUnconfirmed = Date.now();
    try {
      const reminded = await remindUnconfirmed();
      if (reminded.length) console.log(`[tick] recordatorio de confirmar a ${reminded.length} chat(s)`);
    } catch (error) {
      console.error("[tick] no se pudo recordar el resumen sin confirmar:", error);
    }
  }

  // El aviso por la app que no abrió el pedido en 90 s: respaldo por WhatsApp.
  try {
    const missed = await sendMissedOrderPointers();
    if (missed.length) console.log(`[tick] aviso por WhatsApp de respaldo a ${missed.length} pedido(s)`);
  } catch (error) {
    console.error("[tick] no se pudo mandar el aviso de respaldo:", error);
  }

  // Los pedidos que esperaban a que terminara otra entrega: ya es su turno.
  try {
    await sendDeferredTickets();
  } catch (error) {
    console.error("[tick] no se pudieron mandar los pedidos en espera:", error);
  }

  // A quien no ha salido o no ha recogido a tiempo, se le recuerda una vez.
  let reminded: number[] = [];
  try {
    reminded = await remindCouriers();
  } catch (error) {
    console.error("[tick] no se pudieron mandar los recordatorios:", error);
  }

  // Al restaurante cuya moto se va a pasar de la hora prometida, se le avisa una vez con la hora nueva.
  try {
    await noticeLateRestaurants();
  } catch (error) {
    console.error("[tick] no se pudo avisar la demora a los restaurantes:", error);
  }

  // La moto conectada que perdió el GPS: que revise Traccar (#36).
  try {
    await noticeLostGps();
  } catch (error) {
    console.error("[tick] no se pudo avisar el GPS perdido:", error);
  }

  // Con demanda baja, quien quedó libre y debe plata: «Aprovecha: pasa por X a
  // pagar», una vez (docs/FLUJO-DOMICILIARIO.md, «Pendientes de regreso»).
  try {
    await nudgeIdlePayments();
  } catch (error) {
    console.error("[tick] no se pudo avisar la plata por pagar:", error);
  }

  // Unos minutos antes de que cierre un restaurante, quien le deba el datáfono
  // o la plata recibe «⏰ X cierra pronto: pasa a devolver / a pagar» (#61).
  try {
    await remindClosingDebts();
  } catch (error) {
    console.error("[tick] no se pudieron avisar los pendientes por cierre:", error);
  }

  // Cierre de cada restaurante: el recordatorio antes de su hora límite y,
  // pasada, el pedido a medio armar ya no se recibe.
  try {
    await handleClosing();
  } catch (error) {
    console.error("[tick] no se pudo revisar el cierre de los restaurantes:", error);
  }

  // Simulador: el número de prueba cuya moto ya no tiene pedidos queda libre.
  if (simulatorEnabled()) {
    try {
      await releaseIdleControls();
    } catch (error) {
      console.error("[tick] no se pudieron soltar las motos simuladas:", error);
    }
    // La moto simulada que se maneja sola cierra su pendiente de regreso.
    try {
      await closeSimulatedDebts();
    } catch (error) {
      console.error("[tick] no se pudieron cerrar los pendientes simulados:", error);
    }
  }

  // No se guarda el recorrido: las posiciones de más de 24 horas se borran.
  if (Date.now() - lastPurge >= PURGE_EVERY_MS) {
    lastPurge = Date.now();
    try {
      const purged = await purgeOldPositions();
      if (purged.couriers || purged.evaluations) console.log(`[tick] posiciones de más de 24 h borradas: ${purged.couriers} motos, ${purged.evaluations} evaluaciones`);
    } catch (error) {
      console.error("[tick] no se pudieron borrar las posiciones viejas:", error);
    }
  }

  // Las fotos de los chats: las de más de 30 días se borran, y si la carpeta o el disco
  // pasan de su tope, las más viejas hasta bajar (`MEDIA_*`, docs/OPERACION.md).
  if (Date.now() - lastMediaPurge >= MEDIA_PURGE_EVERY_MS) {
    lastMediaPurge = Date.now();
    try {
      const purged = await purgeOldMedia();
      if (purged.ttl || purged.space || purged.foldersRemoved) {
        console.log(`[tick] fotos borradas: ${purged.ttl} por tiempo, ${purged.space} por espacio (${Math.round(purged.freedBytes / 1024)} kB)`);
      }
    } catch (error) {
      console.error("[tick] no se pudieron limpiar las fotos:", error);
    }
  }

  // Lo que crece sin límite (webhooks atendidos, evaluaciones del engine y
  // chats viejos) se borra según su retención, una vez por hora (#103).
  if (Date.now() - lastRetention >= RETENTION_EVERY_MS) {
    lastRetention = Date.now();
    try {
      const r = await runRetention();
      if (r.processedMessages || r.engineEvaluations || r.messages || r.usageEvents) {
        console.log(
          `[tick] retención: ${r.processedMessages} webhooks, ${r.engineEvaluations} evaluaciones, ${r.messages} mensajes y ${r.usageEvents} eventos de métricas borrados`,
        );
      }
    } catch (error) {
      console.error("[tick] no se pudo aplicar la retención:", error);
    }
    // Las coordenadas de Google del directorio de direcciones vencen a los 30 días (sus condiciones).
    try {
      const expired = await expireGooglePoints();
      if (expired) console.log(`[tick] directorio: ${expired} puntos de Google de más de 30 días borrados`);
      const lookups = await purgeOldAddressLookups();
      if (lookups) console.log(`[tick] directorio: ${lookups} consultas de más de 180 días borradas`);
    } catch (error) {
      console.error("[tick] no se pudieron vencer los puntos de Google:", error);
    }
  }

  // Los totales de métricas y costos por día (docs/METRICAS-Y-COSTOS.md).
  if (Date.now() - lastUsage >= USAGE_EVERY_MS) {
    lastUsage = Date.now();
    try {
      await refreshUsageDaily();
    } catch (error) {
      console.error("[metricas] no se pudieron guardar los totales del día:", error);
    }
  }

  // Al final: así la moto que se acaba de asignar en este mismo tick ya avisa.
  let alerted = 0;
  try {
    alerted = (await runPushAlerts()).length;
  } catch (error) {
    console.error("[tick] no se pudieron mandar las alertas al celular:", error);
  }

  // Reporte del día a los domiciliarios, si está prendido el envío solo (Finanzas).
  try {
    await runCourierDayReports();
  } catch (error) {
    console.error("[tick] no se pudo enviar el reporte del día a los domiciliarios:", error);
  }

  // La vuelta terminó: `/api/health` usa esta hora para saber si la
  // asignación sigue andando. Al final, para que un tick que falla antes no cuente.
  try {
    await recordWorkerTick();
  } catch (error) {
    console.error("[tick] no se pudo anotar la vuelta:", error);
  }

  return Response.json({ assigned, reminded, alerted });
}

/** Un engine caído no puede tumbar el tick: los pedidos siguen esperando. */
async function runEngineSafely(): Promise<number[]> {
  try {
    return await runEngine();
  } catch (error) {
    console.error("[tick] el engine falló:", error);
    return [];
  }
}
