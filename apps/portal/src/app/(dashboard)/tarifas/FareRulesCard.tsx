"use client";

import { ArrowRight, Pencil, Plus, Split, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { formatCOP } from "@/lib/format";

/** Una regla como la devuelve `/api/fares/reglas` (`FareRuleView`). */
export type FareRuleItem = {
  id: number;
  name: string;
  price: number;
  restaurantIds: number[];
  zoneIds: number[];
  restaurants: { id: number; name: string }[];
  zones: { id: number; name: string }[];
};

type Option = { id: number; name: string; note?: string };

/** Lo que se está editando: `id` null es una regla nueva. */
type Draft = { id: number | null; restaurantIds: number[]; zoneIds: number[]; price: string };

/** Una lista para marcar varios, con buscador. */
function Picker({ label, options, selected, onChange }: { label: string; options: Option[]; selected: number[]; onChange: (ids: number[]) => void }) {
  const [query, setQuery] = useState("");
  const words = query
    .toLocaleLowerCase("es")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/\s+/)
    .filter(Boolean);
  const plain = (s: string) =>
    s
      .toLocaleLowerCase("es")
      .normalize("NFD")
      .replace(/\p{M}/gu, "");
  const shown = options.filter((o) => words.every((w) => plain(o.name).includes(w)));
  const toggle = (id: number) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold text-ink-2">{label}</span>
        <span className="text-ink-3">{selected.length ? `${selected.length} ${selected.length === 1 ? "elegido" : "elegidos"}` : "ninguno"}</span>
      </div>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Buscar…"
        aria-label={`Buscar en ${label.toLowerCase()}`}
        className="h-9 rounded-lg bg-sunken px-3 text-sm outline-none focus:ring-2 focus:ring-clapi/30"
      />
      <ul className="flex max-h-56 flex-col overflow-y-auto rounded-lg border border-line">
        {shown.length === 0 && <li className="px-3 py-2 text-xs text-ink-3">Nada con ese nombre.</li>}
        {shown.map((o) => (
          <li key={o.id}>
            <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm can-hover:hover:bg-sunken">
              <input type="checkbox" checked={selected.includes(o.id)} onChange={() => toggle(o.id)} className="h-4 w-4 shrink-0 accent-clapi" />
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
              {o.note && <span className="shrink-0 text-[11px] text-ink-3">{o.note}</span>}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Chips({ items }: { items: { id: number; name: string }[] }) {
  if (!items.length) return <span className="text-xs text-danger">ninguno (ya no existen)</span>;
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {items.map((i) => (
        <span key={i.id} className="rounded-md bg-sunken px-2 py-0.5 text-xs">
          {i.name}
        </span>
      ))}
    </span>
  );
}

/**
 * Reglas de precio en Tarifas (`db/fare-rules.ts`): de esos restaurantes a
 * esas zonas, el domicilio cuesta un precio fijo que manda sobre la tabla por
 * km y el ajuste de la zona. Cada regla se guarda sola, con su botón, aparte
 * de «Guardar cambios» de la tabla.
 */
export function FareRulesCard({ zones, onRules }: { zones: { id: number; name: string }[]; onRules: (rules: FareRuleItem[]) => void }) {
  const [rules, setRules] = useState<FareRuleItem[] | null>(null);
  const [restaurants, setRestaurants] = useState<{ id: number; name: string; active: boolean }[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show(next: FareRuleItem[]) {
    setRules(next);
    onRules(next);
  }

  useEffect(() => {
    Promise.all([
      fetch("/api/fares/reglas", { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
      fetch("/api/restaurants", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])),
    ])
      .then(([loaded, list]: [FareRuleItem[], { id: number; name: string; active: boolean }[]]) => {
        setRestaurants(list);
        show(loaded);
      })
      .catch(() => setError("No se pudieron leer las reglas. Recarga la página."));
    // Solo al abrir la página.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Los inactivos solo salen si ya están en la regla que se edita.
  const restaurantOptions: Option[] = restaurants
    .filter((r) => r.active || draft?.restaurantIds.includes(r.id))
    .map((r) => ({ id: r.id, name: r.name, note: r.active ? undefined : "inactivo" }));
  const zoneOptions: Option[] = [...zones].sort((a, b) => a.name.localeCompare(b.name, "es"));

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    const body = JSON.stringify({ restaurantIds: draft.restaurantIds, zoneIds: draft.zoneIds, price: Number(draft.price) });
    const res = await fetch(draft.id === null ? "/api/fares/reglas" : `/api/fares/reglas/${draft.id}`, {
      method: draft.id === null ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body,
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(data?.error ?? "No se pudo guardar la regla. Intenta de nuevo.");
      return;
    }
    const saved = data as FareRuleItem;
    show(draft.id === null ? [...(rules ?? []), saved] : (rules ?? []).map((r) => (r.id === saved.id ? saved : r)));
    setDraft(null);
  }

  async function remove(id: number) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/fares/reglas/${id}`, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    setConfirmDelete(null);
    if (!res?.ok && res?.status !== 404) {
      setError("No se pudo quitar la regla. Intenta de nuevo.");
      return;
    }
    show((rules ?? []).filter((r) => r.id !== id));
  }

  const price = Number(draft?.price || 0);
  const ready = !!draft && draft.restaurantIds.length > 0 && draft.zoneIds.length > 0 && price > 0;

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-4 text-sm font-semibold">
        <Split size={16} className="text-clapi" /> Reglas por restaurante
        <span className="ml-auto text-xs font-normal text-ink-3">Mandan sobre la tabla y el ajuste</span>
      </div>

      {error && (
        <p role="alert" className="border-b border-line bg-danger-soft px-5 py-3 text-sm text-danger">
          {error}
        </p>
      )}

      {rules === null ? (
        <p className="px-5 py-8 text-center text-sm text-ink-3">{error ? "" : "Cargando reglas…"}</p>
      ) : rules.length === 0 && !draft ? (
        <p className="px-5 py-6 text-center text-sm text-ink-3">Sin reglas: todos los precios salen de la tabla por km y del ajuste de la zona.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {rules.map((r) =>
            draft?.id === r.id ? null : (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <Chips items={r.restaurants} />
                  <ArrowRight size={15} className="shrink-0 text-clapi" aria-label="hasta" />
                  <Chips items={r.zones} />
                  <span className="shrink-0 text-sm font-semibold tabular-nums">: {formatCOP(r.price)}</span>
                </div>
                {confirmDelete === r.id ? (
                  <span className="flex shrink-0 items-center gap-2 text-xs">
                    <span className="text-ink-2">¿Quitarla?</span>
                    <button type="button" disabled={busy} onClick={() => void remove(r.id)} className="h-9 rounded-lg bg-danger px-3 font-semibold text-white disabled:opacity-50">
                      Sí, quitar
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(null)} className="h-9 rounded-lg px-3 text-ink-2 can-hover:hover:bg-sunken">
                      No
                    </button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={busy || !!draft}
                      onClick={() => setDraft({ id: r.id, restaurantIds: r.restaurantIds, zoneIds: r.zoneIds, price: String(r.price) })}
                      aria-label="Editar la regla"
                      className="ease-ui flex h-9 w-9 items-center justify-center rounded-lg text-ink-3 disabled:opacity-40 can-hover:hover:bg-sunken can-hover:hover:text-ink"
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={busy || !!draft}
                      onClick={() => setConfirmDelete(r.id)}
                      aria-label="Quitar la regla"
                      className="ease-ui flex h-9 w-9 items-center justify-center rounded-lg text-ink-3 disabled:opacity-40 can-hover:hover:bg-danger-soft can-hover:hover:text-danger"
                    >
                      <Trash2 size={15} />
                    </button>
                  </span>
                )}
              </li>
            ),
          )}
          {draft && (
            <li className="flex flex-col gap-3 bg-surface px-4 py-4 sm:px-5">
              <div className="flex flex-col gap-3 md:flex-row md:items-start">
                <Picker label="Restaurantes" options={restaurantOptions} selected={draft.restaurantIds} onChange={(restaurantIds) => setDraft({ ...draft, restaurantIds })} />
                <ArrowRight size={18} className="hidden shrink-0 self-center text-clapi md:block" aria-hidden />
                <Picker label="Zonas de entrega" options={zoneOptions} selected={draft.zoneIds} onChange={(zoneIds) => setDraft({ ...draft, zoneIds })} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-ink-2">Precio</span>
                <label className="ease-ui flex h-10 w-36 items-center gap-1 rounded-lg bg-sunken px-3 focus-within:ring-2 focus-within:ring-clapi/30">
                  <span className="text-xs text-ink-3">$</span>
                  <input
                    inputMode="numeric"
                    value={draft.price ? Number(draft.price).toLocaleString("es-CO") : ""}
                    onChange={(e) => setDraft({ ...draft, price: e.target.value.replace(/\D/g, "").slice(0, 7) })}
                    placeholder="—"
                    aria-label="Precio del domicilio con esta regla"
                    className="w-full bg-transparent text-right font-semibold tabular-nums outline-none"
                  />
                </label>
                <span className="ml-auto flex items-center gap-2">
                  <button type="button" onClick={() => (setDraft(null), setError(null))} className="h-10 rounded-xl px-4 text-sm text-ink-2 can-hover:hover:bg-sunken">
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={!ready || busy}
                    onClick={() => void save()}
                    className="h-10 rounded-xl bg-clapi px-4 text-sm font-semibold text-white disabled:opacity-40"
                  >
                    {busy ? "Guardando…" : "Guardar regla"}
                  </button>
                </span>
              </div>
            </li>
          )}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-3 sm:px-5">
        <button
          type="button"
          onClick={() => (setDraft({ id: null, restaurantIds: [], zoneIds: [], price: "" }), setError(null))}
          disabled={rules === null || !!draft}
          className="ease-ui flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-clapi-soft px-3 text-xs font-semibold text-clapi-ink disabled:opacity-40 can-hover:hover:brightness-95"
        >
          <Plus size={14} /> Agregar regla
        </button>
        <p className="min-w-0 flex-1 text-xs text-ink-3">
          De cualquiera de esos restaurantes a cualquiera de esas zonas, el domicilio cuesta ese precio, sin tabla ni ajuste. Sirve para los trayectos que el mapa
          mide mal. Un restaurante con una zona va en una sola regla. Aplica desde la siguiente cotización: los pedidos que ya tienen precio no cambian.
        </p>
      </div>
    </section>
  );
}
