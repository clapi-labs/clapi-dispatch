# Flujo del domiciliario y estados del servicio

Cómo trabaja el domiciliario por WhatsApp: el turno, los mensajes y botones de cada pedido, lo que puede escribir, los pendientes de regreso, los encargos, el GPS y lo que ve la central. Cómo conectar su celular (pasos del operador): [OPERACION.md](OPERACION.md), «Conectar a un domiciliario al GPS».

## Objetivo

- Que el domiciliario se organice solo desde WhatsApp, con la información justa en cada momento.
- Que la central vea en el portal en qué va cada servicio, sin tener que llamar.
- Que el restaurante sepa cuándo se entregó de verdad y si quedó en portería, para avisarle a su cliente.
- Gastar los menos mensajes posibles por servicio ([BOT.md](BOT.md), «Mensajes por servicio»).

La agencia nunca le escribe al cliente final. Con él hablan el restaurante y, si hace falta, el domiciliario por teléfono.

## El flujo

### Conectar y terminar el turno

- **Conectarse:** la palabra es «activo» (también vale «hola» o cualquier mensaje cuando está desconectado y sin pedidos). Pasa a disponible en Flota y recibe el saludo, que le recuerda dejar Traccar Client prendido y que para desconectarse escribe «desactivado». **Sin ubicación no se conecta:** si su celular no ha reportado en los últimos 5 minutos, recibe «📍 Para conectarte necesito tu ubicación: prende Traccar Client… y vuelve a escribir *activo*.» y sigue desconectado. Si debe el cuadre semanal vencido, tampoco se conecta (abajo, «Cuadre semanal»).
- **Terminar el turno:** al escribir «desactivado» (sin importar mayúsculas, tildes ni signos, o variantes directas como «desactivar» o «me desactivo»):
  - Si no tiene pedidos abiertos, pasa a desconectado en Flota al instante, deja de recibir pedidos y recibe «Quedaste desconectado ✅ Apaga Traccar Client para no gastar batería. Para volver, prende Traccar Client y escribe *activo*.». El sistema no apaga el GPS: eso lo hace él en su celular.
  - Si todavía tiene pedidos abiertos (asignados, en camino o encima), sigue conectado y recibe «Termina primero lo que llevas y vuelve a escribir desactivado.». Si tiene una urgencia, escribe la novedad como siempre y la central resuelve.
  - Si ya estaba desconectado, sigue desconectado y recibe «Ya estabas desconectado. Para volver, prende Traccar Client y escribe *activo*.».
  - La central conserva la opción de desconectar una moto desde Flota en cualquier momento.
- **Quitado de la flota:** desconectar no es quitar. Si la central lo quita (Flota, «Quitar de la flota»), le llega «…la central te quitó de la flota: desde ya no te llegan servicios. Si quieres volver, escríbeme *activo* y le aviso a la central». Si después escribe, el bot no lo toma por un restaurante nuevo: le responde que ya no está en la flota y su chat pasa a la central con el motivo «Quitado de la flota: … pide volver» y la alerta «🛵 Quiere volver a la flota». Volver no es automático: la central decide. Si lo agrega de nuevo en Flota con el mismo número, se reactiva su misma ficha (historial, vehículo, consentimiento y GPS) y su chat vuelve al bot; queda desconectado hasta que escriba «activo». Si ese número ahora es de un restaurante registrado, se atiende como restaurante.

### Cuadre semanal

Cada moto le paga a la agencia su parte (10 %) de lo que generó de lunes a domingo; la central cuadra con ellos los martes. La regla:

- **Plazo:** la semana de lunes a domingo se cuadra hasta que **termina el turno del martes siguiente**: la hora límite que tenga ese martes en el horario (docs/BOT.md, «Horario»; su fecha especial, si la tiene). Con el martes cerrando a las 23:00, la semana del 7 al 13 de diciembre se cuadra hasta el martes 15 a las 23:00; si ese turno pasa la medianoche, hasta la madrugada del miércoles. Mientras dure el turno del martes la moto que debe la semana anterior todavía se conecta; desde que termina, no, hasta que la central marque «Pagó». Cuenta lo mismo que Finanzas: entregados y cancelados con cobro, y la semana va por jornada: lo del lunes antes de la 1:30 a. m. es de la semana anterior. Una semana sin nada generado no se debe.
- **Quién:** todas las motos menos los administradores que también salen (`couriers.is_admin`, marca «Admin» en Flota) y las motos del simulador. La marca «Prioridad» (`couriers.is_priority`) no exime: esa moto paga como las demás. Eso es para el bloqueo: el botón «Pagó» de Finanzas lo tienen todas, administradores incluidos.
- **Desde cuándo:** desde la semana siguiente a la primera vez que corre (`settings.weekly_dues.desde`), para que nadie quede bloqueado por semanas que ya pagó antes de que existiera.
- **Marcar el pago:** en Finanzas, en la vista de la semana, cada moto tiene su botón **«Pagó»** desde el primer día de la semana (la central cuadra desde el domingo), en rojo con «Debe» si ya venció. Marcarlo antes del plazo no le manda ningún mensaje a la moto. Marcado, se ve «✓ Pagó · mar 09:40» y al tocarlo se puede quitar. Arriba de la lista sale cuántas faltan («3 de 12 sin cuadrar»). Solo se guarda si pagó o no, sin montos (`courier_week_payments`).
- **Al vencer el plazo** (el tick lo revisa cada minuto):
  - La moto conectada y libre que debe queda desconectada y recibe «⚠️ Quedaste desconectado: tienes pendiente el cuadre de la semana pasada. Comunícate con la central para cuadrar y vuelve a escribir *activo*.». Si la ventana de 24 horas de WhatsApp ya se cerró, el mensaje no llega y lo ve al escribir.
  - La que lleva pedidos los termina: el algoritmo ya no le da más y queda desconectada con el mismo mensaje al entregar el último.
  - La que está en emergencia la maneja la central.
- **Escribir «activo» debiendo:** no se conecta y recibe «⚠️ No puedes conectarte todavía: tienes pendiente el cuadre de la semana pasada. Comunícate con la central para cuadrar y vuelve a escribir *activo*.». El mensaje es general a propósito: el detalle lo da la central.
- **Al marcar «Pagó»:** si ya no debe nada y está desconectada, recibe «✅ Quedaste al día con el cuadre. Prende Traccar Client y escribe *activo* para conectarte.».
- **Excepción de la central:** en Flota la tarjeta muestra «Debe cuadre», y conectarla con el botón de encendido pide confirmar («… tiene pendiente el cuadre de la semana pasada. ¿Conectar igual?»). Con la confirmación queda conectada y recibe pedidos mientras siga en turno (`couriers.dues_waived_at`); si se desconecta y vuelve a escribir «activo», el bot le pide otra vez que cuadre. La excepción no cubre las semanas que venzan después.

Código: `packages/shared/src/domain/weekly-dues.ts` (el plazo y los textos), `packages/shared/src/db/weekly-dues.ts` (quién debe, «Pagó» y la desconexión), `disconnectOwingCouriers` y `notifyDuesCleared` en `apps/bot/src/bot/notify.ts`, el algoritmo en `loadCouriers` (`apps/bot/src/dispatch/engine.ts`), `POST /api/settlement/paid` y Finanzas en el portal.

### Reporte del día

Todos los días, por defecto a las **12:00 del mediodía**, el bot le manda a cada moto que trabajó en la jornada anterior (la que cerró a la 1:30 a. m.) su reporte; la hora se cambia en **Flota**, tarjeta «Reporte a domiciliarios» (de las 02:00 a las 23:59); ya no hay interruptor ni botón en Finanzas. A quien tiene los **avisos de la app** activos le llega una notificación «Tu reporte · Mira tu reporte de ayer: 12 viajes y $ 84.000 generados» que abre Finanzas en la app, donde tiene el reporte completo, y **no se le escribe por WhatsApp** (en su chat queda anotado «🔔 Aviso en la app»). A quien no los tiene, o si el aviso no sale, le llega el mensaje por WhatsApp de siempre, que lleva:
- la fecha («Cierre del domingo 13 de diciembre»);
- las gracias por su turno;
- cuántos viajes completó y el total que generó;
- el 10 % para Express Cali.

Cuenta lo mismo que Finanzas: entregados con su recargo por datáfono y cancelados con cobro. No cuenta las motos simuladas.

Sale solo, una vez por jornada, a la hora guardada (por defecto 12:00, hora de Cali): el tick del bot reclama la jornada con un UPDATE condicional, así que dos ticks a la vez no la mandan dos veces. Siempre está prendido: la hora se cambia en **Flota**, tarjeta «Reporte a domiciliarios» (de las 02:00 a las 23:59); ya no hay interruptor ni botón en Finanzas. Si un domiciliario no escribió en las últimas 24 horas y no tiene los avisos de la app, WhatsApp no deja escribirle y queda en el registro del bot.

Código: `packages/shared/src/domain/courier-day-report.ts` (el texto y el 10 %), `packages/shared/src/db/courier-day-report.ts` (los totales, la hora y la jornada ya enviada, en `settings.courier_day_report`), `/api/settlement/day-report` y la tarjeta `CourierReportHourCard` en el portal y `apps/bot/src/bot/courier-day-report.ts` (el envío).

### Activación (la primera vez)

Cuando un domiciliario real nuevo escribe su primer «hola», antes de conectarlo el bot:

1. Le pide la **autorización de datos y GPS** (Ley 1581 de 2012), con botones y el enlace a la política de tratamiento de datos del portal (`/tratamiento-de-datos`). Queda guardada en `courier_profiles` (`gps_consent_at`).
2. Le manda el **video guía**, si está cargado, y sus datos de Traccar Client: su identificador y la URL del servidor, cada uno en su línea para copiarlo. El identificador se genera ahí si la central no lo había generado en Flota.
3. Le pide tocar **«✅ Listo, verificar»**: comprueba en vivo que ya llega su señal GPS y, si llega, lo deja activo (`onboarding_completed_at`). Si no, le dice qué revisar y puede volver a intentarlo.

La activación corre solo para quien no la ha completado y **no tiene una ubicación reciente**: a un domiciliario que ya reporta GPS sin haber dado la autorización no se le pide. Por eso, si se le configura Traccar antes de la salida, la app se apaga y se espera a que el sistema borre su ubicación (24 horas sin reportar). En staging el consentimiento trae además **«Solo pruebas»**, para quien solo va a controlar motos simuladas. Código: `apps/bot/src/bot/courier-onboarding.ts`.

### Mensaje 1: al asignar

Lleva solo lo necesario para ir a recoger:

- Lugar de recogida, con detalles (local, entrada).
- A qué hora está listo.
- Waze hacia el lugar de recogida.
- Si recoge en un restaurante donde tiene un pendiente: «♻️ Aprovecha y devuelve el datáfono en Donde Lucho» o «Aprovecha y paga en Donde Lucho». Lo hace en la misma vuelta.
- **Lo que cobra por el domicilio:** «💵 *Tu domicilio:* $ 6.000, te lo paga el restaurante», el precio que aceptó el restaurante (`trips.delivery_fee`). Va aparte del cobro al cliente, y por eso un pedido ya pagado dice «Ya está pagado: al cliente no le cobres». Un encargo lo lleva igual, con el precio que le puso la central.
- Barrio de destino y cobro, para que sepa antes de salir si necesita base o datáfono. Si el restaurante dijo que el cliente paga con tarjeta («datáfono», «lleve datáfono», «paga con tarjeta»), le dice «💳 El cliente paga con tarjeta» y **«Pide el datáfono en el restaurante»**; antes eso se leía como «ya pagado» y le decía que no cobrara. Al restaurante no se le pregunta el método de pago: solo se usa si lo dice.

Botones, las tres formas de recoger (WhatsApp permite máximo 3):

| Botón | Qué hace |
|---|---|
| 📦 Recogí | Lo normal |
| 💳 Llevo datáfono | Recogí, y se lleva el datáfono del restaurante |
| 💵 Quedé debiendo | Recogí, y no pudo pagar la comida |

Las tres cuentan como «Recogí» y le llega el mensaje 2. Las otras dos además crean un **pendiente de regreso** (ver abajo). «Voy en camino» ya no va en el mensaje 1: lo marca el GPS, o lo que escriba («voy», «ok»), y el recordatorio de salida sí lo trae.

### Mensaje 2: al tocar «Recogí»

Lleva lo necesario para entregar:

- Dirección, torre y apartamento.
- Cliente y teléfono.
- Indicaciones.
- Waze hacia la entrega. Si la dirección no tiene punto en el mapa (la aprobó la central), no hay enlace: va una línea que lo dice y que pregunte a la central si tiene dudas. La misma línea va en el mensaje 1. Sin punto, el GPS no marca la llegada a la entrega: valen los botones.

Si la recogida la marcó el GPS, no alcanzó a tocar los botones del datáfono o la plata: el mensaje 2 le pregunta «¿Te llevaste el datáfono o quedaste debiendo la comida? Escríbeme «llevo datáfono» o «quedé debiendo».».

Tres botones (WhatsApp permite máximo 3, con títulos de 20 caracteres):

| Botón | Entrega |
|---|---|
| ✅ Entregado | Al cliente |
| 🏢 En portería | En portería |
| Cliente no contesta | Ver «Cliente no contesta» |

El servicio **termina al marcar la entrega**: ya no se decide aquí si vuelve y no existe el estado «Volviendo». Si tiene que volver al restaurante, eso es un pendiente aparte, que no lo deja ocupado.

Portería va como opción aparte y no dentro de «entregado», porque es lo que el restaurante necesita saber para avisarle a su cliente. Si hay plata por cobrar (efectivo o datáfono), «🏢 En portería» no se ofrece: en portería no hay a quién cobrarle. Si igual lo marca (un botón de un mensaje viejo, o escrito), no se da por entregado: «⚠️ El A-12 es por cobrar ($ 27.000): no lo dejes en portería sin recibir la plata. Cuando el cliente te pague, toca «✅ Entregado».» (`collectsOnDelivery`; A-12, 10/12).

Los botones ya enviados de la lista anterior siguen sirviendo: «Entregado, vuelvo» y «En portería, vuelvo» solo marcan la entrega, y un «Ya volví» viejo no hace nada.

### Tocar un botón no tiene respuesta

Tocar un botón no se cobra y el toque queda visible en su chat, pero eso no le confirma que quedó registrado. Por eso, al terminar el servicio se le responde «✅ A-08 terminado.», salvo que ya le haya llegado otro pedido, que le sirve de confirmación. No se le dice que quedó libre, porque puede llevar otro. «Voy en camino» no tiene respuesta: es el paso de menos riesgo.

Los pasos se pueden saltar: elegir una entrega también cuenta como recogido, y «Recogí» también cuenta como «Voy en camino». Un botón olvidado no daña el flujo.

Lo que escriba también sirve: «voy», «ya recogí» y «lo dejé en portería» hacen lo mismo que el botón. Ante la duda, sigue aplicando la regla de novedades de [BOT.md](BOT.md).

## Lo que escribe el domiciliario

Lo normal es que no escriba: los botones bastan. Cuando escribe, el bot clasifica el mensaje (`apps/bot/src/services/openai/courier.ts`):

| Mensaje | Qué pasa |
|---|---|
| «Ok», «voy», «ya lo vi», «listo», 👍 con un pedido sin confirmar | Cuenta como «Voy en camino» (el más viejo sin confirmar) |
| «Ya recogí», «entregado», «lo dejé en portería» | Lo mismo que el botón, si solo hay un pedido al que le aplique. Lo demás sigue a la clasificación |
| «Recogí, llevo datáfono», «quedé debiendo en Donde Lucho», «ya devolví el datáfono», «ya le pagué a Donde Lucho» | Declara o cierra un pendiente de regreso, en cualquier momento, también después de entregar. Si no se sabe de qué restaurante, se le pregunta. «No llevo datáfono» o un mensaje largo no cuentan y siguen a la clasificación |
| «Ok», «voy», «ya recogí», «listo» sin nada por confirmar | Nada: no se responde |
| «Mándame la dirección», «la ficha» | Se le reenvía la ficha |
| Novedad: «me accidenté», «no puedo ir», «el cliente no baja», «cancelo» | Queda **en emergencia** (rojo en Flota: no se le asigna nada más, conserva lo que lleva), su chat pasa a la central con el motivo, y se le responde «Recibido. La central ya te contacta». Ante la duda, se trata como novedad |
| Escribe estando desconectado y sin viajes | Queda conectado |

**Paga con tarjeta:** «datáfono», «lleve datáfono», «paga con tarjeta» o «tarjeta» sin decir que ya está pagado se leen como pago con datáfono (`metodoPago: "datafono"`, corregido en código con `fixPaymentMethod` aunque el modelo lo lea como transferencia), y el mensaje 1 le dice al motorizado «Pide el datáfono en el restaurante». Al restaurante no se le pregunta el método de pago.

Qué hace la central con una novedad: [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md).

## Pendientes de regreso

Después de entregar, a veces tiene que volver al restaurante:

- **Datáfono:** el cliente pagó con tarjeta y él lleva la máquina del restaurante, que la necesita de vuelta.
- **Plata:** no pudo pagar la comida al recogerla y le quedó debiendo al restaurante, que acepta que pague más tarde, incluso al final del día.
- **Pedido:** cancelaron un pedido que ya había recogido (por ejemplo, el cliente no lo recibió) y tiene que devolver la comida. Este no lo declara él: lo crea el sistema al cancelar, va siempre en su ruta («Devuelve el pedido en Donde Lucho») y se cierra con «✅ Ya lo devolví» (ver «Cliente que no contesta»).

La agencia no maneja las bases ni la plata de los domiciliarios: **decirlo es responsabilidad del domiciliario**, y el sistema lleva esos pendientes y se los muestra a la central. No se registran montos: solo quién, a quién, por qué y desde cuándo. Tabla `return_debts`; las reglas están en `packages/shared/src/domain/return-debts.ts` y lo de la base en `packages/shared/src/db/return-debts.ts`.

**Declararlo.** Al recoger, con «💳 Llevo datáfono» o «💵 Quedé debiendo». También por texto, en cualquier momento, incluso después de entregar: «recogí, llevo datáfono», «quedé debiendo en Donde Lucho», «le debo a La Brasa». El restaurante sale del nombre que escribió o, si no dijo ninguno, de que lo que lleva sea de uno solo; con varios posibles se le pregunta cuál. Un pedido declara cada motivo una sola vez: un doble toque no crea otro.

**Cerrarlo.** Al entregar ese pedido le llega, junto con el «✅ A-08 terminado.» si aplica:

| Motivo | Mensaje | Botón |
|---|---|---|
| Datáfono | 💳 Devuelve el datáfono en Donde Lucho (A-07). | ✅ Ya lo devolví |
| Plata | 💵 Quedó anotado que le debes a Donde Lucho (A-07). | ✅ Ya pagué |

También lo cierra por texto («ya devolví el datáfono», «ya le pagué a Donde Lucho») o lo cierra la central. Un datáfono de un pedido que todavía lleva no lo puede cerrar él: lo sigue usando.

**Agrupados.** Los del mismo domiciliario, restaurante y motivo van juntos («A-07 y A-08») y se cierran juntos.

**En el portal: Pendientes.** Los abiertos, por domiciliario, restaurante y motivo, con sus pedidos y hace cuánto, y el historial de los cerrados en los últimos 7 días con quién los cerró y cuándo. La central puede:

- **Registrar pendiente**, cuando el domiciliario no lo declaró y el restaurante reclama: domiciliario, motivo y el código del pedido o el restaurante.
- **Mandar ya:** le escribe «📢 Pasa por Donde Lucho a devolver el datáfono» (o «a pagar lo que quedaste debiendo»), con el botón que lo cierra.
- **Resuelto:** cierra el grupo y pasa al historial con su nombre.

En Flota, la tarjeta del domiciliario muestra los que tiene («💳 Datáfono», «💵 Plata»), con enlace a Pendientes.

**Aviso del datáfono.** Si un datáfono lleva 30 minutos afuera desde que se entregó su pedido (uno registrado sin pedido, desde que se registró), a la central le llega una alerta al celular, «Datáfono sin devolver · Donde Lucho». Los minutos se cambian en Pendientes (`settings.bot_config.datafonoAlertMinutes`). Solo avisa la demora: no cambia a quién se le asignan pedidos. La plata no tiene aviso, porque se puede pagar al final del día.

**Cuándo vuelve** (#60). Un domiciliario con pendientes sigue recibiendo pedidos, y el algoritmo ya no supone que vuelve a recogida después de cada entrega: solo cuentan los regresos reales, como paradas de su ruta.

| Motivo | Demanda baja | Demanda alta |
|---|---|---|
| Datáfono | Vuelve apenas entregue lo que lleva, antes de recoger en otro restaurante | Se puede aplazar: los pedidos nuevos pueden ir antes, pero el regreso sigue en su ruta |
| Plata | Al quedar libre le llega «💵 Aprovecha: pasa por Donde Lucho a pagar (A-07). Cuando lo hagas, toca «Ya pagué».», con el botón, y la parada entra en su ruta. Si mientras va le asignan un pedido, sigue en la ruta | Nunca entra en la ruta: sigue rodando |

Nunca vuelve con la comida de otro cliente encima, salvo que el regreso sea al mismo restaurante donde va a recoger. Si entra un pedido de un restaurante donde tiene un pendiente, tiene ventaja para ganarlo, pero no le gana a una moto mucho mejor ubicada. La demanda se mide en vivo (#59). Detalle y casos en [ALGORITMO.md](ALGORITMO.md), «Demanda» y «Regresos al restaurante».

«Mandar ya» con plata también la mete en la ruta: la central le pidió que fuera.

**Cuando el restaurante reclama o va a cerrar** (#61). Si el restaurante escribe pidiendo su plata o su datáfono («¿a qué hora me traen la plata?», «necesito el datáfono», «ya vamos a cerrar»):

- **Caso claro:** un solo domiciliario tiene un pendiente que coincide con ese restaurante, está conectado, no se le había avisado ya por un reclamo y puede ir (demanda baja, está libre, o el restaurante dijo que va a cerrar). El bot actúa solo:
  - Al domiciliario: «📢 Donde Lucho necesita su plata (A-07) (van a cerrar). Pasa apenas entregues lo que llevas. Cuando lo hagas, toca «Ya pagué».», y el regreso entra en su ruta.
  - Al restaurante: «Ya le avisamos a Juan, va para allá 🛵».
  - En Pendientes queda anotado «Reclamado a las 9:40, avisado automáticamente».
- **Cualquier otro caso** (deben varios domiciliarios, el que debe está ocupado con demanda alta sin cierre o desconectado, no hay ningún pendiente registrado, o el restaurante insiste después de haber avisado):
  - Al restaurante: «La central ya lo está gestionando» (sin pausar su bot para futuros pedidos).
  - A la central: alerta al celular y tarjeta en «Reclamos por atender» arriba de `/pendientes`, con «Mandar ya» (o «Registrar pendiente» si no existía) y «Lo resuelvo yo».
- **Antes del cierre del restaurante:** `closingDebtMinutes` (30 min por defecto) antes de la hora límite del restaurante, el tick le recuerda al domiciliario «⏰ Donde Lucho cierra pronto: pasa a devolver el datáfono / a pagar», con las mismas reglas del caso claro. Si llega la hora límite y todavía hay un **datáfono** afuera, le llega una alerta a la central («Datáfono afuera al cierre»); la **plata** puede quedar para el día siguiente sin alerta.

## Encargos

Un encargo es comprarle o traerle algo al restaurante («me compran un queso tajado en la salsamentaria», «me traes 30 envases»). El bot lo reconoce y lo pasa a la central ([BOT.md](BOT.md), «Encargos»), que lo acuerda con el restaurante y lo crea como viaje con su precio ([INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Encargos»). Es un viaje con código de la misma serie y de tipo distinto (`trips.kind = errand`), y su flujo es otro: **un solo mensaje con un solo botón**.

- **Lo asigna solo la central**, con el «Asignar» de siempre en Viajes. El engine nunca asigna un encargo ni lo cuenta en la demanda.
- **El mensaje** (`errandTicket` en `apps/bot/src/bot/notify.ts`) trae el código, el restaurante, lo que pidió tal cual (hasta 600 caracteres, para que quepa con el botón) y a dónde llevarlo, que es el mismo restaurante, con su enlace de Waze:

  ```
  🛍️ Carlos, tienes un encargo A-15

  Para: Burgers 77

  Lo que pidió: necesito que me compren un queso tajado en la salsamentaria

  Llévalo a: Burgers 77 · Cra 66 # 9-50

  💵 Tu domicilio: $ 8.000, te lo paga el restaurante.

  Ruta en Waze: https://waze.com/ul?ll=…

  Cuando lo entregues en el restaurante, toca «Entregado».
  ```

  Su único botón es **«✅ Entregado»** (el mismo id que el de un domicilio, `done:customer:finish:<id>`). No hay «Voy en camino», «Recogí», portería, «Cliente no contesta» ni segundo mensaje. Al restaurante le llega «🛵 Va Carlos con tu encargo A-15.».
- **En otra dirección.** Si la central creó el encargo a mano para entregar en otra parte, «Llévalo a» trae solo esa dirección y el mensaje termina en «Cuando lo entregues, toca «Entregado».» (ver [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Crear un encargo a mano»).
- **Los detalles** («es en la de la 25, pide factura») se los da la central por su chat en Conversaciones, y ahí mismo revisa que todo llegó bien. La foto que haya mandado el restaurante (el envase, por ejemplo) también se la reenvía la central por ahí: el bot todavía no la adjunta.
- **Ocupado mientras lo tiene.** Queda `busy` como con cualquier pedido, y el engine lo deja fuera de la foto de la flota hasta que toque «Entregado»: no le asigna nada más. La central sí puede asignarle algo a mano.
- **No le aplican** los recordatorios de «¿ya vas en camino?» o «ya está listo», la recogida o la llegada que marca el GPS, los botones o textos de datáfono y plata (un encargo no deja pendientes de regreso), la ruta numerada (el encargo no tiene paradas) ni las alertas de pedido bloqueado. «Ok» no cuenta como «Voy en camino» y «ya recogí» no aplica; escribir «entregado» sí lo cierra.
- **Al tocar «Entregado»** el viaje queda entregado y la moto libre, igual que con un pedido normal, y cuenta en Finanzas con el precio de la central. Al restaurante le llega «🛍️ Encargo A-15 entregado a las …» si la agencia tiene encendido `notifyRestaurantOnDelivery`.

En Viajes, la tarjeta lleva la marca **🛍️ Encargo**, muestra qué compra o trae en vez de la recogida, y su etiqueta es «Por asignar», «En el encargo · N min» o «Entregado». Nunca se pone en rojo.

## La ruta

Desde el 14/12 la ruta va **en un mensaje aparte**, no al principio de cada mensaje: así no se pierde entre los datos del pedido.

```
🧭 Tu ruta recomendada

1️⃣ Entrega A-07 (San Fernando)
⬇️
2️⃣ Recoge A-08 en Donde Lucho · lista a las 18:28
⬇️
3️⃣ Entrega A-08 (El Peñón)
⬇️
4️⃣ Devuelve el datáfono en La Brasa

Hazla en este orden. Si cambia, te la mandamos otra vez.
```

- Sale después del mensaje del pedido, cuando con lo que ya se le avisó tiene dos o más cosas por hacer: dos pedidos, o un pedido y un regreso. Con un solo pedido no sale: el mensaje ya lo dice.
- En las recogidas va la hora a la que está lista la comida («lista a las 18:28» o «ya está lista»). No va una hora estimada de llegada a cada parada.
- Se manda otra vez, como **«🔄 Tu ruta actualizada»**, solo si entra una parada nueva o cambia el orden. Que avance (entregó, recogió) no la manda: `couriers.route_sent_stops` guarda las paradas de la última que se le mandó (`sendCourierRoute` en `apps/bot/src/bot/notify.ts`; el texto, `routeMessage` en `domain/route.ts`).
- Solo muestra los pedidos que ya se le avisaron (ver «El pedido en el momento justo»).
- **Devolverse con comida encima es una sugerencia, no una orden.** Si la ruta pone la recogida del pedido nuevo antes de entregar lo que ya lleva (el engine solo lo hace si a ese cliente le cuesta 4 min o menos, [ALGORITMO.md](ALGORITMO.md), «Rutas sin vueltas raras»), la ficha del pedido nuevo le dice por qué: «💡 *Sugerencia de ruta:* este pedido es del mismo restaurante donde recogiste A-07 y ya está listo. Te conviene devolverte por él y entregar los dos seguidos: A-07 llega unos 3 min después. Si ya estás por entregar A-07, entrégalo primero y luego vienes.»
- Es el mismo orden que ve la central en Flota (la tarjeta de cada moto), en el mapa de Viajes al tocar la moto y en el mapa del simulador: el del último plan del engine, con los regresos nuevos donde corresponden a la demanda (`courierRoutesFor`, `packages/shared/src/db/courier-route.ts`). La central ve también los pedidos que todavía no se le avisaron.

### El pedido en el momento justo

Si la ruta lo pone a **entregar otro pedido antes de recoger** el nuevo (en serie: recoge 1, entrega 1, recoge 2, entrega 2), el pedido 2 queda asignado pero **no se le manda todavía** (`assignments.notified_at` nulo). En su lugar le llega una línea:

> 📌 Después de entregar A-07 tienes otro pedido cerca: te lo mandamos apenas termines. No te desconectes

El tick (`sendDeferredTickets`) se lo manda cuando ya no tiene entregas antes de esa recogida (entregó la anterior), o antes si ya le toca salir: cuando falta para que la comida esté lista menos que el viaje desde la parada anterior (línea recta × 1,3 a 25 km/h) más 5 min. Sin hora de listo se le manda de una vez.

Si la ruta es **recoge 1, recoge 2, entrega 1, entrega 2**, el pedido 2 se le manda de una vez, con la ruta.

- **En la app no hay momento justo:** el pedido aparece en su ruta desde que se asigna (suena como cualquier pedido nuevo), y desde ahí puede reordenar la ruta o cancelarlo. Solo el mensaje de WhatsApp espera (`knownCourierRoute`, que arma el mensaje de la ruta).
- Al restaurante se le dice quién va desde que se asigna, como siempre.
- Si la central se lo quita o lo cancela antes de avisarle, a la moto no se le dice nada; los cambios del restaurante le llegan ya en el pedido.
- La alerta de «no ha dicho que va» cuenta desde que se le avisó, no desde que se asignó; mientras el pedido no es su siguiente parada no suena.
- Si al asignar el bot falló antes de mandar el pedido, el tick se lo manda en la siguiente vuelta.

**Al desplegar** (migración `0020`), lo que estaba en «Volviendo» se dio por terminado sin crear pendientes, porque no se sabía por qué volvía; si un restaurante reclama, la central lo registra a mano.

## Aviso al restaurante

Sale al marcar la entrega, con la hora real. Reemplaza el «entregado» de hoy, así que no suma mensajes.

| Caso | Mensaje |
|---|---|
| Al cliente | 📦 Pedido B-12 entregado a las 19:40 ✅ |
| En portería | 📦 Pedido B-12 quedó en portería a las 19:40 ✅ Para Laura Méndez, torre 4 apto 302. Ya puedes avisarle al cliente. |

El aviso de portería sale siempre, aunque la agencia haya apagado `notifyRestaurantOnDelivery`: es el que el restaurante necesita para actuar.

## Estados en el portal

Cada tarjeta de Viajes y cada domiciliario en Flota muestran una etiqueta con el tiempo que lleva en ese estado. Se dice «recogida» y no «restaurante», porque no todo servicio se recoge en un restaurante.

| Etiqueta | Cuándo | Origen |
|---|---|---|
| Por asignar | Sin moto | — |
| Sin leer | Asignado y WhatsApp no ha avisado que lo leyó | Asignación |
| Leído | Lo leyó, pero no ha tocado «Voy en camino» | Aviso de lectura de WhatsApp |
| Va a recoger | Tocó «Voy en camino» | Botón |
| Llevando el pedido | Tocó «Recogí» (o uno de los botones del datáfono o la plata). Con la app, solo así; a quien sigue por WhatsApp también se lo marca el GPS al irse del restaurante | Botón (o GPS, sin la app) |
| Entregado | Entregó al cliente | Botón |
| En portería | Lo dejó en portería | Botón |
| Cancelado | Se canceló | Central o restaurante |
| En punto de recogida | Entró a la zona de recogida | GPS |
| En punto de entrega | Entró a la zona de entrega | GPS |

Algunos domiciliarios tienen desactivada la confirmación de lectura, así que «Sin leer» no prueba que no lo haya visto.

**Estados en Flota:** **Gris** (desconectado): recién agregado o desconectado; se conecta escribiéndole al bot. **Verde**: libre. **Amarillo**: en un viaje. **Rojo** (emergencia): la marca la central desde Flota o la pone una novedad; no recibe pedidos, su bot queda pausado y su chat fijado arriba en Conversaciones. Al quitarla vuelve el bot y queda libre, o en viaje si todavía lleva algo

## Recordatorios

Solo salen si hacen falta, y cada uno se envía una vez por asignación. La alerta del portal no gasta mensajes.

| Si falta | Cuándo | Qué pasa |
|---|---|---|
| «Voy en camino» | Lo último entre 3 min desde la asignación y 10 min antes de que esté listo | Recordatorio citando el mensaje 1 |
| «Voy en camino» | 3 min después del recordatorio | Alerta en rojo en el portal |
| «Recogí» | 10 min después de la hora de listo | Alerta en el portal y un recordatorio: «El pedido B-12 ya está listo en…» |
| Devolver el datáfono | 30 min desde que se entregó el pedido; se cambia en Pendientes | Alerta al celular de la central |
| Marcar la entrega | 30 min después de «Recogí» (por confirmar con el cliente, [PLAN](PLAN.md)) | Solo alerta en el portal |

No se cuenta solo desde la asignación porque se puede asignar aunque la comida tarde 30 minutos, y eso daría alarmas falsas. Los tiempos van en `settings.bot_config` y están por confirmar con el cliente ([PLAN](PLAN.md), «Preguntas para el cliente»).

## GPS con Traccar

La ubicación en vivo llega de la app gratuita Traccar Client en el celular del domiciliario, no de WhatsApp: su API no admite ubicación en vivo. El receptor es `/api/gps` y la detección de llegadas, `apps/bot/src/bot/gps.ts`.

| Con GPS | Qué cambia |
|---|---|
| No ha salido hacia la recogida | Alerta sin depender del botón |
| Se acerca a la recogida | Cuenta como «Voy en camino» |
| Llegó a la recogida | Etiqueta «En punto de recogida» |
| Salió de la recogida tras estar un rato, con la comida lista | Cuenta como «Recogí» y le llega el mensaje 2, si no lo había tocado |
| Llegó a la entrega | Etiqueta «En punto de entrega», si la dirección tiene coordenadas |
| Se fue sin marcar la entrega | Alerta a la central |

**El botón de entrega se queda.** Llegar no prueba que se entregó, ni dice si quedó en portería. Los demás botones siguen de respaldo por si falla la señal.

La app se configura una vez por celular (identificador, URL del servidor y ajustes): [OPERACION.md](OPERACION.md), «Conectar a un domiciliario al GPS». La autorización de datos la pide el bot en la activación (abajo).

El receptor acepta los tres formatos de Traccar Client: los datos en la URL, en el cuerpo del POST (la versión nueva de la app) o en JSON (`apps/bot/src/bot/gps-report.ts`). Un reporte que no se puede leer, de un identificador desconocido o de una moto quitada de la flota, se responde con 200 y se descarta; uno con más de 100 m de error (`accuracy`) tampoco se guarda, algo común bajo techo: la app muestra «Upload response 200» aunque no se haya guardado nada, así que la prueba de que llegó es verlo «En vivo» en Flota.

**En vivo, quieto y sin señal.** El turno y la señal GPS se muestran por separado en Flota (issue #53). Una sola regla para todo el sistema (`NO_SIGNAL_MS` y `STILL_NO_SIGNAL_MS` en `packages/shared/src/domain/gps.ts`):

| Estado | Cuándo | Qué pasa |
|---|---|---|
| En vivo | Reportó en movimiento hace menos de 30 s (o sin dato de quietud) | Se ve con el color de su estado en Flota y en el mapa de Viajes; el algoritmo la puede elegir |
| Quieto | El último reporte marcó que la moto está detenida (`locationMoving = false`) y reportó hace menos de 3 min | Sigue disponible para el algoritmo; en la tarjeta muestra «Quieto» con la hora del último reporte para aguantar el latido en reposo (~60–105 s) sin falsos «Sin señal» |
| Sin señal | Tiene posición, pero venció su ventana (30 s en movimiento / 3 min quieto) | Flota y el mapa de Viajes la muestran gris con la hora de su última ubicación; el algoritmo la excluye («sin GPS»). Vuelve sola con el siguiente reporte |
| Sin ubicación | Nunca reportó, o su posición ya se borró (a las 24 h) | «GPS sin configurar» solo si no tiene identificador; si lo tiene, «Sin señal · Sin reportes en las últimas 24 h», y cuenta como sin señal arriba de Flota |

- Perder la señal no cambia nada en la base: el portal lo calcula con su propio reloj, y lo ve en unos segundos.
- **Si una moto conectada pierde el GPS**, a los 5 minutos sin reporte (`GPS_LOST_NOTICE_MS`) el bot le escribe una vez: «📍 Alejandra, no nos está llegando tu ubicación desde las 17:43. Revisa que Traccar Client esté abierto y en *Start*, y que tengas datos o señal.», más por qué importa (sin pedidos: «los pedidos se les asignan a otras motos»; con pedidos: «sigue con lo que llevas normal, pero no te podemos asignar pedidos nuevos»). Si la señal vuelve y se pierde otra vez, se le escribe de nuevo. Solo mientras algún restaurante esté recibiendo pedidos, y si lleva pedidos también suena «Sin GPS» en el celular de la central (`noticeLostGps` en `apps/bot/src/bot/notify.ts`). Antes nadie le avisaba (Alejandra, 10/12).
- Si el reloj del celular está a menos de un minuto del del servidor, la posición se guarda con la hora del servidor: un celular unos segundos atrasado no parpadea entre «en vivo» y «sin señal». Un reporte que el celular guardó sin conexión y envía tarde conserva su hora: esa posición ya es vieja.
- Arriba de Flota se muestran por separado las conectadas y el estado de GPS (`en vivo` / `quieto`, `fuera de turno con GPS`, `sin señal`, `sin configurar`). Flota es solo la lista: el mapa vive en Viajes (abajo).

**El mapa de Viajes** (#188). En Viajes, el botón **Mapa**, en la fila de la barra de demanda, abre el mapa ahí mismo, en lugar del tablero; se cierra con el mismo botón, con la ✕ o con Escape. En el celular va de borde a borde hasta la barra de abajo. Es solo para ver: no asigna ni cambia nada.

- Salen solo las motos **en turno con posición**, con el color de su estado (`lib/courier-status.ts`, el mismo de Flota): verde libre, amarillo en viaje, rojo emergencia y gris punteado sin señal. Las de fuera de turno no salen. Cada una lleva sus iniciales, cuántos pedidos lleva si son dos o más, y una flecha hacia su primera parada. Arriba, cuántas hay de cada color.
- Los **pedidos sin moto** son un punto naranja pequeño, sin texto, en su restaurante y debajo de las motos; los que quedan cerca en pantalla se juntan en un solo punto, un poco más grande. Abajo a la izquierda, «N sin moto» los oculta o los muestra.
- **Al tocar una moto:** su foto (o sus iniciales), su nombre, su estado, los pedidos que lleva con su fase y sus paradas en el orden en que le llegan por WhatsApp (`courierRoute`), con la ruta dibujada desde donde está. Los restaurantes son un cuadrado morado con cubiertos y las entregas un círculo blanco con bandera, numerados en ese orden. Las demás motos se aclaran. Tocar otra moto o el mapa quita la ruta.
- **Costo cero:** el mapa es de OpenStreetMap y la ruta por calle sale del OSRM propio (`GET /api/couriers/:id/ruta`, que la pide solo al tocar la moto). Si OSRM no responde, la ruta va punteada en línea recta entre las paradas y la ficha lo dice. Nunca llama a Google.
- **Liviano:** con el mapa cerrado, Viajes no descarga Leaflet, los mosaicos ni el código del mapa. Abierto, las motos llegan con los viajes en la misma llamada de siempre (`/api/trips?motos=1`, que el tablero ya repite con cada cambio, también con cada reporte de GPS): no hay otra consulta que se repita aparte. La ruta se vuelve a pedir solo si cambia lo que lleva la moto elegida.
- **No se guarda el recorrido.** Solo la última posición de cada moto, y se borra a las 24 horas sin reportar. De cada entrega queda además la última parada antes de marcar «Entregado», como el punto de esa dirección ([DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «Las entregas confirman el punto»); el aviso de privacidad lo dice desde la versión 2026-12-v2 («El punto de cada entrega»); a las evaluaciones del algoritmo de más de un día se les quitan las posiciones de las motos. Las horas de cada servicio (llegó, recogió, entregó) se guardan con el pedido, como siempre.

**En staging, motos reales y simuladas a la vez.** Una moto con número real e identificador de GPS es una moto real («📡»): no controla motos simuladas y no recibe pedidos del simulador ni del algoritmo, que en staging solo asigna a las simuladas. Se le da un viaje de prueba desde el mapa del simulador, o a mano desde Viajes ([OPERACION.md](OPERACION.md), «Simulador»). En producción no hay simulador: todas son reales.

Para probar en local, `npm run bot:gps` mueve motos de ejemplo y reporta por la misma ruta.

## Probar en staging: el simulador

Con `SIMULATOR_ENABLED=1`, staging tiene motos simuladas que el algoritmo asigna en modo `auto` y que se mueven solas, reportando por `/api/gps` como lo hará Traccar. Los estados por ubicación los marca `gps.ts` con esas posiciones; ni el simulador ni el mapa los calculan. Cada número de prueba de Flota recibe por WhatsApp los mensajes de una moto simulada y toca sus botones, que entran por el mismo código de `handleCourier`. Las motos sin número marcan solas la entrega, por el mismo camino, y una parte (configurable) deja en portería, reporta un cliente que no contesta o declara un pendiente de regreso (datáfono o plata), que cierra sola unos 10 minutos después de entregar.

Cómo se enciende y se usa: [OPERACION.md](OPERACION.md), «Simulador».

## Cliente que no contesta

La lista de entrega también trae «Cliente no contesta». Al tocarlo:

1. **Al domiciliario:** «Listo 👍 Ya le avisamos a la central. Espera ahí: la central te dice qué hacer. Si el cliente sale, marca la entrega.», con los botones de entrega. Mientras espera no recibe pedidos nuevos.
2. **A la central:** alerta urgente al celular (🚨 «Cliente no contesta · A-07», ver [INTERVENCION-MANUAL](INTERVENCION-MANUAL.md), «Alertas al celular») y el pedido sale marcado en Viajes. **Al restaurante el bot no le escribe**: la central habla con él y decide.
3. **Si el cliente sale**, el domiciliario marca la entrega como siempre. Si el restaurante le escribe al bot «ya contestó», «ya sale» o «ya baja», el bot se lo pasa a la moto («el restaurante habló con el cliente y ya sale») (`routeCustomerComing` en `apps/bot/src/bot/trip-updates.ts`).
4. **Si no lo recibe**, la central cancela el pedido en Viajes con el motivo **«El cliente no recibió el pedido»**, que ya viene elegido. Se cobra el domicilio por regla (la moto ya salió) y la central lo puede cambiar.
   - Al restaurante, si se deja marcado: «❌ Tu pedido A-07 quedó cancelado. Motivo: el cliente no recibió el pedido. Como el domiciliario ya había salido, se cobra el domicilio: $7.000.»
   - Al domiciliario: «❌ *Cancelaron el A-07*: el cliente no recibió el pedido. 📦 Devuelve el pedido en Donde Lucho apenas puedas y cobra el domicilio: $7.000. Cuando lo entregues, toca «Ya lo devolví» 👇», con el botón **«✅ Ya lo devolví»**.
   - Queda el pendiente de regreso **«Pedido»** (ver «Pendientes de regreso»). Si al recoger había tocado «Quedé debiendo», ese pendiente de plata se cierra: la comida vuelve al restaurante y ya no la debe. Si se llevó el datáfono, el mensaje dice «Devuelve el pedido y el datáfono» y un solo regreso cierra los dos.

Ya no hay espera automática: el sistema no da el pedido por no entregado al pasar los minutos, lo decide la central.

## Cuando la central interviene

- Un pedido pendiente se puede asignar a mano, con la lista de motos ordenada por cuántos pedidos llevan y a qué distancia están.
- Un pedido se puede pasar a otra moto o dejar que se asigne solo **siempre, mientras no esté entregado**, esté recogido o no (14/12: por WhatsApp, sin botón «Recogí», el GPS marca la recogida solo y antes eso trababa la reasignación). La moto anterior recibe un aviso; si ya lo llevaba recogido, el aviso le dice que espere la indicación de la central.
- Si se desconecta una moto desde Flota, lo que no ha recogido se asigna de nuevo y termina lo que ya lleva.
- Un encargo lo asigna siempre la central, y se puede pasar a otra moto mientras no se haya entregado (ver «Encargos»).

## Riesgos

- **Que no toquen los botones.** Un estado mal marcado es peor que no tenerlo. Por eso se puede saltar pasos, se prueba primero con pocos y se miden los servicios que cierra la central a mano.
- **Ventana de 24 horas.** Meta solo deja escribirle a quien nos escribió en las últimas 24 horas. Un domiciliario que lleva más tiempo sin escribir no recibe el mensaje 1: por eso escribe «activo» al empezar el turno, y un envío que Meta no entrega queda marcado con ⚠️ en su chat del portal.
- **Pedidos múltiples.** Los mensajes siguen siendo por viaje; con varias paradas, la ruta va en un mensaje aparte y los pedidos en serie llegan en su momento (ver «La ruta»). Dos pedidos del mismo restaurante son dos mensajes.
- **GPS en la calle.** Ya reporta desde celulares reales, pero falta medir el error de las llegadas en conjuntos y zonas densas ([PLAN](PLAN.md), «Después de salir»). Los 50 metros de llegada (`gpsArrivalMeters`, 75 para contar que se fue; antes 100 y 150) y el minuto de permanencia (`gpsDwellSeconds`) son una propuesta.
