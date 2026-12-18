"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
      setTimeout(remove, 400);
    }
  }
  for (const type of SWALLOWED) window.addEventListener(type, stop, options);
  setTimeout(remove, 8000);
}

/**
 * Botón táctil compacto para motorizados: se confirma manteniendo presionado
 * con barra y relleno de progreso de alto contraste.
 */
export function HoldButton({
  label,
  disabled,
  holdMs = 450,
  variant = "primary",
  onComplete,
}: {
  label: string;
  disabled?: boolean;
  holdMs?: number;
  variant?: "primary" | "secondary";
  onComplete: () => void;
}) {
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

  useEffect(() => {
    if (!disabled && done) {
      const id = setTimeout(() => setDone(false), 400);
      return () => clearTimeout(id);
    }
  }, [disabled, done]);

  const primary = variant === "primary";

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
      className={`relative w-full select-none overflow-hidden rounded-2xl transition-transform [-webkit-touch-callout:none] [touch-action:none] disabled:opacity-60 ${
        holding ? "scale-[0.985]" : ""
      } ${
        primary
          ? "h-12 bg-clapi text-white shadow-[0_5px_14px_rgb(83_44_225/0.3)]"
          : "h-10 border border-line bg-surface text-ink"
      }`}
    >
      <span
        aria-hidden
        className={`absolute inset-0 origin-left ${primary ? "bg-white/20" : "bg-clapi-soft"}`}
        style={{
          transform: holding || done ? "scaleX(1)" : "scaleX(0)",
          transition: holding ? `transform ${holdMs}ms linear` : "transform 160ms ease-out",
        }}
      />
      <span
        aria-hidden
        className={`absolute inset-x-0 bottom-0 h-1 origin-left ${primary ? "bg-gold" : "bg-clapi"}`}
        style={{
          transform: holding || done ? "scaleX(1)" : "scaleX(0)",
          transition: holding ? `transform ${holdMs}ms linear` : "transform 160ms ease-out",
        }}
      />
      <span className="relative flex flex-col items-center justify-center leading-tight">
        <span className={`flex items-center gap-1.5 font-extrabold tracking-[-0.01em] ${primary ? "text-[15px]" : "text-[13px]"}`}>
          {done && <Check size={17} strokeWidth={2.75} aria-hidden />}
          {label}
        </span>
        <span className={`text-[10px] font-semibold ${primary ? "text-white/80" : "text-ink-3"}`}>
          {done ? "Confirmado" : holding ? "Sigue presionando…" : "Mantén presionado"}
        </span>
      </span>
    </button>
  );
}
