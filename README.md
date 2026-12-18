# Clapi Dispatch

Automatización de domicilios para una agencia de logística B2B: los restaurantes piden la moto por WhatsApp, el bot cotiza y arma el pedido, el algoritmo elige al domiciliario y la central sigue todo desde el portal.

## Cómo se trabaja

- **Una tarea, una rama, un PR.** La rama sale de `dev` actualizado (`git switch dev && git pull`) y se nombra por tipo: `feat/…`, `fix/…`, `docs/…`, `chore/…`. El PR va a `dev`; `main` es producción y solo recibe PR desde `dev`.
- **Antes del PR:** `npm run lint`, `npm run typecheck`, `npm test` y `npm run build`. CI corre lo mismo y `dev` no deja mezclar si falla. Si cambia el esquema, la migración va en el mismo PR.
- **El PR dice qué issue resuelve**, cómo se probó y cómo cumple el criterio de éxito. Lo revisa otra persona antes del merge.
- **La documentación se actualiza en el mismo PR:** el documento del tema (tabla de abajo) y, si cambia lo pendiente, [`docs/PLAN.md`](docs/PLAN.md).
- **El merge a `dev` se despliega solo en staging.** Una tarea está terminada cuando su criterio se cumple en staging, no solo en local ([`docs/OPERACION.md`](docs/OPERACION.md)).
- **Si hace falta una decisión** que no está escrita, se pregunta antes de construir. Lo ya decidido está en [`docs/PLAN.md`](docs/PLAN.md), «Decisiones tomadas».
- Commits y PR en español, en el estilo del historial. Secretos solo en el `.env` del servidor. El repositorio es público: nada de teléfonos, nombres, direcciones ni coordenadas reales en el código, las pruebas, los commits ni los documentos.

## Documentación

Cada tema vive en un solo documento; los demás lo enlazan. Lo que falta por hacer está solo en el plan.

| Documento | Qué tiene |
|---|---|
| [`docs/PLAN.md`](docs/PLAN.md) | **Lo que falta:** salida a producción, revisión, preguntas para el cliente, mejoras y decisiones tomadas |
| [`docs/PRUEBAS.md`](docs/PRUEBAS.md) | **Qué está probado:** por área, en automático, en staging y en producción, con su evidencia |
| [`docs/BOT.md`](docs/BOT.md) | La conversación con los restaurantes: flujo, dirección, horario, mensajes por servicio y decisiones |
| [`docs/FLUJO-DOMICILIARIO.md`](docs/FLUJO-DOMICILIARIO.md) | Todo lo del domiciliario: turno, activación, mensajes y botones, lo que escribe, pendientes de regreso, encargos, GPS y recordatorios |
| [`docs/APP-MOTORIZADOS.md`](docs/APP-MOTORIZADOS.md) | La app web de los domiciliarios (`/m`): pedidos, ruta y finanzas, cómo entran, qué pasa con WhatsApp y cómo funciona por dentro |
| [`docs/INTERVENCION-MANUAL.md`](docs/INTERVENCION-MANUAL.md) | Lo que hace la central: novedades, acciones sobre motos y pedidos, cancelar, encargos, crear un servicio a mano y alertas al celular |
| [`docs/DIRECCIONES-Y-ZONAS.md`](docs/DIRECCIONES-Y-ZONAS.md) | Cómo se ubican las direcciones, el precio del domicilio, la distancia por calle y las zonas de servicio |
| [`docs/ALGORITMO.md`](docs/ALGORITMO.md) | El engine de asignación: el bot y el engine, contrato, modos, demanda y pruebas |
| [`docs/CAPACIDAD.md`](docs/CAPACIDAD.md) | Cuánto aguanta: conversaciones a 500 chats al día, imágenes y la prueba de carga del despacho |
| [`docs/CONVERSACIONES-REALES.md`](docs/CONVERSACIONES-REALES.md) | Conversaciones reales del cliente, base de los casos de prueba |
| [`docs/INFRAESTRUCTURA.md`](docs/INFRAESTRUCTURA.md) | Qué hay y por qué: arquitectura, entornos, servicios y decisiones de infraestructura |
| [`docs/OPERACION.md`](docs/OPERACION.md) | Cómo se opera: desplegar, secretos, simulador, GPS de los domiciliarios, mapa de calles, fotos, usuarios, diagnóstico y avisos |
| [`docs/METRICAS-Y-COSTOS.md`](docs/METRICAS-Y-COSTOS.md) | Qué es un servicio, qué se mide, cuánto cuesta y cómo actualizar los precios |
| [`docs/ACCESO-SERVIDOR.md`](docs/ACCESO-SERVIDOR.md) | Crear tu llave y pedir acceso SSH al servidor |
| [`docs/SEGURIDAD.md`](docs/SEGURIDAD.md) | Reglas mínimas de seguridad, qué hacer si se filtra una llave y la rutina mensual |
| [`deploy/README.md`](deploy/README.md) | El servidor desde cero: primer despliegue, secretos y respaldo de la base |

Comandos y arquitectura del código, en corto: [`CLAUDE.md`](CLAUDE.md).

## Correr en local

```bash
cp .env.example .env     # llenar solo lo que se necesite probar
docker compose up --build
```

Levanta Postgres, aplica las migraciones y sirve el bot en `http://localhost:3001` y el portal en `http://localhost:3002`. Datos de demo (con `DATABASE_URL` apuntando a la base local):

```bash
DATABASE_URL=postgres://dispatch:dispatch@localhost:5432/dispatch npm run db:seed:demo
```

Para conversar con el bot desde la terminal, sin WhatsApp: `npm run bot:chat` (necesita `DATABASE_URL` y `OPENAI_API_KEY` en `.env.local`). Los mensajes se escriben tal cual; `/ubicacion`, `/boton`, `/imagen` y `/espera` simulan lo demás.

Cambios de esquema: editar `packages/shared/src/db/schema.ts`, correr `npm run db:generate` y commitear la migración nueva en `packages/shared/drizzle/`. Se aplican con `npm run db:migrate` (en Docker corre solo antes de las apps).

## Usuarios del portal

El portal exige login. No hay registro público: los usuarios se crean desde la terminal (la contraseña va por variable para que no quede en el historial; mínimo 10 caracteres). Con el compose local levantado:

```bash
DATABASE_URL=postgres://dispatch:dispatch@localhost:5432/dispatch \
USER_PASSWORD='una-clave-larga' npm run user:create -- ana@agencia.com "Ana"
```

Repetir el comando con el mismo correo cambia su contraseña. `SESSION_SECRET` (mínimo 32 caracteres) firma las sesiones; cambiarlo las cierra todas. Cada sesión queda en la base y se puede cerrar sola desde el portal (**Alertas al celular** › **Sesiones abiertas**).
