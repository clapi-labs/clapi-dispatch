"""Margen de despacho según el viaje hasta el restaurante y tiempo en cada parada (#159): la moto
llega antes que la comida con 2 min si está cerca y hasta 4 si está lejos, y, si se configura,
las rutas cuentan lo que se queda en cada parada (por defecto, 0)."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import algoritmo  # noqa: E402

AHORA = 1790712000  # martes 29 de septiembre de 2026, 3:00 p.m. en Cali
RESTAURANTE = [3.3550, -76.5240]
CLIENTE = [3.3649, -76.5204]
# Grados de latitud por metro, al norte del restaurante.
M = 1 / 111_320
# Metros que una moto recorre en un minuto, en línea recta (25 km/h con FACTOR_RUTA 1,3).
METROS_POR_MIN = 25_000 / 60 / 1.3


def moto(id, minutos, paradas=()):
    return {"id": id, "lat": RESTAURANTE[0] + minutos * METROS_POR_MIN * M, "lon": RESTAURANTE[1],
            "sin_senal": False, "entregas": 3, "cuota": 3.0, "disponible_desde_ts": AHORA - 600,
            "paradas": list(paradas)}


def evaluar(motos, listo_min, **extra):
    return algoritmo.evaluar_peticion({
        "ahora": AHORA, "modo": "pico", "multipedido": True, "radio_km": 10,
        "pedido": {"id": 1, "restaurante": RESTAURANTE, "cliente": CLIENTE, "listo_ts": AHORA + listo_min * 60},
        "motos": motos, "tiempos": "haversine", **extra})


class Margen(unittest.TestCase):
    def test_escalones(self):
        self.assertEqual(algoritmo.margen_despacho(3), 2.0)
        self.assertEqual(algoritmo.margen_despacho(5), 2.0)
        self.assertEqual(algoritmo.margen_despacho(7), 3.0)
        self.assertEqual(algoritmo.margen_despacho(10), 3.0)
        self.assertEqual(algoritmo.margen_despacho(12), 4.0)
        self.assertEqual(algoritmo.margen_despacho(40), 4.0)

    def test_cerca_sale_con_2_min_de_margen(self):
        # Comida en 10 min, moto a 3: se despacha en 5 (llega en 8, 2 antes que la comida).
        r = evaluar([moto("Cerca", 3)], listo_min=10)
        self.assertAlmostEqual(r["despacho"]["faltan_min"], 5.0, delta=0.1)

    def test_lejos_sale_con_4_min_de_margen(self):
        # Comida en 20 min, moto a 12: se despacha en 4 (llega en 16, 4 antes que la comida).
        r = evaluar([moto("Lejos", 12)], listo_min=20)
        self.assertAlmostEqual(r["despacho"]["faltan_min"], 4.0, delta=0.1)

    def test_manda_la_que_llega_primero_con_su_margen(self):
        # La de 3 min llega primero: se despacha cuando le toca salir a ella (en 15), con 2 de margen.
        r = evaluar([moto("Cerca", 3), moto("Lejos", 12)], listo_min=20)
        self.assertAlmostEqual(r["despacho"]["faltan_min"], 15.0, delta=0.1)
        self.assertEqual(r["ganador"], "Cerca")

    def test_el_margen_se_puede_cambiar_por_tramo(self):
        r = evaluar([moto("Lejos", 12)], listo_min=20, config={"MARGEN_DESPACHO_MIN": {"largo": 3.0}})
        self.assertAlmostEqual(r["despacho"]["faltan_min"], 5.0, delta=0.1)


class TiempoPorParada(unittest.TestCase):
    def ocupada(self):
        # Al sur del restaurante, con dos entregas que ya lleva más al sur: devolverse a recoger
        # antes de entregarlas las retrasa de más, así que el pedido nuevo va al final.
        m = moto("Ocupada", 0, paradas=[
            {"tipo": "C", "punto": [RESTAURANTE[0] - 0.012, RESTAURANTE[1]], "pedido": 101},
            {"tipo": "C", "punto": [RESTAURANTE[0] - 0.015, RESTAURANTE[1]], "pedido": 102},
        ])
        m["lat"] = RESTAURANTE[0] - 0.008
        return m

    def llegada(self, t_parada):
        r = evaluar([self.ocupada()], listo_min=0, config={"T_PARADA_MIN": t_parada})
        return r["motos"][0]["t_a_min"], r["motos"][0]["secuencia"]

    def test_las_paradas_que_tiene_antes_retrasan_su_llegada(self):
        sin, secuencia = self.llegada(0.0)
        con, _ = self.llegada(2.0)
        self.assertEqual(secuencia, "Entrega #101 → Entrega #102 → Recoge nuevo → Entrega nuevo")
        self.assertAlmostEqual(con - sin, 4.0, delta=0.11)

    def test_la_parada_no_cuenta_como_desvio(self):
        r0 = evaluar([self.ocupada()], listo_min=0, config={"T_PARADA_MIN": 0.0})
        r2 = evaluar([self.ocupada()], listo_min=0, config={"T_PARADA_MIN": 2.0})
        self.assertEqual(r0["motos"][0]["desvio_min"], r2["motos"][0]["desvio_min"])

    def test_esperar_la_comida_y_recogerla_no_se_suman(self):
        # Llega 5 min antes de que la comida esté lista: los 2 min de la parada pasan mientras espera.
        paradas = [{"tipo": "R", "punto": RESTAURANTE, "pedido": 101, "t_listo": 5.0},
                   {"tipo": "C", "punto": CLIENTE, "pedido": 101}]
        llegadas, _ = algoritmo.recorrer(tuple(RESTAURANTE), paradas, algoritmo.tiempo_haversine(), t_parada=2.0)
        directo = algoritmo.tiempo_haversine()(tuple(RESTAURANTE), tuple(CLIENTE))
        self.assertAlmostEqual(llegadas[1], 5.0 + directo, delta=0.01)


if __name__ == "__main__":
    unittest.main()
