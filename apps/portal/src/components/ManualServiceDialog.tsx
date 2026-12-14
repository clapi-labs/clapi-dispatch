"use client";

import { Check, Copy, MapPin, PackagePlus, WandSparkles, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { parseOrderText, type ParsedOrderText } from "@dispatch/shared/domain/manual-service";

import { copyText } from "@/lib/clipboard";
import { captionOf } from "@/lib/media";
import type { ServiceQuote } from "@/lib/service-quote";
import type { ChatMessage } from "@/lib/types";

type Payment = "efectivo" | "transferencia" | "datafono";

const PAYMENTS: { key: Payment; label: string }[] = [
  { key: "efectivo", label: "Efectivo" },
  { key: "transferencia", label: "Transferencia" },
  { key: "datafono", label: "Datáfono" },
];

/** «Ya está lista» es 0; ninguna ficha elegida es «no lo dijo». */
const READY: { minutes: number; label: string }[] = [
  { minutes: 0, label: "Ya está" },
  { minutes: 5, label: "5 min" },
  { minutes: 10, label: "10 min" },
  { minutes: 15, label: "15 min" },
  { minutes: 20, label: "20 min" },
  { minutes: 30, label: "30 min" },
];

/** 16 px en celular: con menos, el iPhone hace zoom al tocar el campo. */
const FIELD =
  "ease-ui h-11 w-full min-w-0 rounded-xl bg-sunken px-3 text-base outline-none placeholder:text-ink-3 focus:ring-2 focus:ring-clapi/40 sm:text-sm";
const LABEL = "mb-1 block text-xs font-semibold text-ink-2";
const CHIP = "ease-ui h-10 rounded-xl px-3.5 text-sm font-semibold";

/** Más de cuatro líneas o muy largo: la tarjeta lo corta y hace falta «Ver todo». */
const isLong = (text: string) => text.length > 150 || text.split("\n").length > 4;

const money = (n: number) => n.toLocaleString("es-CO");
const digitsOf = (text: string) => text.replace(/\D/g, "");
const asMoney = (text: string) => (digitsOf(text) ? money(Number(digitsOf(text))) : "");

const FIELD_NAMES: Record<keyof ParsedOrderText, string> = {
  address: "dirección",
  detail: "torre o apto",
  phone: "teléfono",
  name: "nombre",
  payment: "pago",
};

/**
 * Crear el servicio a mano desde el chat que la central tiene tomado, cuando el
 * bot se trabó (docs/INTERVENCION-MANUAL.md, «Crear un servicio a mano»). Pensado
 * para el celular: una hoja que sube desde abajo, campos grandes y fichas para
 * lo que se toca en vez de escribirse.
 *
 * Los últimos mensajes del restaurante van dentro de la misma hoja: «Usar» lee
 * el mensaje (el ticket con «Cliente:», «Teléfono:»… o una frase suelta) y
 * rellena lo que encuentra; el texto también se puede seleccionar o copiar para
 * pegarlo en un campo. «Ubicar y cotizar» pone la dirección en el mapa y
 * sugiere el valor de la tabla, que se cambia. Al crear, el servicio queda
 * confirmado, el restaurante recibe su confirmación y el chat vuelve al bot.
 */
export function ManualServiceDialog({
  conversationId,
  restaurantName,
  messages,
  onClose,
  onDone,
}: {
  conversationId: number;
  restaurantName: string;
  messages: ChatMessage[];
  onClose: () => void;
  onDone: (created: { code: string }) => void;
}) {
  const [address, setAddress] = useState("");
  const [detail, setDetail] = useState("");
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [ready, setReady] = useState<number | null>(null);
  const [price, setPrice] = useState("");
  const [priceTouched, setPriceTouched] = useState(false);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [collect, setCollect] = useState("");
  const [notes, setNotes] = useState("");

  const [located, setLocated] = useState<ServiceQuote | null>(null);
  const [locating, setLocating] = useState(false);
  const [filled, setFilled] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  // Un ticket largo se ve corto; «Ver todo» lo abre para leer lo que «Usar» va a tomar.
  const [expanded, setExpanded] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Lo que escribió el restaurante, lo más nuevo primero; los fotos sin texto no sirven aquí.
  const fromChat = useMemo(
    () =>
      messages
        .filter((m) => m.role === "restaurant")
        .map((m) => ({ id: m.id, text: (m.media ? captionOf(m.text) : m.text).trim() }))
        .filter((m) => m.text)
        .slice(-8)
        .reverse(),
    [messages],
  );

  const phoneDigits = digitsOf(phone).replace(/^57(?=\d{10}$)/, "");
  const phoneOk = phoneDigits.length === 10;
  const amount = Number(digitsOf(price));
  const canCreate = address.trim().length > 0 && phoneOk && amount > 0 && !busy;

  /** Cambia la dirección: lo que se ubicó ya no es de esta. */
  function editAddress(next: string) {
    setAddress(next);
    setLocated(null);
  }

  function apply(parsed: ParsedOrderText) {
    const keys = Object.keys(parsed) as (keyof ParsedOrderText)[];
    if (parsed.address) editAddress(parsed.address);
    if (parsed.detail) setDetail(parsed.detail);
    if (parsed.phone) setPhone(parsed.phone);
    if (parsed.name) setName(parsed.name);
    if (parsed.payment) setPayment(parsed.payment);
    setFilled(keys.length ? `Rellené: ${keys.map((k) => FIELD_NAMES[k]).join(", ")}` : "No encontré datos en ese mensaje: cópialos a mano");
  }

  async function locate() {
    if (!address.trim() || locating) return;
    setLocating(true);
    setError(null);
    const res = await fetch(`/api/conversations/${conversationId}`, { method: "POST", body: JSON.stringify({ action: "quote", address }) }).catch(() => null);
    setLocating(false);
    const data = (await res?.json().catch(() => null)) as (ServiceQuote & { error?: string }) | null;
    if (!res?.ok || !data) return setError(data?.error ?? "No se pudo ubicar la dirección. Escribe el valor tú.");
    setLocated(data);
    // La sugerencia no pisa lo que la central ya escribió.
    if (data.price != null && !priceTouched) setPrice(money(data.price));
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/conversations/${conversationId}`, {
      method: "POST",
      body: JSON.stringify({
        action: "service",
        address,
        detail,
        phone: phoneDigits,
        name,
        readyInMinutes: ready,
        price: amount,
        payment,
        collect: payment === "efectivo" || payment === "datafono" ? Number(digitsOf(collect)) || null : null,
        notes,
        location: located?.location ?? null,
        neighborhood: located?.neighborhood ?? null,
      }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { code?: string; error?: string } | null;
    setBusy(false);
    if (res?.ok) return onDone({ code: String(data?.code ?? "") });
    setError(data?.error ?? "No se pudo crear el servicio. Intenta de nuevo.");
  }

  return createPortal(
    // Sin cerrar al tocar el fondo: perder lo que se escribió por un toque de más no vale la pena.
    <div className="fixed inset-0 z-60 flex items-end justify-center bg-clapi-deep/45 lg:items-center lg:p-6">
      <form
        onSubmit={create}
        role="dialog"
        aria-modal="true"
        aria-label="Crear servicio"
        className="flex max-h-[94dvh] w-full max-w-lg flex-col rounded-t-3xl bg-surface shadow-xl lg:max-h-[90dvh] lg:rounded-3xl"
      >
        <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-4">
          <PackagePlus size={18} className="shrink-0 text-clapi" />
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-semibold">Crear servicio</h2>
            <p className="truncate text-xs text-ink-3">{restaurantName}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="ease-ui flex h-9 w-9 items-center justify-center rounded-xl text-ink-3 can-hover:hover:bg-sunken">
            <X size={18} />
          </button>
        </div>

        <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pb-3 pt-1">
          <div>
            <label className={LABEL} htmlFor="ms-address">
              Dirección de entrega *
            </label>
            <input id="ms-address" value={address} onChange={(e) => editAddress(e.target.value)} placeholder="Cra 8 # 20-30, Caserío de Lili" autoComplete="off" className={FIELD} />
            <div className="mt-1.5 flex items-start gap-2">
              <button
                type="button"
                onClick={() => void locate()}
                disabled={!address.trim() || locating}
                className="ease-ui flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-clapi-soft px-3 text-xs font-semibold text-clapi-ink disabled:opacity-40"
              >
                <MapPin size={13} /> {locating ? "Ubicando…" : "Ubicar y cotizar"}
              </button>
              <p className="min-w-0 flex-1 pt-1.5 text-xs leading-snug text-ink-2" aria-live="polite">
                {located === null
                  ? "Ubica la dirección en el mapa y sugiere el valor."
                  : !located.found
                    ? "No la pude ubicar en el mapa: escribe el valor tú. El domiciliario irá con la dirección tal cual."
                    : located.coverage === "fuera"
                      ? `Queda fuera de las zonas de servicio${located.neighborhood ? ` (${located.neighborhood})` : ""}. Tú decides si se hace.`
                      : located.price == null
                        ? `Ubicada${located.neighborhood ? ` en ${located.neighborhood}` : ""}. No salió precio de la tabla: escribe el valor.`
                        : `Ubicada${located.neighborhood ? ` en ${located.neighborhood}` : ""}${located.km != null ? ` · ${located.km.toLocaleString("es-CO")} km` : ""} · la tabla dice $ ${money(located.price)}${located.coverage === "cerca" ? " (cerca del borde de la zona)" : ""}.`}
              </p>
            </div>
          </div>

          <div>
            <label className={LABEL} htmlFor="ms-detail">
              Torre, apto o casa
            </label>
            <input id="ms-detail" value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Torre 3 apto 702" autoComplete="off" className={FIELD} />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className={LABEL} htmlFor="ms-phone">
                Teléfono del cliente *
              </label>
              <input
                id="ms-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                inputMode="tel"
                autoComplete="off"
                placeholder="3001234567"
                aria-invalid={phone !== "" && !phoneOk}
                className={`${FIELD} ${phone !== "" && !phoneOk ? "ring-2 ring-danger/50" : ""}`}
              />
              {phone !== "" && !phoneOk && <p className="mt-1 text-xs text-danger">Tiene que ser de 10 dígitos.</p>}
            </div>
            <div>
              <label className={LABEL} htmlFor="ms-name">
                Nombre del cliente
              </label>
              <input id="ms-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Opcional" autoComplete="off" className={FIELD} />
            </div>
          </div>

          <div>
            <p className={LABEL}>¿En cuánto está lista la comida?</p>
            <div className="flex flex-wrap gap-2">
              {READY.map((r) => (
                <button
                  key={r.minutes}
                  type="button"
                  aria-pressed={ready === r.minutes}
                  onClick={() => setReady(ready === r.minutes ? null : r.minutes)}
                  className={`${CHIP} ${ready === r.minutes ? "bg-clapi text-white" : "bg-sunken text-ink"}`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={LABEL} htmlFor="ms-price">
              Valor del domicilio ($) *
            </label>
            <input
              id="ms-price"
              value={price}
              onChange={(e) => {
                setPrice(asMoney(e.target.value));
                setPriceTouched(true);
              }}
              inputMode="numeric"
              autoComplete="off"
              placeholder="6.000"
              className={FIELD}
            />
          </div>

          <div>
            <p className={LABEL}>Pago del cliente</p>
            <div className="flex flex-wrap gap-2">
              {PAYMENTS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  aria-pressed={payment === p.key}
                  onClick={() => setPayment(payment === p.key ? null : p.key)}
                  className={`${CHIP} ${payment === p.key ? "bg-clapi text-white" : "bg-sunken text-ink"}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {(payment === "efectivo" || payment === "datafono") && (
              <input
                value={collect}
                onChange={(e) => setCollect(asMoney(e.target.value))}
                inputMode="numeric"
                autoComplete="off"
                placeholder="Valor que cobra el domiciliario ($), opcional"
                aria-label="Valor que cobra el domiciliario"
                className={`${FIELD} mt-2`}
              />
            )}
          </div>

          <div>
            <label className={LABEL} htmlFor="ms-notes">
              Nota para el domiciliario
            </label>
            <textarea
              id="ms-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="Casa blanca, billete de 100 mil…"
              className="ease-ui min-h-16 w-full resize-none rounded-xl bg-sunken px-3 py-2.5 text-base leading-5 outline-none placeholder:text-ink-3 focus:ring-2 focus:ring-clapi/40 sm:text-sm"
            />
          </div>

          {fromChat.length > 0 && (
            <div className="rounded-2xl bg-chat p-2.5">
              <p className="mb-2 px-1 text-xs font-semibold text-ink-2">Del chat con el restaurante</p>
              {filled && (
                <p role="status" className="mb-2 flex items-center gap-1.5 rounded-lg bg-surface px-2.5 py-1.5 text-xs font-medium text-clapi-ink">
                  <Check size={13} className="shrink-0" /> {filled}
                </p>
              )}
              <ul className="flex flex-col gap-2">
                {fromChat.map((m) => (
                  <li key={m.id} className="rounded-xl bg-surface p-2.5 shadow-sm">
                    {/* El texto se puede seleccionar: se copia un pedazo y se pega en el campo. */}
                    <p className={`select-text whitespace-pre-wrap text-sm leading-snug text-ink wrap-anywhere ${expanded === m.id ? "" : "line-clamp-4"}`}>{m.text}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => apply(parseOrderText(m.text))} className="ease-ui flex h-9 items-center gap-1.5 rounded-lg bg-clapi px-3 text-xs font-semibold text-white">
                        <WandSparkles size={13} /> Usar
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (await copyText(m.text)) {
                            setCopied(m.id);
                            setTimeout(() => setCopied((current) => (current === m.id ? null : current)), 1500);
                          }
                        }}
                        className="ease-ui flex h-9 items-center gap-1.5 rounded-lg bg-sunken px-3 text-xs font-semibold text-ink-2"
                      >
                        {copied === m.id ? <Check size={13} /> : <Copy size={13} />} {copied === m.id ? "Copiado" : "Copiar"}
                      </button>
                      {isLong(m.text) && (
                        <button
                          type="button"
                          aria-expanded={expanded === m.id}
                          onClick={() => setExpanded(expanded === m.id ? null : m.id)}
                          className="ease-ui h-9 rounded-lg px-2 text-xs font-semibold text-clapi-ink"
                        >
                          {expanded === m.id ? "Ver menos" : "Ver todo"}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-line px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3">
          {error ? (
            <p role="alert" className="mb-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
              {error}
            </p>
          ) : (
            <p className="mb-2 text-xs leading-snug text-ink-3">Queda confirmado y en Viajes. El restaurante recibe su confirmación y el chat vuelve al bot.</p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="ease-ui h-11 rounded-xl bg-sunken px-4 text-sm font-semibold text-ink-2">
              Cancelar
            </button>
            <button type="submit" disabled={!canCreate} className="ease-ui flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-clapi px-4 text-sm font-semibold text-white disabled:opacity-40">
              <PackagePlus size={16} className="shrink-0" />
              <span className="truncate">{busy ? "Creando…" : "Crear y confirmar"}</span>
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
