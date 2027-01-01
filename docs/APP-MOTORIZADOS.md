# App de los domiciliarios

Una vista del portal pensada para el celular en la calle (`/m`), para que el domiciliario vea su pedido, su ruta y sus finanzas en una pantalla clara en vez de seguir mensajes de WhatsApp. Es otra cara del mismo portal: no hay una app que publicar en tiendas; se abre desde el navegador y se instala en la pantalla de inicio, con su propio ícono y nombre («Domiciliarios»). Los pasos del pedido son los de [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md); aquí está lo que cambia.

## Qué ve

Cuatro pestañas abajo, en una barra oscura, y arriba un encabezado oscuro con su foto y nombre, el interruptor «En turno» y el estado del GPS («GPS» en verde, o «Sin GPS» en rojo que titila y al tocarlo dice cómo arreglarlo):

| Pestaña | Qué trae |
|---|---|
| **Pedidos** | Con dos o más pedidos, una **fila de pastillas con la cola en orden** («4 en ruta · A-51 Ahora · A-52 · A-53»). Debajo, **una sola cosa: el paso de ahora**, en una tarjeta compacta que cabe sin deslizar: la acción («Recoger», «Entregar») con el código en amarillo y la barra de tiempo, la dirección con **un solo botón de navegación** (Waze o Google Maps, el que eligió en Perfil; «Copiar dirección» si el pedido no tiene punto en el mapa), los teléfonos del restaurante y del cliente con «Copiar» y «Llamar», siempre, tanto al recoger como al entregar y un botón que abre su **chat de WhatsApp**, para escribirles o llamarlos por ahí (los números de otro país), el cobro y el domicilio, y lo variable (hora de listo, indicaciones) en un bloque aparte. Abajo, el botón del paso y, más pequeños, los demás |
| **Historial** | Lo que **cerró hoy**, lo más reciente primero: entregado, en portería, no entregado (el cliente no contestó) y cancelado, cada uno con el restaurante, la hora, el cobro y lo que ganó. Un buscador por código o restaurante y, al tocar uno, una hoja con el detalle (dirección, nombre y número del cliente si lo entregó, domicilio, cobro e indicaciones). Es la misma jornada que Finanzas (corte a la 1:30 a. m.). Un cancelado antes de recoger no enseña al cliente ni su dirección exacta, solo la zona (`courierAppHistory`, `GET /api/m/historial`) |
| **Finanzas** | Lo generado hoy, la semana y el mes (lo mismo que cuenta Finanzas en el portal), lo de hoy viaje por viaje con el restaurante y el cobro de cada uno, las barras de la semana, y la parte de la agencia con el estado del cuadre semanal |
| **Perfil** | Su nombre, su teléfono registrado y el estado del GPS, la **foto** (la puede cambiar o quitar; es la misma que ve la central en Flota, en el mapa de Viajes y en Chats; se reduce a 256 px antes de subirla), la **app de navegación preferida** (Waze o Google Maps, también en ese celular), si la app está instalada y cómo instalarla, y «Cerrar sesión» |

**Nota del pedido.** En la tarjeta (al recoger y al entregar) y en el detalle del Historial, «Agregar nota» abre un papel para escribir hasta 200 caracteres (`COURIER_NOTE_MAX`); al guardarla queda pegada al pedido con un pin. Sirve para sus cuentas («pagó en efectivo»). La puede cambiar o quitar también después de entregar, desde el Historial de hoy. Va en `assignments.courier_note` (`POST /api/m/nota`): si el pedido pasa a otra moto, la nota no la sigue. La central la ve en Viajes, en la información adicional del pedido, solo para leer.

**No hay mapa de la ruta ni detalle de lo que sigue** (solo los códigos de la cola, en orden): el domiciliario no evalúa la ruta, hace el paso que le dicen, y cuando lo marca sale y entra el siguiente (con una animación corta). **El botón del paso se mantiene presionado** (0,4 s, se va llenando) en vez de tocarse, para que no se marque por error; soltar antes lo cancela. «Entregado» y «Lo dejé en portería» se mantienen presionados; «El cliente no contesta» y «Cancelar pedido» piden confirmar. Al completar un paso se ignoran los toques hasta que suelta el dedo: la pantalla cambia debajo y, sin eso, el toque de soltar caía en el botón del paso siguiente (al completar «Ya recogí» se abría «¿El cliente no contesta?»). Un pendiente de regreso solo se ve cuando la ruta lo pone de primero (el servidor no deja avanzar sin cerrarlo); la lista de pendientes y su pantalla no están todavía.

**Teléfonos:** mientras el pedido está abierto ve el número del restaurante y el del cliente, antes y después de recoger, con botones para copiar, llamar y abrir WhatsApp. Al cerrarse, los dos salen de «Pedidos» y «Ruta»; en el Historial de hoy queda **el número del cliente de lo que entregó** (también en portería), por si tiene que volver a escribirle. Un cancelado o no entregado no lo trae, y el del restaurante no sale en el Historial. Lo vigilan las pruebas de `api/m/m.test.ts`.

El pedido sigue la regla del mensaje de WhatsApp: **antes de recoger** ve el restaurante, la hora de listo, a dónde va (la dirección con el barrio, solo como texto: «Entrega en») y el cobro; **desde que recoge** ve además el nombre del cliente, su teléfono, las indicaciones y, en el mapa, el punto de entrega. Un encargo muestra lo que pidió el restaurante y un solo botón.

Botones (`appActionsFor` en `domain/courier-app.ts`), los menos posibles en cada momento:

| Fase | Botones |
|---|---|
| Antes de recoger | «Ya recogí», «Cancelar pedido» |
| Con el pedido | «Entregado», «Lo dejé en portería», «El cliente no contesta», «Cancelar pedido» |
| Esperando al cliente | «Entregado», «Lo dejé en portería», «Cancelar pedido» |
| No lo recibieron | «Ya devolví el pedido» |

**No hay «Voy en camino»**: solo «Ya recogí» y «Entregado», para que tenga los menos botones posibles. El «en camino» lo marca el GPS cuando la moto se acerca al restaurante (`seenAt` en `bot/gps.ts`), y antes de eso el reloj le dice cuándo salir. **La recogida nunca se marca sola:** a quien tiene la app abierta con su cuenta, el GPS le anota que llegó al restaurante, pero «Ya recogí» lo toca él; si se va sin tocarlo, el pedido sigue «En punto de recogida» y no puede marcar la entrega hasta que lo toque. A quien sigue por WhatsApp, que no tiene ese botón, el GPS se la sigue marcando al alejarse del restaurante. Recoger llevando el datáfono o quedando debiendo ya no tiene botón en la pantalla (lo resuelve con la central), pero el servidor lo sigue aceptando, igual que «Voy en camino» de una app que quedó abierta con la versión anterior. Se rechaza un paso que no corresponde a la fase de ahora (otro celular, la central ya lo marcó).

**Botón «Datáfono»:** en «Recoger» y en «Entregar» hay un interruptor que el domiciliario marca cuando el cliente paga con tarjeta. Marcado, su domicilio suma el recargo (por defecto $1.000, de Tarifas) en Finanzas y en su historial; sin marcar, no es datáfono. Lo puede marcar y quitar cuando quiera mientras el servicio siga abierto, sin esperar su turno en la ruta (`action: "datafono"`, `setTripDatafono`); ya entregado, solo lo cambia la central en «Ajustar valor». Si el recargo está en 0 en Tarifas, el botón no sale. Por ahora no se conecta con los pendientes de regreso del datáfono.

**Cancelar pedido** (pide confirmar):
- **Antes de recoger:** el pedido vuelve a despacho (`returnTripToDispatch`) y el engine se lo da a otra moto. Queda anotado que esta no lo quiso (`dispatch_offers` con `rejected`) y el engine no se lo vuelve a ofrecer (`couriersWhoDeclined` en `dispatch/engine.ts`). Se puede cancelar aunque no sea su turno en la ruta: al tocar en la barra de arriba un pedido que todavía no le toca, la vista previa enseña lo fundamental (de dónde sale, a dónde va, domicilio, cobro, hora de listo) y trae «Cancelar pedido». Es lo único que se puede hacer ahí, y solo antes de recoger (`appActionsOutOfTurn`); los demás pasos esperan su turno.
- **Ya recogido:** no se suelta. La app le dice «No puedes cancelar este pedido porque ya lo recogiste. Ya le avisamos a la central…», y su chat pasa a la central con el motivo («X quiere cancelar el A-13, pero ya lo recogió»), que dispara la alerta al celular de la central.

El celular vibra y suena cuando aparece un pedido nuevo (mientras la app está abierta).

## Medir si el margen sirve

En la central, **Tiempos** separa los servicios hechos con la app de los hechos por WhatsApp y dice cuánto se pasó cada uno de la hora prometida al restaurante: antes, 0–3 min (lo que cubre el margen), 3–5, 5–10 y más de 10. Un servicio cuenta como «app» si el domiciliario marcó algún paso desde ahí (`assignments.via_app`; al pasarlo a otra moto se reinicia). Cómo leerlo, con al menos una semana de datos:

- Muchos en «3–5» y pocos más allá: el margen se queda corto, subirlo (`TIMING.graceMin`).
- Casi todos en «Antes»: sobra, bajarlo.
- Muchos en «Más de 10»: no es el margen, es la ruta o el cálculo del engine (docs/TIEMPOS-Y-RUTA.md).

## Turno, GPS y terminar

- **Sin GPS no le llegan pedidos nuevos.** El engine solo usa motos con señal: en movimiento, sin reporte en 30 s ya es «sin señal»; quieta (esperando en un restaurante), hasta 30 min. Lo que ya lleva lo sigue haciendo. La app muestra cuánto lleva sin señal («Sin señal · 12 min») y, al tocar el cuadro, cómo arreglarlo y que si no puede le escriba a la central. Por WhatsApp le llega el aviso de GPS perdido y un recordatorio a los 15, 30 y 60 min (`noticeLostGps` en `notify.ts`; si el aviso sale tarde, un solo mensaje).
- **Terminar el turno sin soltar lo que lleva.** El interruptor de la app o «desactivado» por WhatsApp: sin pedidos, queda desconectado de una vez; con pedidos, queda «terminando» (`couriers.shift_ending_at`, migración `0049`): el engine no le asigna más y, al cerrar lo último, `releaseCourier` lo deja desconectado solo. Mientras tanto el interruptor dice «Terminando · toca para seguir»; tocarlo o escribir «activo» lo devuelve al turno (`endShift` y `keepShift` en `trip-lifecycle.ts`). En pausa de la central no puede desactivarse.

## A tiempo o atrasado

Debajo del título, una barra dice cómo va («A tiempo»), **en cuánto, más o menos, debería estar en la parada** («Deberías llegar al restaurante en aprox. 10 min») y, a la derecha, **un contador de cuánto lleva en este paso** («06:32 en camino»). Los dos van del mismo color. Se recalcula cada segundo (`timingView` en `packages/shared/src/domain/courier-timing.ts`, puro y con pruebas); la hora objetivo y los minutos de viaje los arma el servidor en cada sondeo (`stepTiming` en `db/courier-app.ts`).

**Sin horas exactas.** No se le dice «llegas a las 11:50» ni «debes estar a las 11:45»: sin tráfico ni Google no lo sabemos, y una hora fija estresa. Todo es «aprox.», hacia arriba y de a 5 desde los 10 min.

**El margen del domiciliario ya va contado.** El algoritmo arma la ruta como si todo saliera perfecto. Lo que se le dice y el color se miden contra la hora prometida **más 3 min** (`TIMING.graceMin`), para que quien sigue la ruta apenas se la dicen nunca salga «tarde». La hora de salir sí se mide contra la promesa real con 2 min de colchón (`leaveBufferMin`): si sale cuando se le dice, le sobra el margen aunque el cálculo se quede corto (el 16/12 se quedó corto unos 3 a 4 min parejo, [TIEMPOS-Y-RUTA](TIEMPOS-Y-RUTA.md)).

**La hora objetivo**
- **Recoger:** lo que se le prometió al restaurante antes de confirmar (`trips.promised_pickup_at`, [ALGORITMO](ALGORITMO.md), «Hora prometida»). Sin promesa, cuándo está lista la comida.
- **Entregar:** no hay promesa al cliente. Desde que recogió, el viaje del restaurante al cliente más 5 min para entregar (`deliveryAllowanceMin`).

**El viaje** se mide desde su último reporte de GPS como el engine sin OSRM: línea recta × 1,3 a 25 km/h. Sin GPS cuenta solo el tiempo que le queda.

Todo es suave a propósito: un minuto tarde no puede estresar a nadie. Cuando tiene que hacer algo, **solo el borde pulsa despacio**. La barra va llena en uno de tres colores, para que con solo verla sepa cómo va: verde, amarillo o rojo; el rojo queda para cuando de verdad va muy atrasado.

| Estado | Cuándo | Cómo se ve |
|---|---|---|
| «A tiempo» · «Sal en aprox. 15 min» | Todavía no sale y le sobra tiempo | Verde |
| «Ya es hora de salir» | Es la hora de salir para llegar con tiempo | Amarillo, el borde pulsa |
| «A tiempo» · «Deberías llegar al restaurante en aprox. 10 min» | En camino y llega dentro del margen | Verde |
| «Vas un poco tarde» | Llegaría después de la promesa más el margen. Si el GPS dice que está quieto, «No te estás moviendo» | Amarillo, el borde pulsa |
| «Vas tarde» | Más de 10 min por encima de eso (`veryLateMin`) | Rojo, el borde pulsa |
| «Ya estás en el restaurante» / «donde el cliente» | Ya llegó: no se le apura más, el contador dice cuánto lleva ahí | Verde |
| «Esperando al cliente» | Marcó que no contesta. El contador es la espera: amarillo a los 5 min, rojo a los 10 | Del color de la espera |

Al marcar un paso sale arriba un aviso corto: «Pedido A-56 entregado», «Pedido A-56 en portería», «Pedido A-56 recogido»…

## La ruta sugerida

El sistema **sugiere** el orden (el `plan` del algoritmo) y el domiciliario lo puede cambiar: es quien está en la calle y ve la demora de un restaurante, el tráfico o un error del mapa. Desde el 20/12; antes la ruta mandaba y no se podía cambiar (rutas como «entrega a 3 km y vuelve por el que queda a 600 m» no tenían salida).

- **Pedidos** muestra solo el paso de ahora, con su botón (la primera parada de la ruta), y arriba «Después: …» con un enlace a **Ruta**.
- **Ruta** (pestaña, `RouteScreen`): las paradas sobre una carretera dibujada, numeradas 1, 2, 3… en el orden en que las va a hacer, desde «Tú, ahora» hasta «Terminas a las…». Cada una dice a qué hora llegaría, cuándo está lista la comida («Lista en 12 min») y, si es una recogida que se pasa de lo prometido, cuánto («6 min tarde»). Con más paradas se hacen más chicas: hasta 5 pedidos (10 paradas) caben sin desplazarse. Tocar una abre su detalle (a dónde va, teléfono del restaurante o del cliente, cobro y «Cancelar pedido» si aún no la recogió).
- **Cambiar el orden arrastrando**: se mantiene presionada la agarradera (⠿) un momento (220 ms, vibra) y se arrastra; al soltar queda guardado, sin botón, y las horas se recalculan. Un toque de paso o desplazar la pantalla no mueve nada. Una entrega no pasa por encima de su recogida: la tarjeta se queda justo debajo y se le dice por qué.
- **Se mide por calle** con el OSRM propio (`courierRouteEtas`, `db/route-edit.ts`), a 25 km/h, 1 min por parada y esperando la comida, como el algoritmo. Las vías de un solo sentido a veces dan una vuelta enorme en un sentido (3,1 km donde de vuelta son 0,5): si la ida es mucho más larga que la vuelta se toma la vuelta (`legKm`). Si OSRM no responde, línea recta × 1,3.
- **Lo guardado** (`/api/m/ruta/orden`) es su orden como el de todos: la app, Flota, los mensajes y el algoritmo, que mete los pedidos nuevos en el mejor hueco **sin mover lo suyo**. Se valida en el servidor (`checkReorder`): no se entrega antes de recoger, y si la ruta cambió mientras ordenaba (entró o salió un pedido) se le pide revisarla otra vez. Lo urgente (esperar a un cliente que no contesta, devolver un pedido) va siempre primero y no se mueve. La app le enseña todos sus pedidos desde que se asignan, también los que a WhatsApp les llegan después («El pedido en el momento justo»): los ve en «Ruta», los puede mover y puede cancelar el que no quiera.
- **Volver a la sugerida**: el orden del algoritmo queda guardado aparte (`courier_routes.suggested`; `edited_at` dice que el de ahora es suyo). «Ruta» dice «Tu orden» mientras siga el suyo, o «Sugerida».
- **Primero ordena, luego marca**: el servidor sigue aceptando solo la primera parada (`out_of_turn`, 409), y el mensaje le dice cuál sigue y que puede cambiar el orden en «Ruta». Así los tiempos siempre van con el orden que de verdad hace.
- Al restaurante no se le escribe cuando cambia el orden: sigue el aviso de «va un poco tarde» de siempre.
- **Pendientes de regreso:** el datáfono o el pedido a devolver es una parada más (`B`), se puede mover y se cierra cuando es la primera. La plata que la central no ha pedido pasar a pagar solo se cierra con la ruta vacía.
- **Encargos** no tienen paradas (la central los sigue por su chat): se cierran cuando quiera.
- La central no queda atada: desde el portal marca lo que necesite.
- **El teléfono del restaurante** sale al recoger y en el detalle de una recogida en «Ruta» (llamar o escribir por una demora). El del cliente, solo desde que tiene el pedido.
- **Siempre en claro**: la app declara `color-scheme: only light` (en el CSS y en la etiqueta `color-scheme`), así el modo oscuro para sitios del celular (Chrome, Samsung Internet) no invierte sus colores (20/12).

La regla del turno está en `tripInTurn`, `debtInTurn` y `debtFree` (`domain/courier-app.ts`); la de reordenar y las horas, en `domain/route-edit.ts`.

## Cómo entra

**Sin clave: con un enlace que le llega por WhatsApp.** El número de WhatsApp es la prueba de que es él; tenerlo escrito no basta (lo conocen los restaurantes y los clientes, y la app muestra direcciones, teléfonos y plata).

1. **El enlace le llega solo:** al terminar la activación, al conectarse con «hola» si todavía no tiene la app abierta en ningún celular, o cuando escribe **«app»** al WhatsApp de Clapi (sirve siempre: celular nuevo, sesión perdida). La central también se lo manda desde **Flota → «Ver más» → App del domiciliario → «Mandar enlace por WhatsApp»** (crea el acceso si no lo tenía).
2. **Lo toca y queda dentro.** `/m/entrar?t=…` gasta el código y abre la sesión en ese celular. El código sirve **una sola vez** y vence a las 24 horas; uno nuevo anula los anteriores sin usar. Lo gasta la pantalla (no la visita), para que la vista previa de WhatsApp no lo consuma.
3. **No vuelve a entrar.** La sesión dura **un año** y se renueva sola mientras la use (`courier_app_sessions`, cookie `courier_session` firmada aparte de la de la central). Cerrar todas las sesiones o quitar el acceso desde Flota la corta; una moto quitada de la flota deja de entrar.
4. **Copia de la sesión (29/12).** Hay celulares que borran las cookies cada noche (un limpiador de memoria, un ahorro de batería) y el domiciliario tenía que pedir otro enlace cada día. Por eso la app, al abrirse, guarda una copia de la sesión en su almacenamiento (`GET /api/m/respaldo`, `components/courier-app/session-backup.ts`). Si al volver no hay cookie, la pantalla de entrada se la pide al servidor (`POST /api/m/restaurar`) y entra sola, sin enlace; solo sirve una sesión que sigue abierta (salir, quitar el acceso o cambiar la clave la cierran de verdad, y la app borra la copia). Si el celular borra también el almacenamiento de la app, no hay copia que valga y vuelve a pedir el enlace.
5. **Si la pierde** (celular nuevo, borró los datos, la app instalada en iPhone empieza sin la sesión del navegador): la pantalla de entrada pide su número y el bot le manda otro enlace por WhatsApp. Responde lo mismo esté o no el número en la flota; cinco pedidos por número cada 15 minutos.
6. **El código de 6 números.** El mensaje del enlace trae también un código. En iPhone la app instalada empieza sin la sesión del navegador donde se abrió el enlace: al abrirla pide el número, y ahí hay un «Ya tengo un código» para escribir el número y los 6 números y quedar dentro sin pedir otro enlace. Es el mismo acceso que el enlace: se gasta una vez, vence igual a las 24 horas y usar uno anula el otro. Como son solo 6 números, **a los 5 equivocados el enlace deja de servir** (hay que pedir otro, con su propio código): no se pueden probar un millón (`consumeCourierAppCode`).
7. **Instalarla es opcional.** En Android sale la franja «Instala la app»; en iPhone, «Compartir → Añadir a pantalla de inicio» (si no sale, abrirla primero en Safari: el navegador que abre WhatsApp por dentro no deja). En Android, si el enlace se abre en el navegador de adentro de WhatsApp (o de Facebook o Instagram), **no se gasta todavía**: la pantalla ofrece «Abrir en Chrome» (que lleva el mismo enlace) o «Entrar aquí, sin instalar» (`lib/in-app-browser.ts`). La sesión sirve igual en el navegador.

La clave de las primeras versiones (`/api/m/login`) ya no se ofrece: queda para las cuentas que la tenían. `/m` y `/api/m` no pasan por el proxy del portal: cada página y cada ruta revisa la cookie, y el domiciliario sale siempre de la sesión, nunca del cuerpo de la petición.

## Qué pasa con WhatsApp

Por domiciliario, la central elige en Flota si **la app reemplaza a WhatsApp** (viene prendido al crear el acceso, pero **solo empieza a valer cuando ya abrió la app en algún celular**: antes, los pedidos le siguen llegando completos por WhatsApp):

- **Reemplaza:** al asignarle un pedido le llega **una línea** («🛵 Pedido nuevo A-24. Ábrelo en la app: …») en vez de la ficha con botones, y no le llegan la ruta, el «voy en camino» aparte, la nota de «después de entregar tienes otro», ni el «✅ A-24 terminado». Esa línea es lo que lo avisa si no tiene la app abierta y mantiene abierta la ventana de 24 horas de WhatsApp.
- **Sigue por WhatsApp (la app es una vista más):** todo llega como siempre, con botones.
- **Lo importante nunca se reemplaza:** cancelaciones, que le quiten un pedido, avisos de la central, recordatorios y reclamos de datáfono y plata, GPS perdido, cuadre semanal, la activación inicial y todo lo que él escriba. Escribir «activo», «desactivado» o una novedad por WhatsApp funciona igual.

Sin cuenta de la app, nada cambia. Quitar el acceso lo devuelve a WhatsApp.

## Avisos en el celular

La app muestra la franja **«Activar avisos»** hasta que ese celular pueda recibirlos. Activados, al domiciliario le suena una notificación cuando le llega un pedido o encargo, cuando se lo cancelan, cambian o quitan, con los recordatorios (ubicación, datáfono, plata, cuadre), el reporte de la jornada y los mensajes de la central, haya escrito o no por WhatsApp en las últimas 24 horas. No suenan las respuestas a lo que él mismo acaba de tocar o escribir. El mensaje de WhatsApp sigue saliendo igual; la notificación solo trae el comienzo del texto. En iPhone solo funcionan con la app añadida a la pantalla de inicio (iOS 16.4 o más).

**En Perfil** hay una tarjeta «Notificaciones de pedidos» (`PushCard`) con el mismo estado y botón que la franja, por si la franja no aparece: dice si están activadas en ese celular, las activa con un toque («Volver a activar» las guarda otra vez si el servidor no las ve) y, si están bloqueadas o es un iPhone sin instalar, qué hacer.

**«Avisos» dentro de la app** (27/12). Todo aviso que sale al domiciliario (cancelación, pedido quitado o cambiado, «la comida ya está lista», GPS perdido, recordatorios, cuadre, mensajes de la central) se guarda en `courier_notices` al mandarlo (`noticeCourier` en `courier-push.ts`: primero se guarda, después suena; que el aviso al celular falle no lo borra) y llega en `AppHome.notices`. La cabecera tiene una campana con el número de avisos sin leer (lo último que abrió queda en el celular, `courier-notices-seen`); al tocarla se abre «Avisos de hoy» (`NoticesSheet`) con las últimas 24 h, más nuevo primero y con el texto completo, sin el recorte de la notificación. Con la app a la vista, un aviso nuevo suena igual que un pedido y sale una franja arriba (`IncomingNotice`, 6 s) que, al tocarla, abre la lista. Así quien no tiene avisos del celular, o descartó la notificación, igual lo ve al tener la app abierta, sin depender de la ventana de 24 h de WhatsApp. Se limpian solos a los 3 días, al guardar el siguiente aviso de esa moto. El pedido nuevo no entra aquí: ya está en su ruta.

**Los avisos no son requisito para el turno.** Quien usa la app puede ponerse en turno sin tenerlos (el 26/12 se quitó el bloqueo que había puesto #339: dejaba sin turno a quien su navegador no le dejaba activarlos). Se le insiste con la franja «Activar avisos» y la tarjeta «Notificaciones de pedidos» de Perfil, y en Flota la tarjeta marca **«Sin avisos»** al que usa la app sin ellos. Sin avisos y con la ventana de 24 h de WhatsApp cerrada no se entera de un pedido por ningún canal: por eso conviene que escriba «activo» o los active (ver `whatsappWindowOpen` en `notify.ts`).

**Con la app a la vista** el aviso es corto y no tapa nada: al aparecer un pedido nuevo suenan dos «tin-tón» fuertes (≈ 1,8 s) con vibración, y sale una franja arriba, «Nuevo pedido K-12», que se quita sola a los 4,5 s. El pedido ya está en su ruta; no hay que tocar nada (`CourierProvider`, `IncomingOrder`, `playNewOrder` en `lib/sound.ts`). Si el aviso push llega con la app a la vista, el service worker se lo dice a la app y esta mira ya sus pedidos, sin esperar el sondeo de 4 s, y **no muestra la notificación en la barra** (en iPhone sí, porque retira el permiso si un aviso llega sin notificación). Al abrir la app o volver a ella se **quitan** de la barra las notificaciones que habían quedado. Durante el turno (conectado, ocupado o en pausa) la pantalla no se apaga, para que el aviso pueda sonar.

**Al cumplir un paso** la app se siente: **entregar** (o dejar en portería) vibra con fuerza, suena un arpegio de cuatro notas que suben y el aviso sale verde y grande; **recoger** y lo demás, apenas un toque corto y una nota suave (`playStepDone`).

**Los títulos son cortos** y con el código primero («Nuevo K-12», «K-12 cancelado», «K-12 quitado»): el celular corta el título a unas 10 letras junto al nombre del sitio y antes salía «Pedido nue…» sin el código. El cuerpo dice «Tienes un nuevo pedido K-12. Toca para verlo en tu ruta.» y, en los demás avisos, el texto de WhatsApp sin su emoji.

**Con la app cerrada o el celular bloqueado** solo puede avisar la notificación, y una notificación web no puede poner un tono propio, repetirlo en bucle ni abrir la app sola: suena el tono del sistema y vibra (en Android; iPhone no deja controlar la vibración). Para que suene lo más fuerte posible, cada domiciliario debe, en su celular:
1. Instalar la app (menú de Chrome → «Instalar app» / «Añadir a pantalla de inicio»).
2. En Ajustes → Apps → Clapi (o Chrome) → Notificaciones, poner la importancia en «Urgente» (o «Sonido y ventana emergente») y dejar sonido y vibración activos.
3. En Ajustes → Batería, quitar la optimización de batería a la app (o a Chrome) y no ponerla en «apps en reposo».
4. Dejar el volumen de notificaciones arriba y sin «No molestar».

Un aviso más fuerte con la app cerrada (tono largo propio, pantalla completa sobre el bloqueo) pide una app Android nativa; ver `docs/PLAN.md`.

**Dejar de escribirle por WhatsApp (fase 1).** Al domiciliario que usa la app («reemplaza a WhatsApp») y a quien el aviso al celular sí le salió, ya no se le manda la línea «Pedido nuevo K-12. Ábrelo en la app»: era casi todo lo que el bot le escribía (≈ 420 de 600 mensajes en 48 h). En su chat solo queda anotado «🔔 Aviso en la app: pedido nuevo K-12» (sin enviarse; sirve para el portal y para saber que se le avisó, p. ej. si luego se lo quitan). Con red de seguridad:
- Si el aviso al celular no sale (sin avisos activados, suscripción vencida, error del envío), la línea por WhatsApp sale como antes, **salvo que su ventana de 24 h esté cerrada** (no escribió en las últimas ~24 h): ahí WhatsApp la rechaza (131047), así que no se intenta (`whatsappWindowOpen` en `notify.ts`), ni en la línea ni en el respaldo de 90 s.
- Si salió pero la app no le trae el pedido en **90 s** (celular apagado, sin datos, aviso silenciado), el tick manda esa línea por WhatsApp, una sola vez (`sendMissedOrderPointers`). Que la app cargue el pedido (`courierAppHome`) lo deja como visto (`read_at`), así que también cortan los recordatorios de «no ha leído el pedido».
- Cubre pedidos, encargos y los pedidos que esperaban turno.

**Sigue por WhatsApp** (fases siguientes, en `docs/PLAN.md`): cancelaciones, pedidos quitados y cambios (no pueden perderse: pedirán el mismo respaldo con el texto completo), la comida lista, el cierre del día, los avisos de GPS y de conexión, y todo lo que él escribe («Activo», «Desactivado», su activación y consentimiento), que abre su ventana de 24 h y sale gratis.

Las suscripciones van en `courier_push_subscriptions`, atadas a la sesión de la app; el envío es `pushCourier` (`packages/shared/src/db/courier-push.ts`), con las mismas llaves de las alertas de la central.

## Cómo funciona por dentro

- **Datos:** `courier_app_accounts` (el interruptor «reemplaza a WhatsApp» y, solo en cuentas viejas, la clave con scrypt), `courier_app_links` (los enlaces: solo el hash del código, una vez, 24 h) y `courier_app_sessions`, en tablas aparte de `couriers` porque el bot lee esa fila en cada mensaje (migraciones `0047` y `0048`). La cuenta y lo que ve en cada pantalla: `packages/shared/src/db/courier-app.ts`; las fases, los pasos, los textos y los enlaces (puro, con pruebas): `domain/courier-app.ts`.
- **Los pasos los hace el bot**, no el portal: la app llama a `POST /api/m/action`, que autentica la sesión y le pasa el id al bot en `/api/internal/courier-action` (`x-internal-secret`). El bot ejecuta el mismo código que el botón de WhatsApp (`courier.ts`) —marca la hora, entrega el viaje, avisa al restaurante y a la central— desde `apps/bot/src/bot/courier-app-actions.ts`. Si el bot no responde, el paso **no** se hizo y la app lo dice (a diferencia de la central, que guarda el estado aunque WhatsApp falle).
- **El aviso corto** sale de `courierSay` (`notify.ts`): cada llamada dice qué hacer si el domiciliario usa la app (reemplazar por una línea, no mandar nada, o mandar igual).
- **Sondeo:** `/api/m/home` cada 4 s mientras la app está a la vista; la ruta, cada 10 s o cuando cambia lo que lleva; finanzas, cada 30 s.
- El dominio del portal para el enlace del aviso sale de `PORTAL_HOST` del bot; sin él, el aviso dice «Ábrelo en la app de Clapi» sin enlace.

## Probar

Pruebas automáticas (con Postgres de pruebas, ver `docs/OPERACION.md`): `bot/courier-app-actions.test.ts` (los pasos y el aviso corto), `bot/courier-app-route-order.test.ts` (el orden de la ruta, dobles toques, la central que reasigna a mitad, y 12 y 30 domiciliarios a la vez con rutas al azar y intentos de salirse de ella) y `apps/portal/src/app/api/m/m.test.ts` (login, sesiones, lo que trae cada pantalla).

**Carga con servidores de verdad:** con el portal y el bot prendidos (`BOT_ACTIVE=false`), `npm run bot:app:carga -- --motos 100 --pedidos 4` arma domiciliarios «Carga N» en la base local, los hace entrar y seguir su ruta toque a toque todos a la vez (con toques fuera de turno y dobles toques a propósito), revisa en la base que cada quien hizo su ruta completa y en orden, imprime los tiempos y borra lo que creó. Con 100 domiciliarios y 400 pedidos (800 pasos y 662 toques fuera de turno negados, sin pausa entre toques, en `next dev` en un portátil) no se coló ninguno; los pasos tardaron p50 1,3 s y p95 3,4 s, y el refresco de «Pedidos» p50 0,45 s: es el peor caso, todos a la vez y sin pensar.

**A mano:** con el compose local, crear un domiciliario en Flota, mandarle el enlace («Mandar enlace por WhatsApp»), abrirlo en el celular (o el navegador con vista móvil), asignarle un pedido desde Viajes y tocar los pasos mirando la tarjeta en el portal. Las pruebas sin base son `packages/shared/src/domain/courier-app.test.ts` y `apps/portal/src/lib/courier-session.test.ts`.

## Lo que no hace todavía

Ver [PLAN.md](PLAN.md), «App de los domiciliarios».
