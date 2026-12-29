"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import logotipo from "@/assets/logotipo-clapi.svg";
import { BRAND } from "@/lib/brand";
import { isStandalone } from "@/lib/push";

import { restoreFromBackup } from "./session-backup";

/**
 * Pantalla de entrada de la app del domiciliario. No hay clave: el enlace para
 * entrar le llega por WhatsApp, que es la prueba de que el número es suyo. Con
 * `notice` se explica por qué volvió aquí (el enlace ya se usó, venció…). Quien
 * instala la app (en iPhone no comparte la sesión del navegador donde abrió el
 * enlace) entra con su número y el código de 6 números del mismo mensaje.
 */
export function LoginForm({ notice }: { notice?: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [withCode, setWithCode] = useState(false);
  // Antes de pedir el enlace, intenta volver a entrar con la copia de la sesión (si hay).
  const [restoring, setRestoring] = useState(true);

  useEffect(() => {
    let alive = true;
    void restoreFromBackup().then((ok) => {
      if (!alive) return;
      if (ok) {
        router.replace("/m");
        router.refresh();
      } else setRestoring(false);
    });
    return () => {
      alive = false;
    };
  }, [router]);

  async function submitCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch("/api/m/entrar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: form.get("phone"), code: form.get("code"), installed: isStandalone() }),
    }).catch(() => null);
    if (res?.ok) {
      router.replace("/m");
      router.refresh();
      return;
    }
    setBusy(false);
    const data = await res?.json().catch(() => ({}));
    setError(data?.error ?? "No se pudo conectar. Intenta de nuevo.");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch("/api/m/enlace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: form.get("phone") }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setSent(true);
      return;
    }
    const data = await res?.json().catch(() => ({}));
    setError(data?.error ?? "No se pudo conectar. Intenta de nuevo.");
  }

  const field =
    "h-12 w-full rounded-xl border border-line bg-surface px-3.5 text-base text-ink outline-none focus-visible:border-clapi focus-visible:ring-2 focus-visible:ring-clapi/30";

  if (restoring) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="animate-pulse text-base font-semibold text-ink-2">Entrando a tu app…</p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full max-w-sm flex-col justify-center gap-6 px-6">
      <div className="flex flex-col items-center gap-2 rounded-2xl bg-clapi-deep px-4 py-7">
        <Image src={logotipo} alt={BRAND.platform.name} loading="eager" className="h-8 w-auto" />
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">Domiciliarios</p>
      </div>
      {sent ? (
        <div className="flex flex-col gap-3 text-center">
          <p className="text-lg font-bold text-ink">Revisa tu WhatsApp 📲</p>
          <p className="text-sm text-ink-2">Si tu número está registrado, te mandamos un enlace. Tócalo y quedas dentro: no tienes que volver a entrar.</p>
          <button type="button" onClick={() => setSent(false)} className="text-sm font-semibold text-clapi underline underline-offset-2">
            Escribir otro número
          </button>
        </div>
      ) : withCode ? (
        <form onSubmit={submitCode} className="flex flex-col gap-4">
          <p className="text-sm text-ink-2">Escribe tu número y el código de 6 números que venía en el mensaje del enlace.</p>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
            Tu número de WhatsApp
            <input name="phone" type="tel" inputMode="tel" required placeholder="300 123 4567" autoComplete="tel" autoFocus className={field} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
            Código
            <input name="code" type="text" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required placeholder="123456" autoComplete="one-time-code" className={`${field} tracking-[0.3em]`} />
          </label>
          {error && (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy} className="h-12 rounded-xl bg-clapi text-base font-semibold text-white disabled:opacity-60">
            {busy ? "Entrando…" : "Entrar"}
          </button>
          <button type="button" onClick={() => { setWithCode(false); setError(null); }} className="text-sm font-semibold text-clapi underline underline-offset-2">
            No tengo el código: mándame un enlace
          </button>
        </form>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          {notice && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{notice}</p>}
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
            Tu número de WhatsApp
            <input name="phone" type="tel" inputMode="tel" required placeholder="300 123 4567" autoComplete="tel" autoFocus className={field} />
          </label>
          {error && (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy} className="h-12 rounded-xl bg-clapi text-base font-semibold text-white disabled:opacity-60">
            {busy ? "Enviando…" : "Mándame el enlace por WhatsApp"}
          </button>
          <button type="button" onClick={() => { setWithCode(true); setError(null); }} className="text-sm font-semibold text-clapi underline underline-offset-2">
            Ya tengo un código
          </button>
          <p className="text-center text-xs text-ink-3">También puedes escribir «app» al WhatsApp de Clapi y te lo mandamos.</p>
        </form>
      )}
    </div>
  );
}
