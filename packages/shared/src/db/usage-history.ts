import { sql } from "drizzle-orm";

import { distribution, type Distribution } from "../domain/usage-stats";
import { db } from "./client";

/**
 * Lo que se puede reconstruir de los servicios de antes de medir, con las
 * conversaciones guardadas (docs/METRICAS-Y-COSTOS.md, «Primer resultado»).
 * Solo lee, y solo devuelve totales. Es un piso: lo que no se puede asegurar
 * que sea de un pedido no se cuenta.
 *
 * De cada viaje pedido por WhatsApp cuenta:
 * - lo que dice de qué viaje habla (`messages.trip_id`);
 * - lo que pasó en el chat del restaurante desde el mensaje con los datos del
 *   pedido hasta que se creó el viaje, repartido si ahí nacieron varios;
 * - los botones del domiciliario, que llevan el viaje en su id.
 */

export type UsageHistory = {
  services: number;
  /** De ellos, cuántos se completan con lo hablado antes de confirmar. */
  withStart: number;
  sentByBot: Distribution;
  sentToRestaurant: Distribution;
  sentToCourier: Distribution;
  sentByCentral: Distribution;
  received: Distribution;
  /** Qué parte de los que tienen inicio llegó con foto, de 0 a 1. */
  withPhoto: number | null;
};

/** Los botones que llevan el id del viaje al final (`courier-buttons.ts` del bot). */
const TRIP_BUTTON = "^(going|seen|picked|pickdebt:[a-z]+|deliver|done:[a-z]+:[a-z]+|noanswer|returned):([0-9]{1,9})$";

type Row = {
  hasStart: boolean;
  toRestaurant: number;
  toCourier: number;
  central: number;
  received: number;
  photo: boolean;
};

export async function usageHistory(): Promise<UsageHistory> {
  const { rows } = await db.execute<Row>(sql`
    with orders as (
      select t.id, t.conversation_id, t.created_at,
        (select min(m.id) from messages m where m.conversation_id = t.conversation_id and m.wa_message_id = t.source_wa_message_id) as start_id
      from trips t
      where t.conversation_id is not null
    ),
    before as (
      select o.id as trip_id, m.role, m.incoming ->> 'kind' = 'image' as photo,
        1.0 / count(*) over (partition by m.id) as share
      from orders o
      join messages m on m.conversation_id = o.conversation_id and m.id >= o.start_id
        and m.created_at <= o.created_at and m.trip_id is null
    ),
    pieces as (
      select trip_id, share, photo, case role when 'bot' then 'restaurant' when 'agent' then 'central' else 'received' end as what from before
      union all
      select o.id, 1, false, case when m.role = 'agent' then 'central' when m.role = 'restaurant' then 'received'
        when m.conversation_id = o.conversation_id then 'restaurant' else 'courier' end
      from orders o join messages m on m.trip_id = o.id
      where m.text not like '%⚠️ No se pudo%' and m.text not like '%⚠️ No se envió%'
      union all
      select o.id, 1, false, 'received'
      from messages m
      join orders o on o.id = (regexp_match(m.incoming ->> 'buttonId', ${TRIP_BUTTON}))[2]::int
      where m.role = 'restaurant' and m.trip_id is null and m.conversation_id <> o.conversation_id
    )
    select o.start_id is not null as "hasStart",
      coalesce(sum(p.share) filter (where p.what = 'restaurant'), 0)::float8 as "toRestaurant",
      coalesce(sum(p.share) filter (where p.what = 'courier'), 0)::float8 as "toCourier",
      coalesce(sum(p.share) filter (where p.what = 'central'), 0)::float8 as central,
      coalesce(sum(p.share) filter (where p.what = 'received'), 0)::float8 as received,
      coalesce(bool_or(p.photo), false) as photo
    from orders o join pieces p on p.trip_id = o.id
    group by o.id, o.start_id`);

  const started = rows.filter((r) => r.hasStart);
  // Sin el comienzo faltan los mensajes de antes de confirmar: bajarían el promedio.
  const of = (value: (row: Row) => number) => distribution(started.map(value));
  return {
    services: rows.length,
    withStart: started.length,
    sentByBot: of((r) => r.toRestaurant + r.toCourier),
    sentToRestaurant: of((r) => r.toRestaurant),
    sentToCourier: of((r) => r.toCourier),
    sentByCentral: of((r) => r.central),
    received: of((r) => r.received),
    withPhoto: started.length ? started.filter((r) => r.photo).length / started.length : null,
  };
}
