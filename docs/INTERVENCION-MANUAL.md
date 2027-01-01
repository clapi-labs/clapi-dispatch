# Intervención manual

Qué hace la central (el despachador) cuando algo sale del flujo normal: novedades de los motorizados, acciones sobre motos y pedidos, cancelaciones, encargos, crear un servicio a mano cuando el bot se traba y las alertas al celular.

## La idea

No se le define a William (el despachador) un flujo por cada problema. Se le dan **pocas acciones sueltas** y él las combina como quiera. Cualquier caso raro (accidente, cliente que no baja, pedido dañado, restaurante que no entrega) se resuelve combinándolas. El sistema sugiere; él decide.

Mientras él atiende una novedad, **todo lo demás sigue solo**: los otros motorizados, los restaurantes y la asignación automática.

## Cómo arranca una novedad

1. **El motorizado la reporta escribiendo** («me accidenté», «el cliente no baja», «no puedo ir»). No hay botón de problema en la ficha: sería un mensaje más por servicio, y las novedades son la excepción.
2. Queda **en emergencia** (rojo en Flota): no se le asigna nada más, pero no se desconecta; sus pedidos siguen siendo suyos hasta que William decida.
3. **Su chat pasa a la central** (el bot deja de responderle) con el motivo: «Novedad de Camilo (D-TY3PF): Se accidentó».
4. **A William le suena el celular** con una notificación del portal (ver «Alertas al celular»).
5. William también puede abrir una novedad él mismo, si se entera por una llamada.

## Las acciones

En el portal, cada motorizado y cada pedido tienen un menú.

**Motorizado**

| Acción | Qué hace |
|---|---|
| Emergencia | No recibe pedidos nuevos y su bot se pausa; conserva los que lleva |
| Quitar la emergencia | Vuelve a estar libre, o en viaje si todavía lleva algo |
| Desconectar | Deja de recibir pedidos; lo que no ha recogido se asigna de nuevo |
| Quitar de la flota | Ya no recibe servicios; si escribe, su chat pasa a la central ([FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Conectar y terminar el turno») |
| Tomar el chat / devolverlo al bot | William le escribe directamente; también le manda fotos y documentos (📎) o notas de voz (🎤), como en WhatsApp ([OPERACION.md](OPERACION.md), «Fotos de los chats»). Al devolverlo, si la central no le escribió al restaurante, el bot retoma lo que él mandó mientras tanto (un pedido de los últimos 15 minutos: foto, dirección, pin o «ya no va»); si no había nada, no le escribe (el «ya puedo seguir, envíamelo de nuevo» se quitó el 16/12: llegaba en medio de la conversación con la central) (`resumeAfterCentral` en `apps/bot/src/bot/intake.ts`). Si la central habló con él, el bot no dice nada |
| Llamar | Abre la llamada desde el celular (`tel:`) |

**Pedido**

| Acción | Qué hace |
|---|---|
| Asignar o reasignar | Elige el motorizado (ver abajo) y se le manda el mensaje; al anterior se le avisa que ya no lo lleva |
| Devolver a despacho | Se lo quita a la moto antes de recoger y lo vuelve a asignar el algoritmo |
| Pedido sin moto: «Se asigna a X a las HH:MM» | El algoritmo espera a propósito a que la moto elegida deba salir para llegar cuando la comida esté lista. La tarjeta dice a quién y a qué hora se asigna, en vez de solo «Buscando moto» o «Se despacha en N min» (que se quedaba con el número del momento en que se calculó y el pedido parecía quieto, 10/12). Si la central no quiere esperar, lo asigna con «Asignar» |
| Marcar entrega | Si el motorizado no pudo marcarla: dónde quedó. El servicio termina ahí |
| Cancelar | Pide el motivo y qué se cobra (ver abajo) |
| Tomar el chat del restaurante | Le escribe directamente |
| Crear un servicio a mano | Desde el chat que tiene tomado, cuando el bot se trabó: crea el viaje y le confirma al restaurante (ver «Crear un servicio a mano») |

**Pausa general:** Botón «Pausar operación» del portal (`settings.business`), por ejemplo por lluvia. El bot no le responde a nadie y no entran pedidos nuevos; lo que está en curso sigue (el despacho asigna los pendientes, salen los avisos y los botones del motorizado funcionan). En Conversaciones todos los chats se escriben directo, sin intervenir, y al reanudar vuelven al bot

**Pendientes de regreso** (menú «Pendientes»): lo que un motorizado le debe a un restaurante: el datáfono, la plata de la comida o un pedido cancelado que tiene que devolver. Normalmente lo declara él al recoger; la central puede registrar uno a mano cuando el restaurante reclama, tocar «Mandar ya» para que le llegue «Pasa por… a devolver el datáfono / a pagar», o marcarlo resuelto. Si un datáfono lleva más de 30 minutos afuera desde la entrega (se cambia ahí mismo), suena una alerta al celular. Detalle en [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Pendientes de regreso».

**¿A quién reasignar?** Al tocar «Reasignar» sale la lista de motorizados ordenada: primero los libres con la distancia al punto de recogida, después los que van en ruta con cuántos pedidos llevan. Él escoge.

**Cancelar y la contaduría.** En Viajes, cualquier pedido o encargo abierto (sin moto, asignado o en la calle) tiene **«Cancelar»** en su detalle. Se elige el motivo y se responden dos cosas:

- **¿Se cobra el domicilio?** Viene marcado por la regla de la agencia: si la moto ya salió del restaurante con el pedido (tocó «Recogí» o, si no usa la app, el GPS la vio salir), el restaurante paga el domicilio; si lo cancelan antes, no. La central lo cambia en un caso especial, como un accidente. Sin moto no hay nada que cobrar. Un encargo no marca recogida: lo decide la central.
- **¿Se le avisa al restaurante?** Marcado por defecto: «❌ Tu pedido A-57 quedó cancelado.», con el motivo si es de su cliente («El cliente canceló», «El cliente no recibió el pedido»), y si se cobra, cuánto y por qué. A la moto que lo llevaba se le avisa siempre, citando su ficha: que no vaya a recogerlo o, si ya lo tiene, que lo devuelva en el restaurante apenas pueda (con el datáfono, si se lo llevó) y cobre el domicilio, o que ese domicilio no se cobra si la central desmarcó el cobro. Con el pedido recogido queda el pendiente «Pedido» con el botón «✅ Ya lo devolví», y su «quedé debiendo» se cierra ([FLUJO-DOMICILIARIO](FLUJO-DOMICILIARIO.md), «Cliente que no contesta»).

Lo cobrado cuenta en Finanzas como un viaje más de esa moto, el día en que se canceló, y la agencia saca su parte igual que de una entrega. Lo mismo un pedido que el cliente no recibió: cuando el domiciliario avisa que el cliente no contesta, la central decide, y si no lo recibe lo cancela con «El cliente no recibió el pedido» (viene elegido); la moto ya había salido, así que por regla se cobra el domicilio. La moto queda libre (si no lleva otro) y, si no lo había recogido, ese viaje no le cuenta en el turno. Cuando el restaurante pide cancelar por el chat y la moto todavía no lo recogió, el bot lo cancela solo, sin cobro, y la central no interviene. Solo llega a la central («Pidió cancelar el pedido A-57») si la moto ya lo recogió, para coordinar la devolución y el cobro; al cancelarlo, el chat vuelve al bot. El cancelado queda en «Finalizado» con su motivo y lo cobrado.

Código: `cancelTrip` en `packages/shared/src/db/trip-lifecycle.ts`, la regla y los textos en `packages/shared/src/domain/trip-cancel.ts`, `POST /api/trips/:id/cancel`, el aviso en `notifyCancelled` (`apps/bot/src/bot/notify.ts`) y Finanzas en `apps/portal/src/db/queries/settlement.ts`. Pruebas: `apps/portal/src/app/api/trips/cancel.test.ts`.

### Ajustes en las cuentas

Finanzas suma lo generado por cada moto y saca el 10 % de la agencia. La central tiene tres formas de ajustarlo; todas quedan con el motivo y con quién lo hizo.

- **Recargo por datáfono.** Cuando el cliente paga con datáfono, el restaurante le paga a la moto un valor de más (por defecto $1.000). Se configura en Tarifas, «Recargo por datáfono» (`settings.finance_config`; 0 lo apaga), aparte de la tabla por km. **Lo marca el domiciliario** con el botón «Datáfono» de la app, al recoger o al entregar y las veces que quiera mientras el servicio siga abierto (`setTripDatafono`): marcado, el viaje lleva el valor de ese momento (`trips.datafono_surcharge`); sin marcar, no es datáfono, aunque el restaurante haya dicho que paga con tarjeta. Entregar no lo recalcula. Quien sigue por WhatsApp no tiene el botón: el recargo de sus viajes lo pone la central con «Ajustar valor». Suma a lo generado de la moto, así que la agencia saca su 10 % también de ahí. No se le dice al restaurante en el chat: se maneja por dentro. Finanzas muestra cuánto del total es recargo, y el detalle del viaje lo muestra aparte del domicilio.
- **Ajustar valor de un viaje.** En Viajes, un pedido entregado o cancelado tiene **«Ajustar valor»** en su detalle: el domicilio y el recargo de uno entregado, o lo cobrado al cancelar, con un motivo obligatorio. Finanzas toma el valor nuevo y el detalle del viaje muestra el rastro («Domicilio: $6.000 → $8.000 · el cliente pagó 8.000 (Laura)», en `trip_charge_adjustments`). Viajes solo muestra los de hoy: para corregir algo de otro día, un ajuste en Finanzas.
- **Ajustes por moto y semana.** En Finanzas, vista de la semana, cada moto tiene **«+ Ajuste»**: «Debe menos» o «Debe más», el valor y el motivo (un descuento, un bono, algo que quedó debiendo). Suma o resta directo a lo que le debe a la agencia esa semana, que es lo que se cuadra el martes; se ve junto a la moto, cambia «Para la agencia» y sale en el PDF. Una moto con un ajuste y sin viajes esa semana aparece igual. Se quita con la ✕ (`courier_adjustments`). Lo puede hacer cualquier usuario del portal, también en una semana ya marcada «Pagó»: la central decide.

Código: `packages/shared/src/db/finance.ts`, el recargo en `setTripDatafono` (`packages/shared/src/db/trip-lifecycle.ts`), `PATCH /api/trips/:id/charge`, `/api/settlement/config`, `/api/settlement/adjustments` y Finanzas en `apps/portal/src/db/queries/settlement.ts`. Pruebas: `apps/portal/src/app/api/finance-adjustments.test.ts`.

**Registro.** Todavía no se guarda quién hizo cada acción manual ([PLAN](PLAN.md), «Mejoras sin fecha»).

### Direcciones por revisar

En **Direcciones** quedan las que no se ubicaron, las que el bot adivinó (❓), las que no coinciden con donde paró el domiciliario y las que se entregaron sin punto. Para cada una: tocar el punto correcto (o el lugar exacto en el mapa) y guardarlo, decir que «Es la misma» que otra dirección ya conocida, o marcarla como no válida (solo si se está segura de que no existe o de que no hay servicio hasta allá). Lo que se decide ahí ya no vuelve: el bot la ubica solo la próxima vez, o le dice al restaurante que no hay cobertura hasta esa dirección. Detalle en [DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «La central revisa».

## Ejemplo

Camilo se accidenta llevando un pedido que ya recogió y tiene otro asignado.

1. Escribe «me accidenté». Queda en emergencia y a William le suena el celular.
2. William lo llama.
3. Reasigna el pedido que Camilo no había recogido.
4. Cancela el dañado sin cobro y le escribe al restaurante desde el portal.
5. Cuando Camilo esté bien, le quita la emergencia.

Ningún paso lo impone el sistema.

## Encargos

A veces el restaurante no pide llevar su comida a un cliente, sino que le compren o le traigan algo: «necesito que me compren un queso tajado en la salsamentaria», «de ir al Ara a comprar 3 paquetes de tortillas», «Necesito un domi» + foto de un envase + «me traes 30». Son pocos y cada uno es distinto, así que no se automatizan: los coordina la central. El sistema no verifica nada del encargo (ni zona, ni precio, ni la tienda): solo avisa, y la central decide.

1. **Llega como un chat que pide ayuda.** El bot lo reconoce ([BOT.md](BOT.md), «Encargos»), le responde al restaurante «Le paso tu encargo a la central», pausa su chat con el motivo «Encargo: «…»» y suena la alerta «🛍️ Encargo · restaurante».
2. **La central lo acuerda en la conversación**, como cualquier chat escalado: qué hay que comprar, dónde y cuánto cuesta. Arriba del chat aparece el panel **«Encargo»**, con el campo del precio y dos botones:
   - **«Crear encargo»**: crea el viaje con el precio acordado (no se calcula ni se valida) y devuelve el chat al bot, que le confirma al restaurante «Listo ✅ Tu encargo A-15 quedó registrado. Te aviso cuando salga el domiciliario 🛍️».
   - **«No crear»**: no crea nada y devuelve el chat al bot, que no le escribe: la central ya le dijo lo que fuera.

   Los dos devuelven el chat al bot, así que si el restaurante pide luego un domicilio normal el bot lo atiende. Si otra persona ya lo decidió, el panel desaparece sin hacer nada (no se crean dos encargos).
3. **El encargo es un viaje** (lo haya creado el panel o la central a mano, ver abajo) de tipo encargo (`trips.kind = errand`), con código de la misma serie que los demás. Guarda lo que pidió el restaurante tal cual (en `notes`, hasta 600 caracteres), el precio de la central (`deliveryFee`) y se entrega en el mismo restaurante (su dirección y ubicación registradas); no tiene recogida, porque la tienda la acuerda la central. Aparece en **Viajes, en Pendiente**, marcado **🛍️ Encargo** y con «Lo asignas tú».
4. **Solo la central lo asigna**, con el «Asignar» de siempre. El algoritmo nunca asigna un encargo, no lo cuenta para medir la demanda, y no le asigna otros pedidos a la moto mientras lo tenga.
5. **Al domiciliario le llega un solo mensaje con un solo botón, «✅ Entregado»**, y al restaurante «🛵 Va Carlos con tu encargo A-15.» (detalle en [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Encargos»). Los detalles («es en la de la 25, pide factura») y la foto que haya mandado el restaurante se los manda la central por el chat del domiciliario, y ahí revisa que todo llegó bien.
6. **Al tocar «Entregado»** el viaje queda entregado, la moto libre, y el encargo cuenta en Finanzas con su precio, como cualquier viaje. Si el domiciliario no pudo marcarlo, la central lo marca desde la tarjeta.

### Crear un encargo a mano

El bot no siempre lo reconoce, y a veces el mandado se acuerda a mitad de otra conversación. En cualquier chat de restaurante que la central tenga tomado, al lado de «Crear servicio» está **«Crear encargo»** (en un chat angosto, «Encargo»).

1. Se tocan los mensajes donde lo pidieron, o **«Escribirlo»** sin señalar ninguno.
2. En «Nuevo encargo» son obligatorios **qué hay que hacer** (hasta 350 caracteres) y **el valor del encargo**. Son opcionales dónde se compra o se recoge, la plata para la compra y **otra dirección** de entrega.
3. **«Crear y confirmar»** deja el viaje en Pendiente, devuelve el chat al bot y el bot le confirma al restaurante, igual que desde el panel. Si otra persona ya devolvió el chat, no crea nada.

Los datos opcionales van en la misma nota que lee el domiciliario («Dónde: …», «Plata para la compra: …», «Entregar en: …»). Con otra dirección de entrega no se ubica nada en el mapa: el domiciliario va con el texto tal cual, y su mensaje dice «Llévalo a» solo esa dirección.

**Si la central decide no hacerlo**, se cancela como cualquier viaje: «Cancelar encargo» en el detalle de la tarjeta (ver «Cancelar y la contaduría»).

Un encargo no tiene recordatorios, GPS, botones de datáfono o plata, ruta, ni alertas de pedido bloqueado: lo sigue la central por el chat.

Código: el panel en `apps/portal/src/components/ErrandPanel.tsx` (acción `errand` de `POST /api/conversations/:id`), crear y no crear en `packages/shared/src/db/errands.ts`, y los mensajes en `apps/bot/src/bot/notify.ts`. El de a mano: `apps/portal/src/components/ManualErrandDialog.tsx` (acción `manual_errand`). Pruebas: `apps/portal/src/app/api/errands.test.ts` y `apps/bot/src/bot/errand.test.ts`.

## Crear un servicio a mano

A veces el bot se traba con un restaurante: junta una consulta de precio con un pedido y cuenta dos domicilios donde hay uno («Serían 2 domicilios» cuando la señora solo preguntó cuánto valía a otra dirección), no entiende la dirección o repite lo que ya le dieron. La central no tiene que pelear con el bot: toma el chat y crea el servicio ella.

1. En **Conversaciones**, abrir el chat del restaurante y tocar **Intervenir**. Junto a **«Devolver al bot»** aparece **«Crear servicio»** (solo en chats de restaurantes, y no durante la pausa general).
2. **Señalar los mensajes.** El chat pasa a modo de selección: se tocan los mensajes donde el restaurante dio los datos (el ticket, la dirección que mandó aparte, el teléfono…) y quedan marcados con un check. Abajo, **Cancelar**, **Copiar** (junta lo señalado en un solo texto) y **«Armar resumen»**. Solo se pueden señalar mensajes del restaurante; los demás se apagan.
3. **El resumen.** Se abre una hoja corta que lee lo señalado: el ticket con etiquetas (`Cliente:`, `Teléfono:`, `Dirección:`, `Pago:`, con o sin los asteriscos de WhatsApp), un celular suelto o una frase como «es la dirección carrera 12 número 34.56». Si un dato sale en varios mensajes, vale el último. No inventa nada:
   - Lo que **encontró** queda en una línea con check (dirección, teléfono, nombre, pago); se toca para corregirlo.
   - Lo que **falta** queda como campo para escribir. Torre/apto, nombre y nota se agregan con «+» solo si hacen falta.
   - **Pago** (efectivo, transferencia o datáfono; con efectivo o datáfono, el valor que cobra el domiciliario) es una ficha opcional.
   - **«¿En cuántos minutos está lista la comida?»** (Ya, 5, 10, 15, 20 o 30) es **obligatorio**: sin él no se puede crear (el botón queda apagado y dice qué falta, y el servidor también lo rechaza). El domiciliario sale según ese tiempo.
   - **Valor del domicilio:** si el sistema reconoce la dirección, **se cotiza sola** al abrir (la misma ubicación que usa el bot) y trae el valor de la tabla por km, con la zona y si queda fuera o cerca del borde de las zonas de servicio. Una dirección escrita o corregida también se cotiza sola al dejar de teclear. El valor se cambia, y la cotización no pisa uno ya escrito. Si el sistema **no la reconoce** (o el bot no responde), la cotización queda en manos de la central: escribe el valor (hay un «Reintentar») y el domiciliario va con la dirección tal cual.
   - **«Mensajes»** vuelve al chat a señalar otros, conservando lo elegido. Lo que se corrigió se pierde si se cierra la hoja, así que tocar fuera de ella no la cierra.
4. **«Crear y confirmar»**:
   - Crea el viaje igual al que deja el bot al confirmar: **pendiente**, con código de la serie, la recogida registrada del restaurante, el valor y los datos de la central. Con la dirección ubicada guarda también el punto, el barrio, los km y, si el valor es el de la tabla, su desglose (Viajes lo explica igual que a los del bot).
   - **Despacha y confirma como el bot**: si hay una moto libre queda asignada en el acto y el restaurante recibe un solo mensaje con quién va; si no, «Listo, servicio confirmado ✅» con el tiempo, y quién va llega cuando se asigne.
   - **Devuelve el chat al bot y le borra el borrador**, en la misma transacción. El pedido mal contado que tenía el bot no puede volver a confirmarse. Para otro servicio de la misma conversación, se vuelve a tomar el chat.
   - Con dos toques seguidos, o si otra persona ya devolvió el chat, solo se crea uno (el otro recibe «Este chat ya no está contigo» y no gasta un código de la serie).

**Qué se necesita.** El restaurante tiene que estar registrado con su **dirección de recogida** (Restaurantes); si no, la hoja lo dice y no crea nada: el domiciliario no sabría dónde recoger. Un número nuevo se registra primero. Cada vez se crea **un** servicio; si eran dos domicilios, se crean dos veces.

**Si el bot no responde**, el servicio se crea igual y queda en Viajes: lo que no sale es el WhatsApp al restaurante (como en los demás cambios del portal).

Código: la hoja en `apps/portal/src/components/ManualServiceDialog.tsx` (el botón, en `Composer` de `conversaciones/page.tsx`), las acciones `quote` y `service` de `POST /api/conversations/:id`, la ayuda de ubicar y cotizar en `apps/portal/src/lib/service-quote.ts` (que le pregunta al bot por `/api/internal/geocode` y `/api/internal/quote`, porque el portal no tiene la llave de Google), validar y leer los mensajes en `packages/shared/src/domain/manual-service.ts`, crear el viaje en `packages/shared/src/db/manual-service.ts` y el aviso del bot en `notifyServiceCreated` (`apps/bot/src/bot/notify.ts`, `serviceCreated` en `/api/internal/notify`). Pruebas: `packages/shared/src/domain/manual-service.test.ts`, `apps/portal/src/app/api/servicio-manual.test.ts` y `apps/bot/src/bot/servicio-manual.test.ts`.

## Alertas al celular

Las alertas del portal le llegan al celular como una notificación, igual que las de WhatsApp: suenan con el celular bloqueado y el portal cerrado. Al tocarla, el portal abre ese chat o ese pedido. Solo avisan lo que necesita a la central, en dos niveles:

- 🟠 **Naranja** (⚠️, ícono naranja, vibración normal): chat de un restaurante que pide ayuda (o que pidió **para otro día**: «📅 Pedido para otro día · Restaurante», con lo que escribió; el bot no le pregunta el tiempo y le dice que la central lo programa, `OTHER_DAY_REASON_PREFIX` en `packages/shared/src/domain/other-day.ts`), reclamo de plata o datáfono, datáfono afuera (tarde o al cierre), **«¿Va en camino?»** (a los 10 minutos de asignado la moto no ha leído el pedido ni respondido el recordatorio: «No sabemos si Jesús ya va por el A-03 (Succulentas): hace 10 min no lee el pedido ni responde. Llámalo o pásaselo a otra moto.», `seenAlertMinutes`; no suena si tiene otras paradas antes de esa recogida, ni cuando ya suena «Moto no recoge») y **«Sin GPS»** (una moto conectada que lleva pedidos y no manda ubicación hace 5 minutos, `GPS_LOST_NOTICE_MS`; a la moto ya le escribió el bot, ver [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «GPS con Traccar»).
- 🔴 **Rojo** (🚨, ícono rojo, vibración larga y no se va hasta tocarla): **cliente que no contesta** (la moto espera y el bot no le escribe al restaurante: lo resuelve la central), chat de un motorizado que pide ayuda, moto en pausa en Flota (emergencia), moto que no recoge (5 minutos después de ponerse en rojo en el tablero, `PICKUP_PUSH_EXTRA_MIN`: en ese rato la moto recibe su recordatorio; no suena si la moto ya está en el restaurante esperando la comida), entrega o devolución estancada, **consulta del bot sin responder** (una dirección que el mapa no ubica o una entrega cerca del borde, sin respuesta de la central en 5 minutos, `advisorAlertMinutes`; no suena si la central ya escribió en el chat o intervino), y **pedido confirmado sin domiciliario** pasada su hora: 5 minutos antes de que la comida esté lista, y nunca antes de 5 minutos de creado (`unassignedAlertMinutes` en `settings.bot_config`; `unassignedAlertAt` en `packages/shared/src/domain/alerts.ts`). **Si el engine ya eligió moto y espera a que deba salir** (el «Se asigna a X a las HH:MM» de la tarjeta), no suena hasta 3 minutos después de esa hora (`PLANNED_DISPATCH_GRACE_MIN`): el engine despacha justo antes de esos 5 minutos y la alerta sonaba siempre un minuto antes de que asignara (18/12: las 8 «Sin domiciliario» del día eran falsas). El reloj de la tarjeta sigue la misma regla: no se pone rojo antes de esa hora. Suena sea cual sea la causa: sin motos libres, una entrega sin punto en el mapa que nadie libre puede tomar, el engine caído o en manual. Los encargos no, porque los asigna siempre la central.

No avisan la operación normal: una moto asignada, un pedido sin moto que todavía está a tiempo (el engine espera a propósito a que la comida esté casi lista) o una moto que salió de la entrega sin marcarla se ven en la tarjeta de Viajes, sin notificación. Si la central ya escribió en un chat, las respuestas de los siguientes 5 minutos («ok gracias») tampoco avisan. No pasa por WhatsApp ni por Meta: no cuesta nada por aviso.

Son las mismas alertas que suenan con el portal abierto, ni más ni menos. «Chat que pide ayuda» incluye las novedades de un motorizado y las consultas de dirección, porque el bot las pasa a la central. Con el portal abierto en el computador, todo sigue sonando como antes.

Cada persona las activa en su propio celular. Les llegan a todos los que las activaron, sin elegir a nadie en el portal.

### Instalar el portal y activar las alertas

**Android (Chrome)**
1. Abre el portal en Chrome e inicia sesión.
2. Toca el menú **⋮** › **Agregar a la pantalla principal** (o **Instalar aplicación**) › **Instalar**. Queda el ícono de **Clapi**. Desde el portal también sirve el botón **Instalar Clapi** del menú **Alertas al celular**.
3. Abre **Clapi** desde el ícono: abre a pantalla completa, sin la barra del navegador.
4. Toca tu insignia (arriba a la derecha) › **Alertas al celular** › **Activar alertas** › **Permitir**. Llega una alerta de prueba.

**iPhone (Safari, iOS 16.4 o más reciente)**

Apple solo deja recibir notificaciones si el portal está en la pantalla de inicio y se abre desde ahí. Con un iOS más antiguo no se pueden.
1. Abre el portal en **Safari**.
2. Toca **Compartir** (el cuadro con la flecha) › **Agregar a inicio** › **Agregar**.
3. Abre **Clapi** desde el ícono e inicia sesión ahí. El iPhone guarda aparte la sesión de la app y la de Safari.
4. Insignia › **Alertas al celular** › **Activar alertas** › **Permitir**.

### Si no llegan o no suenan

- **Alertas al celular** dice en qué estado están en ese celular: *Activas*, *Apagadas* o *Bloqueadas en los ajustes*, y cómo desbloquearlas. **Enviar una de prueba** confirma que llegan.
- Si están bloqueadas, se desbloquean así:
  - Android: mantén presionado el ícono de Clapi › **Información de la app** › **Notificaciones**.
  - iPhone: **Ajustes** › **Notificaciones** › **Clapi**.

  Al volver al portal, el estado se actualiza solo.
- Suena el tono de notificaciones del celular (una página web no lo puede cambiar). Con el celular en silencio o en «No molestar», no suena.
- En Android, el ahorro de batería puede retrasarlas. Si pasa, quita a Chrome (o a Clapi) de la optimización de batería.

### Sesión de 30 días y celular perdido

En el portal instalado, la sesión dura 30 días: no pide la contraseña dos veces al día. En el navegador dura 12 horas, como antes. Si se entró desde el navegador y después se instaló, la sesión pasa a 30 días la primera vez que se abre desde el ícono.

Si se pierde un celular, entra al portal desde otro equipo › insignia › **Alertas al celular** › **Sesiones abiertas** y toca **Cerrar** en la de ese celular. Ese celular vuelve a pedir la contraseña y deja de recibir alertas en unos segundos. Cerrar sesión en el propio celular también apaga sus alertas. Al volver a entrar se reactivan solas, salvo que se hayan apagado a mano.

### Cómo funciona

- Cada 5 s, el tick del bot (`runPushAlerts`, `packages/shared/src/db/push.ts`) revisa las mismas condiciones que el portal abierto. Un chat suena cuando empieza a pedir ayuda, y vuelve a sonar si la central respondió y el restaurante escribe otra vez. Un viaje suena cuando queda con moto. `push_alert_state` guarda qué ya se avisó, así no se repite ni con dos ticks a la vez. Lo que pasó hace más de 10 minutos no se avisa: al encender esto no llueven avisos viejos.
- Cada notificación lleva una etiqueta por chat o por pedido: la nueva del mismo chat reemplaza a la anterior en vez de apilarse.
- Si mañana se agrega una alerta al portal, para que llegue al celular basta con agregar su fuente a `ALERT_SOURCES` en ese archivo, con su texto en `packages/shared/src/domain/alerts.ts`.
- Sesiones: tabla `portal_sessions`; la cookie firmada lleva su id, y cerrarla es borrar la fila. Suscripciones de cada celular: `push_subscriptions`, que cuelgan de la sesión. Las llaves con que el servidor firma los avisos (VAPID) se crean solas en `settings` (`web_push_vapid`). Si se borran, cada celular vuelve a registrarse al abrir el portal.

### Probado

Probado de punta a punta en local: los avisos salen cifrados del bot, abren el chat o el pedido, y dejan de enviarse al cerrar la sesión. Probarlo en staging con un Android y un iPhone reales (celular bloqueado, portal cerrado, sonido) está en [PLAN](PLAN.md).
