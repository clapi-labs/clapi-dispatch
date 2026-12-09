# Plan de trabajo

**Lo que falta, en un solo lugar.** Los demás documentos describen cómo funciona el sistema hoy; lo pendiente, las preguntas abiertas y las decisiones que faltan van aquí y en ningún otro lado. Cómo se trabaja (ramas, PR, pruebas): [README](../README.md).

Estado al 9 de diciembre de 2026.

## Dónde estamos

- **Staging** (`dev`, despliegue automático) tiene el sistema completo, con lo de demanda alta y tiempos (#164 a #171, algoritmo 2026.12.5), y lo están probando restaurantes reales con el simulador de motos encendido.
- **Producción** está montada y vigilada desde el 21 de noviembre (#118): servidor propio, respaldo nocturno con restauración probada, avisos de caída por Telegram y las zonas de servicio cargadas. Corre una versión vieja (`a86cda0`, sin los PR #129 a #171) y **el bot está apagado**: todavía no atiende a nadie. El número oficial ya está conectado (8/12), pero **la configuración del cliente no está cargada**: al 8/12 la base de producción no tiene tabla de tarifas, `engine_config` (sin él rige `auto`), `routing_config`, horario, datos del negocio ni video de activación, y tiene 0 restaurantes. Solo están las 77 zonas y los 19 domiciliarios.
- **Domiciliarios:** ya están agregados en Flota de producción con Traccar configurado (3/12). Falta que cada uno escriba «hola» al número oficial el día de la salida: ahí el bot les pide la autorización de datos y comprueba el GPS ([FLUJO-DOMICILIARIO](FLUJO-DOMICILIARIO.md), «Activación»).
- **Capacidad:** la prueba de carga del 1/12 aguanta 10 veces la hora pico de 500 servicios al día sin errores; no hace falta un servidor más grande ([CAPACIDAD](CAPACIDAD.md), «Prueba de carga del despacho»).

## 1. Para salir a producción

En este orden; lo de Meta se arranca ya porque es lo más lento.

| | Qué | Quién | Estado |
|---|---|---|---|
| 1 | **Número oficial en Meta:** número nuevo solo para el bot, token permanente (usuario del sistema), método de pago y webhook apuntando a producción | Dueño | En curso: app nueva en el portafolio Clapi Labs, número verificado y registrado, secretos cargados y webhook verificado (8/12). Falta publicar la app (necesita la política de privacidad pública, que llega con el paso 2 y los datos del paso 3) y el método de pago |
| 2 | **Pasar `dev` a `main` y desplegar** con `deploy-prod.yml` ([OPERACION](OPERACION.md), «Desplegar a producción») | Equipo | Pendiente |
| 3 | **Datos de la política de privacidad** (`PRIVACY_OWNER_*`: razón social, NIT, dirección, correo, teléfono) | Cliente → dueño | Esperando al cliente |
| 4 | **Video de activación** subido a producción (`upload-courier-video.sh`) | Dueño | Pendiente |
| 5 | **Cargar la configuración de producción desde el portal** (no por script): tabla de tarifas, `engine_config.mode` en `manual` hasta que el cliente decida, `routing_config.porCalle`, horario, datos del negocio, restaurantes del piloto y `PORTAL_ADMIN_EMAILS`. Corregir en Flota el domiciliario con número extranjero guardado con 57 | Dueño | Pendiente: al 8/12 no hay nada de esto |
| 6 | **Prender el bot** (`BOT_ACTIVE=true`), un pedido de prueba y los domiciliarios escriben «hola» | Dueño | Pendiente |
| 7 | **Piloto:** 2 o 3 restaurantes la primera semana; se abre a todos tras 5 días sin pedidos perdidos. Luego arranca el mes de prueba | Dueño + cliente | Pendiente |

Para que el bot sí les pida la autorización a los domiciliarios, entre la configuración de Traccar y la salida debe pasar más de un día con la app apagada: el sistema borra las ubicaciones de más de 24 horas y la activación solo corre para quien no tiene ubicación reciente.

## 2. Antes de salir: revisión

| Qué | Para qué | Estado |
|---|---|---|
| **Robustez** | Que un error inesperado en un chat no deje al restaurante sin respuesta ni frene a los demás: aviso de problema técnico, a la central tras dos fallas, recuperar los mensajes sin responder después de un reinicio, apartar el viaje que hace fallar al algoritmo y alertar si la asignación automática se detiene. Si OpenAI falla dos veces seguidas el chat ya pasa a la central (#157) | Borrador de issue, sin publicar |
| **Costo y volumen por servicio** (#154) | Que el mes de prueba sirva para cotizar con datos reales; tiene que estar en producción desde el primer día | PR #155 al día con `dev` (9/12). Falta en staging: `PORTAL_ADMIN_EMAILS`, un pedido, llenar todos los precios en Costos, correr `deploy/usage-history.sh` y comparar un día con WhatsApp Manager y OpenAI ([METRICAS-Y-COSTOS](METRICAS-Y-COSTOS.md)) |
| **Topes de gasto** | Dos proyectos en OpenAI (staging y producción) con su llave y un tope bajo en staging, y cuotas diarias en Google. El 4/12 OpenAI se quedó sin crédito para los dos | En parte: producción tiene su propia llave desde el 8/12; faltan el tope de staging y las cuotas de Google |
| **Prueba de demanda alta** en staging | 10 a 15 pedidos en 15 minutos: de 112 decisiones del algoritmo solo 4 fueron en demanda alta | En parte: los escenarios automáticos (`npm run bot:escenarios`, #170) corren ráfagas con el engine de verdad, y la de 25 pedidos con 4 motos pasó de 15 promesas vencidas a 1 (#171). Falta verla en staging con el simulador y el portal |
| **Prueba de fallas** | Apagar o volver lentos OpenAI, OSRM, el engine y WhatsApp; reiniciar Postgres y el servidor. Debe degradar a manual y recuperarse solo. Va después de la robustez | Sin empezar |
| **Plan B en una página** y simulacro con el cliente | «Si pasa X, haz Y»: pausar el bot, engine en manual, volver a la versión anterior, restaurar un respaldo | Sin empezar |
| **Celulares reales en staging** | Alertas al celular con el celular bloqueado (Android y iPhone), y un encargo de punta a punta con un domiciliario | En parte: el GPS real ya se probó |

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

## 4. Después de salir

- **Mes de prueba:** al cerrarlo, volumen real, costo real por servicio y la lista de mejoras.
- **Verificar costos:** qué categoría cobra Meta por cada mensaje en WhatsApp Manager, la factura de Hetzner, y si aplica IVA a Meta, OpenAI y Google.
- **Medir el GPS en la calle:** el error de las llegadas en conjuntos y zonas densas, para ajustar `gpsArrivalMeters` y `gpsDwellSeconds`, y si con la moto quieta Traccar reporta cada 10 s o cada 60 s.
- **Comparar el engine con la central:** por pedido, a quién eligió el engine y cuántas veces la central lo corrigió (`engine_evaluations`). Es la base para pasar a `auto`.
- **Apagar el simulador de staging** cuando los restaurantes terminen de probar.
- **Pasar las cuentas a sus dueños** (#41): GitHub, Meta, OpenAI, Google y Hetzner.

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

**Despacho**
- Cuota justa: la equidad usa el promedio de entregas del grupo; debería usar la cuota 1/N del turno y la hora real desde la que cada moto está disponible (`cuota`, `disponible_desde_ts` en `apps/bot/src/dispatch/engine-request.ts`).
- Tiempos de Google para las 3 finalistas: por decidir si vale la pena frente a OSRM (costo por pedido, modo moto en Colombia, términos de caché).
- Registrar los reportes de GPS descartados (identificador desconocido, precisión de más de 100 m) y mostrarlos en el portal: hoy `/api/gps` no deja rastro.
- Margen de unos 300 m en el borde de un rango de la tabla de tarifas.

**Portal**
- Teléfonos de otros países en Flota: aviso del indicativo y poder editar el teléfono (un número extranjero guardado con 57 no recibe mensajes).
- Registro de quién hizo cada acción manual (asignar, pasar a otra moto, cancelar, marcar entrega).
- Aviso si la central escribe un precio raro al responder una consulta (por ejemplo $200).
- PDF y documentos en los chats (hoy solo imágenes); enviar imágenes y PDF desde el portal.
- Fotos de restaurantes y domiciliarios en la lista de chats y en Viajes; porcentaje de la agencia editable (hoy fijo en `AGENCY_RATE`, 10 %); servicios por método de pago en Finanzas.
- Desactivar un usuario del portal desde la pantalla (hoy solo en la base, [SEGURIDAD](SEGURIDAD.md)).
- Buscador y «cargar más» en Conversaciones; buscar por restaurante en Viajes.
- «Pedir ubicación» en Flota a una moto sin señal (fuera de 24 h necesita una plantilla aprobada por Meta).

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
| Demanda alta y tiempos | Margen de despacho por viaje, cupo de 5, tiempo antes de confirmar con techo de 40 min, hora prometida y reservas en ráfaga, página Tiempos (prometido contra real), escenarios automáticos del bot | #164–#168, #170, #171 |
| Domiciliario | Mensajes y botones por fase, pendientes de regreso, «desactivado», quitado de la flota, GPS con Traccar, activación con consentimiento y video | #44, #52, #70, #134, #129, #130 |
| Portal | Alertas al celular, cancelar con cobro, imágenes en los chats, Finanzas semanal con PDF, login corto y enlaces de un solo uso | #46, #87, #141, #105, #104, #122 |
| Pruebas | Pruebas de integración con Postgres real y cobertura del flujo del restaurante, del domiciliario y del portal | #95–#99, #101 |
