"""La hora prometida al restaurante se cumple (#161): ningún pedido nuevo la empuja, ni la de una
recogida que la moto ya tiene, ni la de un pedido confirmado que todavía espera moto."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import algoritmo  # noqa: E402

AHORA = 1790712000  # martes 29 de septiembre de 2026, 3:00 p.m. en Cali
BASE = (3.3550, -76.5240)
M = 1 / 111_320
# Metros que una moto recorre en un minuto, en línea recta (25 km/h con FACTOR_RUTA 1,3).
METROS_POR_MIN = 25_000 / 60 / 1.3


def punto(norte_min, este_min=0.0):
    """Un punto a tantos minutos de moto al norte (y al este) de BASE."""
    return (BASE[0] + norte_min * METROS_POR_MIN * M, BASE[1] + este_min * METROS_POR_MIN * M)


def moto(id, pos, paradas=()):
    return {"id": id, "lat": pos[0], "lon": pos[1], "sin_senal": False, "entregas": 3, "cuota": 3.0,
            "disponible_desde_ts": 0, "paradas": [dict(p) for p in paradas]}


class RecogidaPrometidaEnLaRuta(unittest.TestCase):
    """La moto ya tiene una recogida prometida: el pedido nuevo no se mete antes si la hace llegar tarde."""

    def ruta(self, prometido):
        recoge = {"tipo": "R", "punto": list(punto(4)), "pedido": 101, "t_listo": 4}
        if prometido is not None:
            recoge["prometido"] = prometido
        paradas = [recoge, {"tipo": "C", "punto": list(punto(8)), "pedido": 101}]
        ev = algoritmo.evaluar([moto("M", punto(0), paradas)], punto(-0.5), punto(-1), 10, 0, modo="pico")
        return ev["motos"][0]["secuencia"]

    def test_sin_promesa_hace_primero_el_nuevo(self):
        self.assertEqual(self.ruta(None), "Recoge nuevo → Entrega nuevo → Recoge #101 → Entrega #101")

    def test_con_promesa_recoge_primero_lo_prometido(self):
        self.assertEqual(self.ruta(5), "Recoge #101 → Entrega #101 → Recoge nuevo → Entrega nuevo")

    def test_si_ya_iba_tarde_no_la_empeora(self):
        # Prometido en 1 min y llega en 4: ya va tarde. El nuevo igual no se mete antes.
        self.assertEqual(self.ruta(1), "Recoge #101 → Entrega #101 → Recoge nuevo → Entrega nuevo")


class PromesaDelPedido(unittest.TestCase):
    def test_compiten_solo_las_que_llegan_a_tiempo(self):
        # En valle la equidad pesa 60 %: Lejos, con menos entregas, ganaría aunque llegue 4 min después.
        cerca, lejos = moto("Cerca", punto(3)), moto("Lejos", punto(7))
        cerca["entregas"], lejos["entregas"] = 6, 0
        sin = algoritmo.evaluar([cerca, lejos], BASE, punto(-3), 10, 0, modo="valle")
        self.assertEqual(sin["ganador"], "Lejos")
        con = algoritmo.evaluar([cerca, lejos], BASE, punto(-3), 10, 0, modo="valle", prometido=5)
        self.assertEqual(con["ganador"], "Cerca")
        self.assertEqual({m["id"]: m["motivo"] for m in con["motos"]}["Lejos"], "promesa")

    def test_si_nadie_llega_a_tiempo_igual_se_asigna_a_la_mejor(self):
        ev = algoritmo.evaluar([moto("Lejos", punto(12))], BASE, punto(-3), 10, 0, modo="pico", prometido=10)
        self.assertEqual(ev["ganador"], "Lejos")


class PedidoPrometidoSinMoto(unittest.TestCase):
    """A está confirmado con hora prometida y espera moto; entra B."""

    reserva = {"pedido": 7, "restaurante": punto(6), "cliente": punto(9), "t_listo": 0, "prometido": 10}

    def evaluar(self, motos, reservas):
        return algoritmo.evaluar(motos, BASE, punto(-3, 3), 10, 0, modo="pico", reservas=reservas)

    def test_b_no_se_lleva_la_unica_moto_que_le_llega_a_tiempo_a_a(self):
        motos = [moto("M", punto(1)), moto("N", punto(-6))]
        self.assertEqual(self.evaluar(motos, ())["ganador"], "M")
        ev = self.evaluar(motos, (self.reserva,))
        self.assertEqual(ev["ganador"], "N")
        self.assertEqual({m["id"]: m["motivo"] for m in ev["motos"]}["M"], "reserva")

    def test_si_otra_tambien_le_llega_a_a_no_frena_a_nadie(self):
        motos = [moto("M", punto(1)), moto("N", punto(-6)), moto("O", punto(7))]
        self.assertEqual(self.evaluar(motos, (self.reserva,))["ganador"], "M")

    def test_si_nadie_le_llegaba_a_a_no_frena_a_nadie(self):
        tarde = dict(self.reserva, prometido=0.5)
        self.assertEqual(self.evaluar([moto("M", punto(1)), moto("N", punto(-6))], (tarde,))["ganador"], "M")

    def test_sin_otra_moto_b_espera(self):
        ev = self.evaluar([moto("M", punto(1))], (self.reserva,))
        self.assertIsNone(ev["ganador"])


class Contrato(unittest.TestCase):
    def test_horas_prometidas_en_la_peticion(self):
        r = algoritmo.evaluar_peticion({
            "ahora": AHORA, "modo": "pico", "multipedido": True, "radio_km": 10, "tiempos": "haversine",
            "pedido": {"id": 2, "restaurante": list(BASE), "cliente": list(punto(-3, 3)), "listo_ts": AHORA},
            "motos": [{**moto("M", punto(1)), "id": "M"}, {**moto("N", punto(-6)), "id": "N"}],
            "reservas": [{"pedido": 7, "restaurante": list(punto(6)), "cliente": list(punto(9)),
                          "listo_ts": AHORA, "prometido_ts": AHORA + 600}],
        })
        self.assertEqual(r["ganador"], "N")


if __name__ == "__main__":
    unittest.main()
