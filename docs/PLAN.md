# Plan de trabajo

Qué falta para llevar el sistema a producción con el cliente, dividido en objetivos y tareas. Cada tarea dice **qué** se busca y **cómo se sabe que quedó bien**; el cómo construirla lo decide quien la tome.

Estado al 8 de noviembre de 2026. Reemplaza a `PORTAL-PENDIENTES.md`, `PROPUESTAS_EQUIPO.md` y `SIMULACION.md`.

## Dónde estamos

Staging (`dev`, commit `1734609`) tiene el sistema completo funcionando con WhatsApp de prueba:

- **Bot:** reconoce al restaurante, cotiza por distancia, pide los datos con un formato, confirma con botón, crea un viaje por entrega, responde consultas y cambios. Un turno de mensajes seguidos recibe una sola respuesta ([BOT.md](BOT.md)).
- **Despacho:** el engine asigna en modo `auto` ([ALGORITMO.md](ALGORITMO.md)). Las motos son simuladas: en staging no hay flota real con GPS (ver «Simulador» en [OPERACION.md](OPERACION.md)).
- **Domiciliario:** mensajes guiados, botones, recordatorios, portería, cliente que no contesta ([FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md)).
- **Portal:** viajes con estados, flota, conversaciones, tarifas por km, finanzas por semana (lunes a domingo, con pestañas por día y reporte en PDF), restaurantes, zonas de servicio, pausa general, mapa del simulador.

Lo que falta, en grande: un servidor de producción con backups y alertas, que el bot resuelva los casos que hoy terminan en la central, GPS real en las motos y que la central se entere de lo urgente sin estar mirando la pantalla.

## Cómo se trabaja

- **Una tarea, una rama, un PR.** La rama sale de `dev` actualizado (`git switch dev && git pull`) y se nombra por tipo: `feat/…`, `fix/…`, `docs/…`, `chore/…`. El PR va a `dev`, nunca a `main`.
- **Antes de abrir el PR:** `npm run lint`, `npm run typecheck`, `npm test` y `npm run build` en verde. Si cambia el esquema, la migración va en el mismo PR (ver `CLAUDE.md`).
- **El PR dice qué tarea cierra** (por su código, por ejemplo «B-1»), cómo se probó y cómo cumple el criterio de éxito. Lo revisa otra persona del equipo antes del merge.
- **La documentación se actualiza en el mismo PR**: el documento del tema y la tarea en este archivo (marcada como hecha, con el número del PR).
- **Después del merge**, se despliega en staging por hash y se comprueba ahí ([OPERACION.md](OPERACION.md), «Desplegar a staging»). Una tarea está terminada cuando su criterio de éxito se cumple **en staging**, no solo en local.
- **Si hace falta una decisión** que no está escrita aquí, se pregunta antes de construir. Lo que ya se decidió y no se debe reabrir está marcado como «Decidido».
- Reglas que no cambian: los secretos solo viven en `/opt/dispatch/.env`; el repositorio es público, así que nada de números de teléfono, nombres, direcciones ni coordenadas reales en el código, los commits, las pruebas o los documentos (ni copiando un caso de staging); commits y PR en español, en el estilo del historial.

Tamaño aproximado: **S** hasta un día, **M** de dos a cuatro días, **L** una semana o más.

## Objetivos

| | Objetivo | Se cumple cuando |
|---|---|---|
| **I** | Producción lista y segura | El cliente usa un servidor de producción con datos reales, hay backup diario restaurable y el equipo se entera si algo se cae |
| **B** | El bot resuelve los pedidos sin la central | Un restaurante pide, corrige, cancela y consulta sin que la central tenga que arreglar el pedido a mano, salvo los casos que por regla le tocan a ella |
| **D** | El algoritmo asigna en la calle | Con motos reales y GPS, el engine asigna en `auto` y la central solo interviene en las excepciones |
| **C** | La central atiende lo urgente desde el portal | William se entera de cada novedad en su celular y la resuelve desde el portal, con la liquidación correcta |

Orden sugerido (cada ola puede repartirse entre varias personas):

1. **Primera ola:** I-1, I-2, I-4, B-1, B-2, C-4.
2. **Segunda ola:** I-3, I-7, B-3, C-1, D-1, D-2.
3. **Tercera ola:** I-5, B-4, B-5, C-2, C-3, D-3, D-4, D-5. I-6 queda aplazada.

---

## I. Producción lista y segura

### I-1 · Backups de la base, restauración probada · Infra · M

**Objetivo:** que un daño del servidor no borre los pedidos, los chats ni la configuración. Hoy no hay ningún backup.

**Éxito:**
- Copia diaria de la base guardada **fuera** del servidor, con retención definida (por ejemplo, 14 días).
- Una restauración real hecha en una base vacía, con el tiempo que tomó anotado en `OPERACION.md`.
- Si la copia de un día falla, alguien del equipo se entera (puede usar el aviso de I-2).

**Dónde mirar:** `deploy/`, `docs/INFRAESTRUCTURA.md` («Backups»). Hetzner ofrece backups del servidor, pero no reemplazan un volcado de la base.

### I-2 · Aviso si el sistema se cae · Infra · S

**Objetivo:** enterarse de una caída antes que el cliente.

**Éxito:**
- Si `https://bot…/api/health` deja de responder `ok` o un contenedor queda sin salud por más de unos minutos, le llega un aviso al equipo.
- Probado en staging apagando el bot a propósito: llega el aviso y, al volver, el aviso de recuperación.

**Dónde mirar:** `apps/bot/src/app/api/health/route.ts`, healthchecks de `deploy/compose.yml`.

**Estado: hecha (#51, PR #55).** `/api/health` dice la verdad (base, worker, engine en modo `auto`) y solo responde `ok` o no; Docker usa `/api/live`. HetrixTools vigila el bot y el portal en staging y avisa al grupo de Telegram de la empresa. Probado en staging el 17 de noviembre: bot apagado, worker detenido, base detenida y engine apagado avisaron caída y recuperación; un despliegue no avisó ([OPERACION.md](OPERACION.md), «Avisos»). En producción se repiten los dos monitores (I-5).

### I-3 · Despliegue automático a staging · Infra · M

**Objetivo:** que un merge a `dev` llegue a staging sin que nadie entre al servidor.

**Éxito:**
- Al terminar `images.yml` en `dev`, staging queda corriendo ese hash (`/opt/dispatch/.tag`).
- Si el despliegue falla, staging sigue en la versión anterior y el fallo se ve en Actions.
- La llave usada es la de despliegue restringida (solo puede correr `deploy.sh`), guardada como secreto de GitHub.

**Hecho en el código (#81), falta activarlo:** `deploy-staging.yml` (llamado por `images.yml` en `dev` y también manual con un hash), con concurrencia, comprobación de `/api/health` y la huella del servidor fijada. **Para activarlo:** cargar `STAGING_SSH_KEY` y `STAGING_SSH_KNOWN_HOSTS` (OPERACION.md, «Desplegar a staging») y haber cerrado I-4 (#77), para no desplegar sin CI en los PR. Se da por terminada al ver un merge real a `dev` quedar en `/opt/dispatch/.tag`.

**Dónde mirar:** `.github/workflows/images.yml`, `.github/workflows/deploy-staging.yml`, `deploy/deploy.sh`, `docs/INFRAESTRUCTURA.md` («CI/CD»).

### I-4 · CI en cada PR a `dev`, con las pruebas · Infra · S

**Objetivo:** que nada roto llegue a `dev`. CI corre en todo PR a `dev` y a `main`, con `npm test` (incluye `apps/portal`), y `dev` exige que pasen `checks`, `engine` y `migrations` para mezclar.

**Éxito:**
- ~~Todo PR a `dev` (y a `main`) corre lint, tipos, build, migraciones y `npm test`.~~ Hecho.
- Una prueba rota a propósito en un PR de ensayo bloquea el merge (protección de rama en `dev`, activa desde el 17 de noviembre de 2026; no obliga a los administradores ni exige revisiones).

**Dónde mirar:** `.github/workflows/ci.yml`, script `test` del `package.json` raíz.

### I-5 · Servidor de producción · Infra · L · depende de I-1, I-2

**Objetivo:** un entorno aparte para el cliente, sin nada compartido con staging.

**Éxito:**
- `infra/prod` creado con su propio estado de OpenTofu, dominio `dispatch.clapi.solutions`, `.env` y base propios.
- Se despliega con un botón (`workflow_dispatch`) **el mismo hash** que ya se probó en staging, sin reconstruir imágenes.
- Backups (I-1) y avisos (I-2) funcionando ahí desde el primer día.
- `SIMULATOR_ENABLED` y `AUTH_DISABLED` vacíos, y así lo comprueba el despliegue.
- Las zonas de servicio de staging pasadas a producción: **Descargar copia** en el mapa y `npm run zonas:importar` contra la base nueva ([DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Las zonas de la central no se pierden»).

**Dónde mirar:** `infra/staging`, `infra/modules/server`, `docs/INFRAESTRUCTURA.md` («Entornos»), `docs/OPERACION.md` («Infraestructura»).

### I-6 · Repositorio privado · Infra · M · aplazada

**Decidido (8 de noviembre de 2026):** el repositorio sigue público por ahora. En privado, GitHub cobra Actions pasados 2.000 minutos al mes y la protección de ramas pide un plan pago; hoy no vale la pena. Se revisó que lo publicado no tenga claves (no hay) y se cambiaron por inventados los datos personales que había en pruebas y ejemplos.

**Mientras sea público:** nada de números de teléfono, nombres de clientes, direcciones ni coordenadas reales en el código, las pruebas, los commits ni los documentos. Los casos reales se copian cambiando esos datos. Los secretos siguen solo en `/opt/dispatch/.env`, y `AUTH_DISABLED` nunca se activa en un servidor con datos reales.

**Si se retoma:** `deploy.sh` baja `compose.yml` y el `Caddyfile` de GitHub sin credenciales, así que primero hay que darle una deploy key de solo lectura en cada servidor y comprobar un despliegue, y solo entonces pasar a privado; al revés, los despliegues fallan. Hay una versión lista en el PR #27, cerrado sin merge. Las imágenes de GHCR son públicas y no se pueden volver privadas: habría que publicarlas con otros nombres.

### I-7 · Recuperarse de una caída · Bot · M

**Objetivo:** que, al volver de una caída, el bot no responda mensajes viejos como si fueran nuevos ni cree pedidos duplicados.

**Éxito:**
- Confirmado y anotado por cuánto tiempo reintenta Meta los mensajes que no recibimos.
- Probado en staging: con el bot apagado 30 minutos, al volver los mensajes viejos se tratan de forma razonable (por ejemplo, la central los ve y el bot no cotiza algo de hace media hora) y no se crean pedidos dos veces.
- Un plan de contingencia escrito para la central: qué hace si el sistema cae en hora pico.

**Dónde mirar:** `apps/bot/src/app/api/webhook/whatsapp`, tabla `processed_messages`, `apps/bot/src/bot/intake.ts`.

---

## B. El bot resuelve los pedidos sin la central

### B-1 · Cancelar y vencer un pedido a medio armar · Bot · M

**Objetivo:** que un pedido que el restaurante no terminó no se mezcle con el siguiente. Pasó en staging el 8 de noviembre: un borrador de la madrugada se sumó a un pedido nuevo de la tarde y lo cotizó como tres domicilios.

**Éxito:**
- «Cancela ese pedido», «olvídalo», «ya no» borran el pedido a medio armar y el bot lo confirma en una línea.
- Un borrador sin mensajes durante un tiempo (proponer cuánto) no se mezcla con un pedido nuevo: el siguiente mensaje empieza de cero.
- Pruebas unitarias de los dos casos, y el caso del 8 de noviembre repetido con `npm run bot:chat`.

**Dónde mirar:** `apps/bot/src/bot/order.ts` (`handleRestaurant`), `conversations.draft`, el prompt de `packages/shared/src/domain/extraction.ts`.

**Hecho:** desistir con «ya no», «olvídalo», «cancélalo» borra el borrador y lo confirma (`looksLikeDropDraft`), y un borrador de más de una hora sin mensajes ya no se mezcla con el siguiente pedido (`isStaleDraft`).

### B-2 · Quitar o cancelar un pedido ya creado · Bot · S

**Objetivo:** que «quita el de la 42» o «cancela el B-12» después de confirmar no se confunda con un pedido nuevo. Hoy responde «Envíame la dirección de entrega».

**Éxito:**
- El bot reconoce que se refiere a un pedido creado (por cita, código o porque es el único abierto) y lo pasa a la central con el pedido identificado en el motivo.
- No crea ni cotiza nada nuevo, y la central lo ve en Conversaciones con el código del pedido.

**Decidido:** cancelar un pedido creado lo hace la central, no el bot (puede haber una moto en camino).

**Dónde mirar:** `apps/bot/src/bot/order.ts` (cambios a un pedido creado), `quitar` en `extraction.ts`.

### B-3 · Recogida de un restaurante nuevo verificada por la central · Bot + Portal · L

**Objetivo:** que ningún pedido de un restaurante nuevo salga con un punto de recogida que nadie revisó.

**Decidido:** la recogida de un restaurante nuevo se verifica a mano, desde la central. No se usa Google Places.

**Primero:** proponer el flujo y acordarlo antes de construir. Opciones que se hablaron: la central toma el chat y registra el restaurante en el portal; la central lo registra y el bot retoma solo; o el bot cotiza con Google y la central confirma la recogida antes de pedir la moto.

**Éxito:**
- Un restaurante nuevo nunca recibe moto con una recogida sin verificar.
- La central lo registra desde el portal, sin la terminal.
- Un restaurante guardado sin coordenadas deja de usar su nombre como dirección de recogida y de terminar en la central por error (fallo conocido).
- Medido en el servidor si Google ubica mejor la recogida con el nombre del restaurante delante de la dirección, o sin él, y anotado en `DIRECCIONES-Y-ZONAS.md`. La llave de Google solo funciona desde la IP del servidor.

**Dónde mirar:** `apps/bot/src/bot/order.ts` (recogida), `packages/shared/src/domain/restaurant-identity.ts`, `apps/bot/src/services/google/geocode.ts`, la página Restaurantes del portal.

### B-4 · Zonas de servicio · Bot + Portal · M

**Objetivo:** que el bot respete las zonas de servicio que la central marca en el mapa (solo donde sí hay domicilio). Reemplaza a las zonas sin cobertura y al precio mínimo por zona, que se quitaron (#30 y #31 quedan sin efecto).

**Parte 1, el portal (hecha):** un solo apartado **Zonas** con las zonas de servicio; se crean desde un barrio o a mano, se editan, se renombran y se borran; meter una esquina en cualquier tramo del borde, quitarla y deshacer, con mouse y en el celular; zoom hasta la cuadra y sin límite para moverse; 21 barrios urbanos más (Cachipay, Bochalema, Pacífico y el resto del suelo de expansión del sur). El precio queda solo por km. Detalle en [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Zonas de servicio».

**Parte 2, el bot (hecha, falta probarla en staging):** dentro → normal; a 100 m o menos del borde → la central decide en el portal con «Sí, se hace» o «No se hace»; más lejos → «Qué pena, pero hasta … no manejamos domicilio» y no se crea el pedido; sin zonas → como antes. Con pruebas de dentro, cerca, lejos y sin zonas.

**Falta, en staging:**
- Con zonas cargadas, por el chat de prueba: una entrega adentro → pedido normal; cerca del borde → pasa a la central; lejos → el bot dice que no hay servicio y no se crea el pedido.
- Sin zonas cargadas → todo funciona como hoy.
- Después de desplegar la Parte 2, las zonas que marcó la central siguen iguales.

**Dónde mirar:** [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md) («Zonas de servicio en el bot»), `packages/shared/src/domain/service-zones.ts` (`serviceVerdictAt`), `apps/bot/src/bot/coverage.ts`, `order.ts` y `advisor.ts`, `apps/portal/src/components/AdvisorQueryPanel.tsx`.

### B-5 · Pedir torre y apartamento cuando hace falta · Bot · M

**Hecho en parte (28/11):** se piden también por el punto: zona «solo unidades» y pedidos anteriores a 30 m con torre, apto o portería. Falta la medición.

**Objetivo:** que el motorizado no llegue a un conjunto sin saber a quién buscar, sin pedirle la puerta a una casa.

**Éxito:**
- Primero, medido con los viajes guardados: cuántas entregas en conjuntos salieron sin torre ni apto.
- Una regla nueva que baje ese número, con pruebas. Ideas en [BOT.md](BOT.md), «Para después».
- Una dirección que ya tuvo pedidos con torre y apto la pide siempre.

**Dónde mirar:** `missingFields` y `looksLikeMultiUnit` en `apps/bot/src/bot/order.ts`.

---

## D. El algoritmo asigna en la calle

### D-1 · GPS real con los primeros domiciliarios · Despacho · M

**Objetivo:** que el engine tenga posiciones reales. Sin GPS, en producción toda moto cuenta «sin señal» y el engine no elige a nadie.

**Éxito:**
- Dos o tres domiciliarios con Traccar Client reportando durante un turno completo.
- Medido: porcentaje del turno con señal, y el error de las llegadas en conjuntos y zonas densas. Con eso se ajustan `gpsArrivalMeters` y `gpsDwellSeconds`.
- Autorización por escrito de cada domiciliario y tiempo de retención de las posiciones definido (Ley 1581 de 2012).

**Dónde mirar:** [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md) («Fase 5»), `apps/bot/src/bot/gps.ts`, `/api/gps`.

### D-2 · Cuota justa y tiempo sin pedido · Despacho · M

**Objetivo:** que la equidad del engine use la cuota 1/N del turno y la hora real desde la que cada moto está disponible, como dice la especificación. Hoy usa el promedio de entregas del grupo.

**Éxito:**
- `engine-request.ts` envía la `cuota` y `disponible_desde_ts` reales de cada moto.
- Un caso nuevo en `apps/engine/casos/` donde la diferencia cambia la ganadora, y CI en verde.
- [ALGORITMO.md](ALGORITMO.md) actualizado: el punto 5 de «Lo que el bot tiene que aportar» marcado como hecho.

**Dónde mirar:** `apps/bot/src/dispatch/engine-request.ts`, [ALGORITMO.md](ALGORITMO.md) («Contrato»).

### D-3 · Tiempos de Google para las finalistas · Despacho · M

**Objetivo:** que el engine decida entre las tres mejores motos con tiempos reales de calle, no con línea recta.

**Éxito:**
- Verificado y anotado: si Google tiene modo moto en Colombia, el costo con el volumen real y lo que permiten sus términos sobre guardar resultados. (Para el precio ya se usa Google Routes en el nivel Essentials, `DRIVE` y sin tráfico, #74; `TWO_WHEELER` queda descartado por costo. Los términos prohíben cachear distancias.)
- Si conviene: una sola consulta por pedido para las finalistas, respaldo a los km por calle de OSRM (D-5) si Google falla o pasa del tope diario, y el costo por pedido medido en staging.

**Dónde mirar:** [ALGORITMO.md](ALGORITMO.md) («Cómo calcula los tiempos»), `apps/engine/`.

### D-5 · Precio y tiempos con la distancia real por calle (#50) · Bot + Despacho · M

**Objetivo:** que el bot cobre y el engine asigne con los km reales por calle, no con la línea recta × 1,3, que en el 54 % de los trayectos se queda corta por más de 0,5 km ([DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Distancia por calle»).

**Hecho, falta probarlo en staging:** OSRM propio con el mapa de Cali (imagen `dispatch-osrm`, en el mismo servidor); el bot cotiza con sus km y los guarda con el viaje; el portal los muestra en la tarjeta y en la consulta de cobertura; el engine mide los minutos con la misma fuente (`tiempos: "osrm"`); si OSRM no responde, línea recta × 1,3 sin frenar nada y con la caída registrada. Interruptor `settings.routing_config.porCalle`, apagado. Pruebas del respaldo y del interruptor en `road-distance.test.ts`, `quote.test.ts`, `engine-request.test.ts` y `apps/engine/tests/test_calles.py`.

**Falta, en staging** ([OPERACION.md](OPERACION.md), «Mapa de calles (OSRM)»):
- Con el interruptor apagado, cotizaciones y decisiones del engine iguales a las de antes.
- `compare-distances.sh`: cuánto cambia frente a la distancia de hoy y cuánto tarda cada ruta; los números van al PR.
- Encendido: 5 trayectos de prueba con 10 % o menos de diferencia con Google Maps.
- `docker stop dispatch-osrm-1`: el bot sigue cotizando y el engine asignando, y la caída queda en los registros.
- `docker stats`: consumo real de `dispatch-osrm-1`.

**Para encenderlo en producción:** la tabla de precios nueva del cliente (tabla por km con km adicional, más el ajuste de cada zona; [DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «Precio del domicilio»), cargada en Tarifas al mismo tiempo (ver «Decisiones y pendientes del dueño»).

**Dónde mirar:** `packages/shared/src/domain/road-distance.ts`, `packages/shared/src/db/quote.ts`, `apps/engine/calles.py`, `apps/osrm/Dockerfile`.

### D-4 · Comparar el engine con la central · Despacho · M · depende de D-1

**Objetivo:** tener números para dar por bueno al engine como único asignador automático.

**Éxito:**
- Con motos reales, unos días en `auto`: una consulta o vista en el portal que muestre, por pedido, a quién asignó el engine y cuántas veces la central lo corrigió a mano.
- Un criterio acordado con el cliente para dar el engine por bueno (por ejemplo, tiempo de llegada a la recogida igual o mejor).

**Dónde mirar:** [ALGORITMO.md](ALGORITMO.md) («Cómo corre»), tabla `engine_evaluations`.

---

## C. La central atiende lo urgente desde el portal

### C-1 · Alertas al celular de la central · Portal · L

**Objetivo:** que a William le suene el celular con cada alerta del portal aunque no lo tenga abierto.

**Estado:** construido; falta comprobarlo en staging con celulares reales.

**Éxito:**
- El portal se instala como app (ícono de Clapi, pantalla completa) y recibe notificaciones push (Android con Chrome; iPhone con iOS 16.4 o más, instalado en la pantalla de inicio).
- Suenan solo los bloqueos reales y las emergencias, en dos niveles (ver [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Alertas al celular»): 🟠 naranja (chat de restaurante, cliente que no contesta, reclamos y datáfonos) y 🔴 rojo (chat de motorizado, emergencia en Flota, moto que no recoge, entrega o devolución estancada). La operación normal (moto asignada, pedido sin moto, «Voy en camino», salida de la entrega) no avisa al celular. Al tocar la notificación abre ese chat o ese pedido.
- El portal muestra si las notificaciones están activas o bloqueadas en ese celular.
- En el celular instalado la sesión dura 30 días y se puede cerrar a distancia.
- Probado en un Android real con el celular bloqueado y el portal cerrado; en un iPhone, cuando haya uno.

**Dónde mirar:** [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md) («Alertas al celular»), `packages/shared/src/db/push.ts`, `apps/portal/public/sw.js`, `apps/portal/src/app/(dashboard)/alertas`.

### C-2 · Cancelar con cobro y registro de acciones · Portal · L

**Objetivo:** que la central pueda cancelar un pedido decidiendo qué se cobra y qué se paga, y que toda acción manual quede registrada.

**Éxito:**
- «Cancelar» en un pedido pide el motivo, si se le cobra el domicilio al restaurante y si se le paga al motorizado (sí, no u otro valor).
- Finanzas cuenta los cancelados con el valor elegido, y también los pedidos devueltos por cliente que no contesta.
- Cada acción manual (asignar, pasar a otra moto, cancelar, marcar entrega) guarda quién, cuándo y por qué.
- Al motorizado que llevaba el pedido le llega el aviso.

**Dónde mirar:** [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md) («Las acciones», «Fases»), `apps/portal/src/db/queries/settlement.ts`, `packages/shared/src/db/trip-lifecycle.ts`.

**Hecho, cancelar:** «Cancelar» en el detalle de cada viaje abierto, con el motivo, el cobro y el aviso al restaurante; a la moto se le avisa siempre. **Decidido** con el cliente: un solo valor, el domicilio, que se cobra si la moto ya salió del restaurante y no si se cancela antes (la central lo puede cambiar); cuenta en Finanzas como un viaje de esa moto, igual que un pedido devuelto porque el cliente no contestó. **Falta:** el registro de quién hizo cada acción manual.

### C-3 · Ver las imágenes que llegan a los chats · Portal + Bot · M

**Objetivo:** que la central vea las fotos y documentos que mandan restaurantes y motorizados. Hoy solo queda el texto `[Imagen]`.

**Éxito:**
- Las imágenes y los PDF que llegan se ven en el chat del portal y se abren con zoom propio (el portal bloquea el zoom de la página).
- Decidido y anotado dónde se guardan y por cuánto tiempo (depende de la coexistencia con WhatsApp Business; ver «Decisiones del dueño»).

**Hecho (#102), solo imágenes:** se guardan en el disco del VPS (volumen `media`), fuera de PostgreSQL, achicadas a 1.200 px en WebP; se limpian a los 30 días y por tope de 3 GB / 75 % de disco; el chat muestra la miniatura, la abre en un visor con zoom propio y, si ya se borró, un aviso de «imagen expirada». Cómo se opera: [OPERACION.md](OPERACION.md), «Fotos de los chats»; por qué se eligió el disco y no un almacenamiento externo: [CAPACIDAD-CONVERSACIONES.md](CAPACIDAD-CONVERSACIONES.md), sección 3. **Falta:** los PDF y otros documentos (hoy solo imágenes). Si la coexistencia con WhatsApp Business cambia de dónde llegan los archivos, revisar este diseño.

**Fases siguientes, aparte:** enviar imágenes y PDF desde el portal; audios y video solo si hacen falta.

**Dónde mirar:** `apps/bot/src/bot/intake.ts` (`asText`), `apps/bot/src/services/whatsapp/`, la vista de Conversaciones.

### C-4 · Detalles del portal · Portal · S

Buena tarea para empezar a conocer el portal.

**Éxito:**
- Las fotos de restaurantes y domiciliarios salen también en la lista de chats, el encabezado del chat y las tarjetas de Viajes.
- El porcentaje de la agencia (hoy fijo en `AGENCY_RATE`, 10 %) se cambia desde el portal y se guarda en `settings`.
- Finanzas puede mostrar cuántos servicios hubo por método de pago.
- El botón «Ver más» de Flota con el mismo estilo del resto.

**Dónde mirar:** `apps/portal/src/components/`, `apps/portal/src/db/queries/settlement.ts`.

---

## Ideas sin tarea todavía

Se anotaron, pero falta definirlas antes de volverlas tarea:

- **Conversaciones del portal:** más fluidez y comodidad al escribir, y quitar lo que sobra.
- **«Pedir ubicación» en Flota:** un botón que le escribe al motorizado sin señal. Fuera de la ventana de 24 h necesita una plantilla aprobada por Meta.
- **Buscar o filtrar por restaurante** en Viajes, cuando haya muchos pedidos a la vez.
- **Sin confirmación para restaurantes de confianza** y **registro de restaurantes nuevos con botones** ([BOT.md](BOT.md), «Para después»).
- **Enviar imágenes y PDF desde el portal**, después de C-3.

---

## Decisiones y pendientes del dueño

No son tareas de desarrollo, pero varias tareas dependen de ellas.

**Con el cliente (William):**
- Las preguntas de [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Preguntas para Williams»: cuántos pedidos lleva una moto en valle, tiempos de alertas y recordatorios, cobro de un pedido devuelto.
- El criterio para pasar a `auto` en producción (D-4).
- La tabla de precios para km por calle (D-5): sin ella no se enciende `routing_config.porCalle`, porque con la de hoy todos los precios subirían.

**Con Meta:**
- Método de pago en la cuenta (sin él, Meta no entrega mensajes de servicio desde el 1 de octubre de 2026) y la tarifa de Colombia en la tabla oficial.
- Token permanente de WhatsApp (usuario del sistema) para producción; el de pruebas dura unas 24 h.
- Coexistencia con WhatsApp Business: si está disponible en Colombia, si nos registramos como proveedor y si el número actual puede conectarse. De eso depende dónde se guardan las imágenes (C-3) y si el bot debe procesar `smb_message_echoes`.
- Probar en un celular real si «Recogí» sigue activo después de tocar «Voy en camino», y si la lista de entrega es cómoda desde la moto.

**Staging:**
- La tarifa «hasta 10 km» está en $5.000, menos que la de 4 km ($8.000); parece un error de digitación. Se corrige en Tarifas.
- El simulador está encendido y el engine en `auto`. Al terminar las pruebas: `SIMULATOR_ENABLED` vacío, redesplegar y decidir el modo.
- Revisar si algún domiciliario de Flota en staging es una persona real.
- Cambiar o borrar el usuario de pruebas con contraseña débil antes de usar datos reales.
- La rama `feat/simulador-staging` ya está toda en `dev`: se puede borrar.

**Del equipo:**
- Si las tareas pasan a GitHub Issues (un issue por tarea de este archivo, con el mismo código). Mientras el repositorio sea público, los issues también lo son.
