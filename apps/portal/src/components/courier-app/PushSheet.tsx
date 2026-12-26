"use client";

import { BellRing } from "lucide-react";
import { useEffect, useState } from "react";

import { COURIER_API, enablePush, getPushStatus, loadPublicKey, type PushStatus } from "@/lib/push";

/** Se avisa a la franja de arriba para que se quite sola cuando los avisos ya quedaron activos. */
export const PUSH_CHANGED_EVENT = "courier-push-changed";

const HELP: Partial<Record<PushStatus, string>> = {
  denied: "Las notificaciones están bloqueadas en este celular. Ve a los ajustes del celular, permite las notificaciones de esta app y vuelve a tocar el botón.",
  "needs-install": "Para recibir alertas toca Compartir → Añadir a pantalla de inicio y abre la app desde ese ícono.",
  "ios-too-old": "Actualiza tu iPhone (iOS 16.4 o más) para recibir alertas de pedidos.",
  unsupported: "Este navegador no puede recibir alertas. Abre la app desde Chrome (Android) o Safari (iPhone).",
};

/**
 * «Activa las alertas para ponerte en turno»: la hoja con el botón que las
 * activa en el mismo toque (en iPhone el permiso solo se pide dentro de un
 * toque). Al quedar activas llama a `onEnabled`, que sigue con lo que quería
 * hacer (ponerse en turno).
 */
export function PushSheet({ onEnabled, onClose }: { onEnabled: () => void; onClose: () => void }) {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // La llave se pide antes del toque: en iPhone no se puede esperar la red dentro de él.
    void loadPublicKey(COURIER_API);
    getPushStatus()
      .then(setStatus)
      .catch(() => {});
  }, []);

  async function activate() {
    setBusy(true);
    setError(null);
    try {
      const next = await enablePush(COURIER_API);
      setStatus(next);
      if (next === "on") {
        window.dispatchEvent(new Event(PUSH_CHANGED_EVENT));
        onEnabled();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo activar. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  const help = status ? HELP[status] : null;
  // «on» también: si el servidor no ve los avisos de este celular, tocar el botón los vuelve a guardar.
  const canTry = status !== "needs-install" && status !== "ios-too-old" && status !== "unsupported";

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-clapi-deep/60 backdrop-blur-[2px]" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="mx-auto w-full max-w-md rounded-t-[24px] bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-line" aria-hidden />
        <div className="mb-3 flex items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gold-soft text-gold-ink">
            <BellRing size={22} aria-hidden />
          </span>
          <p className="text-[17px] font-extrabold leading-tight tracking-[-0.02em] text-ink">Activa las alertas para ponerte en turno</p>
        </div>
        <p className="mb-4 text-[15px] font-semibold leading-relaxed text-ink-2">Así te suena cada pedido nuevo y cada cancelación, aunque la app esté cerrada o el celular bloqueado. Sin alertas no te enteras de tus pedidos.</p>
        {(error ?? help) && (
          <p role="alert" className="mb-3 rounded-xl bg-warn-soft px-3 py-2 text-xs font-semibold text-warn">
            {error ?? help}
          </p>
        )}
        <div className="flex gap-2.5">
          <button type="button" onClick={onClose} className="ease-ui h-12 flex-1 rounded-2xl bg-sunken text-sm font-bold text-ink-2 active:scale-[0.98]">
            Ahora no
          </button>
          {canTry && (
            <button type="button" disabled={busy} onClick={() => void activate()} className="ease-ui h-12 flex-[1.4] rounded-2xl bg-clapi text-sm font-bold text-white active:scale-[0.98] disabled:opacity-60">
              {busy ? "Activando…" : "Activar alertas"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
