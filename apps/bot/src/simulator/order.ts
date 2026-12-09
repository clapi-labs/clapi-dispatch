import { eq } from "drizzle-orm";

import { assignTripTo, db, isRealGpsCourier, meterTurn, quoteByDistance, schema, updateSimulatorConfig } from "@dispatch/shared/db";
import { emptyDelivery } from "@dispatch/shared";

import { notifyAssigned } from "@/bot/notify";
import { createTrip } from "@/db/queries/trips";
import { dispatchTrip } from "@/dispatch/engine";

/**
 * Un pedido creado desde el mapa del simulador, sin WhatsApp. Se crea y se
 * despacha igual que uno confirmado por el restaurante: lo que cambia es que no
 * hay chat al que avisarle.
 *
 * Con `courierId`, es el viaje de prueba de una moto real con GPS (issue #42):
 * se le asigna a ella, como si lo hiciera la central, y el algoritmo no lo toca.
 * Recibe los mensajes en su WhatsApp y el GPS marca las llegadas.
 */
export function createSimulatedOrder(input: SimulatedOrder) {
  return meterTurn({ conversationId: null }, () => createOrder(input));
}

type SimulatedOrder = { restaurantId: number; lat: number; lng: number; readyInMinutes: number; courierId?: number | null };

async function createOrder(input: SimulatedOrder) {
  if (input.courierId != null && !(await isRealGpsCourier(input.courierId))) return { error: "No es una moto real con GPS" } as const;

  const [restaurant] = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, input.restaurantId)).limit(1);
  if (!restaurant?.knownPickupLocation) return { error: "Ese restaurante no tiene ubicación" } as const;

  const delivery = { lat: input.lat, lng: input.lng };
  const quote = await quoteByDistance(restaurant.knownPickupLocation, delivery, { restaurantId: restaurant.id });
  if (!quote.routable) return { error: "Ese punto queda fuera de las zonas de servicio o del mapa de calles: no se puede cotizar." } as const;
  if (quote.price === null) return { error: "La tabla de tarifas por km está vacía: no se puede cotizar." } as const;
  const draft = {
    ...emptyDelivery(),
    direccionEntrega: `Punto del simulador (${input.lat.toFixed(5)}, ${input.lng.toFixed(5)})`,
    direccionUbicada: null,
    ubicacionEntrega: delivery,
    nombreCliente: "Cliente simulado",
    listoEnMinutos: input.readyInMinutes,
    listoDesde: new Date().toISOString(),
    cotizacion: {
      precio: quote.price,
      km: quote.km,
      fuente: quote.source,
      desglose: quote.breakdown
        ? {
            tabla: quote.breakdown.table,
            ajuste: quote.breakdown.adjustment,
            zona: quote.breakdown.zone?.name ?? null,
            regla: quote.breakdown.rule ? { nombre: quote.breakdown.rule.name, precio: quote.breakdown.rule.price } : null,
          }
        : null,
    },
  };
  const trip = await createTrip(null, { origenRestaurante: restaurant.name, mensajeOrigen: null }, draft, quote.price, null, restaurant);
  await updateSimulatorConfig((c) => ({ trips: [...c.trips, trip.id] }));

  if (input.courierId != null) {
    const assigned = await assignTripTo(trip.id, input.courierId, { byHand: true });
    if (!assigned) return { error: `Se creó el ${trip.code}, pero la moto no está conectada: escríbele «hola» al bot desde su WhatsApp y asígnalo desde Viajes` } as const;
    await notifyAssigned(trip.id);
    return { tripId: trip.id, code: trip.code } as const;
  }

  if (await dispatchTrip(trip.id)) await notifyAssigned(trip.id);
  return { tripId: trip.id, code: trip.code } as const;
}
