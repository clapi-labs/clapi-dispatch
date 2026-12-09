"use client";

import { Check, CreditCard } from "lucide-react";
import { useEffect, useState } from "react";

/**
 * El recargo por datáfono (docs/INTERVENCION-MANUAL.md, «Ajustes en las
 * cuentas»): lo que el restaurante le paga de más a la moto cuando el cliente
 * paga con tarjeta. Se guarda aparte de la tabla por km y aplica a las entregas
 * desde que se guarda.
 */
export function DatafonoSurchargeCard() {
  const [saved, setSaved] = useState<number | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/settlement/config", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { datafonoSurcharge: number }) => {
        setSaved(body.datafonoSurcharge);
        setValue(String(body.datafonoSurcharge));
      })
      .catch(() => setError("No se pudo cargar el recargo."));
  }, []);

  const pesos = value === "" ? null : Number(value);
  const dirty = saved !== null && pesos !== saved;

  async function save() {
    if (pesos === null) return setError("Escribe el valor (0 si no se cobra).");
    setBusy(true);
    setError(null);
    const res = await fetch("/api/settlement/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ datafonoSurcharge: pesos }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError("No se pudo guardar. Intenta de nuevo.");
    setSaved(pesos);
    setDone(true);
    setTimeout(() => setDone(false), 2000);
  }

  return (
    <section className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-5 py-4 text-sm font-semibold">
        <CreditCard size={16} className="text-clapi" /> Recargo por datáfono
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-xs leading-snug text-ink-3">
          Cuando el cliente paga con datáfono, el restaurante le paga esto de más a la moto. Se suma solo al entregar y cuenta en Finanzas; el restaurante no lo ve en el
          chat. 0 lo apaga.
        </p>
        <div className="flex items-center gap-2">
          <label className="ease-ui flex h-10 w-36 items-center gap-1 rounded-lg bg-sunken px-3 focus-within:ring-2 focus-within:ring-clapi/30">
            <span className="text-xs text-ink-3">$</span>
            <input
              inputMode="numeric"
              value={value ? Number(value).toLocaleString("es-CO") : ""}
              onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))}
              placeholder="0"
              aria-label="Recargo por datáfono"
              className="w-full bg-transparent text-right font-semibold tabular-nums outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!dirty || busy}
            className="ease-ui flex h-10 items-center gap-1.5 rounded-xl bg-clapi px-4 text-sm font-semibold text-white disabled:opacity-40"
          >
            {done ? <Check size={15} /> : null}
            {busy ? "Guardando…" : done ? "Guardado" : "Guardar"}
          </button>
        </div>
        {error && <p className="text-xs font-medium text-danger">{error}</p>}
      </div>
    </section>
  );
}
