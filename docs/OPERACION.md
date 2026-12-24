# Operación: acceso, cambios y despliegue

Guía práctica para cualquiera del equipo. El porqué de cada decisión está en [`INFRAESTRUCTURA.md`](INFRAESTRUCTURA.md).

## Guía rápida

```bash
# Entrar al servidor (la primera vez responde "yes" a la huella)
ssh -i ~/.ssh/clapi_ed25519 tu_usuario@staging.dispatch.clapi.solutions
cd /opt/dispatch

# Estado
docker ps                                   # todos (healthy)
cat .tag                                    # versión desplegada
docker logs --tail 50 dispatch-bot-1        # registros del bot

# Desplegar un commit (después de que images.yml esté en verde)
./deploy.sh deploy <hash-de-40-caracteres>  # git rev-parse HEAD en tu equipo

# Cambiar un secreto y aplicarlo
./set-secret.sh NOMBRE_VARIABLE
./deploy.sh deploy "$(cat .tag)"
```

Lo importante:
- Trabaja en una rama desde `dev` y vuelve con un PR a `dev`. El merge a `dev` construye las imágenes y despliega staging solo. Lo que hay por hacer: [`PLAN.md`](PLAN.md).
- Los secretos solo viven en `/opt/dispatch/.env`. Nunca en el repo ni en el chat.
- Para volver atrás, despliega el hash anterior.
- ¿Sin acceso? Sigue [ACCESO-SERVIDOR.md](ACCESO-SERVIDOR.md): genera tu llave y pásale la `.pub` al administrador.

## Entornos y direcciones

| Entorno | Portal | Bot (webhook de Meta) |
|---|---|---|
| Staging | https://staging.dispatch.clapi.solutions | https://bot.staging.dispatch.clapi.solutions |
| Producción | https://dispatch.clapi.solutions | https://bot.dispatch.clapi.solutions |

Salud del sistema: `https://bot.staging.dispatch.clapi.solutions/api/health` → `{"ok":true}` (200) o `{"ok":false}` (503). Qué falló queda en los registros del bot (`docker logs dispatch-bot-1 | grep health`). Lo vigila el monitoreo externo: ver «Avisos».

## 1. Entrar al servidor

Cómo crear tu llave, pedir acceso y conectarte: [ACCESO-SERVIDOR.md](ACCESO-SERVIDOR.md). Solo hay acceso por llave, sin `root` ni contraseña; todo vive en `/opt/dispatch`. A producción entra solo quien lo necesita.

### Quitar o dar acceso (administrador de infraestructura)
Editar `infra/access/admins.json` (usuario → llave pública), commitear y correr:
```bash
infra/scripts/sync-admins.sh tu_usuario@staging.dispatch.clapi.solutions
```
Crea las cuentas que falten, actualiza llaves, elimina las que ya no estén y reescribe `AllowUsers`. Se niega a correr con una lista vacía o inválida.

## 2. Flujo de trabajo y CI

1. Cada tarea en su propia rama desde `dev` actualizado (`feat/…`, `fix/…`, `docs/…`, `chore/…`), con un PR hacia `dev` que otra persona revisa. Commits en español, en el estilo del historial (ver `CLAUDE.md`).
2. Antes del PR, en tu equipo: `npm run lint`, `npm run typecheck`, `npm test` y `npm run build`. CI corre lo mismo en cada PR y `dev` no deja mezclar si falla.
3. **Push a `dev`** (el merge del PR) → `images.yml` construye y publica las imágenes en GHCR con el hash del commit y, si todas salieron, `deploy-staging.yml` lo despliega a staging solo (sección 3). **Push a `main`**: solo publica las imágenes; **no despliega nada**.
4. **PR de `dev` hacia `main`** → `ci.yml` corre lo mismo. Debe quedar en verde antes de desplegar a producción (sección 3b).
5. Cambios de esquema: edita `packages/shared/src/db/schema.ts`, corre `npm run db:generate` y commitea la migración nueva en `packages/shared/drizzle/`. Si falta, el CI falla.

Seguimiento: pestaña *Actions* del repositorio.

### Pruebas de integración

Las `*.integration.test.ts`, las del portal (`apps/portal/src/**/*.test.ts`: sesiones, `proxy.ts` y las APIs operativas; `npm run test:portal`) y las del bot `order.test.ts` (máquina de estados del restaurante), `courier.test.ts` (flujo del motorizado), `notify.test.ts` (avisos y tick), `intake.test.ts` (a quién va cada mensaje), `dispatch/engine.test.ts` y `app/api/internal/tick/route.test.ts` (asignación y tick, con un engine de mentiras), `dispatch/engine.real.test.ts` (el mismo tick contra el engine de verdad: levanta `apps/engine/api.py`, necesita `python3`; con `REQUIRE_REAL_ENGINE=1` falla si no lo hay) y las de los webhooks `app/api/webhook/whatsapp/route.test.ts` y `app/api/gps/route.test.ts`, con OpenAI, WhatsApp y Google simulados, corren contra un Postgres de verdad (helper `@dispatch/shared/db/test-db`: valida que la base se llame «test», la vacía entre pruebas y trae factories de restaurante, conversación, motorizado, viaje y asignación). En local, con Docker (la base se **vacía**: usa una de tirar):

```bash
docker run -d --rm --name dispatch-test-pg -e POSTGRES_USER=dispatch -e POSTGRES_PASSWORD=test -e POSTGRES_DB=dispatch_test -p 55432:5432 postgres:17-alpine && DATABASE_URL=postgres://dispatch:test@localhost:55432/dispatch_test npm run db:migrate && TEST_DATABASE_URL=postgres://dispatch:test@localhost:55432/dispatch_test npm test
```

**Escenarios automáticos** (#169, `apps/bot/src/escenarios/escenarios.test.ts`): en vez de pedir a mano por WhatsApp en staging, `npm run bot:escenarios` arma restaurantes y motos con su posición y lo que llevan, escribe como el restaurante, confirma y corre el tick con el engine de verdad, contra la misma base de pruebas. Al final imprime un reporte con ✅/❌ por escenario, la conversación de los que fallan y el resumen de las ráfagas de demanda alta (cuántos se confirmaron y se rechazaron, cuántos lleva cada moto, qué tiempos se dijeron y cuántas promesas ya ve vencidas el engine). WhatsApp y Google van simulados; OpenAI también, salvo con `ESCENARIOS_OPENAI=1`, que usa el modelo de verdad (el comando lee `.env.local`, de donde salen la llave y, si está, `TEST_DATABASE_URL`; gasta y puede variar un poco). Corre también en CI con `npm test`. Un escenario nuevo es un `it(...)` más en ese archivo: `restaurant`, `moto` y `carrying` arman el mundo, `chat(r).pide(...)` y `.confirma()` hablan como el restaurante, y `runTick()` despacha. Un problema conocido se marca con `{ todo: "…" }`: sale en el reporte sin tumbar CI. Con `ESCENARIOS_DETALLE=1` el reporte de las ráfagas trae, pedido por pedido, lo que se dijo, lo calculado y lo que quedó al asignar. En las ráfagas el reloj es simulado: pasan los minutos y el engine despacha cada pedido a su hora, sin esperar de verdad.

```bash
TEST_DATABASE_URL=postgres://dispatch:test@localhost:55432/dispatch_test npm run bot:escenarios
TEST_DATABASE_URL=… ESCENARIOS_OPENAI=1 npm run bot:escenarios   # con OpenAI de verdad
```

`npm run test:integration` corre solo las `*.integration.test.ts`. Sin `TEST_DATABASE_URL` todas se saltan (`npm test` no la necesita). En CI las corre el job `integration` (`npm test` con la base) con `REQUIRE_TEST_DATABASE=1`: si falta la base, fallan en vez de saltarse.

## 3. Desplegar a staging

### Automático

Cada merge a `dev` se despliega solo: cuando `images.yml` termina en verde, su trabajo **Staging** (`deploy-staging.yml`) entra por SSH como el usuario `deploy` y ejecuta `deploy <hash>` con el hash exacto que se construyó; luego comprueba que `https://bot.staging.dispatch.clapi.solutions/api/health` responda 200 `{"ok":true}`. Se sigue en la pestaña *Actions*. Si algo falla, el trabajo queda en rojo y staging vuelve a la versión anterior (`cat /opt/dispatch/.tag` lo confirma).

**Desplegar o volver atrás a mano desde GitHub:** Actions → *Desplegar a staging* → *Run workflow*, con el hash de 40 caracteres (vacío = el último de la rama elegida). Las imágenes de ese hash tienen que estar en GHCR, es decir, el commit tiene que haber pasado por `images.yml` en `dev`.

**Configuración única (administrador).** En *Settings → Secrets and variables → Actions* (o en el entorno `staging`):

| Secreto | Qué es |
|---|---|
| `STAGING_SSH_KEY` | La llave **privada** que corresponde a `deploy_public_key` de `infra/staging/terraform.tfvars` (usuario `deploy`) |
| `STAGING_SSH_KNOWN_HOSTS` | La huella del servidor, para no confiar en lo que conteste la red |

Variables opcionales: `STAGING_HOST` (por defecto `staging.dispatch.clapi.solutions`) y `STAGING_HEALTH_URL`.

La huella se obtiene desde una red de confianza, y se compara con la del servidor entrando una vez como administrador (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`):
```bash
ssh-keyscan -t ed25519 staging.dispatch.clapi.solutions   # pega la línea completa en STAGING_SSH_KNOWN_HOSTS
```
Si se recrea el servidor, la huella cambia y hay que volver a cargarla.

**Si nadie conserva la llave privada de `deploy`:** generar un par nuevo (`ssh-keygen -t ed25519 -f deploy_key -N "" -C "github-actions-deploy"`), guardar la privada en `STAGING_SSH_KEY`, borrarla del equipo, y poner la pública en `deploy_public_key` de `infra/staging/terraform.tfvars`. Cloud-init solo corre al crear el servidor, así que en el existente hay que actualizar a mano `/home/deploy/.ssh/authorized_keys` conservando el prefijo `command="/opt/dispatch/deploy.sh",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ` delante de la llave nueva. La llave `deploy` solo puede ejecutar `deploy.sh`; no se usa ni root ni un administrador desde Actions.

### A mano

1. Haz push a `dev` y espera a que `images.yml` termine en verde (así las imágenes de ese commit ya existen).
2. Copia el hash completo (40 caracteres): `git rev-parse HEAD`.
3. En el servidor:
   ```bash
   cd /opt/dispatch
   ./deploy.sh deploy <hash-de-40-caracteres>
   ```
   O desde tu equipo, sin entrar:
   ```bash
   ssh -i ~/.ssh/clapi_ed25519 tu_usuario@staging.dispatch.clapi.solutions '/opt/dispatch/deploy.sh deploy <hash>'
   ```

Qué hace `deploy.sh`, en orden:
1. Descarga `compose.yml` y `Caddyfile` **de ese commit** desde GitHub y los valida.
2. Baja las imágenes.
3. Levanta Postgres y corre las **migraciones**. Si fallan: error y no se toca nada.
4. Cambia las apps y espera a que estén sanas (`up --wait`, hasta 180 s).
5. Si algo no queda sano: muestra los registros y **vuelve a la versión anterior**.
6. Anota el hash en `/opt/dispatch/.tag`.

Versión activa: `cat /opt/dispatch/.tag`. Estado: `docker ps`. Para los contenedores usa `docker` y no `docker compose`: el compose necesita `IMAGE_TAG`, que solo pone `deploy.sh`.

### Volver atrás
Desplegar el hash anterior: desde Actions (*Desplegar a staging*, con ese hash) o con `./deploy.sh deploy <hash-anterior>`. Cuidado: las migraciones no se revierten. Por eso deben ser compatibles con la versión previa (cambios de esquema en dos pasos).

### Cambios en `compose.yml` o `Caddyfile`
Se aplican solos: viajan con el commit que despliegas.

### Cambios en `deploy.sh`
No se actualiza solo (pertenece a root). Hay que copiarlo:
```bash
scp deploy/deploy.sh tu_usuario@staging.dispatch.clapi.solutions:/opt/dispatch/deploy.sh.new
ssh tu_usuario@staging.dispatch.clapi.solutions 'cd /opt/dispatch && sudo install -o root -g docker -m 755 deploy.sh.new deploy.sh && rm deploy.sh.new'
```

## 3b. Desplegar a producción

Servidor `dispatch-prod` (`116.203.152.235`), con la misma estructura que staging: todo en `/opt/dispatch`, `DEPLOY_ENV=production` en el `.env`. Issue #118.

**Solo a mano y solo desde `main`.** En GitHub → *Actions* → **Desplegar a producción** → *Run workflow*, con la rama `main` y, si se quiere un commit anterior, su hash completo (vacío = el último de `main`). Lo que hace `.github/workflows/deploy-prod.yml`:

1. Valida el hash y que existan los secretos `PROD_SSH_KEY` y `PROD_SSH_KNOWN_HOSTS`.
2. **Rechaza un commit que no esté en `main`**: a producción solo llega lo que ya pasó por `dev`, staging y el PR de `dev` a `main`.
3. Entra como `deploy@dispatch.clapi.solutions`, que solo puede correr `deploy.sh`, y despliega. Con `DEPLOY_ENV=production`, `deploy.sh` aborta si `AUTH_DISABLED` o `SIMULATOR_ENABLED` están activos, aplica las migraciones antes de tocar las apps y vuelve solo a la versión anterior si algo no queda sano.
4. Comprueba que `https://bot.dispatch.clapi.solutions/api/health` responda `{"ok":true}` y que `https://dispatch.clapi.solutions/login` cargue (200).

Un despliegue a la vez (`concurrency: deploy-prod`); nunca se dispara con un push. Las imágenes del commit las publica `images.yml` al hacer push a `main`. Volver atrás: el mismo botón con el hash anterior (de `main`); las migraciones no se revierten, igual que en staging.

**Primer despliegue de producción (21 de noviembre de 2026, commit `a86cda08`):**
- Primer despliegue vía `deploy-prod.yml` (1m27s): los 7 contenedores (`caddy`, `portal`, `bot`, `worker`, `engine`, `osrm`, `postgres`) sanos, consumiendo ~274 MiB en total del CX23 (4 GB).
- Base limpia con las **77 zonas de servicio** (`service_zones`) importadas desde staging (0 viajes, 0 chats, 0 datos de prueba).
- **Respaldo nocturno activo:** `/etc/cron.d/dispatch-backup` corre `30 8 * * *` UTC (03:30 Colombia) + backups de Hetzner (`backups = true`).
- **Simulacro real de restauración verificado:** `dispatch-20261121-184602.dump` (`97K`) restaurado en una base temporal en **780 ms** con las 77 zonas íntegras:
  ```bash
  docker exec dispatch-postgres-1 psql -U dispatch -d postgres -c "CREATE DATABASE dispatch_restore_test;"
  sudo docker exec -i dispatch-postgres-1 pg_restore -U dispatch -d dispatch_restore_test --no-owner < /opt/dispatch/backups/db/<archivo>.dump
  docker exec dispatch-postgres-1 psql -U dispatch -d dispatch_restore_test -tAc "SELECT count(*) FROM service_zones;"
  docker exec dispatch-postgres-1 psql -U dispatch -d postgres -c "DROP DATABASE dispatch_restore_test;"
  ```
- **Verificado el 1 de diciembre:** la llave de Google responde desde la IP de producción (Geocoding, Routes y Places), y los avisos de caída y recuperación de producción llegan al grupo de Telegram.
- **9 de diciembre:** `dev` pasó a `main` (#173, `9298e3e`). Se copió de staging la configuración real (tarifas, reglas de precio, zonas, restaurantes, km por calle) con el engine en `manual`, se subió el video de activación, se conectó el número oficial con la app de Meta publicada y se prendió el bot (`BOT_ACTIVE=true`). Una prueba de punta a punta funcionó y sus datos se borraron. Lo que falta para el piloto: [PLAN](PLAN.md), «Para salir a producción».

## 4. Secretos y configuración

Viven en `/opt/dispatch/.env`. Nunca los pegues en el chat, el repo ni la terminal en claro.

**Cambiar uno** (pide el valor oculto):
```bash
cd /opt/dispatch
./set-secret.sh NOMBRE_DE_LA_VARIABLE
./deploy.sh deploy "$(cat .tag)"     # las apps leen el .env solo al arrancar
```
Orden recomendado para rotar: generar el nuevo en el proveedor → `set-secret.sh` → redesplegar → comprobar `/api/health` → revocar el viejo.

**Ver qué variables hay sin ver valores:** `cut -d= -f1 /opt/dispatch/.env`

**Apagar o encender el bot:** `BOT_ACTIVE=false|true` con `set-secret.sh` y redesplegar.

## 4b. Simulador (solo staging)

Prueba el sistema completo con pedidos reales por WhatsApp sin un número por moto. Las motos simuladas son filas de `couriers` (marca «🧪 Simulada» en Flota, número `SIM<id>`, que no existe): el algoritmo y el portal las tratan como a cualquier moto. Un proceso aparte (`scripts/simulador.mjs`, servicio `simulator`, misma imagen que el worker) las mueve por sus paradas y reporta por `/api/gps`; no asigna, no envía y no marca estados. Si se cae o se detiene (`docker stop dispatch-simulator-1`), el bot y el portal siguen y las motos quedan sin señal: a los 30 s el algoritmo las excluye por «sin GPS».

**Encenderlo:**
```bash
cd /opt/dispatch
./set-secret.sh SIMULATOR_ENABLED      # el valor es 1 (no "true": compose lo usa como número de réplicas)
./deploy.sh deploy "$(cat .tag)"
```
Y el engine en modo `auto` ([ALGORITMO.md](ALGORITMO.md), «Modo auto»). Al arrancar crea 8 motos alrededor de los restaurantes registrados.

**Apagarlo:** `SIMULATOR_ENABLED` vacío y redesplegar. Sin ella no hay página `/simulador` (404), ni servicio `simulator` (0 réplicas), ni desvío de mensajes: cada moto recibe en su propio número, y el despacho deja de lado las simuladas. Nunca en producción.

**Números de prueba y motos reales.** Con el simulador encendido, una moto con número real de Flota (agregada con el formulario normal) es una de dos cosas:

- **Número de prueba**, si no tiene identificador de GPS: no recibe pedidos propios y toma la próxima moto simulada que reciba un pedido (abajo).
- **Moto real con GPS** («📡» en Flota y en el mapa del simulador), si tiene identificador de GPS: reporta su ubicación de verdad desde el celular, nunca toma una moto simulada y no recibe pedidos del simulador ni del algoritmo. Solo recibe el **viaje de prueba** que se le dé (abajo). Generar el identificador («Ver más» → GPS → «Generar») convierte un número de prueba en moto real y suelta la moto simulada que controlaba.

Los números de prueba:

1. Un número libre toma la próxima moto simulada sin número que reciba un pedido; con varios libres, el que lleva más tiempo libre.
2. Recibe el mensaje de ese pedido con el nombre de la moto («🧪 Moto simulada: Fabio») y, si la moto ya llevaba otros, el de cada uno en la fase en que va.
3. Conserva la moto hasta que no le quedan pedidos abiertos (con 15 s de margen para el «terminado»); entonces queda libre.
4. Lo que escribe o toca lo hace la moto: queda en el chat de la moto en el portal. Los botones se resuelven por el pedido; el texto, por la moto que controla.
5. La moto controlada sale cuando toca «Voy en camino», espera en la recogida a «Recogí» y en la entrega a que marque cómo quedó.
6. Si se quita o desconecta el número en Flota, su moto sigue sola sin perder sus pedidos. Sin números libres, la moto se maneja sola y sus mensajes solo quedan en su chat.

Cada número debe escribirle «hola» al bot antes de probar: así queda conectado y abre la ventana de 24 h de Meta.

**El mapa** (`/simulador`, en el menú; siempre pide sesión, aunque `AUTH_DISABLED=1`): motos con su estado, pedidos y ruta, restaurantes y clientes, el ranking de cada pedido tal como quedó en `engine_evaluations.response`, cuánto falta para despachar cada pedido que espera y qué moto controla cada número. Las motos simuladas que se manejan solas declaran el datáfono o la plata al recoger (porcentaje de pendiente de regreso, mitad y mitad), van al restaurante cuando el regreso les toca en la ruta y lo cierran al llegar; la plata que no entra en la ruta (demanda alta) la pagan 30 min después de entregar. Controles: velocidad, radio del engine, porcentajes de portería, pendiente de regreso y cliente que no contesta, agregar moto, mover a mano (queda detenida ahí hasta «Soltar»), desconectar, crear un pedido sin WhatsApp y reiniciar.

**Viaje de prueba para una moto real.** La moto le escribe «hola» al bot (queda conectada) y tiene la app de GPS prendida. En el mapa, «Crear pedido sin WhatsApp» → «Para: 📡 Viaje de prueba para …» → elegir el restaurante y el cliente. El pedido se le asigna a ella como si lo hiciera la central: recibe los mensajes en su WhatsApp, y el GPS marca solo «en punto de recogida», «recogió» (si no usa la app; con la app toca «Ya recogí») y «en punto de entrega». También se le puede asignar a mano un pedido desde Viajes. El número de la moto tiene que estar entre los destinatarios de prueba del número de staging en Meta.

**Reiniciar** borra solo lo simulado: las motos simuladas, sus chats, los pedidos que tuvieron y los creados desde el mapa. Restaurantes, usuarios y motos reales quedan igual.

**Límite:** la velocidad acelera el movimiento, no la cocina: el sistema usa la hora real. Para probar rápido, «listo en 5».

**Diagnóstico:** `docker logs --tail 50 dispatch-simulator-1`.

**Estado:** encendido en staging, con el engine en `auto`, mientras los restaurantes prueban. Apagarlo cuando terminen ([PLAN](PLAN.md), «Después de salir»). El número de staging es el de prueba de Meta: solo le escribe a los destinatarios registrados en *API Setup* (máximo 5).

## 4c. Conectar a un domiciliario al GPS

La ubicación en vivo llega de la app gratuita [Traccar Client](https://www.traccar.org/client/) en el celular del domiciliario, no de WhatsApp. Pasos y por qué: [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «GPS con Traccar».

1. En Flota, agrégalo con su nombre y su WhatsApp, eligiendo el país (Colombia por defecto; también Venezuela, Ecuador, Perú y Panamá). Si quedó con el país equivocado, se corrige en «Ver más» → **Editar nombre o número**. En su tarjeta, «Ver más» → GPS → **Generar**. Ese identificador (`moto-` y 12 letras y números) es lo que autoriza a su celular: se le pasa solo a él.
2. Pásale el identificador y la URL del servidor. **Enviar por WhatsApp** (en la misma sección) le manda un mensaje con cada dato en su línea, pero solo funciona si te escribió en las últimas 24 horas. Si no, pásaselos por otro medio para que los copie y pegue: el identificador distingue mayúsculas.
3. En la app [Traccar Client](https://www.traccar.org/client/), los mismos ajustes para todos:

   | Ajuste | Valor |
   |---|---|
   | Device identifier | El identificador generado |
   | Server URL | `https://<host del bot>/api/gps` (producción: `https://bot.dispatch.clapi.solutions/api/gps`; staging: `https://bot.staging.dispatch.clapi.solutions/api/gps`) |
   | Location accuracy | High |
   | Distance | 0 (desactivado) |
   | Interval | 10 s (viene en 300) |
   | Stationary heartbeat | 60 s (es el mínimo; no desactivarlo) |
   | Offline buffering y Wake lock | Activados |
   | Stop detection | **Desactivado**: activado, deja de reportar con la moto quieta |
   | Use system location | Desactivado |

   En el celular: ubicación «Permitir todo el tiempo», batería «Sin restricciones» y notificaciones permitidas. Con datos móviles: un WiFi que intercepta las conexiones seguras no deja reportar.
4. Prende la app y comprueba en Flota que sale **«En vivo»**. La app dice «Upload response 200» aunque el reporte se haya descartado (identificador mal copiado, o más de 100 m de error, común bajo techo): la prueba es verlo en Flota.
5. Al empezar el turno prende la app y escribe «hola»; al terminar, la apaga y escribe «desactivado». Si deja el GPS encendido fuera de turno, en Flota se ve su señal («fuera de turno con GPS»); el mapa de Viajes muestra solo las motos en turno.

**Si se configura antes de salir a producción:** que apague la app y no le escriba al bot hasta el día de la salida. La activación (la autorización de datos) solo corre para quien no tiene una ubicación reciente, y la ubicación se borra a las 24 horas sin reportar ([FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Activación»).

En su tarjeta de Flota: «En vivo» (reportó en movimiento hace menos de 30 s), «Quieto» (reportó quieto hace menos de 30 min: una moto parada no pierde el GPS por callar, ni se le escribe ni se la saca del algoritmo) o «Sin señal» con la hora de su última ubicación; sin señal, el algoritmo no la elige hasta que vuelva a reportar. En el mapa de Viajes sale gris y punteada.

**Comprobar desde el servidor que llegan reportes:** `docker compose --env-file .env -f compose.yml exec -T postgres psql -U dispatch -d dispatch -c "select name, location_updated_at from couriers where simulated = false and location_updated_at is not null order by 2 desc"`.

**Las posiciones se borran a las 24 horas.** Solo se guarda la última de cada moto; la de una moto que lleva más de un día sin reportar se borra, y a las evaluaciones del algoritmo de más de un día se les quitan las posiciones de las motos. Lo hace el tick cada 10 minutos (`purgeOldPositions`, `packages/shared/src/db/gps-retention.ts`). Las horas de cada servicio (llegó, recogió, entregó) se conservan con el pedido.

**El video de la activación.** Lo que le llega al domiciliario en su primer «hola» está en [FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «Activación». Para cargar o reemplazar el video MP4 (H.264 + AAC, máximo **16 MB**; vive en `/data/media/onboarding/domiciliarios.mp4`, fuera de PostgreSQL y a salvo de `purgeOldMedia`):
```bash
scp deploy/upload-courier-video.sh tu_usuario@IP:/opt/dispatch/upload-courier-video.sh.new
ssh tu_usuario@IP 'cd /opt/dispatch && sudo install -o root -g docker -m 755 upload-courier-video.sh.new upload-courier-video.sh && rm upload-courier-video.sh.new'
scp domiciliarios.mp4 tu_usuario@IP:/tmp/domiciliarios.mp4
ssh tu_usuario@IP '/opt/dispatch/upload-courier-video.sh /tmp/domiciliarios.mp4 && rm -f /tmp/domiciliarios.mp4'
```
El bot sube el archivo a Meta Cloud API una sola vez, cachea el `media_id` en `settings` (`courier_onboarding_video`) y lo renueva automáticamente antes de que venza a los 30 días (o si cambia el archivo). Si todavía no se ha cargado ningún video, el flujo sigue funcionando normal enviando las instrucciones de Traccar y el botón de verificación.

**La política de tratamiento de datos** vive en el portal, en `https://<PORTAL_HOST>/tratamiento-de-datos` (pública, sin login). El mensaje de consentimiento es corto y la enlaza; sin `PORTAL_HOST`, el resumen va completo en el mensaje. Los datos del responsable no van en el repositorio (es público): se ponen en el `.env` del servidor con `./set-secret.sh` y se redespliega. Los que falten no se muestran, y el WhatsApp de la central queda siempre como canal.

| Variable | Qué es |
|---|---|
| `PRIVACY_OWNER_NAME` | Razón social del responsable. Vacía: el nombre del cliente del portal |
| `PRIVACY_OWNER_NIT` | NIT |
| `PRIVACY_OWNER_ADDRESS` | Domicilio |
| `PRIVACY_OWNER_EMAIL` | Correo para consultas y reclamos |
| `PRIVACY_OWNER_PHONE` | Teléfono |

**En staging** la activación también corre para una moto real nueva (agregada en Flota). El consentimiento trae un tercer botón, **«Solo pruebas»**: quien solo va a controlar motos simuladas lo toca, se salta la activación y queda como número de prueba (en Flota: «🧪 Número de prueba»). En producción ese botón no existe.

## 4d. Mapa de calles (OSRM)

El precio del domicilio y los minutos de viaje del engine se pueden medir con los **km reales por calle**, en vez de la línea recta × 1,3. Los mide un OSRM propio, en el mismo servidor (contenedor `dispatch-osrm-1`, sin puertos públicos): no cuesta por consulta y no manda datos afuera. Qué cambia en el bot y el portal: [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Distancia por calle»; en el engine: [ALGORITMO.md](ALGORITMO.md).

**El mapa:** OpenStreetMap de Colombia (Geofabrik), recortado a Cali, Jamundí, Yumbo, Candelaria y el borde de Palmira, con el perfil de carro de OSRM (las motos usan las mismas vías y sentidos). La imagen `dispatch-osrm` lo trae ya procesado (`apps/osrm/Dockerfile`): al arrancar no descarga nada. Con solo esa área, el grafo debería ocupar unos cientos de MB de RAM; el límite es `mem_limit: 512m`, y con él la suma de los límites de todos los contenedores queda por debajo de los 4 GB del cx23. Tras el primer despliegue, confirmar el consumo real con `docker stats --no-stream`.

**La ruta del mapa de Viajes** también sale de este OSRM, con el interruptor encendido o apagado: al tocar una moto, el portal le pide el trazado por calle de sus paradas ([FLUJO-DOMICILIARIO.md](FLUJO-DOMICILIARIO.md), «El mapa de Viajes»). Si no responde, la ruta va en línea recta entre las paradas; nunca se usa Google para eso.

**El interruptor** (`settings.routing_config`, apagado por defecto). Apagado, todo funciona exactamente como antes. **Se enciende al mismo tiempo que se carga la tabla de precios nueva** en Tarifas: con la tabla de hoy todos los precios subirían de golpe, porque la calle mide en promedio más que la línea recta × 1,3. Antes de encender: cargar en **Tarifas** la tabla por km (con el km adicional) y el ajuste de cada zona que confirme el cliente, guardar y encender el interruptor enseguida ([DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Precio del domicilio»).
```bash
# Encender (aplica desde la siguiente cotización y el siguiente tick, sin redesplegar)
docker exec dispatch-postgres-1 psql -U dispatch -d dispatch -c   "insert into settings (key, value) values ('routing_config', '{\"porCalle\": true}') on conflict (key) do update set value = excluded.value"
# Apagar: lo mismo con false
```

**Google Routes (cotizaciones en vivo).** Con el interruptor encendido, el bot mide los km con Google Routes API y usa OSRM de respaldo. Requisito: habilitar **Routes API** (`routes.googleapis.com`) en Google Cloud Console sobre la misma `GOOGLE_MAPS_API_KEY` del servidor (la que ya tiene Geocoding), y que la restricción de la llave incluya esa API. Si aún no está habilitada, todo sigue funcionando con OSRM (verás `[calles] Google Routes falló (HTTP 403 …)` una vez cada 30 s). Factura como Compute Routes Essentials (10.000 gratis al mes, luego US$ 5 por 1.000): comprobarlo en Cloud Console → Facturación. Abrir Tarifas no llama a Google; «Probar» de Zonas sí, una llamada por consulta, a través del bot. Cascada de respaldo: Google → OSRM → línea recta × 1,3.

**Si OSRM no responde** (caído, reiniciando, o tarda más de 800 ms en el bot y 1 s en el engine): se usa la línea recta × 1,3, el pedido sigue, el restaurante no ve nada distinto y la caída queda registrada:
- En los registros del bot y del engine, una línea `[calles] OSRM falló (…)` al empezar la caída y `[calles] OSRM volvió a responder` al terminar. Durante la caída no se le vuelve a preguntar en 30 s, para no esperar en cada cotización.
- En cada viaje, `trips.route_source`: `google`, `calle` (OSRM) o `linea_recta`. Con el interruptor encendido, `calle` quiere decir que Google no respondió y se usó OSRM, y `linea_recta` que tampoco respondió OSRM. Para vigilarlo: `select route_source, count(*) from trips where created_at > now() - interval '7 days' group by 1`.
- En cada evaluación del engine, `engine_evaluations.response->'tiempos'`: `fuente` (`osrm`, `haversine` o `mixta`) y `respaldo` (por qué no se usó OSRM, o `null`).

**Si OSRM responde que no hay ruta** o que un punto queda fuera de su mapa, el bot **no cotiza** esa entrega: no la reemplaza por línea recta × 1,3. La pasa a la central como consulta de dirección para que confirme el valor. Lo mismo si el punto queda fuera de las zonas de servicio.
```bash
docker logs dispatch-bot-1 2>&1 | grep '\[calles\]'
docker logs dispatch-engine-1 2>&1 | grep '\[calles\]'
docker exec dispatch-postgres-1 psql -U dispatch -d dispatch -c   "select route_source, count(*) from trips where created_at > now() - interval '1 day' group by 1"
docker exec dispatch-postgres-1 psql -U dispatch -d dispatch -c   "select response->'tiempos'->>'fuente' fuente, count(*) from engine_evaluations where updated_at > now() - interval '1 day' group by 1"
```
Probar el respaldo a propósito: `docker stop dispatch-osrm-1`, pedir un domicilio (cotiza igual) y mirar los registros; `docker start dispatch-osrm-1` lo devuelve.

**Probar contra Google Maps** (al encenderlo en staging): para 5 trayectos reales, comparar los km del portal (tarjeta del viaje) con la ruta en carro de Google Maps entre los mismos dos puntos. La diferencia debe ser de 10 % o menos.
```bash
# Los km que da OSRM para dos puntos (lng,lat;lng,lat), desde el servidor:
docker exec dispatch-osrm-1 wget -qO- "http://127.0.0.1:5000/route/v1/driving/-76.5225,3.4372;-76.532,3.4516?overview=false"
```

**Cuánto cambian las distancias** frente a las de hoy, con los restaurantes y las zonas de ese servidor (solo números agregados; sirve para ajustar la tabla nueva):
```bash
/opt/dispatch/compare-distances.sh
```
`compare-distances.sh` no viaja con el despliegue: se copia una vez como `deploy.sh` (arriba, «Cambios en `deploy.sh`»). En local: `OSRM_URL=http://localhost:5000 npm run calles:comparar` con `docker compose --profile calles up osrm`.

**Actualizar el mapa** (una vez al mes, o cuando falte una calle nueva): en `apps/osrm/Dockerfile`, cambiar `MAPA_FECHA` al archivo del día 1 del mes en Geofabrik (`colombia-AAMMDD.osm.pbf`) y `MAPA_MD5` al de su `.md5`; PR a `dev`. `images.yml` baja el mapa, lo recorta y lo procesa (unos minutos; la caché lo evita mientras el Dockerfile no cambie) y el despliegue normal cambia el contenedor. Antes de pasarlo a producción, correr `compare-distances.sh` en staging: si la mediana cambia mucho, revisar antes de seguir.
```bash
curl -s https://download.geofabrik.de/south-america/colombia-261201.osm.pbf.md5
```

## 4e. Precisión de las direcciones

Mide qué tan bien ubica el bot las direcciones contra puntos verificados en Google Maps. Solo corre en el servidor, porque la llave de Google está restringida a su IP. No cambia nada y gasta unas 100 geocodificaciones (más OpenAI con `--extraccion`). Qué se mide, los casos y cómo leer el informe: [DIRECCIONES-Y-ZONAS.md](DIRECCIONES-Y-ZONAS.md), «Precisión de las direcciones».
```bash
/opt/dispatch/measure-addresses.sh                # informe en /opt/dispatch/mediciones/direcciones-<fecha>/informe.md
/opt/dispatch/measure-addresses.sh --extraccion   # además lee cada texto con el modelo
```
`measure-addresses.sh` no viaja con el despliegue. Se copia una vez, igual que `deploy.sh` (arriba, «Cambios en `deploy.sh`»), cambiando el nombre del archivo. Corre con la imagen desplegada (`.tag`): los casos nuevos solo entran después de desplegarlos.

## 4f. Fotos de los chats

Las fotos que mandan restaurantes y motorizados se ven en Conversaciones (miniatura en la burbuja y visor con zoom propio). **No se guardan en un servicio externo ni en PostgreSQL**: viven en el disco del mismo servidor, en el volumen Docker `media`. Decisión y números: [CAPACIDAD.md](CAPACIDAD.md), sección 3.

**Cómo funciona**
1. Llega la foto: el bot la baja de Meta (tope de 5 MB de entrada), comprueba que de verdad sea una imagen JPEG, PNG o WebP, la achica a 1.200 px de lado mayor y la guarda en WebP con calidad ~70 (suele quedar en 40–120 kB, sin ubicación ni datos de la cámara). Se procesan de a 2 a la vez (`MEDIA_CONCURRENCY`); las demás esperan su turno. El bot tiene `mem_limit: 768m` por esto.
2. Queda en `/data/media/AAAA-MM-DD/<uuid>.webp`, una carpeta por día. En `messages` solo se guarda la referencia (`media_path`, `media_mime`, `media_bytes`, `media_width`, `media_height`, `media_status`): nunca los bytes, así que `pg_dump` y los backups no crecen con las fotos.
3. El portal las sirve en `GET /api/media/<id del mensaje>`, solo con sesión, desde el mismo volumen montado en solo lectura.

**Audios y documentos.** El bot no los interpreta (a un documento o sticker le responde que no abre archivos; a una nota de voz no le responde: pausa el chat con el motivo «Nota de voz: escúchala» para que la central la oiga), pero los guarda en la misma carpeta para la central: el audio se pasa a M4A con ffmpeg (viene en la imagen del bot) para que suene en cualquier navegador, y el documento (PDF, Word, Excel, PowerPoint, texto; hasta 20 MB) queda tal cual, con su nombre en `media_name`. En el chat del portal el audio se escucha con su onda y el documento se descarga (`?descargar`).

**Lo que manda la central desde el chat.** El 📎 manda una foto (JPG o PNG, 5 MB) o un documento (20 MB), con pie opcional; el 🎤 graba una nota de voz en el navegador. El portal lo pasa al bot (`POST /api/internal/send-media`), que convierte la nota de voz a OGG/Opus (el formato de las notas de voz de WhatsApp), lo sube a Meta, lo manda y lo deja en el hilo. Igual que un texto: el chat queda intervenido, y solo llega a quien escribió en las últimas 24 horas.

**Limpieza automática (doble candado).** Corre en el tick del bot, cada hora (el primer tick tras arrancar también la corre). Borra el archivo y deja la fila marcada `expired`; el chat muestra «Imagen expirada (eliminada tras 30 días)» o «Imagen eliminada para liberar espacio», nunca una imagen rota.

| Variable (`.env` del servidor) | Por defecto | Qué hace |
|---|---|---|
| `MEDIA_RETENTION_DAYS` | `30` | Pasado este plazo, la foto o el documento se borra. |
| `MEDIA_AUDIO_RETENTION_DAYS` | `7` | Los audios se borran antes: son lo que más se acumula. |
| `MEDIA_MAX_MB` | `3072` | Si la carpeta pasa de este tamaño, se borran las más viejas hasta bajar. |
| `MEDIA_MAX_DISK_PERCENT` | `75` | Si el disco del servidor pasa de este porcentaje, igual: se borran las más viejas hasta bajar. |
| `MEDIA_CONCURRENCY` | `2` | Cuántas fotos se procesan a la vez (1–8). |

Cambiar un valor: editarlo en `/opt/dispatch/.env` y `docker compose up -d bot portal` (el portal usa `MEDIA_RETENTION_DAYS` solo para el texto de «expirada»).

**Revisar cómo va**
```bash
cd /opt/dispatch
docker compose exec bot du -sh /data/media                 # lo que ocupan
docker compose exec bot sh -c 'ls /data/media | wc -l'     # cuántos días hay guardados
df -h /                                                     # el disco del servidor
docker compose logs bot | grep -E "fotos borradas|\[media\]"  # limpiezas y fotos descartadas
```

**Ojo con**
- **Las fotos no entran en el respaldo de la base**: son a propósito efímeras (30 días) y no son lo único que hay del pedido. Un servidor perdido pierde las fotos de ese mes. Si algún día hay que respaldarlas, se copia el volumen aparte (`docker run --rm -v dispatch_media:/data -v "$PWD":/out alpine tar czf /out/media.tgz -C /data .`).
- Si una foto no se puede bajar, pesa de más o no es una imagen, el mensaje queda solo con `[Imagen]` y el bot sigue (queda `[media] imagen descartada` o `no se pudo guardar` en el log).
- Si el disco llega al 75 % por otra causa (Postgres, imágenes de Docker), la limpieza va a vaciar las fotos para compensar. Es lo esperado, pero es la señal de que hay que mirar qué más ocupa disco.
- Solo imágenes: los PDF y otros documentos no se guardan ([PLAN](PLAN.md), «Mejoras sin fecha»).

## 5. Usuarios del portal

No hay registro público. Se crean en el servidor:
```bash
cd /opt/dispatch
./create-user.sh correo@dominio.com "Nombre"
```
Pide la contraseña oculta (mínimo 10 caracteres). Repetirlo con el mismo correo **cambia la contraseña**. Sin terminal interactiva se puede pasar con `USER_PASSWORD=... ./create-user.sh ...`, pero queda en el historial del shell: evítalo.

Cada inicio de sesión queda en `portal_sessions`: 12 horas en el navegador y 30 días en el portal instalado en un celular. Para cerrar una sola (por ejemplo, la de un celular perdido), en el portal: insignia › **Alertas al celular** › **Sesiones abiertas** › **Cerrar**. Desactivar un usuario (`users.active = false`) cierra todas las suyas; cambiar `SESSION_SECRET` las cierra todas. Las alertas al celular y sus instrucciones: [INTERVENCION-MANUAL.md](INTERVENCION-MANUAL.md), «Alertas al celular».

## 6. Diagnóstico

```bash
docker logs --tail 50 dispatch-bot-1        # también: -portal-1, -worker-1, -caddy-1, -postgres-1
docker ps                                   # todos deben decir (healthy)
curl -s https://bot.staging.dispatch.clapi.solutions/api/health
```

| Síntoma | Causa probable |
|---|---|
| `/api/health` dice `{"ok":false}` | El motivo está en `docker logs dispatch-bot-1 \| grep health`: falta un secreto, la base no contesta, el worker no completa vueltas o el engine no responde en modo `auto` |
| Cambié un secreto y no surte efecto | Falta redesplegar |
| `deploy.sh` dice «Ya hay un despliegue en curso» | Otro despliegue activo; esperar |
| `deploy.sh` falla bajando imágenes | `images.yml` aún no terminó para ese hash, o el hash está mal |
| Meta no verifica el webhook | `WHATSAPP_VERIFY_TOKEN` distinto al de Meta, o URL equivocada |
| En los registros del bot: `envío rechazado 400 ... (#133010) Account not registered` | Los mensajes llegan, pero Meta rechaza el envío. Con el ID y el token correctos, mandar un mensaje de prueba desde *API Setup* en Meta reactiva el número de pruebas |
| El bot no responde | `BOT_ACTIVE` en `false`, token de WhatsApp vencido (el temporal dura ~24 h) o falla de OpenAI |
| Certificado no emitido | DNS aún sin propagar o puertos 80/443 cerrados |
| No llegan las alertas al celular | En ese celular, **Alertas al celular** dice si están activas o bloqueadas, y **Enviar una de prueba** las prueba. En los registros del bot y del portal, `[alertas]` dice qué rechazó el servicio de notificaciones |
| Con el interruptor de km por calle encendido, los viajes salen con `route_source = calle` | Google Routes no responde: ¿Routes API habilitada en la llave? `docker logs dispatch-bot-1 2>&1 \| grep 'Google Routes'`. Se cotiza con OSRM, sin afectar los pedidos |
| Con el interruptor de km por calle encendido, los viajes salen con `route_source = linea_recta` | OSRM no responde: `docker ps` (¿`dispatch-osrm-1` healthy?) y `docker logs dispatch-bot-1 2>&1 \| grep '\[calles\]'`. Mientras tanto se cotiza en línea recta × 1,3, sin afectar los pedidos |
| Un chat de prueba quedó trabado con un pedido a medio armar | El borrador vence solo a la hora sin mensajes, y «ya no» lo borra. Si hace falta antes, se limpia a mano, abajo |

**Limpiar un chat de prueba** (solo staging): borra el pedido a medio armar y devuelve el chat al bot; los mensajes quedan.
```bash
docker exec dispatch-postgres-1 psql -U dispatch -d dispatch -c \
  "update conversations set draft = null, failed_attempts = 0, bot_paused = false, escalation_reason = null where phone = '<número>'"
```

## 6b. Avisos: si el sistema se cae

Un servicio **externo** (HetrixTools) revisa el sistema cada minuto desde varios lugares fuera del servidor (si el servidor se cae, no puede avisar él mismo) y avisa a un **grupo de Telegram de la empresa** cuando algo falla y cuando se recupera. Issue #51.

**Qué se vigila** (los mismos dos monitores en staging y en producción, cada uno con su dirección):

| Monitor | Dirección | Falla si |
|---|---|---|
| Bot y sistema | `https://bot.staging.dispatch.clapi.solutions/api/health` | No responde 200. Responde 503 si falta configuración, la base no contesta, el worker lleva más de 2 minutos sin completar una vuelta (la asignación se detuvo) o el engine no responde con el modo `auto` |
| Portal | `https://staging.dispatch.clapi.solutions/login` | No carga (no responde 200) |

- `/api/health` hacia afuera solo dice `{"ok":true}` o `{"ok":false}`; el detalle queda en los registros del bot. Recuerda la respuesta 10 s, para que llamarlo seguido no cargue la base. Regla: `apps/bot/src/health/verdict.ts`.
- **El worker** anota la hora de cada vuelta completa en `settings` (`worker_tick`). Se guarda en la base, no en memoria: un reinicio del bot no lo pierde, y un despliegue (que reinicia el worker en menos de un minuto) no cuenta como detenido.
- **Docker no usa `/api/health`**, sino `/api/live` (el proceso está vivo; Caddy no la expone). Si Docker usara la completa, un despliegue que reinicia el worker o el engine parecería fallido y `deploy.sh` volvería atrás.

**Servicio y cuenta.** HetrixTools, plan gratuito (se descartó UptimeRobot porque su aviso por Telegram es de pago), con la cuenta de la **empresa** (correo compartido del equipo, 2FA, acceso de al menos dos personas; ver #41). Ningún token, enlace ni identificador del grupo de Telegram va en el repositorio, ni en issues, PRs o capturas: si una captura los muestra, se tapan.

**Configurarlo** (una vez por monitor; los nombres de los menús pueden cambiar):
1. **El bot en el grupo** (una sola vez): un administrador agrega a Telegram el bot oficial `hetrixtools_bot` (hay otros de nombre parecido; ver la [guía de HetrixTools](https://docs.hetrixtools.com/telegram-integration-group-notifications/)). No necesita ser administrador del grupo: que diga «no tiene acceso a los mensajes» es normal, solo no lee lo que se habla.
2. En el grupo se escribe `/start` (o `/start@hetrixtools_bot`) y el bot contesta con el ID del grupo.
3. En HetrixTools, *Contact Lists* → la lista del equipo → sección *Telegram*: pegar el ID **con el signo menos** del principio y guardar. Sin el menos Telegram lo toma como un chat personal y el aviso no llega a ningún lado. Probar con «Send test notification» que llega al grupo.
4. *Uptime Monitors* → nuevo monitor tipo sitio web (HTTP/HTTPS), la dirección de la tabla, intervalo de 1 minuto y esa *Contact List*. Cuenta como caído cualquier respuesta distinta de 200, que es lo que se quiere para el bot.

Si un día dejan de llegar: si el grupo se convirtió en supergrupo (por ejemplo al activar temas o nombrar administradores), Telegram le cambia el ID a uno que empieza por `-100`. Se repite el `/start` y se pega el nuevo en la *Contact List*. El ID real también se ve en la dirección del grupo abierto en Telegram Web.

**Quién recibe los avisos:** los miembros del grupo de Telegram de la empresa. Lo administra Jdavidruanob.
- **Agregar a alguien:** un administrador del grupo lo añade desde Telegram. No hay que tocar HetrixTools.
- **Quitar a alguien:** se le saca del grupo el mismo día que sale del equipo (`docs/SEGURIDAD.md`, «Accesos»).

**Sumar producción u otro producto:** en la misma cuenta de HetrixTools, crear sus monitores (su `/api/health` o equivalente y su página principal) con la **misma Contact List**. Que el nombre del monitor diga el producto y el entorno (por ejemplo «Dispatch · producción · bot»), porque los avisos de todos llegan al mismo grupo.

**Probarlo a propósito** (sin datos reales):

| Prueba | Cómo | Qué debe pasar |
|---|---|---|
| Bot apagado | `docker stop dispatch-bot-1` | Aviso en unos 2 a 3 minutos; al `docker start`, el de recuperación |
| Worker detenido | `docker stop dispatch-worker-1` | Aviso (a los 2 min sin vueltas, más el intervalo del monitor) |
| Base detenida | `docker stop dispatch-postgres-1` | Aviso |
| Engine apagado en modo `auto` | `docker stop dispatch-engine-1` | Aviso. En `manual`, no |
| Despliegue normal | `./deploy.sh deploy "$(cat .tag)"` | Ningún aviso |

Al terminar cada prueba: `docker start …` y comprobar el aviso de recuperación.

## 6c. Salud del sistema y retención

**Salud del sistema** (`/salud` en el portal; en la barra de escritorio para los correos de `PORTAL_ADMIN_EMAILS`, o para todos si está vacía) muestra, cada 30 s:

- el disco del servidor (total, usado, libre y %);
- el peso de la base y sus 10 tablas más grandes (`pg_total_relation_size`, con índices);
- la carpeta de imágenes de los chats (`MEDIA_DIR`, cuando exista: #102);
- la memoria de la máquina y del contenedor del portal. El detalle de cada contenedor: `docker stats --no-stream` en el servidor.

**Alerta de disco.** El tick del bot mide el disco cada vuelta. Al pasar el **75 %** suena en el celular una alerta naranja; al pasar el **85 %**, una roja (`disk_full` en `packages/shared/src/db/push.ts`, llevan a `/salud`). Se dan por resueltas al bajar dos puntos de su umbral, para no sonar una y otra vez. También queda en el log del bot: `[salud] disco al …`.

**Retención automática.** Una vez por hora, el tick del bot borra lo que pasó su tiempo (`runRetention`, `packages/shared/src/db/retention.ts`), de a lotes de 5.000 filas:

| Tabla | Se guarda | Variable (días; `0` = no se borra) |
|---|---|---|
| `messages` (los chats: es el único historial, no hay coexistencia con WhatsApp Business) | 365 días (mínimo 30) | `RETENTION_MESSAGES_DAYS` |
| `engine_evaluations` (las que esperan moto no se borran nunca) | 30 días | `RETENTION_ENGINE_EVALUATIONS_DAYS` |
| `processed_messages` (webhooks ya atendidos) | 14 días | `RETENTION_PROCESSED_MESSAGES_DAYS` |
| `usage_events` (detalle de [métricas y costos](METRICAS-Y-COSTOS.md), por meses completos; los totales por día se guardan siempre) | 400 días (mínimo 90) | `RETENTION_USAGE_EVENTS_DAYS` |
| `trips`, `assignments` | Siempre (Finanzas) | — |

Lo borrado queda en el log del bot: `[tick] retención: …`. Postgres reutiliza el espacio de lo borrado, pero no lo devuelve al disco: si se necesita liberar de verdad, `VACUUM FULL` sobre la tabla (la bloquea mientras corre; hacerlo fuera de horario).

**Respaldos.** `deploy/backup-db.sh` cada noche por cron, con 7 días de respaldos; cómo instalarlo y restaurar: `deploy/README.md`, «Respaldo de la base». En producción, además, los backups de Hetzner (`backups = true`) y el simulacro de restauración de la sección 3b.

## 7. Infraestructura (solo el administrador)

El token de Hetzner (`HCLOUD_TOKEN`) y el estado de OpenTofu están únicamente en su equipo.
```bash
set -a; . ~/.config/clapi/hcloud.env; set +a
cd infra/staging
tofu plan        # qué cambiaría, sin tocar nada
tofu apply       # aplica (pide confirmación)
```
- `terraform.tfstate` no se sube al repo ni se pierde: sin él, OpenTofu no reconoce los recursos. Guardar una copia aparte.
- `cloud-init` solo corre en el primer arranque; cambiarlo no modifica un servidor existente.
- Alta de un servidor nuevo: copiar `infra/staging` a otra carpeta, ajustar valores, `tofu apply`, apuntar el DNS, luego seguir `deploy/README.md` (crear `.env` y primer despliegue). Así se creó `infra/prod`.
