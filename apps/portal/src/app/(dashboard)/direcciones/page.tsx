"use client";

import { Check, MapPin, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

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
  review: "not_found" | "guessed" | "mismatch" | "no_point";
  reviewSince: string;
  uses: number;
  source: string | null;
  place: string | null;
  neighborhood: string | null;
  location: Point | null;
  trips: { id: number; code: string; createdAt: string; restaurant: string; address: string; location: Point | null }[];
  stops: { location: Point; distanceM: number | null; outcome: string; at: string; tripCode: string | null }[];
};

const REASON: Record<ReviewAddress["review"], { label: string; help: string }> = {
  not_found: { label: "No se ubicó", help: "Ni Google ni Places la encontraron y pasó a la central." },
  guessed: { label: "Adivinada", help: "Hay varios lugares con ese nombre y se tomó el más cercano al restaurante." },
  mismatch: { label: "No coincide", help: "El domiciliario entregó a más de 50 m del punto guardado." },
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

  const refresh = useCallback(async () => {
    const res = await fetch("/api/direcciones", { cache: "no-store" });
    if (!res.ok) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setList((await res.json()).addresses);
  }, []);
  useLive(refresh, ["trips"]);

  const selected = list?.find((a) => a.id === selectedId) ?? list?.[0] ?? null;
  const chosen = selected && choice?.id === selected.id ? choice.point : null;
  const setChosen = (point: MapPoint) => selected && setChoice({ id: selected.id, point });

  const markers = useMemo<AddressMarker[]>(() => {
    if (!selected) return [];
    const out: AddressMarker[] = [];
    if (selected.location) out.push({ ...selected.location, kind: "current", label: `El punto que tiene (${SOURCE[selected.source ?? ""] ?? "—"})` });
    for (const s of selected.stops)
      out.push({ ...s.location, kind: "stop", label: `Parada de la entrega${s.tripCode ? ` ${s.tripCode}` : ""} · ${day(s.at)}${s.distanceM != null ? ` · a ${Math.round(s.distanceM)} m` : ""}` });
    for (const t of selected.trips) if (t.location) out.push({ ...t.location, kind: "trip", label: `Pedido ${t.code} · ${t.restaurant}` });
    return out;
  }, [selected]);

  function flash(text: string) {
    setNotice(text);
    setTimeout(() => setNotice(null), 4000);
  }

  async function decide(body: { action: "point"; lat: number; lng: number } | { action: "invalid" }) {
    if (!selected) return;
    setBusy(true);
    const res = await fetch(`/api/direcciones/${selected.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!res.ok) {
      flash((await res.json().catch(() => null))?.error ?? "No se pudo guardar");
      return;
    }
    flash(body.action === "point" ? `«${selected.text}» quedó con su punto` : `«${selected.text}» quedó como no válida`);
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
          <p className="mt-1 text-xs text-ink-3">Aquí llegan las que no se ubicaron, las adivinadas y las que no coinciden con la entrega.</p>
        </section>
      )}

      {selected && list && (
        <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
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

          <section className="card flex flex-col gap-4 p-4 sm:p-5">
            <div>
              <h2 className="text-base font-semibold">{selected.text}</h2>
              <p className="mt-0.5 text-xs text-ink-3">
                {REASON[selected.review].help}
                {selected.municipality !== "cali" ? ` · ${selected.municipality}` : ""}
                {selected.neighborhood ? ` · ${selected.neighborhood}` : ""}
                {selected.place ? ` · En el mapa: ${selected.place}` : ""}
              </p>
            </div>

            <div className="h-80 lg:h-96">
              <AddressMap markers={markers} chosen={chosen} onChoose={setChosen} />
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#6d28d9] align-middle" />El punto que tiene</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#059669] align-middle" />Donde paró a entregar</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#8b869c] align-middle" />Punto del pedido</span>
              <span><span className="mr-1 inline-block size-2.5 rounded-full bg-[#d97706] align-middle" />El que elegiste</span>
            </p>
            <p className="text-xs text-ink-2">Toca un punto o el lugar exacto en el mapa para elegirlo.</p>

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

      {invalidating && selected && (
        <ConfirmDialog
          title={`¿«${selected.text}» no es una dirección válida?`}
          points={["El bot ya no la busca en el mapa.", "Si un restaurante la vuelve a mandar, le pide corregirla o mandar la ubicación."]}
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
