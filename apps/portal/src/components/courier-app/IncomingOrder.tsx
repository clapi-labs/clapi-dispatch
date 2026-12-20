"use client";

import { BellRing } from "lucide-react";
import { useEffect } from "react";

import { useCourierApp } from "./CourierProvider";

/** Cuánto se queda la franja a la vista. */
const SHOW_MS = 4500;

/**
 * La franja de arriba que dice que llegó un pedido: se quita sola y no tapa la
 * pantalla. El pedido ya está en su ruta; tocarla solo la cierra.
 */
export function IncomingOrder() {
  const { incoming, dismissIncoming } = useCourierApp();
  useEffect(() => {
    if (!incoming) return;
    const id = setTimeout(dismissIncoming, SHOW_MS);
    return () => clearTimeout(id);
  }, [incoming, dismissIncoming]);
  if (!incoming) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4" role="status" aria-live="assertive">
      <button
        type="button"
        onClick={dismissIncoming}
        className="pointer-events-auto animate-toast-in flex w-full max-w-sm items-center gap-3 rounded-2xl bg-clapi px-4 py-3 text-left text-white shadow-xl ring-1 ring-white/20"
      >
        <BellRing size={22} className="shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-bold uppercase tracking-wider opacity-85">{incoming.errand ? "Nuevo encargo" : "Nuevo pedido"}</span>
          <span className="block truncate text-lg font-black tabular-nums">
            {incoming.code}
            {incoming.count > 1 && <span className="ml-2 text-xs font-bold opacity-85">y {incoming.count - 1} más</span>}
          </span>
        </span>
      </button>
    </div>
  );
}
