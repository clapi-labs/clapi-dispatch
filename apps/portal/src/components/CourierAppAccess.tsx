"use client";

import { Send } from "lucide-react";
import { useEffect, useState } from "react";

import { elapsedLabel } from "@/lib/format";

type Access = { enabled: boolean; replacesWhatsapp: boolean; lastLoginAt: string | null; passwordSetAt: string | null; sessions: number; alerts: boolean };

/**
 * «App del domiciliario» en la ficha de Flota (docs/APP-MOTORIZADOS.md): la
 * central le manda por WhatsApp el enlace con el que entra a `/m` (sin clave),
 * elige si la app le reemplaza los mensajes de pedidos de WhatsApp y puede
 * quitarle el acceso.
 */
export function CourierAppAccess({ courierId }: { courierId: number }) {
  const [access, setAccess] = useState<Access | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/couriers/${courierId}/app`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data: Access) => !cancelled && setAccess(data))
      .catch(() => !cancelled && setMessage({ ok: false, text: "No se pudo cargar el acceso a la app." }));
    return () => {
      cancelled = true;
    };
  }, [courierId]);

  async function send(method: "PUT" | "DELETE" | "POST", body?: Record<string, unknown>, done?: string) {
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/couriers/${courierId}/app`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => null);
    const data = (await res?.json().catch(() => ({}))) as Access & { error?: string };
    setBusy(false);
    if (!res?.ok) {
      setMessage({ ok: false, text: data.error ?? "No se pudo guardar. Intenta de nuevo." });
      return;
    }
    setAccess(data);
    if (done) setMessage({ ok: true, text: done });
  }

  async function sendLink() {
    await send("POST", undefined, "Enlace enviado por WhatsApp. Al tocarlo queda dentro, sin clave.");
  }

  return (
    <section>
      <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-3">App del domiciliario</p>
      {!access ? (
        message ? null : <p className="animate-pulse text-ink-3">Cargando…</p>
      ) : (
        <div className="flex flex-col gap-2.5">
          <p className="text-ink-2">
            {access.enabled ? (
              <>
                <span className="font-semibold text-ok">Con acceso</span>
                {access.lastLoginAt ? ` · entró hace ${elapsedLabel(new Date(access.lastLoginAt), new Date())}` : " · todavía no abre el enlace"}
                {access.sessions > 0 ? ` · ${access.sessions} ${access.sessions === 1 ? "celular" : "celulares"}` : ""}
                {access.sessions > 0 && (access.alerts ? <span className="text-ok"> · con avisos</span> : <span className="font-semibold text-warn"> · sin avisos: pídele que los active en la app</span>)}
              </>
            ) : (
              "Sin acceso: recibe todo por WhatsApp. También le llega el enlace solo cuando escribe «hola» o «app»."
            )}
          </p>

          <button type="button" disabled={busy} onClick={sendLink} className="ease-ui inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-clapi px-3 text-[11px] font-semibold text-white disabled:opacity-50">
            <Send size={12} /> {access.enabled ? "Mandar enlace otra vez por WhatsApp" : "Dar acceso y mandar enlace por WhatsApp"}
          </button>

          {access.enabled && (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={access.replacesWhatsapp}
                disabled={busy}
                onClick={() => send("PUT", { replacesWhatsapp: !access.replacesWhatsapp })}
                className="ease-ui flex w-full items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-2 text-left disabled:opacity-60 can-hover:hover:bg-clapi-soft"
              >
                <span className="min-w-0">
                  <span className="block font-semibold text-ink">La app reemplaza a WhatsApp</span>
                  <span className="block text-[11px] text-ink-3">
                    {access.replacesWhatsapp ? "Los pedidos y la ruta solo van en la app; por WhatsApp le llega un aviso corto." : "Sigue recibiendo los pedidos por WhatsApp; la app es una vista más."}
                  </span>
                </span>
                <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${access.replacesWhatsapp ? "bg-clapi" : "bg-ink-3/40"}`}>
                  <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${access.replacesWhatsapp ? "left-[18px]" : "left-0.5"}`} />
                </span>
              </button>
              {confirmRemove ? (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-danger-soft px-3 py-2 text-danger">
                  <span className="font-medium">¿Quitarle el acceso?</span>
                  <span className="flex gap-2">
                    <button type="button" onClick={() => setConfirmRemove(false)} className="font-semibold text-ink-2">
                      No
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setConfirmRemove(false);
                        await send("DELETE", undefined, "Acceso quitado: vuelve a WhatsApp.");
                      }}
                      className="font-semibold"
                    >
                      Sí, quitar
                    </button>
                  </span>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmRemove(true)} className="self-start text-[11px] font-semibold text-danger underline underline-offset-2">
                  Quitar acceso a la app
                </button>
              )}
            </>
          )}
        </div>
      )}
      {message && <p className={`mt-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${message.ok ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger"}`}>{message.text}</p>}
    </section>
  );
}
