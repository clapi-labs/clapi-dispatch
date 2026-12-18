# App de los domiciliarios: estado de la entrega (17/12)

Para quien conecte la rama `feat/app-enlace-de-acceso` con `dev`, la deje en staging y la pruebe antes de producción. Cómo funciona todo está en [APP-MOTORIZADOS](APP-MOTORIZADOS.md); lo que falta, en [PLAN](PLAN.md), «App de los domiciliarios».

## Qué incluye la rama

Se apoya en `app-motorizados` (la primera versión, migración `0047`) y le suma:

| Tema | Qué quedó |
|---|---|
| **Entrada** | Sin clave: enlace por WhatsApp de un solo uso (24 h), sesión de un año que se renueva. El enlace llega al terminar la activación, con «hola»/«activo»/«app» y desde Flota. Si la pierde, pide su número en `/m/entrar` y el bot manda otro |
| **Pantalla Pedidos** | Un solo paso a la vez, botón que se mantiene presionado, botones apilados iguales, teléfono con copiar y llamar, Waze y Google Maps, aviso corto al completar un paso. Con 2 o más pedidos, la cola en orden (solo códigos) |
| **Reloj** | Barra «A tiempo» con minutos aproximados (sin horas exactas), contador del paso del mismo color, margen del domiciliario ya contado, avisos suaves (solo pulsa el borde; rojo fuerte pasados 10 min). `domain/courier-timing.ts` |
| **Cancelar pedido** | Antes de recoger: vuelve a despacho y el engine no se lo ofrece de nuevo a esa moto. Ya recogido: avisa a la central y pausa su chat |
| **Toque fantasma** | Al completar un paso se ignoran los toques hasta soltar el dedo (antes se abría «¿El cliente no contesta?») |
| **GPS** | Sin señal no recibe pedidos nuevos (el engine ya lo excluía). La app muestra «Sin señal · N min»; por WhatsApp, recordatorios a los 15, 30 y 60 min |
| **Terminar el turno** | «Desactivado» o el interruptor con pedidos encima: no recibe más y queda desconectado al cerrar lo último; «activo» lo deshace |
| **Ruta manda** | El servidor rechaza pasos fuera de turno (409) |

## Migraciones nuevas

- `0048_enlace_de_acceso_app`: `courier_app_links` y ajustes de sesión.
- `0049_terminar_turno`: `couriers.shift_ending_at`.

Si `dev` ya trae migraciones con esos números, renumerar (como se hizo con el cuadre semanal) y revisar que sigan idempotentes. Sin la `0049` aplicada, fallan las pruebas y el engine al leer `couriers`.

## Para conectarla en staging

1. Traer `dev` a la rama, resolver el número de migraciones y correr `npm run db:migrate`.
2. Variables: el bot necesita `PORTAL_HOST` (dominio de la app para el enlace; sin él el aviso sale sin enlace) y `INTERNAL_SECRET` ya existente. El portal firma la cookie `courier_session` aparte de la de la central.
3. `/m` y `/api/m` no pasan por el proxy del portal (revisan su propia cookie): confirmar que Caddy los deja públicos en staging.
4. Crear o elegir un domiciliario de prueba en Flota → «Ver más» → App del domiciliario → «Mandar enlace por WhatsApp».
5. «Reemplaza a WhatsApp» solo vale cuando ya abrió la app en algún celular; antes los pedidos le siguen llegando por WhatsApp.

## Qué se probó

- Lint, tipos y pruebas completas en esta rama: 769 + 611 + 1105 pasan, ninguna falla (34 omitidas son de integración que ya lo estaban).
- A mano en local: entrada con enlace, pasos completos, cancelar antes y después de recoger, toque fantasma con eventos táctiles, GPS caído, cola y terminar turno.
- Carga: 100 domiciliarios a la vez sin que ninguno se saltara la ruta (`npm run bot:app:carga`).

**No se probó con un domiciliario real ni con WhatsApp real.** Antes de producción: que una moto abra el enlace desde su celular, instalarla, recibir un pedido con el celular bloqueado y ver si la línea de WhatsApp basta para enterarse.

## Qué falta (resumen)

- **Alertas push** a la moto con la app cerrada.
- **GPS desde la app** (hoy depende de Traccar Client).
- **Pendientes del turno** (datáfono y efectivo): la central no tiene dónde crearlos.
- **Avisos del reloj por WhatsApp o push** cuando le toca salir y no se mueve; recalcular las paradas que siguen cuando una se demora.
- **Flota**: mostrar quién está «terminando» el turno.
- **Calibrar** `TIMING` y medir el viaje con OSRM como el engine, con datos de la calle.

## El chatbot y las promesas a los restaurantes

La app **no** cambió lo que el bot promete. Hoy el bot sigue como el 16/12 (`pickupPromise` y `promiseText`, [TIEMPOS-Y-RUTA](TIEMPOS-Y-RUTA.md)): rangos redondeados («máximo 10», «10 - 15», «unos 25 minutos») y el aviso de mucha demanda solo desde los 25 min, sin decir cuánto se pasa de la comida. Las decisiones del 16/12 para el bot, que siguen sin hacerse, quedan para después de conectar la app:

- Decir la promesa **como hora** («llega a las 12:05»), correcta.
- Contar la espera **desde que el pedido está listo**.
- Con demanda alta o muy alta, **decir la hora real y por qué** antes de que confirme.
- Un margen para el domiciliario calculado con datos de la app.
- Corregir la promesa sobre la marcha si una parada se demora.
