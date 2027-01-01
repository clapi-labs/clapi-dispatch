# Algoritmo de asignación

Cómo se conecta al sistema el algoritmo de `algoritmoDeli` (score multi-factor para elegir motorizado) y cómo se prueba de forma aislada. Estado: **implementado con los tres modos. Staging está en `auto` con las motos simuladas del simulador** ([OPERACION.md](OPERACION.md), «Simulador»); falta probarlo con motos reales y GPS. Lo pendiente está en [PLAN.md](PLAN.md), objetivo **D**.

## Idea

El algoritmo se ejecuta como un servicio aparte, **`engine`**, con un solo endpoint: `POST /evaluar`. Recibe una foto del momento (motos, paradas pendientes, pedido nuevo, configuración) y devuelve el ranking con la explicación. No toca la base de datos ni WhatsApp y no guarda estado.

El algoritmo es una función pura en Python, solo con la librería estándar (`apps/engine/algoritmo.py`); `api.py` la expone por HTTP y `calles.py` mide los tramos con OSRM.

```mermaid
flowchart LR
    W[worker - tick cada 5 s] --> B[bot]
    B -- "lee motos, paradas, pedido" --> PG[(Postgres)]
    B -- "POST /evaluar" --> E[engine]
    E -. "km por calle" .-> O[OSRM]
    E -- "ranking + explicación" --> B
    B -- "según engine_config.mode" --> D{modo}
    D -- manual --> S["no corre: asigna la central"]
    D -- auto --> A["asigna y avisa por WhatsApp"]
```

- **El bot arma la foto y decide qué hacer con el resultado.** El engine solo calcula. Ofertas, reintentos y WhatsApp quedan fuera del algoritmo.
- **El mapa solo mide** (km y minutos). El algoritmo decide. Mide el OSRM propio (km por calle) cuando está encendido `settings.routing_config.porCalle`; si no, Haversine × 1,3. Usar Google para las finalistas está por decidir ([PLAN](PLAN.md), «Mejoras sin fecha»).
- El modo (`auto | manual`) va en `settings.engine_config`, cambiable sin redesplegar. Por defecto es `auto`: el engine es el único que asigna en automático, y lo que no pueda asignar lo asigna la central a mano. `manual` lo apaga y asigna solo la central. La cola round-robin que asignaba antes ya no existe; las filas viejas con `queue` o `shadow` se leen como `auto` (`normalizeEngineConfig`, `packages/shared/src/db/engine-config.ts`).

## Cómo calcula los tiempos

La función `tiempo(a, b)` es intercambiable:

| Modo (`tiempos`) | Uso |
|---|---|
| `haversine`: línea recta × 1,3 a 25 km/h | Con el interruptor apagado (por defecto), y en las pruebas automáticas y CI: gratis, sin red, reproducible |
| `osrm`: km por calle del OSRM propio a 25 km/h | Con `settings.routing_config.porCalle` encendido. Los mismos km con que el bot cobra el domicilio: precio y asignación miden igual |
| Google Maps | No se usa. Para las finalistas, por decidir ([PLAN](PLAN.md), «Mejoras sin fecha») |

**Por calle con OSRM** (`apps/engine/calles.py`). El bot manda `tiempos: "osrm"` cuando el interruptor está encendido. El engine pide a OSRM, en **una sola consulta** (`/table`), la distancia por calle entre todos los puntos de la evaluación: el restaurante, el cliente y, de cada moto con señal dentro del radio, su posición y sus paradas pendientes. Cada tramo pasa a minutos con la misma `VELOCIDAD_KMH` de siempre: solo cambia la distancia, no la fórmula del score ni los pesos. El filtro por radio sigue en línea recta.

- **Respaldo:** si OSRM no responde en 1 s, o falla, toda la evaluación usa Haversine × `FACTOR_RUTA`, y durante 30 s no se le vuelve a preguntar. Un tramo sin ruta, o con un punto a más de 500 m de toda calle del mapa, va en línea recta y el resto por calle. Nunca se frena una asignación por OSRM.
- **Qué fuente se usó:** la respuesta trae `tiempos`, que queda en `engine_evaluations.response`:

```jsonc
"tiempos": {
  "pedido": "osrm",                 // lo que pidió el bot: haversine | osrm
  "fuente": "osrm",                 // lo que se usó: osrm | haversine | mixta
  "respaldo": null,                 // por qué no se usó OSRM ("OSRM falló: …", "sin OSRM_URL"…)
  "tramos_calle": 14, "tramos_linea_recta": 0
}
```

  Con `tiempos: "haversine"` es `{"pedido": "haversine", "fuente": "haversine", "respaldo": null}` y la decisión es idéntica a la de antes (`tests/test_calles.py`). La caída también queda en el registro del contenedor (`[calles] …`, ver [OPERACION](OPERACION.md), «Mapa de calles»).

## El bot y el engine

| | Bot | Engine |
|---|---|---|
| Habla con restaurantes y motorizados, entiende los mensajes | Sí | No |
| Ubica la dirección y cotiza (`quoteByDistance`, [DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «Precio del domicilio») | Sí | No |
| Crea el viaje (`pending`) | Sí | No |
| Arma la foto del momento (motos, paradas, pedido) y llama a `/evaluar` | Sí | No |
| Elige la moto y cuándo despacharla | No | Sí |
| Guarda la asignación y avisa por WhatsApp | Sí, con la respuesta | No |

La base de datos es el único estado: el engine no guarda nada y nunca escribe por WhatsApp; el bot nunca decide qué moto va.

**Lo que el bot deja en la base para armar la foto:**

| Dato | Dónde | Cuándo |
|---|---|---|
| Ubicación del restaurante | `restaurants.known_pickup_location` | Al registrar el restaurante |
| Ubicación de la entrega | `trips.delivery_location` | Al crear el viaje |
| Hora en que la comida está lista | `trips.ready_at` (de `listoEnMinutos`, contado desde el mensaje que lo dijo) | Al crear el viaje |
| Recogido, entregado, terminado | `assignments.picked_up_at`, `delivered_at` y `delivery_place`, `finished_at` | Con los botones del motorizado o el GPS |
| Pendientes de regreso | `return_debts` (paradas `B`, ver «Regresos al restaurante») | Cuando el motorizado los declara |
| Conexión y posición de la moto | `couriers.status`, `lat`, `lng`, `location_updated_at` | Con «hola» y con cada reporte de GPS |
| Ruta de cada moto | `courier_routes` | Con cada asignación |

**En el código:** `dispatchTrip` (`apps/bot/src/dispatch/engine.ts`) evalúa un viaje al confirmarse; `runEngine` recorre los pendientes en cada tick; `assignTripTo` y `returnTripToDispatch` (`packages/shared/src/db/trip-lifecycle.ts`) son asignar a mano y quitarle un pedido sin recoger a una moto; `notifyAssigned` (`apps/bot/src/bot/notify.ts`) arma los avisos. La foto se arma en `apps/bot/src/dispatch/engine-request.ts`.

## Contrato

Acordado el 27 de octubre de 2026. Coordenadas siempre como `[lat, lon]` (en la base son `{lat, lng}`; convierte el bot). Horas en segundos Unix.

### Petición: `POST /evaluar`

```jsonc
{
  "ahora": 1790000000,
  "modo": "pico",                  // pico | valle: lo decide la demanda (ver «Demanda»); sin modo, valle
  "demanda": "alta",               // alta | baja | null = la del modo (pico = alta)
  "multipedido": true,             // de settings
  "radio_km": 4,                   // de settings
  "pedido": {
    "id": 205,
    "restaurante": [3.4516, -76.5320],
    "cliente": [3.4372, -76.5225], // obligatorio: el bot no evalúa sin ubicación
    "listo_ts": 1790001200,        // hora en que la comida está lista
    "prometido_ts": 1790001500,    // opcional: la hora prometida al restaurante (#161)
    "restaurante_id": 12           // opcional: para reconocer el mismo restaurante
  },
  "motos": [{
    "id": "17",
    "lat": 3.45, "lon": -76.53,
    "sin_senal": false,            // último reporte de Traccar hace 30 s o más
    "entregas": 4,                 // del turno
    "cuota": 3.6,                  // cuota justa acumulada (sección 4.A)
    "disponible_desde_ts": 1789998000,
    "paradas": [                   // pendientes, en el orden en que las hará
      { "tipo": "R", "punto": [3.44, -76.52], "pedido": 101, "listo_ts": 1790000300, "prometido_ts": 1790000600, "restaurante_id": 4 },
      { "tipo": "C", "punto": [3.43, -76.51], "pedido": 101 },
      { "tipo": "B", "punto": [3.44, -76.52], "pedido": 31, "motivo": "datafono", "restaurante_id": 4 }
    ],
    "pendientes": [                // regresos que no van en la ruta (la plata con demanda alta)
      { "pedido": 32, "motivo": "plata", "punto": [3.45, -76.53], "restaurante_id": 9 }
    ],
    "admin": false                 // opcional: administrador de la agencia con prioridad sutil (#120)
  }],
  "tiempos": "haversine",          // haversine | osrm (km por calle); google, pendiente
  "reservas": [                    // opcional: prometidos que esperan moto, en orden de llegada (#161)
    { "pedido": 204, "restaurante": [3.46, -76.53], "cliente": [3.47, -76.52], "listo_ts": 1790000600, "prometido_ts": 1790000900, "posterior": false }
  ],
  "config": {}                     // opcional: sobrescribe constantes
}
```

| Campo | De dónde sale |
|---|---|
| `pedido.listo_ts` | El restaurante escribe «listo en X min»; el bot lo exige si falta y guarda la hora exacta al recibirlo |
| `pedido.cliente` | Geocodificación de la dirección; obligatorio |
| `motos[].lat`, `lon`, `sin_senal` | Traccar (`couriers.lat`, `lng`, `locationUpdatedAt`) |
| `motos[].cuota` | El promedio de la cuenta de las motos conectadas con señal. La cuenta de cada una son sus viajes de la jornada más con lo que arrancó al conectarse (ver «La equidad cuenta desde que se conecta») |
| `motos[].paradas` | El `plan` guardado de la última asignación, quitando lo ya hecho. `R` desaparece con el botón «Recogí» y `C` al marcar la entrega |
| `paradas[].listo_ts` | En `R`, cuándo está lista esa comida. En `W`, hasta cuándo se espera al cliente |
| `demanda` | Alta o baja, medida en vivo por el tick (`getDemand` / `getDemandLevel` en `packages/shared/src/db/demand.ts`, ver «Demanda»). El bot manda los dos, `modo` y `demanda` |
| `motos[].admin` | `couriers.is_admin`, que se marca en Flota («Ver más» → Asignación). Opcional: sin el campo es `false`. Ver «Administradores» |
| `paradas[]` tipo `B`, `pendientes[]` | Los pendientes de regreso abiertos (`return_debts`), uno por grupo de restaurante y motivo; `pedido` es el id del pendiente más viejo del grupo. Ver «Regresos al restaurante» |

Tipos de parada: `R` recoger, `C` entregar, `W` esperar a un cliente que no contesta, `V` devolver al restaurante un pedido no entregado, `B` regresar al restaurante por un pendiente: devolver el datáfono (`motivo: "datafono"`) o pagar la comida (`"plata"`). Un `B` no ocupa lugar en la moto, pero su tiempo cuenta en la ruta.

### Respuesta

```jsonc
{
  "engine_version": "2026.12.6",
  "modo": "pico",
  "demanda": "alta",
  "pesos": [0.70, 0.20, 0.10],
  "despacho": {
    "listo_ts": 1790001200,
    "despachar_ts": 1790000780,    // cuándo debe asignarse el pedido
    "faltan_min": 13.0             // 0 = asignar ya
  },
  "ganador": "17",                 // null si ninguna es elegible
  "plan": [                        // paradas de la ganadora en orden; pedido null = el nuevo
    { "tipo": "R", "punto": [3.4516, -76.5320], "pedido": null, "listo_ts": 1790001200 },
    { "tipo": "R", "punto": [3.44, -76.52], "pedido": 101, "listo_ts": 1790000300 },
    { "tipo": "C", "punto": [3.43, -76.51], "pedido": 101 },
    { "tipo": "C", "punto": [3.4372, -76.5225], "pedido": null }
  ],
  "motos": [{                      // elegibles por score, luego excluidas por distancia
    "id": "17", "elegible": true, "motivo": null, "motivo_texto": null,
    "distancia_km": 1.2, "score": 82.4,
    "f_tiempo": 91.0, "f_ruta": 70.7, "f_equidad": 55.1, "f_carga": 54.0, "f_espera": 60.0,
    "t_a_min": 6.1, "g_min": -1.9, "desvio_min": 2.0, "min_sin_pedido": 0.0,
    "retraso_a_bordo_min": 0.0,    // cuánto se demora lo que ya lleva en la maleta por devolverse a recoger el nuevo
    "aprovecha": [],               // pendientes que hace en la misma vuelta: [{ "pendiente": 32, "motivo": "plata" }]
    "ventaja_pendiente": 0.0,      // los puntos que eso le sumó
    "ventaja_admin": 0.0,          // VENTAJA_ADMIN si la moto es admin; si no, 0
    "regreso_aplazado": [],        // datáfonos que quedan después del pedido nuevo por demanda alta
    "secuencia": "Recoge nuevo → Recoge #101 → Entrega #101 → Entrega nuevo",
    "ruta_puntos": [[3.45, -76.53], [3.4516, -76.5320]]
  }],
  "explicacion": "Servicio asignado a 17 por tiempo de llegada al restaurante (82.4 vs 64.0 de 9)",
  "tiempos": { "pedido": "haversine", "fuente": "haversine", "respaldo": null }  // ver «Cómo calcula los tiempos»
}
```

Códigos de `motivo`: `sin_senal`, `fuera_radio`, `cliente_no_contesta`, `ocupada_sin_multipedido`, `capacidad`, `retraso`, `desvio`, `comida_espera` (ver «Rutas sin vueltas raras»), `promesa` y `reserva` (ver «Hora prometida»).

### Rutas sin vueltas raras

Tres límites, desde la versión `2026.12.1` (más el canje de `2026.12.8`), para que el score no proponga rutas que suman bien en minutos pero no tienen sentido en la calle. Se ajustan en `config` como las demás constantes:

| Constante | Valor | Qué evita |
|---|---|---|
| `R_MAX_A_BORDO_MIN` | 4 | Devolverse a recoger otro pedido con comida encima si eso le retrasa más de 4 min al cliente que ya va en la maleta. Recién salido del restaurante se devuelve (1 min); a 200 m de entregar, entrega primero (casos 27 y 28). Desde `2026.12.6` cuenta también lo que el plan recoge **antes** del pedido nuevo y entrega **después**: va en la maleta durante la vuelta aunque al evaluar no esté recogido (caso 33, un caso real del 13/12: subir al norte con la comida del primero encima le costaba 9 min). El límite general de `R_MAX_MIN` (10) sigue para los pedidos que la vuelta no lleva encima |
| `CANJE_A_BORDO` | 2 | Desde `2026.12.8`, el límite de 4 min se puede pasar (hasta `R_MAX_MIN`) cuando el canje es claro frente a la mejor ruta que sí lo respeta: la ruta termina antes y el cliente nuevo recibe al menos 2 min antes por cada minuto de más que espera el de la maleta. Un caso real del 20/12: la ruta entregaba primero un pedido a 3 km y volvía por otro para un cliente a 0,6 km de su restaurante; entregarlo de paso le costaba 7 min al primero y le ahorraba 14 al segundo (caso 34). Si ninguna ruta respeta los 4 min, la moto sigue fuera (casos 27 y 33). Con demanda muy alta no hay canje: el pedido espera en el restaurante, no en una maleta. Repetidas las 201 decisiones reproducibles de la semana del 13 al 20/12, cambiaron 4: dos entregan antes al cliente nuevo (≈5 min más al de la maleta) y dos cambian de moto con la comida esperando menos |
| `DESVIO_MAX_MIN` | 7 | Una moto ocupada que se desviaría más de 7 min queda fuera si hay otra libre o con menos desvío (`motivo: desvio`). Si todas se desvían más, se queda la mejor (caso 29) |
| `ESPERA_COMIDA_MAX_MIN` | 5 | Una moto que haría esperar la comida más de 5 min por encima de la que llega primero queda fuera (`motivo: comida_espera`). En demanda baja la equidad pesa 60 % y una moto con menos entregas ganaba aunque la comida la esperara 10 min con otra libre al lado (caso 30) |

Cuando la ruta lo devuelve con comida encima, al domiciliario se le dice como **sugerencia**, no como orden, en la ficha del pedido nuevo: «💡 *Sugerencia de ruta:* este pedido es del mismo restaurante donde recogiste A-07 y ya está listo. Te conviene devolverte por él y entregar los dos seguidos: A-07 llega unos 3 min después. Si ya estás por entregar A-07, entrégalo primero y luego vienes.» (`returnFirstText` en `apps/bot/src/bot/notify.ts`; los minutos son `retraso_a_bordo_min`).

Repetidas con esta versión las 42 decisiones de staging que se podían reproducir (4/12/2026), cambiaron 2, las dos para bien: una moto con 4,8 min de desvío en vez de 8,7, y una que llega en 30 s en vez de hacer esperar la comida 6 min.

**Entrega sin punto en el mapa** (la central aprobó la dirección escrita): el bot la manda como un pedido más, pero con `multipedido: false` y el `cliente` en el restaurante (`buildEvaluarRequest` en `apps/bot/src/dispatch/engine-request.ts`). Solo cuenta llegar a recoger, y solo la toma una moto libre. Una moto que lleva una de estas no se manda en las siguientes evaluaciones hasta entregarla: sin destino no se le puede calcular la ruta.

Si pesó un pendiente, la `explicacion` lo dice al final: «…; recoge donde tiene un pendiente y paga en la misma vuelta (+8)» o «…; el regreso del datáfono se aplaza por demanda alta». Si la ganadora es admin, también: «Servicio asignado a 17 por prioridad admin (…); es admin (+3.5)» cuando eso la definió, o solo «…; es admin (+3.5)» si ganó por otro factor. Se ve en el mapa del simulador y queda en `engine_evaluations.response`.

### Ruta completa, maleta y sentidos únicos (2026.12.9, en staging)

Del 20/12, a probar en staging antes de producción; la revisión de fondo del enrutamiento está en `docs/PLAN.md` («Rutas del algoritmo»).

- **El canje no se acumula** (`CANJE_MALETA_MAX_MIN` = 20): el canje de la maleta solo vale si nada de lo que va en ella pasa de 20 min desde que se recogió (o desde que la ruta lo recoge) hasta que se entrega (`max_en_maleta`). N-73 quedó 41 min en la maleta con dos canjes seguidos.
- **Reordenar la ruta entera** (`REORDENAR_MAX_OPCIONES` = 2520): además de meter el pedido nuevo en un hueco, prueba todos los órdenes en que cada pedido se recoge antes de entregarse (`ordenes_posibles`), con las mismas reglas de siempre (retrasos, lo prometido, la maleta). No aplica si el domiciliario ordenó su ruta a mano en la app (`orden_fijo` en la moto, `courier_routes.edited_at`), ni con regresos o esperas en la ruta. Repetidas las 135 decisiones del 20/12 por calle: los km de la misma moto quedan casi iguales (730 → 732) y en varias el pedido nuevo queda de último (se elegía la ruta que termina antes); con qué se compara se decidió en 2026.12.10 (ver «Qué ruta se elige»).
- **Sentidos únicos** (`tramo_km` en `calles.py`): si por calle la ida es más de 1,5 veces la vuelta y 0,8 km más larga, se toma la vuelta. Salsa y Ají → Bochalema daba 3,1 km de ida y 0,5 de vuelta (N-60).

### Qué ruta se elige (2026.12.10)

Entre las rutas posibles de una moto (meter el pedido nuevo en un hueco, o reordenar todo), antes ganaba la que **termina antes**. Eso no mira cuánto espera cada cliente: una ruta que ganaba 0,2 min al final podía atrasar 3 min a un cliente con la comida ya encima. El 20/12 (N-60), la moto 11 llevaba el pedido de Salsa y Ají a Bochalema (N-59) y el engine le sumó uno de Salchipaisa con la ruta `Recoge N-59 → Recoge N-60 → Entrega N-59 → Entrega N-60` (N-59 llegaba a las 17,0 min en vez de a las 14,1) porque terminaba a las 28,9 y la otra a las 29,1.

Ahora gana la de menor **costo** (`costo_ruta`): la suma de las horas en que se entrega cada pedido, más `PESO_FIN_RUTA` (3) veces la hora en que la moto queda libre. A igual costo, la que termina antes. Solo cambia la elección entre rutas que ya pasan todas las reglas de siempre (retrasos, lo prometido, la maleta): los filtros y los topes no se tocan. Las rutas que pasan el tope de la maleta (el canje) se siguen comparando por la hora final, porque el canje las mide contra esa misma hora. Una moto libre solo tiene una ruta posible, así que no cambia. Con un número muy grande en `PESO_FIN_RUTA` (por ejemplo en `config`) vuelve a elegir solo la que termina antes. Con 1 el caso 24 se decidía por 0,1 min; con 3 sigue igual.

Medido antes de subirlo, con la `2026.12.9` como punto de partida:

- **Decisiones reales** (las del 10 al 20/12 que se pueden repetir por calle: 367 de 1.462, porque el bot no guarda la posición de varias motos): 8 se descartan por no tener tiempos por calle, 352 de las otras quedan iguales y 7 cambian de ruta con la misma moto; ninguna cambia de moto. En promedio la suma de las entregas baja 4,9 min y el pedido nuevo llega 2,1 min antes. Una sola empeora (O-78): la moto queda libre 4,8 min más tarde y la suma sube 4,9 min, pero lo que ya llevaba a bordo se atrasa 1,3 min en vez de 7,4. Pasa porque el canje compara contra la mejor ruta sin retraso a bordo y ya no lo acepta.
- **Escenarios al azar** (8.000, con 2 a 6 motos, de demanda baja a muy alta): 99 % salen idénticos. De los 77 que cambian, en 52 lo que va a bordo espera 2,2 min menos en promedio (hasta 8,7), y en 9 espera más (hasta 3 min). El pedido nuevo llega más tarde en 56 (0,9 min en promedio, 1,3 en el 90 % de ellos), y en un caso 11,9 min más tarde; en 2 la moto queda libre más de 3 min después. En un escenario de demanda muy alta una moto que era elegible deja de serlo (la ruta elegida ya no le queda «de camino») y el pedido espera en el restaurante, como manda esa regla.
- **Pruebas:** `tests/test_ruta_por_costo.py` reproduce N-60 con los tiempos de calle de ese día (a mano, con los de 2026.12.8 antes de los sentidos únicos); los 34 casos siguen como se esperaba. El criterio se puede apagar sin redesplegar con `PESO_FIN_RUTA` muy grande en `config`.

### Reglas del cliente (2026.12.11)

Lo que pidió el cliente el 21/12, como lo haría la central. No es lo óptimo en minutos; se afina con lo prometido contra lo real.

- **Pedido cercano directo** (`CERCANO_KM` = 1,5, `CERCANO_EXTRA_MIN` = 2): si el cliente está a 1,5 km o menos (línea recta) del restaurante, el pedido se entrega apenas se recoge: no va en la maleta más de 2 min por encima del viaje directo. Solo cuenta lo que se recoge en esa ruta: lo que ya va en la maleta tiene su límite de 4 min (`R_MAX_A_BORDO_MIN`), y así la moto que acaba de salir todavía se devuelve por otro pedido del mismo restaurante (caso 28). Entre las rutas de una moto se prefieren las que lo cumplen (`cumple_cercanos`) y, para eso, una puede llegar a otra recogida hasta 2 min después de lo prometido a ese restaurante (`CERCANO_PROMESA_MAX_MIN`; sin ese tope, en 359 decisiones repetidas se pasaba 31 veces, 5,1 min en la mediana y hasta 10,2), sin pasar el retraso máximo de 10 min a lo que ya lleva y sin atrasar más de 5 min la recogida del pedido nuevo (`CERCANO_RECOGIDA_MAX_MIN`: sin ese tope, una moto que estaba en el restaurante se iba a terminar lo otro y volvía 15 a 35 min después, como en L-82 y A-65). Si ninguna ruta lo cumple, se escoge como antes: nadie se queda sin moto por esto. Casos: el granizado de N-11 (20/12), que hizo el viaje largo, y los pedidos cercanos que pasaron más de 15 min en la maleta porque la moto entregó otro en medio.
- **La moto que ya está en el restaurante se lleva el pedido** (`EN_RESTAURANTE_KM` = 0,15, `EN_RESTAURANTE_LISTO_MIN` = 5): si una elegible está a 150 m o menos, lo recoge en su próxima parada y la comida está lista o lo estará en 5 min, compiten solo las que están ahí (las demás salen con `motivo: en_restaurante`). La equidad no se lo da a otra que viene en camino. Caso L-80/L-82 (19/12): la equidad decidió un empate de 0,7 min, la moto elegida no llegó y el pedido esperó 20 min.
- **Cuando no hay una moto buena**, el pedido va a una moto cargada, como antes.

Con nulo en las constantes, cada regla se apaga. Pruebas: `tests/test_reglas_cliente.py`.

### Margen de despacho y tiempo por parada

Issue #159, desde la versión `2026.12.2`.

**Margen de despacho.** El pedido se asigna cuando a la moto libre que llega primero le toca salir para estar en el restaurante un poco antes que la comida. Ese margen depende de su viaje hasta el restaurante: en uno largo, un trancón o tardar en arrancar pesa más.

| Viaje hasta el restaurante | Margen |
|---|---|
| 5 min o menos (`VIAJE_CORTO_MIN`) | 3 min |
| Hasta 10 min (`VIAJE_MEDIO_MIN`) | 4 min |
| Más de 10 min | 5 min, nunca más |

Por ejemplo, con la comida en 10 min y la moto a 3, se le asigna en 4 y llega en 7. Con la comida en 20 y la moto a 12, se le asigna en 3 y llega en 15. Llegar antes que la comida hasta ese margen no le resta en `F_tiempo`: es lo buscado. Se cambia por tramo en `config`, por ejemplo `{"MARGEN_DESPACHO_MIN": {"largo": 3}}`.

**Tiempo por parada** (`T_PARADA_MIN`, **1 por defecto** desde el 14/12). Si se sube, en cada parada de la ruta (recoger, entregar, regresar al restaurante, devolver un pedido) la moto se queda ese tiempo, y cuenta en la hora de llegada a las paradas que siguen; si llega antes de que la comida esté lista, pasa mientras espera. No cuenta en el desvío (`desvio_min`) ni en la espera a un cliente que no contesta (`W`). Estaba en 0 porque los 25 km/h ya absorben parquear y entregar. El 13/12, 29 de 129 pedidos se recogieron más de 5 min después de lo prometido (17 con la moto tarde), así que se subió a 1 y los márgenes de despacho se subieron 1 min por tramo (3, 4 y 5): se avisa antes al domiciliario y una moto con 2 pedidos llega más tarde en la cuenta, de modo que a veces gana una libre. Se revisa con lo prometido contra lo real de los días siguientes.

Los cortes, los márgenes y, si hace falta, el tiempo por parada se ajustarán con lo prometido contra lo real (#163). Pruebas: `tests/test_margen_y_paradas.py`.

### Cupo por moto

Issue #162, desde la versión `2026.12.3`. Una moto lleva **hasta 3 pedidos** (`MAX_PEDIDOS`), igual con demanda alta que con baja. El 13/12, en operación real, se volvió a 3 por decisión de la central (con 5 una moto llegó a cargar de más). Antes de #162 eran 3 en pico y 2 en valle: con mucha demanda, una moto que tenía todo de camino quedaba fuera por el número y el pedido terminaba en una moto lejana o sin moto. Desde `2026.12.7` el cupo es el mismo en los cuatro niveles; lo que cambia es cuándo una ocupada puede llevarse otro (ver «Asignación por nivel»).

El 5 es un tope, no una meta. Lo que manda son los tiempos: una moto recibe otro pedido solo si pasa todas las reglas de siempre (no retrasa de más lo que lleva, no da una vuelta grande con otra moto cerca, no hace esperar la comida por encima de la que llega primero; ver «Rutas sin vueltas raras»). Que una lleve 3 y otra 0 está bien si así todo llega antes; la equidad solo decide cuando los tiempos son parecidos. Los regresos al restaurante no ocupan cupo.

Casos: 07 (con 5, queda fuera), 13 y 31 (recoge el tercero y el quinto de camino), 14 (en valle puede llevarlo, pero gana la equidad), 32 (con cupo, pero el pedido le queda al revés: va a una libre).

Por ahora no hay un máximo de tiempo de la comida en la maleta: se decide con los datos de lo prometido contra lo real (#163).

### Simulación antes de confirmar

Issue #160. El bot también llama a `POST /evaluar` con un pedido que todavía no existe (`id` 0), para decirle al restaurante en cuánto llegaría la moto antes de que confirme. No asigna ni guarda nada, y corre aunque `engine_config.mode` sea `manual`. Usa el `t_a_min` de la ganadora (cuándo llega al restaurante, con lo que ya lleva y sus paradas) y si está libre (`desvio_min` nulo). La escala, el techo de 40 min y el «vuelve en X min» están en [BOT.md](BOT.md), «Flujo básico», punto 4. Si no hay ganadora o el engine no responde, el bot usa el tiempo de siempre.

### Hora prometida

Issue #161, desde la versión `2026.12.4`. Lo que el bot le dijo al restaurante antes de confirmar (#160) se guarda en el viaje: `trips.promised_pickup_min` (el tope del rango: 10, 15, 20…, o cuándo estaba lista la comida) y `trips.promised_pickup_at` (la hora que da). El engine lo cuida en tres lugares, todos opcionales en la petición:

- **Una recogida prometida que la moto ya tiene** (`prometido_ts` en una parada `R`): el pedido nuevo no se mete antes si la hace llegar después de esa hora. Si ya iba tarde, al menos no la empeora.
- **El pedido que se evalúa** (`pedido.prometido_ts`): si alguna moto llega a tiempo, compiten solo esas (`motivo: promesa` para las demás). Si ninguna llega, se asigna igual a la mejor.
- **Los prometidos que todavía esperan moto** (`reservas`: `pedido`, `restaurante`, `cliente`, `listo_ts`, `prometido_ts`, `restaurante_id` y `posterior`), desde `2026.12.5`. Mientras la comida se prepara las motos esperan libres, y antes cada cotización nueva las contaba libres aunque ya estuvieran comprometidas: en una ráfaga se le prometía «10 - 15» a todos. Ahora el engine los pone en el papel en las motos antes de evaluar (`reservar`): cada uno, en orden de llegada, en la moto que llega primero a recogerlo, con su hora prometida protegida. Lo reservado cuenta para el cupo y el tiempo, pero no sale en el plan que vuelve al bot. Los que llegaron **antes** que el pedido evaluado se reservan primero (tienen prioridad); los que llegaron **después** (`posterior: true`) no le quitan la moto, pero entre las que le sirven se prefiere la que deja a menos de ellos sin una moto a tiempo (`motivo: reserva` para las demás). Si todas las motos quedan llenas, la respuesta trae `llegada_sin_cupo_min`: en cuánto llegaría la primera que se desocupe, y el bot le dice ese tiempo al restaurante o no recibe el pedido, en vez del tiempo de siempre.

En el portal, la tarjeta del viaje muestra **«Promesa vencida»** cuando pasó la hora prometida y la moto todavía no llega al restaurante (sin moto, o asignada y en camino). Pruebas: `tests/test_promesa.py`.

### Prometido contra real

Qué pasó el primer día de los cuatro niveles, qué se decidió y la consulta que separa de dónde viene la diferencia: [TIEMPOS-Y-RUTA](TIEMPOS-Y-RUTA.md).

Issue #163. Para ajustar con datos la escala de tiempos (#160), la velocidad, el margen y el tiempo por parada (#159), cada viaje guarda lo que se le dijo al restaurante (`promised_pickup_min`, `promised_pickup_at`) y lo que calculó el engine al confirmar (`estimated_pickup_min`, sin redondear). La llegada real al restaurante es «Llegué» (`assignments.at_pickup_at`); si no lo marcó, «Recogí».

En el portal, **Tiempos** (escritorio; solo para los desarrolladores, las cuentas de `PORTAL_ADMIN_EMAILS`, por ejemplo `dev`; sin la variable no la ve nadie) muestra por día, con los domicilios entregados:

- **Llegó a tiempo al restaurante**, en total y por rango («Máximo 10 min», «10 - 15 min», «Unos 20 min»…).
- **Calculado contra real:** la diferencia promedio entre los minutos reales hasta llegar y lo que calculó el engine (positiva si llega después), y el error sin importar el signo.
- **Tiempo en la maleta:** de «Recogí» a la entrega, el promedio y los 5 más largos con cuántos pedidos llevaba la moto al recogerlo. Con esto se decide si hace falta un máximo de tiempo en la maleta (#162).

El cálculo está en `packages/shared/src/domain/promise-report.ts` y la consulta en `packages/shared/src/db/promise-report.ts`. Solo cuentan los viajes confirmados con el tiempo dicho: los de antes de #160, o en los que el engine no pudo calcularlo, no tienen promesa.

### Administradores

Issue #120. Los dueños de la agencia también salen a domiciliar y se les prefiere un poco. En Flota, «Ver más» → **Asignación** hay dos marcas, cada una con su confirmación al activarla que explica qué hace:

- **Admin** (`couriers.is_admin`, insignia **Admin**): queda **exento del cuadre semanal** y tiene prioridad en la asignación.
- **Prioridad** (`couriers.is_priority`, insignia **Prioridad**): solo la prioridad en la asignación; sigue pagando el cuadre. Es la misma ventaja que la de Admin: con las dos marcas no se suma.

El bot manda `admin: true` en esa moto (si es Admin o tiene Prioridad) y el engine le suma `VENTAJA_ADMIN` = **3,5 puntos** de Score (configurable en `config`).

Es sutil a propósito: desempata y los prefiere cuando están parecido, pero no le quita el pedido a una moto mucho mejor ubicada ni atrasa la comida.

- **Con la comida lista,** cada minuto de más hasta el restaurante pesa ~6,6 puntos en pico y ~2,8 en valle (la cuenta está en «Regresos al restaurante», «Mismo restaurante»). 3,5 puntos son ~30 s en pico y ~1,2 min en valle.
- **Con la comida para más tarde,** las motos libres que llegan a tiempo empatan en `F_tiempo` (la asignación diferida las hace esperar a todas hasta la hora de salir), así que el admin gana aunque esté un poco más lejos: llega igual a tiempo.
- **La equidad sigue pesando.** En valle (peso 0,6), un admin con varias entregas de más que las otras no se lleva el pedido. Una moto cargada con una ruta que el pedido nuevo atrasa tampoco: gana la libre.
- **Dos admins se turnan.** Los dos tienen la misma ventaja, así que entre ellos decide la equidad: uno y uno.

Medido con el engine (`haversine`), una moto normal a 100 m del restaurante y el admin cada vez más lejos:

| Modo | Comida | El admin gana hasta |
|---|---|---|
| Pico | Lista ya | ~260 m (160 m más que la otra) |
| Valle | Lista ya | ~500 m |
| Pico | Lista en 15 min | ~900 m |
| Valle | Lista en 15 min | ~1,1 km |

A 1,5 km contra una a 100 m, siempre gana la cercana. Pruebas: `apps/engine/tests/test_admin.py` (empate, pocos metros, dos admins que se turnan, la cercana gana, admin cargado, equidad en valle, sin el campo todo igual, la ventaja se configura).

### Regresos al restaurante

Issue #60. Lo que el domiciliario le debe a un restaurante después de entregar es un **pendiente de regreso** ([FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Pendientes de regreso»). El algoritmo ya no supone que la moto vuelve después de cada entrega: solo cuenta los regresos que existen.

**Cuándo entra en la ruta** (`orderRoute`, `packages/shared/src/domain/route.ts`):

| Motivo | Demanda baja | Demanda alta |
|---|---|---|
| Datáfono | Siempre en la ruta, apenas entregue lo que lleva y antes de recoger en otro restaurante | Siempre en la ruta, pero se puede aplazar: los pedidos nuevos pueden ir antes |
| Plata | Entra cuando la moto queda libre: le llega «💵 Aprovecha: pasa por X a pagar». Si luego le asignan un pedido, la parada sigue | Nunca genera un regreso |

La plata también entra en la ruta con «Mandar ya» desde Pendientes, y cuando recoge un pedido en ese mismo restaurante. Un regreso que el último plan todavía no conocía se ubica así: con demanda baja, en el primer punto de la ruta en que no lleva comida de nadie; con demanda alta, al final. Lo que el plan ya tiene se queda donde el engine lo puso.

**Reglas al insertar el pedido nuevo** (`mejor_insercion`):

1. **Nunca con comida de otro cliente encima.** Ninguna opción hace un regreso entre la recogida y la entrega de un pedido, ni con uno ya recogido a bordo, salvo que el regreso sea al mismo restaurante donde va a recoger (es la misma parada).
2. **Con demanda baja, el datáfono va primero:** la recogida nueva no puede ir antes de un datáfono por devolver, salvo que sea en ese mismo restaurante.
3. **Con demanda alta,** la recogida nueva puede ir antes del regreso. El engine elige la posición con la que la ruta completa termina antes, regreso incluido: va **donde menos retrase**, no siempre al final. Si eso deja el datáfono después del pedido nuevo, la moto lo marca en `regreso_aplazado`. No hay un tope: la central se entera por el aviso de los 30 minutos.

**Mismo restaurante.** Si el pedido nuevo sale de un restaurante donde la moto tiene un pendiente (en la ruta o en `pendientes`), el regreso se hace pegado a la recogida, sin costo de viaje, y la moto suma `VENTAJA_MISMO_RESTAURANTE` = **8 puntos** de Score. El mensaje 1 se lo dice: «♻️ Aprovecha y devuelve el datáfono en X» o «Aprovecha y paga en X».

Por qué 8: con la comida lista, `F_tiempo` baja unos 9,5 puntos por el primer minuto de retraso. Pesado por el modo, 8 puntos equivalen a que la comida espere **~1,2 min más en pico** (peso 0,7) y **~3 min en valle** (peso 0,3). Es lo que se acepta a cambio de ahorrar un viaje de regreso que, si no, se hace aparte y suele costar 10 min o más. En pico, donde cada minuto de la comida pesa más, la ventaja alcanza para menos. Los casos:

| Caso | Situación | Resultado |
|---|---|---|
| 17 | Dos motos libres a la misma distancia; una debe plata en el restaurante del pedido (pico) | Gana la del pendiente, 80,4 contra 72,4: sin él empataban |
| 18 | La del pendiente está a 1,7 km y la otra a 100 m (pico) | Gana la otra, 81,9 contra 63,9: la comida esperaría casi 5 min más |
| 26 | Como el 17, con un datáfono y demanda baja | Gana la del pendiente, 62,9 contra 49,9 (también sube su `F_ruta`, porque ya iba para allá) |

Se cambia en el campo `config` de la petición, como las demás constantes.

### Qué hace el bot con la respuesta

- **`faltan_min = 0`**: asigna a `ganador` directo, sin oferta ni rechazo, guarda el `plan` y arma el mensaje del motorizado con ese orden.
- **`faltan_min > 0`**: no asigna, gane una moto libre u ocupada: la espera es del pedido. Recalcula en cada tick (cada 5 s) con las posiciones actuales del GPS, porque una moto libre se mueve; cuando el engine diría «ya», asigna en ese tick.
- Al restaurante solo se le informa el precio y el tiempo, así que la espera no cambia nada para él.

### La equidad cuenta desde que se conecta

Conectarse antes no quita pedidos después, ni conectarse tarde los regala. Comparar los viajes de toda la jornada hacía que quien entraba a las 5 p. m. llegara con 0 viajes y con la espera al máximo, y recibiera los pedidos por encima de quien llevaba desde temprano.

- **Al conectarse**, la moto arranca en el promedio de las que ya están: si van en 5, entra en 5 y desde ahí se reparte parejo. Lo que le falta para llegar queda en `couriers.equity_credit` y se suma a sus viajes solo para la equidad; «Viajes hoy» y Finanzas no cambian. La primera del día arranca en su propia cuenta (0).
- **Si sale y vuelve el mismo día** (se desconecta, se pausa o pasa 30 minutos sin reportar GPS), queda con el mayor entre su cuenta y el promedio: salir y entrar no da prioridad. Un corte corto de GPS no cuenta como salir.
- **La espera** cuenta desde que se conectó o desde su última entrega, lo más reciente.
- **Cada jornada** (1:30 a. m.) empieza de cero.
- **Quién entra y quién sale** lo detecta `refreshEquity` (`apps/bot/src/dispatch/equity.ts`) antes de asignar, mirando el estado de la moto: sirve igual si se conectó por WhatsApp, por la app o desde Flota.
- **Para volver a la regla anterior** sin desplegar: `equidadAlConectarse: false` en `settings.engine_config`.

## Cómo corre

Implementado en `apps/bot/src/dispatch/engine.ts` y corriendo en cada tick del worker (`/api/internal/tick`), que solo llama al engine. Al confirmarse un pedido el bot también lo evalúa en el acto (`dispatchTrip`). El engine asigna cuando le llega la hora a cada pedido; avisar por WhatsApp lo hace quien lo llama.

- **Qué evalúa:** los viajes `pending`, el más viejo primero. Mientras faltan minutos para despacharlos, se reevalúan en cada tick con Haversine; cuando el engine diría «ya», asigna y congela la decisión. Al entregar un pedido no hay disparo inmediato: la moto liberada la toma el siguiente tick (cada 5 s).
- **Dónde queda:** tabla `engine_evaluations`, una fila por viaje: `waiting` (aún no es hora, faltan datos o no hay motos, con el motivo en `reason`), `decided` (moto en `courier_id`, hora en `decided_at`) o `expired` (el viaje se cerró o pasaron 3 horas sin decidir). Guarda la última petición y respuesta de `/evaluar`, para explicar la decisión y repetirla con otra versión del engine, y con qué modo se evaluó (`mode`) y la demanda de ese momento (`demand`: nivel y números).
- **Cómo se activa:** `ENGINE_URL` en el bot (en los compose apunta a `http://engine:3003`) y `settings.engine_config` con `mode = "auto"`, que es el valor por defecto. Con `mode = "manual"` no corre. Ahí mismo van `radioKm` (4), `multipedido` (true) y `equidadAlConectarse` (true). Una moto sin reporte de GPS en los últimos 30 segundos va con `sin_senal` y no participa; ese límite es fijo (`NO_SIGNAL_MS` en `packages/shared/src/domain/gps.ts`), el mismo con el que el portal la muestra «sin señal».
- **Si el engine falla**, se registra en `reason`, el pedido sigue `pending`, se reintenta en el siguiente tick y la central puede asignarlo a mano.

Qué decidió el engine y qué quedó asignado de verdad (si la central lo cambió a mano, no coinciden):

```sql
select t.code, decidida.name as engine_eligio, a.courier_name as asignado_real,
       e.faltan_min, e.decided_at, e.engine_version
from engine_evaluations e
join trips t on t.id = e.trip_id
left join couriers decidida on decidida.id = e.courier_id
left join assignments a on a.trip_id = e.trip_id
where e.status = 'decided'
order by e.decided_at desc;
```

Lo que todavía se aproxima:

| Falta | Mientras tanto |
|---|---|
| Decisiones encadenadas | Cada viaje se evalúa contra las asignaciones reales: lo que el engine «habría asignado» antes no ocupa a esa moto para el siguiente |

## Modo `auto`

El engine asigna de verdad, en cada tick, los pedidos pendientes, del más viejo al más nuevo:

- **Si ya es hora** (`faltan_min = 0`): asigna a la ganadora, libre u ocupada, y guarda su ruta. Al confirmar se intenta de una vez, para que el restaurante reciba un solo mensaje con quién va.
- **Si falta** (`faltan_min > 0`): espera. El restaurante ya tiene su confirmación, sin disculpas, porque la espera es a propósito.
- **Sin ganadora o con el engine caído:** sigue pendiente con el motivo a la vista en el tablero («Sin motos elegibles (sin GPS: 6)»), y la central lo asigna a mano.
- **Encargos** (`trips.kind = errand`, ver [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Encargos»): nunca se evalúan ni se asignan solos; los asigna la central. La moto que tiene uno abierto no entra en la foto de la flota hasta que lo entregue, y la demanda no cuenta los encargos (ni esperando ni como llegadas).

Se asigna directo, sin oferta ni rechazo. El modo se cambia sin redesplegar (`manual` para apagarlo):

```sql
insert into settings (key, value) values ('engine_config', '{"mode":"auto"}')
on conflict (key) do update set value = settings.value || excluded.value;
```

## Reasignación

Un pedido que ya tiene moto se pasa a otra solo si la que lo lleva va a llegar muy tarde a recogerlo y otra lo recoge claramente antes. Lo decide `POST /reasignar` (`apps/engine/reasignacion.py`): la petición de `/evaluar` más `actual` (la moto que lo tiene, con su ruta completa). La hora de la moto actual sale de todo lo que tiene que hacer antes, no de la línea recta hasta el restaurante.

| Moto nueva | La actual llega tarde | La nueva lo recoge antes | Se mantiene |
|---|---|---|---|
| Libre | 15 min o más | 10 min o más | 2 min |
| Ya va a recoger a ese restaurante | 10 min o más | 8 min o más | 1 min |

- **La nueva** tiene cupo, señal y está en el radio; no se desvía más de 5 min, no atrasa más de 5 min ninguna entrega que ya lleva ni pasa lo prometido en otra recogida. Si está comprometida con un pedido que espera moto, no se toca.
- **Nunca** si ya lo recogió, si la moto actual está en el restaurante o sin GPS, si lo asignó la central a mano, si la nueva ya lo rechazó o si el pedido ya se reasignó una vez.
- **Avisos** (`notifyReassigned`): a la moto nueva, a la anterior («ya no está a tu nombre») y al restaurante, con quién va ahora y a qué hora.
- **Dónde queda:** la decisión anterior pasa a `engine_evaluation_history` con `archived_because = 'reasignado'` y la nueva queda en `engine_evaluations`, con el porqué en `response.explicacion`.

`settings.engine_config.reasignacion`: `apagada` (por defecto), `sombra` (solo lo anota en el registro del bot, `[reasignar] sombra: …`) o `auto`. Se cambia sin redesplegar.

Repetida con los 1.391 pedidos del 19 al 29/12 (posiciones aproximadas entre paradas, tiempos en línea recta): 8 cambios, 7 recogían al menos 5 min antes y ninguno después. Los umbrales se escogieron con esos mismos datos: falta verlos en `sombra`.

## Demanda

La demanda tiene **cuatro niveles**: baja, normal, alta y muy alta. Se mide en vivo con **la foto de este momento**, como la mide la central a mano: cuántas motos están sentadas, cuántos pedidos lleva cada una y cuántos hay en el aire. No usa la hora ni lo que entró hace un rato. Decide los pesos del algoritmo y las reglas de asignación de cada nivel (ver «Asignación por nivel»). No hay botón para forzarla, y es una sola para toda la operación (no por zona).

Hasta la versión `2026.12.6` había dos niveles y subía con el ritmo de pedidos de los últimos 15 min. Con eso marcaba alta con motos sentadas (3 libres y 1 pedido en el aire) y tardaba 10 min en bajar. En la simulación de un día de 350 pedidos con 30 motos pasaba en alta 243 de 420 min, y 1 de cada 4 pedidos se iba a una moto ocupada teniendo una libre.

Código: el cálculo, puro y con pruebas, en `packages/shared/src/domain/demand.ts`; la medición en la base y lo que se guarda, en `packages/shared/src/db/demand.ts`. La corre el tick (`/api/internal/tick`) cada 5 s, antes del engine, que evalúa en ese mismo tick con el nivel que sale de ella.

### Qué se mide

| Número | Qué cuenta |
|---|---|
| **En el aire** (`waiting`) | Pedidos pendientes (sin moto) cuya comida está lista o lo estará dentro del horizonte (10 min). Uno sin hora de listo cuenta como listo. Los que tienen la comida para más tarde se muestran aparte y no cuentan |
| **Motos que cuentan** | Conectadas (disponibles u ocupadas, activas) con el GPS en vivo, las mismas que puede elegir el algoritmo. Si ninguna tiene GPS, todas las conectadas |
| **Libres** | De las que cuentan, las que no llevan ningún pedido |
| **Pedidos por moto** | Los pedidos abiertos que llevan las que cuentan, divididos por ellas (`carried / counted`) |
| **Entraron** | Pedidos creados en los últimos 15 min. Solo se muestra: ya no decide el nivel |

### Los niveles

En cada medición, de arriba hacia abajo:

| Nivel | Cómo lo dice la central | Regla |
|---|---|---|
| **Muy alta** | Todas con tres y por lo menos 15 en el aire (con unas 15 motos) | 2,5 pedidos por moto o más **y** en el aire ≥ max(8, 1 × motos) |
| **Baja** | Hay motos sentadas | Al menos 1 libre, en el aire ≤ libres y menos de 2 pedidos por moto |
| **Alta** | Todas ocupadas y siguen saliendo | Más en el aire que motos, **o** 2 pedidos por moto o más |
| **Normal** | Todas ocupadas, con en el aire igual o menos que motos | Lo demás |

Sin motos con GPS: baja sin nada en el aire, alta con algo, muy alta con 8 o más.

**Sube** si la medición pide un nivel más alto **1 min seguido**, y sube directo al que pide (de baja a muy alta de una vez). **Baja** si pide uno más bajo **3 min seguidos**, y baja de a un nivel (de muy alta a baja pasa por alta y normal). Un momento que no lo pide, o que pide hacia el otro lado, vuelve a empezar la cuenta; si el tick deja de medir más de un minuto, lo acumulado no cuenta. Antes de la primera medición es baja.

Ejemplos con los valores iniciales:

| Situación | Nivel |
|---|---|
| 8 motos, 3 libres, 1 en el aire, 12 entraron en 15 min | Baja |
| 10 motos, las 10 ocupadas con 1 o 2, 10 en el aire | Normal |
| 10 motos, todas ocupadas, 11 en el aire | Alta |
| 10 motos, 1 libre y las demás con 2 o 3 | Alta |
| 15 motos con 3 cada una, 25 en el aire | Muy alta |
| 15 motos con 3 cada una, 14 en el aire | Alta (con 15 motos, muy alta pide 15) |

### Umbrales

Se guardan en `settings.demand_config` (`PUT /api/demanda` del portal) y el siguiente tick ya los usa. Los umbrales de antes de los cuatro niveles se ignoran.

| Campo | Inicial | Qué es |
|---|---|---|
| `highLoad` | 2 | Pedidos por moto para alta |
| `veryHighLoad` | 2,5 | Pedidos por moto para muy alta |
| `veryHighWaitingPerCourier` | 1 | En el aire por moto para muy alta |
| `veryHighMinWaiting` | 8 | Mínimo en el aire para muy alta |
| `windowMin` | 15 | La ventana de los que entran (solo se muestra) |
| `horizonMin` | 10 | Un pendiente cuenta en el aire si su comida está lista dentro de estos minutos |
| `riseMin` | 1 | Minutos seguidos para subir |
| `fallMin` | 3 | Minutos seguidos para bajar (un nivel) |

### Asignación por nivel

El engine recibe `nivel` en la petición y aplica `REGLAS_NIVEL` (`apps/engine/algoritmo.py`). Sin `nivel` funciona como antes. Los pesos: baja = valle (30/10/60), normal = 50/15/35, alta y muy alta = pico (70/20/10).

| | Baja | Normal | Alta | Muy alta |
|---|---|---|---|---|
| Pedidos por moto | 3 | 3 | 3 | 3 |
| De camino: desvío / retraso a lo que lleva | 2 / 3 min | 2 / 5 min | 4 / 8 min | 4 / 10 min |

- **Libre primero (todos los niveles):** si hay una moto libre que llega a tiempo (la comida no la espera más de `LIBRE_TARDE_MAX_MIN` = 5 min), una ocupada solo entra si el pedido le queda **de camino**. Si no, queda fuera con `motivo: hay_libre`. Si ninguna libre llega a tiempo, la ocupada entra con las reglas de siempre.
- **Muy alta:** una ocupada a la que el pedido no le queda de camino solo entra si termina lo que lleva en 5 min (`por_terminar`). Si no, el pedido **espera en el restaurante**, como hacía la central: no se encola en una maleta, y a la moto que se desocupa le caen los que le quedan cerca (de camino), en lote (hasta 3, el cupo). Sale `motivo: muy_alta` y `llegada_sin_cupo_min` dice en cuánto llegaría la primera que se desocupa, para el tiempo que se le dice al restaurante.
- **Maleta (`MALETA_MAX_MIN`, apagado):** con un número, un pedido nuevo no puede hacer que uno ya recogido se entregue después de recogido + ese número de minutos (si ya iba pasado, al menos no lo empeora). El bot manda `recogido_ts` en la entrega. Está en `null` (sin tope): en la simulación de 350 pedidos con 16 motos, 35 min dejaba más pedidos tarde contra lo prometido (22 % contra 15 %) sin acortar la maleta, y con 30 motos no cambiaba nada.
- **Regresos y reclamos** conocen dos casos: baja y normal van como baja, alta y muy alta como alta (`returnsDemand`).

### Dónde se ve y qué queda

- **Portal, tablero de viajes:** arriba, una barra con el nivel y el porqué, por ejemplo «Demanda baja · 3 motos libres de 8 · 1 pedido en el aire · 0,8 pedidos por moto», desde hace cuánto y, si viene cambiando, «Sube a alta en 1 min si sigue así» o «Baja a normal en 2 min si sigue así». Si el tick no ha medido en el último minuto, lo dice («sin medir: revisa el worker»). En el celular cabe en una línea junto al botón del mapa: se ve el nivel y, si los hay, los pedidos no recibidos (rojo, con la cuenta) y un punto rojo si no está midiendo; el porqué y el detalle se abren al tocarla. Lleva a `/demanda`.
- **Portal, `/demanda`:** el nivel y el modo del algoritmo, los cuatro números, qué pide la medición de ahora, los umbrales (con lo que significan con las motos de ahora) y el registro de cambios: hora, si subió o bajó, con qué números y cuánto duró el nivel anterior.
- **Base:** `demand_state` (una fila: el nivel, desde cuándo, la cuenta en curso y la última medición) y `demand_changes` (cada cambio, con sus números y los umbrales de ese momento, para calibrar con datos reales). Cada evaluación del engine guarda `mode` y `demand` en `engine_evaluations`.
- **Para el resto del sistema:** `getDemandLevel()` (el nivel) y `getDemand()` (con su porqué), en `@dispatch/shared/db`; `isBusyDemand` y `returnsDemand` para lo que solo distingue dos casos.

Calibrar con lo que pasó:

```sql
select at at time zone 'America/Bogota' as hora, previous || ' → ' || level as cambio,
       metrics->>'waiting' as en_el_aire, metrics->>'free' as libres,
       metrics->>'carried' as llevan, metrics->>'counted' as motos
from demand_changes order by at desc limit 50;

-- Con qué modo salieron las evaluaciones de hoy
select mode, demand->>'level' as demanda, count(*)
from engine_evaluations where updated_at > now() - interval '1 day' group by 1, 2;
```

## Cómo se prueba

Tres capas, de la más barata a la más real:

1. **Casos con `assert` en CI.** Cada caso es un JSON en `casos/` con motos, pedidos y, opcionalmente, qué moto debería ganar. Corren con Haversine, sin red ni Google, en cada PR. Si un cambio de pesos rompe un caso, el PR falla. Agregar un escenario (hora pico, valle, moto sin señal, multipedido, equidad) es agregar un archivo, sin código.
2. **Pruebas del tick contra el engine de verdad** (`apps/bot/src/dispatch/engine.real.test.ts`): el mismo tick del bot llama a `apps/engine/api.py`.
3. **Staging con el simulador:** motos simuladas que el engine asigna en `auto` con pedidos de verdad ([OPERACION.md](OPERACION.md), «Simulador»). Después, el piloto en producción, comparando con lo que la central corrige a mano ([PLAN](PLAN.md), «Después de salir»).

## Ubicación en el repo

```
apps/engine/
  algoritmo.py     # la función de evaluación
  api.py           # /evaluar y /health
  calles.py        # km por calle con OSRM, con respaldo a Haversine
  casos/           # los JSON de prueba
  casos.py         # corre los casos
  tests/           # asserts sobre los casos y el contrato
  Dockerfile
```

En despliegue es una imagen más (`dispatch-engine:<hash>`) y un servicio de `compose.yml` **sin puerto público**: solo el bot lo alcanza por la red interna.

## Decisiones

- Se asigna directo, sin ofertas: no hay rechazo ni oferta que venza. Los rechazos justificados no cuentan en la equidad (`p_r = 0`).
- La cola round-robin en TypeScript se eliminó (#76): el engine es el único asignador automático y la central asigna a mano lo que él no pueda.
- Lo que falta en el algoritmo está en [PLAN.md](PLAN.md).
