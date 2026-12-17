"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";

import logotipo from "@/assets/logotipo-clapi.svg";
import { BRAND } from "@/lib/brand";
import { isStandalone } from "@/lib/push";

/** Entrar con el número de WhatsApp y la clave que le dio la central. */
export function LoginForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch("/api/m/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: form.get("phone"), password: form.get("password"), installed: isStandalone() }),
    }).catch(() => null);
    if (res?.ok) {
      router.replace("/m");
      router.refresh();
      return;
    }
    const data = await res?.json().catch(() => ({}));
    setError(data?.error ?? "No se pudo conectar. Intenta de nuevo.");
    setBusy(false);
  }

  const field =
    "h-12 w-full rounded-xl border border-line bg-surface px-3.5 text-base text-ink outline-none focus-visible:border-clapi focus-visible:ring-2 focus-visible:ring-clapi/30";

  return (
    <div className="mx-auto flex h-full max-w-sm flex-col justify-center gap-6 px-6">
      <div className="flex flex-col items-center gap-2 rounded-2xl bg-clapi-deep px-4 py-7">
        <Image src={logotipo} alt={BRAND.platform.name} loading="eager" className="h-8 w-auto" />
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">Domiciliarios</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
          Tu número de WhatsApp
          <input name="phone" type="tel" inputMode="tel" required placeholder="300 123 4567" autoComplete="username" autoFocus className={field} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
          Tu clave
          <input name="password" type="password" required autoComplete="current-password" className={field} />
        </label>
        {error && (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className="h-12 rounded-xl bg-clapi text-base font-semibold text-white disabled:opacity-60">
          {busy ? "Entrando…" : "Entrar"}
        </button>
        <p className="text-center text-xs text-ink-3">¿No tienes clave? Pídesela a la central.</p>
      </form>
    </div>
  );
}
