"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { isStandalone } from "@/lib/push";

import { LoginForm } from "./LoginForm";

/**
 * Lo que abre el enlace de WhatsApp (`/m/entrar?t=…`): gasta el código y deja la
 * sesión abierta en este celular. Lo hace la pantalla y no la visita, para que la
 * vista previa que WhatsApp arma del enlace no lo gaste antes que el domiciliario.
 */
export function EnterWithLink({ token }: { token: string }) {
  const router = useRouter();
  const started = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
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
  }, [router, token]);

  if (failed) return <LoginForm notice={failed} />;
  return (
    <div className="flex h-full items-center justify-center">
      <p className="animate-pulse text-base font-semibold text-ink-2">Entrando a tu app…</p>
    </div>
  );
}
