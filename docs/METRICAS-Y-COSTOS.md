# Métricas y costos

Cuánto cuesta cada servicio, cuántos hay y dónde se le complica al bot (#154). El reporte está en el portal, en **Costos** (`/costos`). Solo muestra conteos y costos, nunca el contenido de los mensajes. Staging y producción miden igual, cada uno en su base.

**Quién lo ve:** solo los usuarios de `PORTAL_ADMIN_EMAILS`. Con la variable vacía **no lo ve nadie** (a diferencia de «Salud del sistema»). Con el login apagado (`AUTH_DISABLED=1`, que no funciona en producción) lo ve cualquiera.

## Antes del mes de prueba

1. Poner `PORTAL_ADMIN_EMAILS` en el servidor.
2. Desplegar. La migración `0035` crea las tablas, y se mide desde ese momento.
3. Hacer un pedido de prueba, para que aparezcan el modelo de OpenAI y las categorías de Meta en «Precios».
4. Llenar **todos** los precios. Mientras falte alguno, el reporte avisa cuántas cosas no están en el costo.
5. Al día siguiente, comparar (abajo, «Comprobar los números»).

## Qué es un servicio

Un servicio es un viaje con código, domicilio o encargo.

- **Empieza** con el primer mensaje del restaurante que dio origen al pedido. Si primero cotizó y luego pidió lo mismo, la cotización cuenta. Si cotizó otra dirección, esa primera cotización no.
- **Termina** al entregarse, cancelarse o cerrarse sin entregar. Queda cómo terminó y quién lo canceló (`trips.cancelled_by`): el restaurante (también si lo hizo la central con el motivo «Lo pidió el restaurante») o la central.
- **Posventa:** lo que llega cuando ya había terminado y habla de ese pedido. Va en el mismo servicio, aparte. Los avisos de cierre («entregado», «cancelado») son del servicio.
- **Gasto sin servicio:** todo lo demás. Saludos, cotizaciones que no se pidieron, preguntas generales, turnos del domiciliario, «Probar» de Zonas. Un pedido a medio armar también está aquí hasta que se confirma.

### Cómo se sabe de quién es cada cosa

Cada mensaje, llamada y señal es una fila de `usage_events`. Lo que pasa mientras el bot atiende un turno se junta (`meterTurn`) y al final se decide de quién es (`attributeTurn`, en `domain/metering.ts`), en este orden:

1. Si el turno **creó viajes**, es de ellos, con todo lo anterior de ese pedido.
2. Un **«gracias» suelto** no es de nadie.
3. Si **movió el pedido que se arma**, es de ese pedido. El borrador lleva una clave (`claveMedicion`) y sus eventos esperan con ella (`order_key`) hasta que se confirma. Sin confirmar, se quedan como gasto sin servicio.
4. Si **habló de viajes que ya existen**, es de ellos.
5. Si solo había un pedido a medio armar, es de ese pedido.

Un mensaje que ya dice su viaje (`tripId`: la ficha, los avisos) va directo a él.

**Cuando nadie interpreta el mensaje** (escribe la central, o ella tiene el chat) se deduce: el pedido que cita, los códigos que nombra, el encargo o el pedido que se está armando, los códigos del motivo del chat, el único abierto (de las últimas 12 horas) o, sin abiertos, el único que terminó en las últimas 3 horas. **Con varios posibles no se adivina:** es gasto sin servicio. Un reclamo que el bot pasa a la central usa la misma regla.

**Encargos:** lo que se habla desde que el restaurante lo pide espera con su propia clave y pasa al viaje cuando la central lo crea. Si elige «No crear», queda como gasto sin servicio.

### El reparto

Lo que es de varios servicios se divide en **partes iguales** (`usage_allocations.share`) y las partes suman 1. Por eso un servicio puede tener medio mensaje. Las sumas del reporte cuadran con el total.

## Qué se mide y de dónde sale

| Qué | De dónde sale |
|---|---|
| Mensajes enviados (bot, central) y recibidos | Cada mensaje guardado en el hilo, los mismos de Conversaciones. Los marcados con ⚠️ (no salieron o no llegaron) no cuentan como enviados |
| Cobrados y categoría | El acuse de Meta (`pricing`). Cuenta si `type` es `regular` (o `billable`, en versiones sin `type`) **y** hay acuse de entregado o leído: Meta cobra al entregar |
| «Sin informe de Meta» | Enviados de los que todavía no llega el cobro. Si no baja con las horas, revisar los webhooks |
| Tokens de OpenAI | El campo `usage` de cada respuesta, con los de caché aparte. Cada reintento es otra llamada |
| «Llamadas sin tokens» | Fallaron o se agotó el tiempo: OpenAI no dijo cuánto gastaron, y cuentan con costo 0 |
| Google: direcciones y rutas | Cada llamada. Se cobran las que Google respondió, también sin resultados. **Su costo es estimado:** Google no informa el cobro de cada llamada |
| Respaldos | Rutas medidas con OSRM o en línea recta porque Google falló, o porque falló hace menos de 30 s y no se le volvió a preguntar |
| Tiempos | Primer mensaje recibido del restaurante, creación del viaje y las horas de `assignments`. Si se reasigna, son las de la última moto |
| Precio cobrado y de dónde salió | El desglose del viaje: tabla, tabla más ajuste de zona, o regla. Sin desglose (encargos, precio de la central, viajes viejos) sale «Central o sin desglose» |

### Pasó por la central

Un servicio pasó por la central si es un encargo, si la central escribió sobre él o si tiene alguna de estas señales:

| Señal | Cuándo |
|---|---|
| Escalado | El bot pasó el chat a la central. Un encargo no cuenta como escalado |
| Consulta de dirección / de cobertura | El bot le preguntó a la central |
| Dirección aprobada sin punto | La central la dio por válida aunque el mapa no la ubicó |
| Intervención | Tocó «Intervenir», o escribió en un chat que tenía el bot |
| Asignación manual / Reasignación | Desde Viajes. Quitarle el pedido a una moto es reasignar |

### El bot se equivocó (o parece)

Son indicios para saber dónde mirar, no una prueba de error:

- **Repreguntó lo mismo:** el mensaje no aportó datos ni corrigió ninguno, y el bot vuelve a pedir lo mismo o pasa el chat a la central.
- **El restaurante corrigió un dato:** la dirección, la puerta, el teléfono, el nombre, el valor o el pago tenían un valor y llegó otro distinto, antes o después de confirmar. Completar un dato o escribirlo distinto no cuenta. No se puede saber si el bot leyó mal o si el restaurante cambió de idea.
- **La central cambió el precio:** en una consulta de cobertura puso uno distinto del calculado. **O la dirección:** la corrigió al responder una consulta.

## Los costos

El costo no se guarda: se calcula con cada evento y **el precio vigente cuando ocurrió** (`costed`, en `db/usage-report.ts`).

- **WhatsApp:** mensajes cobrados × precio de su categoría.
- **OpenAI:** tokens de entrada, en caché y de salida, cada uno a su precio y según el modelo: `OPENAI_CHAT_MODEL` (gpt-4o-mini) para el texto y `OPENAI_VISION_MODEL` (gpt-4.1-mini) para los mensajes con foto. El precio de cada modelo se carga en Costos (gpt-4.1-mini: 0,40 entrada, 0,10 en caché y 1,60 salida, USD por millón).
- **Google:** 0 hasta agotar el cupo gratis del mes; después, el precio por cada 1.000. Direcciones y rutas tienen cupos aparte.
- **Pesos:** USD × la tasa vigente en ese momento.

**Google, qué puede no cuadrar:** el mes se cuenta en hora de Cali y el de Google puede cortar a otra hora. Cada servidor solo ve sus llamadas: si staging y producción comparten la cuenta, el cupo también se comparte. El precio es uno solo, sin los descuentos por volumen de Google.

### Precios

Se cambian en **Costos → Precios**, sin desplegar. Los valores salen de la página de precios (o de la factura) de cada proveedor; el repositorio no trae ninguno.

| Clave | Qué es |
|---|---|
| `fx:usd_cop` | COP por 1 USD |
| `wa:<categoría>` | USD por mensaje cobrado: `service`, `utility`, `marketing` y las demás que reporte Meta |
| `openai:<modelo>:input`, `:cached`, `:output` | USD por 1.000.000 de tokens. Aparecen después de la primera llamada con ese modelo |
| `google:geocode`, `google:route` | USD por cada 1.000 llamadas |
| `google:geocode:free`, `google:route:free` | Llamadas gratis al mes. Si falta, se cuenta como 0 |

- Guardar agrega una versión que vale **desde ese momento**. Lo anterior no cambia.
- **El primer valor de cada clave también vale para lo anterior**, para no perder los días previos a ponerlo.
- **Una versión guardada no se puede corregir:** si quedó mal, guardar la correcta vale desde ahí en adelante. Por eso se pide confirmar y no se aceptan números que podrían ser de miles: `4000`, no `4.000`. Un decimal de tres cifras se escribe con un cero más: `1,2500`.

## El reporte

Se elige un rango de hasta un año, en días de Cali. «Este mes» y «Mes pasado» ya vienen listos.

- **El costo total** suma lo que ocurrió en esos días. **Los datos por servicio** son de los servicios confirmados en esos días, con todo lo suyo aunque haya pasado otro día. En los bordes del rango pueden diferir un poco.
- **«Costo por servicio»** no incluye el gasto sin servicio. **«Con el gasto sin servicio repartido»** divide el costo total de los días entre los servicios confirmados en ellos: **es el número para cotizar.** Los días anteriores a la medición no cuentan. El día en que empieza a medirse sí cuenta entero: para cotizar, empezar el rango al día siguiente.
- Los servicios sin medición no entran en los promedios, y el reporte dice cuántos son.
- **Descargas (CSV para Excel):** servicios, días, horas y restaurantes. Traen códigos y nombres de restaurantes, pero ningún dato del cliente final. No se suben al repositorio.
- **Cuánto tarda:** con 15.000 servicios y 600.000 eventos (un mes a 500 diarios) tardó 11 s en un computador de desarrollo. En el servidor puede tardar más: conviene pedir los rangos largos fuera de la hora pico.

### Comprobar los números

Con un día ya cerrado:

- **WhatsApp:** «Cobrados por Meta» contra WhatsApp Manager.
- **OpenAI:** los tokens contra su panel de uso. OpenAI muestra la entrada **con** la caché incluida: se compara con «entrada» + «en caché». Si otro servidor usa la misma llave, su consumo también aparece allá.
- La diferencia debe ser de 5 % o menos. Revisar la zona horaria de cada panel: un día que corta a otra hora no es el mismo día.

## Si la medición falla

Medir nunca frena un pedido. Cada operación de medición atrapa sus errores y el pedido la espera 1 segundo a lo sumo; un mismo turno puede tener varias. La falla queda en el registro del contenedor como `[metricas] …`, sin datos del pedido:

```bash
docker logs dispatch-bot-1 --since 24h 2>&1 | grep '\[metricas\]'
```

Lo que no se anotó no se recupera. Los acuses de Meta se anotan aunque falte el registro del envío: ese mensaje queda como gasto sin servicio.

## Cuánto se guarda

- **El detalle** (`usage_events` y `usage_allocations`): 400 días (`RETENTION_USAGE_EVENTS_DAYS`, mínimo 90; `0` no lo borra). Ocupa unos 180 MB por cada 600.000 eventos. Se borra por **meses completos**, porque el cupo de Google se cuenta por mes.
- **Los totales por día y por hora** (`usage_daily`) y **los precios**: siempre. Cada hora se vuelven a contar los últimos días y, antes de borrar el detalle, se cierran los días que se van a borrar. Si eso falla, no se borra nada.
- Sin detalle quedan los totales por día. Los datos por servicio y por restaurante de esos días ya no están: **hay que descargar el CSV del mes de prueba al cerrarlo.**

## Primer resultado

**Pendiente: falta correrlo en staging.** Los resultados y la comparación van aquí.

Con las conversaciones guardadas se reconstruyen los mensajes por servicio y los pedidos con foto. Solo lee e imprime totales:

```bash
/opt/dispatch/usage-history.sh   # en el servidor, después de desplegar esta versión
npm run costos:historial         # en local, contra DATABASE_URL
```

`usage-history.sh` no viaja con el despliegue: se copia una vez, como `deploy.sh` ([OPERACION](OPERACION.md), «Cambios en `deploy.sh`»).

**Es un mínimo.** Cuenta los mensajes que dicen su viaje, los botones del domiciliario y lo hablado desde el mensaje con los datos hasta crear el viaje, repartido si nacieron varios. No ve lo anterior a ese mensaje (un «hola», una cotización aparte) ni lo posterior que no diga su viaje. No incluye los pedidos creados en el simulador, porque no tienen chat.

| Supuesto | Valor usado | Medido en staging |
|---|---|---|
| Mensajes que envía el bot por servicio | 10 a 15 | Pendiente (mínimo reconstruido) |
| Pedidos con foto | 30 % | Pendiente (mínimo reconstruido) |
| Llamadas a OpenAI por servicio | 7 a 10 | No se guardaba: sale con pedidos nuevos |
| Tokens de las instrucciones por llamada | ~6.000 | No se mide aparte: el reporte da el total de tokens |
| Google por servicio: direcciones | 1,2 a 1,5 | No se guardaba: sale con pedidos nuevos |
| Google por servicio: rutas | 1,3 a 1,5 | No se guardaba: sale con pedidos nuevos |

## En el código

| Qué | Dónde |
|---|---|
| Reglas: de quién es, reparto, posventa, correcciones, claves de precio | `packages/shared/src/domain/metering.ts` |
| Promedios, sumas y CSV | `packages/shared/src/domain/usage-stats.ts` |
| Anotar y asignar | `packages/shared/src/db/metering.ts` |
| Costos, días, servicios y borrado del detalle | `packages/shared/src/db/usage-report.ts` |
| Precios | `packages/shared/src/db/usage-prices.ts` |
| Reconstrucción | `packages/shared/src/db/usage-history.ts` |
| Reporte en el portal | `apps/portal/src/app/(dashboard)/costos`, `apps/portal/src/app/api/costos` |
| Pruebas de los criterios, de punta a punta | `apps/bot/src/bot/metering.test.ts` |

**Al agregar algo que cueste:** las llamadas a OpenAI van por `callOpenAi`, y los mensajes se guardan con `recordMessage` (lo hacen `say` y `sayVideo`). Lo que se envíe por otro camino no queda en el hilo: si Meta manda su acuse, cuenta como gasto sin servicio. Si el mensaje es de un viaje, se pasa `tripId`.
