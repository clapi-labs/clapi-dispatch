"use client";

import { Check, Send } from "lucide-react";
import { useEffect, useState } from "react";

/**
 * La hora a la que el bot manda solo el reporte del día a cada domiciliario
 * (con la jornada que cerró esa madrugada). Se aplica en el siguiente minuto.
 */
export function CourierReportHourCard() {
  const [saved, setSaved] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    fetch("/api/settlement/day-report", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { sendAt: string }) => {
        setSaved(body.sendAt);
        setValue(body.sendAt);
      })
      .catch(() => setError("No se pudo leer la hora del reporte. Recarga la página."));
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/settlement/day-report", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sendAt: value }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const body = await res?.json().catch(() => null);
      setError(body?.error ?? "No se pudo guardar. Intenta de nuevo.");
      return;
    }
    const body = (await res.json()) as { sendAt: string };
    setSaved(body.sendAt);
    setValue(body.sendAt);
    setDone(true);
    setTimeout(() => setDone(false), 3000);
  }

  return (
    <section className="card flex flex-col gap-3 p-4 sm:p-5">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <Send size={16} className="text-clapi" /> Reporte a domiciliarios
      </p>
      <div className="grid grid-cols-[1fr_auto] items-end gap-3 sm:max-w-sm">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-ink-2">Se envía cada día a las</span>
          <input
            type="time"
            value={value}
            min="02:00"
            disabled={saved === null}
            onChange={(e) => setValue(e.target.value)}
            className="ease-ui h-11 w-full min-w-0 rounded-xl bg-sunken px-3 text-sm outline-none focus:ring-2 focus:ring-clapi/40 disabled:opacity-60"
          />
        </label>
        <button
          type="button"
          onClick={save}
          disabled={saved === null || value === saved || !value || busy}
          className="ease-ui flex h-11 items-center justify-center rounded-xl bg-clapi px-5 text-sm font-semibold text-white shadow-sm disabled:opacity-40"
        >
          {busy ? "Guardando…" : "Guardar"}
        </button>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {done && (
        <p className="flex items-center gap-1.5 text-sm text-ok">
          <Check size={16} /> Hora guardada
        </p>
      )}
    </section>
  );
}
