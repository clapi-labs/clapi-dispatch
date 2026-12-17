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

## Lo que dice el bot después de confirmar

Revisado el 17/12. La promesa se dice bien antes de confirmar, pero después el bot no la vuelve a usar:

- **«¿Cómo va?» calcula otro tiempo.** Con moto asignada, la respuesta mide en línea recta desde el GPS de la moto, con su propio margen (`estimatePickup` en `apps/bot/src/bot/status.ts`), sin mirar la hora prometida ni el plan del engine. Se le puede haber dicho «10 - 15 minutos» y después «unos 25», sin explicación. Sin moto todavía, solo dice «ya estamos buscando el domiciliario», sin recordar la hora. Debe partir de lo prometido: si sigue en pie, repetirlo; si ya no, decir la hora nueva y disculparse. Con la decisión 6 es más necesario: el aviso de demora y la respuesta a «¿cómo va?» tienen que dar la misma hora.
- **El aviso de quién va no dice el tiempo.** Cuando la moto se asigna después de confirmar, el restaurante recibe solo «🛵 Pedido A-12: va Juan.». Debe confirmar que la hora sigue en pie o, si la moto que tocó llega después, decirlo ahí mismo (es el primer momento de la decisión 6).
- **Sin decidir: el tiempo hasta el cliente.** Solo se promete la recogida; nunca se dice cuándo llega donde el cliente, y la consulta de «Cómo leer el día» tampoco lo mide. Hay que decidir si el restaurante lo necesita para decírselo a su cliente.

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

### 16/12, producción (consulta corrida el 17/12)

150 entregados; 15 sin promesa guardada y 4 sin hora de recogida, así que se miden 110. El código nuevo (cuatro niveles) entró a producción hacia las 18:40 de Cali: lo de antes de esa hora corrió con el anterior.

| Qué | Resultado |
|---|---|
| Llegó a la hora prometida | 72 % (mediana 4,2 min **antes** de lo prometido) |
| Más de 5 min tarde / más de 10 min tarde | 15 % / 5 % (p90: 7,5 min tarde) |
| Por rango dicho | «Máximo 10»: 93 % a tiempo. «10 - 15»: 73 %. «Unos 20»: 53 % (35 % pasa de 5 min). «Unos 25»: 50 % (40 %). Los rangos de 30 a 40 llegaron todos antes (solo 7 pedidos) |
| Por hora | Lo malo está a las 20 (32 % tarde, 28 pedidos) y a las 21 (20 %). A las 17 a 19, 0 a 7 % |
| Por nivel al asignar | baja 6 %, normal 0 %, alta 21 %, sin dato 25 % (24 pedidos) |
| Por pedidos que llevaba la moto | Con 1: 14 % tarde. Con 2: 11 %. Con 3: 14 %. **La carga no empeora el retraso** |
| Error del cálculo (real menos calculado) | +3 a +4 min con 1, 2 o 3 pedidos: el engine se queda corto unos 3 a 4 min **parejo**, no por carga |
| De dónde viene (tarde contra a tiempo) | Esperar a que toque «Voy en camino»: 6,4 contra 3,1 min. Viaje hasta el restaurante: 9,7 contra 3,0 min. Sin «Voy en camino»: 0 % contra 15 %. Sin leer el mensaje: 38 % contra 34 % |
| Comida | En 24 de 125 la comida no estaba lista al llegar la moto; esperó 2,6 min (mediana) |
| Orden de recogida | 3 de 156 pares recogidos al revés (2 %) |

Lo que dice y lo que no:
- **No hay evidencia de que la moto se salte la ruta a la hora de recoger**: recoge casi siempre en el orden prometido y la carga no empeora los tiempos. Lo que no mide la consulta es el orden de las entregas ni el tiempo entre paradas.
- **El mensaje sin leer no explica el retraso** (se lee igual de poco a tiempo que tarde). Sí pesa el tramo de salir y llegar: los tardes tardan el triple en el viaje.
- **El retraso se concentra en las promesas largas (20 y 25) y en el pico de las 20 a las 21**, y en alta demanda. Con 7 de 110 pedidos en rangos de 30 a 40 min no se puede concluir nada de ellos.
- **Faltan los pedidos que no entraron en la medición**: los cancelados, los 15 sin promesa y los que no tienen hora de recogida (50 % tarde, 4 pedidos). Los «errores muy grandes» que vio el dueño pueden estar ahí o en el tiempo hasta la entrega al cliente, que esta consulta no mide.
- Es un día, con 110 pedidos medidos y un cambio de código a mitad de la jornada.

### Los 16 pedidos que llegaron más de 5 min tarde (16/12)

Uno por uno, sin nombres. Se separan en dos grupos con causas distintas:

- **6 esperaron sin moto entre 12 y 49 min** después de confirmarse (los 3 peores se pasaron 43, 17 y 14 min). Cuando se asignaron, la hora prometida ya había pasado. Es lo que pasa cuando se promete y no hay moto libre: las 20 a las 21 hubo pocas motos para la demanda. Lo único que arregla el algoritmo es **prometer más tiempo o no recibir el pedido** (decisión 4).
- **10 se asignaron al instante, pero la moto ya llevaba 1 o 2 pedidos** y llegó entre 6 y 15 min después de lo prometido (8 de los 10 con demanda alta). Aquí el tramo «Voy en camino» a llegar fue largo (14 a 30 min en 7 de ellos) y en 9 de los 10 la comida esperó al menos 9 min en el restaurante (hasta 34). Este grupo es el de «seguir la ruta» y el cálculo corto: la moto venía de otra entrega que se demoró más de lo calculado.

Otros datos del 16/12:
- 9 de los 16 tarde cayeron entre las 20:03 y las 20:36.
- 26 de los 150 entregados no tienen decisión del engine (asignación a mano de la central o reasignación): 6 salieron tarde. Los otros 124: 10 tarde.
- Cancelados por la central: 7. Pedidos sin promesa guardada: 16.
- Servicio completo (de confirmar a entregar), mediana y p90: baja 25 y 43 min, normal 28 y 42, alta 38 y 57.
- Quejas de demora en el chat de restaurantes (13 mensajes, 7 de ellos a las 20 h): 10 restaurantes. De esos, 8 tuvieron un pedido tarde ese día. De los 14 restaurantes con un pedido tarde, 8 escribieron una queja.

### Antes de los cuatro niveles

La línea base del PR #256: con 30 motos «ocupada con libre» bajó de 23 % a 4 %, y con 16 motos los que llegan más de 5 min tarde bajaron de 20 % a 12 % (simulación, no calle).
