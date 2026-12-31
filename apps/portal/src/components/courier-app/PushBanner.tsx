"use client";

import { BellRing } from "lucide-react";
import { useEffect, useState } from "react";

import { COURIER_API, enablePush, getPushStatus, loadPublicKey, type PushStatus, syncPush } from "@/lib/push";

import { PUSH_CHANGED_EVENT } from "./PushSheet";

const TEXT: Partial<Record<PushStatus, string>> = {
  off: "Activa los avisos para que suene cuando te llegue un pedido.",
  denied: "Los avisos están bloqueados. Permite las notificaciones en los ajustes del celular.",
  "needs-install": "Para recibir avisos, toca Compartir → Añadir a inicio y abre la app desde ese ícono.",
  "ios-too-old": "Actualiza tu iPhone (iOS 16.4 o más) para recibir avisos de pedidos.",
  unsupported: "Este navegador no deja activar los avisos. Abre la app desde Chrome o entra a Perfil → Notificaciones.",
};

/** Franja que se queda hasta que este celular pueda avisar de un pedido nuevo. */
export function PushBanner() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // La llave se pide antes del toque: en iPhone no se puede esperar la red dentro de él.
    void loadPublicKey(COURIER_API);
    void syncPush(COURIER_API).catch(() => {});
    getPushStatus()
      .then(setStatus)
      .catch(() => setStatus("unsupported"));
    // Si se activaron desde la hoja de «ponerse en turno», la franja se quita sola.
    const recheck = () => void getPushStatus().then(setStatus).catch(() => {});
    window.addEventListener(PUSH_CHANGED_EVENT, recheck);
    return () => window.removeEventListener(PUSH_CHANGED_EVENT, recheck);
  }, []);

  const text = status && TEXT[status];
  if (!text) return null;

  async function activate() {
    setBusy(true);
    setError(null);
    try {
      setStatus(await enablePush(COURIER_API));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo activar. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-4 py-2.5 text-xs text-ink">
      <BellRing size={18} className="shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 font-semibold">{error ?? text}</p>
      {status === "off" && (
        <button type="button" onClick={() => void activate()} disabled={busy} className="ease-ui h-9 shrink-0 rounded-xl bg-clapi px-3 font-bold text-white disabled:opacity-50">
          {busy ? "Activando…" : "Activar avisos"}
        </button>
      )}
    </div>
  );
}
