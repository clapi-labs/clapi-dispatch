# Bot

Cómo funciona la conversación del bot por WhatsApp y hacia dónde va. La relación con el despacho (quién asigna la moto) está en [`CONTRATO-BOT-DESPACHO.md`](CONTRATO-BOT-DESPACHO.md).

## Principio: núcleo común, configuración por agencia

El sistema sirve a cualquier agencia de domicilios, no solo al primer cliente. Lo que varía entre agencias se configura; el núcleo es el mismo y funciona igual para todas.

| Núcleo (igual para todas) | Configurable por agencia |
|---|---|
| Flujo: dirección → cotización → confirmación → viaje → despacho → avisos | Qué datos son obligatorios para confirmar un pedido |
| Restaurante reconocido por su número y su nombre | Textos y tono de los mensajes |
| Geocodificación una vez por dirección | Tabla de precios por km |
| Cotización por distancia | Zona de servicio (ciudad, límites del mapa) |
| Contrato con el despacho | Cuándo se escala a un asesor |

Regla para construir: si algo solo aplica a un cliente, va a la configuración, no al código del flujo.

## Flujo básico (lo primero que se construye)

El restaurante ya está registrado: por su número se conoce su nombre, su dirección y sus coordenadas de recogida.

1. **Todo empieza con una dirección de entrega.** Cotizar o pedir, siempre llega una dirección. Si el mensaje no la trae, se le pide; si es solo un saludo, se le pregunta para dónde es el servicio (ver «Saludo suelto» en las decisiones).
2. **Siempre se cotiza primero.** Con la dirección se geocodifica una vez y se calcula la distancia desde el restaurante. La respuesta depende de lo que quiere el restaurante (el modelo lo dice en `intencion`):
   - **Mientras falten datos** (pide el servicio con solo la dirección o un pin, o solo pregunta el precio): el precio y, debajo, una pregunta normal con todo lo que falta. **Sin botón**: confirmar sin los datos no pide ninguna moto.
     ```
     Serían $ 15.000 hasta Conjunto Residencial Los Almendros 🛵

     Para pedir la moto, ¿me pasas el nombre y el teléfono del cliente, la torre y el apartamento y en cuánto tiempo está listo?
     ```
     Si solo falta el tiempo: «¿En cuánto tiempo está listo el pedido?». La torre y el apto se piden en un conjunto o edificio (ver «Datos obligatorios»). Con varias entregas, una línea por cada una que le falte algo («• Valle del Lili: el teléfono del cliente»). De una foto, primero lo que leyó («Esto leí en la imagen 👇») y después el precio y la pregunta. Si manda parte, «Anotado ✅» y lo que sigue faltando; si su mensaje no trae nada de eso («ahí están los datos»), no se repite lo mismo: «No encuentro en cuánto tiempo está listo en lo que me enviaste 🙏 ¿Me lo dices?». Si solo preguntó el precio («¿cuánto a Valle del Lili?»), empieza con «Hasta Valle del Lili el domicilio vale…» y a un «gracias» u «ok» no se le responde; si pregunta por otra dirección es otra cotización, no un segundo domicilio. Un pin después de un precio es un pedido aparte.
   - **Con el pedido completo:** lo que entendió («Esto entendí del pedido 👇»: dirección, cliente, tiempo, indicaciones), el precio, «¿Confirmo el servicio?» y el botón **«Confirmar servicio»** («Confirmar los N» con varias).
3. **Al confirmar** (el botón, «sí», «dale») se crea un viaje por entrega y se despacha. Vale solo si confirma el pedido completo tal como se le mostró: mandar los datos o el tiempo no confirma, y si corrige algo se le muestra de nuevo cómo quedó.
4. **Despacho y avisos:** el restaurante siempre recibe la confirmación apenas confirma, haya moto libre o no: «✅ Servicio motorizado confirmado para el pedido B-12 · $7.000. 🛵 Va Wilians. El domiciliario estará ahí en 10 - 15 minutos» (solo el nombre, nunca el teléfono), y el motorizado su ficha. El tiempo lleva un margen implícito por tráfico (mayor en hora pico, 11:30–14:00 y 18:00–21:00) que no se le dice; el despacho busca que la moto llegue justo cuando la comida esté lista, así que por lo general llega antes. Si pasa de 15 minutos por nosotros (motos ocupadas o la más cercana viene lejos), se piden excusas y se dice la razón; si es porque la comida tarda más, «para cuando esté lista». Sin moto libre, cuando el despacho la asigna llega solo «🛵 Pedido B-12: va Wilians». Lo calcula `estimatePickup` en `apps/bot/src/bot/status.ts`.
5. **Motorizado:** recibe la información por partes ([FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md)). El primer mensaje lleva solo lo necesario para ir a recoger, con los botones **«Voy en camino»** y **«Recogí»** (también vale responder «ok», «voy», 👍). Al tocar «Recogí» le llega la dirección, el cliente y una lista para marcar la entrega: «Entregado, terminé», «Entregado, vuelvo», «En portería, terminé» o «En portería, vuelvo». Si vuelve, le llega el botón «Ya volví». Tocar un botón no se cobra: «Voy en camino» no tiene respuesta y al terminar se le confirma, salvo que ya le haya llegado otro pedido. Si no sale a tiempo, el bot se lo recuerda una vez citando el mensaje, y si sigue igual el viaje sale en rojo en el tablero para que la central lo llame o le pase el pedido a otra moto; pasarlo a otra moto lo decide una persona. En Flota, cada motorizado muestra en qué va y cuánto tarda en salir en promedio. Los tiempos se cambian en `settings.bot_config`. No acepta ni rechaza: si no puede, lo escribe (ver «Motorizados»).

Datos obligatorios por defecto: **dirección de entrega**, **nombre del cliente**, **teléfono del cliente** y **tiempo de preparación**. Además, para toda agencia: si la dirección es un conjunto, unidad o edificio, **torre y apartamento** (o número de casa). El teléfono se guarda en los 10 dígitos del celular, sin el +57; si no da 10 dígitos, se marca ❓ para que el restaurante lo confirme.

Un pedido perfecto trae todo en un mensaje y sale sin preguntas:

```
Carrera 80 #40-120, Comuna 17, Cali, Valle del Cauca, Colombia . Apto 401 torre C
+57 300 5550101
Laura Méndez
en 10
```

**El cobro no es asunto de la agencia.** Cuánto se le cobra al cliente, si ya pagó o si paga en efectivo es entre el restaurante, el cliente y el motorizado: no se exige ni se liquida. Si el restaurante lo dice, va informativo en la ficha. Los motorizados manejan su propia plata y su base.

**Imágenes:** un pedido puede llegar como foto o captura. Se lee con el modelo (visión) junto con el texto que la acompañe; si no se puede abrir, se le pide que lo escriba. En el chat de prueba: `/imagen <ruta> [texto]`.

**Lo leído se confirma antes de pedir la moto.** Si el pedido vino en una imagen, o el modelo no está seguro de algún dato (letra borrosa, un celular con dígitos de menos, «Cra 15 o 16»), la cotización empieza con lo que entendió («Esto leí en la imagen 👇»: dirección, cliente, teléfono, cobro, tiempo, notas) y marca con ❓ lo dudoso. El restaurante confirma con el botón o escribe el dato correcto. Con cada corrección se le muestra de nuevo cómo quedó, y la duda de ese dato desaparece. Confirmar acepta el precio y los datos. Todo pedido completo muestra el resumen antes de pedir la moto, sin ❓ si nada es dudoso, para que el restaurante vea cómo quedó separado y que las indicaciones van para el domiciliario («📝 Para el domiciliario: …»).

**Reconocer al restaurante.** El bot reconoce al restaurante por su número y su nombre (tabla `restaurants`) y asume su dirección y coordenadas de recogida, sin volver a geocodificar. El nombre es el que dice en el mensaje o, si no dice ninguno, el de su perfil de WhatsApp. Lo decide `domain/restaurant-identity.ts`:

| Número | Nombre | Qué hace el bot |
| --- | --- | --- |
| Registrado | Coincide, no viene o solo es el perfil (suele ser personal) | Lo atiende como ese restaurante |
| Registrado | Dice en el mensaje ser otro | Pregunta una vez «¿Hablo con Donde Lucho?». Solo un «no» pasa a la central. No crea ni renombra nada |
| De un domiciliario que la central quitó de la flota | Cualquiera | No pide. Recibe «Ya no estás en la flota… Le avisé a la central que quieres volver» y el chat pasa a la central con el motivo «Quitado de la flota: … pide volver» (docs/FLUJO-DOMICILIARIO.md, «Quitado de la flota») |
| No registrado (o restaurante inactivo) | Cualquiera | No pide. Recibe un solo aviso («Te transferiré con un asesor…») y el chat pasa a la central con el motivo «Número no registrado». El bot no le contesta nada más ni gasta OpenAI en él |

**Números no registrados.** Cualquiera puede escribirle al número de la agencia, y un pedido confirmado despacha una moto de verdad: por eso solo piden los restaurantes registrados (issue #32). La central decide qué hacer con el chat: si es un restaurante que va a trabajar con la agencia, lo agrega en **Restaurantes** con ese número y devuelve el chat al bot; si no, lo deja como está y el bot sigue callado. Un restaurante registrado sin número tampoco se reconoce solo por el nombre: la central le agrega el número. Lo decide `bot/intake.ts` (`holdUnknownNumber`), antes de esperar o llamar a OpenAI.

Los nombres se comparan sin mayúsculas, tildes, orden ni palabras genéricas («La Nona Pizzería» = «Pizzería La Nona»), sin gastar una llamada. Si no son iguales, el modelo da un puntaje de 0 a 1 y el código decide: hace falta 0.85 y 0.15 de ventaja sobre el segundo. Una palabra que distingue («El Paisa Express» y «El Paisa») deja el puntaje en 0.8 como máximo, diga lo que diga el modelo. Si OpenAI falla, gana el número; sin número, sigue como restaurante nuevo y lo intenta otra vez con el siguiente mensaje. Un nombre escrito como destino o referencia («domi para…», «al lado de…») no cuenta como identificación. Cada nombre se compara una vez por pedido. Al cambiar el prompt, el modelo o el umbral: `npm run bot:eval:restaurantes`.

**El número de una moto gana:** un número registrado en Flota nunca se trata como restaurante.

Los restaurantes se registran en el portal (**Restaurantes**) o a mano: `npm run restaurant:create`.

## La dirección: el formato lo pone la agencia

El cliente quiere sistematizar los datos: que el restaurante se acomode al formato de la agencia, no al revés. Para la dirección:

- **Calle, número y barrio** (o un lugar conocido: clínica, centro comercial). Si no se encuentra en el mapa (o el mapa no responde), el bot **le pregunta a la central** si la dirección es válida y cuánto vale: al restaurante le dice «Ya le pregunto a la central… te aviso en un momento», guarda el pedido como va y se calla en ese chat. En el portal, la conversación sale arriba con el panel de la consulta: el asesor marca «Es válida» con el valor del domicilio (y corrige la dirección si hace falta) o «No es válida». Al responder, el bot retoma: manda el precio con el botón de confirmar (y pide lo que falte), o le pide al restaurante la dirección con número completo y barrio, o la ubicación. Una dirección validada así no tiene coordenadas: el enlace de Waze busca por la dirección escrita, y el engine no puede asignarla (necesita coordenadas): la asigna la central a mano.
- **Si algo no cuadra, se le pregunta al restaurante.** Una dirección sin tipo de vía («la 42 con 83E-15»: ¿calle o carrera?), un celular sin 10 dígitos, dos nombres o teléfonos para el mismo cliente o un dato que cambia sin decir que es una corrección quedan como dudosos: el resumen los marca con ❓ y el restaurante confirma o corrige antes de pedir la moto.
- **Conjunto, unidad, edificio o condominio:** se exige **torre y apartamento** (o casa). El modelo marca `esConjunto` y guarda la torre y el apto en `detalleDireccion`, aparte de la dirección, para no volver a ubicar ni cotizar cuando llegan después. Si el modelo no lo marca pero la dirección dice «conjunto», «edificio», «torre», «bloque», «apto» o «unidad» sin el número de la puerta, el código lo pide igual (`looksLikeMultiUnit`).
- En la ficha sale `Calle 5 # 66-20, Edificio Torre Alta, El Refugio · Apto 1203`; el enlace de Waze usa solo la calle (o las coordenadas, si las hay).

**Precio por distancia.** El bot cobra lo de la tabla por km (menú **Tarifas** del portal). Ninguna zona cambia el precio. Sale igual con pin o con dirección escrita (las dos dan un punto en el mapa) y el restaurante solo ve el precio final. Un cambio en la tabla aplica desde la siguiente cotización; un pedido ya confirmado conserva su precio. No hay tarifa por defecto: sin la dirección ubicada en el mapa no se cotiza. Si Google no ubica la dirección de entrega o falla, el bot le pregunta el precio a la central (ver arriba); si no ubica la recogida de un restaurante nuevo por una falla de Google, el chat pasa a la central; si la tabla de rangos por km está vacía, también. Detalle y ubicación simulada para pruebas: [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md).

**Zonas de servicio.** La central marca en el mapa (menú **Zonas**) solo dónde sí hay domicilio. Con la entrega ubicada (pin o dirección escrita), antes de cotizar:

- **Dentro de una zona:** el pedido sigue normal.
- **Fuera, pero a 100 m o menos del borde de una:** el bot no decide solo. Al restaurante: «Déjame confirmar con la central si llegamos hasta Bochalema 🙏 Te aviso en un momento.» En el portal, la conversación sale arriba con el panel de la consulta: lo que vale por km, a cuántos metros de qué zona queda y **Sí, se hace** (con el precio de la tabla, que se puede cambiar) o **No se hace**. Si sí, el bot sigue: «Confirmé con la central: sí llegamos ✅» y el pedido con el botón de confirmar. Si no, «Qué pena, pero hasta Bochalema no manejamos domicilio 🙏» y esa entrega no se pide.
- **Fuera y más lejos:** «Qué pena, pero hasta Navarro no manejamos domicilio 🙏». No se crea el pedido; con varias entregas, siguen las demás.
- **Sin ninguna zona cargada:** como antes, sin restringir nada.

Cuenta solo dónde se entrega y las zonas son las mismas para todos los restaurantes. La frase «hasta esa dirección no manejamos domicilio» es la del cliente. Una entrega que la central validó a mano (el mapa no la ubicó) no tiene punto y no se revisa. Detalle: [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Zonas de servicio».

## Horario

Express recibe servicios desde una **hora de inicio** igual para todos (por defecto 10:00 a. m.) hasta la **hora límite** de cada restaurante. Si un restaurante no tiene una propia, o no está registrado, usa la **hora límite por defecto** (11:30 p. m.). Las tres se cambian en el portal, en **Restaurantes**: el horario general arriba y la hora de cada uno en su formulario. El bot las lee en cada mensaje, así que el cambio aplica desde el siguiente mensaje, sin redesplegar. Todas las horas son de Cali y valen igual todos los días.

- **Puede pasar la medianoche.** Una hora límite de 1:30 a. m. es la 1:30 de esa misma noche: se recibe de 10:00 a. m. a 1:29 a. m.
- **Fuera de horario no entran pedidos nuevos.** El bot responde «A esta hora ya no recibimos servicios para tu restaurante 🙏 Te esperamos mañana desde las 10:00 a. m.»; antes de abrir, en la mañana, dice «hoy» en vez de «mañana». No se crea el pedido y el chat **no** pasa a la central, ni siquiera si el mensaje es confuso, pide hablar con una persona o responde que no es el restaurante del número; la excepción es un restaurante con un pedido en curso, cuyo chat pasa a la central como siempre. El aviso no se repite si sigue escribiendo esa noche (`conversations.closed_notice_at`), pero sale otra vez si escribe en la mañana (desde las 5:00 a. m.) antes de abrir.
- **Recordatorio antes del cierre.** 10 minutos antes de su hora límite, quien tenga un pedido a medio armar de esa jornada recibe «⏰ Recibimos servicios hasta las 11:30 p. m. Confirma tu pedido antes de esa hora o ya no lo podremos recibir 🙏». Sale una sola vez por pedido y no le llega a quien solo preguntó un precio. Lo revisa el tick del worker (`apps/bot/src/bot/closing.ts`).
- **Pasada la hora límite, lo que no se confirmó ya no se recibe**, aunque haya empezado antes: el tick descarta el pedido a medio armar y, si el restaurante confirma, recibe el aviso de fuera de horario.
- **Lo que ya está creado sigue igual:** las consultas y los cambios sobre pedidos confirmados («¿ya llegó?», «se demora 5 más»), los mensajes y botones de los motorizados y lo que haga la central en el portal.
- Con la central al frente del chat (bot en pausa) no se envía recordatorio ni se descarta nada.
- **Horario por zona de entrega.** Dentro del horario del restaurante, una zona de servicio puede tener su propio horario («a Pance, de 11:00 a. m. a 9:00 p. m.»). Una entrega en una zona cerrada a esa hora no se toma: «Qué pena, a esta hora no puedo tomar ese domicilio 🙏 A Pance llegamos de 11:00 a. m. a 9:00 p. m.». Las demás entregas del pedido siguen. Se revisa también al confirmar, así que un precio dado antes del cierre de la zona ya no se pide después. Ver [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Horario por zona».

La regla está en `packages/shared/src/domain/service-hours.ts`, con sus pruebas (`npm test`).

## Mensajes por servicio

Cada mensaje que el bot envía cuesta (mensajes de servicio en Colombia: unos US$0,0008 cada uno pasados los 1.000 gratis al mes por número). La meta es el mínimo posible sin dejar de cumplir. Lo de base, en el mejor caso:

| A quién | Mensaje | Se puede apagar |
|---|---|---|
| Restaurante | Cotización (con lo que falte y el botón) | No |
| Restaurante | Servicio motorizado confirmado: quién va (solo el nombre; nunca el teléfono del domiciliario: la agencia es la intermediaria) | No |
| Restaurante | Quién va (solo si la moto se asigna después de confirmar) | Sí: `notifyRestaurantOnAssign` (apagado por defecto) |
| Restaurante | Entregado, con la hora real | Sí: `settings.bot_config.notifyRestaurantOnDelivery` (encendido). El de portería sale siempre |
| Motorizado | Mensaje 1: a dónde ir a recoger, con «Recogí», «Llevo datáfono» y «Quedé debiendo» | No |
| Motorizado | Mensaje 2: a dónde entregar, con «Entregado», «En portería» y «Cliente no contesta» | No |
| Motorizado | Cómo cerrar un pendiente de regreso («Devuelve el datáfono en…», «Quedó anotado que le debes a…»), solo si declaró uno; va junto con el «terminado» | No |
| Motorizado | Recordatorios si no sale o no recoge a tiempo (solo si hace falta) | Se ajustan en `settings.bot_config` |
| Motorizado | «A-08 terminado», salvo que ya le haya llegado otro pedido | Sí: `confirmDeliveryToCourier` (encendido) |

**Son seis mensajes por servicio** en el caso normal (cinco si con la entrega ya le llega otro pedido), con la configuración por defecto; cada recordatorio, pendiente de regreso o dato que falte suma uno. Lo que no se manda nunca: aceptar o rechazar el servicio, recordatorios de efectivo, reenviar la ficha cada vez que el motorizado escribe. El «leído» y el «escribiendo…» no se cobran.

Medirlo: `npm run bot:mensajes` (últimos 30 días) o `npm run bot:mensajes -- 2026-10-01`. Cuenta los del bot y los de la central. Da los mensajes a restaurantes y a motorizados, el promedio por servicio y el costo mensual estimado.

## Motorizados

Lo normal es que no escriban. Cuando escriben, el bot clasifica el mensaje (`apps/bot/src/services/openai/courier.ts`):

| Mensaje | Qué pasa |
|---|---|
| «Ok», «voy», «ya lo vi», «listo», 👍 con un pedido sin confirmar | Cuenta como «Voy en camino» (el más viejo sin confirmar) |
| «Ya recogí», «entregado», «lo dejé en portería» | Lo mismo que el botón, si solo hay un pedido al que le aplique. Lo demás sigue a la clasificación |
| «Recogí, llevo datáfono», «quedé debiendo en Donde Lucho», «ya devolví el datáfono», «ya le pagué a Donde Lucho» | Declara o cierra un pendiente de regreso, en cualquier momento, también después de entregar. Si no se sabe de qué restaurante, se le pregunta. «No llevo datáfono» o un mensaje largo no cuentan y siguen a la clasificación |
| «Ok», «voy», «ya recogí», «listo» sin nada por confirmar | Nada: no se responde |
| «Mándame la dirección», «la ficha» | Se le reenvía la ficha |
| Novedad: «me accidenté», «no puedo ir», «el cliente no baja», «cancelo» | Queda **en emergencia** (rojo en Flota: no se le asigna nada más, conserva lo que lleva), su chat pasa a la central con el motivo, y se le responde «Recibido 🙏 La central ya te contacta». Ante la duda, se trata como novedad |
| Estados en Flota | **Gris** (desconectado): recién agregado o desconectado; se conecta escribiéndole al bot. **Verde**: libre. **Amarillo**: en un viaje. **Rojo** (emergencia): la marca la central desde Flota o la pone una novedad; no recibe pedidos, su bot queda pausado y su chat fijado arriba en Conversaciones. Al quitarla vuelve el bot y queda libre, o en viaje si todavía lleva algo |
| Pausa general | Botón «Pausar operación» del portal (`settings.business`), por ejemplo por lluvia. El bot no le responde a nadie y no entran pedidos nuevos; lo que está en curso sigue (el despacho asigna los pendientes, salen los avisos y los botones del motorizado funcionan). En Conversaciones todos los chats se escriben directo, sin intervenir, y al reanudar vuelven al bot |
| Escribe estando desconectado y sin viajes | Queda conectado |

**Pendientes de regreso:** si se lleva el datáfono del restaurante o le queda debiendo la comida, lo declara él al recoger (o por texto). El servicio termina igual al entregar, el restaurante recibe la hora real y él sigue recibiendo pedidos; el pendiente queda aparte hasta que lo cierre él o la central. La agencia no lleva bases ni montos. Detalle en [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Pendientes de regreso».

**Paga con tarjeta:** «datáfono», «lleve datáfono», «paga con tarjeta» o «tarjeta» sin decir que ya está pagado se leen como pago con datáfono (`metodoPago: "datafono"`, corregido en código con `fixPaymentMethod` aunque el modelo lo lea como transferencia), y el mensaje 1 le dice al motorizado «Pide el datáfono en el restaurante». Al restaurante no se le pregunta el método de pago.

Qué hace la central con una novedad: [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md).

## Decisiones del flujo

| | Decisión |
|---|---|
| Confirmación | Botón «Confirmar servicio» o escrita («sí», «dale», «confirmo»), sobre el resumen del pedido completo. Dar los datos o el tiempo no confirma: completa el pedido y se le muestra el resumen |
| Tono | Corto con lo esencial: «Serían $6.000 hasta Valle del Lili 🛵» |
| Saludo del día (#121) | La primera respuesta del día a un restaurante (día de Cali, `America/Bogota`) va encabezada, en el mismo mensaje, por «¡Buenos días! / ¡Buenas tardes! / ¡Buenas noches! Gracias por confiar en Express Cali 🙌» (mañana hasta las 11:59, tarde hasta las 18:59, noche desde las 19:00). Es primera si nadie de nuestro lado (bot o central) le escribió desde la medianoche. Las siguientes del día no lo llevan. Lo lleva el primer mensaje que salga en ese turno, sea cual sea: la cotización, lo que falta, el estado o el aviso de que no han abierto (`bot/greeting.ts`, `inGreetingTurn` en `bot/messaging.ts`) |
| Saludo suelto | «Hola», «buenas tardes», «buenos días, ¿cómo va?» sin nada más: «¿Para dónde necesitas el servicio hoy? 🛵» (con el saludo del día si es el primero). No pasa por OpenAI, no suma intentos y no va a la central. Con un pedido a medio armar: «¡Hola! 🙌 Aquí sigo con tu pedido.», sin tocar el borrador |
| «¿Quién eres?» | «¿Quién eres?», «¿con quién hablo?», «¿eres un bot?», «¿qué es esto?»: «Soy un asistente implementado por Clapi Solutions… ¿En qué te puedo colaborar hoy?», sin OpenAI y sin la central. Si en el mismo mensaje pide un domicilio, se presenta (sin la pregunta del final) y sigue con el pedido. Si no lo pregunta, nunca sale |
| Textos de pruebas en producción | Con `SIMULATOR_ENABLED` apagado, ningún mensaje puede decir 🧪, «simulador», «número de prueba» ni «staging»: los únicos están en las ramas del simulador de `courier.ts`, lo comprueba `bot/production-texts.test.ts`, y `say` no envía uno así (queda en el hilo del portal con la advertencia) |
| Cobertura | Solo por las zonas de servicio marcadas en el portal ([DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Zonas de servicio»); sin tope fijo de km |
| Datos obligatorios | `settings.bot_config.requiredFields`; por defecto dirección de entrega, nombre y teléfono del cliente, y tiempo de preparación. Lo que falte se pide como un formato para llenar, junto al precio |
| Ubicación | Dirección escrita (se geocodifica una vez) o pin de WhatsApp (coordenadas exactas, sin costo) |
| Notas | Lo que no es un campo (con cuánto paga el cliente, qué lleva, puntos de referencia y cómo es el lugar) va en `trips.notes` y sale en la ficha del motorizado como «Indicaciones». Las referencias no van en la dirección (estorban al ubicarla) ni se resumen. La torre y el apto van en la dirección |
| Código del pedido | Una letra y dos cifras: `B-12`. El contador sube de 00 a 99 y al pasar de 99 cambia de letra y vuelve a 00 (A-99 → B-00); después de Z-99 vuelve a A-00. Se repite cada 2.600 pedidos, así que cuando el restaurante lo nombra se toma el más reciente de su conversación. Sale en todos los avisos, en la ficha y en el portal. Lo genera `packages/shared/src/db/trip-code.ts` con la secuencia cíclica `trip_code_seq` |
| Citar mensajes | Se cita el mensaje con los datos del pedido, para que al tocar la cita el restaurante llegue a ellos: la foto del ticket (con varias fotos, cada viaje la suya) o el texto con la dirección, nunca el «hola, un domi porfa» que llegó antes en la misma ráfaga (`dataMessageId` e `imageMessageIds` en `bot/turns.ts`). Mientras se arma el pedido, solo la primera respuesta lo cita; las que siguen van sin cita para no repetir. Los avisos que llegan después (la central, la confirmación del pedido, la asignación, la entrega) lo citan siempre. Cada mensaje guarda su wamid, su viaje y el mensaje que cita (`reply_to_wa_message_id`), para saber de qué pedido habla el restaurante cuando cita uno nuestro. El portal muestra la cita encima de la burbuja, como WhatsApp; tocarla lleva al mensaje citado |
| De qué pedido habla | El que citó; si no citó, el que nombra por su código («¿ya llegó el B-12?», «b12», «pedido B 12», «#B12»). Letra y cifras van pegadas o con guion; separadas por espacio solo después de «pedido» o «#», porque «a 20 minutos» no es un código |
| Varias entregas | Un pedido puede traer varias direcciones (dos clientes en un mensaje, o «y otro para…»). Se cotizan en un solo mensaje con el total (y, cuando están completas, el botón «Confirmar los N»), se confirman juntas y cada una sale en su propio viaje. Una corrección («perdón, el de Pance es…») reemplaza la dirección, no agrega otra. Los datos del cliente que llegan después de la dirección o del pin completan esa entrega, aunque el modelo los lea como otro pedido: el código junta una entrega de más con la misma dirección (o sin dirección) y sin un cliente distinto, y una puerta suelta («casa 14») va al detalle, no a la dirección. Antes de pedir la moto el restaurante puede quitar entregas («solo es 1», «el de Pance ya no va»): se le muestra cómo quedó y lo confirma; nunca se quitan todas |
| Cambios a un pedido creado | «Ya está listo», «se demora 5 más», «paga con 50», «es la torre 2 apto 301» cambian el pedido, no abren otro (la torre y el apto reemplazan los que hubiera en la dirección; la calle no cambia). Cuál: el que citó; si no citó y hay uno abierto, ese; con varios, se pregunta con botones. Se le avisa al motorizado citando su ficha. Cambiar la dirección de un pedido creado pasa a un asesor |
| Consultas | «¿Ya llegó?», «¿quién va?», «¿ya viene en camino?»: en qué va cada pedido, según su fase (solo el nombre del domiciliario): buscando moto; «Jhon ya tiene el pedido y va para allá» o «Jhon va en camino a recogerlo», con «Estará ahí en unos N minutos»; «ya está en el restaurante»; «ya lo recogió y va camino al cliente» (con los minutos si hay GPS reciente); «ya llegó donde el cliente»; el cliente no contesta; devolviéndolo; entregado a qué hora. **Reclamo por demora** («el domiciliario no llega», «no viene por el pedido», «ya se demoró mucho», `looksLikeDelayComplaint` en `bot/status.ts`; cuenta aunque el modelo no lo marque como consulta, y no si trae un tiempo como «se demora 5 más»): con el estado va «Ya le aviso a la central para que lo llame y te confirmamos 🙏» y, si la moto todavía no lo recoge o sigue sin moto, el chat pasa a la central con el motivo «Reclama demora: el domiciliario del A-61 no ha llegado…». Si ya lo recogió, solo el estado. Del que citó o nombró, o de todos los abiertos y entregados en las últimas 3 horas. Con varios, un mensaje por pedido citando el mensaje con que se pidió (uno más por pedido, a cambio de que se entienda cuál es cuál). «¿Domis acá?» sin dirección: se le pide la dirección o la ubicación; con dirección, se cotiza (la cobertura sale de las zonas de servicio) |
| Reclamos de datáfono o plata (#61) | «¿A qué hora me traen la plata?», «necesito el datáfono», «ya vamos a cerrar, necesito la plata» (`parseDebtClaim` + campo `reclamo` del extractor). No frena ni pausa el chat del restaurante, y si en el mismo mensaje pide un domicilio se atienden las dos cosas. En el **caso claro** (un solo domiciliario debe, está conectado, no se le había avisado ya por un reclamo y puede ir: demanda baja, libre o el restaurante dijo que cierra), el bot le avisa al domiciliario, mete el regreso en su ruta y le responde al restaurante «Ya le avisamos a X, va para allá 🛵». En cualquier otro caso (varios domiciliarios, ocupado en demanda alta sin cierre, desconectado, sin pendiente registrado, o si el restaurante vuelve a insistir) pasa a la central en `/pendientes` con alerta push y responde «La central ya lo está gestionando 🙏» |
| Encargos: comprar o traer algo para el restaurante | «necesito que me compren un queso tajado en la salsamentaria», «de ir al Ara a comprar 3 paquetes de tortillas», «Necesito un domi» + foto + «me traes 30». No son un domicilio: el viaje es al revés y sus «direcciones» son la tienda. Lo detectan el campo `encargo` del extractor y una red de seguridad en código (`looksLikeErrand`, `packages/shared/src/domain/errand.ts`): basta con uno. El bot no cotiza ni crea viaje, descarta el borrador, pausa el chat con el motivo «Encargo: «…»» (alerta al celular «🛍️ Encargo · restaurante») y le responde «Le paso tu encargo a la central para coordinarlo». Fuera de horario y sin pedidos abiertos, el aviso de cerrado de siempre. Lo que sigue lo hace la central desde el panel «Encargo» de Conversaciones ([INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Encargos»): al crearlo, el chat vuelve al bot y este le confirma «Listo ✅ Tu encargo A-15 quedó registrado. Te aviso cuando salga el domiciliario 🛍️»; con «No crear» el chat vuelve al bot sin mensajes. Al asignarlo le llega «🛵 Va Carlos con tu encargo A-15.» (siempre, aunque el aviso de asignación esté apagado) y al entregarlo «🛍️ Encargo A-15 entregado a las …». En «¿ya llegó?» sale como encargo («registrado, la central lo está coordinando» o quién va), y un cambio sin cita («ya está listo», «es la torre 2») nunca se le aplica a un encargo. Cuánto acierta: `npm run bot:eval:encargos -- 3` contra el modelo real, con casos reales y simulados de encargos y de domicilios parecidos |
| Un municipio sin dirección | «¿llegan a Jamundí?», «domi para Palmira». No se ubica ni se le pregunta a la central: el precio depende de la dirección. Cali y Jamundí: «¡Sí! Llegamos a Jamundí 🙌 El precio depende de la dirección: ¿me la envías?»; otro municipio: «Qué pena 🙏 A Palmira no llegamos: manejamos Cali y Jamundí.». No queda como una entrega (`placeOnly`, `packages/shared/src/domain/places.ts`). Una dirección completa en otro municipio la deciden las zonas, como siempre |
| Nombrar una entrega como la mostró el bot | «el de la comuna 16», «solo necesito el de Pance, nombre Ramiro». Es esa entrega, no otra dirección: el modelo recibe cómo se nombró cada una (`comoLaNombro`) y el código junta lo que el modelo arme aparte con ese nombre. «Solo (necesito) el de X», «solo el segundo» quita las demás (`onlyOneOf`), además de lo que diga el modelo. Una comuna («Comuna 16», lo que a veces devuelve el mapa) no se usa para nombrar una entrega: va el comienzo de la dirección |
| Ticket con dos direcciones | La caja a veces imprime dos direcciones para el mismo cliente. Un ticket es un cliente: los trozos sin cliente que el modelo parta vuelven a esa entrega (`foldTicket`), y la otra dirección queda aparte (`direccionAlterna`). Antes de ubicar nada, el bot pregunta «En el ticket veo dos direcciones 🤔 *1.* … *2.* … ¿A cuál va?» con los botones «La 1» y «La 2»; también vale escribirlo («la segunda», «la de Las Palmas», `pickAlternative`). Si el restaurante lo dice junto a la foto, el modelo usa esa y no se pregunta. Nunca se mezclan partes de las dos |
| Texto junto a una foto | «Las Palmas» junto al ticket dice a dónde va, no quién escribe: a un restaurante registrado no se le pregunta «¿Hablo con…?» por un nombre que venga con una foto, salvo que se identifique a propósito («soy de…», «pedido de…») |
| Desistir de lo que se armaba | «ya no gracias», «olvídalo», «mejor no», «cancélalo» después de una cotización o con un pedido a medio armar (todavía sin viaje): se borra y se le confirma «Listo, no pido nada 👍 Cuando necesites un domi, aquí estoy.», sin pasar por el modelo. Solo en un mensaje corto y sin números, así que «ya no es para la 10, es para la 12» sigue siendo una corrección, y «cancela en efectivo» es pagar (`looksLikeDropDraft`, `packages/shared/src/domain/cancel-request.ts`). Si cita un pedido ya creado, es cancelar ese (fila siguiente). Antes un «ya no gracias» tras un precio se tomaba como un «gracias» y el bot no contestaba |
| Cancelar un pedido ya creado | «me lo cancelas?», «cancélame el A-57», «el cliente canceló». Lo detectan el campo `cancelar` del extractor y una red en código (`looksLikeCancelRequest`, `packages/shared/src/domain/cancel-request.ts`), que no confunde «cancela en efectivo» (pagar). **Si la moto todavía no lo recogió**, el bot lo cancela (`cancelTrip` con `onlyBeforePickup`, sin cobro y con el motivo «Lo pidió el restaurante»), le dice a la moto que no vaya y al restaurante «❌ Tu pedido A-57 quedó cancelado.». Un encargo, solo si nadie salió a hacerlo. **Si ya lo recogió** (o no dice cuál y tiene varios abiertos), pausa el chat con el motivo «Pidió cancelar el pedido A-57.» y responde «El domiciliario ya recogió el A-57: le paso a la central para coordinar la devolución»; la central lo cancela desde Viajes, decide si se cobra, a la moto le llega «Devuélvele el pedido al restaurante y cóbrale el domicilio: $X» (o «Este domicilio no se cobra») y el chat vuelve al bot ([INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Cancelar y la contaduría»). Si el pedido ya se entregó o se canceló, se lo dice; sin pedidos abiertos, «No tienes pedidos en curso para cancelar». Con un pedido a medio armar y sin nombrar uno creado, es quitar una entrega y sigue normal |
| Espera antes de responder | 6 s desde el último mensaje (`REPLY_DELAY_MS` en `apps/bot/src/bot/intake.ts`). Leído al 25 % y «escribiendo…» al 50 % del tiempo, para que se sienta natural. Cada mensaje nuevo reinicia la espera, y todo lo que llegó seguido (textos, fotos, pines y botones) es un solo turno con **una sola respuesta** (`bot/turns.ts`): un pin + «me das un domi para esta dirección» se cotiza una vez. Un pin que llega en medio del texto queda marcado donde llegó, para que se sepa de qué entrega habla. La única excepción es el botón para elegir de qué pedido habla, que responde a otra pregunta |

## Para después

Capas que se agregan una vez el flujo básico funcione. Lo que ya es tarea, con su criterio de éxito, está en [PLAN.md](PLAN.md), objetivo **B** (cancelar o vencer un pedido a medio armar, quitar un pedido creado, recogida de restaurantes nuevos, zonas sin cobertura, torre y apartamento).

- **Sin confirmación para restaurantes que ya saben cómo es.** Reconocer a los que siempre envían el pedido completo, o que conocen los precios y no quieren confirmar, y crear el viaje directo. Habría que definir cómo se gana ese trato (por historial o marcado a mano) y cómo se quita.
- **Saber mejor cuándo pedir torre y apartamento.** Hecho en parte: además de lo que diga el mensaje, se piden por el punto (ver «Torre y apartamento por el punto» en [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md)). Falta medir cuántas veces la moto llega a la portería sin saber a quién buscar. Google ayuda poco: si su respuesta nombra un conjunto o marca una unidad, se pide, pero casi siempre no distingue un conjunto de una casa (probado el 28/11); Places quizá, con costo por consulta.
- **Registro de restaurantes nuevos.** Un número desconocido entra a un flujo de registro con botones (nombre, dirección de recogida), con opción de pasar a un asesor.
- **Escalar a un asesor con botones**, en vez de solo por intentos fallidos.
