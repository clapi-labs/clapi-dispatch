# Direcciones y zonas de servicio

## Cómo se ubica una dirección hoy

- **Dirección escrita:** se geocodifica una sola vez con Google Geocoding (`apps/bot/src/services/google/geocode.ts`, con pruebas en `geocode.test.ts`), limitado a un rectángulo que va de Cali a Jamundí y Yumbo (sur 3.2, oeste −76.65, norte 3.6, este −76.4). Si no nombra otro municipio, se busca en Cali; si nombra Jamundí, Yumbo, Candelaria o Palmira (o sectores como Alfaguara o Acopi), se consulta en ese municipio sin agregar «Cali», y se descarta cualquier resultado en que Google cruce de municipio o salte a otra calle distinta de la escrita.
- **Qué resultado de Google se acepta** (`interpretGeocode`): solo uno con precisión de puerta (`ROOFTOP` o `RANGE_INTERPOLATED`) o un cruce de dos calles («Calle 42 con Carrera 85C», que Google da como centro pero es la esquina). Se descarta además:
  - el que está en una vía con otro número que la escrita («Cra 94A #42-64» para «Carrera 97 # 42-10»), aunque coincida la placa;
  - el parcial (`partial_match`) cuando el texto no trae vía y placa: con solo un nombre («Valle del Lili», «Univalle sede Meléndez») Google adivina un lugar parecido. Por eso los lugares que Google marca parcial (Unicentro, la Javeriana) pasan a la central;
  - la dirección que Google ubica en dos lugares a más de 500 m («Cl 52 # 3-29»): no se elige, decide la central.
- **La puerta va aparte, y lo decide el código** (`splitDoor` en `packages/shared/src/domain/extraction.ts`, con sus pruebas en `address-door.test.ts`): la torre, el bloque, el interior, la manzana, el apartamento, la casa, el piso, la oficina y el local salen de `direccionEntrega` completos y van a `detalleDireccion` («Unidad Reserva campestre, Torre 4 apto 803» → dirección «Unidad Reserva campestre», puerta «Torre 4 apto 803»), aunque el modelo los deje en la dirección. Una palabra sin número es un nombre y se queda («Edificio Torre Alta», «Casa Blanca»). Al mapa tampoco va nunca la puerta (`addressForMap`): con la torre y el apartamento, Google devolvía el mismo punto de Reserva Campestre pero marcado parcial, y el bot lo descartaba y escalaba el pedido.
- **Conjuntos y lugares con nombre** (`resolveGeocode`, `placeNameVariants`): si Google no encuentra un lugar que empieza con «unidad», «conjunto», «urbanización», «condominio»… («unidad de reserva campestre»), se vuelve a buscar sin el conector («unidad reserva campestre») y sin la palabra que lo anuncia («reserva campestre»), hasta 2 consultas más y solo si la primera falla. Cada forma pasa por las mismas reglas de arriba: un parcial sin vía y placa sigue sin valer, así que «Valle del Lili», «Bochalema» y «Univalle sede Meléndez» (también «Conjunto Bochalema» o «Unidad Valle del Lili») siguen pasando a la central. Una dirección con números no se reescribe.
- **Places, cuando Geocoding no encuentra** (`requestPlaces`, `interpretPlaces`; desde las pruebas del 2/12): Geocoding casi no conoce los lugares con nombre (la Clínica Valle del Lili, la Universidad Autónoma, Arrecifes del Lili, Lili Campestre). Si lo escrito no se ubica, antes de las otras formas del nombre se busca en Google Places (Text Search), sesgado a 6 km alrededor del restaurante. Vale un lugar cuyo nombre esté en lo escrito (al menos la mitad de sus palabras, sin contar «conjunto», «clínica», «universidad», la vía ni la ciudad); gana el que más palabras comparte. Si los mejores son lugares distintos con el mismo nombre («Santa Clara» hay en Colseguros, en el norte y en Valle del Lili), se toma **el más cercano al restaurante si está a menos de 5 km**, y el resumen lo muestra con ❓ y «🗺️ En el mapa: Conjunto Residencial Los Almendros, Cra 9 #8-76» para que el restaurante confirme; si ninguno está cerca, pasa a la central. Places se cobra aparte de Geocoding y solo se consulta cuando Geocoding falla.
- **Lo ubicado solo por un nombre no se rechaza por zona** (`byName`, `ubicadaPorNombre`): si cae fuera de las zonas, puede ser otro lugar que se llama igual («Unidad Santa Clara» terminaba en una tienda de Colseguros y el bot decía «no manejamos domicilio»): lo revisa la central.
- **Enlaces de Google Maps** (`apps/bot/src/services/google/maps-link.ts`): un `maps.app.goo.gl/…` se abre (sigue la redirección) y se leen sus coordenadas (`!3d…!4d…`, `@lat,lng`, `?q=lat,lng`); si solo trae el nombre del lugar (`/maps/place/Condominio+Las+Palmas,+Jamundí/…`), ese nombre se busca. En el resumen, en vez del enlace, va el nombre del lugar.
- **Directorio de direcciones** (ver la sección «Directorio de direcciones», abajo): antes de Google se busca la dirección en el directorio, escrita de cualquier forma; lo que Google ubica y el pin del restaurante se guardan ahí.
- **Memoria del precio de la central** (`knownDelivery` en `apps/bot/src/db/queries/trips.ts`): si una dirección no se ubica pero ese mismo restaurante ya le llevó en los últimos 60 días (escrita igual, sin contar la puerta), se usa el punto de ese viaje o, si no tenía, el precio que aprobó la central. Solo del mismo restaurante: el precio de la central depende de dónde se recoge.
- **Un predio con su placa como `GEOMETRIC_CENTER`** también vale (es el centro del predio, no de una calle) si el resultado trae los mismos números escritos; y con la vía y la placa exactas, otro conjunto de la misma carrera en otra cuadra ya no vuelve dudosa la dirección (solo otro predio con la misma placa). Por esas dos reglas, «Carrera 96 # 47-31» y «Carrera 118b # 52-101, Hacienda» pasaban a la central.
- **Preguntar el precio a un conjunto por su nombre** («hola buenas que cuesta hasta la unidad de reserva campestre ?») es una cotización, no un mensaje confuso: el prompt lo explica con ese ejemplo y, si el modelo igual lo marca confuso o no devuelve la dirección, el código la toma del mensaje (`rescuePriceQuestion`). Antes escalaba a la central.
- **Pin de WhatsApp:** coordenadas exactas, sin costo.
- **Recogida:** la del restaurante registrado, sin volver a geocodificar. Si no está registrado, hoy se ubica lo que escribió como origen. **Decidido:** la recogida de un restaurante nuevo la verifica la central a mano, no Google ni Places; el flujo está por definir ([PLAN](PLAN.md), «Mejoras sin fecha»).
- **Registrar restaurantes:** en el portal, menú **Restaurantes** (nombre, WhatsApp, dirección, detalle para el motorizado y ubicación). No hace falta saber las coordenadas: se escribe la dirección como sale en Google Maps y **«Ubicar con Google»** (que también corre sola al salir del campo, si todavía no hay punto) le pide al bot que la ubique (`/api/restaurants/ubicar` → `/api/internal/geocode`; si sola no la encuentra, prueba con el nombre delante). El pin cae en un mapa pequeño del formulario y la central lo revisa: si no está en la puerta del local, lo **arrastra** o toca el lugar correcto (en el celular, mueve el mapa hasta que la mira quede sobre el local y toca **«Marcar aquí»**). Si Google no la encuentra, el mensaje lo dice y se marca el local en el mapa. Pegar las coordenadas de Google Maps (clic derecho sobre el pin; en el celular, manteniendo presionado) sigue siendo posible, en un campo plegado. El punto que se guarda es el que la central revisó y guardó, es decir un pin de la central: no vence a los 30 días. El formulario no guarda coordenadas fuera de Cali y Jamundí.
- **El precio** es la tabla por km del portal (menú **Tarifas**) más el ajuste fijo de la zona de servicio donde queda la entrega, salvo que una **regla de precio** de ese restaurante a esa zona lo fije. Ver «Precio del domicilio», «Reglas de precio» y «Distancia por calle», abajo. Sin ubicación no hay precio.
- **Si Google no ubica la entrega, o no responde**, el bot le pregunta a la central si la dirección es válida y cuánto vale, y le dice al restaurante que ya le avisa. La central responde desde el panel de la conversación en el portal ([BOT.md](BOT.md), «La dirección»).
- **Si Google falla al ubicar la recogida de un restaurante nuevo**, el bot responde «No puedo ubicar direcciones en este momento. Ya le paso tu pedido a la central» y la conversación queda en el portal con el pedido a medio armar.
- **Ubicación simulada** para pruebas y demostraciones: `GEOCODE_SIMULADO=true` (la misma dirección siempre cae en el mismo punto de Cali). El chat de prueba la usa por defecto; `npm run bot:chat -- --google` usa Google de verdad. Nunca en producción.
- El nombre del barrio en la cotización sale de Google (o, si no lo trae, de lo que leyó el modelo). Solo es para nombrar la entrega: si hay servicio se decide con el punto en el mapa, no con ese nombre.
- Formato exigido (torre y apto en conjuntos, etc.): [BOT.md](BOT.md), «La dirección».

**Google:** la facturación está activa y staging geocodifica de verdad. La llave está restringida a la IP del servidor, así que desde un computador del equipo responde `REQUEST_DENIED`: en local se usa la ubicación simulada, y lo que necesite Google de verdad se prueba en el servidor. Costos: 1 geocodificación por dirección; Geocoding es SKU Essentials, 10.000 gratis al mes.

**Por medir** (con la recogida verificada, [PLAN](PLAN.md)): si Google ubica mejor una recogida con el nombre del restaurante delante de la dirección, o sin él. Se compara desde el servidor, mirando `location_type` (solo `ROOFTOP` o `RANGE_INTERPOLATED` cuentan) y si el punto cae en Cali.

Idea para después (no decidida): un geocodificador propio con los datos de OpenStreetMap del mapa de zonas, y Google solo cuando el propio no encuentre.

## Directorio de direcciones

Cada dirección que se ubica queda en la tabla `addresses`, una fila por dirección y municipio, para no volver a preguntarle a Google ni a la central.

- **La clave** (`canonicalAddress` en `packages/shared/src/domain/address-key.ts`, con sus pruebas en `address-key.test.ts`): la misma dirección escrita de cualquier forma da la misma clave. «Cra 5 #38-50», «carrera 5 No. 38 - 50» y «kr5 38 50» son `KR 5 # 38-50`. Lleva el tipo de vía, el número con su letra y su bis, la placa y el cuadrante (sur, oeste, norte, donde se escriba); no lleva la puerta, el barrio ni la ciudad. El cruce de dos vías es el mismo en cualquier orden («Calle 42 con Cra 85C»). Un lugar sin vía ni placa tiene clave de nombre, sin tildes ni las palabras que lo anuncian («Unidad Reserva Campestre» → `reserva campestre`). Lo que tiene una vía pero no se deja leer con seguridad («Cra 98 # 42») no tiene clave: no se adivina. Un barrio suelto («Pance», «Valle del Lili») tampoco, porque no es un punto.
- **El orden para ubicar una entrega:** pin de WhatsApp → enlace de Maps → **directorio** → Google Geocoding → Places → central (`knownAddress` y `rememberGeocode` en `apps/bot/src/bot/address-directory.ts`).
- **Sirve a todos los restaurantes:** se guarda el punto, no el precio; el precio se calcula cada vez desde la recogida. Un lugar guardado por su nombre solo se usa a menos de 6 km de la recogida, como Places: «Santa Clara» hay en varios barrios.
- **De dónde sale cada punto** (`source`) y cuál manda sobre cuál: la central sobre todos, luego la entrega, luego el pin del restaurante, y Google sobre ninguno. Google no cambia un pin ni lo que marcó la central.
- **Los puntos de Google vencen a los 30 días** ([condiciones de Google](https://developers.google.com/maps/documentation/geocoding/policies): sus coordenadas se guardan máximo 30 días seguidos). Después ya no se usan, y el tick, una vez por hora, les borra la coordenada, el lugar y el barrio (`expireGooglePoints`); la fila queda, con la dirección y cuántas veces se usó. Si se vuelve a pedir, se consulta a Google otra vez. Los puntos nuestros (el pin del restaurante, el de la central y el de las entregas) no vencen.
- **El pin del restaurante** se guarda al confirmar el pedido, solo si la dirección escrita tiene vía y placa: un pin con un nombre suelto puede ser de cualquier parte del lugar.
- **No se guarda** un lugar adivinado entre varios con el mismo nombre (el ❓ que confirma el restaurante), ni nada con la ubicación simulada.
- **Cada viaje** queda enlazado a su fila (`trips.address_id`), también cuando la central dio solo el precio.
- **Una dirección que la central marcó no válida** no se busca en Google: la central lo marca solo cuando está segura de que no existe o de que no hay servicio hasta allá, y el bot le responde al restaurante «Qué pena, pero hasta «…» no manejamos domicilio» y la deja fuera del pedido. Si la central no está segura, no la marca: le pone el punto o la deja en revisión.
- **Una calle con placa y sin barrio que el mapa no ubica** no pasa de una a la central: el bot le pregunta primero el barrio al restaurante («¿De qué barrio es?», una sola vez por dirección). Si la deja igual, ahí sí va a la central.

### Las entregas confirman el punto

Yendo a la entrega, cada reporte quieto del GPS alarga la parada en que está el domiciliario (a 25 m o menos de la anterior) o empieza otra; uno en movimiento no la toca (`trackStop` en `apps/bot/src/bot/gps.ts`). Así, en la asignación queda solo **la última parada**: un semáforo o un trancón quedan reemplazados por la portería.

Al marcar «Entregado» (`learnFromDelivery` en `packages/shared/src/db/addresses.ts`), esa parada vale si duró al menos 60 s y terminó a lo más 10 minutos antes; se compara con el punto de la dirección:

| Distancia | Qué pasa |
|---|---|
| 50 m o menos | La confirma: el punto pasa a ser el de las entregas (la mediana de todas las que la confirmaron), nuestro y sin vencimiento. Lo que marcó la central no se mueve. |
| De 50 a 300 m | No la cambia: va a la central como «No coincide». Una parada sola no mueve un punto. |
| De 300 m a 1 km | No se usa: entregó en otro lado o marcó tarde. |
| Más de 1 km | No cambia el punto, pero va a la central como **«Lejos del punto»**, salvo que la parada esté a 200 m o menos del restaurante (ahí solo recogió: no prueba nada contra el punto). Antes todo lo de más de 300 m se ignoraba sin que nadie lo viera, y así un punto fijado a mano a 4 km cobró $15.000 en vez de $5.000 dos veces (Calle 48 # 94-80, 13 y 23/12). |

`npm run direcciones:lejanas` revisa las paradas viejas con la misma regla y deja esas direcciones en «Direcciones» (con `-- --aplicar`; sin él solo las lista). No mueve ningún punto.

Una dirección sin punto (la central dio solo el precio) va a la central como «Sin punto», con la parada como propuesta. Cada parada queda en `address_observations` con su distancia y lo que se hizo con ella. Las motos simuladas no enseñan nada.

### La central revisa

En el portal, **Direcciones** (con la cantidad en el menú) muestra las que esperan a la central, las más viejas primero:

- **No se ubicó:** ni Google ni Places la encontraron y pasó a la central.
- **Adivinada:** había varios lugares con ese nombre y se tomó el más cercano (❓); el punto adivinado no se guarda.
- **No coincide:** el domiciliario entregó a más de 50 m del punto.
- **Lejos del punto:** el domiciliario entregó a más de 1 km (y no en el restaurante), o Google la ubicó lejos de donde caen las direcciones parecidas (abajo). Si las paradas verdes coinciden entre sí, el punto está mal.
- **Sin punto:** se entregó sin punto.

Cada una trae su mapa: el punto que tiene (morado), dónde paró el domiciliario en cada entrega (verde) y el punto de cada pedido (gris). La central toca uno de esos puntos o el lugar exacto del mapa y lo guarda, o la marca **no válida**. El punto que guarda la central manda sobre todo y no vence; la dirección sale de la revisión y no le vuelve a llegar. **Si el punto nuevo queda a más de 1,5 km del que tenía, el portal pide confirmar** («Ese punto queda a 4,2 km del que tenía») y no lo guarda hasta que se confirme (`POINT_MOVE_CONFIRM_M`; la API responde 409). Cada punto que fija la central queda en `address_point_changes` (el anterior y su fuente, el nuevo, a cuántos metros y qué usuario).

**¿Es la misma que otra?** Debajo del mapa salen las direcciones parecidas (en azul en el mapa) y un buscador. Se buscan por su clave con trigramas (`pg_trgm`, índice GIN sobre `addresses.key`, `searchAddresses`): «Unidad Reserva Campestre Pance» encuentra «Reserva Campestre», sin importar tildes ni «unidad», «conjunto». Son solo sugerencias: con «Es la misma», la central la deja como **alias** de la otra (`addresses.alias_of`, `mergeAddress`). Escrita así, sale con el punto de la otra; sus pedidos, sus paradas y sus propios alias pasan a la otra, y lo que Google ubique escrito como el alias se guarda en la otra (sin pisar un punto que mande más). No hay cadenas: unir a un alias es unir a su dirección.

### Un punto lejos de la malla no se cotiza

Cali es una malla de calles y carreras: «Calle 48 # 94-80» cae cerca de otras calles 4x con carreras 9x. Con las direcciones de calle y carrera que los domiciliarios ya confirmaron en la puerta (`source = 'delivery'`, `gridReferences`), el bot compara el punto de una dirección nueva con la mediana de sus 5 vecinas más cercanas de la malla (`gridDeviation`, `packages/shared/src/domain/grid-check.ts`). Si queda a **más de 3 km**, no cotiza con ese punto ni lo guarda: la deja en «Direcciones» como «Lejos del punto» y le pregunta a la central («Voy a confirmar con la central dónde queda…»), como cuando no se ubica. Solo opina con al menos 4 vecinas y no mira avenidas, nombres ni direcciones del oeste; un punto de la central, de las entregas o del pin del restaurante no se duda. Con los datos del 24/12 marcaba 6 de 469 direcciones, entre ellas la 403 y un punto de Google a 10 km (Calle 56 # 109-105).

**Placa «-00» con nombre de lugar.** «Entrada al Batallón Pichincha, Calle 5 #83-00»: Google ubicó esa placa 3,7 km al norte (L'mangue, 18/12). Si la dirección trae esa placa y el nombre de un lugar, se contrasta con Places como con un conjunto: si difieren más de 800 m vale el lugar y el restaurante lo confirma (❓) (`namesALandmarkOnZeroPlate`).

**Places no pisa un punto confirmado.** Si el conjunto que ubicó Places queda a más de 800 m del punto de Geocoding, vale el conjunto, salvo que Places mismo liste, a menos de 800 m de ese punto, un lugar con la **misma placa** («Cl 70 #91 B2-14» = «Calle 70 # 91B2-14»): entonces el punto de Geocoding está bien y se deja (`placesListsPlateAt`). Pasó el 26/12 con una dirección que nombraba un edificio en plural y un barrio con nombre de otro edificio: Places eligió ese otro edificio, 3,6 km más lejos, y el bot cotizó $12.000 en vez de $6.000. La misma placa lejos del punto sigue valiendo el lugar (Conjunto Salamanca, 13/12), y un lugar cerca con otra placa no confirma nada.

### Cómo va aprendiendo

Cada entrega escrita que el bot ubica anota de dónde salió el punto (`address_lookups`, se borra a los 180 días): del directorio, de Google, de Places, o si pasó a la central o el mapa no respondió. Al final de **Direcciones**, por semana: cuántas se ubicaron, cuántas salieron del directorio (y qué porcentaje), cuántas de Google y de Places, cuántas pasaron a la central y cuántas confirmaron las entregas; arriba, cuántas direcciones tienen punto y cuántas están confirmadas. Si el directorio aprende, su porcentaje sube y el de la central baja semana a semana. Las consultas a Places no estaban en ningún conteo: ahora se ven aquí.


- **Las pruebas:** `address-key.test.ts` (la clave, con las direcciones reales de `apps/bot/direcciones/casos.json`), `addresses.integration.test.ts` (la tabla) y `order.test.ts`, «directorio de direcciones» (el pedido).

## Precisión de las direcciones

Qué tan bien ubica el bot una dirección escrita, medido contra **puntos reales verificados en Google Maps**, no contra lo que devuelve la misma API. Mide todo el camino: el texto que escribe el restaurante, lo que va al mapa (`geocode.ts`), el punto que acepta o rechaza y la cobertura (`coverage.ts`).

**Los casos** (`apps/bot/direcciones/casos.json`, 152):

| Tipo | Casos | Qué prueban |
|---|---|---|
| `estandar` | 53 | Direcciones completas: «Cra 97 # 45-11 local 102» (la puerta aparte), «Cl 48 Bis # 92-27», «Cl 40 # 46B-15, Mariano Ramos» |
| `coloquial` | 16 | Como llegan por WhatsApp: «cra97#45-11 loc 102», «kra 95a 42 141», «Carerra 98 # 42-55», «Cl 45 #97a-15 torre 2 apto 502», con indicaciones mezcladas |
| `esquina` | 9 | «Calle 42 con Carrera 85C»: un punto exacto sin placa |
| `lugar` | 13 | Lugares conocidos del norte, oeste, centro, oriente, Jamundí y Yumbo (Chipichape, Unicentro, La Ermita, Único…), por su nombre |
| `conjunto` | 16 | Reserva Campestre (el caso real de staging) en 10 formas: «Unidad Reserva campestre, Torre 4 Apto 803», «unidad de reserva campestre», con bloque y casa, la puerta dicha primero; otros conjuntos y edificios con puerta («Edificio Torre Alta apto 1203») |
| `variante` | 12 | La misma dirección verificada escrita de otra forma: «cra 95a #42-141», «Carrera 95 A No. 42 - 141», «CRA 83C 48A 08», «Cll 48 Bis #92-27», «KRA 85 #43-76», con piso, oficina, interior o casa |
| `tipeo` | 4 | «Carerra 97», «kra 98», «Cale 42», con torre |
| `municipio` | 4 | Jamundí, Yumbo y Candelaria, con y sin conjunto: se busca en su municipio |
| `trampa` | 14 | La misma placa en Cali y en Jamundí o Yumbo («Calle 30 #1-15 jamundi», el caso de 6256a75), Candelaria y Palmira, «Vía Cali - Jamundí»; lo genérico («Conjunto residencial», «Torre 4 apto 803» sola) y los nombres que no deben reabrirse al quitar «conjunto» o «unidad» («Conjunto Bochalema», «Unidad Valle del Lili», «Unidad de Univalle sede Meléndez») |
| `incompleta` | 5 | «la 42 con 83», «Cra 86», «760004, Cali», «Cra 84A, El Ingenio»: no hay una puerta |
| `solo-barrio` | 6 | «Valle del Lili», «Ciudad Pacífica», «Alfaguara, Jamundí»: el centro de un barrio no es una puerta |

Cada caso dice qué se espera (`ubicar`, `escalar`: no debe inventar un punto, o `cualquiera`: puede pasarla a la central pero nunca ubicarla fuera de su municipio), su municipio y, si lo tiene, su **punto verificado**:

- **Casos con `exigido`** (33): los conjuntos conocidos y las direcciones claras que **tienen** que ubicarse bien. Si uno pasa a la central, queda lejos o cae a más de 150 m de su punto, la medición sale con error, igual que con un caso grave. Los casos nuevos no tienen un punto verificado propio: las variantes de escritura reutilizan el de la dirección original (el mismo lugar, ya verificado por la central) y los conjuntos llevan un **`sector`**, los barrios de la IDESC (`barrios.json`) donde tienen que caer. El punto del bot vale si queda dentro del sector o a 1 km de su borde («Dentro del sector esperado»); más lejos es «Lejos», grave. No mide la precisión (no hay pin), solo que no salte a otro lado: cuando alguien verifique el pin de Reserva Campestre en Google Maps, se carga con `bot:direcciones:referencia` y el caso pasa a medirse por metros.
- **70 puntos verificados** salen de la hoja de restaurantes socios: la central copió cada uno del pin de Google Maps (clic derecho) al registrarlos. Son direcciones reales de la operación, todas en el sur (Valle del Lili, Caney, Ciudadela Comfandi, El Ingenio, Bochalema, Ciudad Meléndez) y una en Mariano Ramos. Se cruzaron con los bordes de la IDESC: cada punto cae en el barrio que le corresponde. Para no tener 7 casos iguales, los restaurantes con la misma dirección (Fusión Plaza, Chill Plaza) cuentan una vez.
- **16 puntos verificados a mano en Google Maps** (17 de noviembre de 2026) para el resto de la ciudad: los 13 lugares, y tres direcciones que salen de sus fichas («Cl 52 # 3-29», Único; «Cra 100 # 5-169», Unicentro; «Cl 5 # 36-08, San Fernando», el HUV). Se buscó cada lugar y se miró que el pin cayera sobre él en el mapa. En los lugares grandes (universidades, zoológico, estadio) el punto es el pin del lugar, no la portería: un error de 150 a 300 m ahí puede ser solo otra entrada, y su nota lo dice.
- Un caso sin punto verificado (`referencia: null`) se mide, pero no entra en el porcentaje hasta que alguien lo verifique y lo cargue (abajo).
- La primera versión la armó `armar-casos.py` (en la misma carpeta) con la hoja, que no se versiona porque trae los WhatsApp de los restaurantes. De ahí en adelante se edita `casos.json`.

**Cómo se juzga cada caso** (`apps/bot/src/services/google/address-bench.ts`):

| Resultado | Cuándo | ¿Grave? |
|---|---|---|
| Exacto | A **50 m** o menos del punto verificado: la puerta o la de al lado | |
| Aceptable | A **150 m** o menos: la misma cuadra o la siguiente; el precio no cambia | |
| Fallo | A más de 150 m | |
| Lejos | A más de **500 m**: otro sector; precio, zona y moto salen mal | Sí |
| Otro municipio | Una dirección de Jamundí o Yumbo que cae dentro de un barrio de Cali (bordes de la IDESC, no lo que dice Google) | Sí |
| Falso positivo | No había un punto (solo el barrio, sin placa) y el bot dio uno | Sí |
| Pasó a la central teniendo punto | La dirección existía y el bot no la ubicó: cuesta tiempo de la central, no plata | |
| Pasó a la central (bien) | No había un punto y no lo inventó | |

**El acierto** es el porcentaje de exactos y aceptables entre los casos que el bot debía ubicar y tienen punto verificado (si no la ubicó, cuenta como no acertado). El informe da además el error en metros (mediana, 90 % y máximo).

**La cobertura:** con las zonas de la base, compara dónde cae el punto del bot y dónde el real. Avisa cuando decidirían distinto: por ejemplo, el real queda a menos de 30 m del borde (decide la central) y el del bot adentro (pasa sin preguntar). Los casos al borde salen solos de las zonas que tenga cada servidor.

### Cómo se corre

**En local y en CI**, sin red, con `npm test` (`address-bench.test.ts`):
- Los casos están bien armados, cada punto verificado de Cali cae en un barrio de Cali (o a menos de 1 km, como el zoológico) y los de Jamundí y Yumbo fuera de ellos.
- Para cada caso, lo que se decide antes de llamar a Google: que busque en su municipio (sin pegarle «Cali» a una de Jamundí), que confirme con el restaurante las que no dicen el tipo de vía (`ambiguousAddress`) y que la torre o el apto no vayan al mapa: la puerta que separa el código del texto es la que dice el caso (`detalle`).
- El juicio de cada resultado (con punto verificado y con sector), el resumen y el caso de 6256a75 de punta a punta, con la respuesta de Google simulada.
- Los 10 casos de Reserva Campestre pasan por `resolveGeocode` con un Google simulado que reproduce lo de staging (el mismo punto, parcial con la torre, el apto o «de») y quedan ubicados; con ese mismo Google, las trampas siguen sin ubicarse (`address-bench-conjuntos.test.ts`, `geocode-places.test.ts`). Esas respuestas son de prueba, no de Google: la prueba de verdad es la corrida de abajo.

**Contra Google de verdad, en el servidor** (la llave solo sirve desde su IP):
```bash
/opt/dispatch/measure-addresses.sh                 # todos los casos (unas 160 geocodificaciones, dentro de las gratis)
/opt/dispatch/measure-addresses.sh --extraccion    # además lee cada texto con el modelo, como en una conversación (gasta OpenAI)
/opt/dispatch/measure-addresses.sh --solo trampa-01,coloquial-02
```
Usa la imagen de migraciones con la llave del `.env` y las zonas de esa base. No escribe en la base ni manda mensajes. Deja `informe.md` y `resultados.json` en `/opt/dispatch/mediciones/direcciones-<fecha>/` y sale con error si hay algún caso grave o algún caso exigido que no se ubique. Cada consulta es la misma que hace el bot (`resolveGeocode`): sin la puerta y, si falla, con las otras formas de nombrar el lugar; el informe dice cuando un caso se ubicó «como» otra forma. `measure-addresses.sh` no viaja con el despliegue: se copia una vez, como `deploy.sh` ([OPERACION](OPERACION.md), «Cambios en `deploy.sh`»). Desde un computador: `npm run bot:direcciones:medir`, que con la llave restringida responde que se corra en el servidor.

**Verificar un punto:** buscar el lugar en Google Maps y **comprobar en el mapa** que el pin está donde debe (la puerta, el edificio, la esquina correcta), no solo aceptar el primer resultado. `resultados.json` trae el punto que dio el bot, para comparar. Después:
```bash
npm run bot:direcciones:referencia -- lugar-01 "3.4759489, -76.5276424"   # o el enlace largo de Google Maps
```
Agregar un caso: editarlo en `casos.json`; `npm test` revisa que esté bien armado.

### Resultados

| Fecha | Dónde | Acierto | Error (mediana / 90 %) | Graves | Notas |
|---|---|---|---|---|---|
| 17 nov. 2026 | Local, sin red | — | — | — | La revisión sin red destapó que el bot pedía confirmar «cra97#45-11» (vía pegada al número) y «Carerra 98 …» (tipeo) como si no dijeran si es calle o carrera. Corregido en `ambiguousAddress`. |
| 17 nov. 2026 | Staging, antes de corregir (77 zonas) | 81,4 % (70 de 86) | 7 m / 97 m | 6 | Graves: «Valle del Lili» y «Bochalema» solos daban un punto (la clínica, un local), «Univalle sede Meléndez» caía en San Fernando, «Cl 52 # 3-29» en otro sector a 4 km (Google la ubica en dos lugares), y «Ciudad Pacífica» y «Cra 98 # 42» se esperaban sin punto. Además, «Carrera 97 # 42-10» caía en la Cra 94A. |
| 17 nov. 2026 | Staging, corregido (77 zonas) | 79,1 % (68 de 86) | 7 m / 70 m, máx. 289 m | **0** | Corregido en `geocode.ts` (reglas de arriba). Las esquinas pasaron de escalar a exactas. El acierto baja porque ahora escala lo dudoso en vez de dar un punto: 17 pasan a la central teniendo punto (abajo). Cobertura distinta de la real: 0. Con `--extraccion` (el modelo lee el texto, corrida previa al último ajuste de «kra 95a 42 141»): 77,9 %, igual que sin el modelo en esa corrida, y 0 graves. |
| 18 nov. 2026 | Local, sin red | — | — | — | #86: la puerta sale del texto por código (`splitDoor`), el mapa nunca recibe torre ni apto, los conjuntos con «unidad de…» se reintentan con otras formas del nombre, y preguntar el precio a un conjunto ya no escala. 152 casos (47 nuevos, 33 exigidos). **Falta la corrida en staging** con los casos nuevos: ahí se ve cómo responde Google de verdad a cada variante de Reserva Campestre. |

**Casos de borde conocidos** (corrida corregida):
- **«Cra 83C # 37-31»** (Don Parra): Google da un `ROOFTOP` de esa misma placa a 289 m del pin que copió la central. El único fallo; hay que revisar con la central cuál de los dos puntos es el local.
- **Lugares por nombre que pasan a la central:** Chipichape, Unicentro, la Javeriana, Univalle, el zoológico, el estadio, el HUV, Único, la Clínica Valle del Lili y el parque de Jamundí, porque Google los da parciales o como centro. Se prefiere eso a un punto inventado; los restaurantes casi siempre mandan la dirección.
- **Calicanto** («Cra 95A # 45-10», «Carrera 97 # 42-10», «Cra 96A # 42-146», «Cra 95A # 42-17»): Google responde con otra placa u otra carrera y pasan a la central.
- **«Carrera 97A con Calle 45, Calicanto»:** Google no conoce el cruce; pasa a la central.
- **«Cl 52 # 3-29»** (Único) y **«Cl 5 # 36-08, San Fernando»** (HUV): Google da la placa en dos lugares o solo como centro; pasan a la central.
- **«Ciudad Pacífica» sola:** Google tiene la ficha de la urbanización y el bot la ubica; para la IDESC ese punto cae en Piedrachiquita, el barrio de al lado. Se espera `cualquiera`.

## Precio del domicilio

El precio de un domicilio es **la tabla por km más el ajuste de la zona de la entrega** (`packages/shared/src/domain/fare.ts`, con sus pruebas en `fare.test.ts`), salvo que una regla de precio diga otra cosa (ver «Reglas de precio», abajo). Los valores los pone la central desde el portal; ninguno va en el código.

**La tabla por km** (menú **Tarifas**, guardada en `settings.fare_ranges`):

- Rangos con tope: «hasta 1,5 km, 5.000; hasta 3 km, 6.000; hasta 4 km, 7.000». Cada tope incluye sus km: 4 km exactos cuestan 7.000.
- El último no tiene tope: «más de 4 km, **precio base** más **N por cada km adicional**». El km adicional se cobra **por fracción**: 4,1 km ya paga uno. Con el ejemplo y +1.000 por km: 4,1 km cuesta 8.000 y 6,2 km cuesta 7.000 + 3 × 1.000 = 10.000. Así se calculó la propuesta que reproduce lo que cobra hoy el cliente.
- Las tablas de antes, sin km adicional, siguen funcionando: el último rango es un precio fijo (`perKm` 0).

**El ajuste por zona** (`service_zones.fare_adjustment`, en pesos, 0 por defecto):

- Se edita en **Tarifas** (todas las zonas en una lista) o en el mapa de **Zonas** (al editar una zona). Puede ser negativo, para bajar una zona; tope de ±200.000.
- Cuenta la zona **de la entrega**, nunca la del restaurante. Si la entrega cae en varias zonas, la más pequeña. Cerca del borde (≤ 30 m, la central decide), la zona más cercana. Fuera, o sin zonas marcadas, no hay ajuste.
- **El total nunca baja de 0.**

**Un solo cálculo:** `quoteByDistance` (`packages/shared/src/db/quote.ts`) mide los km (`deliveryDistance`), lee la tabla, las zonas y, con el restaurante, sus reglas, y aplica `fareBreakdown`. Lo usan el bot, «Probar un punto» de Zonas y el simulador. Si se enciende la distancia por calle, el bot y el simulador miden con Google (respaldo OSRM); «Probar un punto» le pide la cotización al bot (`/api/internal/quote`, porque la llave de Google solo está en el bot) para dar los mismos km.

**Qué devuelve:** los `km` y su fuente (`calle` o `linea_recta`), si se puede cotizar (`routable`: `false` si la entrega queda fuera de las zonas o del mapa de calles, o no hay ruta), dónde cayó (`coverage`: `ok`, `cerca`, `fuera` o `sin_zonas`), el `price` (`null` si no se puede cotizar o la tabla está vacía) y el desglose (`breakdown`). Sin precio, el bot pasa la entrega a la central.

**Cuándo aplica un cambio:** desde la siguiente cotización. Los pedidos que ya tienen precio no cambian: el viaje guarda el total (`trips.delivery_fee`) y su desglose (`fare_table_price`, `fare_adjustment`, `fare_zone_name` y `fare_rule_name`), congelados.

**La tabla nueva se enciende junto con la distancia por calle:** está calibrada con km por calle, y con la línea recta de hoy los precios saldrían mal. Primero se cargan la tabla y los ajustes que confirme el cliente, mirando la tabla de ejemplos, y en el mismo momento se enciende `porCalle` ([OPERACION](OPERACION.md), «Mapa de calles (OSRM)»).

### Reglas de precio (restaurantes → zonas)

Excepciones para trayectos que el mapa mide mal: por ejemplo, desde unos restaurantes hasta una zona Google traza la ruta por una calle que en el mapa aparece abierta y en Cali no existe, y el precio por km sale bajo. Corregir la ruta no está en nuestras manos (Google), así que se fija el precio.

- **Qué es:** «estos restaurantes → estas zonas: $N». Una regla puede tener uno o varios restaurantes y una o varias zonas; vale para cualquiera de los restaurantes con cualquiera de las zonas.
- **Manda:** el precio es el de la regla, sin tabla por km ni ajuste de zona. La tabla y el ajuste se guardan igual en el viaje, como referencia de lo que habría salido.
- **Qué zona cuenta:** cualquiera que contenga la entrega, aunque esté dentro de una más pequeña; si dos reglas del mismo restaurante cubren la entrega, gana la de la zona más pequeña. Cerca del borde (≤ 30 m, la central decide), la zona más cercana, como el ajuste. Fuera y lejos no hay servicio.
- **Sin choques:** un mismo restaurante con una misma zona va en una sola regla. El portal no guarda una regla que repita un par y dice en cuál está.
- **Solo el precio:** la cobertura, el horario de la zona y «solo unidades» siguen igual. Un restaurante nuevo, sin registrar, no tiene reglas.
- **Dónde se edita:** **Tarifas**, «Reglas por restaurante»: se marcan los restaurantes, las zonas y el precio, y cada regla se guarda con su botón. Se guardan en `fare_rules` (`packages/shared/src/db/fare-rules.ts`, `/api/fares/reglas`); no tocan `settings.fare_ranges` ni las zonas. Un restaurante o una zona que se borran dejan de contar en la regla.
- **Cuándo aplica:** desde la siguiente cotización.

### Dónde se ve el desglose

- **Viajes:** al abrir la tarjeta de un pedido sale la distancia (y si es por calle), lo de la tabla, el ajuste de la zona (con su nombre) y el total. Si mandó una regla, sale su nombre y lo que habría costado por km.
- **«Probar un punto» de Zonas:** con un restaurante elegido, también la regla si manda.
- **Consulta de cobertura:** si la central dice «Sí, se hace» con el precio que calculó el bot, el viaje guarda el desglose; si pone otro precio, queda sin desglose.

## Distancia por calle

Con qué km se cobra el domicilio (`deliveryDistance` y `quoteByDistance` en `packages/shared/src/db/quote.ts`; el cliente de OSRM en `packages/shared/src/domain/road-distance.ts`, con sus pruebas).

**Por qué:** la línea recta × 1,3 se queda corta. Comparada con rutas reales en 1.286 trayectos (cada restaurante de staging hacia el centro de cada zona de servicio), la calle mide en el caso típico 1,55 veces la línea recta, de 1,27 a 2,14 según la ruta; en 694 trayectos (54 %) el cálculo viejo se quedaba corto por más de 0,5 km, y en el peor caso por 3,6 km. Como el error cambia de una ruta a otra, ninguna tabla lo compensa.

**Cómo funciona:**

- Con el interruptor `settings.routing_config.porCalle` **encendido**, el bot mide los km desde la recogida hasta la entrega con **Google Routes API** y, si Google no responde, con un **OSRM propio** (en el mismo servidor, con el mapa de OpenStreetMap de Cali, perfil de carro). Esos km, con un decimal, buscan el precio en la tabla de Tarifas (más el ajuste de la zona), igual que antes.
- **Modelo híbrido.** Las cotizaciones en vivo van a Google porque OSM tiene giros prohibidos que no existen en la calle y el perfil de carro prefiere vías rápidas: Salsa y Ají → Reserva Campestre da 7,2 km en Google Maps y 8,7 km en OSRM (+21 %). Lo masivo se queda en OSRM, que cuesta $0: los minutos del engine (`apps/engine/calles.py`).
- **Google Routes** (`packages/shared/src/domain/google-routes.ts`): `POST routes.googleapis.com/directions/v2:computeRoutes`, `DRIVE`, `TRAFFIC_UNAWARE`, `computeAlternativeRoutes`, solo `routes.distanceMeters`, tiempo límite de 1,5 s. Se toma la ruta **más corta** de las alternativas, con un decimal. Es el nivel Compute Routes Essentials (10.000 gratis al mes, luego US$ 5 por 1.000). **No** usar `TWO_WHEELER` ni `TRAFFIC_AWARE_OPTIMAL`: son de otro nivel y cuestan de 3 a 10 veces más. Las distancias **no se guardan** aparte: los Términos de Google prohíben cachearlas. Sí se guardan `trips.route_km` del viaje confirmado, y la cotización del borrador (`cotizacion`) se reutiliza mientras no cambie la recogida ni la dirección de entrega.
- **Apagado** (por defecto), todo funciona exactamente como antes: línea recta × 1,3, sin consultar OSRM. Se enciende **al mismo tiempo** que se carga la tabla de precios hecha para km por calle: con la tabla de hoy todos los precios subirían de golpe. Cómo encenderlo: [OPERACION](OPERACION.md), «Mapa de calles (OSRM)».
- **Cascada de respaldo:** Google → OSRM → línea recta × 1,3. Sin `GOOGLE_MAPS_API_KEY`, o si Google falla (4xx, 5xx, 429), tarda más de 1,5 s o responde sin ruta de carro, se mide con OSRM. Si OSRM no responde en 800 ms, o falla: línea recta × 1,3. El pedido no se frena, el restaurante no ve ningún error y la caída queda en el registro (`[calles] …`). Tras una caída de Google u OSRM no se le pregunta durante 30 s, para que las cotizaciones no esperen.
- **Si OSRM responde pero no hay ruta** (un punto a más de 500 m de toda calle del mapa, o fuera del área cargada): esa entrega **no se cotiza**, no se reemplaza por línea recta. El bot le pregunta a la central, que confirma la dirección y el valor. Lo mismo si el punto queda fuera de las zonas de servicio.
- **Se guardan con el viaje** los km con que se cotizó (`trips.route_km`) y de dónde salieron (`trips.route_source`: `google`, `calle` —OSRM— o `linea_recta`), congelados como el precio. Las distancias no se guardan aparte: medir con el OSRM local tarda pocos milisegundos.
- **El portal muestra esos mismos km**, solo el número («7,2 km»), en la tarjeta del viaje y en la consulta de cobertura («Sí, se hace») junto al precio; de dónde salieron se ve en `route_source`. Los viajes anteriores, sin `route_km`, se siguen mostrando en línea recta × 1,3.
- **El engine** mide los minutos de viaje con la misma fuente ([ALGORITMO](ALGORITMO.md), «Cómo calcula los tiempos»): precio y asignación miden igual.
- **Siguen en línea recta:** los 30 m de «cerca de una zona» (abajo), el radio del engine y el ETA que se le da al restaurante.

**Cuánto cambia** en un servidor, con sus restaurantes y zonas: `compare-distances.sh` ([OPERACION](OPERACION.md), «Mapa de calles (OSRM)»).

## Zonas de servicio

La central marca en el mapa **solo las zonas donde sí hay domicilio**. Lo que queda por fuera no tiene servicio. Reemplaza a las zonas sin cobertura y a las de precio mínimo, que se quitaron del todo (pantallas, rutas y tablas): marcar lo que no se cubre era al revés de como piensa la central, y el precio mínimo no le funcionó.

**Las reglas** (`packages/shared/src/domain/service-zones.ts`, con sus pruebas):

- Una zona es un **nombre, un área del mapa y un ajuste de precio** (0 por defecto, ver «Precio del domicilio»). No tiene tipo.
- Cuenta **dónde se entrega**, no dónde está el restaurante, y las zonas son **las mismas para todos los restaurantes**.
- **Pueden cruzarse:** la entrega está cubierta si cae en cualquiera.
- Para una entrega hay cuatro casos (`serviceVerdictAt`):

| Caso | Dónde cae la entrega | Qué hace el bot |
|---|---|---|
| **Dentro** | En una zona (o en varias) | El pedido sigue normal |
| **Cerca** | Fuera de toda zona, a **30 m o menos** del borde de una (`NEAR_ZONE_M`) | No decide solo: pasa el pedido a la central, que dice si se hace |
| **Fuera** | Fuera y a más de 100 m de toda zona | Le dice al restaurante que no hay servicio en esa dirección y no crea el pedido |
| **Sin zonas** | No hay ninguna zona marcada | Funciona como antes, sin restringir nada |

- Las zonas son un **área del mapa**, no el nombre del barrio que devuelve Google. Por eso sale igual con **pin** o con **dirección escrita**.
- **Cambian el precio solo con su ajuste:** el domicilio es la tabla por km más el ajuste de la zona de la entrega.
- Lo que hace el bot en cada caso, con los mensajes: «Zonas de servicio en el bot», abajo.

**Dónde se guardan:** tabla `service_zones` (nombre, contorno en `ring`, ajuste de precio en `fare_adjustment` y, si salió de un barrio, su código en `barrio_code`). Cada creación, cambio y borrado deja una copia en `service_zone_versions` (con quién lo hizo): una zona borrada o cambiada sin querer se recupera de ahí.

### Las zonas de la central no se pierden

Desde que la central empieza a marcarlas, las zonas son datos suyos:

- **Ninguna migración ni despliegue puede borrarlas ni cambiarlas.** `packages/shared/src/db/service-zones-guard.test.ts` falla si una migración posterior a la 0018 hace `DROP`, `TRUNCATE`, `DELETE`, `UPDATE`, renombra o cambia columnas de `service_zones` o `service_zone_versions` (agregar una columna sí se puede), o si algún código fuera de `db/service-zones.ts` (el seed, los scripts) las escribe.
- **Copia:** en el mapa, **Descargar copia** baja todas las zonas en un archivo GeoJSON, con su ajuste de precio (`fareAdjustment`), que `zonas:importar` también carga.
- **Pasarlas a producción** (o recuperar una copia): con ese archivo, `npm run zonas:importar -- zonas-de-servicio-AAAA-MM-DD.geojson` (con `DATABASE_URL` de la base de destino). Solo agrega: nunca borra ni cambia una zona, y salta las que ya están con el mismo nombre y el mismo borde, así que se puede correr dos veces.

### El mapa de zonas

En el portal: menú **Zonas** (`/zonas`, que abre `apps/portal/public/zonas/mapa.html` a pantalla completa, con el mismo login). Sirve en el computador y en el celular: el menú sale también en la barra de abajo del celular.

- **Crear:** **Nueva zona**, y después:
  - **Desde un barrio:** buscarlo por nombre (o tocarlo en el mapa). La zona sale con el borde del barrio y su nombre, que se puede cambiar.
  - **Dibujar a mano:** tocar cada esquina en el mapa; **Terminar borde** deja de agregar esquinas al tocar el mapa. Para lo que no es un barrio: Cañasgordas, Jamundí, una parte de un barrio.
- **Nombre, ajuste de precio y Guardar.** El ajuste se escribe en pesos (con un menos adelante para bajar). Se puede guardar desde el panel o desde el botón **Guardar** sobre el mapa. La lista muestra el ajuste de las zonas que tienen uno.
- **Editar el borde** (también mientras se dibuja):
  - **Mover** una esquina: arrastrarla.
  - **Meter una esquina en cualquier tramo del borde**, no solo al final: tocar el punto pequeño que hay entre dos esquinas (o arrastrarlo), o **clic derecho en el mapa → Agregar punto aquí** (en el celular, mantener presionado): la esquina va al tramo del borde más cercano a ese punto. Así, si a un lado le faltó una esquina, se mete ahí sin que salga un triángulo.
  - **Quitar** una esquina: tocarla y **Quitar esquina**; con el mouse, también clic derecho sobre ella, o la tecla Suprimir.
  - **Deshacer** (o Ctrl+Z): vuelve un paso atrás.
  - Una zona tiene de 3 a 500 esquinas.
- **Editar, renombrar o borrar una zona guardada:** tocarla, en el mapa o en la lista. **Borrar zona** pide confirmación. Cancelar con cambios sin guardar pide un segundo toque.
- **Zoom:** se acerca hasta el nivel 21 (la escala marca unos 5 m: se ve la cuadra y, donde OpenStreetMap las tiene, las casas; de 19 en adelante se amplía la imagen) y se aleja hasta el 9. Se mueve sin límite, para marcar zonas en las afueras.
- **Probar:** una dirección escrita como la mandaría el restaurante (el portal le pide la ubicación al bot, `POST /api/internal/geocode`, con el mismo Google) o **Probar un punto** con un clic. Responde **Hay servicio**, **Cerca del borde: decide la central** (con la distancia), **Sin servicio** (con la zona más cercana) o **Todavía no hay zonas** (`POST /api/zonas/probar`). Como la llave de Google solo funciona desde el servidor, en local la dirección cae en el punto simulado (`GEOCODE_SIMULADO=true`).
- **Probar desde un restaurante:** se elige un restaurante (con ubicación) arriba de «Probar una dirección», y la prueba trae además la **cotización real**, la misma de `quoteByDistance`: km, precio de la tabla, ajuste de la zona y total. Si el punto queda **fuera** de las zonas, o fuera del mapa de calles, dice que el bot no lo toma y no da precio; **cerca del borde**, da el precio y avisa que el bot se lo pregunta a la central. No crea pedidos ni manda mensajes. Escribir una dirección gasta una consulta de geocodificación; tocar el mapa no.
- Cada cambio se guarda al momento; la lista se vuelve a leer cada 20 s y al volver a la pestaña.
- Los barrios **no dan ni quitan servicio** por sí solos: solo sirven para crear zonas.

### Los barrios

`apps/portal/public/zonas/barrios.json`: **363 barrios y sectores urbanos** de Cali, cada uno con su código, nombre, de dónde salió (`fuente`) y un solo contorno (el de su parte más grande, sin huecos), simplificado a unos 2 m para que se pueda editar. Se buscan por nombre y por otros nombres (`alias`).

| Fuente | Cuántos | Código | Qué son |
|---|---|---|---|
| IDESC, capa `dapm:pdt_dpa_barrios_sectores` | 342 | el de la DIVIPOLA (`0101`…) | Los barrios y sectores del perímetro urbano (Acuerdo 0636 de 2026) |
| IDESC, capa `dapm:pdt_dpa_sectores_suelo_exp_urb` | 20 | `EXP-` y el código del sector | El suelo de expansión urbana del sur, entre Cali y Jamundí: ya es ciudad, pero no está en la DIVIPOLA |
| OpenStreetMap | 1 | `OSM-` y el número de la relación | Barrios que la central usa y no tienen borde propio en la IDESC |

**Los que se agregaron** (noviembre de 2026; la central no encontraba Cachipay, Bochalema ni Pacífico):

- **Del suelo de expansión (IDESC), con su borde oficial:** Bochalema, Cachipay, Las Vegas de Comfandi (se busca también como «Las Vegas»), Las Vegas del Lili, Ciudad Meléndez 1 y 2, El Guayabal 1 y 2, El Verdal - Gonchelandia, Andalucía, Lituania - Dalandia, Piedrachiquita, El Capricho 1 y 2, El Marañón, Marañón Bajo, Zonamérica, y tres sectores que la IDESC nombra por su plan parcial: Plan parcial 1, Planes parciales 4 y 5, y Planes parciales 6, 8 y 10.
- **De OpenStreetMap:** Ciudad Pacífica (relación 9400002), que la central llama **Pacífico** y se busca así. Queda dentro del sector Piedrachiquita.

**Cómo se buscaron los que faltaban:** se cruzaron los barrios de OpenStreetMap del área de Cali con las capas de la IDESC, por ubicación y no por nombre (los nombres cambian: «Petecuy I» y «Petecuy Primera Etapa» son el mismo). Dentro del perímetro urbano oficial (`pot_2014:bcs_lim_perimetro_urbano`) los 342 barrios lo cubren todo, salvo unos pocos retazos de 100 m. Lo que faltaba era el suelo de expansión del sur. Se dejaron por fuera:

- Los que quedan fuera del perímetro urbano y del suelo de expansión, es decir, rurales, como pide la central: Montebello, Campo Alegre, Pance y las parcelaciones del oeste (Cantaclaro, La Trinidad…). Otros que en OpenStreetMap caen un poco fuera del borde oficial ya estaban en la IDESC con su nombre: Tejares - Cristales, Patio Bonito, Alto Normandía.
- Romero: en OpenStreetMap es un solo conjunto de apartamentos (Cra. 103 # 53-26), no un barrio; queda dentro de El Guayabal 2.
- Los de Jamundí, Yumbo y Candelaria (Alfaguara, Parques de Castilla, Acopi, Juanchito…): son otros municipios. Allá las zonas se dibujan a mano.

No se dibujó ningún borde a mano: todos salen de una de las tres fuentes.

**Para actualizarlos:**

```bash
python3 tools/barrios-cali/descargar.py apps/portal/public/zonas/barrios.json
```

Solo usa la librería estándar de Python. Las capas de la IDESC vienen en MAGNA-SIRGAS origen Cali; no hace falta convertir el shapefile: el servicio WFS del GeoServer de la IDESC las entrega en latitud y longitud (`srsName=EPSG:4326`). Los de OpenStreetMap se arman con la relación completa de su API. Para agregar otro de OpenStreetMap, se pone en `OSM_BARRIOS`, en el mismo script. Las zonas ya guardadas no cambian al actualizar los barrios: son una copia del contorno.

### Zonas de servicio en el bot

En `order.ts`, con la entrega ubicada y antes de cotizar, cada entrega sin precio pasa por `coverageAt` (`apps/bot/src/bot/coverage.ts`, con sus pruebas). Las zonas se leen en cada mensaje: una zona nueva o cambiada aplica desde el siguiente.

| Caso | Al restaurante | El pedido |
|---|---|---|
| Dentro | Lo de siempre: el precio y el botón | Sigue normal |
| Cerca (≤ 30 m del borde) | «Déjame confirmar con la central si llegamos hasta …. Te aviso en un momento.» | Queda guardado y el chat pasa a la central (consulta de cobertura) |
| Fuera | «Qué pena, pero hasta … no manejamos domicilio» | Esa entrega no se pide; si no queda ninguna, no se crea el pedido |
| Sin zonas | Lo de siempre | Sigue normal |

- **La consulta de cobertura** usa el mismo panel que la consulta de dirección (`consultaAsesor` con `motivo: "cobertura"`, motivo «Consulta de cobertura: …» en el portal). La central ve la dirección, a cuántos metros de qué zona queda, los km de la cotización (por calle, si está encendido) y lo que vale (tabla por km más el ajuste de esa zona), y responde **Sí, se hace** (con ese precio o el que ponga) o **No se hace**. El bot retoma: el pedido con el botón de confirmar, o «no manejamos domicilio» y esa entrega se quita. Lo aplica `answerAdvisorQuery` en `apps/bot/src/bot/advisor.ts`.
- Con varias entregas, cada una por su lado: las de fuera se quitan con su aviso, las de cerca van juntas en una consulta y las de dentro esperan con su precio.
- **Sin coordenadas no hay revisión:** una dirección que el mapa no ubicó y la central validó a mano no tiene punto.
- Si cambia la dirección de una entrega, se vuelve a revisar. Si cambia la recogida, también: todo se vuelve a cotizar.

### Horario por zona

Cada zona puede tener su horario, **desde** y **hasta** (hora de Cali, igual todos los días; puede pasar la medianoche). Se pone en el mapa de zonas, al editar la zona; vacío, la zona sigue el horario general. Son dos capas: el restaurante pide dentro de su horario ([BOT.md](BOT.md), «Horario»), y dentro de ese, la entrega solo se toma si su zona está abierta.

- **Qué zona manda:** la de la **entrega**. Si el punto cae en varias zonas, la más pequeña que tenga horario (`closedZoneAt` en `apps/bot/src/bot/coverage.ts`).
- **Cerrada:** esa entrega no se toma y el bot le dice el horario: «Qué pena, a esta hora no puedo tomar ese domicilio. A Pance llegamos de 11:00 a 21:00.». No escala. Las demás entregas del pedido siguen.
- **Se revisa en cada mensaje**, también en lo que ya tenía precio: un precio dado a las 8:55 en una zona que cierra a las 9:00 ya no se confirma a las 9:05.
- **Lo ya creado sigue igual:** los pedidos confirmados no se tocan cuando la zona cierra.
- «Probar» del mapa muestra el horario que manda en ese punto y si a esta hora se toma.

Las horas se guardan en `service_zones.opens_at` / `closes_at` (con su versión en `service_zone_versions`) y la regla está en `packages/shared/src/domain/service-hours.ts` (`zoneOpen`, `validateZoneHours`, `zoneClosedText`).

### Torre y apartamento por el punto

Una dirección como «Cra 98B # 42-40» no dice que es un conjunto, así que el mensaje no basta para saber si hay que pedir la torre y el apartamento. Con la entrega ubicada, el bot también los pide si:

- **La zona es «solo unidades»:** una casilla al editar la zona en el mapa, para barrios de puros conjuntos. La lista la marca con 🏢.
- **Google lo dice al ubicarla:** el resultado es una unidad dentro de un predio (`subpremise`), o su dirección o el nombre del predio nombran un conjunto, unidad o edificio (`namesAUnit` en `apps/bot/src/services/google/geocode.ts`). Se lee de la misma respuesta, sin otra llamada. `premise` solo no cuenta: Google también se lo pone a una casa, y en la prueba del 28/11 con un conjunto real de Villa Fátima no trajo ninguna señal, así que esto cubre pocos casos.
- **A ese punto ya se llevaron pedidos a una unidad:** algún viaje a 30 m o menos que trajo torre o apto, nombró el conjunto o que la moto entregó en portería (`knownUnitNear` en `apps/bot/src/db/queries/trips.ts`). Aprende solo: el primer pedido a un conjunto nuevo puede pasar, el siguiente ya no.

Siempre que pide la torre y el apartamento, el bot explica por qué y da una salida con el botón **«No aplica»**: «🏢 Esa dirección parece de un conjunto o edificio. Si lo es, necesito la torre y el apartamento (o el número de casa) para pedir la moto. Si no es un conjunto, toca *No aplica* y sigo con el pedido.» (si el mensaje nombra el conjunto: «Para un conjunto o edificio necesito…»). Si toca «No aplica» o dice «es una casa», «es una casa 5 min», «no es unidad», «no aplica» (`saysNotAUnit`), no los vuelve a pedir para esa dirección; «casa 13» o «: casa 13» se toman como la puerta; si cambia la dirección, se vuelve a revisar. La regla está en `missingFields` (`packages/shared/src/domain/extraction.ts`).

### Las herramientas del mapa anterior

`tools/mapa-zonas/` tiene la primera versión del mapa (`index.html`, con su propio fondo de calles de OpenStreetMap en `cali.json`, y los scripts `descargar.sh` y `empaquetar.py` que lo regeneran). El portal ya no la usa.
