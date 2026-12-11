"use client";

import { signalState } from "@dispatch/shared/domain/gps";
import { isTripOpen, PHASE_LABEL, tripPhase } from "@dispatch/shared/domain/phase";
import { Eye, EyeOff, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type Ref } from "react";

import { useTrips } from "@/components/TripsProvider";
import { COURIER_STATUS, NO_SIGNAL } from "@/lib/courier-status";
import { initials, timeOfDay } from "@/lib/format";
import { LEAFLET_CSS, loadLeaflet, OSM_TILES, type Leaflet } from "@/lib/leaflet";
import type { MapCourier, MapRoute, Trip } from "@/lib/types";
import { useNow } from "@/lib/use-now";

/**
 * El mapa de Viajes: las motos en turno con su estado, hacia dónde va cada una
 * y, al tocar una, su ruta en el orden del WhatsApp. Solo para ver: no asigna
 * nada. Funciona igual en producción y en staging, sin el simulador.
 *
 * Liviano: este archivo (y Leaflet, que llega por CDN, y los mosaicos de
 * OpenStreetMap) se carga solo al abrir el mapa. Mientras está abierto, las
 * motos llegan con los viajes en la misma llamada de siempre (`TripsProvider`);
 * la ruta se pide solo al tocar una moto, y sale del OSRM propio. Los estados
 * no se calculan aquí: el de cada moto es el de la base, la señal la dice
 * `signalState` y la fase de cada pedido, `tripPhase`, como en el resto del portal.
 */

const CALI: [number, number] = [3.4372, -76.5225];

/** Pedidos sin moto más cerca que esto, en píxeles, se juntan en un solo punto. */
const CLUSTER_PX = 44;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Íconos de lucide (utensils y flag), en línea: los marcadores son HTML, no React.
const svg = (paths: string, size: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const UTENSILS = '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>';
const FLAG = '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>';

/** Rumbo de `a` a `b` en grados (0 = norte, en el sentido del reloj). La flecha
 *  lo redondea a 15°: así no se redibuja con cada metro que avanza. */
function bearing(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dy = b.lat - a.lat;
  const dx = (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180);
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

/** Cómo se ve una moto: el color de su estado, o gris si perdió la señal. */
function look(c: MapCourier, now: number) {
  const signal = signalState(c, now);
  const lost = signal !== "live" && signal !== "still";
  return { lost, ...(lost ? NO_SIGNAL : COURIER_STATUS[c.status]) };
}

/** `faded`: otra moto está elegida; esta se aclara para que su ruta se lea. */
function courierHtml(c: MapCourier, now: number, open: number, selected: boolean, faded: boolean) {
  const { lost, color } = look(c, now);
  // En amarillo, las iniciales en oscuro; en los demás colores, en blanco.
  const ink = !lost && c.status === "busy" ? "#0d0b14" : "#fff";
  // Hacia dónde va: una flecha oscura con borde blanco en el borde del círculo,
  // apuntando a su primera parada. Se ve sobre cualquier color de moto y de mapa.
  const arrow =
    c.next && !lost
      ? `<span style="position:absolute;inset:0;transform:rotate(${Math.round(bearing(c, c.next) / 15) * 15}deg)"><span style="position:absolute;left:50%;top:-11px;margin-left:-8px;width:0;height:0;border-left:8px solid transparent;border-right:8px solid transparent;border-bottom:11px solid #fff"></span><span style="position:absolute;left:50%;top:-7px;margin-left:-5px;width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:7px solid #0d0b14"></span></span>`
      : "";
  const badge =
    open > 1
      ? `<span style="position:absolute;top:-5px;right:-7px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:#0d0b14;color:#fff;font:700 10px/17px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff">${open}</span>`
      : "";
  const ring = selected ? "box-shadow:0 0 0 3px #fff,0 0 0 6px var(--clapi),0 2px 6px rgba(0,0,0,.35);" : "box-shadow:0 1px 4px rgba(0,0,0,.35);";
  return `<div style="position:relative;width:34px;height:34px;${faded ? "opacity:.4;" : ""}">${arrow}<div style="width:34px;height:34px;border-radius:50%;background:${color};color:${ink};border:2px ${lost ? "dashed" : "solid"} #fff;${ring}${lost ? "opacity:.8;" : ""}display:flex;align-items:center;justify-content:center;font:700 12px/1 system-ui,sans-serif;letter-spacing:-.02em">${esc(initials(c.name) || "·")}</div>${badge}</div>`;
}

/** Una parada de la ruta: restaurante (cuadrado morado, cubiertos) o entrega
 *  (círculo blanco, bandera), con su número en el orden de la ruta. */
function stopHtml(at: "restaurant" | "customer", n: number) {
  const number = `<span style="position:absolute;top:-6px;right:-6px;min-width:16px;height:16px;border-radius:8px;background:#0d0b14;color:#fff;font:700 10px/16px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff">${n}</span>`;
  return at === "restaurant"
    ? `<div style="position:relative;width:28px;height:28px;border-radius:8px;background:var(--clapi);color:#fff;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center">${svg(UTENSILS, 15)}${number}</div>`
    : `<div style="position:relative;width:28px;height:28px;border-radius:50%;background:#fff;color:var(--clapi);border:2.5px solid var(--clapi);box-shadow:0 1px 4px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center">${svg(FLAG, 14)}${number}</div>`;
}

/** Los pedidos sin moto: un punto chico por restaurante, que crece un poco si son varios. */
function pendingHtml(count: number) {
  const size = count >= 5 ? 16 : count >= 2 ? 13 : 10;
  return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:var(--warn);opacity:.85;border:2px solid #fff;box-shadow:0 1px 2px rgba(0,0,0,.3)"></div>`;
}

export default function TripsMap({ onClose }: { onClose: () => void }) {
  const { trips, mapCouriers, watchCouriers } = useTrips();
  // La señal se pierde con el paso del tiempo, no con un cambio en la base.
  const now = useNow(5000);

  const mapEl = useRef<HTMLDivElement>(null);
  const L = useRef<Leaflet>(null);
  const map = useRef<Leaflet>(null);
  const layers = useRef<{ couriers: Map<number, { marker: Leaflet; html: string; tip: string }>; pending: Leaflet; route: Leaflet } | null>(null);
  const select = useRef<(id: number | null) => void>(() => {});
  const panel = useRef<HTMLElement>(null);
  const fitted = useRef(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(13);
  const [showPending, setShowPending] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const [route, setRoute] = useState<{ courierId: number; data: MapRoute } | null>(null);
  const [routeError, setRouteError] = useState(false);

  // Mientras el mapa esté abierto, los viajes llegan con las motos.
  useEffect(() => {
    watchCouriers(true);
    return () => watchCouriers(false);
  }, [watchCouriers]);

  useEffect(() => {
    select.current = (id) => setSelected(id);
  });

  // El mapa, una sola vez.
  useEffect(() => {
    let cancelled = false;
    const el = mapEl.current;
    let observer: ResizeObserver | null = null;
    loadLeaflet()
      .then((leaflet) => {
        if (cancelled || !el || map.current) return;
        L.current = leaflet;
        const m = leaflet.map(el, { zoomControl: false, minZoom: 10, maxZoom: 19 }).setView(CALI, 13);
        leaflet.control.zoom({ position: "bottomright" }).addTo(m);
        leaflet.tileLayer(OSM_TILES, { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
        // Los pedidos sin moto van debajo de todo lo demás: nunca tapan una moto.
        m.createPane("pedidos").style.zIndex = "450";
        layers.current = {
          couriers: new Map(),
          pending: leaflet.layerGroup().addTo(m),
          route: leaflet.layerGroup().addTo(m),
        };
        // Tocar el mapa (no una moto) quita la ruta.
        m.on("click", () => select.current(null));
        m.on("zoomend", () => setZoom(m.getZoom()));
        map.current = m;
        // El panel cambia de tamaño (girar el celular, abrir la barra): el mapa se acomoda.
        observer = new ResizeObserver(() => m.invalidateSize());
        observer.observe(el);
        setReady(true);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      observer?.disconnect();
      map.current?.remove();
      map.current = null;
      layers.current = null;
    };
  }, []);

  // Cerrar con Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const couriers = useMemo(() => mapCouriers ?? [], [mapCouriers]);
  // Lo que lleva cada moto: sus viajes abiertos, como en Flota.
  const openByCourier = useMemo(() => {
    const byId = new Map<number, Trip[]>();
    for (const t of trips) if (t.courierId !== null && isTripOpen(t)) byId.set(t.courierId, [...(byId.get(t.courierId) ?? []), t]);
    return byId;
  }, [trips]);
  const pending = useMemo(() => trips.filter((t) => t.status === "pending" && t.pickupLocation), [trips]);

  // La moto elegida se fue del mapa (terminó el turno): se quita la ruta.
  const current = couriers.find((c) => c.id === selected) ?? null;
  const shownRoute = current && route?.courierId === current.id ? route.data : null;

  // Las motos se mueven en su lugar, sin redibujar el mapa.
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    const ls = layers.current;
    if (!ready || !leaflet || !m || !ls) return;
    const seen = new Set<number>();
    for (const c of couriers) {
      seen.add(c.id);
      const { lost, label } = look(c, now);
      const open = openByCourier.get(c.id)?.length ?? 0;
      const html = courierHtml(c, now, open, c.id === selected, selected !== null && c.id !== selected);
      const icon = () => leaflet.divIcon({ html, className: "", iconSize: [34, 34], iconAnchor: [17, 17] });
      const tip = `${esc(c.name)} · ${lost && c.locationUpdatedAt ? `sin señal desde ${timeOfDay(c.locationUpdatedAt)}` : label}`;
      // Las que tienen señal, encima de las que no; la elegida, encima de todas.
      // Con una elegida, las demás van debajo de sus paradas (2500).
      const z = c.id === selected ? 3000 : selected !== null ? 1000 : lost ? 1000 : 2000;
      const placed = ls.couriers.get(c.id);
      if (!placed) {
        const marker = leaflet.marker([c.lat, c.lng], { icon: icon(), zIndexOffset: z, riseOnHover: true, keyboard: true, title: c.name }).addTo(m);
        marker.on("click", () => select.current(c.id));
        marker.bindTooltip(tip, { direction: "top", offset: [0, -18] });
        ls.couriers.set(c.id, { marker, html, tip });
      } else {
        placed.marker.setLatLng([c.lat, c.lng]);
        // El ícono se cambia solo si cambió lo que muestra: cambiarlo reemplaza
        // el elemento, y un toque que cae justo en ese momento se pierde.
        if (placed.html !== html) placed.marker.setIcon(icon());
        if (placed.tip !== tip) placed.marker.setTooltipContent(tip);
        placed.marker.setZIndexOffset(z);
        placed.html = html;
        placed.tip = tip;
      }
    }
    for (const [id, placed] of ls.couriers) {
      if (!seen.has(id)) {
        placed.marker.remove();
        ls.couriers.delete(id);
      }
    }
    // La primera vez, el mapa encuadra a las motos; después no se mueve solo.
    if (!fitted.current && mapCouriers) {
      fitted.current = true;
      if (couriers.length === 1) m.setView([couriers[0].lat, couriers[0].lng], 15);
      else if (couriers.length > 1) m.fitBounds(couriers.map((c) => [c.lat, c.lng]), { padding: [48, 48], maxZoom: 16 });
    }
  }, [ready, couriers, mapCouriers, now, openByCourier, selected]);

  // Pedidos sin moto: en su restaurante, juntos si quedan cerca en pantalla.
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    const ls = layers.current;
    if (!ready || !leaflet || !m || !ls) return;
    ls.pending.clearLayers();
    if (!showPending) return;
    const groups = new Map<string, Trip[]>();
    for (const t of pending) {
      const p = m.project([t.pickupLocation!.lat, t.pickupLocation!.lng], zoom);
      const key = `${Math.floor(p.x / CLUSTER_PX)}:${Math.floor(p.y / CLUSTER_PX)}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    for (const group of groups.values()) {
      const lat = group.reduce((s, t) => s + t.pickupLocation!.lat, 0) / group.length;
      const lng = group.reduce((s, t) => s + t.pickupLocation!.lng, 0) / group.length;
      const names = [...new Set(group.map((t) => t.originRestaurantName))];
      const tip = `${group.length === 1 ? "1 pedido sin moto" : `${group.length} pedidos sin moto`} · ${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? "…" : ""}`;
      const size = group.length >= 5 ? 16 : group.length >= 2 ? 13 : 10;
      leaflet
        .marker([lat, lng], { pane: "pedidos", icon: leaflet.divIcon({ html: pendingHtml(group.length), className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2] }) })
        .bindTooltip(tip, { direction: "top", offset: [0, -6] })
        .addTo(ls.pending);
    }
  }, [ready, pending, showPending, zoom]);

  // La ruta de la moto elegida: se pide al tocarla, y otra vez solo si cambia lo que lleva.
  const routeKey = current ? `${current.id}|${current.status}|${(openByCourier.get(current.id) ?? []).map((t) => `${t.id}:${tripPhase(t)}`).join(",")}` : null;
  useEffect(() => {
    if (!routeKey) return;
    const id = Number(routeKey.split("|")[0]);
    const controller = new AbortController();
    fetch(`/api/couriers/${id}/ruta`, { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<MapRoute>) : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        setRoute({ courierId: id, data });
        setRouteError(false);
      })
      .catch((e: Error) => {
        if (e.name !== "AbortError") setRouteError(true);
      });
    return () => controller.abort();
  }, [routeKey]);

  // Dibuja la ruta elegida; al elegir otra o tocar el mapa, se quita la anterior.
  const drawnFor = useRef<number | null>(null);
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    const ls = layers.current;
    if (!ready || !leaflet || !m || !ls) return;
    ls.route.clearLayers();
    if (!shownRoute || !current) {
      drawnFor.current = null;
      return;
    }
    if (shownRoute.path.length >= 2) {
      // Por calle, una línea llena; en línea recta (OSRM no respondió), punteada.
      const dash = shownRoute.source === "calle" ? undefined : "8 8";
      leaflet.polyline(shownRoute.path, { color: "#fff", weight: 8, opacity: 0.9, interactive: false }).addTo(ls.route);
      leaflet.polyline(shownRoute.path, { color: "#532ce1", weight: 4.5, opacity: 0.95, dashArray: dash, interactive: false }).addTo(ls.route);
    }
    shownRoute.stops.forEach((s, i) => {
      if (!s.point) return;
      leaflet
        .marker([s.point.lat, s.point.lng], {
          icon: leaflet.divIcon({ html: stopHtml(s.at, i + 1), className: "", iconSize: [28, 28], iconAnchor: [14, 14] }),
          zIndexOffset: 2500,
        })
        .bindTooltip(`${i + 1}. ${esc(s.text)}`, { direction: "top", offset: [0, -16] })
        .addTo(ls.route);
    });
    // Al elegirla, el mapa muestra toda su ruta; si después se actualiza, no se mueve.
    if (drawnFor.current !== current.id) {
      drawnFor.current = current.id;
      const points: [number, number][] = [[current.lat, current.lng], ...shownRoute.path];
      if (points.length > 1) {
        // La ruta se encuadra en lo que queda libre: arriba va la leyenda y la
        // ficha de la moto tapa el fondo (celular) o la izquierda (computador).
        const box = panel.current?.getBoundingClientRect();
        const mobile = m.getSize().x < 640;
        const fit = mobile
          ? { paddingTopLeft: [28, 60], paddingBottomRight: [28, (box?.height ?? 200) + 28] }
          : { paddingTopLeft: [(box?.width ?? 320) + 40, 60], paddingBottomRight: [48, 48] };
        m.fitBounds(points, { ...fit, maxZoom: 16 });
      }
    }
  }, [ready, shownRoute, current]);

  const counts = useMemo(() => {
    const c = { available: 0, busy: 0, paused: 0, lost: 0 };
    for (const x of couriers) {
      if (look(x, now).lost) c.lost++;
      else if (x.status !== "offline") c[x.status]++;
    }
    return c;
  }, [couriers, now]);

  return (
    // En el celular, de borde a borde y sin esquinas, como un mapa de app; en el computador, una tarjeta.
    <div className="relative h-full min-h-[320px] overflow-hidden bg-surface sm:card">
      <style>{LEAFLET_CSS}</style>
      <div ref={mapEl} className="absolute inset-0" />

      {/* Arriba: cuántas motos hay en cada estado; es también la leyenda de los colores. */}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-[900] flex items-start justify-between gap-2">
        <p className="pointer-events-auto flex h-8 min-w-0 items-center gap-x-2.5 overflow-hidden whitespace-nowrap rounded-full bg-surface/95 px-3 text-xs font-semibold text-ink-2 shadow-sm backdrop-blur-sm">
          <Legend dot={COURIER_STATUS.available.dot} count={counts.available} label={counts.available === 1 ? "libre" : "libres"} />
          <Legend dot={COURIER_STATUS.busy.dot} count={counts.busy} label="en viaje" />
          {counts.paused > 0 && <Legend dot={COURIER_STATUS.paused.dot} count={counts.paused} label="emergencia" />}
          {counts.lost > 0 && <Legend dot={NO_SIGNAL.dot} count={counts.lost} label="sin señal" dashed />}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar el mapa"
          className="ease-ui pointer-events-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface text-ink-2 shadow-md active:scale-95 can-hover:hover:text-ink"
        >
          <X size={18} />
        </button>
      </div>

      {/* Abajo a la izquierda: mostrar u ocultar los pedidos sin moto. */}
      {pending.length > 0 && (
        <button
          type="button"
          aria-pressed={showPending}
          onClick={() => setShowPending((v) => !v)}
          title={showPending ? "Ocultar los pedidos sin moto" : "Mostrar los pedidos sin moto"}
          className={`ease-ui absolute bottom-3 left-2 z-[900] flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold shadow-sm active:scale-95 ${
            showPending ? "bg-surface text-ink-2" : "bg-surface/80 text-ink-3"
          }`}
        >
          <span className={`h-2.5 w-2.5 rounded-full border-2 border-surface ${showPending ? "bg-warn" : "bg-ink-3/50"}`} />
          <span className="tabular-nums">{pending.length}</span> sin moto
          {showPending ? <Eye size={14} /> : <EyeOff size={14} />}
        </button>
      )}

      {error && <p className="absolute inset-x-0 top-14 z-[900] mx-auto w-fit rounded-lg bg-danger-soft px-3 py-1.5 text-sm text-danger">{error}</p>}
      {ready && mapCouriers && couriers.length === 0 && (
        <p className="pointer-events-none absolute inset-x-0 top-14 z-[900] mx-auto w-fit rounded-lg bg-surface px-3 py-1.5 text-sm text-ink-3 shadow">
          Ninguna moto en turno con GPS.
        </p>
      )}

      {current && (
        <CourierPanel
          ref={panel}
          courier={current}
          now={now}
          trips={openByCourier.get(current.id) ?? []}
          route={shownRoute}
          failed={routeError && !shownRoute}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function Legend({ dot, label, count, dashed }: { dot: string; label: string; count: number; dashed?: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span className={`h-2.5 w-2.5 rounded-full ${dot} ${dashed ? "opacity-70" : ""}`} />
      <span className="tabular-nums text-ink">{count}</span> {label}
    </span>
  );
}

/** La moto elegida: foto (o iniciales), nombre, estado, lo que lleva y sus paradas en orden. */
function CourierPanel({
  ref,
  courier,
  now,
  trips,
  route,
  failed,
  onClose,
}: {
  ref: Ref<HTMLElement>;
  courier: MapCourier;
  now: number;
  trips: Trip[];
  route: MapRoute | null;
  failed: boolean;
  onClose: () => void;
}) {
  const { lost, label, chip } = look(courier, now);
  return (
    <section
      ref={ref}
      aria-label={`Ruta de ${courier.name}`}
      className="absolute inset-x-2 bottom-2 z-[900] flex max-h-[42%] flex-col overflow-hidden rounded-2xl bg-surface shadow-xl sm:inset-x-auto sm:bottom-auto sm:left-2 sm:top-12 sm:max-h-[calc(100%-3.5rem)] sm:w-80"
    >
      <header className="flex items-center gap-3 border-b border-line p-3">
        <span className="relative h-11 w-11 shrink-0">
          {route?.photo ? (
            // eslint-disable-next-line @next/next/no-img-element -- la foto es un data URL guardado en la base.
            <img src={route.photo} alt="" className="h-11 w-11 rounded-full object-cover" />
          ) : (
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-clapi text-sm font-bold text-white">{initials(courier.name) || "#"}</span>
          )}
          <span className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full ring-[3px] ring-surface ${lost ? NO_SIGNAL.dot : COURIER_STATUS[courier.status].dot}`} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{courier.name}</p>
          <span className={`mt-0.5 inline-block max-w-full truncate rounded-md px-2 py-0.5 text-xs font-semibold ${chip}`}>
            {label}
            {lost && courier.locationUpdatedAt ? ` desde ${timeOfDay(courier.locationUpdatedAt)}` : ""}
          </span>
        </div>
        <button type="button" onClick={onClose} aria-label="Quitar la ruta" className="ease-ui flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-3 can-hover:hover:bg-sunken">
          <X size={16} />
        </button>
      </header>

      <div className="no-scrollbar min-h-0 overflow-y-auto p-3 text-sm">
        {/* Lo que lleva, con la fase de cada pedido (la misma de su tarjeta en Viajes). */}
        {trips.length > 0 && (
          <p className="mb-2 text-xs text-ink-2">
            <span className="font-semibold text-ink">Lleva {trips.length === 1 ? "1 pedido" : `${trips.length} pedidos`}:</span>{" "}
            {trips.map((t) => `${t.code} (${PHASE_LABEL[tripPhase(t)].toLowerCase()})`).join(" · ")}
          </p>
        )}
        {!route && !failed && <p className="text-ink-3">Cargando la ruta…</p>}
        {failed && <p className="text-danger">No se pudo cargar la ruta.</p>}
        {route && route.stops.length === 0 && <p className="text-ink-3">Sin paradas pendientes.</p>}
        {route && route.stops.length > 0 && (
          <ol className="flex flex-col gap-1.5">
            {route.stops.map((s, i) => (
              <li key={`${s.kind}-${i}`} className="flex items-center gap-2">
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center text-[11px] font-bold ${
                    s.at === "restaurant" ? "rounded-md bg-clapi text-white" : "rounded-full border-2 border-clapi bg-surface text-clapi"
                  }`}
                >
                  {i + 1}
                </span>
                <span className={`min-w-0 ${i === 0 ? "font-semibold text-ink" : "text-ink-2"}`}>
                  {s.text}
                  {!s.point && <span className="text-ink-3"> · sin punto en el mapa</span>}
                </span>
              </li>
            ))}
          </ol>
        )}
        {route && route.source === "linea_recta" && route.path.length > 1 && (
          <p className="mt-2 text-xs text-ink-3">Ruta en línea recta: el mapa de calles no respondió.</p>
        )}
      </div>
    </section>
  );
}
