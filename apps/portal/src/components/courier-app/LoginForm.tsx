"use client";

import Image from "next/image";
import { useState } from "react";

import logotipo from "@/assets/logotipo-clapi.svg";
import { BRAND } from "@/lib/brand";

/**
 * Pantalla de entrada de la app del domiciliario. No hay clave: el enlace para
 * entrar le llega por WhatsApp, que es la prueba de que el número es suyo. Con
 * `notice` se explica por qué volvió aquí (el enlace ya se usó, venció…).
 */
export function LoginForm({ notice }: { notice?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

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
          <p className="text-center text-xs text-ink-3">También puedes escribir «app» al WhatsApp de Clapi y te lo mandamos.</p>
        </form>
      )}
    </div>
  );
}
