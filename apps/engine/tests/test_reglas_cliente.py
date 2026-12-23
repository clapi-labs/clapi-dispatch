"""Reglas que pidió el cliente (21/12): pedido cercano directo (CERCANO_KM, CERCANO_EXTRA_MIN) y la moto
que ya está en el restaurante se lleva el pedido (EN_RESTAURANTE_KM)."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import algoritmo  # noqa: E402
from test_margen_y_paradas import evaluar, moto  # noqa: E402

# Puntos sobre una línea norte-sur: cada unidad son 0,001° de latitud (~111 m) y 1 min de viaje.
def punto(x):
    return (3.40 + x * 0.001, -76.52)


def minutos(a, b):
    return round(abs(a[0] - b[0]) * 1000, 6)


P, RN, CN, RO, CO = punto(0), punto(1), punto(3), punto(-3), punto(-6)


def plan(c, prometido_o=9.5):
    """La moto en P tiene por recoger O (en RO, prometido a los 9,5 min) y entregarlo en CO. El pedido nuevo
    se recoge en RN y su cliente (CN) está a 220 m: es cercano."""
    paradas = [{"tipo": "R", "punto": RO, "pedido": 7, "t_listo": 0.0, "prometido": prometido_o},
               {"tipo": "C", "punto": CO, "pedido": 7}]
    r = algoritmo.mejor_insercion(P, paradas, RN, CN, 0.0, minutos, c, reordenar=True)
    nombres = {RN: "RN", CN: "CN", RO: "RO", CO: "CO"}
    return [nombres[tuple(p["punto"])] for p in r["plan"]]


class CumpleCercanos(unittest.TestCase):
    def llegadas(self, sec):
        return algoritmo.recorrer(P, sec, minutos, algoritmo.DEFAULTS["T_PARADA_MIN"])[0]

    def test_directo_cumple_y_con_otra_parada_en_medio_no(self):
        rn = {"tipo": "R", "punto": RN, "pedido": None, "t_listo": 0.0}
        cn = {"tipo": "C", "punto": CN, "pedido": None}
        lejos = {"tipo": "C", "punto": punto(-20), "pedido": 9}
        directo = [rn, cn, lejos]
        en_medio = [rn, lejos, cn]
        self.assertEqual(algoritmo.cumple_cercanos(directo, self.llegadas(directo), minutos), (True, True))
        self.assertEqual(algoritmo.cumple_cercanos(en_medio, self.llegadas(en_medio), minutos), (False, True))

    def test_sin_pedidos_cercanos_no_hay_nada_que_cumplir(self):
        rn = {"tipo": "R", "punto": RN, "pedido": None, "t_listo": 0.0}
        cn = {"tipo": "C", "punto": punto(40), "pedido": None}  # a 4,4 km
        sec = [rn, cn]
        self.assertEqual(algoritmo.cumple_cercanos(sec, self.llegadas(sec), minutos), (True, False))

    def test_lo_que_ya_va_en_la_maleta_no_cuenta(self):
        # Ya recogido (sin su R en la ruta): lo cuida R_MAX_A_BORDO_MIN, no esta regla.
        cn = {"tipo": "C", "punto": CN, "pedido": 9}
        lejos = {"tipo": "C", "punto": punto(-20), "pedido": 8}
        sec = [lejos, cn]
        self.assertEqual(algoritmo.cumple_cercanos(sec, self.llegadas(sec), minutos), (True, False))

    def test_apagado(self):
        c = algoritmo.configurar({"CERCANO_KM": None})
        self.assertEqual(algoritmo.cumple_cercanos([], [], minutos, c), (True, False))


class PedidoCercanoDirecto(unittest.TestCase):
    def test_entrega_el_cercano_antes_de_ir_por_el_otro(self):
        # Ir primero por O llega a tiempo a lo prometido, pero el cercano esperaría; con la regla se recoge
        # y se entrega el cercano, y O se recoge después: a los 11 min (1,5 después de lo prometido, dentro
        # de CERCANO_PROMESA_MAX_MIN) y con 8 de retraso a su entrega (< 10).
        self.assertEqual(plan(algoritmo.DEFAULTS), ["RN", "CN", "RO", "CO"])

    def test_no_se_pasa_mas_de_2_min_de_lo_prometido(self):
        # Prometido a los 8: entregar primero el cercano llegaría 3 min tarde a recoger O. No se hace.
        self.assertEqual(plan(algoritmo.DEFAULTS, prometido_o=8.0), ["RO", "CO", "RN", "CN"])

    def test_apagada_cuida_la_hora_prometida_del_otro(self):
        self.assertEqual(plan(algoritmo.configurar({"CERCANO_KM": None})), ["RO", "CO", "RN", "CN"])

    def test_no_pasa_el_retraso_maximo_del_otro(self):
        # Con R_MAX_MIN de 5, entregar el cercano primero atrasaría 8 min la entrega de O: no se puede.
        self.assertEqual(plan(algoritmo.configurar({"R_MAX_MIN": 5.0})), ["RO", "CO", "RN", "CN"])


class NoAtrasaLaRecogida(unittest.TestCase):
    """Como en L-82: la moto está en el restaurante del pedido nuevo (cercano) y tiene por recoger otro (O)
    cerca de ahí. Entregar el nuevo directo pide ir primero por O y volver: la recogida pasa de 0 a 9 min."""

    MOTO, RN, CN = (3.4001, -76.52), (3.400, -76.52), (3.395, -76.52)
    RO, CO = (3.41, -76.52), (3.45, -76.52)
    MIN = {(MOTO, RN): 0, (MOTO, RO): 4, (RN, RO): 4, (RO, RN): 4, (RN, CN): 3, (CN, RN): 3, (RO, CN): 5,
           (CN, RO): 5, (CN, CO): 20, (RO, CO): 26, (RN, CO): 30, (MOTO, CN): 3}

    def tiempo(self, a, b):
        a, b = tuple(a), tuple(b)
        return 0.0 if a == b else self.MIN.get((a, b), 30.0)

    def t_a(self, config=None):
        paradas = [{"tipo": "R", "punto": list(self.RO), "pedido": 7, "t_listo": 0.0, "prometido": 5.0},
                   {"tipo": "C", "punto": list(self.CO), "pedido": 7}]
        r = algoritmo.mejor_insercion(self.MOTO, paradas, self.RN, self.CN, 0.0, self.tiempo,
                                      algoritmo.configurar(config), reordenar=True)
        return r["t_a"]

    def test_lo_recoge_ya(self):
        self.assertEqual(self.t_a(), 0.0)

    def test_sin_el_tope_se_iba_y_volvia(self):
        self.assertEqual(self.t_a({"CERCANO_RECOGIDA_MAX_MIN": 1e9}), 9.0)


class MotoEnElRestaurante(unittest.TestCase):
    def motos(self):
        # Libres las dos. La que está en el restaurante lleva más entregas en el turno: en valle la
        # equidad pesa 60 % y, sin la regla, gana la que viene a 3 min.
        alli = moto("Alli", 0)
        alli["entregas"] = 8
        lejos = moto("Lejos", 3)
        lejos["entregas"] = 0
        return [alli, lejos]

    def pedir(self, config=None, listo_min=0):
        return evaluar(self.motos(), listo_min=listo_min, modo="valle", **({"config": config} if config else {}))

    def test_apagada_la_equidad_se_lo_da_a_la_que_viene(self):
        self.assertEqual(self.pedir({"EN_RESTAURANTE_KM": None})["ganador"], "Lejos")

    def test_la_que_esta_alli_se_lo_lleva(self):
        r = self.pedir()
        self.assertEqual(r["ganador"], "Alli")
        lejos = next(m for m in r["motos"] if m["id"] == "Lejos")
        self.assertEqual(lejos["motivo"], "en_restaurante")

    def test_si_la_comida_tarda_compiten_todas(self):
        self.assertEqual(self.pedir(listo_min=20)["ganador"], "Lejos")


if __name__ == "__main__":
    unittest.main()
