"""Score multi-factor de asignación (ver especificaciones.md de algoritmoDeli, secciones 3 y 4).

S = F_tiempo·W1 + F_ruta·W2 + F_equidad·W3, cada factor en escala 0–100.

Todo es puro: nada lee el reloj ni guarda estado entre llamadas. La entrada y la salida del
contrato (docs/ALGORITMO.md) están en evaluar_peticion.
"""

import math

import calles

ENGINE_VERSION = "2026.12.11"

RADIO_TIERRA_KM = 6371.0

# Constantes que se pueden sobrescribir en el campo "config" de cada petición.
DEFAULTS = {
    "FACTOR_RUTA": 1.3,           # la ruta por calles es ~30% más larga que la línea recta (respaldo de OSRM)
    "VELOCIDAD_KMH": 25.0,        # velocidad promedio de una moto en ciudad

    # F_tiempo
    "ALFA_TARDE": 1.0,            # peso de que la comida espere a la moto (el cliente confirmó que es lo peor)
    "ALFA_TEMPRANO": 0.5,         # peso de que la moto espere a la comida
    "TAU_MIN": 10.0,

    # Asignación diferida: el pedido se asigna cuando la moto más rápida tiene que salir para llegar
    # con un margen antes de que la comida esté lista (mejor que espere la moto y no la comida). El
    # margen crece con el viaje hasta el restaurante: en uno largo, un trancón o tardar en arrancar
    # pesa más. "corto" hasta VIAJE_CORTO_MIN de viaje, "medio" hasta VIAJE_MEDIO_MIN, "largo" de ahí
    # en adelante; nunca más de 5 min. Se subió 1 min a cada tramo el 14/12: 29 de 129 pedidos del 13/12
    # se recogieron más de 5 min después de lo prometido y en 17 la moto llegó tarde; el domiciliario no
    # sale al instante de recibir el aviso.
    "MARGEN_DESPACHO_MIN": {"corto": 3.0, "medio": 4.0, "largo": 5.0},
    "VIAJE_CORTO_MIN": 5.0,
    "VIAJE_MEDIO_MIN": 10.0,
    # Lo que se queda la moto en cada parada (parquear, recoger o entregar, cobrar): cuenta en la hora
    # de llegada a las paradas que siguen, no en el desvío, que es solo lo que se mueve. Con 0 los
    # 25 km/h ya lo absorben en un pedido solo; con varios la suma de paradas sí se nota. En 1 min
    # (14/12, por lo prometido contra lo real del 13/12): una moto con 2 pedidos llega más tarde en la
    # cuenta y, con una libre a poca diferencia, a veces gana la libre.
    "T_PARADA_MIN": 1.0,
    # Lo más que un pedido ya recogido puede ir en la maleta: un pedido nuevo no puede hacer que se
    # entregue después de recogido + esto (si ya iba pasado, al menos no lo empeora). Nulo: sin tope.
    # Apagado: en la simulación de 350 pedidos con 16 motos, 35 min dejaba más pedidos tarde contra
    # lo prometido (22 % contra 15 %) sin acortar la maleta; con 30 motos no cambiaba nada.
    "MALETA_MAX_MIN": None,

    # F_ruta
    "D50_MIN": 4.0,               # desvío con el que una moto ocupada queda igual que una libre
    "R_MAX_MIN": 10.0,            # retraso máximo permitido al pedido que la moto ya lleva
    # Si ese pedido ya va en la maleta, el límite es menor: devolverse por otra recogida con comida
    # encima se acepta si le cuesta poco al cliente que espera (a 200 m de entregar, no; recién
    # salido del restaurante, sí). Al domiciliario se le dice como sugerencia, con el porqué.
    # Cuenta también lo que la ruta lo pone a recoger antes del pedido nuevo y a entregar después:
    # va en la maleta durante la vuelta aunque al evaluar todavía no lo haya recogido (caso 33).
    "R_MAX_A_BORDO_MIN": 4.0,
    # El límite de 4 min se puede pasar (hasta R_MAX_MIN) si el cambio vale la pena: la ruta termina
    # antes y el cliente nuevo recibe al menos CANJE_A_BORDO minutos antes por cada minuto de más que
    # espera el de la maleta. Un caso real del 20/12: la ruta entregaba primero un pedido a 3 km y
    # volvía por otro listo a 1 km para un cliente a 0,6 km de ese restaurante; entregar el cercano de
    # paso le costaba 7 min al primero y le ahorraba 14 al segundo (caso 34). Sin canje con demanda
    # muy alta: ahí el pedido espera en el restaurante, no en una maleta.
    "CANJE_A_BORDO": 2.0,
    # El canje no se acumula: solo si nada de lo que va en la maleta pasa de esto desde que se recogió
    # hasta que se entrega. Cada pedido nuevo comparaba contra la ruta de ese momento y N-73 (20/12)
    # quedó 41 min en la maleta con dos canjes seguidos.
    "CANJE_MALETA_MAX_MIN": 20.0,
    # Con el pedido nuevo, probar todos los órdenes de la ruta (no solo meterlo en un hueco) si son
    # hasta tantos. El 20/12 la inserción dejó rutas como «recoge, entrega, recoge el nuevo, lo
    # entrega, recoge otro» con 16,5 km donde había una de 10,5. No aplica si el domiciliario ordenó
    # su ruta a mano (`orden_fijo`) ni con regresos o esperas en la ruta.
    "REORDENAR_MAX_OPCIONES": 2520,
    # Cómo se escoge entre las rutas posibles de una moto (`costo_ruta`): la suma de las horas de entrega
    # de los clientes + PESO_FIN_RUTA × la hora en que la moto queda libre. Antes se escogía solo la que
    # termina antes. Con un número muy grande vuelve a ese criterio.
    "PESO_FIN_RUTA": 3.0,
    # Desvío máximo de una moto ocupada cuando hay otra libre o con menos desvío que esto: en demanda
    # baja la equidad pesa 60 % y podía dar una vuelta de 10 min teniendo una moto sin desvío al lado.
    # Si todas las elegibles se desvían más, se queda la mejor de ellas.
    "DESVIO_MAX_MIN": 7.0,
    # La comida no espera por repartir parejo: no se elige una moto que llegue tarde al restaurante
    # más de esto por encima de la que llegaría primero (en demanda baja la equidad pesa 60 % y una
    # moto con menos entregas ganaba aunque la comida la esperara 10 min con otra libre al lado).
    "ESPERA_COMIDA_MAX_MIN": 5.0,
    "F_RUTA_LIBRE": 50.0,
    # Tope de pedidos por moto (#162), igual con demanda alta o baja. Lo que manda son los tiempos: una
    # moto recibe otro solo si se cumplen todas las reglas de retraso, desvío y espera de la comida.
    "MAX_PEDIDOS": {"pico": 3, "normal": 3, "valle": 3},

    # F_equidad
    "S_EQUIDAD": 2.0,             # escala de F_carga, en entregas
    "T_MAX_ESPERA_MIN": 30.0,

    # Regresos al restaurante (pendientes: el datáfono, la plata). Ventaja, en puntos de Score, de la
    # moto que recoge el pedido nuevo en el restaurante donde tiene un pendiente: devuelve o paga en la
    # misma vuelta. Equivale a llegar ~1 min más tarde en pico y ~3 min en valle (docs/ALGORITMO.md).
    "VENTAJA_MISMO_RESTAURANTE": 8.0,
    "MISMO_LUGAR_KM": 0.05,       # sin id de restaurante, dos paradas a menos de esto son el mismo lugar

    # Administradores de la agencia que también domicilian (#120): ventaja pequeña, en puntos de Score,
    # para preferirlos en condiciones parecidas. Entre motos libres, llegar hasta el margen de despacho
    # antes que otra no da puntos (las dos llegan a tiempo), así que ahí desempata; pasado ese margen,
    # cada minuto de más pesa ~6,6 puntos en pico y ~2,8 en valle, y la moto mejor ubicada gana. Con dos
    # administradores, los dos la tienen y se turnan por la equidad (docs/ALGORITMO.md, «Administradores»).
    "VENTAJA_ADMIN": 3.5,

    "PESOS": {"pico": (0.70, 0.20, 0.10), "normal": (0.50, 0.15, 0.35), "valle": (0.30, 0.10, 0.60)},
    "BETA": {"pico": 0.2, "normal": 0.35, "valle": 0.5},

    # Reglas por nivel de demanda (docs/ALGORITMO.md, «Asignación por nivel»), como asigna la central a
    # mano. Con una moto libre que llega a tiempo, una ocupada solo se lleva el pedido si le queda de
    # camino: se desvía hasta `desvio` min y no retrasa lo que ya lleva más de `retraso`. En muy alta,
    # una ocupada que no lo tiene de camino solo entra si termina lo que lleva en `por_terminar` min: el
    # pedido espera en el restaurante (con el tiempo ya dicho) y no en una maleta, y a la moto que se
    # libera le caen los que tiene cerca, en lote. Sin `nivel` en la petición no aplica nada de esto.
    "REGLAS_NIVEL": {
        "baja": {"max_pedidos": 3, "desvio": 2.0, "retraso": 3.0},
        "normal": {"max_pedidos": 3, "desvio": 2.0, "retraso": 5.0},
        "alta": {"max_pedidos": 3, "desvio": 4.0, "retraso": 8.0},
        "muy_alta": {"max_pedidos": 3, "desvio": 4.0, "retraso": 10.0, "por_terminar": 5.0},
    },
    # Una libre «llega a tiempo» si la comida no la espera más que esto.
    "LIBRE_TARDE_MAX_MIN": 5.0,

    # Reglas que pidió el cliente (21/12; docs/ALGORITMO.md, «Reglas del cliente»).
    # Pedido cercano directo: si el cliente está a CERCANO_KM o menos (línea recta) del restaurante, el
    # pedido se entrega apenas se recoge: no va en la maleta más de CERCANO_EXTRA_MIN por encima del viaje
    # directo. Lo ya recogido cuenta como cercano si la moto ya está a CERCANO_KM de ese cliente. Entre las
    # rutas de una moto se prefieren las que lo cumplen; si ninguna, se escoge como antes (nadie se queda
    # sin moto por esto). Nulo: apagado.
    "CERCANO_KM": 1.5,
    "CERCANO_EXTRA_MIN": 2.0,
    # Para entregar directo un cercano, la ruta puede llegar a otra recogida hasta tantos minutos después de
    # lo prometido a ese restaurante (#161), no más. Sin tope, en 359 decisiones repetidas se pasaba 31 veces,
    # 5,1 min en la mediana y hasta 10,2.
    "CERCANO_PROMESA_MAX_MIN": 2.0,
    # Y no atrasa más de tantos minutos la recogida del pedido nuevo: una moto que está en ese restaurante no
    # se va a terminar lo otro y vuelve 15 o 35 min después (L-82, A-65 en la repetición de 359 decisiones).
    "CERCANO_RECOGIDA_MAX_MIN": 5.0,
    # La moto que ya está en el restaurante se lleva el pedido: si una elegible está a EN_RESTAURANTE_KM o
    # menos, lo recoge en su próxima parada y la comida está lista o lo estará en EN_RESTAURANTE_LISTO_MIN,
    # compiten solo las que están ahí: la equidad no se lo da a otra que viene en camino. Nulo: apagado.
    "EN_RESTAURANTE_KM": 0.15,
    "EN_RESTAURANTE_LISTO_MIN": 5.0,
}

# Si el cliente no contesta, se le espera esto y luego el pedido vuelve al restaurante. Lo usa
# quien arma las paradas "W", no el score.
ESPERA_CLIENTE_MIN = 10.0

NOMBRES_FACTOR = {"tiempo": "tiempo de llegada al restaurante", "ruta": "optimización de ruta",
                  "equidad": "equidad del turno", "pendiente": "un pendiente en el mismo restaurante",
                  "admin": "prioridad admin"}

# La demanda decide cuándo se vuelve al restaurante. Mientras el sistema no la mida (#59), sale del
# modo: pico = alta, valle = baja.
DEMANDA_DEL_MODO = {"pico": "alta", "normal": "baja", "valle": "baja"}
NIVELES = ("baja", "normal", "alta", "muy_alta")
MOTIVOS = ("datafono", "plata")


def configurar(config=None):
    """DEFAULTS con lo que traiga "config". En las constantes por modo se puede cambiar un solo modo."""
    c = dict(DEFAULTS)
    for clave, valor in (config or {}).items():
        if clave not in DEFAULTS:
            raise ValueError(f"Constante desconocida en config: {clave}")
        c[clave] = {**DEFAULTS[clave], **valor} if isinstance(DEFAULTS[clave], dict) else valor
    return c


def haversine_km(a, b):
    phi1, phi2 = math.radians(a[0]), math.radians(b[0])
    dphi = math.radians(b[0] - a[0])
    dlam = math.radians(b[1] - a[1])
    h = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2) ** 2
    return 2 * RADIO_TIERRA_KM * math.asin(math.sqrt(h))


def tiempo_haversine(c=DEFAULTS):
    """Función (a, b) -> minutos estimados de viaje en moto entre dos puntos (lat, lon)."""
    return lambda a, b: haversine_km(a, b) * c["FACTOR_RUTA"] / c["VELOCIDAD_KMH"] * 60


def pesos(modo, multipedido, c=DEFAULTS):
    w1, w2, w3 = c["PESOS"][modo]
    if multipedido:
        return w1, w2, w3
    return w1 / (w1 + w3), 0.0, w3 / (w1 + w3)


def margen_despacho(t_a, c=DEFAULTS):
    """Con cuánto margen debe llegar antes que la comida una moto que tarda t_a minutos en llegar."""
    m = c["MARGEN_DESPACHO_MIN"]
    if t_a <= c["VIAJE_CORTO_MIN"]:
        return m["corto"]
    return m["medio"] if t_a <= c["VIAJE_MEDIO_MIN"] else m["largo"]


def f_tiempo(t_a, t_listo, c=DEFAULTS):
    """Llegar antes de que la comida esté lista, hasta el margen de su viaje, no se penaliza: es el objetivo."""
    g = t_a - t_listo
    penalizacion = c["ALFA_TARDE"] * max(0, g) + c["ALFA_TEMPRANO"] * max(0, -g - margen_despacho(t_a, c))
    return 100 * math.exp(-penalizacion / c["TAU_MIN"]), g


def f_equidad(entregas, cuota, minutos_sin_pedido, modo, c=DEFAULTS):
    """La cuota justa la lleva el bot (especificaciones.md, 4.A): en cada entrega del turno, cada
    moto activa suma 1/N."""
    icd = cuota - entregas
    f_carga = 50 + 50 * math.tanh(icd / c["S_EQUIDAD"])
    f_espera = 100 * min(1.0, minutos_sin_pedido / c["T_MAX_ESPERA_MIN"])
    beta = c["BETA"][modo]
    return (1 - beta) * f_carga + beta * f_espera, f_carga, f_espera


def recorrer(pos, paradas, tiempo, t_parada=0.0):
    """Recorre las paradas en orden. Devuelve la hora de llegada a cada una y los minutos en movimiento.

    Tipos de parada: "R" recoger, "C" entregar, "W" esperar a un cliente que no contesta,
    "V" devolver al restaurante un pedido no entregado, "B" regreso al restaurante por un pendiente
    (devolver el datáfono, pagar la comida): no ocupa lugar en la moto, pero su tiempo cuenta en la
    ruta. Si la parada tiene t_listo (recoger o esperar al cliente), la moto no sigue antes de ese minuto.
    En cada parada, salvo la espera al cliente (que ya tiene su hora), se queda t_parada minutos; si
    llegó antes de que la comida esté lista, eso pasa mientras espera.
    """
    reloj = viaje = 0.0
    anterior = pos
    llegadas = []
    for parada in paradas:
        tramo = tiempo(anterior, tuple(parada["punto"]))
        reloj += tramo
        viaje += tramo
        llegadas.append(reloj)
        quieta = 0.0 if parada["tipo"] == "W" else t_parada
        reloj = max(reloj + quieta, parada.get("t_listo", 0.0))
        anterior = tuple(parada["punto"])
    return llegadas, viaje


def describir(paradas):
    nombres = {"R": "Recoge", "C": "Entrega", "W": "Espera al cliente de", "V": "Devuelve al restaurante"}
    regreso = {"datafono": "Devuelve el datáfono", "plata": "Paga"}

    def una(p):
        if p["tipo"] == "B":
            return f"{regreso.get(p.get('motivo'), 'Regresa')} (pendiente {p['pedido']})"
        texto = f"{nombres[p['tipo']]} {'nuevo' if p['pedido'] is None else '#' + str(p['pedido'])}"
        return f"{texto} (reservado)" if p.get("reservado") else texto
    return " → ".join(una(p) for p in paradas)


def reales(paradas):
    """Las paradas que la moto tiene de verdad, sin las de pedidos que solo se le reservaron."""
    return [p for p in paradas if not p.get("reservado")]


def mismo_lugar(a, b, c=DEFAULTS):
    """Dos paradas en el mismo restaurante: por su id si las dos lo traen, si no por la distancia."""
    if a.get("restaurante_id") is not None and b.get("restaurante_id") is not None:
        return a["restaurante_id"] == b["restaurante_id"]
    return haversine_km(tuple(a["punto"]), tuple(b["punto"])) <= c["MISMO_LUGAR_KM"]


def junto_a_recogida(secuencia, k, c=DEFAULTS):
    """El regreso k va pegado a una recogida en ese mismo restaurante: es la misma vuelta."""
    b = secuencia[k]
    for paso in (-1, 1):
        i = k + paso
        while 0 <= i < len(secuencia) and mismo_lugar(secuencia[i], b, c):
            if secuencia[i]["tipo"] == "R":
                return True
            i += paso
    return False


def regresos_con_comida(secuencia, c=DEFAULTS):
    """Cuántos regresos se harían con comida de otro cliente encima. Nunca se vuelve como un desvío con
    un pedido a bordo, salvo que el regreso sea al mismo restaurante donde va a recoger."""
    recoge = {p["pedido"] for p in secuencia if p["tipo"] == "R"}
    a_bordo = {p["pedido"] for p in secuencia if p["tipo"] == "C"} - recoge  # ya recogidos
    malos = 0
    for k, p in enumerate(secuencia):
        if p["tipo"] == "R":
            a_bordo.add(p["pedido"])
        elif p["tipo"] == "C":
            a_bordo.discard(p["pedido"])
        elif p["tipo"] == "B" and a_bordo and not junto_a_recogida(secuencia, k, c):
            malos += 1
    return malos


def regreso_urgente(p, demanda):
    """Con demanda baja, el datáfono se devuelve apenas entregue lo que lleva: antes de recoger en otro
    restaurante. Con demanda alta se puede aplazar, y la plata nunca apura."""
    return p["tipo"] == "B" and p.get("motivo") == "datafono" and demanda == "baja"


def contar_ordenes(paradas):
    """Cuántos órdenes posibles hay: cada recogida antes de su entrega (n! / 2^pares)."""
    pares = sum(1 for p in paradas if p["tipo"] == "R")
    return math.factorial(len(paradas)) // (2 ** pares)


def ordenes_posibles(paradas):
    """Todos los órdenes en que cada pedido se recoge antes de entregarse. Lo ya recogido (solo su
    entrega) va donde sea. Las dos paradas del pedido nuevo traen pedido=None."""
    def clave(p):
        return "nuevo" if p["pedido"] is None else p["pedido"]

    recoger = {clave(p) for p in paradas if p["tipo"] == "R"}

    def armar(hecho, quedan, recogidos):
        if not quedan:
            yield list(hecho)
            return
        for k, p in enumerate(quedan):
            if p["tipo"] == "C" and clave(p) in recoger and clave(p) not in recogidos:
                continue
            hecho.append(p)
            yield from armar(hecho, quedan[:k] + quedan[k + 1:], recogidos | ({clave(p)} if p["tipo"] == "R" else set()))
            hecho.pop()

    yield from armar([], list(paradas), frozenset())


def max_en_maleta(secuencia, llegadas, en_maleta):
    """Lo más que algo de `en_maleta` va en la maleta en esa secuencia: de recogido (o de cuando la
    ruta lo recoge) a entregado. Lo ya recogido trae `recogido` (minutos, negativo); sin el dato, 0."""
    recoge = {p["pedido"]: t for p, t in zip(secuencia, llegadas) if p["tipo"] == "R"}
    peor = 0.0
    for p, t in zip(secuencia, llegadas):
        if p["tipo"] != "C" or p["pedido"] not in en_maleta:
            continue
        desde = recoge.get(p["pedido"], p.get("recogido"))
        if desde is not None:
            peor = max(peor, t - desde)
    return peor


def costo_ruta(secuencia, llegadas, c=DEFAULTS):
    """Qué tan buena es una ruta (menos es mejor): la suma de las horas en que se entrega cada pedido,
    más la hora en que la moto queda libre (PESO_FIN_RUTA). Elegir solo la que termina antes dejaba
    pasar rutas que ganaban 0,2 min al final pero atrasaban 3 min a un cliente con la comida ya encima
    (20/12, N-60: iba por otro restaurante antes de entregar lo de Bochalema)."""
    entregas = sum(t for p, t in zip(secuencia, llegadas) if p["tipo"] == "C")
    return entregas + c["PESO_FIN_RUTA"] * llegadas[-1]


def id_pedido(p):
    """El pedido de una parada; las dos del pedido nuevo traen pedido=None."""
    return "nuevo" if p["pedido"] is None else p["pedido"]


def cumple_cercanos(secuencia, llegadas, tiempo, c=DEFAULTS):
    """(cumple, hay_cercano). Cumple si cada pedido cercano (CERCANO_KM) se entrega apenas se recoge: de
    salir con él a entregarlo no pasan más de CERCANO_EXTRA_MIN minutos por encima del viaje directo. Solo
    cuenta lo que se recoge en esta ruta: lo que ya va en la maleta tiene su límite (R_MAX_A_BORDO_MIN), y
    así una moto que acaba de salir todavía puede devolverse por otro pedido del mismo restaurante.
    Apagado (CERCANO_KM nulo): (True, False)."""
    if c["CERCANO_KM"] is None:
        return True, False
    hay = False
    salida = {id_pedido(p): (tuple(p["punto"]), max(t + c["T_PARADA_MIN"], p.get("t_listo", 0.0)))
              for p, t in zip(secuencia, llegadas) if p["tipo"] == "R"}
    for p, t in zip(secuencia, llegadas):
        if p["tipo"] != "C":
            continue
        if id_pedido(p) not in salida:
            continue
        desde, sale = salida[id_pedido(p)]
        cliente = tuple(p["punto"])
        if haversine_km(desde, cliente) > c["CERCANO_KM"]:
            continue
        hay = True
        if t - sale > tiempo(desde, cliente) + c["CERCANO_EXTRA_MIN"] + 1e-6:
            return False, True
    return True, hay


def mejora_ruta(costo, fin, actual):
    """La opción (costo, fin) le gana a la mejor que se lleva hasta ahora. Con el mismo costo, la que termina antes."""
    if abs(costo - actual["costo"]) > 1e-6:
        return costo < actual["costo"]
    return fin < actual["fin"]


def mejor_insercion(pos, paradas, restaurante, cliente, t_listo, tiempo=None, c=DEFAULTS, demanda="alta",
                    pendientes=(), restaurante_id=None, canje=True, reordenar=False):
    """Prueba el pedido nuevo en todas las posiciones de la ruta pendiente de la moto.

    paradas: lista ordenada de {"tipo": "R"|"C"|"B"…, "punto": [lat, lon], "pedido": id, "t_listo": min}.
    La recogida nueva va siempre antes que su entrega, y el orden de las paradas existentes se respeta.
    Devuelve la opción factible de menor `costo_ruta` (lo que esperan los clientes y cuándo queda libre
    la moto), o None si todas retrasan más de R_MAX_MIN alguna
    entrega que la moto ya tenía. La espera en restaurantes no cuenta como desvío (la penaliza F_tiempo).

    Regresos ("B"): ninguno se hace con comida de otro cliente encima, salvo en el mismo restaurante
    donde recoge; con demanda baja, la recogida nueva no va antes de un datáfono por devolver, salvo
    que sea en ese mismo restaurante. pendientes: los que no están en la ruta (la plata con demanda
    alta, por ejemplo); el que sea del restaurante del pedido nuevo se hace pegado a la recogida.

    canje: si se puede pasar R_MAX_A_BORDO_MIN cuando el cliente nuevo gana mucho más (CANJE_A_BORDO).
    reordenar: además de insertar, probar todos los órdenes de la ruta (`ordenes_posibles`).
    """
    tiempo = tiempo or tiempo_haversine(c)
    nueva_r = {"tipo": "R", "punto": restaurante, "pedido": None, "t_listo": t_listo}
    if restaurante_id is not None:
        nueva_r["restaurante_id"] = restaurante_id
    nueva_c = {"tipo": "C", "punto": cliente, "pedido": None} if cliente else None
    # El pendiente que no está en la ruta solo entra si es del mismo restaurante: no cuesta viaje.
    de_paso = [dict(p, tipo="B") for p in pendientes if mismo_lugar(p, nueva_r, c)]
    llegadas_base, viaje_base = recorrer(pos, paradas, tiempo, c["T_PARADA_MIN"])
    malos_base = regresos_con_comida(paradas, c)
    entrega_base = {p["pedido"]: t for p, t in zip(paradas, llegadas_base) if p["tipo"] == "C"}
    # Recogidas con hora prometida al restaurante (#161): el pedido nuevo no las puede pasar de esa
    # hora. Si ya iba tarde, al menos no la empeora.
    tope_r = {p["pedido"]: max(p["prometido"], t) for p, t in zip(paradas, llegadas_base)
              if p["tipo"] == "R" and p.get("prometido") is not None}
    # Lo que va en la maleta: no se entrega después de recogido + MALETA_MAX_MIN (o de cuando ya iba).
    tope_c = {} if c["MALETA_MAX_MIN"] is None else {
        p["pedido"]: max(p["recogido"] + c["MALETA_MAX_MIN"], t) for p, t in zip(paradas, llegadas_base)
        if p["tipo"] == "C" and p.get("recogido") is not None}
    # Lo que ya recogió: su entrega está en la ruta y su recogida no.
    a_bordo = {p["pedido"] for p in paradas if p["tipo"] == "C"} - {p["pedido"] for p in paradas if p["tipo"] == "R"}
    t_b = tiempo(restaurante, cliente) if cliente else 0.0

    # La mejor ruta y la mejor que usa el canje, entre todas (False) y entre las que entregan directo los
    # pedidos cercanos (True).
    mejores = {False: [None, None], True: [None, None]}
    # Mientras la moto espera a un cliente que no contesta ("W", siempre al inicio de la ruta),
    # no puede ir a otro lado: el pedido nuevo solo se puede insertar después de esa espera.
    fijas = next((k for k, p in enumerate(paradas) if p["tipo"] != "W"), len(paradas))

    def insertadas():
        for i in range(fijas, len(paradas) + 1):
            # Con demanda baja, el datáfono va antes de recoger en otro restaurante; en el mismo, la
            # recogida puede ir justo antes del regreso: es la misma vuelta.
            urgentes = [p for p in paradas[i:] if regreso_urgente(p, demanda)]
            if urgentes and not (len(urgentes) == 1 and paradas[i] is urgentes[0] and mismo_lugar(urgentes[0], nueva_r, c)):
                continue
            con_r = paradas[:i] + [nueva_r] + de_paso + paradas[i:]
            for j in (range(i + 1 + len(de_paso), len(con_r) + 1) if nueva_c else [None]):
                yield con_r if j is None else con_r[:j] + [nueva_c] + con_r[j:]

    candidatas = insertadas()
    if reordenar and nueva_c and not de_paso and all(p["tipo"] in ("R", "C") for p in paradas):
        todas = paradas + [nueva_r, nueva_c]
        if contar_ordenes(todas) <= c["REORDENAR_MAX_OPCIONES"]:
            candidatas = ordenes_posibles(todas)
    for secuencia in candidatas:
        llegadas, viaje = recorrer(pos, secuencia, tiempo, c["T_PARADA_MIN"])
        retrasos = {p["pedido"]: t - entrega_base[p["pedido"]] for p, t in zip(secuencia, llegadas)
                    if p["tipo"] == "C" and p["pedido"] in entrega_base}
        retraso = max(retrasos.values(), default=0.0)
        # Lo que va en la maleta mientras se desvía al pedido nuevo: lo ya recogido y lo que la
        # ruta recoge antes de la recogida nueva y entrega después de ella.
        k_nueva = secuencia.index(nueva_r)
        en_maleta = a_bordo | {p["pedido"] for p in secuencia[:k_nueva] if p["tipo"] == "R"
                               and any(q["tipo"] == "C" and q["pedido"] == p["pedido"] for q in secuencia[k_nueva:])}
        retraso_a_bordo = max((v for k, v in retrasos.items() if k in en_maleta), default=0.0)
        if retraso > c["R_MAX_MIN"]:
            continue
        flexible = retraso_a_bordo > c["R_MAX_A_BORDO_MIN"]
        if flexible and (nueva_c is None or not canje):
            continue
        if flexible and max_en_maleta(secuencia, llegadas, en_maleta) > c["CANJE_MALETA_MAX_MIN"]:
            continue
        # Pasarse de la hora prometida a un restaurante solo se acepta para entregar directo un pedido cercano,
        # y hasta CERCANO_PROMESA_MAX_MIN.
        exceso_r = max((t - tope_r[p["pedido"]] for p, t in zip(secuencia, llegadas)
                        if p["tipo"] == "R" and p["pedido"] in tope_r), default=0.0)
        rompe_tope_r = exceso_r > 1e-6
        cercanos_ok, hay_cercano = cumple_cercanos(secuencia, llegadas, tiempo, c)
        if rompe_tope_r and not (cercanos_ok and hay_cercano and exceso_r <= c["CERCANO_PROMESA_MAX_MIN"] + 1e-6):
            continue
        if any(p["tipo"] == "C" and p["pedido"] in tope_c and t > tope_c[p["pedido"]] + 1e-6
               for p, t in zip(secuencia, llegadas)):
            continue
        if regresos_con_comida(secuencia, c) > malos_base:
            continue
        costo = costo_ruta(secuencia, llegadas, c)
        opcion = {"fin": llegadas[-1], "costo": costo, "secuencia": secuencia, "retraso": retraso, "viaje": viaje,
                  "retraso_a_bordo": retraso_a_bordo, "t_a": llegadas[secuencia.index(nueva_r)],
                  "t_nueva": llegadas[secuencia.index(nueva_c)] if nueva_c else None}
        grupos = ((False,) if not rompe_tope_r else ()) + ((True,) if cercanos_ok and c["CERCANO_KM"] is not None else ())
        for grupo in grupos:
            actual = mejores[grupo][1 if flexible else 0]
            # Las rutas que pasan el tope de la maleta (el canje) se siguen comparando por la hora final:
            # el canje las mide contra esa misma hora, y mezclar los dos criterios lo descuadraba.
            if actual and (llegadas[-1] >= actual["fin"] if flexible else not mejora_ruta(costo, llegadas[-1], actual)):
                continue
            mejores[grupo][1 if flexible else 0] = opcion
    # Pedido cercano directo: se prefieren las rutas que lo cumplen; si ninguna sirve, cualquiera.
    con_cercano, sin = mejores[True][0], mejores[False][0]
    if con_cercano is not None and (sin is None or con_cercano["t_a"] <= sin["t_a"] + c["CERCANO_RECOGIDA_MAX_MIN"] + 1e-6):
        mejor, mejor_flexible = mejores[True]
    else:
        mejor, mejor_flexible = mejores[False]
    if mejor is None:
        return None
    # Pasar el límite de lo que va en la maleta solo si se compara contra una opción que lo respeta y
    # el canje es claro: la ruta termina antes y el cliente nuevo gana bastante más de lo que pierde
    # el de la maleta. Sin opción dentro del límite, la moto no sirve (casos 27 y 33).
    if mejor_flexible and mejor_flexible["fin"] < mejor["fin"]:
        gana = mejor["t_nueva"] - mejor_flexible["t_nueva"]
        pierde = mejor_flexible["retraso_a_bordo"] - mejor["retraso_a_bordo"]
        if gana >= c["CANJE_A_BORDO"] * pierde:
            mejor = mejor_flexible
    sec = mejor["secuencia"]
    k_r = next(k for k, p in enumerate(sec) if p is nueva_r)
    # Qué pesó un pendiente: el regreso que se hace en la misma vuelta, y el datáfono que se aplaza
    # porque la demanda está alta (con demanda baja habría ido antes).
    aprovecha = [p for k, p in enumerate(sec) if p["tipo"] == "B" and mismo_lugar(p, nueva_r, c)
                 and junto_a_recogida(sec, k, c)]
    aplazados = [p for p in sec[k_r + 1:] if p["tipo"] == "B" and p.get("motivo") == "datafono"
                 and any(p is q for q in paradas) and not mismo_lugar(p, nueva_r, c)]
    return {
        "secuencia": describir(mejor["secuencia"]),
        "ruta_puntos": [list(pos)] + [list(p["punto"]) for p in mejor["secuencia"]],
        "t_a": mejor["t_a"],
        "desvio_min": max(0.0, mejor["viaje"] - viaje_base - t_b),
        "retraso_actual_min": mejor["retraso"],
        # Cuánto se demora lo que ya lleva en la maleta por devolverse a recoger el nuevo (0 si no se devuelve).
        "retraso_a_bordo_min": mejor["retraso_a_bordo"],
        # Cuándo terminaba lo que ya llevaba, sin el pedido nuevo.
        "fin_base_min": llegadas_base[-1] if llegadas_base else 0.0,
        "plan": mejor["secuencia"],  # paradas en el orden elegido; las del pedido nuevo tienen pedido=None
        "aprovecha": aprovecha,
        "aplazados": aplazados,
    }


def puede_llevar(m, radio_km, max_pedidos, multipedido, restaurante, paradas=None):
    """Por qué una moto no puede tomar un pedido de ese restaurante, sin calcular rutas, o None si puede."""
    paradas = m["paradas"] if paradas is None else paradas
    if m["sin_senal"]:
        return "sin_senal"
    if haversine_km((m["lat"], m["lon"]), restaurante) > radio_km:
        return "fuera_radio"
    # El regreso no ocupa lugar en la moto: un pendiente no cuenta como pedido.
    en_curso = len({p["pedido"] for p in paradas if p["tipo"] != "B"})
    if any(p["tipo"] in "WV" for p in paradas):
        return "cliente_no_contesta"
    if en_curso and not multipedido:
        return "ocupada_sin_multipedido"
    if en_curso >= max_pedidos:
        return "capacidad"
    return None


def reservar(motos, reservas, radio_km, max_pedidos, multipedido, tiempo, c, demanda):
    """Los pedidos prometidos que esperan moto (#161), puestos en el papel en las motos: cada uno, en
    orden, en la moto que llega primero a recogerlo. Así una moto ya comprometida no se cuenta libre
    otra vez. Sus paradas quedan marcadas «reservado», con la hora prometida en la recogida: lo que se
    inserte después no la puede pasar (`mejor_insercion`). Nunca salen en el plan que se le devuelve
    al bot. Devuelve las motos con lo reservado y cuántos quedaron sin una moto que les llegue a tiempo.
    """
    motos = [dict(m, paradas=list(m["paradas"])) for m in motos]
    tarde = 0
    for reserva in reservas:
        mejor = None
        for m in motos:
            if puede_llevar(m, radio_km, max_pedidos, multipedido, reserva["restaurante"]):
                continue
            ruta = mejor_insercion((m["lat"], m["lon"]), m["paradas"], reserva["restaurante"], reserva["cliente"],
                                   reserva["t_listo"], tiempo, c, demanda=demanda,
                                   restaurante_id=reserva.get("restaurante_id"))
            if ruta is not None and (mejor is None or ruta["t_a"] < mejor[1]["t_a"]):
                mejor = (m, ruta)
        if mejor is None or mejor[1]["t_a"] > reserva["prometido"] + 1e-6:
            tarde += 1
        if mejor is None:
            continue
        m, ruta = mejor
        m["paradas"] = [p if p["pedido"] is not None else
                        dict(p, pedido=reserva["pedido"], reservado=True,
                             **({"prometido": reserva["prometido"]} if p["tipo"] == "R" else {}))
                        for p in ruta["plan"]]
    return motos, tarde


def evaluar(motos, restaurante, cliente, radio_km, ahora, modo="pico", t_listo=0.0, multipedido=True,
            tiempo=None, c=DEFAULTS, demanda=None, restaurante_id=None, prometido=None, reservas=(), nivel=None):
    """Calcula el Score de cada moto para un pedido y las ordena de mejor a peor.

    motos: dicts con id, lat, lon, sin_senal, entregas, cuota, disponible_desde_ts, paradas
    pendientes (ver mejor_insercion) y, opcionales, pendientes que no están en su ruta y admin. Los tiempos
    (t_listo) van en minutos desde `ahora`.
    tiempo: función (a, b) -> minutos de viaje. Por defecto, Haversine × FACTOR_RUTA.
    demanda: "alta" o "baja"; por defecto, la del modo.
    nivel: el nivel de demanda (baja, normal, alta, muy_alta): las reglas de REGLAS_NIVEL. Sin nivel, no aplican.
    prometido: minutos hasta la hora que se le prometió al restaurante (#161). Si alguna moto llega
    a tiempo, solo compiten esas.
    reservas: pedidos confirmados, con hora prometida, que todavía esperan moto: {pedido, restaurante,
    cliente, t_listo, prometido} y `posterior` si llegaron después que este. Los de antes se reservan
    en las motos antes de evaluar (`reservar`): tienen prioridad. Los de después no le quitan la moto
    a este, pero entre las que le sirven se prefiere la que no los deja tarde.
    """
    tiempo = tiempo or tiempo_haversine(c)
    demanda = demanda or DEMANDA_DEL_MODO[modo]
    w1, w2, w3 = pesos(modo, multipedido, c)
    reglas = c["REGLAS_NIVEL"][nivel] if nivel else None
    max_pedidos = reglas["max_pedidos"] if reglas else c["MAX_PEDIDOS"][modo]
    antes = [r for r in reservas if not r.get("posterior")]
    despues = [r for r in reservas if r.get("posterior")]
    if antes:
        motos, _ = reservar(motos, antes, radio_km, max_pedidos, multipedido, tiempo, c, demanda)

    def libre(m):
        """Sin nada de verdad encima (lo reservado no cuenta: todavía no es suyo)."""
        return not reales(m["paradas"])

    # Paso 1: filtros y mejor ruta de cada moto candidata.
    resultados, candidatas = [], []
    for m in motos:
        pos = (m["lat"], m["lon"])
        r = {"id": m["id"], "distancia_km": round(haversine_km(pos, restaurante), 3),
             "elegible": False, "motivo": None, "motivo_texto": None}
        resultados.append(r)

        def excluir(codigo, texto):
            r.update(motivo=codigo, motivo_texto=texto)

        # Pendiente de definir con el cliente: qué pasa si una moto que espera a un cliente que no
        # contesta (o que vuelve a devolver ese pedido) recibe otro pedido. Mientras tanto, no participa.
        no = puede_llevar(m, radio_km, max_pedidos, multipedido, restaurante)
        if no:
            excluir(no, {"sin_senal": "Sin señal GPS", "fuera_radio": f"Fuera del radio de {radio_km:g} km",
                         "cliente_no_contesta": "Resolviendo un cliente que no contesta",
                         "ocupada_sin_multipedido": "Ocupada (multi-pedido desactivado)",
                         "capacidad": f"Capacidad completa ({max_pedidos} pedidos)"}[no])
            continue
        # Con demanda muy alta el pedido espera en el restaurante, no en una maleta: sin canje.
        ruta = mejor_insercion(pos, m["paradas"], restaurante, cliente, t_listo, tiempo, c, demanda=demanda,
                               pendientes=m.get("pendientes") or (), restaurante_id=restaurante_id,
                               canje=nivel != "muy_alta", reordenar=not m.get("orden_fijo", False))
        if ruta is None:
            excluir("retraso", f"Retrasaría más de {c['R_MAX_MIN']:g} min un pedido que ya lleva "
                               f"(o más de {c['R_MAX_A_BORDO_MIN']:g} min uno que ya recogió), "
                               f"o haría llegar tarde a una recogida prometida")
            continue
        candidatas.append((m, r, ruta))

    # Un desvío grande solo vale si no hay otra moto libre o con menos desvío.
    sin_vuelta = [x for x in candidatas if libre(x[0]) or x[2]["desvio_min"] <= c["DESVIO_MAX_MIN"]]
    if sin_vuelta:
        for m, r, ruta in candidatas:
            if not libre(m) and ruta["desvio_min"] > c["DESVIO_MAX_MIN"]:
                r.update(motivo="desvio", motivo_texto=f"Se desviaría {ruta['desvio_min']:.0f} min "
                                                        f"y hay otra moto con menos de {c['DESVIO_MAX_MIN']:g}")
        candidatas = sin_vuelta

    # Por nivel: con una libre que llega a tiempo, la ocupada solo si le queda de camino; en muy alta,
    # la ocupada que no lo tiene de camino solo si está por terminar.
    if reglas:
        def de_camino(ruta):
            return ruta["desvio_min"] <= reglas["desvio"] and ruta["retraso_actual_min"] <= reglas["retraso"]

        hay_libre = any(libre(m) and max(0.0, ruta["t_a"] - t_listo) <= c["LIBRE_TARDE_MAX_MIN"]
                        for m, _, ruta in candidatas)
        quedan = []
        for m, r, ruta in candidatas:
            if libre(m) or de_camino(ruta):
                quedan.append((m, r, ruta))
            elif hay_libre:
                r.update(motivo="hay_libre", motivo_texto=f"Se desviaría {ruta['desvio_min']:.0f} min o retrasaría "
                                                          f"{ruta['retraso_actual_min']:.0f} lo que lleva, y hay una moto libre que llega a tiempo")
            elif "por_terminar" in reglas and ruta["fin_base_min"] > reglas["por_terminar"]:
                r.update(motivo="muy_alta", motivo_texto=f"Termina lo que lleva en {ruta['fin_base_min']:.0f} min y no le queda "
                                                         f"de camino: con demanda muy alta el pedido espera en el restaurante")
            else:
                quedan.append((m, r, ruta))
        candidatas = quedan

    # Lo prometido al restaurante (#161): si alguna moto llega a tiempo, compiten solo esas.
    if prometido is not None:
        a_tiempo = [x for x in candidatas if x[2]["t_a"] <= prometido + 1e-6]
        if a_tiempo:
            for m, r, ruta in candidatas:
                if ruta["t_a"] > prometido + 1e-6:
                    r.update(motivo="promesa", motivo_texto=f"Llegaría en {ruta['t_a']:.0f} min y se prometió "
                                                             f"{prometido:.0f}; otra moto llega a tiempo")
            candidatas = a_tiempo

    # Los prometidos que llegaron después (#161): entre las motos que le sirven a este, las que dejan
    # tarde a menos de ellos.
    if despues and len(candidatas) > 1:
        def con_este(m, ruta):
            nueva = [dict(p, pedido=-1) if p["pedido"] is None else p for p in ruta["plan"]]
            return [dict(x, paradas=nueva) if x["id"] == m["id"] else x for x in motos]
        tarde = [reservar(con_este(m, ruta), despues, radio_km, max_pedidos, multipedido, tiempo, c, demanda)[1]
                 for m, _, ruta in candidatas]
        menos = min(tarde)
        for (m, r, ruta), n in zip(candidatas, tarde):
            if n > menos:
                r.update(motivo="reserva", motivo_texto=f"Dejaría sin moto a tiempo a {n} pedido(s) ya prometido(s); "
                                                         f"otra deja a {menos}")
        candidatas = [x for x, n in zip(candidatas, tarde) if n == menos]

    # Ni por equidad ni por ruta la comida espera de más: minutos que la comida esperaría a cada moto.
    tarde = [max(0.0, ruta["t_a"] - t_listo) for _, _, ruta in candidatas]
    if candidatas:
        tope = min(tarde) + c["ESPERA_COMIDA_MAX_MIN"]
        for (m, r, ruta), t in zip(candidatas, tarde):
            if t > tope:
                r.update(motivo="comida_espera", motivo_texto=f"La comida la esperaría {t:.0f} min; "
                                                               f"otra moto llega {t - min(tarde):.0f} min antes")
        candidatas = [x for x, t in zip(candidatas, tarde) if t <= tope]

    # La moto que ya está en el restaurante se lleva el pedido listo (EN_RESTAURANTE_KM): la equidad no se
    # lo da a otra que viene en camino (L-80/L-82, 19/12).
    if c["EN_RESTAURANTE_KM"] is not None and t_listo <= c["EN_RESTAURANTE_LISTO_MIN"]:
        alli = [x for x in candidatas if haversine_km((x[0]["lat"], x[0]["lon"]), restaurante) <= c["EN_RESTAURANTE_KM"]
                and x[2]["t_a"] <= c["T_PARADA_MIN"] + 1.0]
        if alli and len(alli) < len(candidatas):
            for m, r, ruta in candidatas:
                if not any(m is x[0] for x in alli):
                    r.update(motivo="en_restaurante", motivo_texto="Otra moto ya está en el restaurante y lo recoge ahora")
            candidatas = alli

    # Asignación diferida: el pedido se despacha cuando a la primera moto libre le toca salir para
    # llegar con el margen de su viaje antes de que la comida esté lista. Las motos libres esperan
    # quietas hasta ese momento, así que se evalúan con t_listo_ef. Las ocupadas siguen su ruta
    # mientras tanto y llegan a la misma hora se les asigne ahora o después: se evalúan con t_listo.
    salidas = [ruta["t_a"] + margen_despacho(ruta["t_a"], c) for m, _, ruta in candidatas if libre(m)]
    t_listo_ef = min([t_listo] + salidas)
    despacho = {"t_listo_min": t_listo, "t_listo_efectivo_min": t_listo_ef,
                "faltan_min": max(0.0, t_listo - t_listo_ef)}

    # Paso 2: Score de cada candidata.
    planes = {}
    for m, r, ruta in candidatas:
        paradas = reales(m["paradas"])
        t_a = ruta["t_a"]
        if paradas:
            fr = 100 * 2 ** (-ruta["desvio_min"] / c["D50_MIN"])
        else:
            fr, ruta["desvio_min"] = c["F_RUTA_LIBRE"], None

        ft, g = f_tiempo(t_a, t_listo if paradas else t_listo_ef, c)
        # Una moto que solo va a devolver o pagar no lleva pedidos: su espera cuenta para la equidad.
        con_pedidos = any(p["tipo"] != "B" for p in paradas)
        sin_pedido = 0.0 if con_pedidos else max(0.0, (ahora - m["disponible_desde_ts"]) / 60)
        fe, f_carga, f_espera = f_equidad(m["entregas"], m["cuota"], sin_pedido, modo, c)
        aportes = {"tiempo": ft * w1, "ruta": fr * w2, "equidad": fe * w3}
        aprovecha = ruta["aprovecha"]
        if aprovecha:
            aportes["pendiente"] = c["VENTAJA_MISMO_RESTAURANTE"]
        admin = bool(m.get("admin", False))
        if admin:
            aportes["admin"] = c["VENTAJA_ADMIN"]
        # Lo reservado no es suyo: el plan y el mapa llevan solo sus paradas de verdad.
        planes[m["id"]] = reales(ruta["plan"])
        ruta["ruta_puntos"] = [[m["lat"], m["lon"]]] + [list(p["punto"]) for p in planes[m["id"]]]

        r.update({
            # Lo que pesó un pendiente de regreso (docs/ALGORITMO.md, «Regresos al restaurante»).
            "aprovecha": [{"pendiente": p["pedido"], "motivo": p.get("motivo")} for p in aprovecha],
            "regreso_aplazado": [p["pedido"] for p in ruta["aplazados"]],
            "ventaja_pendiente": c["VENTAJA_MISMO_RESTAURANTE"] if aprovecha else 0.0,
            "ventaja_admin": c["VENTAJA_ADMIN"] if admin else 0.0,
            "elegible": True,
            "score": round(sum(aportes.values()), 1),
            "f_tiempo": round(ft, 1), "f_ruta": round(fr, 1) if multipedido else None,
            "f_equidad": round(fe, 1), "f_carga": round(f_carga, 1), "f_espera": round(f_espera, 1),
            "aportes": aportes,
            "t_a_min": round(t_a, 1), "g_min": round(g, 1),
            "min_sin_pedido": round(sin_pedido, 1),
            "secuencia": ruta["secuencia"], "ruta_puntos": ruta["ruta_puntos"],
            "desvio_min": round(ruta["desvio_min"], 1) if ruta["desvio_min"] is not None else None,
            "retraso_a_bordo_min": round(ruta["retraso_a_bordo_min"], 1),
        })

    elegibles = sorted((r for r in resultados if r["elegible"]), key=lambda r: -r["score"])
    excluidas = sorted((r for r in resultados if not r["elegible"]), key=lambda r: r["distancia_km"])
    explicacion = explicar(elegibles)
    for r in elegibles:
        del r["aportes"]  # solo sirven para la explicación
    ganador = elegibles[0]["id"] if elegibles else None
    # Sin ganadora porque todas tienen el cupo lleno (lo reservado cuenta): en cuánto llegaría al
    # restaurante la primera que termine lo que lleva. Con esto el bot le dice al restaurante el tiempo
    # de verdad, o que no se puede, en vez del de siempre (#160).
    llenas = {r["id"] for r in resultados if r["motivo"] in ("capacidad", "muy_alta")}
    sin_cupo = None
    if ganador is None and llenas:
        sin_cupo = min(recorrer((m["lat"], m["lon"]), m["paradas"] + [{"tipo": "R", "punto": restaurante, "pedido": None}],
                                tiempo, c["T_PARADA_MIN"])[0][-1] for m in motos if m["id"] in llenas)
    return {"motos": elegibles + excluidas, "pesos": [w1, w2, w3], "modo": modo, "demanda": demanda, "nivel": nivel,
            "llegada_sin_cupo_min": sin_cupo,
            "despacho": despacho, "ganador": ganador, "plan": planes.get(ganador), "explicacion": explicacion}


QUE_HACE = {"datafono": "devuelve el datáfono", "plata": "paga"}


def explicar(elegibles):
    """Frase para la central: qué factor le dio la ventaja sobre el segundo lugar y, si pesó un
    pendiente de regreso, cuál."""
    if not elegibles:
        return None
    ganador = elegibles[0]
    if len(elegibles) == 1:
        frase = f"{ganador['id']}: única moto elegible para este pedido"
    else:
        segundo = elegibles[1]
        ventaja = {k: ganador["aportes"].get(k, 0.0) - segundo["aportes"].get(k, 0.0)
                   for k in set(ganador["aportes"]) | set(segundo["aportes"])}
        factor = max(ventaja, key=ventaja.get)
        frase = (f"Servicio asignado a {ganador['id']} por {NOMBRES_FACTOR[factor]} "
                 f"({ganador['score']} vs {segundo['score']} de {segundo['id']})")
    notas = []
    if ganador["aprovecha"]:
        que = " y ".join(dict.fromkeys(QUE_HACE.get(p["motivo"], "regresa") for p in ganador["aprovecha"]))
        notas.append(f"recoge donde tiene un pendiente y {que} en la misma vuelta "
                     f"(+{ganador['ventaja_pendiente']:g})")
    if ganador.get("ventaja_admin"):
        notas.append(f"es admin (+{ganador['ventaja_admin']:g})")
    if ganador["regreso_aplazado"]:
        notas.append("el regreso del datáfono se aplaza por demanda alta")
    return frase + "".join(f"; {n}" for n in notas)


def evaluar_peticion(peticion):
    """POST /evaluar: recibe y devuelve el JSON del contrato (docs/ALGORITMO.md).

    Las horas llegan como segundos Unix; aquí se pasan a minutos desde `ahora`, que es lo que usa
    el score, y el plan de la ganadora vuelve con horas otra vez. Un campo obligatorio que falte
    lanza KeyError; un valor inválido, ValueError.
    """
    c = configurar(peticion.get("config"))
    pedidos = peticion.get("tiempos", "haversine")
    if pedidos not in ("haversine", "osrm"):
        raise ValueError("tiempos debe ser haversine u osrm")  # Google llega en el paso 4
    ahora = float(peticion["ahora"])
    # El modo lo decide quien llama, con la demanda que mide (docs/ALGORITMO.md, «Demanda»):
    # alta = pico, baja = valle. Sin modo es valle; la hora no cuenta.
    modo = peticion.get("modo") or "valle"
    if modo not in c["PESOS"]:
        raise ValueError(f"Modo desconocido: {modo}")
    demanda = peticion.get("demanda") or DEMANDA_DEL_MODO[modo]
    if demanda not in ("alta", "baja"):
        raise ValueError(f"Demanda desconocida: {demanda}")
    nivel = peticion.get("nivel")
    if nivel is not None and nivel not in NIVELES:
        raise ValueError(f"Nivel de demanda desconocido: {nivel}")
    pedido = peticion["pedido"]
    if not pedido.get("cliente"):
        raise ValueError("pedido.cliente es obligatorio")

    def minutos_hasta(ts):
        return max(0.0, (ts - ahora) / 60)

    def con_minutos(p):
        """Las horas de la parada en minutos desde ahora: cuándo está lista y cuándo se prometió."""
        q = dict(p)
        if "listo_ts" in p:
            q["t_listo"] = minutos_hasta(p["listo_ts"])
        if p.get("prometido_ts") is not None:
            q["prometido"] = minutos_hasta(p["prometido_ts"])
        if p.get("recogido_ts") is not None:
            q["recogido"] = (p["recogido_ts"] - ahora) / 60  # ya pasó: negativo
        return q

    motos = [dict(m, paradas=[con_minutos(p) for p in m.get("paradas", [])]) for m in peticion["motos"]]
    reservas = [{"pedido": a["pedido"], "restaurante": tuple(a["restaurante"]), "cliente": tuple(a["cliente"]),
                 "t_listo": minutos_hasta(a["listo_ts"]), "prometido": minutos_hasta(a["prometido_ts"]),
                 "posterior": bool(a.get("posterior")),
                 **({"restaurante_id": a["restaurante_id"]} if a.get("restaurante_id") is not None else {})}
                for a in peticion.get("reservas") or ()]
    restaurante, cliente, radio_km = tuple(pedido["restaurante"]), tuple(pedido["cliente"]), float(peticion["radio_km"])
    tiempo, tiempos = medir_tiempos(pedidos, motos, restaurante, cliente, radio_km, c, reservas)
    ev = evaluar(motos, restaurante, cliente, radio_km,
                 ahora, modo=modo, t_listo=minutos_hasta(pedido["listo_ts"]),
                 multipedido=bool(peticion["multipedido"]), tiempo=tiempo, c=c, demanda=demanda,
                 restaurante_id=pedido.get("restaurante_id"),
                 prometido=minutos_hasta(pedido["prometido_ts"]) if pedido.get("prometido_ts") is not None else None,
                 reservas=reservas, nivel=nivel)
    if pedidos == "osrm":
        usos = tiempo.usos
        tiempos.update(tramos_calle=usos["calle"], tramos_linea_recta=usos["linea_recta"],
                       fuente="osrm" if not usos["linea_recta"] else "haversine" if not usos["calle"] else "mixta")

    faltan = ev["despacho"]["faltan_min"]
    plan = None
    if ev["plan"] is not None:
        plan = []
        for p in ev["plan"]:
            parada = {"tipo": p["tipo"], "punto": list(p["punto"]), "pedido": p["pedido"]}
            for clave in ("motivo", "restaurante_id"):  # el regreso dice a qué vuelve y a dónde
                if p.get(clave) is not None:
                    parada[clave] = p[clave]
            if "listo_ts" in p:
                parada["listo_ts"] = p["listo_ts"]
            elif p["tipo"] == "R" and p["pedido"] is None:
                parada["listo_ts"] = pedido["listo_ts"]
            plan.append(parada)

    return {
        "engine_version": ENGINE_VERSION,
        "modo": ev["modo"],
        "demanda": ev["demanda"],
        "nivel": ev["nivel"],
        "pesos": ev["pesos"],
        "despacho": {"listo_ts": pedido["listo_ts"], "despachar_ts": round(ahora + faltan * 60),
                     "faltan_min": round(faltan, 1)},
        "ganador": ev["ganador"],
        "plan": plan,
        "motos": ev["motos"],
        "explicacion": ev["explicacion"],
        # Sin ganadora y con todas llenas: minutos hasta que la primera que se desocupa llega al restaurante.
        "llegada_sin_cupo_min": None if ev["llegada_sin_cupo_min"] is None else round(ev["llegada_sin_cupo_min"], 1),
        "tiempos": tiempos,
    }


def medir_tiempos(pedidos, motos, restaurante, cliente, radio_km, c, reservas=()):
    """La función de minutos de viaje y qué fuente se pidió y se usó.

    "haversine": línea recta × FACTOR_RUTA, como siempre. "osrm": km por calle (calles.py) para todos
    los tramos que puede recorrer una moto que pase los filtros; lo que OSRM no mida, en línea recta.
    """
    respaldo = tiempo_haversine(c)
    if pedidos != "osrm":
        return respaldo, {"pedido": "haversine", "fuente": "haversine", "respaldo": None}
    # Solo los puntos de las motos que pueden competir: la que no tiene señal o está fuera del radio
    # queda excluida antes de calcular ninguna ruta.
    puntos = [restaurante, cliente]
    for a in reservas:
        puntos += [a["restaurante"], a["cliente"]]
    for m in motos:
        pos = (m["lat"], m["lon"])
        if not m["sin_senal"] and haversine_km(pos, restaurante) <= radio_km:
            puntos += [pos] + [tuple(p["punto"]) for p in m["paradas"]]
            puntos += [tuple(p["punto"]) for p in m.get("pendientes") or ()]
    km, motivo = calles.tabla_km(puntos)
    return calles.tiempo_por_calle(km, respaldo, c["VELOCIDAD_KMH"]), {"pedido": "osrm", "respaldo": motivo}
