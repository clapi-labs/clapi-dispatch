"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { chromeIntentUrl, isAndroidInAppBrowser } from "@/lib/in-app-browser";
import { isStandalone } from "@/lib/push";

import { LoginForm } from "./LoginForm";

/**
 * Lo que abre el enlace de WhatsApp (`/m/entrar?t=…`): gasta el código y deja la
 * sesión abierta en este celular. Lo hace la pantalla y no la visita, para que la
 * vista previa que WhatsApp arma del enlace no lo gaste antes que el domiciliario.
 * Si el enlace se abrió dentro de otra app (el navegador de WhatsApp en Android), no se
 * gasta todavía: ahí no se puede instalar y la sesión no pasaría a Chrome, así que primero
 * se ofrece abrirlo en Chrome, o entrar aquí sin instalar.
 */
export function EnterWithLink({ token }: { token: string }) {
  const router = useRouter();
  const started = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  // El navegador no cambia mientras la pantalla está abierta. `null` en el servidor: ahí no se sabe.
  const inApp = useSyncExternalStore(
    () => () => {},
    () => isAndroidInAppBrowser(navigator.userAgent),
    () => null,
  );
  const [stayHere, setStayHere] = useState(false);
  const chooseBrowser = inApp === true && !stayHere;

  useEffect(() => {
    if (inApp === null || chooseBrowser) return;
    // El código sirve una vez: sin esto, el doble efecto de desarrollo lo gastaría dos veces.
    if (started.current) return;
    started.current = true;
    fetch("/api/m/entrar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, installed: isStandalone() }),
    })
      .then(async (res) => {
        if (res.ok) {
          router.replace("/m");
          router.refresh();
          return;
        }
        const data = await res.json().catch(() => ({}));
        setFailed(data?.error ?? "No se pudo entrar. Pide un enlace nuevo.");
      })
      .catch(() => setFailed("No se pudo conectar. Revisa tu internet y vuelve a tocar el enlace."));
  }, [router, token, inApp, chooseBrowser]);

  if (failed) return <LoginForm notice={failed} />;
  if (chooseBrowser) {
    const chromeUrl = chromeIntentUrl(window.location.href);
    return (
      <div className="mx-auto flex h-full max-w-sm flex-col justify-center gap-4 px-6 text-center">
        <p className="text-xl font-extrabold">Ábrelo en Chrome</p>
        <p className="text-[15px] text-ink-2">Aquí no se puede instalar la app en tu celular. En Chrome sí, y queda con su ícono.</p>
        {chromeUrl && (
          <a href={chromeUrl} className="flex h-12 items-center justify-center rounded-xl bg-clapi text-base font-semibold text-white">
            Abrir en Chrome
          </a>
        )}
        <button type="button" onClick={() => setStayHere(true)} className="text-sm font-semibold text-clapi underline underline-offset-2">
          Entrar aquí, sin instalar
        </button>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center">
      <p className="animate-pulse text-base font-semibold text-ink-2">Entrando a tu app…</p>
    </div>
  );
}
