-- Prometido contra real de un día: cuánto se pasó la moto de la hora que se le dijo al
-- restaurante, y de dónde viene la diferencia (la moto no siguió la ruta, el aviso no se
-- vio, el cálculo se quedó corto o la comida no estaba). Solo lectura y solo agregados:
-- no saca nombres, teléfonos ni direcciones. Cómo leerlo: docs/TIEMPOS-Y-RUTA.md.
--
-- Correr en el servidor, cambiando las fechas (día de Cali; `hasta` no entra):
--   docker exec -i dispatch-postgres-1 psql -U dispatch -d dispatch \
--     -v desde=2026-12-16 -v hasta=2026-12-17 < tiempos-prometido-vs-real.sql
\pset pager off
\if :{?desde} \else \set desde 2026-12-16 \endif
\if :{?hasta} \else \set hasta 2026-12-17 \endif

-- Un viaje por fila: los entregados del periodo con lo que se le dijo al restaurante.
-- `tarde` es cuántos minutos después de la hora prometida llegó la moto (negativo: antes).
create temp table v as
select t.id, t.created_at, t.promised_pickup_min as pm, t.promised_pickup_at as pa,
       t.estimated_pickup_min as est, t.ready_at,
       a.courier_id, a.assigned_at, a.notified_at, a.read_at, a.seen_at, a.at_pickup_at, a.picked_up_at, a.delivered_at,
       coalesce(a.at_pickup_at, a.picked_up_at) as arrived,
       extract(epoch from (coalesce(a.at_pickup_at, a.picked_up_at) - t.promised_pickup_at)) / 60 as tarde,
       case when a.picked_up_at is null then null else (
         select count(*)::int from assignments o
         where o.courier_id = a.courier_id and o.assigned_at <= a.picked_up_at
           and coalesce(o.delivered_at, o.finished_at, o.undelivered_at, now()) > a.picked_up_at
       ) end as carga,
       (select e.demand->>'level' from engine_evaluations e
         where e.trip_id = t.id and e.status = 'decided' order by e.decided_at desc limit 1) as nivel
from trips t join assignments a on a.trip_id = t.id
where t.status = 'delivered' and t.kind = 'delivery'
  and t.created_at >= (:'desde'::timestamp at time zone 'America/Bogota')
  and t.created_at <  (:'hasta'::timestamp at time zone 'America/Bogota');

\echo '== 1. Resumen: ¿llegó a la hora que se le dijo al restaurante?'
select count(*) entregados, count(*) filter (where pa is null) sin_promesa,
       count(*) filter (where pa is not null and arrived is not null) medidos,
       round(100.0 * count(*) filter (where tarde <= 0) / nullif(count(*) filter (where tarde is not null), 0), 0) pct_a_tiempo,
       round(100.0 * count(*) filter (where tarde > 5) / nullif(count(*) filter (where tarde is not null), 0), 0) pct_tarde_mas_5,
       round(100.0 * count(*) filter (where tarde > 10) / nullif(count(*) filter (where tarde is not null), 0), 0) pct_tarde_mas_10,
       round((percentile_cont(0.5) within group (order by tarde))::numeric, 1) mediana_min,
       round((percentile_cont(0.9) within group (order by tarde))::numeric, 1) p90_min
from v;

\echo '== 2. Por rango que se le dijo (pm = tope en minutos)'
select pm, count(*) n, round(100.0 * count(*) filter (where tarde <= 0) / count(*), 0) pct_a_tiempo,
       round(100.0 * count(*) filter (where tarde > 5) / count(*), 0) pct_tarde_mas_5,
       round((percentile_cont(0.5) within group (order by tarde))::numeric, 1) mediana_min,
       round((percentile_cont(0.9) within group (order by tarde))::numeric, 1) p90_min
from v where tarde is not null group by 1 order by 1;

\echo '== 3. Por hora del día (Cali)'
select extract(hour from created_at at time zone 'America/Bogota')::int hora, count(*) n,
       round(100.0 * count(*) filter (where tarde > 5) / count(*), 0) pct_tarde_mas_5,
       round((percentile_cont(0.5) within group (order by tarde))::numeric, 1) mediana_min
from v where tarde is not null group by 1 order by 1;

\echo '== 4. Por nivel de demanda al asignar'
select coalesce(nivel, '(sin dato)') nivel, count(*) n,
       round(100.0 * count(*) filter (where tarde > 5) / count(*), 0) pct_tarde_mas_5,
       round((percentile_cont(0.5) within group (order by tarde))::numeric, 1) mediana_min,
       round((percentile_cont(0.9) within group (order by tarde))::numeric, 1) p90_min
from v where tarde is not null group by 1 order by 1;

\echo '== 5. Por pedidos que llevaba la moto al recoger (contando este)'
select carga, count(*) n, round(100.0 * count(*) filter (where tarde > 5) / count(*), 0) pct_tarde_mas_5,
       round((percentile_cont(0.5) within group (order by tarde))::numeric, 1) mediana_min,
       round((percentile_cont(0.5) within group (order by extract(epoch from (arrived - created_at)) / 60 - est)
              filter (where est is not null))::numeric, 1) error_calculo_mediana_min
from v where tarde is not null group by 1 order by 1;

\echo '== 6. De dónde viene: tiempos de cada tramo, en minutos, a tiempo contra tarde (> 5 min)'
-- aviso: de asignada a que se le mandó; ver: de mandado a «Voy en camino»; viaje: de «Voy en camino» a llegar.
-- Un viaje largo con ver bajo es de ruta o de calle; un ver largo o nulo es que el aviso se perdió.
select case when tarde > 5 then 'tarde' else 'a tiempo' end grupo, count(*) n,
       round((percentile_cont(0.5) within group (order by extract(epoch from (notified_at - assigned_at)) / 60))::numeric, 1) aviso_mediana,
       round((percentile_cont(0.5) within group (order by extract(epoch from (seen_at - notified_at)) / 60))::numeric, 1) ver_mediana,
       round((percentile_cont(0.5) within group (order by extract(epoch from (at_pickup_at - seen_at)) / 60))::numeric, 1) viaje_mediana,
       round(100.0 * count(*) filter (where seen_at is null) / count(*), 0) pct_sin_voy_en_camino,
       round(100.0 * count(*) filter (where read_at is null) / count(*), 0) pct_sin_leer
from v where tarde is not null group by 1 order by 1;

\echo '== 7. La comida: cuántas veces el pedido no estaba listo al llegar la moto'
select count(*) n, count(*) filter (where ready_at > arrived) comida_despues_de_llegar,
       round((percentile_cont(0.5) within group (order by extract(epoch from (ready_at - arrived)) / 60)
              filter (where ready_at > arrived))::numeric, 1) espera_mediana_min,
       round((percentile_cont(0.5) within group (order by extract(epoch from (picked_up_at - ready_at)) / 60)
              filter (where picked_up_at > ready_at))::numeric, 1) listo_a_recogido_mediana_min
from v where arrived is not null and ready_at is not null;

\echo '== 8. ¿Siguió el orden? Pares de pedidos de una misma moto, asignados antes de recoger cualquiera'
-- Mira si recogió primero el que se había prometido más temprano (más de 5 min de diferencia).
-- Es una pista, no una prueba: el engine puede ordenar la ruta distinto a la hora prometida a propósito.
select count(*) pares,
       count(*) filter (where b.picked_up_at < a.picked_up_at) recogio_al_reves,
       round(100.0 * count(*) filter (where b.picked_up_at < a.picked_up_at) / nullif(count(*), 0), 0) pct_al_reves
from v a join v b on a.courier_id = b.courier_id and a.id <> b.id and b.pa - a.pa > interval '5 minutes'
 and greatest(a.assigned_at, b.assigned_at) < least(a.picked_up_at, b.picked_up_at);

\echo '== 9. Cuántas motos y pedidos hubo con cada carga, y cuántos se pasaron más de 10 min (sin nombres)'
select carga, count(distinct courier_id) motos, count(*) pedidos, count(*) filter (where tarde > 10) tarde_mas_10
from v where carga >= 1 group by 1 order by 1;
