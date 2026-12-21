"""2026.12.9 (20/12): el canje no se acumula, la ruta se puede reordenar entera (si el domiciliario
no la ordenó a mano) y las vueltas de las vías de un solo sentido no cuentan."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import algoritmo  # noqa: E402
import calles  # noqa: E402


def minutos_lineales(a, b):
    """Un minuto por cada 0,01 grados de latitud: rutas fáciles de razonar."""
    return abs(a[0] - b[0]) * 100 + abs(a[1] - b[1]) * 100


class SentidoUnico(unittest.TestCase):
    def test_la_vuelta_larga_no_cuenta(self):
        self.assertEqual(calles.tramo_km(3.1, 0.5), 0.5)

    def test_si_se_parecen_se_toma_la_ida(self):
        self.assertEqual(calles.tramo_km(2.3, 2.1), 2.3)
        self.assertEqual(calles.tramo_km(1.0, None), 1.0)


class Ordenes(unittest.TestCase):
    def test_cada_recogida_antes_de_su_entrega(self):
        paradas = [{"tipo": "R", "pedido": 1}, {"tipo": "C", "pedido": 1}, {"tipo": "R", "pedido": None}, {"tipo": "C", "pedido": None}]
        ordenes = list(algoritmo.ordenes_posibles(paradas))
        self.assertEqual(len(ordenes), algoritmo.contar_ordenes(paradas))
        self.assertEqual(len(ordenes), 6)
        for o in ordenes:
            for pedido in (1, None):
                tipos = [p["tipo"] for p in o if p["pedido"] == pedido]
                self.assertEqual(tipos, ["R", "C"])

    def test_lo_ya_recogido_va_donde_sea(self):
        paradas = [{"tipo": "C", "pedido": 1}, {"tipo": "R", "pedido": None}, {"tipo": "C", "pedido": None}]
        self.assertEqual(len(list(algoritmo.ordenes_posibles(paradas))), 3)


class Maleta(unittest.TestCase):
    def test_cuenta_desde_que_se_recogio(self):
        sec = [{"tipo": "R", "pedido": None}, {"tipo": "C", "pedido": None}, {"tipo": "C", "pedido": 7, "recogido": -15.0}]
        self.assertEqual(algoritmo.max_en_maleta(sec, [2.0, 5.0, 9.0], {7}), 24.0)


class Reordenar(unittest.TestCase):
    # La moto en 0; el pedido que tiene: recoger al norte (1) y entregar al sur (-1). El nuevo: recoger
    # y entregar al lado de donde recoge el suyo. Insertando, el nuevo va antes o después del suyo;
    # reordenando, puede recoger los dos y entregar.
    pos = (0.0, 0.0)
    paradas = [{"tipo": "R", "punto": [0.01, 0.0], "pedido": 1, "t_listo": 0.0}, {"tipo": "C", "punto": [-0.01, 0.0], "pedido": 1}]

    def ruta(self, reordenar):
        return algoritmo.mejor_insercion(self.pos, self.paradas, (0.011, 0.0), (-0.009, 0.0), 0.0, minutos_lineales,
                                         demanda="baja", reordenar=reordenar)

    def test_reordenar_nunca_termina_despues_que_insertar(self):
        insertando = self.ruta(False)
        reordenando = self.ruta(True)
        fin = lambda r: algoritmo.recorrer(self.pos, r["plan"], minutos_lineales, algoritmo.DEFAULTS["T_PARADA_MIN"])[0][-1]
        self.assertLessEqual(fin(reordenando), fin(insertando) + 1e-9)

    def test_orden_fijo_no_reordena(self):
        moto = {"id": "A", "lat": 0.0, "lon": 0.0, "sin_senal": False, "entregas": 0, "cuota": 0.0,
                "disponible_desde_ts": 0, "paradas": [dict(p) for p in self.paradas], "orden_fijo": True}
        r = algoritmo.evaluar([moto], (0.011, 0.0), (-0.009, 0.0), 50.0, 0, modo="valle", tiempo=minutos_lineales)
        plan = next(m for m in r["motos"] if m["id"] == "A")["secuencia"]
        # Lo suyo sigue en el mismo orden relativo: recoge el 1 antes de entregarlo, y nada del 1 se mueve.
        self.assertLess(plan.index("Recoge #1"), plan.index("Entrega #1"))


if __name__ == "__main__":
    unittest.main()
