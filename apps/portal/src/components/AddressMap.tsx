"use client";

import { useEffect, useRef, useState } from "react";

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
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function dot(L: Leaflet, color: string, size: number) {
  const html = `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.35)"></div>`;
  return L.divIcon({ html, className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

/**
 * El mapa de una dirección en revisión: el punto que tiene (morado), dónde
 * paró el domiciliario en cada entrega (verde) y el punto de cada pedido
 * (gris), y las direcciones parecidas para unirla (azul). Tocar un punto o
 * cualquier lugar del mapa lo elige (amarillo).
 */
export function AddressMap({ markers, chosen, onChoose }: { markers: AddressMarker[]; chosen: MapPoint | null; onChoose: (p: MapPoint) => void }) {
  const mapEl = useRef<HTMLDivElement>(null);
  const L = useRef<Leaflet>(null);
  const map = useRef<Leaflet>(null);
  const layer = useRef<Leaflet>(null);
  const chosenMarker = useRef<Leaflet>(null);
  const choose = useRef(onChoose);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    };
  }, []);

  // Los puntos de la dirección: se redibujan al cambiar de dirección y el mapa los encuadra.
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    if (!ready || !leaflet || !m) return;
    layer.current.clearLayers();
    for (const p of markers) {
      const marker = leaflet
        .marker([p.lat, p.lng], { icon: dot(leaflet, COLOR[p.kind], p.kind === "current" ? 20 : 14), zIndexOffset: p.kind === "current" ? 500 : 0 })
        .addTo(layer.current);
      marker.bindTooltip(esc(p.label), { direction: "top", offset: [0, -10] });
      marker.on("click", () => choose.current({ lat: p.lat, lng: p.lng }));
    }
    if (markers.length === 1) m.setView([markers[0].lat, markers[0].lng], 17);
    else if (markers.length > 1) m.fitBounds(markers.map((p) => [p.lat, p.lng]), { padding: [40, 40], maxZoom: 18 });
    // Sin ningún punto: Cali entera, para buscar el lugar.
    else m.setView(CALI, 13);
  }, [ready, markers]);

  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    if (!ready || !leaflet || !m) return;
    chosenMarker.current?.remove();
    chosenMarker.current = chosen ? leaflet.marker([chosen.lat, chosen.lng], { icon: dot(leaflet, COLOR.chosen, 22), zIndexOffset: 1000 }).addTo(m) : null;
  }, [ready, chosen]);

  return (
    <div className="relative isolate h-full min-h-72 overflow-hidden rounded-2xl border border-line">
      <style>{LEAFLET_CSS}</style>
      <div ref={mapEl} className="absolute inset-0" />
      {error && <p className="absolute inset-x-0 top-0 bg-danger-soft px-3 py-2 text-xs text-danger">No cargó el mapa: {error}</p>}
    </div>
  );
}
