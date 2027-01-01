"""POST /reasignar: ¿otra moto lo recoge claramente antes? (docs/ALGORITMO.md, «Reasignación»)

Un pedido que ya tiene moto se cambia solo si la que lo lleva va a llegar muy tarde a recogerlo y hay
otra claramente mejor: libre, o que ya va a recoger a ese mismo restaurante. La hora de la moto actual
sale de su ruta completa (lo que tiene que hacer antes también cuenta). Aquí solo se decide con la foto
del momento; que el atraso se mantenga y que un pedido no cambie dos veces lo cuida el bot.
"""

import algoritmo

REGLAS = {
    "ATRASO_MIN": 15.0,    # cuánto después de lo prometido llegaría la moto actual
    "MEJORA_MIN": 10.0,    # cuánto antes tiene que llegar la otra
    "DESVIO_MAX_MIN": 5.0,   # lo más que se desvía la que ya va a ese restaurante
    "RETRASO_MAX_MIN": 5.0,  # lo más que se atrasa cualquier entrega que ya lleva
    # La que ya va a ese restaurante recoge los dos en la misma parada: cuesta mucho menos que mover una
    # libre, así que se puede decidir antes, mientras todavía tiene cupo (A-44, 29/12).
    "ATRASO_MISMO_MIN": 10.0,
    "MEJORA_MISMO_MIN": 8.0,
}


def reasignar_peticion(peticion):
    """La petición es la de /evaluar (las motos sin las paradas de este pedido) más
    `actual`: {"id": moto que lo tiene, "paradas": su ruta con este pedido incluido}.

    Devuelve {cambiar, motivo, actual, candidatas, evaluacion}. `evaluacion`, solo si se cambia, es la
    respuesta de /evaluar con la moto nueva: el plan se guarda igual que en una asignación.
    """
    r = {**REGLAS, **(peticion.get("reglas") or {})}
    desconocidas = set(r) - set(REGLAS)
    if desconocidas:
        raise ValueError(f"Regla desconocida: {sorted(desconocidas)[0]}")
    ajustes = {**(peticion.get("config") or {}), "R_MAX_MIN": r["RETRASO_MAX_MIN"]}
    c = algoritmo.configurar(ajustes)
    ahora = float(peticion["ahora"])
    pedido, actual = peticion["pedido"], peticion["actual"]

    def resultado(motivo, info=None, candidatas=(), evaluacion=None):
        return {"engine_version": algoritmo.ENGINE_VERSION, "cambiar": evaluacion is not None, "motivo": motivo,
                "actual": info, "candidatas": list(candidatas), "evaluacion": evaluacion}

    if pedido.get("prometido_ts") is None:
        return resultado("sin_promesa")
    # Con signo: si la hora prometida ya pasó, el atraso sigue creciendo.
    prometido = (pedido["prometido_ts"] - ahora) / 60
    t_listo = max(0.0, (pedido["listo_ts"] - ahora) / 60)
    restaurante, cliente = tuple(pedido["restaurante"]), tuple(pedido["cliente"])

    def con_minutos(p):
        q = dict(p)
        for ts, clave in (("listo_ts", "t_listo"), ("prometido_ts", "prometido")):
            if p.get(ts) is not None:
                q[clave] = max(0.0, (p[ts] - ahora) / 60)
        if p.get("recogido_ts") is not None:
            q["recogido"] = (p["recogido_ts"] - ahora) / 60
        return q

    motos = [dict(m, paradas=[con_minutos(p) for p in m.get("paradas", [])]) for m in peticion["motos"]]
    suya = next((m for m in motos if m["id"] == actual["id"]), None)
    if suya is None or suya["sin_senal"]:
        return resultado("sin_senal")  # sin saber dónde está no se puede decir que va tarde
    ruta_suya = [con_minutos(p) for p in actual["paradas"]]
    k = next((i for i, p in enumerate(ruta_suya) if p["tipo"] == "R" and p["pedido"] == pedido["id"]), None)
    if k is None:
        return resultado("ya_recogido")

    radio_km = float(peticion["radio_km"])
    # La actual se mide aunque esté lejos del restaurante; por eso va con su ruta y sin el filtro del radio.
    medir = [dict(m, paradas=ruta_suya) if m is suya else m for m in motos]
    tiempo, _ = algoritmo.medir_tiempos(peticion.get("tiempos", "haversine"), medir, restaurante, cliente,
                                        max(radio_km, 50.0), c)
    pos = (suya["lat"], suya["lon"])
    llega = algoritmo.recorrer(pos, ruta_suya, tiempo, c["T_PARADA_MIN"])[0][k]
    # Lo que importa es cuándo sale la comida: llegar antes de que esté lista no gana nada.
    recoge = max(llega, t_listo)
    atraso = recoge - prometido
    info = {"id": actual["id"], "t_a_min": round(llega, 1), "atraso_min": round(atraso, 1)}
    if algoritmo.haversine_km(pos, restaurante) <= c["EN_RESTAURANTE_KM"]:
        return resultado("en_restaurante", info)
    if atraso < min(r["ATRASO_MIN"], r["ATRASO_MISMO_MIN"]):
        return resultado("a_tiempo", info)

    nivel = peticion.get("nivel")
    modo = peticion.get("modo") or "valle"
    maximo = c["REGLAS_NIVEL"][nivel]["max_pedidos"] if nivel else c["MAX_PEDIDOS"][modo]
    demanda = peticion.get("demanda") or algoritmo.DEMANDA_DEL_MODO[modo]
    # La que ya está comprometida, en el papel, con un pedido que espera moto no se toca.
    comprometidas = set()
    reservas = [{"pedido": a["pedido"], "restaurante": tuple(a["restaurante"]), "cliente": tuple(a["cliente"]),
                 "t_listo": max(0.0, (a["listo_ts"] - ahora) / 60), "prometido": max(0.0, (a["prometido_ts"] - ahora) / 60),
                 "restaurante_id": a.get("restaurante_id")} for a in peticion.get("reservas") or ()]
    if reservas:
        apartadas, _ = algoritmo.reservar(motos, reservas, radio_km, maximo, bool(peticion["multipedido"]), tiempo, c, demanda)
        comprometidas = {m["id"] for m in apartadas if any(p.get("reservado") for p in m["paradas"])}

    aqui = {"punto": restaurante, "restaurante_id": pedido.get("restaurante_id")}
    candidatas, sirven = [], []
    for m in motos:
        if m is suya:
            continue
        libre = not m["paradas"]
        mismo = any(p["tipo"] == "R" and algoritmo.mismo_lugar(p, aqui, c) for p in m["paradas"])
        if not (libre or mismo):
            continue
        x = {"id": m["id"], "por": "libre" if libre else "mismo_restaurante", "motivo": None}
        candidatas.append(x)
        no = algoritmo.puede_llevar(m, radio_km, maximo, bool(peticion["multipedido"]), restaurante)
        if no or m["id"] in comprometidas:
            x["motivo"] = no or "reservada"
            continue
        # Sin canje y sin mover el orden de lo suyo: el cambio no le desarma la ruta.
        ruta = algoritmo.mejor_insercion((m["lat"], m["lon"]), m["paradas"], restaurante, cliente, t_listo, tiempo, c,
                                         demanda=demanda, restaurante_id=pedido.get("restaurante_id"), canje=False)
        if ruta is None:
            x["motivo"] = "retraso"
            continue
        gana = recoge - max(ruta["t_a"], t_listo)
        x.update(t_a_min=round(ruta["t_a"], 1), mejora_min=round(gana, 1), secuencia=ruta["secuencia"],
                 desvio_min=0.0 if libre else round(ruta["desvio_min"], 1),
                 retraso_min=round(max(0.0, ruta["retraso_actual_min"]), 1))
        if atraso < r["ATRASO_MIN" if libre else "ATRASO_MISMO_MIN"]:
            x["motivo"] = "poco_atraso"
        elif gana < r["MEJORA_MIN" if libre else "MEJORA_MISMO_MIN"]:
            x["motivo"] = "poca_mejora"
        elif x["desvio_min"] > r["DESVIO_MAX_MIN"]:
            x["motivo"] = "desvio"
        else:
            sirven.append((-gana, x["desvio_min"], x["retraso_min"], m["id"], x, ruta))
    if not sirven:
        return resultado("sin_otra_mejor", info, candidatas)

    x, ruta = min(sirven, key=lambda s: s[:4])[4:]
    nueva = next(m for m in peticion["motos"] if m["id"] == x["id"])
    evaluacion = algoritmo.evaluar_peticion({k: v for k, v in peticion.items() if k not in ("actual", "reglas", "reservas")}
                                            | {"motos": [nueva], "config": ajustes})
    # El plan es el que se midió aquí, sin reordenarle lo suyo.
    evaluacion["ganador"] = nueva["id"]
    evaluacion["plan"] = [{k: p[k] for k in ("tipo", "punto", "pedido", "motivo", "restaurante_id", "listo_ts") if p.get(k) is not None
                           or k == "pedido"} for p in ruta["plan"]]
    evaluacion["explicacion"] = (f"Reasignado de {actual['id']} a {nueva['id']}: la primera llegaba {atraso:.0f} min después de lo "
                                 f"prometido y esta lo recoge {x['mejora_min']:.0f} min antes")
    return resultado("cambiar", info, candidatas, evaluacion)
