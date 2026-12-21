# Plan de trabajo

**Lo que falta, en un solo lugar.** Los demás documentos describen cómo funciona el sistema hoy; lo pendiente, las preguntas abiertas y las decisiones que faltan van aquí y en ningún otro lado. Cómo se trabaja (ramas, PR, pruebas): [README](../README.md).

Estado al 9 de diciembre de 2026 (noche). Lo que ya está probado, y dónde: [PRUEBAS](PRUEBAS.md).

## Dónde estamos

- **Producción** corre lo mismo que staging (PR #173, `9298e3e`, 9/12) y **el bot está prendido** en el número oficial. Tiene cargada la configuración real, copiada de staging: tabla de tarifas, reglas de precio, 80 zonas, los restaurantes, km por calle y el engine en `manual`. El video de activación ya está subido. El 9/12 se hizo una prueba de punta a punta con un celular como restaurante y otro como domiciliario, y funcionó como en staging. Los datos de esa prueba se borraron.
- **Staging** (`dev`, despliegue automático) es donde se prueba cada ajuste antes de pasarlo a producción. Lo están probando restaurantes reales con el simulador de motos encendido.
- **Domiciliarios:** los 19 están en Flota de producción con Traccar configurado (3/12). El día de la salida cada uno escribe «hola» al número oficial y hace la activación ([FLUJO-DOMICILIARIO](FLUJO-DOMICILIARIO.md), «Activación»).
- **Capacidad:** la prueba de carga del 1/12 aguanta 10 veces la hora pico de 500 servicios al día sin errores ([CAPACIDAD](CAPACIDAD.md), «Prueba de carga del despacho»).

## 1. Para salir a producción

| | Qué | Quién | Estado |
|---|---|---|---|
| 1 | **Ajustes que salieron en la prueba del 9/12**, primero en staging y luego a producción con un PR de `dev` a `main`. Uno ya visto: después del aviso «el cliente no contesta», a «No quiere responder el cliente» el bot contestó como si fuera un pedido nuevo | Equipo | Pendiente |
| 2 | **Datos de la política de privacidad** (`PRIVACY_OWNER_*`: razón social, NIT, dirección, correo, teléfono). Las claves no están en el `.env` de producción: se agregan, porque `set-secret.sh` solo cambia las que existen | Cliente → dueño | Esperando al cliente. La página es pública y la app de Meta ya está publicada; solo faltan los datos |
| 3 | **Flota de producción:** corregir el domiciliario con número extranjero guardado con 57; revisar los restaurantes que vinieron de staging (hora límite propia, alguno de prueba) | Dueño | Pendiente |
| 4 | **`PORTAL_ADMIN_EMAILS` en producción** con la cuenta de desarrollo: sin ella nadie ve Costos ni Tiempos | Dueño | Pendiente: hoy tiene un valor de relleno |
| 5 | **Tiempo antes de confirmar con una moto real:** el 9/12 el resumen salió sin tiempo. Con la moto de prueba era lo esperado (no manda GPS); con el celular de prueba falta ver si Traccar estaba reportando en ese momento | Equipo | Por revisar |
| 6 | **Traccar apagado más de un día** antes de la salida, para que la activación corra | Dueño → domiciliarios | Pendiente |
| 7 | **Piloto:** 2 o 3 restaurantes la primera semana; se abre a todos tras 5 días sin pedidos perdidos. Luego arranca el mes de prueba. El número tiene un tope de 250 conversaciones al día que inicia el negocio hasta que Meta verifique Clapi Labs | Dueño + cliente | Pendiente |

Para que el bot sí les pida la autorización a los domiciliarios, entre la configuración de Traccar y la salida debe pasar más de un día con la app apagada: el sistema borra las ubicaciones de más de 24 horas y la activación solo corre para quien no tiene ubicación reciente.

## 2. Antes de salir: revisión

| Qué | Para qué | Estado |
|---|---|---|
| **Robustez** | Que un error inesperado en un chat no deje al restaurante sin respuesta ni frene a los demás: aviso de problema técnico, a la central tras dos fallas, recuperar los mensajes sin responder después de un reinicio, apartar el viaje que hace fallar al algoritmo y alertar si la asignación automática se detiene. Si OpenAI falla dos veces seguidas el chat ya pasa a la central (#157) | Borrador de issue, sin publicar |
| **Costo y volumen por servicio** (#154) | Que el mes de prueba sirva para cotizar con datos reales; tiene que estar en producción desde el primer día | En producción desde el 9/12 (#155) y ya mide. Falta llenar todos los precios en Costos, correr `deploy/usage-history.sh` y comparar un día con WhatsApp Manager y OpenAI ([METRICAS-Y-COSTOS](METRICAS-Y-COSTOS.md)) |
| **Topes de gasto** | Dos proyectos en OpenAI (staging y producción) con su llave y un tope bajo en staging, y cuotas diarias en Google. El 4/12 OpenAI se quedó sin crédito para los dos | En parte: producción tiene su propia llave desde el 8/12; faltan el tope de staging y las cuotas de Google |
| **Prueba de demanda alta** en staging | 10 a 15 pedidos en 15 minutos: de 112 decisiones del algoritmo solo 4 fueron en demanda alta | En parte: los escenarios automáticos (`npm run bot:escenarios`, #170) corren ráfagas con el engine de verdad, y la de 25 pedidos con 4 motos pasó de 15 promesas vencidas a 1 (#171). Falta verla en staging con el simulador y el portal |
| **Prueba de fallas** | Apagar o volver lentos OpenAI, OSRM, el engine y WhatsApp; reiniciar Postgres y el servidor. Debe degradar a manual y recuperarse solo. Va después de la robustez | Sin empezar |
| **Plan B en una página** y simulacro con el cliente | «Si pasa X, haz Y»: pausar el bot, engine en manual, volver a la versión anterior, restaurar un respaldo | Sin empezar |
| **Celulares reales** | Alertas al celular con el celular bloqueado (Android y iPhone), y un encargo de punta a punta con un domiciliario | En parte: el GPS real y el flujo del domiciliario con un celular de prueba ya se probaron (9/12) |
| **Verificación del negocio en Meta** (Clapi Labs) | Sube el tope de 250 conversaciones al día que inicia el negocio | Sin empezar: se suben los documentos en el Security Center |

## 3. Preguntas para el cliente

Se mandan en un solo mensaje. Varias tareas dependen de ellas.

1. ¿El salto de +$3.000 entre 5 y 6 km de la tabla es a propósito?
2. ¿Qué tiempos quiere para las alertas y los recordatorios ([FLUJO-DOMICILIARIO](FLUJO-DOMICILIARIO.md), «Recordatorios»)? ¿A los cuántos minutos alertar si no marcan la entrega?
3. ¿Se cobra un pedido devuelto porque el cliente no contestó? ¿Se le paga al domiciliario? Hoy se cobra el domicilio.
4. Cancelado con el pedido ya recogido: ¿la moto cobra el domicilio completo al devolverlo?
5. ¿Cuándo pasa el engine a `auto` en producción, y con qué criterio se da por bueno (por ejemplo, llegada a la recogida igual o mejor que asignando a mano)?
6. Reglas de precio que falten (restaurantes que cobran distinto a ciertas zonas).
7. Demora del restaurante: ¿los 10 minutos de tolerancia cuentan desde la hora acordada? ¿Liberar al domiciliario es automático o lo decide la central?
8. ¿Le sirven los 30 minutos del aviso del datáfono, y el texto del aviso de portería?

## Rutas del algoritmo (20/12, siguiente después de la pestaña «Ruta»)

El 20/12 hubo 10 rutas ilógicas de 135 decisiones (1 a 4 los días anteriores): rutas al menos 1,2 km y 25 % más largas que el mejor orden posible, medidas por calle. Lo que hay que cambiar:

- **Reorganizar toda la ruta, no solo meter el pedido nuevo en un hueco** (`mejor_insercion` respeta el orden de lo que ya tiene): N-30 quedó «recoge, entrega, recoge el nuevo, lo entrega, recoge otro» con 16,5 km donde había una de 10,5. Si el domiciliario ordenó la suya en «Ruta», respetarla.
- **El canje de la maleta (2026.12.8) se acumula:** cada pedido nuevo compara contra la ruta de ese momento, y N-73 (Franco) quedó 41 min en la maleta con dos canjes seguidos. Contar lo que ya se retrasó a ese cliente y poner un tope al tiempo en la maleta.
- **Las vías de un solo sentido del OSRM:** Salsa y Ají → Bochalema da 3,1 km de ida y 0,5 de vuelta (N-60, Juan). En la app ya se corrige (`legKm`); falta en el engine (`apps/engine/calles.py`).
- **Medir cada versión contra las decisiones reales** de los días anteriores, por calle, antes de subirla (el análisis del 20/12 está hecho a mano; volverlo un script).

## App de los domiciliarios

La primera versión está en [APP-MOTORIZADOS](APP-MOTORIZADOS.md). Desde el 20/12 el domiciliario puede cambiar el orden de su ruta (pestaña «Ruta», arrastrando) y ve el teléfono del restaurante. Falta:

- **Mandar el enlace a los 19 domiciliarios** el día de la salida: escriben «hola» o «app» (así la ventana de 24 h de WhatsApp está abierta), o la central lo manda desde Flota a quien haya escrito hoy.
- **El reloj, de la pantalla a los avisos** ([APP-MOTORIZADOS](APP-MOTORIZADOS.md), «A tiempo o atrasado»): recordarle por WhatsApp o push cuando le toca salir y no se ha movido en 5 min; contar en el engine lo que se demora en cada parada (la entrega o la recogida que tarda más de lo calculado retrasa lo que sigue); y, con pruebas, avisar al restaurante que la moto llega más tarde. Calibrar los márgenes (`TIMING`) y medir el viaje con OSRM como el engine en producción.
- **Probarla con un domiciliario real** en staging antes de prender «reemplaza a WhatsApp» en producción: ver si el aviso corto y el sonido bastan para enterarse de un pedido con el celular bloqueado.
- **Alertas push a su celular** (hoy solo vibra y suena con la app abierta; el aviso con la app cerrada es la línea de WhatsApp).
- **Pendientes del turno** (la cuarta pestaña del diseño: devolver el datáfono a la central, entregar el efectivo): la central no tiene dónde crearlos todavía.
- **GPS desde la app**, para no depender de Traccar Client (en segundo plano un navegador no reporta bien).
- **Ver en Flota quién está «terminando»** el turno (`couriers.shift_ending_at`): hoy la central lo ve como ocupado hasta que cierra lo último.
- **Medir el tiempo del paso** en la calle: la app espera la respuesta del bot antes de refrescar (hasta 15 s).

## 4. Después de salir

- **Mes de prueba:** al cerrarlo, volumen real, costo real por servicio y la lista de mejoras.
- **Verificar costos:** qué categoría cobra Meta por cada mensaje en WhatsApp Manager, la factura de Hetzner, y si aplica IVA a Meta, OpenAI y Google.
- **Medir el GPS en la calle:** el error de las llegadas en conjuntos y zonas densas, para ajustar `gpsArrivalMeters` (50 m desde el 10/12; antes 100) y `gpsDwellSeconds`, y si con la moto quieta Traccar reporta cada 10 s o cada 60 s.
- **Comparar el engine con la central:** por pedido, a quién eligió el engine y cuántas veces la central lo corrigió (`engine_evaluations`). Es la base para pasar a `auto`.
- **Apagar el simulador de staging** cuando los restaurantes terminen de probar.
- **Ícono de la app de Meta** (opcional): se sube a mano en Configuración › Básica.
- **Pasar las cuentas a sus dueños** (#41): GitHub, Meta, OpenAI, Google y Hetzner.

### Direcciones

El directorio, la confirmación con las entregas, la revisión de la central, los alias y «Cómo va aprendiendo» están hechos ([DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «Directorio de direcciones»). Falta:

- **Places en Costos:** sus consultas se ven en «Direcciones», pero Costos no las cobra (se cobra aparte de Geocoding).

## 5. Mejoras sin fecha

Ninguna bloquea la salida. Antes de construir una, se vuelve issue con su criterio de éxito.

**Bot**
- Recogida de un restaurante nuevo verificada por la central: hoy, sin coordenadas registradas, se ubica lo que escribió como origen. Primero acordar el flujo ([DIRECCIONES-Y-ZONAS](DIRECCIONES-Y-ZONAS.md), «Cómo se ubica una dirección»).
- Torre y apartamento: medir con los viajes guardados cuántas entregas en conjuntos salieron sin ellos, y bajar ese número.
- Dos fotos de un mismo pedido (hoy cada foto es un pedido): requeriría una llamada al modelo por foto. En espera.
- Leer el contacto compartido de WhatsApp; un nombre que el bot toma con tilde y sin tilde no; una puerta «Torre» sin número que se acepta.
- Detalles de texto: quedan «¡!» en algunos mensajes; una dirección de un barrio con zona que salió sin cobertura (¿falta zona?).
- Sin confirmación para restaurantes de confianza, y registro de restaurantes nuevos con botones.
- Direcciones que el mapa no ubica: guardar las que la central aprobó sin punto para que alguien las marque en el mapa con calma, y la próxima vez se cotice sola.
- Pendientes del 16/12 (fallas del piloto), sin hacer:
  - Consulta de demora o estado con 2 o más pedidos: preguntar siempre «¿por cuál pedido?» con botones, también cuando viene como reclamo (hoy con reclamo responde el estado de cada uno).
  - Reclamos sueltos («???», «¿y?») y quejas: pasarlos a la central con un motivo claro antes del «Te transferiré», en vez de insistir con la misma pregunta.
  - Doble respuesta a una misma ráfaga (el precio y 8 s después otro «Anotado» con la misma pregunta): no se logró reproducir; revisar con los registros de un caso real.
  - Respuesta inmediata cuando la confirmación llega escrita («confirmo») y no con el botón: hoy espera los 6 s.
  - Mensajes automáticos a domiciliarios que molestan («terminado», «entregado», «tienes otro pedido cerca», «ya no está a tu nombre», avisos de conexión): falta que la central diga cuáles quitar.
  - Frases de portería con negación («no hay portería», «sin portería») no se probaron contra el lector de puertas.

**Despacho**
- Cuota justa: la equidad usa el promedio de entregas del grupo; debería usar la cuota 1/N del turno y la hora real desde la que cada moto está disponible (`cuota`, `disponible_desde_ts` en `apps/bot/src/dispatch/engine-request.ts`).
- Tiempos de Google para las 3 finalistas: por decidir si vale la pena frente a OSRM (costo por pedido, modo moto en Colombia, términos de caché).
- Registrar los reportes de GPS descartados (identificador desconocido, precisión de más de 100 m) y mostrarlos en el portal: hoy `/api/gps` no deja rastro.
- Margen de unos 300 m en el borde de un rango de la tabla de tarifas.

**Portal**
- Registro de quién hizo cada acción manual (asignar, pasar a otra moto, cancelar, marcar entrega).
- Aviso si la central escribe un precio raro al responder una consulta (por ejemplo $200).
- Fotos de restaurantes y domiciliarios en la lista de chats y en Viajes; porcentaje de la agencia editable (hoy fijo en `AGENCY_RATE`, 10 %); servicios por método de pago en Finanzas.
- Desactivar un usuario del portal desde la pantalla (hoy solo en la base, [SEGURIDAD](SEGURIDAD.md)).
- Buscador y «cargar más» en Conversaciones; buscar por restaurante en Viajes.
- «Pedir ubicación» en Flota a una moto sin señal (fuera de 24 h necesita una plantilla aprobada por Meta).

- **Sin WhatsApp al domiciliario** (fase 1 hecha: el aviso de pedido nuevo va por la app con respaldo a los 90 s; ver docs/APP-MOTORIZADOS.md). Fases siguientes: (2) cancelaciones, pedidos quitados, cambios y «la comida ya está lista» solo por la app, con respaldo por WhatsApp si no se abre en 60 s; (3) el cierre del día: hecho, va como aviso «Mira tu reporte de hoy» que abre Finanzas en la app (docs/FLUJO-DOMICILIARIO.md); (4) avisos de GPS y de conexión por la app. Medir antes: cuántos avisos salen por push y cuántos caen al respaldo.
- App Android nativa (envoltura de la app del domiciliario) para el aviso fuerte de pedido nuevo con la app cerrada: tono largo propio, vibración y pantalla completa sobre el bloqueo, y un servicio activo que ayude al GPS. Una notificación web no puede hacerlo (docs/APP-MOTORIZADOS.md, «Avisos en el celular»). 19 de 20 domiciliarios usan Android.

**Mantenimiento**
- PR de Dependabot pendientes (#123, #124, #137 a #140).
- Respaldo de la base cifrado y fuera del servidor, con 30 días: hoy queda en el mismo disco (7 días) más los backups de Hetzner ([SEGURIDAD](SEGURIDAD.md), «Backups»).
- Copia aparte de `terraform.tfstate` de cada entorno.

## 6. Decisiones tomadas

Lo que ya se decidió y no se reabre sin una razón nueva.

- **El repositorio sigue público** (8/11). Privado costaría Actions y la protección de ramas. Mientras sea público: nada de teléfonos, nombres, direcciones ni coordenadas reales en el código, las pruebas, los commits ni los documentos. Si se retoma: `deploy.sh` baja `compose.yml` y el `Caddyfile` de GitHub sin credenciales, así que primero va una deploy key de solo lectura en cada servidor (versión lista en el PR #27, cerrado sin merge); las imágenes de GHCR son públicas y habría que publicarlas con otros nombres.
- **Staging se mantiene** junto a producción: ahí se prueba cada arreglo, y en Hetzner apagarlo no ahorra.
- **El engine es el único asignador automático** (#76); lo que no asigne, lo asigna la central.
- **Cupo de 5 pedidos por moto** en demanda alta y baja (#162); mandan las reglas de tiempo. Sin tercer nivel de demanda, sin máximo de tiempo en la maleta hasta tener datos y sin repartir varios pedidos a la vez.
- **El tiempo de recogida se dice antes de confirmar** (#160), con techo de 40 min: con más, el pedido no se recibe y el bot dice cuándo volver a escribir. La página Tiempos es solo para desarrolladores.
- **WhatsApp de producción en una app propia** del portafolio Clapi Labs, aparte de la de staging: una app tiene un solo webhook de WhatsApp.
- **Un servicio termina al entregarse**; el regreso al restaurante es un pendiente aparte que lleva el domiciliario. La agencia no maneja bases ni montos.
- **Cancelar:** el domicilio se cobra si la moto ya salió del restaurante con el pedido; la central lo puede cambiar.
- **Encargos:** los coordina y asigna la central; el algoritmo no los toca.
- **La recogida de un restaurante nuevo la verifica la central a mano**, no Google ni Places.
- **OpenAI:** el nivel actual alcanza (2.000.000 de tokens por minuto con `gpt-4o-mini`); el límite es por cuenta y por modelo, no por llave.
- **No hay coexistencia con WhatsApp Business:** el número del bot es solo para el bot y los chats viven únicamente en el portal.

## Hecho

Por objetivo, con su PR. El detalle de cada tema está en su documento.

| Tema | Qué | PR |
|---|---|---|
| Infraestructura | CI en cada PR, despliegue automático a staging, avisos de caída, respaldo nocturno, servidor de producción, monitoreo y retención de datos | #80, #84, #55, #79, #128, #106 |
| Bot | Un turno = una respuesta, borrador que vence, cancelar, zonas de servicio, horario por zona, torre y apto por el punto, varias fotos, encargos, Places cuando Geocoding no encuentra, el bot actúa sobre los pedidos en la calle | #25, #49, #136, #147, #148, #146, #131, #156 |
| Precio | Tabla por km más ajuste por zona, km por calle (Google Routes con respaldo en OSRM), reglas de precio restaurante → zona | #54, #63, #75, #149 |
| Despacho | Engine en `auto` como único asignador, demanda medida, regresos al restaurante, administradores, rutas sin vueltas raras | #78, #69, #68, #127, #157 |
| Salida a producción | `dev` a `main` y despliegue, configuración real copiada de staging, número oficial con la app de Meta publicada, video de activación, prueba de punta a punta (9/12) | #173 |
| Finanzas | Cuadre semanal, ajustes de lo cobrado, recargo por datáfono, mensaje de cierre general; costo y volumen por servicio | #172, #155 |
| Demanda alta y tiempos | Margen de despacho por viaje, cupo de 5, tiempo antes de confirmar con techo de 40 min, hora prometida y reservas en ráfaga, página Tiempos (prometido contra real), escenarios automáticos del bot | #164–#168, #170, #171 |
| Domiciliario | Mensajes y botones por fase, pendientes de regreso, «desactivado», quitado de la flota, GPS con Traccar, activación con consentimiento y video | #44, #52, #70, #134, #129, #130 |
| Portal | Alertas al celular, cancelar con cobro, imágenes en los chats, Finanzas semanal con PDF, login corto y enlaces de un solo uso | #46, #87, #141, #105, #104, #122 |
| Pruebas | Pruebas de integración con Postgres real y cobertura del flujo del restaurante, del domiciliario y del portal | #95–#99, #101 |
