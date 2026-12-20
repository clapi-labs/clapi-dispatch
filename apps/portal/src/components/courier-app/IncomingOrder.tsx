"use client";

import { BellRing } from "lucide-react";
import { useRouter } from "next/navigation";

import { useCourierApp } from "./CourierProvider";

/**
 * Pantalla completa de pedido nuevo: se queda, con el timbre sonando, hasta que
 * el domiciliario la toca. Es lo más parecido a la llamada de un viaje nuevo
 * que puede hacer una página web con la app a la vista.
 */
export function IncomingOrder() {
  const { incoming, dismissIncoming } = useCourierApp();
  const router = useRouter();
  if (!incoming) return null;
  return (
    <button
      type="button"
      onClick={() => {
        dismissIncoming();
        router.push("/m");
      }}
      aria-label="Ver el pedido nuevo"
      className="fixed inset-0 z-50 flex animate-pulse flex-col items-center justify-center gap-6 bg-clapi px-8 text-center text-white"
    >
      <BellRing size={72} aria-hidden />
      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold uppercase tracking-widest opacity-90">{incoming.errand ? "Nuevo encargo" : "Nuevo pedido"}</p>
        <p className="text-6xl font-black tabular-nums">{incoming.code}</p>
        <p className="text-2xl font-bold">{incoming.restaurant}</p>
        {incoming.count > 1 && <p className="text-sm font-semibold opacity-90">y {incoming.count - 1} más</p>}
      </div>
      <span className="mt-4 rounded-2xl bg-white px-10 py-4 text-xl font-black text-clapi">Ver pedido</span>
    </button>
  );
}
