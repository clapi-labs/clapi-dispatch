"""Reglas por nivel de demanda (docs/ALGORITMO.md, «Asignación por nivel»): con una moto libre que
llega a tiempo, la ocupada solo si le queda de camino; en muy alta, la ocupada que no lo tiene de
camino solo si está por terminar; y lo que va en la maleta no se alarga más allá del tope."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import algoritmo  # noqa: E402

AHORA = 1790712000  # martes 29 de septiembre de 2026, 3:00 p.m. en Cali
RESTAURANTE = [3.3550, -76.5240]
# Grados por metro.
M = 1 / 111_320
# Metros que una moto recorre en un minuto, en línea recta (25 km/h con FACTOR_RUTA 1,3).
METROS_POR_MIN = 25_000 / 60 / 1.3


def punto(norte_min, este_min=0.0):
    """Un punto a tantos minutos de moto al norte y al este del restaurante."""
    return [RESTAURANTE[0] + norte_min * METROS_POR_MIN * M, RESTAURANTE[1] + este_min * METROS_POR_MIN * M]


CLIENTE = punto(6)


def moto(id, norte_min, paradas=(), este_min=0.0):
    lat, lon = punto(norte_min, este_min)
    return {"id": id, "lat": lat, "lon": lon, "sin_senal": False, "entregas": 3, "cuota": 3.0,
            "disponible_desde_ts": AHORA - 600, "paradas": list(paradas)}


def entrega(pedido, norte_min, este_min=0.0, recogido_hace_min=None):
    p = {"tipo": "C", "punto": punto(norte_min, este_min), "pedido": pedido}
    if recogido_hace_min is not None:
        p["recogido_ts"] = AHORA - recogido_hace_min * 60
    return p


def evaluar(motos, nivel, listo_min=0, cliente=CLIENTE, config=None):
    peticion = {
        "ahora": AHORA, "modo": "pico" if nivel in ("alta", "muy_alta") else "valle",
        "nivel": nivel, "multipedido": True, "radio_km": 10,
        "pedido": {"id": 1, "restaurante": RESTAURANTE, "cliente": cliente, "listo_ts": AHORA + listo_min * 60},
        "motos": motos, "tiempos": "haversine"}
    if config:
        peticion["config"] = config
    return algoritmo.evaluar_peticion(peticion)


def motivo(r, id):
    return next(m["motivo"] for m in r["motos"] if m["id"] == id)


class LibrePrimero(unittest.TestCase):
    def test_baja_gana_la_libre_aunque_la_ocupada_pase_mas_cerca(self):
        # La ocupada está en el restaurante y va a entregar al oeste (desvío grande hacia el cliente
        # del norte); la libre está a 4 min. Hoy (sin nivel) gana la ocupada; con nivel, la libre.
        ocupada = moto("Ocupada", 0, [entrega(9, 0, -5)])
        libre = moto("Libre", 4, este_min=1)
        self.assertEqual(evaluar([ocupada, libre], None)["ganador"], "Ocupada")
        r = evaluar([ocupada, libre], "baja", listo_min=5)
        self.assertEqual(r["ganador"], "Libre")
        self.assertEqual(motivo(r, "Ocupada"), "hay_libre")

    def test_baja_la_ocupada_si_le_queda_de_camino(self):
        # Va a entregar al lado del cliente nuevo y la comida ya está: casi sin desvío ni retraso.
        # Ruta directa, se permite. (Si tuviera que esperar la comida, le retrasaría lo que lleva.)
        ocupada = moto("Ocupada", 0, [entrega(9, 6.3)])
        r = evaluar([ocupada, moto("Libre", 4, este_min=1)], "baja")
        ocupada_r = next(m for m in r["motos"] if m["id"] == "Ocupada")
        self.assertTrue(ocupada_r["elegible"])

    def test_sin_libre_a_tiempo_la_ocupada_puede(self):
        # La única libre está a 20 min: la comida la esperaría de más. Entra la ocupada.
        ocupada = moto("Ocupada", 0, [entrega(9, 0, -5)])
        r = evaluar([ocupada, moto("Lejos", 20)], "normal")
        self.assertEqual(r["ganador"], "Ocupada")

    def test_baja_un_tercero_de_camino_sin_otra_libre(self):
        # Dos entregas por el mismo lado y el tercero también: ruta directa, no se prohíbe.
        cargada = moto("Cargada", 0, [entrega(8, 6.2), entrega(9, 6.1)])
        self.assertEqual(evaluar([cargada], "baja")["ganador"], "Cargada")


class MuyAlta(unittest.TestCase):
    def test_la_ocupada_lejos_de_terminar_no_lo_toma_y_espera_en_el_restaurante(self):
        # Le faltan ~15 min de ruta y el pedido no le queda de camino.
        ocupada = moto("Ocupada", 0, [entrega(9, 0, -15)])
        r = evaluar([ocupada], "muy_alta")
        self.assertIsNone(r["ganador"])
        self.assertEqual(motivo(r, "Ocupada"), "muy_alta")
        # El restaurante igual sabe en cuánto llegaría la que se desocupa.
        self.assertIsNotNone(r["llegada_sin_cupo_min"])

    def test_la_que_esta_por_terminar_si(self):
        ocupada = moto("Ocupada", 0, [entrega(9, 0, -2)])
        self.assertEqual(evaluar([ocupada], "muy_alta")["ganador"], "Ocupada")

    def test_de_camino_arma_el_lote(self):
        # Lejos de terminar, pero el pedido nuevo va para el mismo lado: entra.
        ocupada = moto("Ocupada", 0, [entrega(9, 12)])
        r = evaluar([ocupada], "muy_alta", cliente=punto(11))
        self.assertEqual(r["ganador"], "Ocupada")

    def test_cupo_de_tres(self):
        # Como el cupo general desde el 13/12: con 4 una moto llegó a cargar de más.
        cargada = moto("Cargada", 0, [entrega(8, 6.1), entrega(9, 6.2), entrega(10, 6.3)])
        self.assertEqual(motivo(evaluar([cargada], "muy_alta"), "Cargada"), "capacidad")


class Maleta(unittest.TestCase):
    def test_no_alarga_la_maleta_mas_alla_del_tope(self):
        # Recogido hace 33 min, la entrega es en 3: recoger antes el pedido nuevo la pasaría de 35.
        # Lo puede tomar, pero después de entregar lo que lleva.
        ocupada = moto("Ocupada", 0, [entrega(9, 0, -3, recogido_hace_min=33)])
        r = evaluar([ocupada], "alta", config={"MALETA_MAX_MIN": 35.0})
        self.assertTrue(r["motos"][0]["secuencia"].startswith("Entrega #9"))

    def test_con_tiempo_de_sobra_si(self):
        ocupada = moto("Ocupada", 0, [entrega(9, 6.2, recogido_hace_min=2)])
        self.assertEqual(evaluar([ocupada], "alta", config={"MALETA_MAX_MIN": 35.0})["ganador"], "Ocupada")

    def test_por_defecto_sin_tope(self):
        ocupada = moto("Ocupada", 0, [entrega(9, 0, -3, recogido_hace_min=33)])
        r = evaluar([ocupada], "alta")
        self.assertTrue(r["motos"][0]["secuencia"].startswith("Recoge nuevo"))


class SinNivel(unittest.TestCase):
    def test_nivel_desconocido(self):
        with self.assertRaises(ValueError):
            evaluar([moto("A", 1)], "altisima")


if __name__ == "__main__":
    unittest.main()
