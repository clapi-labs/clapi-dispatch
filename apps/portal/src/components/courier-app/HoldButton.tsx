"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/**
 * Al completar un paso la pantalla cambia con el dedo todavía encima, y los
 * botones del paso siguiente quedan en otras posiciones: al soltar, el celular
 * manda un toque al botón que quedó debajo (al completar «Ya recogí» se abría
 * «¿El cliente no contesta?»). Desde que se completa se ignora todo hasta que
 * suelta, y también el toque que llega justo después, lo mantenga lo que lo
 * mantenga.
 */
const RELEASES = new Set(["pointerup", "touchend", "mouseup", "keyup"]);
const SWALLOWED = ["click", "pointerup", "touchend", "mouseup", "keyup"];

function swallowUntilRelease() {
  let released = false;
  const options = { capture: true, passive: false };
  const remove = () => {
    for (const type of SWALLOWED) window.removeEventListener(type, stop, options);
  };
  function stop(e: Event) {
    e.preventDefault();
    e.stopPropagation();
    if (!released && RELEASES.has(e.type)) {
      released = true;
      // El toque que el celular manda al soltar llega en seguida: se espera un poco y se deja de ignorar.
      setTimeout(remove, 400);
    }
  }
  for (const type of SWALLOWED) window.addEventListener(type, stop, options);
  // Por si nunca llega el soltar (se bloqueó el celular): nunca más que esto.
  setTimeout(remove, 8000);
}

/**
 * El botón del paso: no se confirma con un toque sino manteniéndolo presionado
 * un instante, mientras se va llenando. Así un roce en el bolsillo o un toque
 * apurado en la moto no marca «Entregado». Soltar antes lo cancela.
 */
export function HoldButton({ label, disabled, holdMs = 400, onComplete }: { label: string; disabled?: boolean; holdMs?: number; onComplete: () => void }) {
  const [holding, setHolding] = useState(false);
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  useEffect(() => () => stop(), []);

  function start() {
    if (disabled || done || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setHolding(false);
      setDone(true);
      navigator.vibrate?.(40);
      swallowUntilRelease();
      onComplete();
    }, holdMs);
  }

  // Si el paso no se pudo registrar, el botón vuelve a estar disponible.
  useEffect(() => {
    if (!disabled && done) {
      const id = setTimeout(() => setDone(false), 400);
      return () => clearTimeout(id);
    }
  }, [disabled, done]);

  return (
    <button
      type="button"
      disabled={disabled && !done}
      onPointerDown={(e) => {
        if (e.button === 0) start();
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={stop}
      aria-label={`Mantén presionado para marcar: ${label}`}
      className="relative h-11 w-full select-none overflow-hidden rounded-2xl bg-clapi text-white [-webkit-touch-callout:none] [touch-action:none] disabled:opacity-60"
    >
      <span
        aria-hidden
        className="absolute inset-0 origin-left bg-white/30"
        style={{ transform: holding || done ? "scaleX(1)" : "scaleX(0)", transition: holding ? `transform ${holdMs}ms linear` : "transform 160ms ease-out" }}
      />
      <span className="relative flex flex-col items-center justify-center leading-tight">
        <span className="flex items-center gap-2 text-[15px] font-extrabold">
          {done && <Check size={20} aria-hidden />}
          {label}
        </span>
        <span className="text-[10px] font-medium text-white/75">{done ? "Listo" : holding ? "Sigue presionando…" : "Mantén presionado"}</span>
      </span>
    </button>
  );
}
