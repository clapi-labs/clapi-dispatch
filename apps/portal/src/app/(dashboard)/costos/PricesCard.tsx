"use client";

import { useEffect, useState } from "react";

import type { PriceView } from "@dispatch/shared/db";

import { parsePrice } from "@/lib/price-input";

/** Los precios como llegan por la API: las fechas son texto. */
type Price = Omit<PriceView, "history"> & { history: { value: number; effectiveFrom: string }[] };

const show = (value: number) => value.toLocaleString("es-CO", { maximumFractionDigits: 8 });
const when = (iso: string) => new Date(iso).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23", timeZone: "America/Bogota" });


/**
 * Los precios con que se calculan los costos. Guardar uno agrega una versión
 * que vale desde ese momento: lo que ya pasó no cambia. Por eso se confirma.
 */
export function PricesCard({ onSaved }: { onSaved: () => void }) {
  const [prices, setPrices] = useState<Price[] | null>(null);
  const [editing, setEditing] = useState<{ key: string; text: string; confirm: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/costos/precios", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        setPrices(((await res.json()) as { prices: Price[] }).prices);
      })
      .catch(() => setError("No se pudieron leer los precios."));
  }, []);

  async function save(key: string, value: number) {
    setBusy(true);
    try {
      const res = await fetch("/api/costos/precios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "No se pudo guardar.");
      setPrices(body.prices);
      setEditing(null);
      setError(null);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  function submit(price: Price) {
    if (!editing) return;
    const value = parsePrice(editing.text);
    if (value === null) {
      setError("Escribe solo el número, sin separador de miles: 4000 o 0,0125.");
      return;
    }
    setError(null);
    if (editing.confirm) void save(price.key, value);
    else setEditing({ ...editing, confirm: true });
  }

  return (
    <section className="card flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-sm font-semibold">Precios</h2>
        <p className="text-xs text-ink-3">
          Un cambio vale desde que se guarda y no modifica lo que ya pasó. El primer valor de cada precio también se usa para lo anterior.
        </p>
      </div>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <ul className="flex flex-col">
        {prices?.map((price) => {
          const draft = editing?.key === price.key ? editing : null;
          const last = price.history.at(-1);
          const value = draft ? parsePrice(draft.text) : null;
          return (
            <li key={price.key} className="flex flex-col gap-2 border-t border-line py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="text-sm">{price.unit}</p>
                  <p className="text-xs text-ink-3">
                    {price.key}
                    {last ? ` · guardado el ${when(last.effectiveFrom)}` : ""}
                  </p>
                </div>
                {draft ? (
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submit(price);
                    }}
                  >
                    <input
                      autoFocus
                      inputMode="decimal"
                      aria-label={`Nuevo valor: ${price.unit}`}
                      value={draft.text}
                      onChange={(e) => setEditing({ key: price.key, text: e.target.value, confirm: false })}
                      className="h-9 w-32 rounded-lg bg-sunken px-3 text-right text-sm outline-none focus:ring-2 focus:ring-clapi/30"
                    />
                    <button type="submit" disabled={busy || !draft.text.trim()} className="h-9 rounded-lg bg-clapi px-3 text-xs font-semibold text-white disabled:opacity-40">
                      {draft.confirm && value !== null ? `Confirmar ${show(value)} desde ahora` : "Guardar"}
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className="h-9 rounded-lg px-3 text-xs text-ink-2 can-hover:hover:bg-sunken">
                      Cancelar
                    </button>
                  </form>
                ) : (
                  <>
                    <span className={`text-sm font-medium tabular-nums ${price.value === null ? "text-warn" : ""}`}>
                      {price.value === null ? "Falta" : show(price.value)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditing({ key: price.key, text: "", confirm: false })}
                      className="h-9 rounded-lg bg-clapi-soft px-3 text-xs font-semibold text-clapi-ink can-hover:hover:brightness-95"
                    >
                      {price.value === null ? "Poner" : "Cambiar"}
                    </button>
                  </>
                )}
              </div>
              {price.history.length > 1 ? (
                <details className="text-xs text-ink-2">
                  <summary className="cursor-pointer">Historial</summary>
                  <ul className="mt-1 flex flex-col gap-0.5 pl-4">
                    {price.history.map((version, i) => (
                      <li key={version.effectiveFrom}>
                        {show(version.value)} · {i === 0 ? "desde el principio" : `desde el ${when(version.effectiveFrom)}`}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
