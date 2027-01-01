import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  date,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import type { Interpretation, OrderDraft, PaymentMethod } from "../domain/extraction";
import type { OfferOutcome } from "../domain/dispatch/types";
import type { DeliveryPlace, RouteStop } from "../domain/phase";
import type { DemandConfig, DemandLevel, DemandMetrics, DemandSignal } from "../domain/demand";
import type { AllocationPhase, UsageAudience, UsageKind, UsageSender, UsageSignal } from "../domain/metering";
import type { ReturnDebtReason } from "../domain/return-debts";
import type { DayUsage } from "../domain/usage-stats";

/**
 * Esquema de CLAPI Dispatch.
 *
 * Qué se trajo de CLAPI (sin cambios de fondo): `conversations`, `messages`,
 * `processed_messages` — el canal de WhatsApp es el mismo problema sin
 * importar qué hay del otro lado del chat.
 *
 * Qué se fue: todo el catálogo (`categories`, `products`, `options`,
 * `promotions`) y el carrito (`order_items`). No hay nada que vender, solo
 * viajes que despachar.
 *
 * Qué es nuevo: `restaurants` (quién pide), `trips` (qué se pide),
 * `couriers` con ubicación en vivo, y `dispatch_offers` — el historial de
 * cada oferta de los 15 s, que `deliveries` en CLAPI no necesitaba porque ahí
 * la asignación era manual y de un solo intento.
 */

// ---------------------------------------------------------------------------
// Canal de WhatsApp (igual que CLAPI)
// ---------------------------------------------------------------------------

export const conversations = pgTable(
  "conversations",
  {
    id: serial("id").primaryKey(),
    /** El número del restaurante que le escribe a la agencia. */
    phone: text("phone").notNull().unique(),
    displayName: text("display_name"),
    botPaused: boolean("bot_paused").notNull().default(false),
    /** Por qué el bot se apartó y le pasó la conversación a una persona. */
    escalationReason: text("escalation_reason"),
    /**
     * El pedido a medio armar. Es la memoria entre mensajes: el restaurante
     * puede mandar la dirección en uno y el teléfono en el siguiente, y el
     * bot no puede olvidar el primero al leer el segundo. Se vacía al crear
     * el viaje o al escalar.
     */
    draft: jsonb("draft").$type<OrderDraft>(),
    /** Cuántas veces se repreguntó por el pedido en curso. */
    failedAttempts: integer("failed_attempts").notNull().default(0),
    /** El último mensaje entrante (`messages.id`) que el bot ya respondió. El
     *  bot espera unos segundos antes de responder y junta lo que llegó en
     *  ese tiempo: lo posterior a este id es lo que falta por procesar. */
    processedThroughMessageId: integer("processed_through_message_id"),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    /** Cuándo se le dijo por última vez que estaba fuera de horario: el aviso
     *  no se repite hasta la próxima jornada (`domain/service-hours.ts`). */
    closedNoticeAt: timestamp("closed_notice_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_last_message_idx").on(t.lastMessageAt)],
);

export type MessageRole = "restaurant" | "bot" | "agent";
export type MediaStatus = "stored" | "expired";
export type MediaExpiredReason = "ttl" | "space";

/** Lo que el bot necesita de un mensaje entrante para procesarlo más tarde. */
export type IncomingPayload = (
  | { kind: "text"; text: string }
  /** `mediaId`: el id de Meta para descargarla (en el chat simulado, una ruta local). */
  | { kind: "image"; mediaId: string; caption: string | null }
  | { kind: "button"; buttonId: string; title: string }
  | { kind: "location"; lat: number; lng: number; label: string | null }
  | { kind: "unsupported"; type: string }
) & {
  /** El wamid del mensaje que el restaurante citó, si respondió a uno. */
  replyTo?: string | null;
};

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    conversationId: integer("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").notNull().$type<MessageRole>(),
    text: text("text").notNull().default(""),
    waMessageId: text("wa_message_id"),
    /** El viaje del que habla este mensaje, si habla de uno. Cuando el
     *  restaurante responde citando un mensaje nuestro, por aquí se sabe a
     *  qué pedido se refiere. */
    tripId: integer("trip_id"),
    /** El wamid del mensaje que este cita (solo los que envía el bot o un
     *  asesor; lo que cita el restaurante va en `incoming.replyTo`). El portal
     *  lo muestra encima de la burbuja, como WhatsApp. */
    replyToWaMessageId: text("reply_to_wa_message_id"),
    /** El mensaje entrante tal como llegó (texto, botón o ubicación), para
     *  procesarlo después de la espera aunque `text` sea solo su resumen. */
    incoming: jsonb("incoming").$type<IncomingPayload>(),
    /** Lo que extrajo el modelo de este mensaje, antes de validar que esté
     *  completo. Queda guardado para poder auditar por qué un viaje pidió
     *  una repregunta. */
    extraction: jsonb("extraction").$type<Interpretation>(),
    /** La foto del mensaje, si la trae: solo la referencia, nunca los bytes (el
     *  archivo vive en el disco del servidor, ver `@dispatch/shared/media`).
     *  `mediaPath` es relativo a la carpeta de fotos: `AAAA-MM-DD/<uuid>.webp`. */
    mediaPath: text("media_path"),
    mediaMime: text("media_mime"),
    mediaBytes: integer("media_bytes"),
    mediaWidth: integer("media_width"),
    mediaHeight: integer("media_height"),
    /** El nombre del archivo de un documento («cotizacion.pdf»), para mostrarlo y descargarlo así. */
    mediaName: text("media_name"),
    /** `stored`: el archivo está en disco. `expired`: la limpieza lo borró (la
     *  fila queda para que el chat muestre que hubo una imagen). */
    mediaStatus: text("media_status").$type<MediaStatus>(),
    /** Por qué se borró: `ttl` (pasó el tiempo de retención) o `space` (tope de espacio). */
    mediaExpiredReason: text("media_expired_reason").$type<MediaExpiredReason>(),
    mediaExpiredAt: timestamp("media_expired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("messages_conversation_idx").on(t.conversationId, t.id),
    index("messages_wa_message_idx").on(t.waMessageId),
    // La limpieza solo mira las fotos que siguen en disco, de la más vieja a la más nueva.
    index("messages_media_stored_idx").on(t.createdAt).where(sql`${t.mediaStatus} = 'stored'`),
  ],
);

/** Los wamid ya atendidos: Meta reintenta el webhook y no se responde dos
 *  veces. Se borran a los 14 días (domain/retention.ts); el índice por fecha es
 *  para esa limpieza. */
export const processedMessages = pgTable(
  "processed_messages",
  {
    waMessageId: text("wa_message_id").primaryKey(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("processed_messages_processed_at_idx").on(t.processedAt)],
);

/**
 * El ID de usuario de WhatsApp (BSUID, `US.1349…`) y el teléfono que le
 * corresponde. Quien tiene nombre de usuario en WhatsApp llega sin teléfono,
 * solo con ese ID (10/12: el bot descartaba sus mensajes). Se anota cada vez
 * que Meta manda los dos, o cuando la persona comparte su número con el botón
 * que el bot le manda; con esto sus mensajes siguen llegando a su chat de siempre.
 */
export const waUserIds = pgTable("wa_user_ids", {
  userId: text("user_id").primaryKey(),
  phone: text("phone").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Restaurantes — registro liviano, no multi-tenant con login
// ---------------------------------------------------------------------------

/**
 * No hay aislamiento de datos por restaurante (eso sería multi-tenant de
 * verdad, con su propio login — fuera de alcance del MVP). Esta tabla existe
 * para no repetir la dirección de recogida en cada mensaje y para que las
 * métricas ("¿qué restaurante pide más?") no dependan de texto libre
 * reescrito cada vez distinto.
 */
export const restaurants = pgTable(
  "restaurants",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    /** El wa_id de quien escribe a la agencia. Único: cada número de
     *  restaurante es una sola fila, aunque escriba "donde siempre" cada vez
     *  con un nombre ligeramente distinto. Opcional: puede no tener WhatsApp. */
    phone: text("phone").unique(),
    /** Foto pequeña, como data URL. */
    photo: text("photo"),
    /** La dirección de recogida que más se repite para este restaurante.
     *  Se completa con la primera entrega confirmada y de ahí en adelante se
     *  usa como respaldo si el mensaje no la trae. */
    knownPickupAddress: text("known_pickup_address"),
    knownPickupLocation: jsonb("known_pickup_location").$type<{ lat: number; lng: number }>(),
    /** Lo que ayuda al motorizado a encontrar la recogida: "Local 12, entrada
     *  por el parqueadero". Va en la ficha junto a la dirección. */
    pickupDetail: text("pickup_detail"),
    /** Hasta qué hora recibe servicios, "HH:MM" de Cali (puede pasar la
     *  medianoche). Null: la hora límite por defecto de la agencia. */
    orderDeadline: text("order_deadline"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("restaurants_phone_idx").on(t.phone)],
);

// ---------------------------------------------------------------------------
// Viajes
// ---------------------------------------------------------------------------

export type TripStatus = "pending" | "assigned" | "en_route" | "delivered" | "cancelled";

/** `delivery`: llevar la comida del restaurante a su cliente. `errand`: un
 *  encargo, comprarle o traerle algo al restaurante (domain/errand.ts). Lo crea
 *  la central desde la conversación y solo ella lo asigna. */
export type TripKind = "delivery" | "errand";

/** El contador del código de cada pedido (`B-12`): de 0 (A-00) a 2599 (Z-99)
 *  y vuelve a empezar. Ver `trip-code.ts`. */
export const tripCodeSeq = pgSequence("trip_code_seq", { startWith: 0, minValue: 0, maxValue: 2599, cycle: true });

/**
 * El directorio de direcciones (docs/DIRECCIONES-Y-ZONAS.md, «Directorio de
 * direcciones»): cada dirección escrita de cualquier forma tiene una sola fila
 * por su clave (`canonicalAddress`) y municipio, con el punto que se le
 * conoce. Se consulta antes que Google; sirve a todos los restaurantes porque
 * guarda el punto, no el precio.
 *
 * `source` dice de dónde salió el punto. El de Google (o Places) solo se puede
 * guardar 30 días (`locatedAt`): luego se borra la coordenada y la fila queda.
 * El pin del restaurante, el de la central y el de las entregas son nuestros y
 * no vencen.
 */
export type AddressSource = "google" | "pin" | "delivery" | "central";

export const addresses = pgTable(
  "addresses",
  {
    id: serial("id").primaryKey(),
    /** `cali`, o el municipio que nombra (`jamundi`, `yumbo`…). */
    municipality: text("municipality").notNull(),
    key: text("key").notNull(),
    kind: text("kind").notNull().$type<"street" | "name">(),
    /** Como se escribió la primera vez, para mostrarla. */
    text: text("text").notNull(),
    location: jsonb("location").$type<{ lat: number; lng: number }>(),
    source: text("source").$type<AddressSource>(),
    /** Cuándo se ubicó con ese `source`: el de Google vence a los 30 días. */
    locatedAt: timestamp("located_at", { withTimezone: true }),
    /** El lugar de Google («Conjunto Residencial Santa Clara, Cra 9 #8-76»). */
    place: text("place"),
    /** El barrio, para nombrar la entrega. */
    neighborhood: text("neighborhood"),
    /** Google dijo que el punto es de unidades: se piden torre y apto. */
    unit: boolean("unit").notNull().default(false),
    /** Se ubicó por un nombre, sin vía ni placa. */
    byName: boolean("by_name").notNull().default(false),
    uses: integer("uses").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** Por qué espera a la central en «Direcciones» (nulo: no espera). */
    review: text("review").$type<AddressReview>(),
    reviewSince: timestamp("review_since", { withTimezone: true }),
    /** La central dijo que no es una dirección válida: no se busca en Google y se le pide corregirla al restaurante. */
    invalidAt: timestamp("invalid_at", { withTimezone: true }),
    /** La central dijo que es la misma que otra («Unidad Reserva Campestre» y
     *  «Reserva Campestre Pance»): se usa el punto de esa, y los pedidos quedan con ella. */
    aliasOf: integer("alias_of").references((): AnyPgColumn => addresses.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("addresses_municipality_key_idx").on(t.municipality, t.key),
    index("addresses_located_at_idx").on(t.locatedAt),
    index("addresses_review_idx").on(t.review),
    // Buscar direcciones parecidas (trigramas, pg_trgm): «reserva campestre» encuentra «reserva campestre pance».
    index("addresses_key_trgm_idx").using("gin", t.key.op("gin_trgm_ops")),
  ],
);

/**
 * Cada vez que el bot ubica una entrega escrita, de dónde salió el punto: del
 * directorio, de Google, de Places, o no se ubicó (pasó a la central) o el
 * mapa no respondió. Es lo que muestra «Direcciones», «Cómo va aprendiendo».
 * Se borra a los 180 días.
 */
export const addressLookups = pgTable(
  "address_lookups",
  {
    id: serial("id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    outcome: text("outcome").notNull().$type<AddressLookupOutcome>(),
    addressId: integer("address_id").references(() => addresses.id, { onDelete: "set null" }),
  },
  (t) => [index("address_lookups_at_idx").on(t.at)],
);

export type AddressLookupOutcome = "directory" | "google" | "places" | "not_found" | "failed";

/**
 * - `not_found`: ni Google ni Places la ubicaron y pasó a la central.
 * - `guessed`: había varios lugares con ese nombre y se tomó el más cercano (❓).
 * - `mismatch`: el domiciliario entregó a más de 50 m del punto guardado.
 * - `no_point`: se entregó una dirección sin punto (la central dio solo el precio).
 * - `far`: una parada del domiciliario a más de 1 km del punto, fuera del
 *   restaurante, o Google la ubicó lejos de donde caen las direcciones parecidas.
 */
export type AddressReview = "not_found" | "guessed" | "mismatch" | "no_point" | "far";

/**
 * Cada vez que la central fija el punto de una dirección: el anterior, el nuevo
 * y quién. Antes no quedaba rastro y no se podía saber cuándo ni quién movió
 * un punto (Calle 48 # 94-80, 13/12).
 */
export const addressPointChanges = pgTable(
  "address_point_changes",
  {
    id: serial("id").primaryKey(),
    addressId: integer("address_id")
      .notNull()
      .references(() => addresses.id, { onDelete: "cascade" }),
    oldLocation: jsonb("old_location").$type<{ lat: number; lng: number }>(),
    oldSource: text("old_source"),
    newLocation: jsonb("new_location").notNull().$type<{ lat: number; lng: number }>(),
    /** A cuántos metros quedó del punto anterior; nulo si no tenía. */
    movedM: real("moved_m"),
    /** El usuario del portal que lo fijó. */
    userId: integer("user_id"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("address_point_changes_address_idx").on(t.addressId)],
);

/**
 * Dónde paró el domiciliario a entregar cada pedido de una dirección
 * (docs/DIRECCIONES-Y-ZONAS.md, «Las entregas confirman el punto»): es el punto
 * real de la puerta. `confirmed`, a 50 m o menos del punto guardado; `review`,
 * entre 50 y 300 m (lo decide la central); `ignored`, más lejos (entregó en
 * otro lado o marcó tarde).
 */
export const addressObservations = pgTable(
  "address_observations",
  {
    id: serial("id").primaryKey(),
    addressId: integer("address_id")
      .notNull()
      .references(() => addresses.id, { onDelete: "cascade" }),
    tripId: integer("trip_id").references(() => trips.id, { onDelete: "set null" }),
    location: jsonb("location").notNull().$type<{ lat: number; lng: number }>(),
    /** A cuántos metros del punto que tenía la dirección; nulo si no tenía. */
    distanceM: real("distance_m"),
    outcome: text("outcome").notNull().$type<"confirmed" | "review" | "ignored">(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("address_observations_address_idx").on(t.addressId)],
);

export type Address = typeof addresses.$inferSelect;

export const trips = pgTable(
  "trips",
  {
    id: serial("id").primaryKey(),
    /** Se repite cada 2.600 pedidos: no es único. */
    code: text("code").notNull(),

    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "set null" }),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),

    status: text("status").notNull().$type<TripStatus>().default("pending"),
    /** Un encargo no tiene recogida conocida (la tienda la acuerda la central):
     *  `pickupAddress` va vacía, la entrega es el mismo restaurante y `notes`
     *  guarda lo que pidió, tal cual. El engine no lo asigna ni lo cuenta en la
     *  demanda; la moto que lo lleva queda fuera del engine hasta entregarlo. */
    kind: text("kind").notNull().$type<TripKind>().default("delivery"),

    /** Lo que el restaurante escribió como su propio nombre — no una
     *  dirección. La dirección de recogida (`pickupAddress`) puede quedar
     *  sin resolver al crear el viaje: el extractor del mensaje libre no
     *  siempre la trae, y se completa después contra `restaurants` o a mano
     *  desde el portal. Separarlas evita que "Donde Lucho" termine guardado
     *  en una columna que se llama dirección. */
    originRestaurantName: text("origin_restaurant_name").notNull(),
    pickupAddress: text("pickup_address"),
    pickupLocation: jsonb("pickup_location").$type<{ lat: number; lng: number }>(),
    deliveryAddress: text("delivery_address").notNull(),
    deliveryLocation: jsonb("delivery_location").$type<{ lat: number; lng: number }>(),
    /** La fila del directorio de la entrega, si su dirección se pudo leer. */
    addressId: integer("address_id").references(() => addresses.id, { onDelete: "set null" }),

    /** Del cliente final. Opcionales: cada agencia decide qué datos exige
     *  (`settings.bot_config`); si el restaurante los da, se guardan. */
    customerPhone: text("customer_phone"),
    customerName: text("customer_name"),
    valueToCollect: integer("value_to_collect"),
    /** Lo que cobra la agencia por el domicilio: su ganancia. Sale de la
     *  tabla por km más el ajuste de la zona de la entrega, y se congela al
     *  crear el viaje — cambiar la tarifa mañana no reescribe el arqueo de hoy. */
    deliveryFee: integer("delivery_fee").notNull().default(0),
    /** Recargo por datáfono (docs/INTERVENCION-MANUAL.md, «Ajustes en las
     *  cuentas»): el restaurante se lo paga a la moto cuando el cliente paga con
     *  tarjeta. Se fija al entregar, con el valor de ese momento
     *  (`settings.finance_config`), y suma a lo generado en Finanzas. No se le
     *  dice al restaurante. */
    datafonoSurcharge: integer("datafono_surcharge").notNull().default(0),
    /** Los km con que se cotizó, congelados como el precio: el portal muestra
     *  estos. Nulos si el precio lo puso la central sin distancia, o en los
     *  viajes de antes de este dato (ahí se calculan en línea recta × 1,3). */
    routeKm: real("route_km"),
    /** `calle` (OSRM) o `linea_recta` (interruptor apagado, o respaldo porque
     *  OSRM no respondió). */
    routeSource: text("route_source").$type<"google" | "calle" | "linea_recta">(),
    /** El desglose del precio, congelado como él (docs/DIRECCIONES-Y-ZONAS.md,
     *  «Precio del domicilio»): lo de la tabla por km, el ajuste de la zona de
     *  la entrega y el nombre de esa zona. Nulos si el precio lo puso la
     *  central, o en los viajes de antes de este dato. */
    fareTablePrice: integer("fare_table_price"),
    fareAdjustment: integer("fare_adjustment"),
    fareZoneName: text("fare_zone_name"),
    /** La regla de precio que mandó (restaurantes → zonas), si alguna: el
     *  precio es el de la regla, y la tabla y el ajuste son lo que habría
     *  salido sin ella. */
    fareRuleName: text("fare_rule_name"),
    pickupZone: text("pickup_zone"),
    deliveryZone: text("delivery_zone"),
    paymentMethod: text("payment_method").$type<PaymentMethod>(),
    /** Sin uso: no se puede deducir el regreso del método de pago. Si debe
     *  volver lo declara el domiciliario al recoger (`return_debts`). */
    requiresCashReturn: boolean("requires_cash_return").notNull().default(false),
    /** Lo que el motorizado debe saber y no es un campo: "billete de 100
     *  mil", "torre A apto 705", "2 hamburguesas". */
    notes: text("notes"),
    /** El mensaje de WhatsApp del restaurante que abrió el pedido. Los avisos
     *  sobre el viaje le responden citándolo. */
    sourceWaMessageId: text("source_wa_message_id"),
    /** Cuándo está lista la comida, como hora exacta: el restaurante dice
     *  "listo en 15" y se guarda la hora, para que el engine sepa cuánto
     *  falta cada vez que evalúa. Nulo en los viajes anteriores a este dato. */
    readyAt: timestamp("ready_at", { withTimezone: true }),
    /** Lo que se le dijo al restaurante antes de confirmar (#160, #161): en
     *  cuánto llegaba el domiciliario (el tope del rango: 10, 15, 20…, o
     *  cuándo estaba lista la comida) y la hora que eso da. El engine no le
     *  asigna a nadie un pedido nuevo que la haga pasar. Nulos si no se le
     *  dijo (no se pudo calcular, o un viaje de antes). */
    promisedPickupMin: integer("promised_pickup_min"),
    promisedPickupAt: timestamp("promised_pickup_at", { withTimezone: true }),
    /** Lo que calculó el engine al confirmar: minutos hasta que la moto que
     *  ganaba llegaba al restaurante, sin redondear (#163). Con la llegada
     *  real dice qué tan bien calcula. */
    estimatedPickupMin: real("estimated_pickup_min"),

    /** La cancelación (`trip-lifecycle.ts`, `cancelTrip`): cuándo y por qué.
     *  `cancelFee` es lo que se cobra del domicilio cancelado (lo cuenta
     *  Finanzas como un viaje de esa moto); nulo si no se cobra. Por regla,
     *  se cobra si la moto ya había salido del restaurante. */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    cancelFee: integer("cancel_fee"),
    /** Quién lo canceló: el restaurante (aunque lo haya hecho la central porque
     *  él lo pidió), la central, o `undelivered` si se cerró sin entregar. Nulo
     *  en los de antes de este dato. */
    cancelledBy: text("cancelled_by").$type<"restaurant" | "central" | "undelivered">(),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("trips_status_idx").on(t.status),
    index("trips_restaurant_idx").on(t.restaurantId),
    // El restaurante nombra el pedido por su código (bot: tripFromCodeInText).
    index("trips_conversation_code_idx").on(t.conversationId, t.code),
    // El tablero trae los activos y los que se movieron hoy (portal: listTrips).
    index("trips_updated_idx").on(t.updatedAt),
  ],
);

// ---------------------------------------------------------------------------
// Flota
// ---------------------------------------------------------------------------

export type CourierStatus = "available" | "busy" | "paused" | "offline";

export const couriers = pgTable("couriers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  /** wa_id del motorizado — por ahí le llega la ficha del viaje. */
  phone: text("phone").notNull(),
  /** Foto pequeña, como data URL. */
  photo: text("photo"),
  status: text("status").notNull().$type<CourierStatus>().default("offline"),
  /** Pidió desconectarse llevando pedidos: no recibe más, termina lo que lleva y al
   *  quedar libre pasa a `offline` (`releaseCourier`). Nulo si no. */
  shiftEndingAt: timestamp("shift_ending_at", { withTimezone: true }),

  /** Última posición conocida. Columnas simples, no PostGIS/Redis geo: a la
   *  escala de un MVP (decenas de motos) un `real` por eje y un filtro
   *  Haversine en memoria sobran. Se migra a Redis GEO solo si la flota
   *  crece lo suficiente para que importe — ver docs/PLAN_REFACTOR.md. */
  lat: real("lat"),
  lng: real("lng"),
  locationUpdatedAt: timestamp("location_updated_at", { withTimezone: true }),
  /** `true` si el último reporte vino en movimiento, `false` si estaba quieto
   *  (`is_moving: false` / `activity: still` / velocidad ~0), `null` sin dato. */
  locationMoving: boolean("location_moving"),
  /** Las paradas de la última «Tu ruta» que se le mandó, para mandarla otra
   *  vez solo cuando cambia (no cuando avanza). Nulo: no tiene una vigente. */
  routeSentStops: jsonb("route_sent_stops").$type<string[]>(),

  /** Se reinicia al cerrar turno (`SettlementView`); es el insumo del
   *  factor de equidad. */
  deliveriesThisShift: integer("deliveries_this_shift").notNull().default(0),
  /** El turno en la cola: se asigna primero al que hace más tiempo no
   *  recibe un viaje (round-robin). Nulo = nunca ha recibido, va primero. */
  lastAssignedAt: timestamp("last_assigned_at", { withTimezone: true }),
  shiftStartedAt: timestamp("shift_started_at", { withTimezone: true }),
  /** La equidad cuenta desde que se conecta (docs/ALGORITMO.md): la jornada de
   *  la que hablan los otros dos campos; con otra fecha no valen. */
  equityDay: date("equity_day", { mode: "string" }),
  /** Lo que se suma a sus viajes de hoy, solo para la equidad: con lo que
   *  arrancó en el promedio de las que ya estaban conectadas. */
  equityCredit: real("equity_credit").notNull().default(0),
  /** Desde cuándo está conectada, para la espera. Nulo: no está. */
  equityJoinedAt: timestamp("equity_joined_at", { withTimezone: true }),

  active: boolean("active").notNull().default(true),
  /** Administrador de la agencia que también sale a domiciliar (#120): queda
   *  exento del cuadre semanal y el algoritmo le da una ventaja pequeña
   *  (`VENTAJA_ADMIN`, docs/ALGORITMO.md) para preferirlo en condiciones
   *  parecidas, sin quitarle el pedido a una moto mucho mejor ubicada. Se marca
   *  en Flota. */
  isAdmin: boolean("is_admin").notNull().default(false),
  /** Con prioridad en la asignación, sin ser administrador: la misma ventaja
   *  pequeña que el administrador (`VENTAJA_ADMIN`), pero sigue pagando el
   *  cuadre semanal como cualquier moto. Se marca en Flota. El administrador
   *  ya la tiene, además de quedar exento del cuadre. */
  isPriority: boolean("is_priority").notNull().default(false),
  /** Moto del simulador de staging (docs/OPERACION.md): una fila más para el
   *  algoritmo y el portal, con un número que no existe. Solo se usa con
   *  `SIMULATOR_ENABLED`. */
  simulated: boolean("simulated").notNull().default(false),
  /** Cuándo la central lo conectó desde Flota aunque debía el cuadre semanal
   *  (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»): las semanas vencidas hasta
   *  ese momento no lo desconectan ni lo sacan del algoritmo mientras siga
   *  conectado. Al escribir «hola» de nuevo sí lo frenan. */
  duesWaivedAt: timestamp("dues_waived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Lo que la central corrigió a mano en lo cobrado de un viaje (Viajes,
 * «Ajustar valor»): una fila por valor cambiado, con el de antes, el nuevo y
 * el motivo. Finanzas usa siempre el valor del viaje; esto es el rastro.
 */
export type TripChargeField = "domicilio" | "recargo" | "cobro_cancelacion";

export const tripChargeAdjustments = pgTable(
  "trip_charge_adjustments",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    field: text("field").$type<TripChargeField>().notNull(),
    before: integer("before").notNull(),
    after: integer("after").notNull(),
    reason: text("reason").notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("trip_charge_adjustments_trip_idx").on(t.tripId)],
);

/**
 * Ajuste libre de la central sobre lo que una moto le debe a la agencia en una
 * semana (Finanzas, «+ Ajuste»): positivo suma a lo que debe, negativo resta
 * (un descuento, un bono, una corrección). Va aparte de los viajes.
 */
export const courierAdjustments = pgTable(
  "courier_adjustments",
  {
    id: serial("id").primaryKey(),
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    weekStart: date("week_start", { mode: "string" }).notNull(),
    amount: integer("amount").notNull(),
    reason: text("reason").notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("courier_adjustments_week_idx").on(t.weekStart)],
);

/**
 * Cuadre semanal: la central marcó «Pagó» para esa moto en esa semana (lunes,
 * `YYYY-MM-DD`). Solo si pagó o no: los montos salen de Finanzas. Ver
 * `db/weekly-dues.ts`.
 */
export const courierWeekPayments = pgTable(
  "courier_week_payments",
  {
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    weekStart: date("week_start", { mode: "string" }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
    paidByUserId: integer("paid_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [primaryKey({ columns: [t.courierId, t.weekStart] })],
);

/**
 * Simulador de staging: qué moto simulada controla cada número de prueba (una
 * moto con número real de Flota). Sin moto (`sim_courier_id` nulo), el número
 * está libre desde `since`; con moto, la controla desde `since`. Ver
 * `db/simulator.ts`.
 */
export const simulatorControls = pgTable("simulator_controls", {
  phoneCourierId: integer("phone_courier_id")
    .primaryKey()
    .references(() => couriers.id, { onDelete: "cascade" }),
  simCourierId: integer("sim_courier_id")
    .unique()
    .references(() => couriers.id, { onDelete: "set null" }),
  since: timestamp("since", { withTimezone: true }).notNull().defaultNow(),
});

/** La ficha del motorizado: su vehículo y sus datos personales. Tabla aparte
 *  y no columnas en `couriers` a propósito: esa fila la leen el bot y la cola
 *  en cada mensaje con `select()`, así que una columna nueva sin aplicar en
 *  la base tumbaría el bot. Esto solo se consulta al abrir "Ver más" en
 *  Flota. */
export const courierProfiles = pgTable("courier_profiles", {
  courierId: integer("courier_id")
    .primaryKey()
    .references(() => couriers.id, { onDelete: "cascade" }),
  vehiclePlate: text("vehicle_plate"),
  vehicleType: text("vehicle_type"),
  documentId: text("document_id"),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: text("emergency_contact_phone"),
  /** El identificador con que su celular reporta el GPS. Aleatorio y difícil de
   *  adivinar: es lo único que autoriza a reportar la posición de esta moto. */
  gpsDeviceId: text("gps_device_id").unique(),
  /** Cuándo aceptó el uso de sus datos y ubicación GPS (Ley 1581 de 2012). */
  gpsConsentAt: timestamp("gps_consent_at", { withTimezone: true }),
  /** Versión del aviso de privacidad que aceptó (p. ej. "2026-12-v2"). */
  gpsConsentVersion: text("gps_consent_version"),
  /** wamid del mensaje de WhatsApp con que tocó «Acepto y seguir» (prueba auditable). */
  gpsConsentWaMessageId: text("gps_consent_wa_message_id"),
  /** Cuándo terminó su activación inicial y se verificó su señal GPS en vivo. */
  onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * El acceso del domiciliario a la app web (`/m` en el portal): su cuenta, con
 * la clave que le fija la central desde Flota. Tabla aparte y no columnas en
 * `couriers`, por la misma razón que `courier_profiles`: esa fila la lee el bot
 * en cada mensaje. Sin fila, el domiciliario sigue solo con WhatsApp.
 */
export const courierAppAccounts = pgTable("courier_app_accounts", {
  courierId: integer("courier_id")
    .primaryKey()
    .references(() => couriers.id, { onDelete: "cascade" }),
  /** Sin uso desde el enlace de acceso (`courier_app_links`): ya no se fija una
   *  clave. Se conserva para las cuentas que la tenían. */
  passwordHash: text("password_hash"),
  /** `true`: los pedidos le llegan por la app y por WhatsApp solo un aviso corto
   *  («tienes un pedido, ábrelo en la app»). `false`: la app es una vista más y
   *  WhatsApp sigue como antes. La central lo cambia por domiciliario. */
  replacesWhatsapp: boolean("replaces_whatsapp").notNull().default(true),
  passwordSetAt: timestamp("password_set_at", { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

/**
 * El enlace con el que el domiciliario entra a la app: se le manda por WhatsApp
 * (el número es la prueba de que es él) y al tocarlo queda con la sesión abierta
 * en ese celular. Se guarda solo el hash del código; sirve una vez y vence.
 */
export const courierAppLinks = pgTable(
  "courier_app_links",
  {
    id: serial("id").primaryKey(),
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    /** El código de 6 números que viene con el enlace, para quien instala la app y se la
     *  encuentra sin sesión (en iPhone la app instalada no comparte la sesión de Safari). */
    codeHash: text("code_hash"),
    /** Códigos equivocados: a los 5 el código deja de servir. */
    codeAttempts: integer("code_attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("courier_app_links_token_idx").on(t.tokenHash), index("courier_app_links_courier_idx").on(t.courierId)],
);

/** Cada inicio de sesión en la app del domiciliario: como `portal_sessions`,
 *  la cookie va firmada y lleva este id; si la fila no existe, está cerrada. */
export const courierAppSessions = pgTable(
  "courier_app_sessions",
  {
    id: serial("id").primaryKey(),
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    /** Abierta desde la app instalada en la pantalla de inicio. */
    installed: boolean("installed").notNull().default(false),
    device: text("device").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("courier_app_sessions_courier_idx").on(t.courierId)],
);

/** Los celulares de domiciliarios que activaron el aviso de pedido nuevo en la
 *  app (`db/courier-push.ts`). Van atadas a la sesión: al cerrarla se borran. */
export const courierPushSubscriptions = pgTable(
  "courier_push_subscriptions",
  {
    id: serial("id").primaryKey(),
    sessionId: integer("session_id")
      .notNull()
      .references(() => courierAppSessions.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    origin: text("origin").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("courier_push_subscriptions_session_idx").on(t.sessionId)],
);

/** Lo que se le avisó al domiciliario (cancelaciones, cambios, «comida lista», la central…): la app lo
 *  muestra en «Avisos», para que no se pierda con la notificación del celular. Solo el último día importa. */
export const courierNotices = pgTable(
  "courier_notices",
  {
    id: serial("id").primaryKey(),
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** El mismo `tag` de la notificación: `pedido-12`, `central`, `gps`… */
    tag: text("tag").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("courier_notices_courier_idx").on(t.courierId, t.createdAt)],
);

/** El orden en que la moto hace sus paradas: el `plan` del engine en su última
 *  asignación. Solo el orden: qué le falta sale de la fase de cada viaje
 *  (`domain/phase`), y así lo ya hecho no hay que borrarlo de aquí. */
export const courierRoutes = pgTable("courier_routes", {
  courierId: integer("courier_id")
    .primaryKey()
    .references(() => couriers.id, { onDelete: "cascade" }),
  stops: jsonb("stops").notNull().$type<RouteStop[]>(),
  /** El orden que propuso el engine en su última asignación. Si el domiciliario cambió el orden
   *  en la app, `stops` es el suyo y este queda para volver a la sugerida. */
  suggested: jsonb("suggested").$type<RouteStop[]>(),
  /** Cuándo el domiciliario cambió el orden a mano; nulo si sigue el del engine. */
  editedAt: timestamp("edited_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** La asignación vigente de un viaje — una fila por viaje, igual que
 *  `deliveries` en CLAPI y por la misma razón: reasignar sustituye, no
 *  acumula. */
export const assignments = pgTable(
  "assignments",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    courierId: integer("courier_id").references(() => couriers.id, { onDelete: "set null" }),
    courierName: text("courier_name").notNull(),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    /** Cuándo se le mandó el pedido al domiciliario. Nulo: asignado pero todavía
     *  sin avisar, porque en su ruta antes tiene que entregar otro pedido; el
     *  tick se lo manda al terminar esa entrega o cuando ya le toque salir. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    /** Cuándo WhatsApp avisó que leyó el mensaje. Nulo no prueba que no lo
     *  viera: hay quien tiene apagada la confirmación de lectura. */
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Cuándo el motorizado tocó «Voy en camino». Sin esto la central no sabe
     *  si ya salió o si el pedido se está enfriando. */
    seenAt: timestamp("seen_at", { withTimezone: true }),
    /** Cuándo se le recordó que confirmara (una sola vez por asignación). */
    seenReminderAt: timestamp("seen_reminder_at", { withTimezone: true }),
    /** A qué distancia de la recogida estaba en su primer reporte de GPS: si
     *  se acerca, ya salió aunque no haya tocado «Voy en camino». */
    startDistanceM: real("start_distance_m"),
    /** Cuándo el GPS lo vio llegar a la recogida. */
    atPickupAt: timestamp("at_pickup_at", { withTimezone: true }),
    /** Cuándo tocó «Recogí», o cuándo el GPS lo vio salir de la recogida. Nulo si
     *  marcó la entrega sin nada de eso. */
    pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
    /** Cuándo se le recordó que ya está listo (una sola vez por asignación). */
    pickupReminderAt: timestamp("pickup_reminder_at", { withTimezone: true }),
    /** Cuándo el GPS lo vio llegar a la entrega, y salir sin haberla marcado. */
    /** La última parada del domiciliario yendo a la entrega (quieto en el
     *  mismo lugar, `deliveryStopSince` a `deliveryStopLast`): al entregar,
     *  es la puerta real (docs/DIRECCIONES-Y-ZONAS.md). */
    deliveryStop: jsonb("delivery_stop").$type<{ lat: number; lng: number }>(),
    deliveryStopSince: timestamp("delivery_stop_since", { withTimezone: true }),
    deliveryStopLast: timestamp("delivery_stop_last", { withTimezone: true }),
    atDeliveryAt: timestamp("at_delivery_at", { withTimezone: true }),
    leftDeliveryAt: timestamp("left_delivery_at", { withTimezone: true }),
    /** Cuándo avisó que el cliente no contesta: empieza la espera. */
    customerWaitAt: timestamp("customer_wait_at", { withTimezone: true }),
    /** Pasó la espera: va de regreso a devolver el pedido. */
    undeliveredAt: timestamp("undelivered_at", { withTimezone: true }),
    /** La hora real de la entrega, aunque después tenga que volver. */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    /** Algún paso de este servicio lo marcó el domiciliario desde la app (no por WhatsApp
     *  ni la central): sirve para comparar los tiempos de una y otra (página Tiempos). */
    viaApp: boolean("via_app").notNull().default(false),
    deliveryPlace: text("delivery_place").$type<DeliveryPlace>(),
    /** La nota que el domiciliario le puso al pedido en su app («pagó en efectivo»): la ve él y la central. */
    courierNote: text("courier_note"),
    /** Sin uso desde los pendientes de regreso (`return_debts`): el servicio
     *  termina al entregar. Se conserva para los viajes de antes. */
    returnStartedAt: timestamp("return_started_at", { withTimezone: true }),
    /** Cuándo terminó el servicio y quedó libre. */
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("assignments_trip_idx").on(t.tripId)],
);

/**
 * El historial de ofertas de los 15 s — lo que `deliveries` en CLAPI no
 * necesitaba tener porque ahí un cajero elegía una vez y ya. Una fila por
 * intento, no por viaje: un viaje que ofertó a tres motos antes de que la
 * tercera aceptara deja tres filas.
 *
 * `scoreBreakdown` guarda los factores y el score de ese intento — no para
 * la operación del día a día, sino para poder explicar y ajustar el
 * algoritmo después ("¿por qué le ofreció a Pedro y no a Luis a las 7pm?").
 */
export const dispatchOffers = pgTable(
  "dispatch_offers",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    scoreBreakdown: jsonb("score_breakdown").$type<{
      score: number;
      factors: { time: number; route: number; equity: number };
      etaMinutes: number;
      etaSource: "cache" | "api" | "estimated";
    }>(),
    offeredAt: timestamp("offered_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    outcome: text("outcome").$type<OfferOutcome>(),
  },
  (t) => [
    index("dispatch_offers_trip_idx").on(t.tripId),
    // Para el barrido de vencidos: "dame las que siguen abiertas y ya
    // deberían haber expirado".
    index("dispatch_offers_pending_idx").on(t.expiresAt, t.outcome),
  ],
);

/**
 * Modo sombra del engine (docs/ALGORITMO.md): a quién y cuándo habría
 * asignado cada viaje, sin asignar. Una fila por viaje que se actualiza en
 * cada tick mientras el pedido "espera" (faltan minutos para despacharlo) y
 * se congela al decidir. La asignación real está en `assignments`: se
 * comparan con un join por `trip_id`.
 *
 * - `waiting`: aún no es hora de despachar, faltan datos o no hay motos.
 * - `decided`: llegó la hora y el engine eligió (`courier_id`).
 * - `expired`: se dejó de evaluar sin decidir (viaje cerrado o muy viejo).
 */
export type EngineEvaluationStatus = "waiting" | "decided" | "expired";

export const engineEvaluations = pgTable(
  "engine_evaluations",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    status: text("status").notNull().$type<EngineEvaluationStatus>().default("waiting"),
    /** Por qué sigue esperando o expiró: faltan datos, sin motos, engine caído… */
    reason: text("reason"),
    courierId: integer("courier_id").references(() => couriers.id, { onDelete: "set null" }),
    faltanMin: real("faltan_min"),
    dispatchAt: timestamp("dispatch_at", { withTimezone: true }),
    engineVersion: text("engine_version"),
    /** La última petición y respuesta de /evaluar, tal cual: sirven para
     *  explicar la decisión y para repetirla con otra versión del engine. */
    request: jsonb("request"),
    response: jsonb("response"),
    evaluations: integer("evaluations").notNull().default(0),
    /** Con qué modo se evaluó (pico o valle) y la demanda que lo decidió, en la
     *  última evaluación. Nulos en las de antes de medir la demanda. */
    mode: text("mode").$type<"pico" | "normal" | "valle">(),
    demand: jsonb("demand").$type<{ level: DemandLevel; metrics: DemandMetrics | null }>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("engine_evaluations_trip_idx").on(t.tripId), index("engine_evaluations_status_idx").on(t.status)],
);

/**
 * Lo que había decidido el engine para un viaje que después se devolvió a
 * despacho (la central lo reasignó) o se canceló. `engine_evaluations` guarda
 * una sola por viaje y se borra para que el engine evalúe de nuevo; aquí queda
 * la de antes, para poder revisar por qué eligió esa moto. Mismas reglas de
 * retención: las posiciones de las motos se quitan a las 24 horas
 * (gps-retention.ts) y la fila se borra con las demás evaluaciones.
 */
export const engineEvaluationHistory = pgTable(
  "engine_evaluation_history",
  {
    id: serial("id").primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    status: text("status").notNull().$type<EngineEvaluationStatus>(),
    reason: text("reason"),
    courierId: integer("courier_id").references(() => couriers.id, { onDelete: "set null" }),
    engineVersion: text("engine_version"),
    request: jsonb("request"),
    response: jsonb("response"),
    mode: text("mode").$type<"pico" | "normal" | "valle">(),
    demand: jsonb("demand").$type<{ level: DemandLevel; metrics: DemandMetrics | null }>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Cuándo y por qué dejó de valer: «devuelto» a despacho o «cancelado». */
    archivedAt: timestamp("archived_at", { withTimezone: true }).notNull().defaultNow(),
    archivedBecause: text("archived_because").notNull().$type<"devuelto" | "cancelado" | "reasignado">(),
  },
  (t) => [index("engine_evaluation_history_trip_idx").on(t.tripId), index("engine_evaluation_history_updated_idx").on(t.updatedAt)],
);

// ---------------------------------------------------------------------------
// Tarifas por zona
// ---------------------------------------------------------------------------

/**
 * Las zonas (barrios) que la agencia cobra distinto. `keywords` son las
 * palabras con las que se reconoce una dirección de esa zona ("caney",
 * "cra 83") — el modelo elige la zona, y si no la reconoce, el código busca
 * estas palabras en el texto como respaldo.
 */
export const zones = pgTable("zones", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  keywords: jsonb("keywords").notNull().$type<string[]>().default([]),
  sortOrder: integer("sort_order").notNull().default(0),
});

/** La matriz origen × destino = precio. Una fila por par de zonas. */
export const fares = pgTable(
  "fares",
  {
    id: serial("id").primaryKey(),
    originZoneId: integer("origin_zone_id")
      .notNull()
      .references(() => zones.id, { onDelete: "cascade" }),
    destinationZoneId: integer("destination_zone_id")
      .notNull()
      .references(() => zones.id, { onDelete: "cascade" }),
    price: integer("price").notNull(),
  },
  (t) => [uniqueIndex("fares_pair_idx").on(t.originZoneId, t.destinationZoneId)],
);

/** Ajustes sueltos de la agencia (por ahora: la tarifa cuando no se reconoce
 *  la zona). Clave/valor para no crear una tabla por cada número. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
});

/** Quienes entran al portal (despachadores y administradores). Sin registro
 *  público: los usuarios los crea el equipo con `npm run user:create`. */
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** `scrypt$sal$hash`, ver `auth/password.ts`. */
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Zonas de servicio (docs/DIRECCIONES-Y-ZONAS.md, «Zonas de servicio»): donde
 * sí hay domicilio. La central las marca en el mapa del portal (/zonas); lo
 * que queda por fuera no tiene servicio. Iguales para todos los restaurantes,
 * cuenta dónde se entrega y pueden cruzarse (`domain/service-zones.ts`). Cada
 * una tiene un ajuste fijo de precio (`fareAdjustment`, `domain/fare.ts`).
 *
 * Son datos de la central: ninguna migración ni despliegue las borra o las
 * cambia (lo revisa `db/service-zones-guard.test.ts`). Cada cambio queda en
 * `service_zone_versions`.
 */
export const serviceZones = pgTable("service_zones", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  /** El contorno, en orden y sin repetir el primero: de 3 a 500 puntos. */
  ring: jsonb("ring").$type<{ lat: number; lng: number }[]>().notNull(),
  /** El barrio del que salió, si salió de uno (código de `barrios.json`). */
  barrioCode: text("barrio_code"),
  /** Pesos que se suman (o restan, si es negativo) al precio de la tabla por
   *  km cuando la entrega queda en esta zona. El total nunca baja de 0. */
  fareAdjustment: integer("fare_adjustment").notNull().default(0),
  /** Horario de la zona ("HH:MM", hora de Cali): una entrega aquí solo se toma
   *  de `opensAt` a `closesAt`, dentro del horario del restaurante. Ambas
   *  nulas: la zona sigue el horario general. */
  opensAt: text("opens_at"),
  closesAt: text("closes_at"),
  /** Zona de puras unidades (conjuntos, edificios): a una entrega aquí sin
   *  torre ni apartamento, el bot se los pide siempre. */
  onlyUnits: boolean("only_units").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Cada versión de cada zona de servicio, también la última antes de borrarla:
 * con esto una zona borrada o cambiada sin querer se puede recuperar. Sin
 * llave foránea, para que sobreviva a la zona.
 */
export const serviceZoneVersions = pgTable(
  "service_zone_versions",
  {
    id: serial("id").primaryKey(),
    zoneId: integer("zone_id").notNull(),
    /** "creada", "editada" o "borrada". */
    action: text("action").notNull(),
    name: text("name").notNull(),
    ring: jsonb("ring").$type<{ lat: number; lng: number }[]>().notNull(),
    barrioCode: text("barrio_code"),
    /** El ajuste de precio de esa versión (nulo en las de antes de este dato). */
    fareAdjustment: integer("fare_adjustment"),
    /** El horario de esa versión (nulo: sin horario propio, o de antes de este dato). */
    opensAt: text("opens_at"),
    closesAt: text("closes_at"),
    onlyUnits: boolean("only_units"),
    /** Quién lo hizo en el portal, si se sabe. */
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("service_zone_versions_zone_idx").on(t.zoneId)],
);

/**
 * Precios que mandan sobre la tabla por km (docs/DIRECCIONES-Y-ZONAS.md,
 * «Reglas de precio»): una entrega desde cualquiera de `restaurantIds` hasta
 * cualquiera de `zoneIds` cuesta `price`, sin tabla ni ajuste de zona. Son
 * excepciones para trayectos que el mapa mide mal (calles que en Google
 * aparecen abiertas y no existen). Un mismo restaurante con una misma zona
 * está en una sola regla (`db/fare-rules.ts`). Sin llave foránea: un
 * restaurante o una zona que ya no existen simplemente no cuentan.
 */
export const fareRules = pgTable("fare_rules", {
  id: serial("id").primaryKey(),
  restaurantIds: jsonb("restaurant_ids").$type<number[]>().notNull(),
  zoneIds: jsonb("zone_ids").$type<number[]>().notNull(),
  price: integer("price").notNull(),
  /** Quién la guardó por última vez en el portal, si se sabe. */
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Sesiones del portal y alertas al celular (docs/INTERVENCION-MANUAL.md,
// «Alertas al celular»)
// ---------------------------------------------------------------------------

/**
 * Cada inicio de sesión en el portal. La cookie va firmada y lleva este id: si
 * la fila ya no existe, la sesión se cerró (desde ese mismo equipo o a
 * distancia, por ejemplo si se pierde el celular). En un computador dura 12
 * horas; en el portal instalado en un celular, 30 días.
 */
export const portalSessions = pgTable(
  "portal_sessions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Abierta desde el portal instalado como app (pantalla de inicio). */
    installed: boolean("installed").notNull().default(false),
    /** Para reconocerla en la lista: «Android · Chrome», «iPhone»… */
    device: text("device").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("portal_sessions_user_idx").on(t.userId)],
);

/**
 * Dónde mandar las alertas: una fila por navegador o celular que las activó.
 * Cuelga de la sesión: al cerrarla (o al vencer) el celular deja de recibirlas.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: serial("id").primaryKey(),
    sessionId: integer("session_id")
      .notNull()
      .references(() => portalSessions.id, { onDelete: "cascade" }),
    /** La dirección del servicio de notificaciones (Google, Apple, Mozilla). */
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** El portal desde el que se activó (https://…): Apple lo exige como remitente. */
    origin: text("origin").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("push_subscriptions_session_idx").on(t.sessionId)],
);

/**
 * Qué alertas ya se avisaron al celular. Una alerta suena cuando algo entra en
 * su condición (un chat empieza a pedir ayuda, un viaje queda con moto), igual
 * que en el portal abierto: `active` dice si hoy está dentro. Pasar de
 * inactiva a activa con un UPDATE condicional es lo que manda el aviso, así
 * dos ticks en paralelo nunca avisan dos veces (`push/alerts.ts`).
 */
export const pushAlertState = pgTable(
  "push_alert_state",
  {
    /** El tipo de alerta: "chat_help", "trip_assigned"… */
    kind: text("kind").notNull(),
    /** El id de lo que avisa (la conversación, el viaje). */
    ref: integer("ref").notNull(),
    active: boolean("active").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("push_alert_state_pk").on(t.kind, t.ref)],
);

// ---------------------------------------------------------------------------
// Pendientes de regreso (docs/FLUJO-DOMICILIARIO.md, «Pendientes de regreso»)
// ---------------------------------------------------------------------------

/**
 * Lo que un domiciliario le debe a un restaurante después de entregar: el
 * datáfono o la plata de la comida. Vive aparte del pedido: el pedido termina
 * al entregarse y esto sigue abierto hasta que se cierre. La agencia no maneja
 * la plata: no hay montos, solo quién, a quién, por qué y desde cuándo.
 */
export const returnDebts = pgTable(
  "return_debts",
  {
    id: serial("id").primaryKey(),
    courierId: integer("courier_id")
      .notNull()
      .references(() => couriers.id, { onDelete: "cascade" }),
    /** El restaurante, si está registrado. */
    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "set null" }),
    /** Como se ve en el pedido; también el de un restaurante sin registrar. */
    restaurantName: text("restaurant_name").notNull(),
    reason: text("reason").$type<ReturnDebtReason>().notNull(),
    /** El pedido con que se declaró. Nulo si la central lo registró sin pedido. */
    tripId: integer("trip_id").references(() => trips.id, { onDelete: "set null" }),
    /** `courier` (botón o texto) o `central` (a mano desde el portal). */
    declaredBy: text("declared_by").$type<"courier" | "central">().notNull(),
    declaredByUserId: integer("declared_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Cuándo se le pidió cerrarlo: al entregar, o con «Mandar ya». */
    reminderAt: timestamp("reminder_at", { withTimezone: true }),
    /** Cuándo la plata entró en su ruta como un regreso: con demanda baja al
     *  quedar libre, con «Mandar ya», o porque recoge en ese restaurante. El
     *  datáfono va siempre en la ruta y no lo usa (domain/route.ts). */
    routedAt: timestamp("routed_at", { withTimezone: true }),
    /** Cuándo lo reclamó el restaurante y se le avisó automáticamente al domiciliario (#61). */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** Cuándo se le avisó al domiciliario porque el restaurante está por cerrar (#61). */
    closingNotifiedAt: timestamp("closing_notified_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by").$type<"courier" | "central">(),
    resolvedByUserId: integer("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    // Un mismo pedido no tiene dos abiertos del mismo motivo (doble toque).
    // Solo entre los abiertos: uno cerrado (pagó, o lo cerró la central) no
    // impide volver a declararlo.
    uniqueIndex("return_debts_trip_reason_idx").on(t.tripId, t.reason).where(sql`${t.resolvedAt} is null`),
    index("return_debts_open_idx").on(t.courierId, t.resolvedAt),
  ],
);

/**
 * Un reclamo de plata o datáfono de un restaurante que pasa a la central (#61):
 * porque le deben varios domiciliarios, el que debe está ocupado con demanda
 * alta o desconectado, no hay ningún pendiente registrado, o el restaurante
 * volvió a insistir después de que ya se le avisó al domiciliario.
 */
export const returnDebtClaims = pgTable(
  "return_debt_claims",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "set null" }),
    restaurantName: text("restaurant_name").notNull(),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    reason: text("reason").$type<ReturnDebtReason | null>(),
    closing: boolean("closing").notNull().default(false),
    why: text("why").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    handledByUserId: integer("handled_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("return_debt_claims_open_idx").on(t.handledAt, t.createdAt)],
);


// ---------------------------------------------------------------------------
// Demanda (docs/ALGORITMO.md, «Demanda»)
// ---------------------------------------------------------------------------

/**
 * La demanda de ahora: una sola fila (`id` 1). La actualiza el tick con cada
 * medición; el nivel cambia con un UPDATE condicional, así dos ticks en
 * paralelo nunca registran el mismo cambio dos veces (`db/demand.ts`).
 */
export const demandState = pgTable("demand_state", {
  id: integer("id").primaryKey().default(1),
  level: text("level").$type<DemandLevel>().notNull().default("baja"),
  /** Desde cuándo está en este nivel. */
  since: timestamp("since", { withTimezone: true }).notNull().defaultNow(),
  /** Desde cuándo la medición pide el otro nivel sin cortarse. */
  candidateSince: timestamp("candidate_since", { withTimezone: true }),
  measuredAt: timestamp("measured_at", { withTimezone: true }),
  /** La última medición y lo que pedía en ese momento. */
  signal: text("signal").$type<DemandSignal>(),
  metrics: jsonb("metrics").$type<DemandMetrics>(),
});

/** Cada vez que la demanda sube o baja, con los números y los umbrales de ese
 *  momento: con esto se calibra contra lo que pasó de verdad. */
export const demandChanges = pgTable(
  "demand_changes",
  {
    id: serial("id").primaryKey(),
    level: text("level").$type<DemandLevel>().notNull(),
    previous: text("previous").$type<DemandLevel>().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    metrics: jsonb("metrics").$type<DemandMetrics>().notNull(),
    config: jsonb("config").$type<DemandConfig>().notNull(),
  },
  (t) => [index("demand_changes_at_idx").on(t.at)],
);

// ---------------------------------------------------------------------------
// Métricas y costos (docs/METRICAS-Y-COSTOS.md)
// ---------------------------------------------------------------------------

/**
 * Todo lo que se mide, una fila por cosa: un mensaje, una llamada a OpenAI o a
 * Google, o una señal (pasó por la central, el bot se equivocó). Solo conteos y
 * datos de cobro, nunca el contenido. Sin llaves foráneas a propósito: medir no
 * puede frenar un pedido, y borrar un restaurante no borra lo que costó.
 */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull().$type<UsageKind>(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    conversationId: integer("conversation_id"),
    restaurantId: integer("restaurant_id"),
    /** Con quién es la conversación. */
    audience: text("audience").$type<UsageAudience>(),
    /** El pedido que se estaba armando (`OrderDraft.claveMedicion`). Si termina
     *  en uno o más viajes, sus eventos pasan a ellos (`usage_allocations`). */
    orderKey: text("order_key"),
    /** Mensaje: salió (o llegó). Llamada: el proveedor respondió bien. */
    ok: boolean("ok").notNull().default(true),

    // Mensajes. El acuse de Meta puede llegar antes que el registro del envío:
    // los dos escriben la misma fila, por su wamid.
    waMessageId: text("wa_message_id"),
    sender: text("sender").$type<UsageSender>(),
    /** Mensaje: si Meta lo cobra, según su acuse (nulo: aún no lo informa).
     *  Google: si esa respuesta se cobra. */
    billable: boolean("billable"),
    category: text("category"),
    /** Meta cobra al entregar, no al enviar. */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),

    // OpenAI. `inputTokens` no incluye los que salieron de la caché.
    model: text("model"),
    inputTokens: integer("input_tokens"),
    cachedTokens: integer("cached_tokens"),
    outputTokens: integer("output_tokens"),
    images: integer("images"),

    /** Ruta: `false` si ni se llamó a Google porque acababa de fallar. */
    called: boolean("called").notNull().default(true),
    /** Ruta: con qué se midió porque Google no respondió. */
    fallback: text("fallback").$type<"calle" | "linea_recta">(),
    signal: text("signal").$type<UsageSignal>(),
  },
  (t) => [
    uniqueIndex("usage_events_wa_message_idx").on(t.waMessageId),
    index("usage_events_at_idx").on(t.at),
    index("usage_events_order_key_idx").on(t.orderKey),
    index("usage_events_conversation_idx").on(t.conversationId, t.id),
  ],
);

/**
 * A qué servicios pertenece cada evento y qué parte le toca a cada uno (las
 * partes de un evento suman 1). Un evento sin filas aquí es gasto sin servicio.
 */
export const usageAllocations = pgTable(
  "usage_allocations",
  {
    eventId: integer("event_id")
      .notNull()
      .references(() => usageEvents.id, { onDelete: "cascade" }),
    tripId: integer("trip_id").notNull(),
    share: doublePrecision("share").notNull(),
    /** `postsale`: llegó cuando el servicio ya había terminado. */
    phase: text("phase").notNull().$type<AllocationPhase>(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.tripId] }), index("usage_allocations_trip_idx").on(t.tripId)],
);

/**
 * Los precios, en USD (y la tasa a COP). Solo se agregan filas: cada costo usa
 * el precio vigente cuando ocurrió. El primero de cada clave vale también para
 * lo anterior. Las claves: `domain/metering.ts`, `priceUnit`.
 */
export const usagePrices = pgTable(
  "usage_prices",
  {
    id: serial("id").primaryKey(),
    key: text("key").notNull(),
    value: doublePrecision("value").notNull(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("usage_prices_key_idx").on(t.key, t.effectiveFrom)],
);

/** Los totales de cada día de Cali, por hora. No se borran nunca: quedan
 *  cuando el detalle (`usage_events`) pasa su tiempo de retención. */
export const usageDaily = pgTable("usage_daily", {
  day: text("day").primaryKey(),
  data: jsonb("data").notNull().$type<DayUsage>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Un pedido que no se recibió porque ninguna moto llegaba al restaurante en
 *  40 min (#160): la central lo ve en la página de demanda. */
export const demandRejections = pgTable(
  "demand_rejections",
  {
    id: serial("id").primaryKey(),
    conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "set null" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** Minutos en que llegaba la mejor moto. */
    arrivalMin: real("arrival_min").notNull(),
    /** En cuántos minutos se le dijo que volviera a escribir. */
    retryMin: integer("retry_min").notNull(),
  },
  (t) => [index("demand_rejections_at_idx").on(t.at)],
);
