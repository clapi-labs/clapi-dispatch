# Flujo del domiciliario y estados del servicio

Plan acordado para guiar al domiciliario por WhatsApp, saber en qué va cada servicio y avisar cuando un pedido queda en portería. Estado: **fases 1 a 5 construidas y funcionando en staging con el simulador** (motos simuladas y números de prueba que reciben sus mensajes). Falta la fase 0 y probar con domiciliarios y celulares reales ([PLAN.md](PLAN.md) D-1).

## Objetivo

- Que el domiciliario se organice solo desde WhatsApp, con la información justa en cada momento.
- Que Williams vea en el portal en qué va cada servicio, sin tener que llamar.
- Que el restaurante sepa cuándo se entregó de verdad y si quedó en portería, para avisarle a su cliente.
- Gastar los menos mensajes posibles por servicio.

La agencia nunca le escribe al cliente final. Con él hablan el restaurante y, si hace falta, el domiciliario por teléfono.

## Hoy y por qué se cambia

El viaje está «en ruta» desde que se asigna hasta el final. Solo se guarda «Vi el pedido» y «Terminé el servicio», y este último significa a la vez «entregué» y «quedé libre». Eso causa lo siguiente:

- Si toca «Terminé» al entregar y aún debe volver al restaurante, puede salirle otro pedido.
- Si lo toca al volver, el restaurante recibe «entregado» tarde y con esa hora.
- Williams no sabe si ya recogió, si va a entregar o si está volviendo.
- Nadie se entera de que un pedido quedó en portería.
- El motor cree que toda moto ocupada aún debe recoger (`apps/bot/src/dispatch/engine-request.ts`).

## El flujo nuevo

### Conectar y terminar el turno

- **Conectarse:** al escribir «hola» (o cualquier mensaje cuando está desconectado y sin pedidos), pasa a disponible en Flota y recibe el saludo con el recordatorio «Para desconectarte escribe desactivado.».
- **Terminar el turno:** al escribir «desactivado» (sin importar mayúsculas, tildes ni signos, o variantes directas como «desactivar» o «me desactivo»):
  - Si no tiene pedidos abiertos, pasa a desconectado en Flota al instante, deja de recibir pedidos y recibe «Quedaste desconectado. Para volver escribe hola.». El GPS no se apaga ni cambia.
  - Si todavía tiene pedidos abiertos (asignados, en camino o encima), sigue conectado y recibe «Termina primero lo que llevas y vuelve a escribir desactivado.». Si tiene una urgencia, escribe la novedad como siempre y la central resuelve.
  - Si ya estaba desconectado, sigue desconectado y recibe «Ya estabas desconectado. Para volver escribe hola.».
  - La central conserva la opción de desconectar una moto desde Flota en cualquier momento.
- **Quitado de la flota:** desconectar no es quitar. Si la central lo quita (Flota, «Quitar de la flota»), le llega «…la central te quitó de la flota: desde ya no te llegan servicios. Si quieres volver, escríbeme Hola y le aviso a la central». Si después escribe, el bot no lo toma por un restaurante nuevo: le responde que ya no está en la flota y su chat pasa a la central con el motivo «Quitado de la flota: … pide volver» y la alerta «🛵 Quiere volver a la flota». Volver no es automático: la central decide. Si lo agrega de nuevo en Flota con el mismo número, se reactiva su misma ficha (historial, vehículo, consentimiento y GPS) y su chat vuelve al bot; queda desconectado hasta que escriba «hola». Si ese número ahora es de un restaurante registrado, se atiende como restaurante.

### Mensaje 1: al asignar

Lleva solo lo necesario para ir a recoger:

- Lugar de recogida, con detalles (local, entrada).
- A qué hora está listo.
- Waze hacia el lugar de recogida.
- Si recoge en un restaurante donde tiene un pendiente: «♻️ Aprovecha y devuelve el datáfono en Donde Lucho» o «Aprovecha y paga en Donde Lucho». Lo hace en la misma vuelta.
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

Portería va como opción aparte y no dentro de «entregado», porque ese es el problema que tiene Williams: hoy no le avisan cuándo un pedido queda ahí.

Los botones ya enviados de la lista anterior siguen sirviendo: «Entregado, vuelvo» y «En portería, vuelvo» solo marcan la entrega, y un «Ya volví» viejo no hace nada.

### Tocar un botón no tiene respuesta

Tocar un botón no se cobra y el toque queda visible en su chat, pero eso no le confirma que quedó registrado. Por eso, al terminar el servicio se le responde «✅ A-08 terminado.», salvo que ya le haya llegado otro pedido, que le sirve de confirmación. No se le dice que quedó libre, porque puede llevar otro. «Voy en camino» no tiene respuesta: es el paso de menos riesgo.

Los pasos se pueden saltar: elegir una entrega también cuenta como recogido, y «Recogí» también cuenta como «Voy en camino». Un botón olvidado no daña el flujo.

Lo que escriba también sirve: «voy», «ya recogí» y «lo dejé en portería» hacen lo mismo que el botón. Ante la duda, sigue aplicando la regla de novedades de [BOT.md](BOT.md).

## Pendientes de regreso

Después de entregar, a veces tiene que volver al restaurante:

- **Datáfono:** el cliente pagó con tarjeta y él lleva la máquina del restaurante, que la necesita de vuelta.
- **Plata:** no pudo pagar la comida al recogerla y le quedó debiendo al restaurante, que acepta que pague más tarde, incluso al final del día.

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
  - Al restaurante: «La central ya lo está gestionando 🙏» (sin pausar su bot para futuros pedidos).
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

  Ruta en Waze: https://waze.com/ul?ll=…

  Cuando lo entregues en el restaurante, toca «Entregado».
  ```

  Su único botón es **«✅ Entregado»** (el mismo id que el de un domicilio, `done:customer:finish:<id>`). No hay «Voy en camino», «Recogí», portería, «Cliente no contesta» ni segundo mensaje. Al restaurante le llega «🛵 Va Carlos con tu encargo A-15.».
- **Los detalles** («es en la de la 25, pide factura») se los da la central por su chat en Conversaciones, y ahí mismo revisa que todo llegó bien. La foto que haya mandado el restaurante (el envase, por ejemplo) también se la reenvía la central por ahí: el bot todavía no la adjunta.
- **Ocupado mientras lo tiene.** Queda `busy` como con cualquier pedido, y el engine lo deja fuera de la foto de la flota hasta que toque «Entregado»: no le asigna nada más. La central sí puede asignarle algo a mano.
- **No le aplican** los recordatorios de «¿ya vas en camino?» o «ya está listo», la recogida o la llegada que marca el GPS, los botones o textos de datáfono y plata (un encargo no deja pendientes de regreso), la ruta numerada (el encargo no tiene paradas) ni las alertas de pedido bloqueado. «Ok» no cuenta como «Voy en camino» y «ya recogí» no aplica; escribir «entregado» sí lo cierra.
- **Al tocar «Entregado»** el viaje queda entregado y la moto libre, igual que con un pedido normal, y cuenta en Finanzas con el precio de la central. Al restaurante le llega «🛍️ Encargo A-15 entregado a las …» si la agencia tiene encendido `notifyRestaurantOnDelivery`.

En Viajes, la tarjeta lleva la marca **🛍️ Encargo**, muestra qué compra o trae en vez de la recogida, y su etiqueta es «Por asignar», «En el encargo · N min» o «Entregado». Nunca se pone en rojo.

## La ruta en los mensajes

Con dos o más paradas pendientes, regresos incluidos, **cada mensaje que ya se le manda empieza con su ruta numerada**, con lo que sigue marcado:

```
🧭 Tu ruta:
1. ➡️ Entrega A-07 (San Fernando)
2. Recoge A-08 en Donde Lucho
3. Entrega A-08 (El Peñón)
4. Devuelve el datáfono en La Brasa
```

- Con un solo pedido y nada más («Recoge A-07 → Entrega A-07») no se muestra: el mensaje ya lo dice. Sale desde dos cosas por hacer: dos pedidos, o un pedido y un regreso («Entrega A-07 → Devuelve el datáfono»).
- Va en los mensajes 1 y 2, los recordatorios, el «terminado», los de los pendientes, el cliente que no contesta y los avisos de cambios. **Ningún mensaje se manda solo para mostrar la ruta.**
- Si le asignan otro pedido, el mensaje de ese pedido trae la ruta nueva.
- **Devolverse con comida encima es una sugerencia, no una orden.** Si la ruta pone la recogida del pedido nuevo antes de entregar lo que ya lleva (el engine solo lo hace si a ese cliente le cuesta 4 min o menos, [ALGORITMO.md](ALGORITMO.md), «Rutas sin vueltas raras»), la ficha del pedido nuevo le dice por qué: «💡 *Sugerencia de ruta:* este pedido es del mismo restaurante donde recogiste A-07 y ya está listo. Te conviene devolverte por él y entregar los dos seguidos: A-07 llega unos 3 min después. Si ya estás por entregar A-07, entrégalo primero y luego vienes.»
- Después de cada entrega, la ruta va en el «✅ A-07 terminado.» si ese mensaje sale (`confirmDeliveryToCourier`). Si no sale, no se manda otro: la verá en el siguiente.
- Es el mismo orden que ve la central en Flota (la tarjeta de cada moto) y el mapa del simulador: el del último plan del engine, con los regresos nuevos donde corresponden a la demanda (`courierRoutesFor`, `packages/shared/src/db/courier-route.ts`; el formato, en `domain/route.ts`).

**Al desplegar** (migración `0020`), lo que estaba en «Volviendo» se dio por terminado sin crear pendientes, porque no se sabía por qué volvía; si un restaurante reclama, la central lo registra a mano.

## Aviso al restaurante

Sale al marcar la entrega, con la hora real. Reemplaza el «entregado» de hoy, así que no suma mensajes.

| Caso | Mensaje |
|---|---|
| Al cliente | 📦 Pedido B-12 entregado a las 7:40 p. m. ✅ |
| En portería | 📦 Pedido B-12 quedó en portería a las 7:40 p. m. ✅ Para Laura Méndez, torre 4 apto 302. Ya puedes avisarle al cliente. |

El aviso de portería sale siempre, aunque la agencia haya apagado `notifyRestaurantOnDelivery`: es el que el restaurante necesita para actuar.

## Estados en el portal

Cada tarjeta de Viajes y cada domiciliario en Flota muestran una etiqueta con el tiempo que lleva en ese estado. Se dice «recogida» y no «restaurante», porque no todo servicio se recoge en un restaurante.

| Etiqueta | Cuándo | Origen |
|---|---|---|
| Por asignar | Sin moto | Ya existe |
| Sin leer | Asignado y WhatsApp no ha avisado que lo leyó | Asignación |
| Leído | Lo leyó, pero no ha tocado «Voy en camino» | Aviso de lectura de WhatsApp |
| Va a recoger | Tocó «Voy en camino» | Botón |
| Llevando el pedido | Tocó «Recogí» (o uno de los botones del datáfono o la plata) | Botón |
| Entregado | Entregó al cliente | Botón |
| En portería | Lo dejó en portería | Botón |
| Cancelado | Se canceló | Ya existe |
| En punto de recogida | Entró a la zona de recogida | GPS, fase 5 |
| En punto de entrega | Entró a la zona de entrega | GPS, fase 5 |

Algunos domiciliarios tienen desactivada la confirmación de lectura, así que «Sin leer» no prueba que no lo haya visto.

## Recordatorios

Solo salen si hacen falta, y cada uno se envía una vez por asignación. La alerta del portal no gasta mensajes.

| Si falta | Cuándo | Qué pasa |
|---|---|---|
| «Voy en camino» | Lo último entre 3 min desde la asignación y 10 min antes de que esté listo | Recordatorio citando el mensaje 1 |
| «Voy en camino» | 3 min después del recordatorio | Alerta en rojo en el portal |
| «Recogí» | 10 min después de la hora de listo | Alerta en el portal y un recordatorio: «El pedido B-12 ya está listo en…» |
| Devolver el datáfono | 30 min desde que se entregó el pedido; se cambia en Pendientes | Alerta al celular de la central |
| Marcar la entrega | 30 min después de «Recogí» (por confirmar con Williams) | Solo alerta en el portal |

No se cuenta solo desde la asignación porque se puede asignar aunque la comida tarde 30 minutos, y eso daría alarmas falsas. Los tiempos son una propuesta y van en `settings.bot_config`.

## Mensajes por servicio

Meta cobra solo lo que enviamos: lo que escribe o toca el usuario no se cobra. Hay 1.000 mensajes de servicio gratis al mes por número, y luego unos US$0,0008 cada uno en Colombia (por confirmar en la tabla oficial).

| A quién | Mensaje | Cantidad |
|---|---|---|
| Restaurante | Cotización | 1 |
| Restaurante | Confirmación | 1 |
| Restaurante | Entregado o en portería | 1 |
| Domiciliario | Mensajes 1 y 2 | 2 |
| Domiciliario | Terminado, salvo que ya le haya llegado otro pedido | 1 |
| **Total** | | **6** |

Un encargo gasta menos: al restaurante, «Le paso tu encargo…», la confirmación, quién va y el entregado; al domiciliario, un solo mensaje y el «terminado». Más lo que la central escriba en los dos chats.

Suman uno más cada uno de estos casos:

- Pedir un dato que faltaba.
- Avisar quién va, si no había moto libre.
- Un recordatorio.
- Cerrar un pendiente de regreso, si declaró uno (le llega al entregar), y cada «Mandar ya» de la central.
- «Aprovecha: pasa por X a pagar», una vez por pendiente, si queda libre con demanda baja y no le llegó ya al entregar.
- Una consulta del restaurante.
- Cada mensaje de Williams desde el portal.

## Fases

### Fase 0: antes de construir

1. Confirmar el método de pago en la cuenta de Meta. Sin él, Meta dejó de entregar los mensajes de servicio desde el 1 de octubre de 2026.
2. Confirmar la tarifa de Colombia en la tabla oficial de Meta.
3. Probar en un celular real:
   - Si «Recogí» sigue activo después de tocar «Voy en camino». Si se desactiva, se enciende `pickupButtonAfterGoing`: «Recogí» sale en un mensaje aparte y suma uno por servicio.
   - Si la lista es cómoda desde la moto. Si no lo es, hay que definir otra opción con 3 botones.
4. Resolver con Williams las preguntas de abajo.

### Fase 1: datos y etiqueta en el portal

- Migración `0012`: nuevas columnas en `assignments`.
  - `read_at`, `picked_up_at`, `delivery_place` (`customer` o `gate`), `return_started_at`, `finished_at`, `pickup_reminder_at`. Los viajes anteriores no se reescriben: sin `return_started_at` cuentan como cerrados.
  - `seen_at` pasa a significar «Voy en camino», para no perder las métricas de Flota.
  - Debe aplicarse antes de desplegar el bot, porque `assignments` se lee con `select()`.
- Al reasignar, limpiar también las columnas nuevas (`bindCourier` en `trip-lifecycle.ts`).
- Separar `completeTrip` en dos pasos:
  - **Entregar:** el viaje pasa a `delivered` y guarda la hora y el lugar. Así el arqueo cuenta bien, porque ya lee `status` y `deliveredAt`.
  - **Terminar:** guarda `finished_at` y libera la moto, solo si no le queda otro viaje abierto. Hoy la libera aunque lleve otro.
- Cambiar lo que considera activo un viaje, para incluir a quien va de regreso (`openTripCondition`): `activeTrips` del bot, `apps/bot/src/dispatch/engine.ts` y el tablero.
- Una función común en `packages/shared` calcula el estado a partir de esas horas.
- Portal: etiqueta en `TripCard` y en Flota. Un servicio de regreso sigue en la columna de en ruta.
- Portal: el botón «Entregado» pregunta dónde quedó y si el domiciliario sigue ocupado. Revisar también el camino que marca entregado en `apps/portal/src/db/queries/trips.ts`.
- Dejar de usar `requiresCashReturn`: no se puede deducir el regreso del método de pago, y hoy nada lo usa.

### Fase 2: mensajes y botones

- Partir `courierTicket` en mensaje 1 y mensaje 2. La ficha que se reenvía depende de la fase.
- Waze hacia la recogida: coordenadas o, si no hay, la dirección escrita.
- Agregar `sendList` en `apps/bot/src/services/whatsapp/client.ts`. `normalize.ts` ya recibe las respuestas de lista.
- Nuevos botones en `handleCourier`. Los botones `seen:` y `deliver:` ya enviados siguen funcionando: el primero cuenta como «Voy en camino» y el segundo como «Entregado, terminé».
- Reconocer lo que escribe. Hoy «ya recogí» y «ya llegué» se ignoran.
- Nuevo aviso de portería al restaurante, y «¿ya llegó?» responde con la hora real y el lugar.
- Las indicaciones mezclan datos como «billete de 100 mil». Se repiten en los dos mensajes hasta separarlas.
- Probar primero con 2 o 3 domiciliarios.

### Fase 3: recordatorios y lectura

- Procesar los avisos de estado de Meta, que hoy `normalize.ts` descarta: `read` llena `read_at` y `failed` queda registrado y visible para la central.
- Adaptar `remindUnseen` y agregar el recordatorio de recogida.
- Nuevas alertas del portal.
- Corregir `bot:mensajes` para que cuente también los mensajes de Williams.

### Fase 4: algoritmo

- `engine-request.ts` envía las paradas reales: sin recogida si ya recogió, sin entrega si ya entregó.
- Nueva parada para el regreso. La parada `V` no sirve: significa devolver un pedido no entregado y saca a la moto de la evaluación.
- Las motos deben estar ocupadas siempre: quien está entregando o volviendo puede recibir otro pedido. El motor cuenta el peor caso, el regreso a recogida después de cada entrega, porque solo se sabe al entregar (`asumirRegreso`).
- Aplica con `settings.engine_config.mode = "auto"`, que es el valor por defecto y como está staging con el simulador.
- «Recogí» y la entrega quedan como datos del contrato, en [ALGORITMO.md](ALGORITMO.md) y [CONTRATO-BOT-DESPACHO.md](CONTRATO-BOT-DESPACHO.md).

### Fase 5: GPS con Traccar

El receptor (`/api/gps`), la detección de llegadas (`apps/bot/src/bot/gps.ts`) y lo que ve la central (issue #42) ya están; falta probarlo con celulares reales. WhatsApp no sirve para esto, porque su API no admite ubicación en vivo.

| Con GPS | Qué cambia |
|---|---|
| No ha salido hacia la recogida | Alerta sin depender del botón |
| Se acerca a la recogida | Cuenta como «Voy en camino» |
| Llegó a la recogida | Etiqueta «En punto de recogida» |
| Salió de la recogida tras estar un rato, con la comida lista | Cuenta como «Recogí» y le llega el mensaje 2, si no lo había tocado |
| Llegó a la entrega | Etiqueta «En punto de entrega», si la dirección tiene coordenadas |
| Se fue sin marcar la entrega | Alerta a Williams |

**El botón de entrega se queda.** Llegar no prueba que se entregó, ni dice si quedó en portería. Los demás botones siguen de respaldo por si falla la señal.

Requisitos:

- Instalar la app en cada celular, con la notificación permanente y el ahorro de batería desactivado.
- Autorización por escrito y tiempo de retención definido (Ley 1581 de 2012).

Cómo se configura cada celular, con [Traccar Client](https://www.traccar.org/client/):

1. En Flota, «Ver más», generar el identificador GPS del domiciliario y usar **Enviar por WhatsApp** para pasarle el ID y la URL en líneas separadas (si lleva más de 24 h sin escribir, pide que mande «hola» primero).
2. En la app: ese identificador y, como URL del servidor, `https://<host del bot>/api/gps`.
3. Precisión alta y reportar cada 10 segundos en movimiento, sin restricciones de batería para que reporte con pantalla apagada y en segundo plano.

El receptor acepta los tres formatos de Traccar Client: los datos en la URL, en el cuerpo del POST (la versión nueva de la app) o en JSON (`apps/bot/src/bot/gps-report.ts`). Un reporte que no se puede leer, o de un identificador desconocido, se responde con 200 y se descarta: la app muestra «Upload response 200» aunque no se haya guardado nada, así que la prueba de que llegó es verlo «En vivo» en Flota.

Paso a paso para conectar a un domiciliario: [OPERACION.md](OPERACION.md), «Conectar a un domiciliario al GPS». La guía corta y el video para que cada domiciliario instale la app solo, en Android y en iPhone, salen de la prueba con los celulares reales (issue #42, segunda parte).

**En vivo, quieto y sin señal.** El turno y la señal GPS se muestran por separado en Flota (issue #53). Una sola regla para todo el sistema (`NO_SIGNAL_MS` y `STILL_NO_SIGNAL_MS` en `packages/shared/src/domain/gps.ts`):

| Estado | Cuándo | Qué pasa |
|---|---|---|
| En vivo | Reportó en movimiento hace menos de 30 s (o sin dato de quietud) | Se ve verde/azul/rojo en Flota y en el mapa; el algoritmo la puede elegir |
| Quieto | El último reporte marcó que la moto está detenida (`locationMoving = false`) y reportó hace menos de 3 min | Sigue disponible para el algoritmo; en la tarjeta muestra «Quieto» con la hora del último reporte para aguantar el latido en reposo (~60–105 s) sin falsos «Sin señal» |
| Sin señal | Tiene posición, pero venció su ventana (30 s en movimiento / 3 min quieto) | Flota y el mapa la muestran gris con la hora de su última ubicación; el algoritmo la excluye («sin GPS»). Vuelve sola con el siguiente reporte |
| Sin ubicación | Nunca reportó, o su posición ya se borró | «GPS sin configurar» si no tiene identificador; si lo tiene, «Su celular no ha reportado» |

- Perder la señal no cambia nada en la base: el portal lo calcula con su propio reloj, y lo ve en unos segundos.
- Si el reloj del celular está a menos de un minuto del del servidor, la posición se guarda con la hora del servidor: un celular unos segundos atrasado no parpadea entre «en vivo» y «sin señal». Un reporte que el celular guardó sin conexión y envía tarde conserva su hora: esa posición ya es vieja.
- En Flota, **Mapa** muestra todas las motos que están reportando señal (incluso las desconectadas si dejaron la app prendida, en gris con borde verde «fuera de turno») y las que están en turno aunque hayan quedado sin señal; las desconectadas sin señal no salen en el mapa. Arriba de Flota se muestran por separado las conectadas y el estado de GPS (`en vivo` / `quieto`, `fuera de turno con GPS`, `sin señal`, `sin configurar`).
- **No se guarda el recorrido.** Solo la última posición de cada moto, y se borra a las 24 horas sin reportar; a las evaluaciones del algoritmo de más de un día se les quitan las posiciones de las motos. Las horas de cada servicio (llegó, recogió, entregó) se guardan con el pedido, como siempre.

**En staging, motos reales y simuladas a la vez.** Una moto con número real e identificador de GPS es una moto real («📡»): no controla motos simuladas y no recibe pedidos del simulador ni del algoritmo, que en staging solo asigna a las simuladas. Se le da un viaje de prueba desde el mapa del simulador, o a mano desde Viajes ([OPERACION.md](OPERACION.md), «Simulador»). En producción no hay simulador: todas son reales.

Para probar en local, `npm run bot:gps` mueve motos de ejemplo y reporta por la misma ruta.

### Probar en staging: el simulador

Con `SIMULATOR_ENABLED=1`, staging tiene motos simuladas que el algoritmo asigna en modo `auto` y que se mueven solas, reportando por `/api/gps` como lo hará Traccar. Los estados por ubicación los marca `gps.ts` con esas posiciones; ni el simulador ni el mapa los calculan. Cada número de prueba de Flota recibe por WhatsApp los mensajes de una moto simulada y toca sus botones, que entran por el mismo código de `handleCourier`. Las motos sin número marcan solas la entrega, por el mismo camino, y una parte (configurable) deja en portería, reporta un cliente que no contesta o declara un pendiente de regreso (datáfono o plata), que cierra sola unos 10 minutos después de entregar.

Cómo se enciende y se usa: [OPERACION.md](OPERACION.md), «Simulador».

### Cliente que no contesta

La lista de entrega también trae «Cliente no contesta». El domiciliario espera hasta 10 minutos (`customerWaitMinutes`) sin recibir pedidos, y el restaurante recibe el aviso para contactar al cliente, porque la agencia nunca le escribe. Si el restaurante logra hablar con su cliente y escribe «ya contestó», «ya sale» o «ya baja», el bot se lo pasa a la moto («el restaurante habló con el cliente y ya sale») y la espera vuelve a contar desde ahí; si la espera ya se había cumplido y la moto va de regreso, el chat pasa a la central para decidir si vuelve (`routeCustomerComing` en `apps/bot/src/bot/trip-updates.ts`). Si el cliente sale, marca la entrega. Si no, le llega «Devolví el pedido», el restaurante se entera y, al tocarlo, el viaje se cancela. Hoy un pedido devuelto no suma al arqueo.

### Cuando la central interviene

- Un pedido pendiente se puede asignar a mano, con la lista de motos ordenada por cuántos pedidos llevan y a qué distancia están.
- Un pedido sin recoger se puede pasar a otra moto o dejar que se asigne solo. La moto anterior recibe un aviso.
- Si se desconecta una moto desde Flota, lo que no ha recogido se asigna de nuevo y termina lo que ya lleva.
- Un encargo lo asigna siempre la central, y se puede pasar a otra moto mientras no se haya entregado (ver «Encargos»).

## Preguntas para Williams

1. ¿Qué tan seguido vuelven al restaurante por el datáfono o la plata? ¿Le sirven los 30 minutos del aviso del datáfono?
2. ¿Cuántos pedidos puede llevar a la vez una moto? El motor usa 3 en pico (demanda alta) y 2 en valle (demanda baja), y el de valle sigue sin confirmar. El modo ya no depende de la hora ([ALGORITMO.md](ALGORITMO.md), «Demanda»).
3. ¿A los cuántos minutos alertar si no marca la entrega?
4. ¿Los tiempos de los recordatorios le sirven?
5. ¿El aviso de portería dice lo que el restaurante necesita?
6. Si el cliente nunca contestó y el pedido se devuelve, ¿se le cobra el domicilio al restaurante? ¿Se le paga al domiciliario?
7. ¿El restaurante necesita saber quién va? Con el algoritmo suele ser un mensaje más por servicio; se apaga con `notifyRestaurantOnAssign`.

## Riesgos

- **Que no toquen los botones.** Un estado mal marcado es peor que no tenerlo. Por eso se puede saltar pasos, se prueba primero con pocos y se miden los servicios cerrados por Williams.
- **Ventana de 24 horas.** Meta solo deja escribirle a quien nos escribió en las últimas 24 horas. Un domiciliario que lleva más tiempo sin escribir no recibe el mensaje 1, y por eso la fase 3 registra los fallos.
- **Pedidos múltiples.** Los mensajes siguen siendo por viaje; con varias paradas, cada uno empieza con la ruta (ver «La ruta en los mensajes»). Dos pedidos del mismo restaurante son dos mensajes.
- **GPS en la calle.** Solo se ha probado con posiciones simuladas: falta medir el error real en conjuntos y zonas densas. Los 100 metros de llegada (`gpsArrivalMeters`) y el minuto de permanencia (`gpsDwellSeconds`) son una propuesta.
