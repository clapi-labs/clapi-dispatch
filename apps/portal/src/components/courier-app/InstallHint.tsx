"use client";

import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";

import { canPromptInstall, captureInstallPrompt, isStandalone, onInstallChange, platform, promptInstall, registerServiceWorker } from "@/lib/push";

const DISMISSED = "courier-install-dismissed";

/**
 * Franja delgada encima del header para instalar la app como PWA.
 * No tapa contenido y desaparece automáticamente cuando ya está instalada.
 */
export function InstallHint() {
  const [mode, setMode] = useState<"android" | "ios" | null>(null);

  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(DISMISSED) === "1";
    } catch {}
    const stop = captureInstallPrompt();
    registerServiceWorker()?.catch(() => {});
    const refresh = () => {
      if (dismissed || isStandalone()) return setMode(null);
      if (canPromptInstall()) return setMode("android");
      setMode(platform() === "ios" ? "ios" : null);
    };
    refresh();
    const off = onInstallChange(refresh);
    return () => {
      stop();
      off();
    };
  }, []);

  if (!mode) return null;

  function dismiss() {
    try {
      localStorage.setItem(DISMISSED, "1");
    } catch {}
    setMode(null);
  }

  return (
    <div className="shrink-0 bg-clapi text-white">
      <div className="mx-auto flex w-full max-w-md items-center gap-2 px-3 py-1.5 text-xs">
        <Download size={14} className="shrink-0 text-gold" aria-hidden />
        {mode === "android" ? (
          <button type="button" onClick={() => void promptInstall()} className="min-w-0 flex-1 truncate text-left font-bold text-white">
            Instala la app en tu celular
          </button>
        ) : (
          <p className="min-w-0 flex-1 truncate font-medium text-white/95">
            Instálala: <span className="font-bold text-white">Compartir → Añadir a inicio</span>
          </p>
        )}
        <button
          type="button"
          onClick={dismiss}
          aria-label="Cerrar aviso"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white/75 hover:bg-white/15 hover:text-white"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
