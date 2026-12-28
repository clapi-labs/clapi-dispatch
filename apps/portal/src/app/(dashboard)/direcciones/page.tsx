"use client";

import { Check, Link2, MapPin, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { AddressMap, type AddressMarker, type MapPoint } from "@/components/AddressMap";
import { ADDRESS_REVIEWS_EVENT } from "@/components/AppShell";
import { ConfirmDialog } from "@/components/Modal";
import { elapsedLabel, timeOfDay } from "@/lib/format";
import { useLive } from "@/lib/live";

type Point = { lat: number; lng: number };
type ReviewAddress = {
  id: number;
  text: string;
  municipality: string;
  review: "not_found" | "guessed" | "mismatch" | "no_point" | "far";
  reviewSince: string;
  uses: number;
  source: string | null;
  place: string | null;
  neighborhood: string | null;
  location: Point | null;
  trips: { id: number; code: string; createdAt: string; restaurant: string; address: string; location: Point | null }[];
  stops: { location: Point; distanceM: number | null; outcome: string; at: string; tripCode: string | null }[];
};

type Match = { id: number; text: string; municipality: string; neighborhood: string | null; place: string | null; uses: number; source: string | null; location: Point | null };
type LearningWeek = { week: string; lookups: number; directory: number; google: number; places: number; central: number; failed: number; confirmed: number; mismatched: number };
type Learning = { weeks: LearningWeek[]; confirmedAddresses: number; knownAddresses: number; pending: number };

const REASON: Record<ReviewAddress["review"], { label: string; help: string }> = {
  not_found: { label: "No se ubicó", help: "Ni Google ni Places la encontraron y pasó a la central." },
  guessed: { label: "Adivinada", help: "Hay varios lugares con ese nombre y se tomó el más cercano al restaurante." },
  mismatch: { label: "No coincide", help: "El domiciliario entregó a más de 50 m del punto guardado." },
  far: { label: "Lejos del punto", help: "Un domiciliario entregó a más de 1 km del punto guardado (y no en el restaurante), o Google la ubicó lejos de donde caen las direcciones parecidas. Mira las paradas verdes: si coinciden entre sí, el punto está mal." },
  no_point: { label: "Sin punto", help: "Se entregó sin punto: la central dio solo el precio. La parada de la entrega es la propuesta." },
};

const SOURCE: Record<string, string> = { google: "Google", pin: "pin del restaurante", delivery: "entregas", central: "central" };

const day = (at: string) =>
  new Date(at).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "America/Bogota" }) + " " + timeOfDay(at);

/**
 * Direcciones para revisar (docs/DIRECCIONES-Y-ZONAS.md, «La central
 * revisa»): las que no se ubicaron, las adivinadas y las que no coinciden con
 * la entrega. La central elige el punto (el que tenía, una parada de la
 * entrega o uno en el mapa) o la marca como no válida; lo que decide queda en
 * el directorio y esa dirección no le vuelve a llegar.
 */
export default function DireccionesPage() {
  const [list, setList] = useState<ReviewAddress[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // El punto elegido es de una dirección: al cambiar de dirección ya no aplica.
  const [choice, setChoice] = useState<{ id: number; point: MapPoint } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [invalidating, setInvalidating] = useState(false);
  /** El punto elegido queda lejos del que tenía: se pide confirmar antes de guardarlo. */
  const [farMove, setFarMove] = useState<{ id: number; distanceM: number } | null>(null);
  const [learning, setLearning] = useState<Learning | null>(null);
  const [matches, setMatches] = useState<{ id: number; list: Match[] } | null>(null);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/direcciones", { cache: "no-store" });
    if (!res.ok) {
      setFailed(true);
      return;
    }
    setFailed(false);
    const data = await res.json();
    setList(data.addresses);
    setLearning(data.learning);
  }, []);
  useLive(refresh, ["trips"]);

  const selected = list?.find((a) => a.id === selectedId) ?? list?.[0] ?? null;
  const chosen = selected && choice?.id === selected.id ? choice.point : null;
  const setChosen = (point: MapPoint) => {
    if (!selected) return;
    setFarMove(null);
    setChoice({ id: selected.id, point });
  };

  const markers = useMemo<AddressMarker[]>(() => {
    if (!selected) return [];
    const out: AddressMarker[] = [];
    if (selected.location) out.push({ ...selected.location, kind: "current", label: `El punto que tiene (${SOURCE[selected.source ?? ""] ?? "—"})` });
    for (const s of selected.stops)
      out.push({ ...s.location, kind: "stop", label: `Parada de la entrega${s.tripCode ? ` ${s.tripCode}` : ""} · ${day(s.at)}${s.distanceM != null ? ` · a ${Math.round(s.distanceM)} m` : ""}` });
    for (const t of selected.trips) if (t.location) out.push({ ...t.location, kind: "trip", label: `Pedido ${t.code} · ${t.restaurant}` });
    if (matches?.id === selected.id) for (const m of matches.list) if (m.location) out.push({ ...m.location, kind: "match", label: `Parecida: ${m.text}` });
    return out;
  }, [selected, matches]);

  function flash(text: string) {
    setNotice(text);
    setTimeout(() => setNotice(null), 4000);
  }

  async function decide(body: { action: "point"; lat: number; lng: number; confirm?: boolean } | { action: "invalid" } | { action: "merge"; targetId: number; targetText: string }) {
    if (!selected) return;
    setBusy(true);
    const res = await fetch(`/api/direcciones/${selected.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      if (res.status === 409 && data?.error === "far") {
        setFarMove({ id: selected.id, distanceM: Number(data.distanceM) || 0 });
        return;
      }
      flash(data?.error ?? "No se pudo guardar");
      return;
    }
    setFarMove(null);
    flash(
      body.action === "point"
        ? `«${selected.text}» quedó con su punto`
        : body.action === "merge"
          ? `«${selected.text}» quedó unida a «${body.targetText}»`
          : `«${selected.text}» quedó como no válida`,
    );
    setSelectedId(null);
    window.dispatchEvent(new Event(ADDRESS_REVIEWS_EVENT));
    await refresh();
  }

  const point = chosen ?? selected?.location ?? null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-5 lg:px-8 lg:py-7">
      {notice && <p className="rounded-xl bg-clapi-soft px-4 py-2.5 text-sm font-medium text-clapi-ink">{notice}</p>}
      {failed && <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-sm text-danger">No se pudieron leer las direcciones. Se reintenta solo.</p>}

      {list && list.length === 0 && (
        <section className="card px-5 py-10 text-center">
          <p className="text-sm font-semibold">No hay direcciones por revisar</p>
                  </section>
      )}

      {selected && list && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
          <section className="card overflow-hidden">
            <div className="border-b border-line px-5 py-3.5 text-sm font-semibold">Por revisar ({list.length})</div>
            <ul className="flex max-h-[32rem] flex-col divide-y divide-line overflow-y-auto">
              {list.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(a.id)}
                    className={`ease-ui flex w-full flex-col items-start gap-1 px-5 py-3 text-left can-hover:hover:bg-sunken ${a.id === selected.id ? "bg-clapi-soft/60" : ""}`}
                  >
                    <span className="text-sm font-semibold">{a.text}</span>
                    <span className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
                      <span className="rounded-full bg-gold-soft px-2 py-0.5 font-semibold text-gold-ink">{REASON[a.review].label}</span>
                      {a.trips.length} {a.trips.length === 1 ? "pedido" : "pedidos"} · hace {elapsedLabel(new Date(a.reviewSince))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="card flex min-w-0 flex-col gap-4 p-4 sm:p-5">
            <div>
              <h2 className="text-base font-semibold">{selected.text}</h2>
              <p className="mt-0.5 text-xs text-ink-3">
                {REASON[selected.review].help}
                {selected.municipality !== "cali" ? ` · ${selected.municipality}` : ""}
                {selected.neighborhood ? ` · ${selected.neighborhood}` : ""}
                {selected.place ? ` · En el mapa: ${selected.place}` : ""}
              </p>
            </div>

            {/* En el celular el mapa ocupa buena parte de la pantalla: con el dedo hace falta espacio para mover el mapa y acertar. */}
            <div className="h-[60svh] min-h-80 lg:h-96">
              <AddressMap markers={markers} chosen={chosen} onChoose={setChosen} />
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#6d28d9] align-middle" />El punto que tiene</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#059669] align-middle" />Donde paró a entregar</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#8b869c] align-middle" />Punto del pedido</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#2563eb] align-middle" />Dirección parecida</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#d97706] align-middle" />El que elegiste</span>
            </p>
            <p className="text-xs text-ink-2">Toca el mapa para elegir el punto y arrastra el amarillo para afinarlo.</p>

            {farMove?.id === selected.id && point && (
              <div className="flex flex-col gap-2 rounded-xl bg-warn-soft px-4 py-3 text-sm text-warn" role="alert">
                <p className="font-semibold">Ese punto queda a {farMove.distanceM >= 1000 ? `${(farMove.distanceM / 1000).toFixed(1)} km` : `${farMove.distanceM} m`} del que tenía.</p>
                <p className="text-xs">Si no es el lugar de la puerta, los pedidos a esta dirección se cobrarán y se enviarán mal. Revisa el mapa: ¿es aquí la puerta?</p>
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => decide({ action: "point", lat: point.lat, lng: point.lng, confirm: true })} className="ease-ui h-10 rounded-xl bg-clapi px-4 text-sm font-semibold text-white disabled:opacity-50">
                    Sí, guardar aquí
                  </button>
                  <button type="button" onClick={() => setFarMove(null)} className="ease-ui h-10 rounded-xl bg-sunken px-4 text-sm font-semibold text-ink-2">
                    Revisar otra vez
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={!point || busy}
                onClick={() => point && decide({ action: "point", lat: point.lat, lng: point.lng })}
                className="ease-ui flex h-11 items-center justify-center gap-2 rounded-xl bg-clapi px-4 text-sm font-semibold text-white shadow-sm disabled:opacity-50 can-hover:hover:brightness-110"
              >
                {chosen ? <MapPin size={16} /> : <Check size={16} />}
                {chosen ? "Guardar el punto elegido" : selected.location ? "El punto que tiene está bien" : "Elige un punto en el mapa"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setInvalidating(true)}
                className="ease-ui flex h-11 items-center justify-center gap-2 rounded-xl bg-sunken px-4 text-sm font-semibold text-ink-2 disabled:opacity-50 can-hover:hover:bg-danger-soft can-hover:hover:text-danger"
              >
                <X size={16} /> No es una dirección válida
              </button>
            </div>

            <SameAs
              key={selected.id}
              address={selected}
              busy={busy}
              onMatches={(list) => setMatches({ id: selected.id, list })}
              onMerge={(m) => decide({ action: "merge", targetId: m.id, targetText: m.text })}
            />

            {selected.trips.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs font-semibold text-ink-2">Últimos pedidos</p>
                <ul className="flex flex-col gap-1 text-xs text-ink-3">
                  {selected.trips.map((t) => (
                    <li key={t.id}>
                      <span className="font-semibold text-ink-2">{t.code}</span> · {t.restaurant} · {day(t.createdAt)} · {t.address}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      )}

      {learning && <LearningCard learning={learning} />}

      {invalidating && selected && (
        <ConfirmDialog
          title={`¿«${selected.text}» no es una dirección válida?`}
          points={["Márcala solo si estás segura de que no existe o que no hay servicio hasta allá. Si solo no la encuentras, ponle el punto o déjala en revisión.", "El bot ya no la busca en el mapa.", "Si un restaurante la vuelve a mandar, le dice que no tenemos cobertura hasta esa dirección."]}
          confirmLabel="No es válida"
          onConfirm={() => {
            setInvalidating(false);
            void decide({ action: "invalid" });
          }}
          onClose={() => setInvalidating(false)}
        />
      )}
    </div>
  );
}

/**
 * ¿Es la misma que otra? Las direcciones parecidas (por su clave, sin tildes
 * ni «unidad», «conjunto»…), y un buscador para encontrar otra. Unirla deja
 * esta como alias: se escribe así, pero usa el punto de la otra.
 */
function SameAs({ address, busy, onMatches, onMerge }: { address: ReviewAddress; busy: boolean; onMatches: (list: Match[]) => void; onMerge: (m: Match) => void }) {
  const [query, setQuery] = useState(address.text);
  const [list, setList] = useState<Match[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      const res = await fetch(`/api/direcciones?buscar=${encodeURIComponent(query)}&excluir=${address.id}`, { cache: "no-store" }).catch(() => null);
      const found: Match[] = res?.ok ? (await res.json()).matches : [];
      if (cancelled) return;
      setList(found);
      onMatches(found);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // onMatches cambia en cada render del padre: se busca solo al cambiar lo escrito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, address.id]);

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-sunken/60 p-3">
      <p className="text-xs font-semibold text-ink-2">¿Es la misma que otra dirección?</p>
      <label className="flex h-10 items-center gap-2 rounded-xl bg-surface px-3 text-sm focus-within:ring-2 focus-within:ring-clapi/40">
        <Search size={14} className="shrink-0 text-ink-3" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar otra dirección" className="min-w-0 flex-1 bg-transparent outline-none" />
      </label>
      {list && list.length === 0 && <p className="text-xs text-ink-3">No hay otras parecidas.</p>}
      {list && list.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {list.map((m) => (
            <li key={m.id} className="flex items-center gap-3 rounded-xl bg-surface px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{m.text}</p>
                <p className="truncate text-xs text-ink-3">
                  {[m.neighborhood, m.place, `${m.uses} ${m.uses === 1 ? "uso" : "usos"}`, m.location ? `punto de ${SOURCE[m.source ?? ""] ?? "—"}` : "sin punto"].filter(Boolean).join(" · ")}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => onMerge(m)}
                className="ease-ui flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-clapi-soft px-3 text-xs font-semibold text-clapi-ink disabled:opacity-50 can-hover:hover:brightness-95"
              >
                <Link2 size={13} /> Es la misma
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const percent = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)} %` : "—");
const weekLabel = (week: string) => `Semana del ${new Date(`${week}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short" })}`;

/** Cómo va aprendiendo: por semana, de dónde salió el punto de cada entrega escrita y cuántas confirmaron las entregas. */
function LearningCard({ learning }: { learning: Learning }) {
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
        <p className="text-sm font-semibold">Cómo va aprendiendo</p>
        <p className="text-xs text-ink-3">
          {learning.knownAddresses} con punto · {learning.confirmedAddresses} confirmadas · {learning.pending} por revisar
        </p>
      </div>
      {learning.weeks.length === 0 ? (
        <p className="px-5 py-6 text-center text-xs text-ink-3">Todavía no hay entregas ubicadas desde que se guarda el directorio.</p>
      ) : (
        <>
        {/* Celular: una tarjeta por semana, sin tabla que haya que deslizar. */}
        <ul className="divide-y divide-line md:hidden">
          {learning.weeks.map((w) => (
            <li key={w.week} className="px-4 py-3">
              <p className="text-sm font-semibold">{weekLabel(w.week)}</p>
              <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-2 text-xs">
                {[
                  ["Ubicadas", String(w.lookups)],
                  ["Directorio", `${w.directory} (${percent(w.directory, w.lookups)})`],
                  ["Google", String(w.google)],
                  ["Places", String(w.places)],
                  ["A la central", `${w.central} (${percent(w.central, w.lookups)})`],
                  ["Confirmadas", w.mismatched ? `${w.confirmed} · ${w.mismatched} no coinciden` : String(w.confirmed)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-ink-3">{label}</dt>
                    <dd className="text-sm font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="text-left text-xs text-ink-3">
              <tr className="[&>th]:px-5 [&>th]:py-2.5 [&>th]:font-medium">
                <th>Semana</th>
                <th>Ubicadas</th>
                <th>Del directorio</th>
                <th>Google</th>
                <th>Places</th>
                <th>A la central</th>
                <th>Confirmadas por entregas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {learning.weeks.map((w) => (
                <tr key={w.week} className="[&>td]:px-5 [&>td]:py-2.5">
                  <td className="whitespace-nowrap text-ink-2">{weekLabel(w.week)}</td>
                  <td>{w.lookups}</td>
                  <td className="font-semibold text-clapi-ink">
                    {w.directory} <span className="text-xs font-normal text-ink-3">({percent(w.directory, w.lookups)})</span>
                  </td>
                  <td>{w.google}</td>
                  <td>{w.places}</td>
                  <td>
                    {w.central} <span className="text-xs text-ink-3">({percent(w.central, w.lookups)})</span>
                  </td>
                  <td>
                    {w.confirmed}
                    {w.mismatched ? <span className="text-xs text-ink-3"> · {w.mismatched} no coinciden</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </section>
  );
}
