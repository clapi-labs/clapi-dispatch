"use client";

import { clock, NEEDS_PUSH_MESSAGE } from "@dispatch/shared/domain/courier-app";
import { signalState } from "@dispatch/shared/domain/gps";
import { MapPin, MapPinOff } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { useNow } from "@/lib/use-now";

import { useCourierApp } from "./CourierProvider";
import { useLocalAvatar } from "./prefs";
import { NoticesButton } from "./NoticesSheet";
import { PushSheet } from "./PushSheet";
import { Avatar, ConfirmSheet } from "./ui";

/**
 * Cabecera oscura compacta (#0D0B14) alineada con Dispatch:
 * avatar + nombre + switch de turno en marca + pill de conexión de tamaño fijo
 * («En línea» / «Sin señal») para que el header nunca salte.
 */
export function CourierHeader() {
  const { home, offline, busy, run } = useCourierApp();
  const [error, setError] = useState<string | null>(null);
  const [gpsHelp, setGpsHelp] = useState(false);
  const [pushSheet, setPushSheet] = useState(false);
  const now = useNow(5000);
  const [photo] = useLocalAvatar(home?.courier.photo ?? null);

  if (!home) {
    return (
      <header className="flex h-[56px] shrink-0 items-center justify-between bg-clapi-deep px-3.5 pt-[env(safe-area-inset-top)] text-white">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 animate-pulse rounded-full bg-white/10" />
          <div className="space-y-1">
            <div className="h-3.5 w-20 animate-pulse rounded bg-white/15" />
            <div className="h-2.5 w-16 animate-pulse rounded bg-white/10" />
          </div>
        </div>
        <div className="h-8 w-[104px] animate-pulse rounded-full bg-white/10" />
      </header>
    );
  }

  const { courier, gps } = home;
  const ending = courier.endingShift;
  const on = (courier.status === "available" || courier.status === "busy") && !ending;
  const paused = courier.status === "paused";
  const state = signalState(
    { lat: gps.updatedAt ? 0 : null, lng: gps.updatedAt ? 0 : null, locationUpdatedAt: gps.updatedAt, locationMoving: gps.moving },
    now,
  );
  const online = !offline && (state === "live" || state === "still");

  async function turnOn() {
    const failure = await run({ action: "shift_on" });
    // El servidor no ve avisos de este domiciliario: se le ofrece activarlos en vez de solo decírselo.
    if (failure === NEEDS_PUSH_MESSAGE) setPushSheet(true);
    else setError(failure);
  }

  async function toggle() {
    setError(null);
    if (on) {
      setError(await run({ action: "shift_off" }));
      return;
    }
    await turnOn();
  }

  const firstName = courier.name.split(" ")[0];
  const pillBase = "flex h-8 w-[108px] shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-bold transition-colors";

  return (
    <header className="shrink-0 border-b border-white/10 bg-clapi-deep px-3.5 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 text-white">
      <div className="flex items-center gap-2.5">
        <Link href="/m/perfil" aria-label="Ir a mi perfil" className="shrink-0 rounded-full focus-visible:outline-gold">
          <Avatar name={courier.name} photo={photo} size={36} onDark />
        </Link>

        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-extrabold leading-tight tracking-[-0.02em] text-white">{firstName}</p>
          <button
            type="button"
            role="switch"
            onClick={toggle}
            disabled={busy || paused}
            aria-checked={on || ending}
            className="mt-0.5 flex items-center gap-1.5 text-[11px] font-semibold focus-visible:outline-gold disabled:opacity-70"
          >
            <span
              className={`flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                paused ? "bg-danger" : ending ? "bg-warn" : on ? "bg-clapi" : "bg-white/20"
              }`}
            >
              <span
                className={`h-3 w-3 rounded-full shadow-xs transition-transform ${
                  on ? "translate-x-3 bg-gold" : ending ? "translate-x-3 bg-white" : "bg-white/80"
                }`}
              />
            </span>
            <span className={paused ? "text-danger" : ending ? "text-gold" : on ? "text-white/95" : "text-white/55"}>
              {paused ? "En pausa" : ending ? "Terminando" : on ? "En turno" : "Fuera de turno"}
            </span>
          </button>
        </div>

        <NoticesButton />

        {/* Pill de estado GPS de tamaño fijo (108×32) para que el header nunca salte */}
        {online ? (
          <span className={`${pillBase} bg-white/10 text-white ring-1 ring-white/15`} role="status">
            <MapPin size={14} className="shrink-0 text-ok" aria-hidden />
            <span>GPS activo</span>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setGpsHelp(true)}
            className={`${pillBase} animate-gps-blink bg-danger text-white shadow-xs`}
            role="alert"
          >
            <MapPinOff size={14} className="shrink-0" aria-hidden />
            <span>Sin GPS</span>
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-1.5 rounded-xl bg-danger/20 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-danger/40">
          {error}
        </p>
      )}

      {pushSheet && (
        <PushSheet
          onClose={() => setPushSheet(false)}
          onEnabled={() => {
            setPushSheet(false);
            void turnOn();
          }}
        />
      )}

      {gpsHelp && (
        <ConfirmSheet
          text={`${gps.updatedAt ? `Tu celular no manda la ubicación desde las ${clock(gps.updatedAt)}.` : "Tu celular todavía no manda la ubicación."} Mientras no llegue, no te asignamos pedidos nuevos. Abre Traccar Client y revisa que esté prendido y con el GPS activo. Si no se arregla, escríbele a la central.`}
          confirmLabel="Entendido"
          busy={false}
          onConfirm={() => setGpsHelp(false)}
          onCancel={() => setGpsHelp(false)}
        />
      )}
    </header>
  );
}
