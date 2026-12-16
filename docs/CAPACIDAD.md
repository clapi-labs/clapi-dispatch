# Capacidad: conversaciones, imágenes y carga del servidor

Cuánto aguanta el sistema y por qué. Mediciones de Conversaciones a 500 chats al día (issue #82, con una base Postgres local y datos sintéticos), la decisión de dónde guardar las imágenes (#102) y la prueba de carga del despacho en staging (sección 4).

---

## 1. Por qué se trababa escribir en Conversaciones, y qué se corrigió

**Causa.** El texto que se escribía (`draftText`) vivía en la raíz de `ConversacionesPage`. Cada tecla volvía a pintar toda la página: la lista lateral (hasta 100 chats), todas las burbujas del hilo, y en cada burbuja se recalculaban `toLocaleTimeString` y `dayLabel`. Además, un efecto sobre `draftText` ponía `height = "auto"` y leía `scrollHeight` en cada tecla, lo que obliga al navegador a recalcular el layout de forma síncrona. Con hilos largos y la bandeja llena, esas dos cosas juntas se notan.

**Corrección** (`apps/portal/src/app/(dashboard)/conversaciones/page.tsx`):

| Cambio | Efecto |
|---|---|
| `Composer`: caja de texto y envío en su propio componente, con el borrador adentro | Teclear solo repinta la caja, nunca la bandeja ni el hilo |
| `Thread` y `Bubble` memoizados; hora y etiqueta de día calculadas una vez por mensaje | Un cambio ajeno al hilo no repinta las burbujas |
| Envío optimista: la caja se vacía al presionar Enviar y el envío sigue en segundo plano, en orden | Si WhatsApp o la red tardan, la demora es del envío; la caja nunca se bloquea ni se desactiva |
| Si el envío falla, el texto vuelve a la caja (si no hay otro mensaje a medio escribir) y se muestra el error | No se pierde lo escrito |
| `loadList` y `loadThread` comparan la respuesta con la anterior y no actualizan el estado si es idéntica | Un aviso en vivo o un sondeo que trae lo mismo no repinta nada mientras se escribe |

Cambio de comportamiento: al cambiar de chat, la caja se reinicia. Antes el borrador se arrastraba de un chat a otro, y se podía enviar por error a otro contacto.

### 1.1 Medición en el navegador

Chrome de escritorio, `next dev`, base local con 100 chats y un hilo de **3.000 mensajes**. Se escribió un párrafo de 368 caracteres, una tecla por cuadro, y se midió lo que tarda el cuadro siguiente en pintarse (en reposo, un cuadro dura ~17 ms).

| | Antes de pintar fuera de pantalla | Con `content-visibility` |
|---|---|---|
| Trabajo de JavaScript por tecla | 2,3 ms | 2,1 ms |
| Espera del cuadro por tecla (promedio) | **~48–63 ms** | **~19–24 ms** |
| Tareas largas (más de 50 ms) | 22–40 | 0–1 |
| Cambios en el DOM del hilo y de la lista al teclear | 0 | 0 |

Lo que mostró la medición:

- Aislar la caja de texto funcionó: React ya casi no trabaja por tecla (2 ms) y no toca el hilo ni la lista (0 cambios en el DOM).
- Aun así, con 3.000 burbujas cada tecla costaba ~45 ms: era el navegador, no React, pintando y calculando estilos de todas las burbujas. Ocultar el hilo bajaba el cuadro a ~14 ms.
- Se corrigió con `content-visibility: auto` en cada burbuja (el navegador omite las que están fuera de pantalla), `shrink-0` (sin él, el hilo en columna las encoge y el scroll queda mal) y un segundo ajuste de scroll al abrir el chat, porque las burbujas no pintadas miden un estimado.
- El ajuste de altura de la caja ya no vuelve a `auto` en cada tecla; solo lo hace al borrar.
- Enviar con el servidor tardando 3 s: la caja se vacía en ~90 ms, sigue habilitada y acepta texto mientras el envío está en curso.

Contra: al saltar con el scroll a una cita lejana, la posición puede quedar algo desviada hasta que se pintan las burbujas intermedias.

---

## 2. A 500 conversaciones al día

### Supuestos del escenario

- ~600 contactos, ~500 activos cada día.
- ~25 mensajes por chat y día → **~12.500 mensajes al día**, 1,1 millones en 90 días.
- Mensajes de ~100–200 caracteres. Los de entrada llevan además un `incoming` en JSON.

### Tamaño de los datos (medido)

| | Valor |
|---|---|
| Mensajes sembrados | 1.125.000 (90 días) |
| Tabla `messages` con índices | 384 MB |
| Base completa | 393 MB |
| Costo por mensaje | ~340 B |
| Crecimiento | **~4,3 MB/día, ~1,6 GB/año** |
| `pg_dump -Fc` de esa base | 30 MB, 2,6 s |

El `pg_dump` sale pequeño porque el texto sintético es muy repetitivo y comprime de más. Con texto real, contar 3–4 veces más (cientos de MB al año). En cualquier caso, **el texto de los chats no es el problema de disco ni de backups**: años de conversación caben en el servidor actual.

### Consultas de la pantalla (medido, 1,1 M de mensajes)

| Consulta | Tiempo | Comentario |
|---|---|---|
| Bandeja: 100 conversaciones por `last_message_at` | 0,1 ms | Usa `conversations_last_message_idx` |
| Bandeja: últimos 500 mensajes (`order by id desc limit 500`) | 0,3 ms | Recorre la llave primaria, no crece con el volumen |
| Hilo de un chat de 90 días (1.875 mensajes) | 6,9 ms | Usa `messages_conversation_idx`; trae todo sin paginar |

Las consultas son baratas. Lo que crece con el volumen es **lo que viaja y lo que se pinta**, y hay un error de datos.

### Hallazgos, de mayor a menor

**H1 · El último mensaje de la bandeja puede quedar vacío.** `listConversations` toma los últimos 500 mensajes de toda la base y de ahí saca el último mensaje de cada chat. A 12.500 mensajes al día, 500 mensajes son unos 30–60 minutos de actividad. Los 100 chats de la bandeja abarcan varias horas, así que una parte de ellos no aparece en esos 500 y su vista previa sale en blanco (`lastText: null`). Con poco tráfico no se nota; con 500 chats al día, sí. Arreglo, medido: tomar el último mensaje de cada uno de los 100 chats con un `LATERAL` cuesta **1,1 ms**. La alternativa con `DISTINCT ON` cuesta 374 ms: no usarla.

**H2 · El hilo se descarga completo, otra vez, con cada mensaje de cualquier chat.** `useLive` refresca el hilo abierto con cada aviso de la tabla `messages`, sea del chat que sea. Un chat de restaurante antiguo, con 90 días de conversación, son 1.875 mensajes y ~365 kB de JSON; la pantalla los vuelve a pedir y a pintar entero. A 12.500 mensajes al día el promedio es un aviso cada ~7 s, y en horas pico varios por segundo (el `DEBOUNCE_MS` de 150 ms los junta un poco). Por pestaña abierta, eso son varios cientos de kB por segundo en pico y cientos de burbujas pintadas. Un restaurante activo durante un año llega a ~7.000 mensajes por chat.

**H3 · La bandeja se vuelve a pedir completa en cada aviso.** Cada aviso de `messages`, `conversations` o `couriers` pide de nuevo los 100 chats (~40 kB). Es barato en base de datos, pero se multiplica por cada pestaña abierta.

**H4 · Solo se ven los 100 chats más recientes.** Con ~500 chats al día, los 100 más recientes se renuevan en pocas horas; un chat de la mañana ya no aparece por la tarde y no hay buscador ni «cargar más». Es un límite de producto, no de rendimiento.

### Prueba de carga (medida, Postgres 1 GB, solo la base)

16 lectores simultáneos, cada uno repitiendo el ciclo «bandeja + 500 recientes + hilo de un chat de 90 días», más escritores insertando mensajes (10 % de las transacciones), 40 s:

| | Resultado |
|---|---|
| Ciclos de lectura | ~433 por segundo |
| Escrituras | ~48 por segundo |
| Latencia media | 33 ms (lecturas), 12 ms (escrituras) |
| Fallos | 0 |
| CPU de Postgres | ~12 núcleos de la máquina de prueba (saturados) |
| RAM de Postgres | 580 MB (límite 1 GB) |

Esa máquina tiene muchos más núcleos que el CX23 (2 vCPU compartidos con todos los demás contenedores), así que **las cifras de CPU no se pueden trasladar tal cual**: sirven para ver la forma, no el techo. La lectura prudente: el cuello de botella no es la memoria de Postgres, es la CPU gastada en servir hilos largos una y otra vez (H2).

### Qué aguanta hoy y qué tocaría hacer

- **Aguanta:** el almacenamiento y las consultas a 500 chats al día, con varias personas en el portal. Postgres tiene margen de RAM y de disco por años.
- **Se rompe primero:** H1 (vistas previas vacías) y H2 (hilos largos descargados enteros en cada aviso).
- **Hacer, en issues aparte, por orden:**
  1. ✅ Último mensaje por chat con `LATERAL` en `listConversations` (H1, #103).
  2. ✅ Hilo paginado (últimos 50 mensajes, «Cargar anteriores») y refresco incremental: se pide solo desde unos mensajes antes del último (`?after=`, así se ven también los que cambiaron) y solo cuando el aviso es del chat abierto. Los avisos de `messages` ahora dicen de qué chats son: `messages:12,15` (migración 0026) (H2, #103).
  3. Buscador y «cargar más» en la bandeja (H4): sin hacer ([PLAN](PLAN.md), «Mejoras sin fecha»).
  4. ✅ Retención automática de mensajes (365 días por defecto, `RETENTION_MESSAGES_DAYS`), junto con la de webhooks atendidos y decisiones del engine (#103; ver `docs/OPERACION.md`, «Salud del sistema y retención»).

---

## 3. Imágenes en los chats

### Cómo era antes de #102

- Llega un mensaje de imagen: el webhook lo normaliza a `{ kind: "image", mediaId, caption }` (`services/whatsapp/normalize.ts`) y en `messages.text` queda solo `[Imagen] <pie>` (`bot/intake.ts`, `asText`). **La foto no se guardaba en ningún lado.**
- Si el pedido se arma con foto, `order.ts` la descarga de Meta en ese momento (`downloadImage`: primero pide la URL del archivo, luego el archivo, ambos con el token), la pasa a OpenAI en base64 y la descarta. Tope de 5 MB; si falla, el turno sigue con el texto.
- El portal solo mostraba `[Imagen]`.

### Cuánto pesaría guardarlas (estimado, no medido)

Una foto de WhatsApp suele pesar 100–300 kB (WhatsApp la comprime); tomo 150 kB de media. El peso real hay que confirmarlo con fotos reales de los restaurantes.

| Escenario | Fotos/día | Por día | Por mes | Por año |
|---|---|---|---|---|
| Una foto cada 5 chats | 100 | 15 MB | 450 MB | 5,5 GB |
| Una foto por chat | 500 | 75 MB | 2,2 GB | 27 GB |
| Cinco fotos por chat (restaurantes enviando comprobantes) | 2.500 | 375 MB | 11 GB | 137 GB |

Comparado con el texto (~4,3 MB/día), **las fotos pesan de 4 a 90 veces más**. Son ellas, no el texto, las que decidirían el disco y los backups.

### Dónde guardarlas

| Opción | Disco del VPS | Backups | Operación | Veredicto |
|---|---|---|---|---|
| **En PostgreSQL** (`bytea`) | Se come el disco de la base | Cada `pg_dump` las incluye; un JPEG no se comprime, así que el backup crece igual que los datos y se vuelve lento | Simple de programar | **No.** Convierte un backup de cientos de MB en uno de GB y alarga cada restauración |
| **Disco del VPS**, fuera de la base | El CX23 tiene 40 GB; con 75 MB/día se llenaría en pocos meses | Fuera del `pg_dump`, pero entonces hay que respaldarlas aparte | Fácil, pero un VPS caído pierde también las fotos | Aceptable **solo** como paso corto con retención corta (30 días ≈ 2,2 GB a 500 fotos/día) |
| **Almacenamiento de objetos** (Cloudflare R2, o el de Hetzner) | Cero | Separado de la base; tiene su propia durabilidad | Una llave más y un cliente S3 | **Recomendado** como destino final |

### Hasta qué límite cabe en el servidor actual

Regla práctica: no dedicarle más de ~10 GB al disco de fotos, para dejar sitio a Postgres, Docker y las imágenes de los contenedores. Eso son **~65.000 fotos** de 150 kB: 4 meses a 500 fotos/día, 3 semanas a 2.500/día.

### Recomendación (la que se redactó al medir)

1. Guardar las fotos en un almacenamiento de objetos (R2 o equivalente), con la ruta del archivo en la fila del mensaje, no los bytes. Así `pg_dump` sigue siendo del tamaño del texto.
2. Antes de pagar nada, mirar si Meta conserva el archivo un tiempo y se puede pedir a demanda con el `mediaId` (hoy el id ya queda guardado en `messages.incoming`). Si fuera así, un primer paso sin almacenamiento propio sería pedirla a Meta al abrir el chat. **Hay que confirmar el plazo y las condiciones en la documentación de Meta antes de apoyarse en esto**, y también si cambia con la coexistencia con WhatsApp Business.
3. Reducir el peso al guardar (redimensionar a ~1.600 px y recomprimir) y definir retención (p. ej. 90 días).
4. Lo resolvió el #102 (abajo).

### Decisión tomada en #102: disco del VPS, sin almacenamiento externo

Se descartó R2 y cualquier almacenamiento de objetos externo. Las fotos van al **disco del mismo VPS**, fuera de PostgreSQL, y la fila del mensaje guarda solo la referencia (`messages.media_*`). Para que sea seguro con 800–1.000 servicios al día:

- **Comprimir al entrar:** lado mayor de 1.200 px y WebP calidad ~70, unos 40–120 kB por foto en lugar de los 150 kB estimados arriba (y sin los datos de la cámara). Entrada máxima de 5 MB; de a 2 fotos a la vez para no disparar la memoria (el bot sube de 512 a 768 MB).
- **Doble candado de limpieza**, cada hora: se borra lo de más de **30 días**, y si la carpeta pasa de **3 GB** o el disco del servidor de **75 %**, se borra lo más viejo hasta bajar.
- **Cuentas:** a 800 fotos/día de ~80 kB, 30 días son ≈ 1,9 GB: caben bajo el tope de 3 GB, que queda como red de seguridad para días de muchas fotos. Con el disco de 38 GB (~24 GB libres en staging) sobra margen.
- **Qué se acepta a cambio:** el servidor es la única copia. Un VPS perdido pierde las fotos de los últimos 30 días; los respaldos de la base no las incluyen. Es el trato de una retención corta y efímera; si algún día hiciera falta más, el siguiente paso sería el almacenamiento de objetos de la recomendación de arriba.
- La opción 2 (pedirlas a Meta al abrir el chat) no se tomó: depende de plazos de Meta sin confirmar.

Operación, variables y comandos: [OPERACION.md](OPERACION.md), «Fotos de los chats».

---

## 4. Carga del servidor

### Prueba de carga del despacho (1 de diciembre de 2026, staging)

Se midió si el servidor aguanta el despacho en hora pico: pedidos entrando, el algoritmo asignando, las motos reportando GPS y el portal abierto. Staging es un CX23 igual al de producción (2 vCPU, 4 GB), así que los números valen para los dos.

**Cómo se hizo:**
- Pedidos del simulador (`/api/internal/simulator`, acción `order`), sin WhatsApp ni OpenAI. Llegadas al azar (Poisson), entregas a 0,8–4 km del restaurante, comida lista en 5–25 min.
- 10 restaurantes y 33 motos temporales, más las 7 simuladas de siempre: 40 motos con GPS cada 2 s. Traccar reporta cada 10 s, así que equivalen a unas **200 motos reales**.
- Tres corridas de ritmo creciente. 100 pedidos por hora es la hora pico de un día de 500 servicios.
- Al terminar se borró solo lo creado por la prueba y se devolvió el contador de códigos.

| | 100/h (pico real) | 500/h (5×) | 1.000/h (10×) |
|---|---|---|---|
| Pedidos creados | 22 | 131 | 121 |
| Fuera de zona (rechazados bien) | 4 | 50 | 56 |
| **Errores / asignados dos veces** | **0 / 0** | **0 / 0** | **0 / 0** |
| Crear un pedido (normal / peor) | 0,25 / 0,66 s | 0,35 / 1,0 s | 0,6 / 1,6 s |
| Pendientes a la vez (normal / máx.) | 9 / 16 | 52 / 83 | 100 / 114 |
| **Segundos entre vueltas de asignación** (normal / peor) | **4 / 7** | **7 / 23** | **23 / 85** |
| Portal | 0,1 s | 0,1 s | 0,1 s |
| CPU de OSRM | hasta 70 % | 63–96 % | 77–126 % |
| Memoria del bot (límite 768 MB) | 99 MB | 103 MB | 104 MB |

**Lectura:**
- **En la hora pico real sobra margen**: el ciclo de 5 s se cumple y el portal responde al instante.
- **A 5× aguanta bien**; las vueltas se alargan a 20 y pico segundos en los peores momentos.
- **A 10× se degrada pero no se cae**: con unos 110 pendientes una vuelta pasa de 30 s, el worker la corta y sigue solo. Ningún pedido se perdió ni se duplicó.
- **El cuello de botella** es OSRM (mide los km de cada moto contra cada pedido) junto con la vuelta que recorre los pendientes uno por uno (`runEngine`): más pendientes, más larga la vuelta.
- **La memoria no es problema:** ningún contenedor pasó del 15 % de su límite (engine 20 de 128 MB, Postgres 101 MB de 1 GB).
- Parte de la acumulación a 5× y 10× fue falta de motos, no del servidor: 40 motos no alcanzan 500 pedidos por hora. En la operación real pasa lo mismo: muchos pedidos «sin moto» en Viajes es primero una señal de pocas motos conectadas.

**No se probó** la mitad del restaurante (WhatsApp y OpenAI): casi todo su tiempo es esperar a OpenAI, que no gasta servidor, y el límite de la cuenta es unas 100 veces lo necesario.

**Conclusión:** para 150–500 servicios al día no hace falta un servidor más grande. Pasados unos 300 servicios al día, o con más de 50 pendientes a la vez de forma habitual, conviene que la vuelta de asignación no se alargue con los pendientes. Si algún día falta máquina, lo primero es darle más CPU a OSRM.

### Reparto de memoria (límites de `deploy/compose.yml`)

| Contenedor | Límite |
|---|---|
| postgres | 1 GB |
| bot | 768 MB (procesa las fotos de los chats) |
| portal | 512 MB |
| osrm | 512 MB |
| caddy | 128 MB |
| engine | 128 MB |
| worker | 128 MB |
| simulator (solo staging) | 128 MB |
| **Suma** | **≈ 3,25 GB** de los 4 GB del CX23 |

En la prueba de carga ninguno pasó del 15 % de su límite.

### Cómo medir otra vez

```bash
nproc; free -m; df -h /; uptime
docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}"
docker exec dispatch-postgres-1 psql -U dispatch -d dispatch -Atc \
  "select pg_size_pretty(pg_database_size('dispatch')); select count(*) from messages;"
```

La salud en vivo (disco, base, memoria) también se ve en el portal, en **Salud del sistema** ([OPERACION.md](OPERACION.md), «Salud del sistema y retención»).

### Cuándo escalar

- **RAM:** si `free -m` en pico deja menos de ~500 MB disponibles, subir de plan (se sube sin reinstalar).
- **CPU:** si las vueltas de asignación pasan de 10–15 s de forma habitual, primero la mejora de la vuelta y más CPU para OSRM; después, más máquina.
- **Disco:** lo vigila la alerta de disco (75 % y 85 %); las fotos se limpian solas (sección 3).

---

## 5. Prueba de un día de 350 pedidos

Simulación de punta a punta (bot, engine de verdad, base desechable, motos que se mueven y entregan; sin WhatsApp). El ritmo sale de la curva por hora del sábado 12/12 (179 pedidos) llevada al doble, con picos de unos 84 por hora, los restaurantes pidiendo en la proporción de ese día y, a veces, otro pedido seguido del mismo restaurante. Solo se usaron conteos y tiempos.

```bash
# base «test» migrada (DATABASE_URL=… npm run db:migrate)
TEST_DATABASE_URL=postgres://…/test npm run bot:demanda-350
DEMANDA_MOTOS=30 npm run bot:demanda-350                  # cuántas motos hacen falta
DEMANDA_OPENAI_PCT=15 npm run bot:demanda-350             # 15 % de los pedidos lo lee OpenAI de verdad
DEMANDA_ESCALA=0.05 DEMANDA_MOTOS=6 npm run bot:demanda-350   # prueba rápida de que todo arranca (20 s)
```

Por defecto, 20 restaurantes y 16 motos (las del sábado), todo con la lectura de OpenAI simulada: no cuesta nada. Con `DEMANDA_OPENAI_PCT` se gasta la llave de `.env.local` (unos 0,2 centavos de dólar por pedido leído; 350 pedidos al 100 % no pasan de unos 2 dólares). Imprime pedidos recibidos, no recibidos por demanda, pendientes y carga máximos, tiempos hasta el restaurante contra lo prometido, tiempo en la maleta y lo raro (moto libre con pedido esperando, promesas incumplidas, pedidos sin terminar). No prueba los límites de Meta ni el comportamiento real de los domiciliarios.

## Resumen

- Escribir en Conversaciones ya no repinta la bandeja ni el hilo, y el envío nunca bloquea la caja.
- A 500 chats al día, el almacenamiento y las consultas aguantan; la vista previa de la bandeja (H1) y el hilo paginado (H2) ya se corrigieron (#103). Falta el buscador de la bandeja (H4).
- Las imágenes no se guardan en Postgres: disco del VPS, comprimidas al entrar, con retención de 30 días y tope de 3 GB / 75 % de disco (sección 3).
- El despacho aguanta 10 veces la hora pico sin perder ni duplicar pedidos (sección 4).
