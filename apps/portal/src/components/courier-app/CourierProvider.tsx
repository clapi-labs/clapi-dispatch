"use client";

import type { AppHome } from "@dispatch/shared/db";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { newTripIds } from "@/lib/new-orders";
import { freshNotices, maxNoticeId, unreadCount } from "@/lib/notices";
import { playNewOrder, unlockAudio } from "@/lib/sound";

import { uploadPendingPhoto } from "./prefs";
import { saveBackup } from "./session-backup";

/**
 * Los pedidos del domiciliario, compartidos por las tres pantallas: un solo
 * sondeo de `/api/m/home` cada 4 s mientras la app está a la vista (y al volver
 * a ella), y un solo lugar donde se mandan sus pasos al bot. Cuando aparece un
 * pedido nuevo, suena fuerte un par de segundos y sale una franja arriba que se
 * quita sola: es el aviso que reemplaza al mensaje largo de WhatsApp, y el
 * pedido ya está en su ruta. Con la app cerrada o el celular bloqueado avisa la
 * notificación (sw.js), y al abrir la app esas notificaciones se quitan.
 */

const POLL_MS = 4000;

export type CourierStep = { action: string; tripId?: number; debtId?: number; on?: boolean };

/** El pedido que acaba de llegar y está sonando. */
export type Incoming = { id: number; code: string; restaurant: string; errand: boolean; count: number };

/** El aviso que acaba de llegar (cancelación, cambio, «comida lista»…) y está sonando. */
export type IncomingNotice = { id: number; title: string; body: string; count: number };

/** El último aviso que abrió en este celular: lo de antes ya no cuenta como sin leer. */
const SEEN_KEY = "courier-notices-seen";

type Context = {
  home: AppHome | null;
  /** «Sin conexión»: lo último que se pudo cargar sigue en pantalla. */
  offline: boolean;
  /** Un paso en vuelo: bloquea los botones para no mandarlo dos veces. */
  busy: boolean;
  refresh: () => Promise<void>;
  /** Manda el paso al bot; devuelve el motivo si no se pudo, o null si quedó hecho. */
  run: (step: CourierStep) => Promise<string | null>;
  /** El pedido nuevo que está sonando, hasta que lo toque. */
  incoming: Incoming | null;
  dismissIncoming: () => void;
  /** Cuántos avisos no ha abierto. */
  unreadNotices: number;
  /** Lo anota como visto (al abrir la lista de avisos). */
  markNoticesSeen: () => void;
  /** El aviso nuevo que está sonando, hasta que lo toque. */
  incomingNotice: IncomingNotice | null;
  dismissIncomingNotice: () => void;
  /** La lista de avisos abierta. */
  noticesOpen: boolean;
  setNoticesOpen: (open: boolean) => void;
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
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const knownNotice = useRef<number | null>(null);
  const [incomingNotice, setIncomingNotice] = useState<IncomingNotice | null>(null);
  const [seenNotice, setSeenNotice] = useState(0);
  const [noticesOpen, setNoticesOpen] = useState(false);

  const dismissIncoming = useCallback(() => setIncoming(null), []);
  const dismissIncomingNotice = useCallback(() => setIncomingNotice(null), []);

  // Lo último que abrió, guardado en este celular (sin él, todo cuenta como sin leer).
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(SEEN_KEY));
      // En un temporizador: fijar estado no va directo mientras monta.
      if (saved > 0) setTimeout(() => setSeenNotice(saved), 0);
    } catch {}
  }, []);

  // Una copia de la sesión en la app, por si el celular le borra la cookie (session-backup.ts).
  useEffect(() => {
    void saveBackup();
  }, []);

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
      const fresh = newTripIds(known.current, [...ids]);
      if (fresh.length) {
        const trip = data.trips.find((t) => t.id === fresh[0])!;
        setIncoming({ id: trip.id, code: trip.code, restaurant: trip.pickup.restaurant, errand: trip.kind === "errand", count: fresh.length });
        playNewOrder();
      }
      known.current = ids;
      // Un aviso que no estaba: suena y sale la franja. La primera carga solo aprende lo que ya hay.
      const notices = data.notices ?? [];
      const news = freshNotices(knownNotice.current, notices);
      if (news.length) {
        setIncomingNotice({ id: news[0].id, title: news[0].title, body: news[0].body, count: news.length });
        playNewOrder();
      }
      knownNotice.current = maxNoticeId(notices);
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
    // Con la app a la vista no quedan avisos viejos en la barra del celular.
    const clearBar = () => {
      if (document.visibilityState !== "visible") return;
      void navigator.serviceWorker?.ready.then((reg) => reg.getNotifications().then((list) => list.forEach((n) => n.close()))).catch(() => {});
    };
    clearBar();
    document.addEventListener("visibilitychange", clearBar);
    // El aviso push llegó con la app a la vista: se mira ya, sin esperar el próximo sondeo.
    const onWorker = (event: MessageEvent) => {
      if (event.data?.type === "pedido-nuevo") void refresh();
    };
    navigator.serviceWorker?.addEventListener("message", onWorker);
    // Los navegadores no dejan sonar nada hasta el primer toque.
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      document.removeEventListener("visibilitychange", clearBar);
      navigator.serviceWorker?.removeEventListener("message", onWorker);
      window.removeEventListener("pointerdown", unlockAudio);
    };
  }, [refresh]);

  // La foto que quedó solo en este celular se sube al abrir la app, para que la central también la vea.
  const loaded = home !== null;
  useEffect(() => {
    if (loaded) void uploadPendingPhoto(refresh);
  }, [loaded, refresh]);

  // Durante el turno, la pantalla no se apaga: con la app a la vista suena el timbre. Se suelta al desconectarse.
  const onShift = !!home && home.courier.status !== "offline";
  useEffect(() => {
    if (!onShift || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible" || lock) return;
      try {
        const got = await navigator.wakeLock.request("screen");
        if (cancelled) void got.release();
        else {
          lock = got;
          got.addEventListener("release", () => {
            if (lock === got) lock = null;
          });
        }
      } catch {
        // Sin permiso o con ahorro de batería: el aviso sigue siendo la notificación.
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, [onShift]);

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

  const unreadNotices = home ? unreadCount(home.notices ?? [], seenNotice) : 0;
  const markNoticesSeen = useCallback(() => {
    const top = maxNoticeId(home?.notices ?? []);
    if (top <= seenNotice) return;
    setSeenNotice(top);
    try {
      localStorage.setItem(SEEN_KEY, String(top));
    } catch {}
  }, [home, seenNotice]);

  const value = useMemo(
    () => ({ home, offline, busy, refresh, run, incoming, dismissIncoming, unreadNotices, markNoticesSeen, incomingNotice, dismissIncomingNotice, noticesOpen, setNoticesOpen }),
    [home, offline, busy, refresh, run, incoming, dismissIncoming, unreadNotices, markNoticesSeen, incomingNotice, dismissIncomingNotice, noticesOpen],
  );
  return <CourierContext.Provider value={value}>{children}</CourierContext.Provider>;
}
