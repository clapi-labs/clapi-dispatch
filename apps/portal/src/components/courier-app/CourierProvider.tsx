"use client";

import type { AppHome } from "@dispatch/shared/db";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { playChime, unlockAudio } from "@/lib/sound";

/**
 * Los pedidos del domiciliario, compartidos por las tres pantallas: un solo
 * sondeo de `/api/m/home` cada 4 s mientras la app está a la vista (y al volver
 * a ella), y un solo lugar donde se mandan sus pasos al bot. Cuando aparece un
 * pedido nuevo, vibra y suena: es el aviso que reemplaza al mensaje largo de
 * WhatsApp.
 */

const POLL_MS = 4000;

export type CourierStep = { action: string; tripId?: number; debtId?: number };

type Context = {
  home: AppHome | null;
  /** «Sin conexión»: lo último que se pudo cargar sigue en pantalla. */
  offline: boolean;
  /** Un paso en vuelo: bloquea los botones para no mandarlo dos veces. */
  busy: boolean;
  refresh: () => Promise<void>;
  /** Manda el paso al bot; devuelve el motivo si no se pudo, o null si quedó hecho. */
  run: (step: CourierStep) => Promise<string | null>;
};

const CourierContext = createContext<Context | null>(null);

export function useCourierApp(): Context {
  const ctx = useContext(CourierContext);
  if (!ctx) throw new Error("useCourierApp va dentro de CourierProvider");
  return ctx;
}

export function CourierProvider({ children }: { children: React.ReactNode }) {
  const [home, setHome] = useState<AppHome | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const known = useRef<Set<number> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/m/home", { cache: "no-store" });
      if (res.status === 401) {
        window.location.replace("/m/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as AppHome;
      setHome(data);
      setOffline(false);
      // Un pedido que no estaba: avisa. La primera carga solo aprende lo que ya tiene.
      const ids = new Set(data.trips.map((t) => t.id));
      if (known.current && data.trips.some((t) => !known.current!.has(t.id))) {
        navigator.vibrate?.([220, 100, 220]);
        playChime();
      }
      known.current = ids;
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    // En un temporizador y no directo: cargar fija estado, y no debe hacerlo mientras monta.
    const first = setTimeout(() => void refresh(), 0);
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const id = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    // Los navegadores no dejan sonar nada hasta el primer toque.
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pointerdown", unlockAudio);
    };
  }, [refresh]);

  const run = useCallback(
    async (step: CourierStep) => {
      setBusy(true);
      try {
        const res = await fetch("/api/m/action", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(step),
        });
        if (res.status === 401) {
          window.location.replace("/m/login");
          return null;
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        await refresh();
        return res.ok ? null : (data.error ?? "No se pudo registrar. Intenta de nuevo.");
      } catch {
        return "Sin conexión: no se registró. Intenta de nuevo.";
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const value = useMemo(() => ({ home, offline, busy, refresh, run }), [home, offline, busy, refresh, run]);
  return <CourierContext.Provider value={value}>{children}</CourierContext.Provider>;
}
