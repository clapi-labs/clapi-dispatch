# Qué está probado

Qué se ha probado del sistema, dónde y con qué evidencia. Lo que falta probar está en [PLAN.md](PLAN.md), «Antes de salir: revisión»; aquí solo se registra lo que ya se hizo. Al probar algo nuevo, se actualiza su fila.

Estado al 9 de diciembre de 2026.

- **Automática:** corre sola en CI (`npm test`, `npm run test:integration`, las pruebas del engine y los escenarios del bot).
- **Staging:** a mano, con el número de prueba de Meta, restaurantes reales o el simulador.
- **Producción:** con el número oficial, motos o celulares de verdad.

✅ probado y funciona · 🟡 en parte · ❌ sin probar · — no aplica

## Restaurante

| Qué | Automática | Staging | Producción | Evidencia |
|---|---|---|---|---|
| Pedido simple y por partes | ✅ | ✅ | ✅ | `order`, `intake`, `turns`, escenarios (#170). Restaurantes reales en staging (29/11 al 3/12, arreglos en #156). Producción: 9/12 |
| Varios pedidos en un mensaje, corregir un dato antes de confirmar | ✅ | ✅ | ❌ | `order.test.ts`, escenarios |
| Cotización con la tabla por km, el ajuste de la zona y los km por calle | ✅ | ✅ | ✅ | `fare`, `quote`, `road-distance`. Producción: 9/12, zona con ajuste |
| Foto de un pedido; varias fotos seguidas | ✅ | ✅ | ❌ | `extraction`, #146 |
| Conjunto sin torre ni apartamento: el bot los pide | ✅ | 🟡 | ❌ | `address-*`, #148 |
| Dirección que el mapa no ubica: consulta a la central | ✅ | ✅ | ❌ | #150, #151 |
| Cliente que no contesta, cancelar con cobro, pasar el chat a la central | ✅ | ✅ | ✅ | `cancel`, `notify`. Producción: 9/12. Ahí, a «No quiere responder el cliente» después del aviso el bot contestó como si fuera un pedido nuevo: está en el plan |
| Fuera de horario: «A esta hora ya no recibimos servicios…», sin «para tu restaurante» | ✅ | ❌ | ❌ | `service-hours.test.ts`, `order.test.ts`, #172. En producción el texto viejo ya no está en el bot (revisado el 9/12) |
| Tiempo de recogida antes de confirmar, techo de 40 min, «no recibido» por demanda | ✅ | 🟡 | ❌ | `pickup-promise`, `order.test.ts`, escenarios; #166, #171. Solo sale con motos que mandan GPS: el 9/12 en producción no había ninguna y el resumen salió sin tiempo, como debe |
| OpenAI falla dos veces y el chat pasa a la central con el pedido intacto | ✅ | ✅ | — | #157. En staging pasó de verdad el 4/12, sin crédito |
| Places y Geocoding con la llave de producción | — | — | ✅ | 4/12, llamada desde el bot de producción |

## Despacho

| Qué | Automática | Staging | Producción | Evidencia |
|---|---|---|---|---|
| Engine: casos, rutas con comida a bordo, datáfono, plata, sin vueltas raras | ✅ | ✅ | — | 32 casos y pruebas del engine; #157 (algoritmo 2026.12.1) |
| Margen de despacho, cupo de 5, hora prometida, ráfagas sin prometer de más | ✅ | 🟡 | — | `test_margen_y_paradas.py`, `test_promesa.py`, `npm run bot:escenarios` (#164 a #171). Ráfaga de 25 pedidos con 4 motos: de 15 promesas vencidas a 1. Falta verlo en staging con el simulador y el portal |
| Asignar a mano desde la central (producción sale en `manual`) | ✅ | ✅ | ✅ | `trips.test.ts`, `trip-lifecycle`. Producción: 9/12 |
| Carga: 10 veces la hora pico de 500 servicios al día | — | ✅ | — | 1/12, [CAPACIDAD](CAPACIDAD.md): 0 errores y 0 viajes dobles; lo primero que se satura es el CPU de OSRM |

**Límite conocido:** con el cupo exacto (por ejemplo 20 pedidos para 4 motos de 5), la asignación va pedido por pedido y a veces una promesa queda unos minutos tarde. Para que sea cero habría que repartir varios pedidos a la vez, y se decidió no hacerlo por ahora.

## Domiciliario

| Qué | Automática | Staging | Producción | Evidencia |
|---|---|---|---|---|
| Mensajes y botones por fase: pedido nuevo, «Recogí» con «Quedé debiendo», «Cliente no contesta», devolución con cobro, aviso de pagar | ✅ | 🟡 | ✅ | `courier*`, `notify`. Producción: 9/12 con un celular de prueba |
| Conectarse y desconectarse («hola», «desactivado») | ✅ | ✅ | ✅ | Producción: 9/12 |
| Recordatorios por no salir a tiempo, portería | ✅ | 🟡 | ❌ | `notify`. En staging, solo con motos simuladas |
| GPS con Traccar | ✅ | ✅ | ✅ | `gps`. Domiciliarios de producción reportando bien desde el 4/12 |
| Activación: «hola», autorización de datos, video y verificación del GPS | ✅ | 🟡 | ✅ | `courier-onboarding`. Producción: 9/12 con un celular de prueba. Los domiciliarios reales la hacen el día de la salida |
| Cuadre semanal: el que debe no se conecta, «Pagó» en Finanzas | ✅ | ❌ | ❌ | `weekly-dues*`, `courier.test.ts`, `settlement.test.ts` (#172). En producción cuenta desde el 14/12 |
| Un encargo de punta a punta con un domiciliario real | — | ❌ | ❌ | |

## Central

| Qué | Automática | Staging | Producción | Evidencia |
|---|---|---|---|---|
| Viajes, conversaciones, imágenes, intervenir y devolver al bot | ✅ | ✅ | ✅ | Producción: 9/12 |
| Finanzas semanal, PDF, ajustes y recargo por datáfono | ✅ | 🟡 | ❌ | `settlement*`, `pdf`, `finance-adjustments` (#172) |
| Alertas al celular con el celular bloqueado (Android y iPhone) | ✅ | ❌ | ❌ | `push*` |
| Costo y volumen por servicio | ✅ | 🟡 | 🟡 | #155. Ya mide en los dos entornos; faltan los precios en Costos y comparar un día con WhatsApp Manager y OpenAI |

## Infraestructura

| Qué | Automática | Staging | Producción | Evidencia |
|---|---|---|---|---|
| Respaldo nocturno con restauración probada; avisos de caída por Telegram | — | ✅ | ✅ | #118 |
| Despliegue por hash a producción con `deploy-prod.yml` | — | — | ✅ | 9/12, PR #173 |
| Número oficial: mensaje que entra, webhook, app publicada | — | — | ✅ | 9/12 |
| Fallas: apagar o volver lentos OpenAI, OSRM, el engine y WhatsApp; reiniciar Postgres y el servidor | ❌ | ❌ | — | |
| Volver de una caída sin responder mensajes viejos ni crear pedidos dobles | 🟡 | ❌ | — | `processed_messages` evita los dobles; no se ha probado un reinicio a propósito |
