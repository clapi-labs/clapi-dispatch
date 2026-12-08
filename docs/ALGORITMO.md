# Algoritmo de asignación

Cómo se conecta al sistema el algoritmo de `algoritmoDeli` (score multi-factor para elegir motorizado) y cómo se prueba de forma aislada. Estado: **implementado con los tres modos. Staging está en `auto` con las motos simuladas del simulador** ([OPERACION.md](OPERACION.md), «Simulador»); falta probarlo con motos reales y GPS. Lo pendiente está en [PLAN.md](PLAN.md), objetivo **D**.

## Idea

El algoritmo se ejecuta como un servicio aparte, **`engine`**, con un solo endpoint: `POST /evaluar`. Recibe una foto del momento (motos, paradas pendientes, pedido nuevo, configuración) y devuelve el ranking con la explicación. No toca la base de datos ni WhatsApp y no guarda estado.

El código actual (`simulador/algoritmo.py`, ~210 líneas, solo librería estándar) ya es una función pura con la función de tiempo intercambiable, así que no hay que reescribirlo, solo envolverlo.

```mermaid
flowchart LR
    W[worker - tick cada 5 s] --> B[bot]
    B -- "lee motos, paradas, pedido" --> PG[(Postgres)]
    B -- "POST /evaluar" --> E[engine]
    E -. "matriz de tiempos, solo las 3 mejores" .-> G[Google Maps]
    E -- "ranking + explicación" --> B
    B -- "según engine_config.mode" --> D{modo}
    D -- manual --> S["no corre: asigna la central"]
    D -- auto --> A["asigna y avisa por WhatsApp"]
```

- **El bot arma la foto y decide qué hacer con el resultado.** El engine solo calcula. Ofertas, reintentos y WhatsApp quedan fuera del algoritmo.
- **El mapa solo mide** (km y minutos). El algoritmo decide. Hoy mide el OSRM propio (km por calle) cuando está encendido `settings.routing_config.porCalle`; si no, Haversine × 1,3. Google para las finalistas queda pendiente ([PLAN](PLAN.md) D-3).
- El modo (`auto | manual`) va en `settings.engine_config`, cambiable sin redesplegar. Por defecto es `auto`: el engine es el único que asigna en automático, y lo que no pueda asignar lo asigna la central a mano. `manual` lo apaga y asigna solo la central. La cola round-robin que asignaba antes ya no existe; las filas viejas con `queue` o `shadow` se leen como `auto` (`normalizeEngineConfig`, `packages/shared/src/db/engine-config.ts`).

## Cómo calcula los tiempos

La función `tiempo(a, b)` es intercambiable:

| Modo (`tiempos`) | Uso |
|---|---|
| `haversine`: línea recta × 1,3 a 25 km/h | Con el interruptor apagado (por defecto), y en las pruebas automáticas y CI: gratis, sin red, reproducible |
| `osrm`: km por calle del OSRM propio a 25 km/h | Con `settings.routing_config.porCalle` encendido. Los mismos km con que el bot cobra el domicilio: precio y asignación miden igual |
| Google Maps | Pendiente: solo para las finalistas ([PLAN](PLAN.md) D-3) |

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

Flujo por pedido para gastar poco en Google:
1. Filtro por radio con Haversine (gratis).
2. Preselección de candidatas, no solo por cercanía, para no dejar fuera a quien la equidad favorece.
3. **Una** matriz a Google para las 3 mejores (`FINALISTAS_GOOGLE`, ajustable en `config`). Con 2 elegibles, para esas 2; con una sola no se consulta: se le asigna directo.
4. El algoritmo puntúa.

Si Google falla o se supera el tope diario, se usa el cálculo por calle de OSRM, y si este falla, Haversine.

*Por verificar antes de construir:* si Google ofrece modo moto (`TWO_WHEELER`) en Colombia, el costo con volumen real y los límites de caché de sus términos.

## Cambios necesarios en el algoritmo

Sobre `simulador/algoritmo.py`, sin cambiar la fórmula del score:

1. **Recibir `ahora` como parámetro.** Hoy `evaluar` llama a `time.time()` y el resultado depende del reloj; así los casos no son reproducibles.
2. **Entrada y salida en JSON.** La función `tiempo` no viaja por HTTP: el engine la construye por dentro según `tiempos`.
3. **Tiempos absolutos.** El pedido y las paradas traen `listo_ts` (hora exacta); el engine calcula los minutos que faltan con `ahora`, como ya hace `para_evaluar` en el simulador.
4. **El modo lo decide la demanda, no la hora.** Antes salía de un horario fijo (pico de 7:00 a 9:30 p.m., hora de Cali). Ahora el bot mide la demanda y manda `modo` en cada petición: alta = `pico`, baja = `valle` (ver «Demanda»). Sin `modo`, el engine usa `valle`; la hora no cuenta.
5. **Cuota justa recibida por moto** (`especificaciones.md`, sección 4.A), en vez del promedio de entregas del grupo, que asume que todas las motos llevan el mismo tiempo conectadas.
6. **Minutos sin pedido desde `disponible_desde_ts`**: la última entrega o la conexión, lo más reciente (sección 4.C). Reemplaza `ultimo_pedido_ts`, que falla si la moto nunca ha recibido un pedido.
7. **Devolver el `plan` de la ganadora**: sus paradas en orden, como datos. Hoy `evaluar` solo da la secuencia como texto y el simulador vuelve a llamar a `mejor_insercion` para obtenerlo.
8. **Motivo de exclusión con código**, además del texto, para que el bot y las estadísticas no dependan de una frase.
9. **Constantes configurables**: todas las del inicio del archivo (`PESOS`, `BETA`, `TAU_MIN`, `D50_MIN`, `R_MAX_MIN`, `MARGEN_DESPACHO_MIN`, `T_PARADA_MIN`, `MAX_PEDIDOS`, `S_EQUIDAD`, `T_MAX_ESPERA_MIN`...) en el campo opcional `config`. Por defecto, los valores actuales.
10. **`engine_version` en la respuesta**, y se guarda con cada asignación para poder comparar versiones después.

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
| `motos[].cuota` | La lleva el bot: en cada entrega completada, cada moto activa suma 1/N; las pausadas o desconectadas no suman; se reinicia por turno |
| `motos[].paradas` | El `plan` guardado de la última asignación, quitando lo ya hecho. `R` desaparece con el botón «Recogí» y `C` al marcar la entrega |
| `paradas[].listo_ts` | En `R`, cuándo está lista esa comida. En `W`, hasta cuándo se espera al cliente |
| `demanda` | Alta o baja, medida en vivo por el tick (`getDemand` / `getDemandLevel` en `packages/shared/src/db/demand.ts`, ver «Demanda»). El bot manda los dos, `modo` y `demanda` |
| `motos[].admin` | `couriers.is_admin`, que se marca en Flota («Ver más» → Asignación). Opcional: sin el campo es `false`. Ver «Administradores» |
| `paradas[]` tipo `B`, `pendientes[]` | Los pendientes de regreso abiertos (`return_debts`), uno por grupo de restaurante y motivo; `pedido` es el id del pendiente más viejo del grupo. Ver «Regresos al restaurante» |

Tipos de parada: `R` recoger, `C` entregar, `W` esperar a un cliente que no contesta, `V` devolver al restaurante un pedido no entregado, `B` regresar al restaurante por un pendiente: devolver el datáfono (`motivo: "datafono"`) o pagar la comida (`"plata"`). Un `B` no ocupa lugar en la moto, pero su tiempo cuenta en la ruta.

### Respuesta

```jsonc
{
  "engine_version": "2026.12.5",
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

Tres límites, desde la versión `2026.12.1`, para que el score no proponga rutas que suman bien en minutos pero no tienen sentido en la calle. Se ajustan en `config` como las demás constantes:

| Constante | Valor | Qué evita |
|---|---|---|
| `R_MAX_A_BORDO_MIN` | 4 | Devolverse a recoger otro pedido con comida encima si eso le retrasa más de 4 min al cliente que ya va en la maleta. Recién salido del restaurante se devuelve (1 min); a 200 m de entregar, entrega primero (casos 27 y 28). El límite general de `R_MAX_MIN` (10) sigue para los pedidos que aún no recoge |
| `DESVIO_MAX_MIN` | 7 | Una moto ocupada que se desviaría más de 7 min queda fuera si hay otra libre o con menos desvío (`motivo: desvio`). Si todas se desvían más, se queda la mejor (caso 29) |
| `ESPERA_COMIDA_MAX_MIN` | 5 | Una moto que haría esperar la comida más de 5 min por encima de la que llega primero queda fuera (`motivo: comida_espera`). En demanda baja la equidad pesa 60 % y una moto con menos entregas ganaba aunque la comida la esperara 10 min con otra libre al lado (caso 30) |

Cuando la ruta lo devuelve con comida encima, al domiciliario se le dice como **sugerencia**, no como orden, en la ficha del pedido nuevo: «💡 *Sugerencia de ruta:* este pedido es del mismo restaurante donde recogiste A-07 y ya está listo. Te conviene devolverte por él y entregar los dos seguidos: A-07 llega unos 3 min después. Si ya estás por entregar A-07, entrégalo primero y luego vienes.» (`returnFirstText` en `apps/bot/src/bot/notify.ts`; los minutos son `retraso_a_bordo_min`).

Repetidas con esta versión las 42 decisiones de staging que se podían reproducir (4/12/2026), cambiaron 2, las dos para bien: una moto con 4,8 min de desvío en vez de 8,7, y una que llega en 30 s en vez de hacer esperar la comida 6 min.

**Entrega sin punto en el mapa** (la central aprobó la dirección escrita): el bot la manda como un pedido más, pero con `multipedido: false` y el `cliente` en el restaurante (`buildEvaluarRequest` en `apps/bot/src/dispatch/engine-request.ts`). Solo cuenta llegar a recoger, y solo la toma una moto libre. Una moto que lleva una de estas no se manda en las siguientes evaluaciones hasta entregarla: sin destino no se le puede calcular la ruta.

Si pesó un pendiente, la `explicacion` lo dice al final: «…; recoge donde tiene un pendiente y paga en la misma vuelta (+8)» o «…; el regreso del datáfono se aplaza por demanda alta». Si la ganadora es admin, también: «Servicio asignado a 17 por prioridad admin (…); es admin (+3.5)» cuando eso la definió, o solo «…; es admin (+3.5)» si ganó por otro factor. Se ve en el mapa del simulador y queda en `engine_evaluations.response`.

### Margen de despacho y tiempo por parada

Issue #159, desde la versión `2026.12.2`.

**Margen de despacho.** El pedido se asigna cuando a la moto libre que llega primero le toca salir para estar en el restaurante un poco antes que la comida. Ese margen depende de su viaje hasta el restaurante: en uno largo, un trancón o tardar en arrancar pesa más.

| Viaje hasta el restaurante | Margen |
|---|---|
| 5 min o menos (`VIAJE_CORTO_MIN`) | 2 min |
| Hasta 10 min (`VIAJE_MEDIO_MIN`) | 3 min |
| Más de 10 min | 4 min, nunca más |

Por ejemplo, con la comida en 10 min y la moto a 3, se le asigna en 5 y llega en 8. Con la comida en 20 y la moto a 12, se le asigna en 4 y llega en 16. Llegar antes que la comida hasta ese margen no le resta en `F_tiempo`: es lo buscado. Se cambia por tramo en `config`, por ejemplo `{"MARGEN_DESPACHO_MIN": {"largo": 3}}`.

**Tiempo por parada** (`T_PARADA_MIN`, **0 por defecto**). Si se sube, en cada parada de la ruta (recoger, entregar, regresar al restaurante, devolver un pedido) la moto se queda ese tiempo, y cuenta en la hora de llegada a las paradas que siguen; si llega antes de que la comida esté lista, pasa mientras espera. No cuenta en el desvío (`desvio_min`) ni en la espera a un cliente que no contesta (`W`). Está en 0 porque los 25 km/h ya absorben parquear y entregar; se sube en `config` si lo prometido contra lo real muestra que las motos con varias paradas llegan más tarde de lo calculado.

Los cortes, los márgenes y, si hace falta, el tiempo por parada se ajustarán con lo prometido contra lo real (#163). Pruebas: `tests/test_margen_y_paradas.py`.

### Cupo por moto

Issue #162, desde la versión `2026.12.3`. Una moto lleva **hasta 5 pedidos** (`MAX_PEDIDOS`), igual con demanda alta que con baja. Antes eran 3 en pico y 2 en valle: con mucha demanda, una moto que tenía todo de camino quedaba fuera por el número y el pedido terminaba en una moto lejana o sin moto.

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

Issue #163. Para ajustar con datos la escala de tiempos (#160), la velocidad, el margen y el tiempo por parada (#159), cada viaje guarda lo que se le dijo al restaurante (`promised_pickup_min`, `promised_pickup_at`) y lo que calculó el engine al confirmar (`estimated_pickup_min`, sin redondear). La llegada real al restaurante es «Llegué» (`assignments.at_pickup_at`); si no lo marcó, «Recogí».

En el portal, **Tiempos** (escritorio; solo para los desarrolladores, las cuentas de `PORTAL_ADMIN_EMAILS`, por ejemplo `dev`; sin la variable no la ve nadie) muestra por día, con los domicilios entregados:

- **Llegó a tiempo al restaurante**, en total y por rango («Máximo 10 min», «10 - 15 min», «Unos 20 min»…).
- **Calculado contra real:** la diferencia promedio entre los minutos reales hasta llegar y lo que calculó el engine (positiva si llega después), y el error sin importar el signo.
- **Tiempo en la maleta:** de «Recogí» a la entrega, el promedio y los 5 más largos con cuántos pedidos llevaba la moto al recogerlo. Con esto se decide si hace falta un máximo de tiempo en la maleta (#162).

El cálculo está en `packages/shared/src/domain/promise-report.ts` y la consulta en `packages/shared/src/db/promise-report.ts`. Solo cuentan los viajes confirmados con el tiempo dicho: los de antes de #160, o en los que el engine no pudo calcularlo, no tienen promesa.

### Administradores

Issue #120. Los dueños de la agencia también salen a domiciliar y se les prefiere un poco. En Flota, «Ver más» → **Asignación** → «Admin (prioridad en asignación)» marca `couriers.is_admin`, y la tarjeta muestra la insignia **Admin**. El bot manda `admin: true` en esa moto y el engine le suma `VENTAJA_ADMIN` = **3,5 puntos** de Score (configurable en `config`).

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

- **`faltan_min = 0`**: asigna a `ganador`, guarda el `plan` y arma la ficha del motorizado con ese orden.
- **`faltan_min > 0`**: no asigna, gane una moto libre u ocupada (la espera es del pedido, como en el simulador). Programa una revisión unos 2 min antes de `despachar_ts`, para dar tiempo a que el motorizado acepte la oferta.
- **Mientras espera**, recalcula con `haversine` en cada tick del worker (cada 5 s), con las posiciones actuales del GPS. No cuesta nada y cubre que una moto libre se aleje: el engine supone que las libres esperan quietas, y en la calle no es así. Si el resultado adelanta `despachar_ts`, adelanta la revisión; si ya llegó, asigna en ese tick.
- **En la revisión**, una sola consulta con `google` para las finalistas y asigna a la que gane en ese momento, aunque vaya un poco tarde: no se vuelve a preguntar. Si la ganadora no acepta, se ofrece a la siguiente con los mismos tiempos; solo si ninguna de las finalistas acepta se consulta otra vez.
- Al restaurante solo se le informa el costo del domicilio (`especificaciones.md`, sección 1), así que la espera no cambia nada para él.

### Lo que el bot tiene que aportar

Hoy no existe y el engine lo necesita:

1. ~~Exigir y extraer el tiempo de preparación (`services/openai/extract.ts`) y guardarlo como hora exacta en el viaje.~~ Hecho: es un dato obligatorio más (`listoEnMinutos`) y se guarda en `trips.ready_at`, contado desde el mensaje que lo dijo.
2. ~~Geocodificar la dirección del cliente y no evaluar sin coordenadas.~~ Hecho con Google Geocoding (`services/google/geocode.ts`): si no la ubica con precisión, se le pide corregir al restaurante y luego pasa a un asesor. Sin `GOOGLE_MAPS_API_KEY`, o si Google falla, el viaje sale sin coordenadas.
3. ~~Botón «Recogí» para el motorizado.~~ Hecho (ver [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md)).
4. ~~Guardar el `plan` de cada asignación, para armar las `paradas`.~~ Hecho: `courier_routes` guarda el orden y lo pendiente sale de la fase de cada viaje.
5. Llevar la `cuota` por moto y la hora de la última entrega o conexión. Pendiente ([PLAN](PLAN.md) D-2): hoy se manda el promedio de entregas del grupo.
6. ~~Recibir las posiciones y marcar `sin_senal` tras 30 s sin reporte.~~ Hecho (issue #42). La app debe reportar aunque la moto esté quieta, o la moto cuenta como sin señal.
7. ~~El modo, `radio_km` y `multipedido` en `settings`.~~ Hecho: `settings.engine_config` (ver «Cómo corre»).

## Cómo corre

Implementado en `apps/bot/src/dispatch/engine.ts` y corriendo en cada tick del worker (`/api/internal/tick`), que solo llama al engine. Al confirmarse un pedido el bot también lo evalúa en el acto (`dispatchTrip`). El engine asigna cuando le llega la hora a cada pedido; avisar por WhatsApp lo hace quien lo llama.

- **Qué evalúa:** los viajes `pending`, el más viejo primero. Mientras faltan minutos para despacharlos, se reevalúan en cada tick con Haversine; cuando el engine diría «ya», asigna y congela la decisión. Al entregar un pedido no hay disparo inmediato: la moto liberada la toma el siguiente tick (cada 5 s).
- **Dónde queda:** tabla `engine_evaluations`, una fila por viaje: `waiting` (aún no es hora, faltan datos o no hay motos, con el motivo en `reason`), `decided` (moto en `courier_id`, hora en `decided_at`) o `expired` (el viaje se cerró o pasaron 3 horas sin decidir). Guarda la última petición y respuesta de `/evaluar`, para explicar la decisión y repetirla con otra versión del engine, y con qué modo se evaluó (`mode`) y la demanda de ese momento (`demand`: nivel y números).
- **Cómo se activa:** `ENGINE_URL` en el bot (en los compose apunta a `http://engine:3003`) y `settings.engine_config` con `mode = "auto"`, que es el valor por defecto. Con `mode = "manual"` no corre. Ahí mismo van `radioKm` (4) y `multipedido` (true). Una moto sin reporte de GPS en los últimos 30 segundos va con `sin_senal` y no participa; ese límite es fijo (`NO_SIGNAL_MS` en `packages/shared/src/domain/gps.ts`), el mismo con el que el portal la muestra «sin señal».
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

Lo que todavía se aproxima, hasta que el bot aporte el dato:

| Falta | Mientras tanto |
|---|---|
| Posición real de las motos (Traccar) | Sin GPS reciente toda moto cuenta como `sin_senal`: el engine no elige a nadie y la fila queda `waiting` con «Sin motos elegibles» |
| Cuota 1/N del turno | Promedio de entregas del grupo |
| Decisiones encadenadas | Cada viaje se evalúa contra las asignaciones reales: lo que el engine «habría asignado» antes no ocupa a esa moto para el siguiente |

## Modo `auto`

El engine asigna de verdad, en cada tick, los pedidos pendientes, del más viejo al más nuevo:

- **Si ya es hora** (`faltan_min = 0`): asigna a la ganadora, libre u ocupada, y guarda su ruta. Al confirmar se intenta de una vez, para que el restaurante reciba un solo mensaje con quién va.
- **Si falta** (`faltan_min > 0`): espera. El restaurante ya tiene su confirmación, sin disculpas, porque la espera es a propósito.
- **Sin ganadora o con el engine caído:** sigue pendiente con el motivo a la vista en el tablero («Sin motos elegibles (sin GPS: 6)»), y la central lo asigna a mano.
- **Encargos** (`trips.kind = errand`, ver [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Encargos»): nunca se evalúan ni se asignan solos; los asigna la central. La moto que tiene uno abierto no entra en la foto de la flota hasta que lo entregue, y la demanda no cuenta los encargos (ni esperando ni como llegadas).

Hoy se asigna directo, sin oferta ni rechazo. Cómo activarlo, cuando llegue el momento:

```sql
insert into settings (key, value) values ('engine_config', '{"mode":"auto"}')
on conflict (key) do update set value = settings.value || excluded.value;
```

## Demanda

El algoritmo trabaja en dos modos. **Pico** prioriza la rapidez y **valle** reparte el trabajo parejo; en los dos una moto lleva hasta 5 pedidos si los tiempos lo permiten (ver «Cupo por moto»). El modo ya no depende de la hora: lo decide la demanda, que el sistema mide en vivo con lo que está pasando. **Demanda alta = pico, demanda baja = valle.** Los pesos, la capacidad y el resto de las constantes de cada modo no cambian. No hay botón para forzarla, y es una sola para toda la operación (no por zona).

Código: el cálculo, puro y con pruebas, en `packages/shared/src/domain/demand.ts`; la medición en la base y lo que se guarda, en `packages/shared/src/db/demand.ts`. La corre el tick (`/api/internal/tick`) cada 5 s, antes del engine, que evalúa en ese mismo tick con el modo que sale de ella.

### Qué se mide

| Número | Qué cuenta |
|---|---|
| **Esperando** | Pedidos pendientes (sin moto) cuya comida está lista o lo estará dentro del horizonte (10 min). Uno sin hora de listo cuenta como listo. Los que tienen la comida para más tarde se muestran aparte y no cuentan: todavía no le piden moto a nadie, y en `auto` el engine los retiene a propósito |
| **Entraron** | Pedidos creados en la ventana (15 min), sin los cancelados: el ritmo, que avisa antes de que se acumulen |
| **Motos que cuentan** | Conectadas (disponibles u ocupadas, activas) con el GPS en vivo, las mismas que puede elegir el algoritmo. Si ninguna tiene GPS (operación sin GPS todavía), todas las conectadas, para no marcar alta solo porque falta el GPS |
| **Libres** | De las que cuentan, las que no llevan ningún pedido. Una ocupada con espacio no cuenta como libre: su espacio depende del modo (3 en pico, 2 en valle), y contarla haría que el modo se midiera a sí mismo |

### La fórmula

En cada medición:

- **Pide subir** si los pedidos esperando llegan a `max(3, 2 × motos libres)`, **o** si los que entraron en 15 min llegan a `max(4, 1 × motos que cuentan)` y quedan pocas libres (la mitad o menos de las que cuentan).
- **Pide bajar** si los esperando están por debajo de la mitad de su umbral y, además, el ritmo también lo está o hay más de la mitad de las motos libres. Con muchas libres, los pedidos que entran se atienden enseguida aunque la ventana todavía los cuente (sin esta regla, en la prueba con docker compose seguía en alta con nada esperando y 6 de 8 motos libres).
- **Entre medio** no pide nada: el hueco entre subir y bajar es lo que evita que cambie a cada rato.

El nivel cambia solo si la medición lo pide **sin cortarse**: **3 minutos** para subir y **10 minutos** para bajar. Un momento en el que deja de pedirlo vuelve a empezar la cuenta, y si el tick deja de medir más de un minuto, lo acumulado no cuenta. Bajar tarda más que subir a propósito: una racha de pedidos se atiende enseguida, y un minuto tranquilo en plena hora de comida no es el fin del turno.

Ejemplos con los valores iniciales:

| Situación | Resultado |
|---|---|
| 1 pedido esperando, 1 moto libre | No sube: no llega al mínimo de 3 |
| 5 esperando, 1 libre | Pide subir (5 ≥ 3); a los 3 min seguidos, alta |
| 4 esperando, 3 libres | Entre medio (4 < 6 para subir, 4 ≥ 3 para bajar): se queda como esté |
| 4 motos, 2 libres, 5 pedidos entraron en 15 min, ninguno esperando | Pide subir por el ritmo (5 ≥ 4, con la mitad libres) |
| 8 motos, 6 libres, 8 entraron en 15 min, ninguno esperando | Pide bajar: con tantas libres el ritmo no pesa |
| En alta: 1 esperando, 2 libres, 1 entró | Pide bajar; a los 10 min seguidos, baja |

**El horario no se usa**, tampoco con pocos datos. Con una sola moto los mínimos (3 esperando, 4 entrando) ya impiden que un pedido suelto la suba, y sin motos conectadas tres pedidos esperando sí es alta, a cualquier hora. Antes de la primera medición es baja.

### Umbrales

Se cambian en el portal, en **Demanda** (`/demanda`), sin desplegar. Se guardan en `settings.demand_config` y el siguiente tick ya los usa:

| Campo | Inicial | Qué es |
|---|---|---|
| `waitingPerFree` | 2 | Pedidos esperando por cada moto libre para subir |
| `minWaiting` | 3 | Mínimo de pedidos esperando para subir |
| `arrivalsPerCourier` | 1 | Pedidos que entran en la ventana por cada moto que cuenta |
| `minArrivals` | 4 | Mínimo de pedidos entrando para subir |
| `windowMin` | 15 | La ventana de los que entran, en minutos |
| `horizonMin` | 10 | Un pendiente cuenta como esperando si su comida está lista dentro de estos minutos |
| `riseMin` | 3 | Minutos seguidos pidiendo subir para subir |
| `fallMin` | 10 | Minutos seguidos pidiendo bajar para bajar |

La fracción para bajar (la mitad del umbral de subida, `FALL_FRACTION`) y la de «pocas motos libres» (la mitad o menos, `FEW_FREE_FRACTION`) son fijas.

### Dónde se ve y qué queda

- **Portal, tablero de viajes:** arriba, una barra con el nivel y el porqué, por ejemplo «Demanda alta · 5 pedidos esperando, 1 moto libre · 7 entraron en 15 min con 3 motos», desde hace cuánto y, si viene cambiando, «Sube a alta en 2 min si sigue así». Si el tick no ha medido en el último minuto, lo dice («sin medir: revisa el worker»). Lleva a `/demanda`.
- **Portal, `/demanda`:** el nivel y el modo del algoritmo, los cuatro números, qué pide la medición de ahora, los umbrales (con lo que significan con las motos de ahora) y el registro de cambios: hora, si subió o bajó, con qué números y cuánto duró el nivel anterior.
- **Base:** `demand_state` (una fila: el nivel, desde cuándo, la cuenta en curso y la última medición) y `demand_changes` (cada cambio, con sus números y los umbrales de ese momento, para calibrar con datos reales). Cada evaluación del engine guarda `mode` y `demand` en `engine_evaluations`.
- **Para el resto del sistema:** `getDemandLevel()` (alta o baja) y `getDemand()` (con su porqué), en `@dispatch/shared/db`. Los usarán los regresos al restaurante y el reclamo de un restaurante.

Calibrar con lo que pasó:

```sql
select at at time zone 'America/Bogota' as hora, previous || ' → ' || level as cambio,
       metrics->>'waiting' as esperando, metrics->>'free' as libres,
       metrics->>'arrivals' as entraron, metrics->>'counted' as motos
from demand_changes order by at desc limit 50;

-- Con qué modo salieron las evaluaciones de hoy
select mode, demand->>'level' as demanda, count(*)
from engine_evaluations where updated_at > now() - interval '1 day' group by 1, 2;
```

## Cómo se prueba

Tres capas, de la más barata a la más real:

1. **Casos con `assert` en CI.** Cada caso es un JSON en `casos/` con motos, pedidos y, opcionalmente, qué moto debería ganar. Corren con Haversine, sin red ni Google, en cada PR. Si un cambio de pesos rompe un caso, el PR falla. Agregar un escenario (hora pico, valle, moto sin señal, multipedido, equidad) es agregar un archivo, sin código.
2. **Simulador contra el engine.** El simulador deja de importar `algoritmo.py` y llama a `POST /evaluar`, igual que producción: lo que se ve ahí es el mismo código del sistema. Puede usar Google para calibrar con tiempos reales.
3. **Staging con el simulador, luego replay.** El engine asigna sobre pedidos de prueba y se compara con lo que corrige el despachador a mano. Después, replay con historial real del cliente y piloto.

## Ubicación en el repo

```
apps/engine/
  algoritmo.py     # el actual, casi sin cambios
  api.py           # /evaluar y /health
  casos/           # los JSON de prueba
  tests/           # asserts sobre los casos
  Dockerfile
simulador/         # interfaz web; apunta al engine
```

Mismo repo para tener un solo CI, un solo despliegue por commit y el contrato versionado junto a quien lo consume. En despliegue es una imagen más (`dispatch-engine:<hash>`) y un servicio en `compose.yml` **sin puerto público**: solo el bot lo alcanza por la red interna. Repo aparte solo si el ciclo de cambios fuera muy distinto.

## Orden de implementación

1. ~~Escribir y acordar el contrato JSON.~~ Hecho (ver «Contrato»).
2. ~~`engine` con Haversine y los casos como tests en CI (sin Google).~~ Hecho: `apps/engine`, imagen `dispatch-engine` y job en `ci.yml`.
3. ~~El bot llama al engine y guarda el ranking.~~ Hecho (ver «Cómo corre»). Decide de verdad cuando haya GPS.
4. ~~Km por calle con OSRM propio, con respaldo a Haversine.~~ Hecho (`apps/engine/calles.py`, interruptor `settings.routing_config.porCalle`).
5. Google Maps para las 3 mejores, con respaldo a OSRM ([PLAN](PLAN.md) D-3).
6. ~~GPS: identificadores aleatorios por moto; el receptor descarta los no registrados.~~ Hecho (`/api/gps`). Falta instalarlo en los celulares ([PLAN](PLAN.md) D-1).
7. ~~Modo `auto`.~~ Hecho (`apps/bot/src/dispatch/engine.ts`). Probado en staging con el simulador; falta probarlo en la calle.
8. Comparar con la realidad y pasar a `auto` cuando los números convenzan ([PLAN](PLAN.md) D-4).

## Pendientes por decidir

- Si el simulador sigue con OSRM o pasa a Google para calibrar.
- Si una oferta que vence sin respuesta cuenta en la equidad (`especificaciones.md`, 4.B, dice que sí). Se decide con el flujo de ofertas, que el bot todavía no tiene: hoy asigna directo.
- Los pendientes con el cliente de la sección 7 de `especificaciones.md` (base de efectivo, zonas por domiciliario, reasignaciones).

Resuelto: los rechazos justificados no cuentan en la equidad (`p_r = 0`), como dice `especificaciones.md`.

Resuelto: la cola round-robin en TypeScript se eliminó; el engine es el único asignador automático y la central asigna a mano lo que él no pueda.
