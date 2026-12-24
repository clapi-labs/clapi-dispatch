"use client";

import { Crosshair } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { LEAFLET_CSS, loadLeaflet, OSM_TILES, type Leaflet } from "@/lib/leaflet";

export type MapPoint = { lat: number; lng: number };
export type AddressMarker = MapPoint & { kind: "current" | "stop" | "trip" | "match"; label: string };

const COLOR: Record<AddressMarker["kind"] | "chosen", string> = {
  current: "#6d28d9",
  stop: "#059669",
  trip: "#8b869c",
  match: "#2563eb",
  chosen: "#d97706",
};
const CALI: [number, number] = [3.4372, -76.5225];
/** Al enfocar un punto (lo que ubicó Google, el que ya tenía el restaurante) se acerca hasta aquí: a esta escala una cuadra se ve entera y un toque cae a pocos metros. */
const FOCUS_ZOOM = 17;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Un punto de color. `pad` agranda el área que responde al toque sin agrandar el
 * punto: con el dedo, uno de 14 px es casi imposible de tocar sin tocar el mapa de al lado.
 */
function dot(L: Leaflet, color: string, size: number, pad = 0) {
  const box = size + pad * 2;
  const html = `<div style="width:${box}px;height:${box}px;display:flex;align-items:center;justify-content:center"><div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.35)"></div></div>`;
  return L.divIcon({ html, className: "", iconSize: [box, box], iconAnchor: [box / 2, box / 2] });
}

/** Una pantalla táctil (celular o tableta): ahí el dedo tapa el lugar y no hay clic derecho. */
function useTouchScreen() {
  // Desde el primer render, para que los puntos no se redibujen (y el mapa no se reencuadre) al enterarse. El mapa solo se pinta en el navegador.
  const [touch] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
  return touch;
}

/**
 * El mapa de una dirección en revisión: el punto que tiene (morado), dónde
 * paró el domiciliario en cada entrega (verde) y el punto de cada pedido
 * (gris), y las direcciones parecidas para unirla (azul). Tocar un punto o
 * cualquier lugar del mapa lo elige (amarillo), y el elegido se arrastra para
 * afinarlo.
 *
 * En el celular, además: una mira fija en el centro y el botón «Marcar aquí».
 * Se mueve el mapa hasta que la mira quede sobre el lugar y se marca, sin que
 * el dedo tape nada ni haya que acertar de un toque.
 *
 * `focus` acerca el mapa a un punto (lo que ubicó Google, el punto guardado).
 */
export function AddressMap({
  markers,
  chosen,
  onChoose,
  focus = null,
}: {
  markers: AddressMarker[];
  chosen: MapPoint | null;
  onChoose: (p: MapPoint) => void;
  focus?: MapPoint | null;
}) {
  const mapEl = useRef<HTMLDivElement>(null);
  const L = useRef<Leaflet>(null);
  const map = useRef<Leaflet>(null);
  const layer = useRef<Leaflet>(null);
  const chosenMarker = useRef<Leaflet>(null);
  const choose = useRef(onChoose);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const touch = useTouchScreen();
  // Qué puntos hay, sin importar si la lista se volvió a pedir: la lista de Direcciones se refresca sola con cada cambio en los viajes y trae objetos nuevos aunque sean los mismos puntos.
  const framing = useMemo(() => markers.map((p) => `${p.kind}:${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join("|"), [markers]);
  const framed = useRef<string | null>(null);

  useEffect(() => {
    choose.current = onChoose;
  }, [onChoose]);

  useEffect(() => {
    let cancelled = false;
    loadLeaflet()
      .then((leaflet) => {
        if (cancelled || !mapEl.current || map.current) return;
        L.current = leaflet;
        map.current = leaflet.map(mapEl.current, { zoomControl: true, minZoom: 10, maxZoom: 19 }).setView(CALI, 13);
        leaflet.tileLayer(OSM_TILES, { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map.current);
        layer.current = leaflet.layerGroup().addTo(map.current);
        map.current.on("click", (e: { latlng: MapPoint }) => choose.current({ lat: e.latlng.lat, lng: e.latlng.lng }));
        setReady(true);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      framed.current = null;
    };
  }, []);

  // Si la caja del mapa cambia de tamaño (la barra del navegador del celular, el teclado, el formulario que se acomoda), Leaflet sigue creyendo el tamaño viejo y su centro deja de coincidir con la mira.
  useEffect(() => {
    const el = mapEl.current;
    if (!ready || !el || typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(() => map.current?.invalidateSize());
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [ready]);

  // Los puntos de la dirección: se redibujan cuando cambian, y el mapa los encuadra solo cuando son otros (no al refrescarse la lista, que le quitaba el zoom al usuario).
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    if (!ready || !leaflet || !m) return;
    layer.current.clearLayers();
    for (const p of markers) {
      const size = p.kind === "current" ? 20 : 14;
      const marker = leaflet
        .marker([p.lat, p.lng], { icon: dot(leaflet, COLOR[p.kind], size, touch ? 6 : 0), zIndexOffset: p.kind === "current" ? 500 : 0 })
        .addTo(layer.current);
      marker.bindTooltip(esc(p.label), { direction: "top", offset: [0, -10] });
      // Con el mouse, un clic en un punto lo elige. Con el dedo no: varios puntos quedan pegados y cualquier toque cerca caía en el de al lado, no donde se quería. Un toque solo muestra su nombre; el lugar exacto se marca con la mira.
      if (!touch) marker.on("click", () => choose.current({ lat: p.lat, lng: p.lng }));
    }
    if (framed.current === framing) return;
    framed.current = framing;
    if (markers.length === 1) m.setView([markers[0].lat, markers[0].lng], FOCUS_ZOOM);
    else if (markers.length > 1) m.fitBounds(markers.map((p) => [p.lat, p.lng]), { padding: [40, 40], maxZoom: 18 });
    // Sin ningún punto: Cali entera, para buscar el lugar.
    else m.setView(CALI, 13);
  }, [ready, markers, touch, framing]);

  // Un punto al que acercarse (lo declara quien usa el mapa): va después de encuadrar los puntos para ganarles.
  const focusLat = focus?.lat;
  const focusLng = focus?.lng;
  useEffect(() => {
    const m = map.current;
    if (!ready || !m || focusLat == null || focusLng == null) return;
    m.setView([focusLat, focusLng], Math.max(m.getZoom(), FOCUS_ZOOM));
  }, [ready, focusLat, focusLng]);

  // El punto elegido: con el mouse se arrastra para afinarlo y, al soltarlo, queda elegido donde cayó. Con el dedo no se agarra: su zona de toque le quitaba los toques al mapa de alrededor y arrastrarlo lo dejaba corrido del dedo; se mueve el mapa y se vuelve a marcar con la mira.
  const chosenLat = chosen?.lat;
  const chosenLng = chosen?.lng;
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    if (!ready || !leaflet || !m) return;
    chosenMarker.current?.remove();
    chosenMarker.current = null;
    if (chosenLat == null || chosenLng == null) return;
    const marker = leaflet
      .marker([chosenLat, chosenLng], { icon: dot(leaflet, COLOR.chosen, 22, 4), zIndexOffset: 1000, draggable: !touch, interactive: !touch, autoPan: false, keyboard: false })
      .addTo(m);
    marker.on("dragend", () => {
      const at = marker.getLatLng();
      choose.current({ lat: at.lat, lng: at.lng });
    });
    chosenMarker.current = marker;
  }, [ready, chosenLat, chosenLng, touch]);

  function markCenter() {
    const m = map.current;
    if (!m) return;
    const at = m.getCenter();
    choose.current({ lat: at.lat, lng: at.lng });
  }

  return (
    <div className="relative isolate h-full min-h-72 overflow-hidden rounded-2xl border border-line">
      <style>{LEAFLET_CSS}</style>
      <div ref={mapEl} className="absolute inset-0" />
      {touch && ready && (
        <>
          {/* La mira: no recibe toques, el mapa se mueve por debajo. */}
          <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 z-[900] -translate-x-1/2 -translate-y-1/2">
            <div className="relative size-9 rounded-full border-2 border-[#d97706] bg-white/20 shadow">
              <span className="absolute left-1/2 top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#d97706]" />
            </div>
          </div>
          <button
            type="button"
            onClick={markCenter}
            className="ease-ui absolute inset-x-0 bottom-3 z-[900] mx-auto flex h-11 w-fit items-center gap-2 rounded-xl bg-clapi px-5 text-sm font-semibold text-white shadow-lg"
          >
            <Crosshair size={16} /> Marcar aquí
          </button>
        </>
      )}
      {error && <p className="absolute inset-x-0 top-0 z-[900] bg-danger-soft px-3 py-2 text-xs text-danger">No cargó el mapa: {error}</p>}
    </div>
  );
}
