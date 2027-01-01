"""Reasignar solo cuando otra moto es claramente mejor (docs/ALGORITMO.md, «Reasignación»)."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from reasignacion import reasignar_peticion  # noqa: E402

AHORA = 1_800_000_000
REST = [3.3700, -76.5200]
CLIENTE = [3.3650, -76.5220]
LEJOS = [3.3950, -76.5400]


def ts(minutos):
    return AHORA + round(minutos * 60)


def stop(tipo, punto, pedido, **extra):
    return {"tipo": tipo, "punto": punto, "pedido": pedido, **extra}


def moto(id_, punto, paradas=(), **extra):
    return {"id": id_, "lat": punto[0], "lon": punto[1], "sin_senal": False, "entregas": 1, "cuota": 1,
            "disponible_desde_ts": AHORA, "paradas": list(paradas), "pendientes": [], "admin": False, **extra}


# Va a entregar lejos y vuelve: llega a la recogida unos 20 min tarde.
CARGADA = [stop("C", LEJOS, 90, recogido_ts=ts(-5))]
RUTA = CARGADA + [stop("R", REST, 1, listo_ts=ts(0), prometido_ts=ts(0), restaurante_id=7), stop("C", CLIENTE, 1)]


def pedir(otras, prometido=0, listo=0, ruta=RUTA, actual_extra=None, **extra):
    return reasignar_peticion({
        "ahora": AHORA, "modo": "pico", "demanda": "alta", "nivel": "alta", "multipedido": True, "radio_km": 4,
        "pedido": {"id": 1, "restaurante": REST, "cliente": CLIENTE, "listo_ts": ts(listo), "prometido_ts": ts(prometido), "restaurante_id": 7},
        "motos": [moto("A", [3.3720, -76.5210], CARGADA, **(actual_extra or {})), *otras],
        "actual": {"id": "A", "paradas": ruta}, "tiempos": "haversine", **extra})


class Reasignacion(unittest.TestCase):
    def test_libre_cerca_se_lo_lleva(self):
        r = pedir([moto("B", [3.3710, -76.5200])])
        self.assertGreater(r["actual"]["atraso_min"], 15)
        self.assertTrue(r["cambiar"], r)
        self.assertEqual(r["evaluacion"]["ganador"], "B")
        self.assertEqual([(p["tipo"], p["pedido"]) for p in r["evaluacion"]["plan"]], [("R", None), ("C", None)])

    def test_si_la_actual_llega_a_tiempo_no_se_toca(self):
        self.assertEqual(pedir([moto("B", REST)], prometido=30)["motivo"], "a_tiempo")

    def test_la_que_ya_va_a_ese_restaurante_y_le_queda_de_camino(self):
        suyas = [stop("R", REST, 50, listo_ts=ts(0), prometido_ts=ts(5), restaurante_id=7), stop("C", [3.3560, -76.5195], 50)]
        r = pedir([moto("G", [3.3715, -76.5200], suyas)])
        self.assertTrue(r["cambiar"], r)
        self.assertEqual(r["candidatas"][0]["por"], "mismo_restaurante")
        self.assertLessEqual(r["candidatas"][0]["retraso_min"], 5)

    def test_llena_no_recibe(self):
        suyas = [stop("R", REST, 50, restaurante_id=7), stop("C", CLIENTE, 50), stop("C", CLIENTE, 51), stop("C", CLIENTE, 52)]
        r = pedir([moto("G", [3.3715, -76.5200], suyas)])
        self.assertFalse(r["cambiar"])
        self.assertEqual(r["candidatas"][0]["motivo"], "capacidad")

    def test_ocupada_que_no_va_a_ese_restaurante_no_compite(self):
        r = pedir([moto("G", REST, [stop("C", CLIENTE, 50)])])
        self.assertEqual((r["cambiar"], r["candidatas"]), (False, []))

    def test_no_le_dana_la_promesa_de_otra_recogida(self):
        # Tiene otra recogida prometida justo después: meter la entrega nueva antes la haría llegar tarde,
        # y dejarla para el final desvía demasiado.
        otro = [3.3850, -76.5150]
        suyas = [stop("R", REST, 50, listo_ts=ts(0), restaurante_id=7), stop("R", otro, 51, listo_ts=ts(0), prometido_ts=ts(5), restaurante_id=8),
                 stop("C", [3.3900, -76.5130], 50), stop("C", [3.3910, -76.5130], 51)]
        self.assertFalse(pedir([moto("G", REST, suyas)])["cambiar"])

    def test_libre_pero_poca_mejora(self):
        r = pedir([moto("B", [3.3950, -76.5050])], ruta=RUTA, reglas={"MEJORA_MIN": 19})
        self.assertFalse(r["cambiar"])
        self.assertEqual(r["candidatas"][0]["motivo"], "poca_mejora")

    def test_la_comida_sin_estar_lista_no_cuenta_como_mejora(self):
        r = pedir([moto("B", REST)], prometido=0, listo=25)
        self.assertFalse(r["cambiar"])

    def test_la_libre_reservada_para_otro_pedido_no_se_toca(self):
        reserva = {"pedido": 2, "restaurante": REST, "cliente": CLIENTE, "listo_ts": ts(0), "prometido_ts": ts(5)}
        r = pedir([moto("B", REST)], reservas=[reserva])
        self.assertFalse(r["cambiar"])
        self.assertEqual(r["candidatas"][0]["motivo"], "reservada")

    def test_sin_gps_de_la_actual_o_ya_recogido_no_se_decide(self):
        self.assertEqual(pedir([moto("B", REST)], actual_extra={"sin_senal": True})["motivo"], "sin_senal")
        self.assertEqual(pedir([moto("B", REST)], ruta=RUTA[2:])["motivo"], "ya_recogido")

    def test_la_promesa_vencida_sigue_sumando(self):
        a, b = pedir([], prometido=0), pedir([], prometido=-10)
        self.assertAlmostEqual(b["actual"]["atraso_min"] - a["actual"]["atraso_min"], 10, places=1)


if __name__ == "__main__":
    unittest.main()
