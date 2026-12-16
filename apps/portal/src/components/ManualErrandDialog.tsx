"use client";

import { ShoppingBag, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** 16 px en celular: con menos, el iPhone hace zoom al tocar el campo. */
const FIELD =
  "ease-ui w-full min-w-0 rounded-xl bg-sunken px-3 text-base outline-none placeholder:text-ink-3 focus:ring-2 focus:ring-clapi/40 sm:text-sm";
const LABEL = "mb-1 block text-xs font-semibold text-ink-2";
const CHIP = "ease-ui h-10 min-w-0 flex-1 rounded-xl px-2 text-sm font-semibold";
const OPTIONAL = <span className="font-medium text-ink-3"> · opcional</span>;
const MISSING = <span className="font-medium text-warn"> · falta</span>;

/** Para empezar a escribir con un toque; lo demás se completa a mano. */
const STARTERS = ["Comprar", "Recoger", "Llevar", "Pagar"];

const digitsOf = (text: string) => text.replace(/\D/g, "");
const asMoney = (text: string) => (digitsOf(text) ? Number(digitsOf(text)).toLocaleString("es-CO") : "");

/**
 * Crear a mano un encargo (un mandado, una compra, una vuelta) desde un chat que
 * la central tiene tomado (docs/INTERVENCION-MANUAL.md, «Encargos»). Es abierto
 * a propósito: se escribe qué hay que hacer y lo que vale; dónde, la plata de la
 * compra y otra dirección de entrega son opcionales. Al crear, queda en Viajes
 * sin moto, lo asigna la central, y el chat vuelve al bot.
 *
 * `texts` son los mensajes que la central señaló: arrancan la descripción.
 */
export function ManualErrandDialog({
  conversationId,
  contactName,
  texts,
  onBack,
  onClose,
  onDone,
}: {
  conversationId: number;
  contactName: string;
  texts: string[];
  /** Volver al chat a señalar otros mensajes. */
  onBack: () => void;
  onClose: () => void;
  onDone: (created: { code: string }) => void;
}) {
  const [request, setRequest] = useState(() => texts.join("\n"));
  const [place, setPlace] = useState("");
  const [elsewhere, setElsewhere] = useState(false);
  const [deliverTo, setDeliverTo] = useState("");
  const [purchase, setPurchase] = useState("");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const amount = Number(digitsOf(price));
  const missing = [request.trim() ? null : "qué hay que hacer", elsewhere && !deliverTo.trim() ? "la dirección de entrega" : null, amount > 0 ? null : "el valor"].filter(Boolean);
  const canCreate = missing.length === 0 && !busy;

  async function create() {
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/conversations/${conversationId}`, {
      method: "POST",
      body: JSON.stringify({
        action: "manual_errand",
        request,
        place,
        deliverTo: elsewhere ? deliverTo : null,
        purchase: Number(digitsOf(purchase)) || null,
        price: amount,
      }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { code?: string; error?: string } | null;
    setBusy(false);
    if (res?.ok) return onDone({ code: String(data?.code ?? "") });
    setError(data?.error ?? "No se pudo crear el encargo. Intenta de nuevo.");
  }

  return createPortal(
    // Sin cerrar al tocar el fondo: perder lo que se escribió por un toque de más no vale la pena.
    <div className="fixed inset-0 z-60 flex items-end justify-center bg-clapi-deep/45 lg:items-center lg:p-6">
      <div role="dialog" aria-modal="true" aria-label="Resumen del encargo" className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-3xl bg-surface shadow-xl lg:max-h-[90dvh] lg:rounded-3xl">
        <div className="flex shrink-0 items-center gap-2 px-4 pb-1 pt-4">
          <ShoppingBag size={18} className="shrink-0 text-clapi" />
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-semibold">Nuevo encargo</h2>
            <p className="truncate text-xs text-ink-3">{contactName}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="ease-ui flex h-9 w-9 items-center justify-center rounded-xl text-ink-3 can-hover:hover:bg-sunken">
            <X size={18} />
          </button>
        </div>

        <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3 pt-2">
          <div>
            <label className={LABEL} htmlFor="me-request">
              ¿Qué hay que hacer?
              {!request.trim() && MISSING}
            </label>
            <textarea
              id="me-request"
              value={request}
              onChange={(e) => setRequest(e.target.value)}
              rows={4}
              maxLength={350}
              placeholder="Comprar 3 paquetes de tortillas en el Ara y un queso tajado…"
              className={`${FIELD} resize-none py-2.5 leading-5`}
            />
            {!request.trim() && (
              <div className="mt-2 flex flex-wrap gap-2">
                {STARTERS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      setRequest(`${s} `);
                      document.getElementById("me-request")?.focus();
                    }}
                    className="ease-ui h-8 rounded-lg bg-sunken px-2.5 text-xs font-semibold text-ink-2"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className={LABEL} htmlFor="me-price">
              Valor del encargo ($)
              {amount <= 0 && MISSING}
            </label>
            <input id="me-price" value={price} onChange={(e) => setPrice(asMoney(e.target.value))} inputMode="numeric" autoComplete="off" placeholder="8.000" className={`${FIELD} h-11`} />
          </div>

          <div>
            <label className={LABEL} htmlFor="me-place">
              ¿Dónde se compra o se recoge?
              {OPTIONAL}
            </label>
            <input id="me-place" value={place} onChange={(e) => setPlace(e.target.value)} maxLength={80} placeholder="Ara de la 25, droguería de la esquina…" autoComplete="off" className={`${FIELD} h-11`} />
          </div>

          <div>
            <label className={LABEL} htmlFor="me-purchase">
              Plata para la compra ($)
              {OPTIONAL}
            </label>
            <input id="me-purchase" value={purchase} onChange={(e) => setPurchase(asMoney(e.target.value))} inputMode="numeric" autoComplete="off" placeholder="20.000" className={`${FIELD} h-11`} />
          </div>

          <div>
            <p className={LABEL}>¿Dónde se entrega?</p>
            <div className="flex gap-2">
              {[
                { value: false, label: "Donde pidieron" },
                { value: true, label: "Otra dirección" },
              ].map((o) => (
                <button key={o.label} type="button" aria-pressed={elsewhere === o.value} onClick={() => setElsewhere(o.value)} className={`${CHIP} ${elsewhere === o.value ? "bg-clapi text-white" : "bg-sunken text-ink"}`}>
                  {o.label}
                </button>
              ))}
            </div>
            {elsewhere && (
              <input value={deliverTo} onChange={(e) => setDeliverTo(e.target.value)} maxLength={100} autoFocus placeholder="Cra 8 # 20-30, Caserío de Lili" aria-label="Dirección de entrega" autoComplete="off" className={`${FIELD} mt-2 h-11`} />
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-line px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3">
          {error && (
            <p role="alert" className="mb-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
              {error}
            </p>
          )}
          {!error && missing.length > 0 && <p className="mb-2 text-xs text-ink-3">Falta {missing.join(", ")}.</p>}
          <div className="flex gap-2">
            <button type="button" onClick={onBack} className="ease-ui flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-sunken px-3.5 text-sm font-semibold text-ink-2">
              <Undo2 size={15} /> Mensajes
            </button>
            <button type="button" onClick={() => void create()} disabled={!canCreate} className="ease-ui flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-clapi px-4 text-sm font-semibold text-white disabled:opacity-40">
              <ShoppingBag size={16} className="shrink-0" />
              <span className="truncate">
                {busy ? (
                  "Creando…"
                ) : (
                  <>
                    Crear<span className="hidden min-[360px]:inline"> y confirmar</span>
                  </>
                )}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
