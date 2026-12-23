"use client";

import { googleMapsLink, inServiceArea, parseCoordinates } from "@dispatch/shared/domain/coordinates";
import { formatClock, type ServiceHours } from "@dispatch/shared/domain/service-hours";
import { Check, Clock, ExternalLink, Info, MapPin, Pencil, Plus, Search, Store, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AddressMap, type AddressMarker, type MapPoint } from "@/components/AddressMap";
import { ConfirmDialog } from "@/components/Modal";
import { PhoneInput } from "@/components/PhoneInput";
import { PhotoButton } from "@/components/PhotoButton";
import { ServiceHoursCard } from "@/components/ServiceHoursCard";
import { formatPhone } from "@/lib/format";
import { formatPoint } from "@/lib/point";
import { DEFAULT_COUNTRY, isCompletePhone, joinPhone, splitPhone, type PhoneCountryCode } from "@/lib/phone-countries";

type Restaurant = {
  id: number;
  name: string;
  phone: string | null;
  photo: string | null;
  knownPickupAddress: string | null;
  knownPickupLocation: { lat: number; lng: number } | null;
  pickupDetail: string | null;
  /** "HH:MM"; null: usa la hora límite por defecto. */
  orderDeadline: string | null;
  active: boolean;
};

/** El formulario, como texto mientras se escribe. `coords` es lo que se pegó de Google Maps. */
type Form = { name: string; phoneCode: PhoneCountryCode; phone: string; address: string; detail: string; coords: string; deadline: string; active: boolean };

const EMPTY: Form = { name: "", phoneCode: DEFAULT_COUNTRY, phone: "", address: "", detail: "", coords: "", deadline: "", active: true };

function toForm(r: Restaurant): Form {
  return {
    name: r.name,
    phoneCode: splitPhone(r.phone).code,
    phone: splitPhone(r.phone).local,
    address: r.knownPickupAddress ?? "",
    detail: r.pickupDetail ?? "",
    coords: r.knownPickupLocation ? `${r.knownPickupLocation.lat}, ${r.knownPickupLocation.lng}` : "",
    deadline: r.orderDeadline ?? "",
    active: r.active,
  };
}

/** Qué se entendió de lo pegado en "Coordenadas". */
function readCoords(text: string) {
  if (!text.trim()) return { kind: "empty" as const };
  const point = parseCoordinates(text);
  if (!point) {
    const short = /goo\.gl|maps\.app/i.test(text);
    return {
      kind: "error" as const,
      message: short
        ? "Los enlaces cortos no traen las coordenadas. Copia los números del clic derecho sobre el local."
        : "No son coordenadas. Copia los números del clic derecho sobre el local, como 3.37261, -76.53012.",
    };
  }
  if (!inServiceArea(point)) {
    const swapped = { lat: point.lng, lng: point.lat };
    return {
      kind: "error" as const,
      message: inServiceArea(swapped)
        ? "Parecen estar al revés: primero va el 3.xx y después el -76.xx."
        : "Ese punto queda fuera de Cali y Jamundí. Revisa que sea el local correcto.",
    };
  }
  return { kind: "ok" as const, point };
}

/** El mapa del formulario no lleva más puntos que el que se elige: una lista fija, para que no se redibuje en cada tecla. */
const NO_MARKERS: AddressMarker[] = [];

/** Lo que dijo «Ubicar con Google». */
type Located = { kind: "ok" | "error"; text: string };

const input =
  "ease-ui h-11 w-full min-w-0 rounded-xl bg-sunken px-3.5 text-sm outline-none focus:ring-2 focus:ring-clapi/40";

/**
 * Restaurantes: quién pide domicilios y dónde se recoge. El bot reconoce al
 * restaurante por su número de WhatsApp y cobra desde su punto de recogida.
 * Ese punto sale de la dirección: Google la ubica y la central ve en el mapa
 * dónde quedó; si no cae en la puerta del local, lo arrastra o marca el lugar
 * correcto. Pegar las coordenadas de Google Maps sigue siendo posible.
 */
export default function RestaurantesPage() {
  const [list, setList] = useState<Restaurant[] | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  /** null: formulario cerrado; "new": uno nuevo; número: editando ese. */
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedName, setSavedName] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Restaurant | null>(null);
  const [hours, setHours] = useState<ServiceHours | null>(null);
  /** A dónde acercar el mapa: el punto que ubicó Google o el que ya tenía el restaurante. */
  const [focus, setFocus] = useState<MapPoint | null>(null);
  const [locating, setLocating] = useState(false);
  const [located, setLocated] = useState<Located | null>(null);
  /** La última dirección que se le preguntó a Google: no se vuelve a preguntar la misma sola. */
  const [tried, setTried] = useState("");

  async function setPhoto(id: number, photo: string | null) {
    const res = await fetch(`/api/restaurants/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photo }),
    });
    if (!res.ok) throw new Error("No se guardó");
    setList((prev) => prev?.map((r) => (r.id === id ? { ...r, photo } : r)) ?? null);
  }

  async function remove(id: number) {
    setList((prev) => prev?.filter((r) => r.id !== id) ?? null);
    if (editing === id) setEditing(null);
    await fetch(`/api/restaurants/${id}`, { method: "DELETE" });
    load();
  }

  function load() {
    return fetch("/api/restaurants", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Restaurant[] | null) => {
        if (data) setList(data);
      });
  }

  useEffect(() => {
    fetch("/api/service-hours", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ServiceHours | null) => {
        if (data) setHours(data);
      });
    fetch("/api/restaurants", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Restaurant[] | null) => {
        if (data) setList(data);
      });
  }, []);

  const filtered = useMemo(() => {
    if (!list) return [];
    const q = query.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    if (!q) return list;
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.knownPickupAddress ?? "").toLowerCase().includes(q) ||
        (digits.length >= 3 && !!r.phone?.includes(digits)),
    );
  }, [list, query]);

  const coords = readCoords(form.coords);
  const canSave =
    form.name.trim() !== "" && (form.phone.trim() === "" || isCompletePhone(form.phoneCode, form.phone)) && form.address.trim() !== "" && coords.kind === "ok";

  function open(target: Restaurant | "new") {
    setEditing(target === "new" ? "new" : target.id);
    setForm(target === "new" ? EMPTY : toForm(target));
    setFocus(target !== "new" ? target.knownPickupLocation : null);
    setLocated(null);
    setTried(target === "new" ? "" : (target.knownPickupAddress ?? "").trim());
    setError(null);
    setSavedName(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function set(patch: Partial<Form>) {
    setForm((prev) => ({ ...prev, ...patch }));
    setError(null);
  }

  /**
   * «Ubicar con Google»: el bot ubica la dirección (con el nombre delante si sola
   * no la encuentra) y el pin queda en el mapa para que la central lo revise.
   * Sale sola al terminar de escribir la dirección si todavía no hay punto.
   */
  async function locate() {
    const address = form.address.trim();
    if (!address || locating) return;
    setTried(address);
    setLocating(true);
    setLocated(null);
    const res = await fetch("/api/restaurants/ubicar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, name: form.name }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setLocating(false);
    if (!res?.ok || !data?.location) {
      setLocated({ kind: "error", text: data?.error ?? "No se pudo ubicar. Marca el local en el mapa." });
      return;
    }
    set({ coords: formatPoint(data.location) });
    setFocus(data.location);
    const where = data.place ?? data.neighborhood;
    setLocated({ kind: "ok", text: `Google la ubicó${where ? ` en ${where}` : ""}. Revisa que el pin caiga en la puerta del local; si no, arrástralo o toca el lugar correcto.` });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave || coords.kind !== "ok" || editing === null) return;
    setSaving(true);
    setError(null);
    const body = {
      name: form.name,
      phone: form.phone.trim() ? joinPhone(form.phoneCode, form.phone) : "",
      pickupAddress: form.address,
      pickupDetail: form.detail,
      pickupLocation: coords.point,
      orderDeadline: form.deadline,
      active: form.active,
    };
    const res = await fetch(editing === "new" ? "/api/restaurants" : `/api/restaurants/${editing}`, {
      method: editing === "new" ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      setError(data?.error ?? "No se pudo guardar. Intenta de nuevo.");
      return;
    }
    setSavedName(form.name.trim());
    setEditing(null);
    setForm(EMPTY);
    load();
    setTimeout(() => setSavedName(null), 3000);
  }

  /** Abre Google Maps buscando el nombre, para copiar de ahí la dirección y las coordenadas. */
  const mapsSearch = `https://www.google.com/maps/search/${encodeURIComponent(`${form.name.trim() || "restaurante"} Cali`)}`;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-5 lg:px-8 lg:py-7">
      <div className="flex items-center gap-2">
        <label className="ease-ui flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-sunken px-3.5 focus-within:ring-2 focus-within:ring-clapi/30">
          <Search size={16} className="shrink-0 text-ink-3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            placeholder="Buscar por nombre, dirección o número"
            className="w-full min-w-0 bg-transparent text-sm outline-none"
          />
        </label>
        {/* Mientras se busca queda solo el ícono, y el buscador se queda con el espacio. */}
        <button
          type="button"
          onClick={() => open("new")}
          aria-label="Agregar restaurante"
          title="Agregar restaurante"
          className="ease-ui flex h-11 shrink-0 items-center rounded-xl bg-clapi px-3.5 text-sm font-semibold text-white shadow-sm can-hover:hover:brightness-110"
        >
          <Plus size={17} className="shrink-0" />
          <span
            className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity,margin] duration-200 ease-out ${
              searching || query !== "" ? "max-w-0 opacity-0" : "ml-2 max-w-24 opacity-100"
            }`}
          >
            Agregar
          </span>
        </button>
      </div>

      {savedName && (
        <p className="-mt-2 flex items-center gap-1.5 text-sm text-ok">
          <Check size={16} /> {savedName} guardado
        </p>
      )}

      {hours && <ServiceHoursCard hours={hours} onSaved={setHours} />}

      {editing !== null && (
        <form onSubmit={save} className="card grid gap-5 p-4 sm:p-5 lg:grid-cols-[1.3fr_1fr]">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Store size={16} className="text-clapi" />
              {editing === "new" ? "Nuevo restaurante" : "Editar restaurante"}
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Cerrar"
                className="ml-auto flex h-9 w-9 items-center justify-center rounded-lg text-ink-3 can-hover:hover:bg-sunken"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Nombre">
                <input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Monkeys Valle del Lili" className={input} />
              </Field>
              <Field label="WhatsApp del restaurante (opcional)">
                <PhoneInput code={form.phoneCode} local={form.phone} onChange={(next) => set({ phoneCode: next.code, phone: next.local })} />
              </Field>
            </div>

            <Field label="Dirección (como sale en Google Maps)">
              <input
                value={form.address}
                onChange={(e) => set({ address: e.target.value })}
                onBlur={() => {
                  // Sin punto todavía y con una dirección nueva: Google la ubica sin que haya que pedirlo.
                  if (form.coords.trim() === "" && form.address.trim() && form.address.trim() !== tried) void locate();
                }}
                placeholder="Cra. 98 #16-50, Valle del Lili"
                className={input}
              />
            </Field>

            <Field label="Detalle para el motorizado (opcional)">
              <input
                value={form.detail}
                onChange={(e) => set({ detail: e.target.value })}
                placeholder="Local 12, entrada por el parqueadero"
                className={input}
              />
            </Field>

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-2">Ubicación del local en el mapa</span>
                <button
                  type="button"
                  onClick={() => void locate()}
                  disabled={!form.address.trim() || locating}
                  className="ease-ui flex h-10 items-center gap-2 rounded-xl bg-clapi-soft px-4 text-sm font-semibold text-clapi-ink disabled:opacity-40 can-hover:hover:brightness-95"
                >
                  <MapPin size={15} /> {locating ? "Ubicando…" : "Ubicar con Google"}
                </button>
              </div>
              <div className="h-[55svh] min-h-72 sm:h-80">
                <AddressMap markers={NO_MARKERS} chosen={coords.kind === "ok" ? coords.point : null} onChoose={(p) => set({ coords: formatPoint(p) })} focus={focus} />
              </div>
              {located ? (
                <p className={`text-xs ${located.kind === "ok" ? "text-ok" : "text-danger"}`}>{located.text}</p>
              ) : coords.kind === "ok" ? (
                <p className="text-xs text-ink-2">Punto marcado. Revisa que caiga en la puerta del local; para moverlo, arrástralo o toca otro lugar.</p>
              ) : (
                <p className="text-xs text-ink-3">Escribe la dirección y toca «Ubicar con Google», o marca el local en el mapa.</p>
              )}
              {form.address.trim() !== tried && coords.kind === "ok" && form.address.trim() !== "" && (
                <p className="text-xs text-gold-ink">Cambiaste la dirección: toca «Ubicar con Google» para mover el pin.</p>
              )}
              {coords.kind === "ok" && (
                <a
                  href={googleMapsLink(coords.point)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex w-fit items-center gap-1.5 text-xs font-semibold text-clapi-ink can-hover:hover:underline"
                >
                  <MapPin size={14} /> Ver en Google Maps que sea el local
                  <ExternalLink size={12} />
                </a>
              )}
              <details className="text-xs text-ink-2" open={coords.kind === "error"}>
                <summary className="cursor-pointer select-none py-1 font-medium">Pegar coordenadas de Google Maps (opcional)</summary>
                <div className="mt-1 flex flex-col gap-1.5">
                  <input
                    value={form.coords}
                    onChange={(e) => set({ coords: e.target.value })}
                    placeholder="3.37261, -76.53012"
                    aria-label="Coordenadas"
                    className={`${input} font-mono ${coords.kind === "error" ? "ring-2 ring-danger/60" : ""}`}
                  />
                  <p className="text-ink-3">Clic derecho sobre el local en Google Maps y clic en los números de arriba; en el celular, mantén presionado el local.</p>
                  {coords.kind === "error" && <p className="text-danger">{coords.message}</p>}
                </div>
              </details>
            </div>

            <Field label="Hora límite para pedir (opcional)">
              <div className="flex items-center gap-2">
                <input type="time" value={form.deadline} onChange={(e) => set({ deadline: e.target.value })} className={`${input} sm:max-w-44`} />
                {form.deadline && (
                  <button
                    type="button"
                    onClick={() => set({ deadline: "" })}
                    className="ease-ui h-11 shrink-0 rounded-xl px-3 text-xs font-semibold text-ink-2 can-hover:hover:bg-sunken"
                  >
                    Usar la de por defecto
                  </button>
                )}
              </div>
            </Field>
            <p className="-mt-1 text-xs text-ink-3">
              {form.deadline
                ? `Recibe servicios hasta las ${formatClock(form.deadline)}${form.deadline < (hours?.opensAt ?? "10:00") ? ", pasada la medianoche" : ""}.`
                : `Vacía: usa la hora límite por defecto${hours ? ` (${formatClock(hours.defaultDeadline)})` : ""}.`}
            </p>

            <label className="flex w-fit items-center gap-2 text-sm">
              <input type="checkbox" checked={form.active} onChange={(e) => set({ active: e.target.checked })} className="h-4 w-4 accent-clapi" />
              Activo (si no, el bot lo trata como un número desconocido)
            </label>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={!canSave || saving}
                className="ease-ui flex h-11 items-center gap-2 rounded-xl bg-clapi px-5 text-sm font-semibold text-white shadow-sm disabled:opacity-40"
              >
                {saving ? "Guardando…" : "Guardar"}
              </button>
              {error && <p className="text-sm text-danger">{error}</p>}
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl bg-gold-soft p-4 text-sm text-gold-ink">
            <p className="flex items-center gap-2 font-semibold">
              <Info size={16} /> Cómo ubicar el restaurante
            </p>
            <ol className="flex list-decimal flex-col gap-2 pl-5">
              <li>
                Escribe la <b>dirección</b> como sale en Google Maps y toca <b>«Ubicar con Google»</b> (también se ubica sola al salir del campo).{" "}
                <a href={mapsSearch} target="_blank" rel="noreferrer" className="font-semibold underline">
                  ¿No la sabes? Búscalo en Google Maps
                </a>
                .
              </li>
              <li>
                Mira en el mapa que el <b>pin amarillo</b> caiga en la puerta del local. Si no, arrástralo o toca el lugar correcto. En el celular, mueve el mapa hasta que la
                mira quede sobre el local y toca <b>«Marcar aquí»</b>.
              </li>
              <li>Guarda. Si Google no la encuentra, marca el local en el mapa o pega las coordenadas.</li>
            </ol>
            <p className="text-xs">
              El bot cobra cada domicilio desde este punto, así que un punto corrido cobra mal todos los pedidos de ese
              restaurante.
            </p>
          </div>
        </form>
      )}

      <section className="card overflow-hidden">
        <div className="flex items-center gap-2 border-b border-line px-5 py-4 text-sm font-semibold">
          <Store size={16} className="text-clapi" /> Restaurantes
          {list && <span className="ml-auto text-xs font-normal text-ink-3">{list.length} registrados</span>}
        </div>
        {list === null ? (
          <p className="px-5 py-12 text-center text-sm text-ink-3">Cargando restaurantes…</p>
        ) : filtered.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-ink-3">
            {list.length === 0 ? "Todavía no hay restaurantes. Agrega el primero." : "Ninguno coincide con la búsqueda."}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {filtered.map((r) => (
              <li key={r.id} className={`flex items-center gap-3 px-4 py-3 sm:px-5 ${r.active ? "" : "opacity-50"}`}>
                <span className="shrink-0"><PhotoButton name={r.name} photo={r.photo} className="h-12 w-12 bg-clapi/15 text-sm text-clapi-ink" onChange={(photo) => setPhoto(r.id, photo)} /></span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {r.name}
                    {!r.active && <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-ink-3">Inactivo</span>}
                    {r.orderDeadline && (
                      <span className="flex items-center gap-1 rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                        <Clock size={11} /> Hasta {formatClock(r.orderDeadline)}
                      </span>
                    )}
                    {!r.knownPickupLocation && (
                      <span className="rounded-md bg-danger-soft px-1.5 py-0.5 text-[11px] font-medium text-danger">Sin ubicar</span>
                    )}
                  </p>
                  <p className="truncate text-xs text-ink-2">
                    {r.phone ? `${formatPhone(r.phone)} · ` : ""}
                    {[r.knownPickupAddress, r.pickupDetail].filter(Boolean).join(", ") || "Sin dirección"}
                  </p>
                </div>
                {r.knownPickupLocation && (
                  <a
                    href={googleMapsLink(r.knownPickupLocation)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Ver ${r.name} en Google Maps`}
                    className="ease-ui flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink-3 can-hover:hover:bg-sunken can-hover:hover:text-clapi"
                  >
                    <MapPin size={16} />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => open(r)}
                  aria-label={`Editar ${r.name}`}
                  className="ease-ui flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink-3 can-hover:hover:bg-sunken can-hover:hover:text-clapi"
                >
                  <Pencil size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(r)}
                  aria-label={`Borrar ${r.name}`}
                  className="ease-ui flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink-3 can-hover:hover:bg-danger-soft can-hover:hover:text-danger"
                >
                  <Trash2 size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {deleting && (
        <ConfirmDialog
          title={`¿Borrar ${deleting.name}?`}
          points={[
            "Se borra del todo, no se puede deshacer. Si solo quieres pausarlo, desmárcalo como activo.",
            "Si escribe desde su número, el bot ya no lo reconoce.",
            "Sus viajes anteriores se conservan en los reportes.",
          ]}
          confirmLabel="Sí, borrar"
          onConfirm={() => remove(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-ink-2">{label}</span>
      {children}
    </label>
  );
}
