"use client";

import { Check, MapPin, PackagePlus, Pencil, Plus, Sparkles, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { customerPhoneDigits, parseOrderText, type ParsedOrderText } from "@dispatch/shared/domain/manual-service";

import type { ServiceQuote } from "@/lib/service-quote";

type Payment = "efectivo" | "transferencia" | "datafono";
type Key = "address" | "detail" | "phone" | "name" | "notes";

const PAYMENTS: { key: Payment; label: string }[] = [
  { key: "efectivo", label: "Efectivo" },
  { key: "transferencia", label: "Transferencia" },
  { key: "datafono", label: "Datáfono" },
];

/** «Ya está lista» es 0; ninguna ficha elegida es «no lo dijo». */
const READY: { minutes: number; label: string }[] = [
  { minutes: 0, label: "Ya" },
  { minutes: 5, label: "5" },
  { minutes: 10, label: "10" },
  { minutes: 15, label: "15" },
  { minutes: 20, label: "20" },
  { minutes: 30, label: "30" },
];

/** 16 px en celular: con menos, el iPhone hace zoom al tocar el campo. */
const FIELD =
  "ease-ui h-11 w-full min-w-0 rounded-xl bg-sunken px-3 text-base outline-none placeholder:text-ink-3 focus:ring-2 focus:ring-clapi/40 sm:text-sm";
const LABEL = "mb-1 block text-xs font-semibold text-ink-2";
const CHIP = "ease-ui h-10 min-w-0 flex-1 rounded-xl px-1 text-[13px] font-semibold sm:px-2 sm:text-sm";

const money = (n: number) => n.toLocaleString("es-CO");
const digitsOf = (text: string) => text.replace(/\D/g, "");
const asMoney = (text: string) => (digitsOf(text) ? money(Number(digitsOf(text))) : "");

/** El teléfono tal cual lo escribió el restaurante, sin 57 ni espacios; uno de otro país puede llevar el «+». */
const tenDigits = (text: string) => customerPhoneDigits(text) ?? digitsOf(text);
const showPhone = (digits: string) => (/^\d{10}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : digits);

/** Lo que devuelve el bot al leer los mensajes señalados (texto e imágenes). */
type BotRead = {
  address: string | null;
  detail: string | null;
  phone: string | null;
  name: string | null;
  payment: Payment | null;
  collect: number | null;
  notes: string | null;
  readyInMinutes: number | null;
  deliveries: number;
  images: number;
};

/** Lo que dicen varios mensajes juntos: de cada dato vale el último que aparece. */
function readMessages(texts: string[]): ParsedOrderText {
  return texts.reduce<ParsedOrderText>((all, text) => ({ ...all, ...parseOrderText(text) }), {});
}

/**
 * Un dato del resumen. Si ya lo tiene, es una línea con un check que se toca
 * para corregirlo; si falta, es el campo para escribirlo.
 */
function Line({
  label,
  filled,
  display,
  required,
  onEdit,
  children,
}: {
  label: string;
  filled: boolean;
  display: string;
  required?: boolean;
  onEdit: () => void;
  children: React.ReactNode;
}) {
  if (filled) {
    return (
      <button type="button" onClick={onEdit} aria-label={`Corregir ${label.toLowerCase()}`} className="ease-ui flex min-h-11 w-full items-center gap-2.5 rounded-xl bg-ok-soft px-3 py-2 text-left">
        <Check size={15} className="shrink-0 text-ok" />
        <span className="w-[4.5rem] shrink-0 text-xs font-semibold text-ink-2">{label}</span>
        <span className="min-w-0 flex-1 text-sm font-medium text-ink wrap-anywhere">{display}</span>
        <Pencil size={13} className="shrink-0 text-ink-3" />
      </button>
    );
  }
  return (
    <div>
      <label className={LABEL}>
        {label}
        {required && <span className="font-medium text-warn"> · falta</span>}
      </label>
      {children}
    </div>
  );
}

/**
 * Crear el servicio a mano desde el chat que la central tiene tomado, cuando el
 * bot se trabó (docs/INTERVENCION-MANUAL.md, «Crear un servicio a mano»).
 *
 * La central ya señaló en el chat los mensajes donde el restaurante dio los
 * datos (`texts`, en orden). Esta hoja los lee y arma el resumen: lo que
 * encontró sale en una línea cada dato, y solo lo que falta queda como campo.
 * Primero los lee aquí mismo (al instante) y después el bot los lee con su
 * mismo lector, que entiende frases sueltas y fotos: lo que el bot encuentra
 * completa o corrige lo que la central no ha tocado.
 * La dirección se ubica sola y trae el valor de la tabla, que se cambia.
 * Al crear, el servicio queda confirmado, el restaurante recibe su
 * confirmación y el chat vuelve al bot.
 */
export function ManualServiceDialog({
  conversationId,
  restaurantName,
  texts,
  messageIds,
  onBack,
  onClose,
  onDone,
}: {
  conversationId: number;
  restaurantName: string;
  texts: string[];
  /** Los mensajes señalados, para que el bot los lea (también las fotos). */
  messageIds: number[];
  /** Volver al chat a señalar otros mensajes; lo elegido se conserva. */
  onBack: () => void;
  onClose: () => void;
  onDone: (created: { code: string }) => void;
}) {
  const read = useMemo(() => readMessages(texts), [texts]);

  const [address, setAddress] = useState(read.address ?? "");
  const [detail, setDetail] = useState(read.detail ?? "");
  const [phone, setPhone] = useState(read.phone ? tenDigits(read.phone) : "");
  const [name, setName] = useState(read.name ?? "");
  const [notes, setNotes] = useState("");
  const [payment, setPayment] = useState<Payment | null>(read.payment ?? null);
  const [collect, setCollect] = useState("");
  const [ready, setReady] = useState<number | null>(read.readyInMinutes ?? null);
  const [price, setPrice] = useState("");

  // Qué dato se está corrigiendo, y qué datos opcionales se abrieron con «+».
  const [editing, setEditing] = useState<Key | null>(null);
  const [added, setAdded] = useState<Key[]>([]);

  const [located, setLocated] = useState<ServiceQuote | null>(null);
  const [locating, setLocating] = useState(Boolean(read.address));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const priceTouchedRef = useRef(false);
  // Lo que la central ya escribió o eligió: lo que lea el bot no lo pisa.
  const touched = useRef(new Set<string>());
  const [reading, setReading] = useState(messageIds.length > 0);
  const [readNote, setReadNote] = useState<string | null>(null);
  // La dirección que se ubicó por última vez: corregirla a otra la vuelve a ubicar.
  const locatedFor = useRef(read.address?.trim() ?? "");
  const typing = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const phoneDigits = tenDigits(phone);
  // 10 dígitos, o completo con indicativo si es de otro país (+49…).
  const phoneOk = customerPhoneDigits(phoneDigits) !== null;
  const amount = Number(digitsOf(price));
  const missing = [address.trim() ? null : "la dirección", phoneOk ? null : "el teléfono", ready === null ? "en cuánto está lista la comida" : null, amount > 0 ? null : "el valor"].filter(Boolean);
  const canCreate = missing.length === 0 && !busy;

  /** Pide la ubicación y la cotización de una dirección; lo que llegue se aplica con `received`. */
  async function ask(text: string): Promise<{ quote: ServiceQuote } | { error: string }> {
    const res = await fetch(`/api/conversations/${conversationId}`, { method: "POST", body: JSON.stringify({ action: "quote", address: text }) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as (ServiceQuote & { error?: string }) | null;
    return res?.ok && data ? { quote: data } : { error: data?.error ?? "No se pudo ubicar la dirección. Escribe el valor tú." };
  }

  function received(result: Awaited<ReturnType<typeof ask>>) {
    setLocating(false);
    if ("error" in result) return setError(result.error);
    setError(null);
    setLocated(result.quote);
    // La sugerencia no pisa lo que la central ya escribió.
    if (result.quote.price != null && !priceTouchedRef.current) setPrice(money(result.quote.price));
  }

  function locate(text: string) {
    if (!text.trim()) return;
    locatedFor.current = text.trim();
    setLocating(true);
    setLocated(null);
    void ask(text).then(received);
  }

  // Con la dirección ya leída del chat, se ubica y se cotiza sola al abrir.
  useEffect(() => {
    if (read.address) void ask(read.address).then(received);
    // Solo al abrir: después, la dirección se vuelve a ubicar al corregirla.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El bot lee los mismos mensajes (frases sueltas, fotos) y completa lo que falta.
  useEffect(() => {
    if (!messageIds.length) return;
    let alive = true;
    void (async () => {
      const res = await fetch(`/api/conversations/${conversationId}`, { method: "POST", body: JSON.stringify({ action: "read", messageIds }) }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as BotRead | null;
      if (!alive) return;
      setReading(false);
      if (!res?.ok || !data) return setReadNote("No se pudieron leer los mensajes con el bot: revisa los datos.");
      const free = (key: string) => !touched.current.has(key);
      if (data.address && free("address") && data.address.trim() !== locatedFor.current) {
        setAddress(data.address);
        locate(data.address);
      }
      if (data.detail && free("detail")) setDetail(data.detail);
      const botPhone = data.phone ? tenDigits(data.phone) : "";
      if (customerPhoneDigits(botPhone) && free("phone")) setPhone(botPhone);
      if (data.name && free("name")) setName(data.name);
      if (data.notes && free("notes")) setNotes(data.notes);
      if (data.payment && free("payment")) setPayment(data.payment);
      if (data.collect && free("collect")) setCollect(money(data.collect));
      if (data.readyInMinutes != null && free("ready")) setReady(data.readyInMinutes);
      if (data.deliveries > 1) setReadNote(`Los mensajes traen ${data.deliveries} domicilios: este resumen es del primero. Crea los otros aparte.`);
    })();
    return () => {
      alive = false;
    };
    // Solo al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Una dirección corregida o escrita a mano se ubica y cotiza sola al dejar de teclear. */
  function typeAddress(next: string) {
    touched.current.add("address");
    setAddress(next);
    if (typing.current) clearTimeout(typing.current);
    typing.current = setTimeout(() => {
      if (next.trim() && next.trim() !== locatedFor.current) locate(next);
    }, 900);
  }

  function finishAddress() {
    setEditing(null);
    if (typing.current) clearTimeout(typing.current);
    if (address.trim() && address.trim() !== locatedFor.current) locate(address);
  }

  async function create() {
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

  const open = (key: Key) => added.includes(key) || (key === "detail" && detail !== "") || (key === "name" && name !== "") || (key === "notes" && notes !== "");
  const extras = (["detail", "name", "notes"] as const).filter((k) => !open(k));
  const EXTRA_LABEL = { detail: "Torre / apto", name: "Nombre", notes: "Nota" } as const;

  const where = located
    ? !located.found
      ? "No la reconocí en el mapa: escribe el valor tú. El domiciliario irá con la dirección tal cual."
      : located.coverage === "fuera"
        ? `Fuera de las zonas de servicio${located.neighborhood ? ` (${located.neighborhood})` : ""}. Tú decides si se hace.`
        : located.price == null
          ? `Ubicada${located.neighborhood ? ` en ${located.neighborhood}` : ""}. La tabla no trae precio: escribe el valor.`
          : `Cotizada automáticamente · ${located.neighborhood ? `${located.neighborhood} · ` : ""}${located.km != null ? `${located.km.toLocaleString("es-CO")} km · ` : ""}la tabla dice $ ${money(located.price)}${located.coverage === "cerca" ? " (cerca del borde de la zona)" : ""}`
    : null;

  return createPortal(
    // Sin cerrar al tocar el fondo: perder lo que se corrigió por un toque de más no vale la pena.
    <div className="fixed inset-0 z-60 flex items-end justify-center bg-clapi-deep/45 lg:items-center lg:p-6">
      <div role="dialog" aria-modal="true" aria-label="Resumen del servicio" className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-3xl bg-surface shadow-xl lg:max-h-[90dvh] lg:rounded-3xl">
        <div className="flex shrink-0 items-center gap-2 px-4 pb-1 pt-4">
          <PackagePlus size={18} className="shrink-0 text-clapi" />
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-semibold">Resumen del servicio</h2>
            <p className="truncate text-xs text-ink-3">{restaurantName}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="ease-ui flex h-9 w-9 items-center justify-center rounded-xl text-ink-3 can-hover:hover:bg-sunken">
            <X size={18} />
          </button>
        </div>

        <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 pb-3 pt-2">
          {(reading || readNote) && (
            <p className="flex items-start gap-1.5 rounded-xl bg-sunken px-3 py-2 text-xs leading-snug text-ink-2" aria-live="polite">
              <Sparkles size={13} className="mt-px shrink-0 text-clapi" />
              <span>{reading ? "Leyendo los mensajes (también las fotos)…" : readNote}</span>
            </p>
          )}
          <Line label="Dirección" required filled={address.trim() !== "" && editing !== "address"} display={address} onEdit={() => setEditing("address")}>
            <input
              value={address}
              onChange={(e) => typeAddress(e.target.value)}
              // Mientras escribe, sigue siendo el campo: si no, la primera letra lo volvía línea y se cerraba el teclado.
              onFocus={() => setEditing("address")}
              onBlur={finishAddress}
              autoFocus={editing === "address"}
              placeholder="Cra 8 # 20-30, Caserío de Lili"
              autoComplete="off"
              className={FIELD}
            />
          </Line>

          {open("detail") && (
            <Line label="Torre / apto" filled={detail.trim() !== "" && editing !== "detail"} display={detail} onEdit={() => setEditing("detail")}>
              <input
                value={detail}
                onChange={(e) => {
                  touched.current.add("detail");
                  setDetail(e.target.value);
                }}
                onFocus={() => setEditing("detail")}
                onBlur={() => setEditing(null)}
                autoFocus placeholder="Torre 3 apto 702" autoComplete="off" className={FIELD} />
            </Line>
          )}

          <Line label="Teléfono" required filled={phoneOk && editing !== "phone"} display={showPhone(phoneDigits)} onEdit={() => setEditing("phone")}>
            <input
              value={phone}
              onChange={(e) => {
                touched.current.add("phone");
                setPhone(e.target.value);
              }}
              onFocus={() => setEditing("phone")}
              onBlur={() => setEditing(null)}
              autoFocus={editing === "phone"}
              inputMode="tel"
              autoComplete="off"
              placeholder="3001234567"
              aria-invalid={phone !== "" && !phoneOk}
              className={`${FIELD} ${phone !== "" && !phoneOk ? "ring-2 ring-danger/50" : ""}`}
            />
            {phone !== "" && !phoneOk && <p className="mt-1 text-xs text-danger">Tiene que ser de 10 dígitos, o completo con el + y el indicativo si es de otro país.</p>}
          </Line>

          {open("name") && (
            <Line label="Cliente" filled={name.trim() !== "" && editing !== "name"} display={name} onEdit={() => setEditing("name")}>
              <input
                value={name}
                onChange={(e) => {
                  touched.current.add("name");
                  setName(e.target.value);
                }}
                onFocus={() => setEditing("name")}
                onBlur={() => setEditing(null)}
                autoFocus placeholder="Nombre del cliente" autoComplete="off" className={FIELD} />
            </Line>
          )}

          {open("notes") && (
            <Line label="Nota" filled={notes.trim() !== "" && editing !== "notes"} display={notes} onEdit={() => setEditing("notes")}>
              <input
                value={notes}
                onChange={(e) => {
                  touched.current.add("notes");
                  setNotes(e.target.value);
                }}
                onFocus={() => setEditing("notes")}
                onBlur={() => setEditing(null)}
                autoFocus placeholder="Casa blanca, billete de 100 mil…" autoComplete="off" className={FIELD} />
            </Line>
          )}

          {extras.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {extras.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setAdded((a) => [...a, k]);
                    setEditing(k);
                  }}
                  className="ease-ui flex h-8 items-center gap-1 rounded-lg bg-sunken px-2.5 text-xs font-semibold text-ink-2"
                >
                  <Plus size={12} /> {EXTRA_LABEL[k]}
                </button>
              ))}
            </div>
          )}

          <div>
            <p className={LABEL}>Pago del cliente</p>
            <div className="flex gap-2">
              {PAYMENTS.map((p) => (
                <button key={p.key} type="button" aria-pressed={payment === p.key} onClick={() => {
                    touched.current.add("payment");
                    setPayment(payment === p.key ? null : p.key);
                  }} className={`${CHIP} ${payment === p.key ? "bg-clapi text-white" : "bg-sunken text-ink"}`}>
                  {p.label}
                </button>
              ))}
            </div>
            {(payment === "efectivo" || payment === "datafono") && (
              <input
                value={collect}
                onChange={(e) => {
                  touched.current.add("collect");
                  setCollect(asMoney(e.target.value));
                }}
                inputMode="numeric"
                autoComplete="off"
                placeholder="Valor que cobra el domiciliario ($), opcional"
                aria-label="Valor que cobra el domiciliario"
                className={`${FIELD} mt-2`}
              />
            )}
          </div>

          <div>
            <p className={LABEL}>
              ¿En cuántos minutos está lista la comida?
              {ready === null && <span className="font-medium text-warn"> · falta</span>}
            </p>
            <div className="flex gap-2">
              {/* Lo que dijo el restaurante aunque no sea una de las fichas («en 25», «en 4»). */}
              {(ready !== null && !READY.some((r) => r.minutes === ready) ? [...READY, { minutes: ready, label: String(ready) }].sort((a, b) => a.minutes - b.minutes) : READY).map((r) => (
                <button
                  key={r.minutes}
                  type="button"
                  aria-pressed={ready === r.minutes}
                  onClick={() => {
                    touched.current.add("ready");
                    setReady(r.minutes);
                  }} className={`${CHIP} ${ready === r.minutes ? "bg-clapi text-white" : "bg-sunken text-ink"}`}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={LABEL} htmlFor="ms-price">
              Valor del domicilio ($)
              {amount <= 0 && <span className="font-medium text-warn"> · falta</span>}
            </label>
            <input
              id="ms-price"
              value={price}
              onChange={(e) => {
                setPrice(asMoney(e.target.value));
                priceTouchedRef.current = true;
              }}
              inputMode="numeric"
              autoComplete="off"
              placeholder="6.000"
              className={FIELD}
            />
            <p className="mt-1.5 flex items-start gap-1.5 text-xs leading-snug text-ink-2" aria-live="polite">
              <MapPin size={13} className="mt-px shrink-0 text-clapi" />
              <span className="min-w-0">{locating ? "Ubicando y cotizando la dirección…" : (where ?? (address.trim() ? "Sin ubicar todavía." : "Falta la dirección."))}</span>
              {!locating && address.trim() && (located === null || !located.found) && (
                <button type="button" onClick={() => locate(address)} className="-my-2 -mr-2 ml-auto shrink-0 px-2 py-2.5 font-semibold text-clapi-ink">
                  Reintentar
                </button>
              )}
            </p>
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
              <PackagePlus size={16} className="shrink-0" />
              <span className="truncate">{busy ? "Creando…" : "Crear y confirmar"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
