# Tiempos prometidos y seguir la ruta

Qué pasó el primer día con la demanda de cuatro niveles (16/12), qué se decidió a partir de ahí y qué hay que configurar cuando los domiciliarios pasen a la app. Cómo calcula los tiempos el engine está en [ALGORITMO](ALGORITMO.md); lo que falta por hacer, en [PLAN](PLAN.md), «Con la app del domiciliario».

## Qué pasó el 16/12

La demanda de cuatro niveles y la asignación se sintieron mejor que antes (el nivel que marcaba la barra coincidía con lo que veía la central). Lo que falló fue **cumplir la hora que se le dijo al restaurante**:

- Hubo pocos domiciliarios para la demanda alta. Eso no lo arregla el algoritmo.
- Cuando entran muchos pedidos a la vez a una moto, le llegan varios mensajes seguidos de WhatsApp, largos, y se pierde: no se da cuenta de que hay una ruta ni de que tiene que seguirla. El algoritmo calcula el tiempo suponiendo que la ruta se hace en el orden que dio; si no se hace, la hora prometida deja de valer.
- Hubo errores grandes de tiempo y los restaurantes se quejaron.

El dueño lo resumió así: el algoritmo funciona dentro de lo que cabe, **el problema es que la ruta se siga al pie de la letra**. De ahí sale la app del domiciliario (funcionando desde el 17/12): ir guiado paso a paso en vez de leer mensajes.

No se tocó el algoritmo después de este día. Los cambios van **después de que la app esté lista**, para que queden en sintonía con ella.

## Cómo se promete hoy

Antes de confirmar, el bot simula el pedido en el engine y le dice al restaurante en cuánto llegaría la moto que lo ganaría (`pickupPromise` en `packages/shared/src/domain/pickup-promise.ts`; el texto, `promiseText` en `apps/bot/src/bot/status.ts`):

| Lo que da el cálculo | Lo que se dice |
|---|---|
| 7 min o menos, moto libre y con GPS al día | «Máximo 10 minutos» |
| Hasta 15 min | «10 - 15 minutos» |
| Más | Redondeado hacia arriba de a 5 («unos 25 minutos»); desde 25 se añade «Tenemos mucha demanda en este momento» |
| La comida tarda más que la moto | «Estaría ahí para cuando la comida esté lista» |
| Pasa de 40 min (o de lo que tarde la comida si es más) | No se recibe el pedido y se dice cuándo volver a escribir |

Lo que se dijo queda en el viaje (`trips.promised_pickup_min`, `promised_pickup_at`) junto con lo que calculó el engine (`estimated_pickup_min`). La llegada real es «Llegué» (`assignments.at_pickup_at`) o, si no lo marcó, «Recogí».

## Qué se decidió

Con el dueño, 16/12. Se hace con la app lista, no antes.

1. **En demanda normal y alta manda llegar a tiempo, no la equidad.** Casi siempre llegar a tiempo ya reparte entre todas las motos; la equidad no debe empujar un pedido a una moto que llega peor. (Hoy la equidad pesa 0,10 en alta y muy alta, 0,35 en normal y 0,60 en baja: revisar sobre todo el de normal.)
2. **La promesa se dice como hora, no solo como minutos** («llega a las 12:05»). Se puede dejar el rango en minutos, pero tiene que ser correcto. Hoy se redondea y se empareja, y con demanda alta esos «15 min» terminaban en 30.
3. **Lo que cuenta es la espera desde que el pedido está listo**, no desde que se pidió. Si el restaurante dice «listo en 15» y no lo está, la demora es suya.
4. **Ser sincero antes de que confirme.** Con demanda alta o muy alta el bot dice la hora real y por qué: «llega a las 12:25, unos 15 min después de que esté listo, por la alta demanda. Si no estás de acuerdo, no confirmes». Si confirma, aceptó. Hoy solo se avisa «mucha demanda» desde los 25 min, sin decir cuánto se pasa de la comida.
5. **Un margen para el domiciliario** dentro de la promesa, calculado con datos (ver «Cómo leer el día»), no a ojo: se queda parado, parquea, espera al cliente.
6. **Cuando la ruta se desvíe, corregir sobre la marcha:** si el domiciliario reporta que se demoró en una entrega, se recalculan las horas de las paradas que siguen, se avisa al restaurante que espera y, si no llega a tiempo, se reasigna. Con la app esto sale de los botones y del GPS.

## Qué configurar cuando la app esté conectada

Cada punto se ajusta con los datos de la app, no antes. Los nombres son los del código.

| Qué | Dónde | Hoy | Para qué |
|---|---|---|---|
| Velocidad por calle | `VELOCIDAD_KMH`, engine | 25 | Si la moto tarda más de lo que el engine calcula en tramos largos |
| Tiempo por parada | `T_PARADA_MIN`, engine | 1 | Parquear, subir y entregar. Con la app se mide parada por parada y se ajusta por tipo (recoger / entregar) |
| Margen de despacho | `MARGEN_DESPACHO_MIN`, engine | 3 / 4 / 5 por tramo | Cuándo se le avisa respecto a cuándo debe salir |
| Pesos por modo | `PESOS`, `BETA` | tiempo / ruta / equidad: pico 0,70 / 0,20 / 0,10; normal 0,50 / 0,15 / 0,35; valle 0,30 / 0,10 / 0,60 | Decisión 1: bajar la equidad en normal |
| Reglas por nivel | `REGLAS_NIVEL`, engine | desvío y retraso por nivel | Cuánto retraso a lo que ya lleva se acepta por nivel |
| Cupo por moto | `MAX_PEDIDOS` | 3 | Con la app puede sostener más o menos |
| Tope en la maleta | `MALETA_MAX_MIN` | apagado | Se apagó en la simulación porque empeoraba las promesas con pocas motos |
| Escala de la promesa | `SURE_PICKUP_MIN`, `STANDARD_PICKUP_MIN`, `MAX_PICKUP_MIN`, `PROMISE_SLACK_MIN` | 7 / 15 / 40 / 5 | «Máximo 10» solo si estamos seguros; techo de 40 min |
| Aviso de demanda | `BUSY_PROMISE_MIN` en `status.ts` | 25 | Decisión 4: decir la hora y la espera |
| Umbrales de demanda | Portal, «Demanda» | 2 / 2,5 / 1 / 8 | Si «muy alta» se activa cuando William la ve |

## Qué guardar desde el primer día con la app

Hoy, con WhatsApp, no se puede saber **si el domiciliario siguió el orden**: el plan vive en el mensaje y en `couriers`, solo el último. Con la app hay que guardar, por cada asignación o cambio de ruta, el orden de paradas que se le dio, y por cada parada la hora real en que llegó y salió. Con eso la consulta de abajo pasa de «pistas» a «medida». El detalle de lo que se guarda va en el issue de la app.

## Cómo leer el día

`docs/sql/tiempos-prometido-vs-real.sql` saca, de un día de Cali, solo agregados (sin nombres ni direcciones):

```bash
docker exec -i dispatch-postgres-1 psql -U dispatch -d dispatch \
  -v desde=2026-12-16 -v hasta=2026-12-17 < docs/sql/tiempos-prometido-vs-real.sql
```

Se corre en el servidor de producción (desde fuera, el repo solo llega a staging). La página **Tiempos** del portal da lo básico (a tiempo por rango, calculado contra real, maleta); la consulta además separa de dónde viene la diferencia.

| Si se ve… | Quiere decir… | Qué hacer |
|---|---|---|
| La sección 8 con muchos pares recogidos al revés | No siguen la ruta (o el engine ordena distinto a la hora prometida: confirmar con el orden guardado) | La app y su guía paso a paso; es el arreglo principal |
| La 6 con `sin_voy_en_camino` o `sin_leer` altos en los tardes | El aviso se pierde en WhatsApp | La app; mientras tanto, un mensaje corto por parada |
| La 5 con `error_calculo` parecido con 1 y con 3 pedidos | El cálculo se queda corto, no es la ruta | Subir `T_PARADA_MIN` o bajar `VELOCIDAD_KMH` |
| La 5 con el error creciendo con la carga | Cada parada extra suma más de lo calculado | `T_PARADA_MIN` por tipo, margen por pedido que lleva |
| La 4 con `muy_alta` o `alta` mucho peor que `normal` | Falta moto o la promesa no sube con la demanda | Decisión 4 (decir la hora real); el número de motos no lo arregla el algoritmo |
| La 7 con la comida casi siempre después de llegar la moto | La moto llega antes de lo necesario | Más margen de despacho: llega cuando está lista, no antes |
| La 2 con «máximo 10» y «10 - 15» incumplidos | Se promete demasiado optimista | Endurecer `SURE_PICKUP_MIN` y los rangos |

## Resultados

Pendiente: correr la consulta con el 16/12 (el primer día de los cuatro niveles) y anotar aquí los números, con los 21 días anteriores como referencia. La línea base de antes de los niveles está en el PR #256: con 30 motos «ocupada con libre» bajó de 23 % a 4 %, y con 16 motos los que llegan más de 5 min tarde bajaron de 20 % a 12 % (simulación, no calle).
