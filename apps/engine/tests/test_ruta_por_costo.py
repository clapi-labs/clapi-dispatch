"""La ruta de una moto se escoge por lo que espera cada cliente, no solo por cuándo termina la última parada.

El caso real es el 20/12/2026: una moto iba a recoger en Salsa y Ají (pedido 1371, entrega a 200 m de ahí,
con calles de por medio) y le entró un pedido de otro restaurante, a 1,3 km de su posición. La ruta que
terminaba 0,2 min antes recogía el nuevo antes de entregar el 1371 y atrasaba a ese cliente 2,9 min con la
comida encima. Los minutos son los que dio el mapa de calles ese día, para que la prueba no dependa del mapa.
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import algoritmo  # noqa: E402

POS = (3.37099, -76.52016)  # la moto, a 200 m del restaurante del pedido nuevo
A = (3.36104, -76.51602)  # restaurante del pedido que ya llevaba (listo en 6 min)
C = (3.35957, -76.51720)  # entrega de ese pedido
B = (3.37107, -76.51846)  # restaurante del pedido nuevo (listo en 8,6 min)
D = (3.38098, -76.53054)  # entrega del pedido nuevo

MINUTOS = {
    (POS, A): 5.61, (POS, C): 4.85, (POS, B): 1.26, (POS, D): 5.13,
    (A, POS): 4.73, (A, C): 7.52, (A, B): 4.28, (A, D): 9.59,
    (C, POS): 5.98, (C, A): 1.26, (C, B): 5.53, (C, D): 10.89,
    (B, POS): 0.45, (B, A): 5.89, (B, C): 5.12, (B, D): 7.46,
    (D, POS): 6.31, (D, A): 10.55, (D, C): 9.79, (D, B): 6.49,
}


def tiempo(a, b):
    return MINUTOS[(tuple(a), tuple(b))]


def paradas_1371():
    return [{"tipo": "R", "punto": A, "pedido": 1371, "t_listo": 6.02, "prometido": 11.0},
            {"tipo": "C", "punto": C, "pedido": 1371}]


def ruta(config=None):
    c = algoritmo.configurar(config)
    return algoritmo.mejor_insercion(POS, paradas_1371(), B, D, 8.62, tiempo, c, demanda="baja")


class RutaPorCosto(unittest.TestCase):
    def test_entrega_primero_al_cliente_que_ya_va_en_la_ruta(self):
        r = ruta()
        self.assertEqual(r["secuencia"], "Recoge #1371 → Entrega #1371 → Recoge nuevo → Entrega nuevo")
        self.assertEqual(r["retraso_a_bordo_min"], 0.0)

    def test_solo_por_la_hora_final_pasaba_a_atrasar_al_cliente(self):
        # Con un peso enorme se vuelve a elegir solo la que termina antes (2026.12.8).
        # Sin la regla del pedido cercano (2026.12.11), que aquí también entregaría primero el 1371.
        r = ruta({"PESO_FIN_RUTA": 1e9, "CERCANO_KM": None})
        self.assertEqual(r["secuencia"], "Recoge #1371 → Recoge nuevo → Entrega #1371 → Entrega nuevo")
        self.assertAlmostEqual(r["retraso_a_bordo_min"], 2.9, places=1)

    def test_una_moto_libre_no_cambia(self):
        c = algoritmo.configurar()
        con = algoritmo.mejor_insercion(POS, [], B, D, 8.62, tiempo, c, demanda="baja")
        sin = algoritmo.mejor_insercion(POS, [], B, D, 8.62, tiempo, algoritmo.configurar({"PESO_FIN_RUTA": 1e9}), demanda="baja")
        self.assertEqual(con["secuencia"], "Recoge nuevo → Entrega nuevo")
        self.assertEqual(con["secuencia"], sin["secuencia"])

    def test_costo_es_la_suma_de_entregas_mas_el_fin(self):
        secuencia = [{"tipo": "R"}, {"tipo": "C"}, {"tipo": "B"}, {"tipo": "C"}]
        llegadas = [2.0, 5.0, 9.0, 12.0]
        c = algoritmo.configurar({"PESO_FIN_RUTA": 2.0})
        self.assertAlmostEqual(algoritmo.costo_ruta(secuencia, llegadas, c), 5.0 + 12.0 + 2.0 * 12.0)

    def test_con_el_mismo_costo_gana_la_que_termina_antes(self):
        actual = {"costo": 20.0, "fin": 10.0}
        self.assertTrue(algoritmo.mejora_ruta(20.0, 9.0, actual))
        self.assertFalse(algoritmo.mejora_ruta(20.0, 10.0, actual))
        self.assertFalse(algoritmo.mejora_ruta(20.0, 11.0, actual))
        self.assertTrue(algoritmo.mejora_ruta(19.0, 15.0, actual))

    def test_el_peso_se_cambia_en_config(self):
        self.assertEqual(algoritmo.configurar({"PESO_FIN_RUTA": 5})["PESO_FIN_RUTA"], 5)


if __name__ == "__main__":
    unittest.main()
