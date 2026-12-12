# Intervención manual

Qué hace la central (el despachador) cuando algo sale del flujo normal: novedades de los motorizados, acciones sobre motos y pedidos, cancelaciones, encargos y las alertas al celular.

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
| Tomar el chat / devolverlo al bot | William le escribe directamente; también le manda fotos y documentos (📎) o notas de voz (🎤), como en WhatsApp ([OPERACION.md](OPERACION.md), «Fotos de los chats»). Al devolverlo, si la central no le escribió al restaurante, el bot retoma lo que él mandó mientras tanto (un pedido de los últimos 15 minutos: foto, dirección, pin o «ya no va»); si no había nada y el chat pasó a la central a mitad de un pedido, le dice «Listo, ya puedo seguir con tu pedido 🙏 ¿Me lo envías de nuevo?» (`resumeAfterCentral` en `apps/bot/src/bot/intake.ts`). Si la central habló con él, el bot no dice nada |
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

**Pausa general:** Botón «Pausar operación» del portal (`settings.business`), por ejemplo por lluvia. El bot no le responde a nadie y no entran pedidos nuevos; lo que está en curso sigue (el despacho asigna los pendientes, salen los avisos y los botones del motorizado funcionan). En Conversaciones todos los chats se escriben directo, sin intervenir, y al reanudar vuelven al bot

**Pendientes de regreso** (menú «Pendientes»): lo que un motorizado le debe a un restaurante: el datáfono, la plata de la comida o un pedido cancelado que tiene que devolver. Normalmente lo declara él al recoger; la central puede registrar uno a mano cuando el restaurante reclama, tocar «Mandar ya» para que le llegue «Pasa por… a devolver el datáfono / a pagar», o marcarlo resuelto. Si un datáfono lleva más de 30 minutos afuera desde la entrega (se cambia ahí mismo), suena una alerta al celular. Detalle en [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Pendientes de regreso».

**¿A quién reasignar?** Al tocar «Reasignar» sale la lista de motorizados ordenada: primero los libres con la distancia al punto de recogida, después los que van en ruta con cuántos pedidos llevan. Él escoge.

**Cancelar y la contaduría.** En Viajes, cualquier pedido o encargo abierto (sin moto, asignado o en la calle) tiene **«Cancelar»** en su detalle. Se elige el motivo y se responden dos cosas:

- **¿Se cobra el domicilio?** Viene marcado por la regla de la agencia: si la moto ya salió del restaurante con el pedido (tocó «Recogí» o el GPS la vio salir), el restaurante paga el domicilio; si lo cancelan antes, no. La central lo cambia en un caso especial, como un accidente. Sin moto no hay nada que cobrar. Un encargo no marca recogida: lo decide la central.
- **¿Se le avisa al restaurante?** Marcado por defecto: «❌ Tu pedido A-57 quedó cancelado.», con el motivo si es de su cliente («El cliente canceló», «El cliente no recibió el pedido»), y si se cobra, cuánto y por qué. A la moto que lo llevaba se le avisa siempre, citando su ficha: que no vaya a recogerlo o, si ya lo tiene, que lo devuelva en el restaurante apenas pueda (con el datáfono, si se lo llevó) y cobre el domicilio, o que ese domicilio no se cobra si la central desmarcó el cobro. Con el pedido recogido queda el pendiente «Pedido» con el botón «✅ Ya lo devolví», y su «quedé debiendo» se cierra ([FLUJO-DOMICILIARIO](FLUJO-DOMICILIARIO.md), «Cliente que no contesta»).

Lo cobrado cuenta en Finanzas como un viaje más de esa moto, el día en que se canceló, y la agencia saca su parte igual que de una entrega. Lo mismo un pedido que el cliente no recibió: cuando el domiciliario avisa que el cliente no contesta, la central decide, y si no lo recibe lo cancela con «El cliente no recibió el pedido» (viene elegido); la moto ya había salido, así que por regla se cobra el domicilio. La moto queda libre (si no lleva otro) y, si no lo había recogido, ese viaje no le cuenta en el turno. Cuando el restaurante pide cancelar por el chat y la moto todavía no lo recogió, el bot lo cancela solo, sin cobro, y la central no interviene. Solo llega a la central («Pidió cancelar el pedido A-57») si la moto ya lo recogió, para coordinar la devolución y el cobro; al cancelarlo, el chat vuelve al bot. El cancelado queda en «Finalizado» con su motivo y lo cobrado.

Código: `cancelTrip` en `packages/shared/src/db/trip-lifecycle.ts`, la regla y los textos en `packages/shared/src/domain/trip-cancel.ts`, `POST /api/trips/:id/cancel`, el aviso en `notifyCancelled` (`apps/bot/src/bot/notify.ts`) y Finanzas en `apps/portal/src/db/queries/settlement.ts`. Pruebas: `apps/portal/src/app/api/trips/cancel.test.ts`.

### Ajustes en las cuentas

Finanzas suma lo generado por cada moto y saca el 10 % de la agencia. La central tiene tres formas de ajustarlo; todas quedan con el motivo y con quién lo hizo.

- **Recargo por datáfono.** Cuando el cliente paga con datáfono, el restaurante le paga a la moto un valor de más (por defecto $1.000). Se configura en Tarifas, «Recargo por datáfono» (`settings.finance_config`; 0 lo apaga), aparte de la tabla por km. Se fija en el viaje al entregarlo, con el valor de ese momento (`trips.datafono_surcharge`), y suma a lo generado de la moto, así que la agencia saca su 10 % también de ahí. No se le dice al restaurante en el chat: se maneja por dentro. Finanzas muestra cuánto del total es recargo, y el detalle del viaje lo muestra aparte del domicilio.
- **Ajustar valor de un viaje.** En Viajes, un pedido entregado o cancelado tiene **«Ajustar valor»** en su detalle: el domicilio y el recargo de uno entregado, o lo cobrado al cancelar, con un motivo obligatorio. Finanzas toma el valor nuevo y el detalle del viaje muestra el rastro («Domicilio: $6.000 → $8.000 · el cliente pagó 8.000 (Laura)», en `trip_charge_adjustments`). Viajes solo muestra los de hoy: para corregir algo de otro día, un ajuste en Finanzas.
- **Ajustes por moto y semana.** En Finanzas, vista de la semana, cada moto tiene **«+ Ajuste»**: «Debe menos» o «Debe más», el valor y el motivo (un descuento, un bono, algo que quedó debiendo). Suma o resta directo a lo que le debe a la agencia esa semana, que es lo que se cuadra el martes; se ve junto a la moto, cambia «Para la agencia» y sale en el PDF. Una moto con un ajuste y sin viajes esa semana aparece igual. Se quita con la ✕ (`courier_adjustments`). Lo puede hacer cualquier usuario del portal, también en una semana ya marcada «Pagó»: la central decide.

Código: `packages/shared/src/db/finance.ts`, el recargo en `deliverTrip` (`packages/shared/src/db/trip-lifecycle.ts`), `PATCH /api/trips/:id/charge`, `/api/settlement/config`, `/api/settlement/adjustments` y Finanzas en `apps/portal/src/db/queries/settlement.ts`. Pruebas: `apps/portal/src/app/api/finance-adjustments.test.ts`.

**Registro.** Todavía no se guarda quién hizo cada acción manual ([PLAN](PLAN.md), «Mejoras sin fecha»).

### Direcciones por revisar

En **Direcciones** quedan las que no se ubicaron, las que el bot adivinó (❓), las que no coinciden con donde paró el domiciliario y las que se entregaron sin punto. Para cada una: tocar el punto correcto (o el lugar exacto en el mapa) y guardarlo, decir que «Es la misma» que otra dirección ya conocida, o marcarla como no válida. Lo que se decide ahí ya no vuelve: el bot la ubica solo la próxima vez, o le pide al restaurante corregirla. Detalle en [DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «La central revisa».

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
3. **El encargo es un viaje** de tipo encargo (`trips.kind = errand`), con código de la misma serie que los demás. Guarda lo que pidió el restaurante tal cual (en `notes`, hasta 600 caracteres), el precio de la central (`deliveryFee`) y se entrega en el mismo restaurante (su dirección y ubicación registradas); no tiene recogida, porque la tienda la acuerda la central. Aparece en **Viajes, en Pendiente**, marcado **🛍️ Encargo** y con «Lo asignas tú».
4. **Solo la central lo asigna**, con el «Asignar» de siempre. El algoritmo nunca asigna un encargo, no lo cuenta para medir la demanda, y no le asigna otros pedidos a la moto mientras lo tenga.
5. **Al domiciliario le llega un solo mensaje con un solo botón, «✅ Entregado»**, y al restaurante «🛵 Va Carlos con tu encargo A-15.» (detalle en [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Encargos»). Los detalles («es en la de la 25, pide factura») y la foto que haya mandado el restaurante se los manda la central por el chat del domiciliario, y ahí revisa que todo llegó bien.
6. **Al tocar «Entregado»** el viaje queda entregado, la moto libre, y el encargo cuenta en Finanzas con su precio, como cualquier viaje. Si el domiciliario no pudo marcarlo, la central lo marca desde la tarjeta.

**Si la central decide no hacerlo**, se cancela como cualquier viaje: «Cancelar encargo» en el detalle de la tarjeta (ver «Cancelar y la contaduría»).

Un encargo no tiene recordatorios, GPS, botones de datáfono o plata, ruta, ni alertas de pedido bloqueado: lo sigue la central por el chat.

Código: el panel en `apps/portal/src/components/ErrandPanel.tsx` (acción `errand` de `POST /api/conversations/:id`), crear y no crear en `packages/shared/src/db/errands.ts`, y los mensajes en `apps/bot/src/bot/notify.ts`. Pruebas: `apps/portal/src/app/api/errands.test.ts` y `apps/bot/src/bot/errand.test.ts`.

## Alertas al celular

Las alertas del portal le llegan al celular como una notificación, igual que las de WhatsApp: suenan con el celular bloqueado y el portal cerrado. Al tocarla, el portal abre ese chat o ese pedido. Solo avisan lo que necesita a la central, en dos niveles:

- 🟠 **Naranja** (⚠️, ícono naranja, vibración normal): chat de un restaurante que pide ayuda, reclamo de plata o datáfono, datáfono afuera (tarde o al cierre), **«¿Va en camino?»** (a los 5 minutos de asignado la moto no ha leído el pedido ni respondido el recordatorio: «No sabemos si Jesús ya va por el A-03 (Succulentas): hace 5 min no lee el pedido ni responde. Llámalo o pásaselo a otra moto.», `seenAlertMinutes`; no suena si tiene otras paradas antes de esa recogida, ni cuando ya suena «Moto no recoge») y **«Sin GPS»** (una moto conectada que lleva pedidos y no manda ubicación hace 5 minutos, `GPS_LOST_NOTICE_MS`; a la moto ya le escribió el bot, ver [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «GPS con Traccar»).
- 🔴 **Rojo** (🚨, ícono rojo, vibración larga y no se va hasta tocarla): **cliente que no contesta** (la moto espera y el bot no le escribe al restaurante: lo resuelve la central), chat de un motorizado que pide ayuda, moto en pausa en Flota (emergencia), moto que no recoge, entrega o devolución estancada, **consulta del bot sin responder** (una dirección que el mapa no ubica o una entrega cerca del borde, sin respuesta de la central en 5 minutos, `advisorAlertMinutes`; no suena si la central ya escribió en el chat o intervino), y **pedido confirmado sin domiciliario** pasada su hora: 5 minutos antes de que la comida esté lista, y nunca antes de 5 minutos de creado (`unassignedAlertMinutes` en `settings.bot_config`; `unassignedAlertAt` en `packages/shared/src/domain/alerts.ts`). Suena sea cual sea la causa: sin motos libres, una entrega sin punto en el mapa que nadie libre puede tomar, el engine caído o en manual. Los encargos no, porque los asigna siempre la central.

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
