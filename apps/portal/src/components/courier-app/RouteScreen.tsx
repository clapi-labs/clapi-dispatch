"use client";

import type { AppRoute } from "@/db/queries/courier-app";
import { useEffect, useRef, useState } from "react";

import { LEAFLET_CSS, loadLeaflet, OSM_TILES, type Leaflet } from "@/lib/leaflet";

import { useCourierApp } from "./CourierProvider";
import { Card } from "./ui";

const CALI = { lat: 3.4516, lng: -76.532 };
const REFRESH_MS = 10_000;

/** «Ruta»: el mapa con el trazado por calle, las paradas en orden, los km y el botón para abrirla en Waze. */
export function RouteScreen() {
  const { home } = useCourierApp();
  const [route, setRoute] = useState<AppRoute | null>(null);
  const [failed, setFailed] = useState(false);
  // La ruta se vuelve a pedir cuando cambia lo que lleva (recogió, entró otro pedido).
  const signature = home?.trips.map((t) => `${t.id}:${t.phase}`).join(",") ?? "";

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/m/ruta", { cache: "no-store" });
        if (res.status === 401) {
          window.location.replace("/m/login");
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as AppRoute;
        if (alive) {
          setRoute(data);
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [signature]);

  return (
    <div className="flex h-full flex-col">
      <h1 className="px-4 pb-2 pt-4 text-lg font-bold">Ruta</h1>
      <div className="relative min-h-[240px] flex-1">
        <RouteMap route={route} />
        {failed && <p className="absolute inset-x-3 top-3 z-[500] rounded-xl bg-warn-soft px-3 py-2 text-sm font-medium text-warn">Sin conexión: el mapa puede estar desactualizado.</p>}
      </div>
      <div className="flex shrink-0 flex-col gap-3 p-4">
        {!route ? (
          <p className="text-center text-sm text-ink-3">Cargando…</p>
        ) : route.steps.length === 0 ? (
          <Card className="text-center text-sm text-ink-2">No tienes paradas por ahora. Cuando te asignen un pedido, aquí ves por dónde ir.</Card>
        ) : (
          <>
            <ol className="flex flex-col gap-2.5">
              {route.steps.map((step, i) => (
                <li key={step.key} className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-clapi text-xs font-bold text-white">{i + 1}</span>
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold leading-snug">{step.title}</p>
                    {step.subtitle && <p className="text-sm text-ink-3">{step.subtitle}</p>}
                  </div>
                </li>
              ))}
            </ol>
            {route.km !== null && (
              <p className="flex items-center justify-center gap-2 border-t border-line pt-3 text-sm font-bold">
                {route.km.toLocaleString("es-CO")} km · {route.minutes} min{route.source === "linea_recta" && <span className="font-normal text-ink-3">(en línea recta)</span>}
              </p>
            )}
            {route.next && (
              <a href={route.next.waze} target="_blank" rel="noreferrer" className="flex h-12 items-center justify-center rounded-xl bg-clapi text-base font-bold text-white">
                Abrir en el mapa
              </a>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const pin = (bg: string, content: string, shape = "50%") =>
  `<div style="width:30px;height:30px;border-radius:${shape};background:${bg};color:#fff;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3)">${content}</div>`;

function RouteMap({ route }: { route: AppRoute | null }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet>(null);
  const layer = useRef<Leaflet>(null);
  const L = useRef<Leaflet>(null);
  const [ready, setReady] = useState(false);
  const fitted = useRef(false);

  // El mapa, una sola vez.
  useEffect(() => {
    let cancelled = false;
    const node = el.current;
    let observer: ResizeObserver | null = null;
    loadLeaflet()
      .then((leaflet) => {
        if (cancelled || !node || map.current) return;
        L.current = leaflet;
        const m = leaflet.map(node, { zoomControl: false, minZoom: 10, maxZoom: 19 }).setView(CALI, 13);
        leaflet.tileLayer(OSM_TILES, { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
        layer.current = leaflet.layerGroup().addTo(m);
        map.current = m;
        observer = new ResizeObserver(() => m.invalidateSize());
        observer.observe(node);
        setReady(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      observer?.disconnect();
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // Lo que se dibuja: el trazado, las paradas y la moto.
  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    if (!ready || !leaflet || !m || !route) return;
    layer.current.clearLayers();

    if (route.path.length >= 2) {
      leaflet.polyline(route.path, { color: "#fff", weight: 9, opacity: 0.9, interactive: false }).addTo(layer.current);
      leaflet.polyline(route.path, { color: "#532ce1", weight: 5, opacity: 0.95, dashArray: route.source === "linea_recta" ? "2 10" : undefined, interactive: false }).addTo(layer.current);
    }
    const bounds: [number, number][] = route.path.slice();
    route.steps.forEach((s, i) => {
      if (!s.point) return;
      const html = s.kind === "C" || s.kind === "W" ? pin("#0d0b14", "⚑") : pin("#f59e0b", String(i + 1), "8px");
      leaflet.marker([s.point.lat, s.point.lng], { icon: leaflet.divIcon({ html, className: "", iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(layer.current);
      bounds.push([s.point.lat, s.point.lng]);
    });
    if (route.position) {
      leaflet.marker([route.position.lat, route.position.lng], { zIndexOffset: 1000, icon: leaflet.divIcon({ html: pin("#532ce1", "🛵"), className: "", iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(layer.current);
      bounds.push([route.position.lat, route.position.lng]);
    }
    // Se acomoda la primera vez que hay algo que mostrar; después el mapa es del domiciliario.
    if (!fitted.current && bounds.length) {
      fitted.current = true;
      if (bounds.length === 1) m.setView(bounds[0], 16);
      else m.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
    }
  }, [ready, route]);

  return (
    <>
      <style>{LEAFLET_CSS}</style>
      <div ref={el} className="absolute inset-0" role="img" aria-label="Mapa con tu ruta" />
    </>
  );
}
