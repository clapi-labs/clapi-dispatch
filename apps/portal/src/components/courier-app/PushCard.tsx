"use client";

import { BellRing, CheckCircle2 } from "lucide-react";
import { useEffect, useState } from "react";

import { COURIER_API, enablePush, getPushStatus, loadPublicKey, type PushStatus, syncPush } from "@/lib/push";

import { PUSH_CHANGED_EVENT } from "./PushSheet";
import { Card } from "./ui";

const HELP: Partial<Record<PushStatus, string>> = {
  off: "Actívalas para que suene cuando te llegue un pedido.",
  denied: "Están bloqueadas. Permite las notificaciones de esta app en los ajustes del celular y vuelve aquí.",
  "needs-install": "En iPhone toca Compartir → Añadir a inicio y abre la app desde ese ícono.",
  "ios-too-old": "Actualiza tu iPhone (iOS 16.4 o más) para recibir avisos de pedidos.",
  unsupported: "Este navegador no puede mostrar avisos. Abre la app desde Chrome.",
};

/** Las notificaciones de pedido nuevo en este celular: el mismo estado y botón de la franja, siempre a la mano en Perfil. */
export function PushCard() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // La llave se pide antes del toque: en iPhone no se puede esperar la red dentro de él.
    void loadPublicKey(COURIER_API);
    // Se guardan de nuevo en el servidor, si hace falta, sin que el estado espere a eso.
    void syncPush(COURIER_API).catch(() => {});
    getPushStatus()
      .then(setStatus)
      .catch(() => setStatus("unsupported"));
    const recheck = () => void getPushStatus().then(setStatus).catch(() => {});
    window.addEventListener(PUSH_CHANGED_EVENT, recheck);
    return () => window.removeEventListener(PUSH_CHANGED_EVENT, recheck);
  }, []);

  async function activate() {
    setBusy(true);
    setError(null);
    try {
      const next = await enablePush(COURIER_API);
      setStatus(next);
      if (next === "on") window.dispatchEvent(new Event(PUSH_CHANGED_EVENT));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo activar. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  const on = status === "on";

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${on ? "bg-ok-soft text-ok" : "bg-gold-soft text-gold-ink"}`}>
          {on ? <CheckCircle2 size={17} aria-hidden /> : <BellRing size={17} aria-hidden />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-extrabold tracking-[-0.01em] text-ink">Notificaciones de pedidos</h3>
          <p className="text-xs text-ink-2">{status === null ? "Revisando…" : on ? "Activadas en este celular. Te suena cada pedido nuevo." : (HELP[status] ?? "")}</p>
        </div>
      </div>
      {error && <p className="text-xs font-semibold text-danger">{error}</p>}
      {(status === "off" || on) && (
        <button
          type="button"
          onClick={() => void activate()}
          disabled={busy}
          className={`ease-ui h-11 rounded-xl text-sm font-bold disabled:opacity-50 ${on ? "bg-sunken text-ink-2" : "bg-clapi text-white"}`}
        >
          {busy ? "Activando…" : on ? "Volver a activar" : "Activar notificaciones"}
        </button>
      )}
    </Card>
  );
}
