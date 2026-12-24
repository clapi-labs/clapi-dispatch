"use client";

import { isTripOpen } from "@dispatch/shared/domain/phase";
import { Inbox, Map as MapIcon } from "lucide-react";
import { AnimatePresence, LayoutGroup } from "motion/react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";

import { DemandBar } from "@/components/DemandBar";
import { TripCard } from "@/components/TripCard";
import { useTrips } from "@/components/TripsProvider";
import type { Trip } from "@/lib/types";
import { useSwipePanes } from "@/lib/use-swipe-panes";

type ColumnKey = "pending" | "route" | "done";

const COLUMNS: { key: ColumnKey; title: string; dot: string; empty: string }[] = [
  { key: "pending", title: "Pendiente", dot: "bg-warn", empty: "Nada esperando moto" },
  { key: "route", title: "Asignado", dot: "bg-clapi", empty: "Ninguna moto en la calle" },
  { key: "done", title: "Finalizado", dot: "bg-ok", empty: "Todavía no hay entregas hoy" },
];

const KEYS = COLUMNS.map((c) => c.key);

function bucket(trips: Trip[], key: ColumnKey) {
  if (key === "pending") return trips.filter((t) => t.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (key === "route")
    return trips
      // Quien entregó y va de regreso sigue aquí hasta que vuelva.
      .filter((t) => isTripOpen(t))
      .sort((a, b) => (b.assignedAt ?? "").localeCompare(a.assignedAt ?? ""));
  // Los cancelados de hoy también: la central ve qué se canceló y qué se cobró.
  return trips
    .filter((t) => (t.status === "delivered" || t.status === "cancelled") && !isTripOpen(t))
    .sort((a, b) => (b.deliveredAt ?? b.updatedAt).localeCompare(a.deliveredAt ?? a.updatedAt));
}

/** La columna donde está un viaje: la misma regla de `bucket`. */
function columnOf(trip: Trip): ColumnKey {
  if (trip.status === "pending") return "pending";
  return isTripOpen(trip) ? "route" : "done";
}

/** «j39», «J-49», «j 50», «J - 59», «d10b»: letras, número y letra final opcional, sin importar espacios, guion ni mayúsculas. */
function parseCode(text: string) {
  const m = text.trim().match(/^([a-zA-ZñÑ]*)[\s\-_.]*(\d{1,5})([a-zA-Z]?)$/);
  return m ? { letters: m[1].toUpperCase(), number: Number(m[2]), digits: m[2].length, suffix: m[3].toUpperCase() } : null;
}

/** El viaje que se busca por código; si hay varios (sin letra, o repetido en otro día) el más reciente. */
function findByCode(trips: Trip[], want: NonNullable<ReturnType<typeof parseCode>>) {
  const matches = trips.filter((t) => {
    const have = parseCode(t.code);
    return have && have.number === want.number && (want.letters === "" || have.letters === want.letters) && (want.suffix === "" || have.suffix === want.suffix);
  });
  const newest = (a: Trip, b: Trip) => b.createdAt.localeCompare(a.createdAt);
  // «D-10» y «D-10B» son dos viajes: sin letra final gana el que no la tiene.
  return matches.filter((t) => parseCode(t.code)?.suffix === want.suffix).sort(newest)[0] ?? matches.sort(newest)[0] ?? null;
}

/** El viaje que pide la dirección (#pedido=123): así abre el portal una alerta del celular. */
function tripFromHash(hash: string) {
  const id = hash.match(/^#pedido=(\d+)$/)?.[1];
  return id ? Number(id) : null;
}

// El mapa (y Leaflet y los mosaicos) se descarga solo al abrirlo.
const TripsMap = dynamic(() => import("@/components/TripsMap"), {
  ssr: false,
  loading: () => <div className="card h-full min-h-[320px] animate-pulse bg-surface" />,
});

function SkeletonCard() {
  return <div className="card h-48 animate-pulse bg-surface" />;
}

export default function ViajesPage() {
  const { trips, loaded, deliver, assign } = useTrips();
  // En el celular se ve una columna a la vez. Arranca en "Asignado": es lo
  // que el despachador vigila — lo pendiente se asigna solo.
  const [tab, setTab] = useState<ColumnKey>("route");
  // El mapa abre ahí mismo, en lugar del tablero, sin cambiar de página.
  const [mapOpen, setMapOpen] = useState(false);
  const closeMap = useCallback(() => setMapOpen(false), []);
  const panes = useSwipePanes(KEYS, tab, setTab, !mapOpen);

  // Al llegar desde una alerta: se pasa a su columna, se lleva a la vista y
  // se marca un momento. Con la pantalla ya abierta cambia solo el fragmento.
  const [wanted, setWanted] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  useEffect(() => {
    const take = () => {
      const id = tripFromHash(window.location.hash);
      if (id === null) return;
      window.history.replaceState(null, "", window.location.pathname);
      setWanted(id);
    };
    // En un setTimeout: el setState no ocurre dentro del efecto.
    const first = setTimeout(take, 0);
    window.addEventListener("hashchange", take);
    return () => {
      clearTimeout(first);
      window.removeEventListener("hashchange", take);
    };
  }, []);
  useEffect(() => {
    if (wanted === null || !loaded) return;
    const trip = trips.find((t) => t.id === wanted);
    const id = setTimeout(() => {
      setWanted(null);
      if (!trip) return;
      setTab(columnOf(trip));
      setFocused(trip.id);
      setMapOpen(false);
    }, 0);
    return () => clearTimeout(id);
  }, [wanted, loaded, trips]);
  useEffect(() => {
    if (focused === null) return;
    const timers = [
      // Después de que el carrusel llegue a la columna.
      setTimeout(() => document.getElementById(`pedido-${focused}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 400),
      setTimeout(() => setFocused(null), 4000),
    ];
    return () => timers.forEach(clearTimeout);
  }, [focused]);

  // Buscador por código: apenas el código tiene número de dos cifras (los códigos van con dos: J-05) busca solo,
  // lleva al viaje (columna y tarjeta marcada) sin tocar los demás y se limpia. Con una cifra espera al Enter.
  const [query, setQuery] = useState("");
  const [missing, setMissing] = useState(false);
  const search = (text: string, force = false) => {
    const want = parseCode(text);
    if (!want || (!force && want.digits < 2)) return;
    const trip = findByCode(trips, want);
    setMissing(!trip);
    if (!trip) return;
    setQuery("");
    setWanted(trip.id);
  };

  const groups = Object.fromEntries(COLUMNS.map((c) => [c.key, bucket(trips, c.key)])) as Record<ColumnKey, Trip[]>;

  return (
    <div className="mx-auto flex h-full max-w-[1500px] flex-col gap-5 px-4 py-5 lg:gap-4 lg:px-8 lg:py-7">
      {/* Sin título: los contadores de cada columna ya dicen cuántos hay. "En vivo" vive en la navegación. */}

      {/* La demanda y su porqué (lo que la central mira para saber si está pesado) y,
          en la misma fila, el mapa de las motos. */}
      <div className="flex items-start gap-2">
        <DemandBar className="flex-1" />
        <button
          type="button"
          aria-pressed={mapOpen}
          aria-label={mapOpen ? "Cerrar el mapa" : "Ver el mapa de las motos"}
          title={mapOpen ? "Cerrar el mapa" : "Mapa de las motos"}
          onClick={() => setMapOpen((v) => !v)}
          className={`ease-ui flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold active:scale-95 ${
            mapOpen ? "border-[1.5px] border-ink bg-ink text-white" : "btn-solid"
          }`}
        >
          <MapIcon size={17} />
          <span className="hidden sm:inline">Mapa</span>
        </button>
        {/* Buscador por código: pequeño, sin botón. Se escribe «j49» y lleva al viaje. */}
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setMissing(false);
            search(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") search(query, true);
          }}
          maxLength={6}
          // 16 px: en iPhone menos que eso hace zoom al tocar el campo.
          className={`card-line h-10 w-14 shrink-0 bg-surface px-0 text-center text-sm font-semibold uppercase outline-none sm:w-16 placeholder:font-normal placeholder:normal-case placeholder:text-ink-3 focus:ring-2 focus:ring-clapi/40 ${
            missing ? "ring-2 ring-danger/60" : ""
          }`}
          placeholder="J-49"
          aria-label="Buscar viaje por código"
          aria-invalid={missing}
          title={missing ? "No hay un viaje con ese código hoy" : "Buscar viaje por código"}
          enterKeyHint="search"
          autoCapitalize="characters"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      {mapOpen && (
        // En el celular el mapa va de borde a borde y hasta la barra de abajo.
        <div className="-mx-4 -mb-5 min-h-0 flex-1 sm:mx-0 sm:mb-0">
          <TripsMap onClose={closeMap} />
        </div>
      )}

      {/* Con el mapa abierto, el tablero se oculta sin desmontarse: vuelve en la
          misma columna y el carrusel sigue escuchando el dedo. */}
      <div className={mapOpen ? "hidden" : "contents"}>
        {/* Celular: control segmentado. Escritorio: no hace falta, se ven las tres.
            Cada pestaña toma el ancho de su texto, no un tercio fijo. En celulares angostos
            se va el punto y baja la letra: así caben las tres sin partirse ni salirse. */}
        <div className="card-line flex gap-1 p-1 xs:gap-1.5 lg:hidden">
          {COLUMNS.map((c) => {
            const active = tab === c.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setTab(c.key)}
                aria-pressed={active}
                className={`ease-ui flex h-10 min-w-0 flex-auto items-center justify-center gap-2 rounded-xl px-2 text-[13px] font-semibold sm:px-3 ${
                  active ? "bg-clapi text-white" : "text-ink-2 can-hover:hover:text-ink"
                }`}
              >
                <span className="truncate">{c.title}</span>
                <span className={`flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums ${active ? "bg-white/20 text-white" : "bg-sunken text-ink-2"}`}>
                  {groups[c.key].length}
                </span>
              </button>
            );
          })}
        </div>

        <LayoutGroup>
          {/* Celular: un carrusel con un panel por columna; se pasa de una a otra deslizando.
              Escritorio: las tres lado a lado. */}
          <div
            ref={panes}
            className="no-scrollbar -mx-4 flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overscroll-x-contain lg:mx-0 lg:grid lg:snap-none lg:grid-cols-3 lg:gap-5 lg:overflow-visible"
          >
            {COLUMNS.map((c) => {
              const empty = loaded && groups[c.key].length === 0;
              return (
                // `min-w-0`: en el celular la columna no puede ensancharse por un nombre largo.
                <section key={c.key} className="flex min-h-0 w-full min-w-0 shrink-0 snap-start snap-always flex-col gap-3 px-4 lg:w-auto lg:px-0">
                  <div className="hidden items-center gap-2 px-1 lg:flex">
                    <span className={`h-2 w-2 rounded-full ${c.dot}`} />
                    <h2 className="text-sm font-semibold">{c.title}</h2>
                    <span className="tag tag-mute tabular-nums">{groups[c.key].length}</span>
                  </div>

                  {/* Las tarjetas van directo sobre el fondo del tablero. El margen negativo le deja
                      aire al anillo de urgente, que el scroll recortaría. Vacía, la columna no se estira. */}
                  <div
                    className={`no-scrollbar flex flex-col gap-3 ${
                      empty ? "" : "-mx-3 -mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-3"
                    }`}
                  >
                    {!loaded ? (
                      <>
                        <SkeletonCard />
                        <SkeletonCard />
                      </>
                    ) : (
                      <AnimatePresence mode="popLayout" initial={false}>
                        {groups[c.key].map((trip) => (
                          <TripCard key={trip.id} trip={trip} focused={trip.id === focused} onDeliver={deliver} onAssign={assign} />
                        ))}
                      </AnimatePresence>
                    )}
                    {empty && (
                      <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-clapi-soft bg-surface/60 px-4 py-5 text-center text-sm text-ink-3 backdrop-blur-sm">
                        <Inbox size={18} className="shrink-0 text-clapi/50" />
                        {c.empty}
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </LayoutGroup>
      </div>
    </div>
  );
}
