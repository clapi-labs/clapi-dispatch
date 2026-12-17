"use client";

import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";

import { canPromptInstall, captureInstallPrompt, isStandalone, onInstallChange, platform, promptInstall, registerServiceWorker } from "@/lib/push";

const DISMISSED = "courier-install-dismissed";

/**
 * Una franja para tener la app en la pantalla de inicio. En Android un toque la
 * instala; en iPhone no hay botón, así que dice dónde tocar. Instalada, o si la
 * descarta, no vuelve a salir. La sesión sirve igual sin instalar.
 */
export function InstallHint() {
  const [mode, setMode] = useState<"android" | "ios" | null>(null);

  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(DISMISSED) === "1";
    } catch {}
    const stop = captureInstallPrompt();
    // Chrome en Android solo ofrece instalar una página con service worker: el de la central, que solo
    // recibe avisos y no guarda nada en caché. Sin esto, «Instala la app» podía no salir nunca.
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
    <div className="mx-auto flex w-full max-w-md items-center gap-3 bg-clapi-soft px-4 py-2.5 text-sm text-clapi">
      <Download size={18} className="shrink-0" aria-hidden />
      {mode === "android" ? (
        <button type="button" onClick={() => void promptInstall()} className="min-w-0 flex-1 text-left font-semibold">
          Instala la app en tu celular
        </button>
      ) : (
        <p className="min-w-0 flex-1 font-medium">Para tenerla como app: toca Compartir y «Añadir a pantalla de inicio». Si no sale, ábrela primero en Safari.</p>
      )}
      <button type="button" onClick={dismiss} aria-label="Cerrar" className="shrink-0 p-1">
        <X size={16} />
      </button>
    </div>
  );
}
