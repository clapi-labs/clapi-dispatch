"use client";

import { Megaphone } from "lucide-react";
import { useEffect } from "react";

import { useCourierApp } from "./CourierProvider";

/** Cuánto se queda la franja a la vista. */
const SHOW_MS = 6000;

/**
 * La franja de arriba que dice que llegó un aviso (cancelación, cambio, «comida lista»…): suena y
 * se quita sola. Tocarla abre la lista de avisos con el texto completo.
 */
export function IncomingNotice() {
  const { incomingNotice, dismissIncomingNotice, setNoticesOpen } = useCourierApp();
  useEffect(() => {
    if (!incomingNotice) return;
    const id = setTimeout(dismissIncomingNotice, SHOW_MS);
    return () => clearTimeout(id);
  }, [incomingNotice, dismissIncomingNotice]);
  if (!incomingNotice) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4" role="status" aria-live="assertive">
      <button
        type="button"
        onClick={() => {
          dismissIncomingNotice();
          setNoticesOpen(true);
        }}
        className="pointer-events-auto animate-toast-in flex w-full max-w-sm items-center gap-3 rounded-2xl bg-clapi-deep px-4 py-3 text-left text-white shadow-xl ring-1 ring-white/20"
      >
        <Megaphone size={22} className="shrink-0 text-gold" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-extrabold">
            {incomingNotice.title}
            {incomingNotice.count > 1 && <span className="ml-2 text-xs font-bold opacity-85">y {incomingNotice.count - 1} más</span>}
          </span>
          <span className="line-clamp-2 block text-xs font-medium opacity-90">{incomingNotice.body}</span>
        </span>
      </button>
    </div>
  );
}
