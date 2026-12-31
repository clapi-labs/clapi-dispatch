"use client";

import type { AppDebt, AppStep, AppTrip } from "@dispatch/shared/db";
import { type AppAction, clock, navigationLinks, pesos, telHref, whatsappHref } from "@dispatch/shared/domain/courier-app";
import { timingView, type TimingTone } from "@dispatch/shared/domain/courier-timing";
import { debtCloseButtonTitle } from "@dispatch/shared/domain/return-debts";
import { AlertTriangle, Banknote, Bike, CheckCircle2, Clock, CreditCard, MapPin, Moon, Route as RouteIcon, Store, Undo2, WifiOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { playStepDone } from "@/lib/sound";
import { useNow } from "@/lib/use-now";

import { CourierHeader } from "./CourierHeader";
import { useCourierApp } from "./CourierProvider";
import { CopyPhone } from "./CopyPhone";
import { HoldButton } from "./HoldButton";
import { NavButtons } from "./NavButtons";
import { NoteEditor, type NoteTarget, OrderNote } from "./OrderNote";
import { Card, ConfirmSheet } from "./ui";

/**
 * «Pedidos»: vista compacta de cero scroll en móvil.
 * Bloques fijos prioritarios: Dirección (+ 1 botón de navegación si hay coords),
 * Teléfono (copiar/llamar) y Valor/Cobro; información variable en un bloque ligero sin cuadritos.
 */
export function OrdersScreen() {
  const { home, offline, refresh } = useCourierApp();
  // La nota se escribe aquí y no en la tarjeta: si el GPS cambia la fase mientras escribe, la tarjeta se arma de nuevo.
  const [writing, setWriting] = useState<NoteTarget | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [toast, setToast] = useState<{ text: string; id: number; big: boolean } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(id);
  }, [toast]);

  if (!home) {
    return (
      <div className="flex flex-1 flex-col">
        <CourierHeader />
        <div className="flex flex-1 flex-col gap-2.5 p-3">
          <div className="h-52 animate-pulse rounded-[18px] bg-surface ring-1 ring-line" />
          <div className="h-12 animate-pulse rounded-2xl bg-surface ring-1 ring-line" />
        </div>
      </div>
    );
  }

  // Entregar es lo grande: vibra y suena más, y el aviso sale verde. Lo demás, apenas un toque.
  const done = (text: string, big = false) => {
    setToast({ text, id: Date.now(), big });
    playStepDone(big ? "big" : "soft");
  };

  const turn = home.trips.find((t) => t.current) ?? null;
  const first = home.steps[0] ?? null;
  const debtTurn = !turn && first?.kind === "B" ? (home.debts.find((d) => d.inRoute && d.canClose) ?? null) : null;
  const hasRoute = home.trips.length > 0 || home.steps.length > 0;


  return (
    <div className="flex flex-1 flex-col">
      <CourierHeader />

      {home.steps.length >= 2 && (
        <Link
          href="/m/ruta"
          className="ease-ui mx-3 mt-2 flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-ink active:scale-[0.99]"
        >
          <RouteIcon size={15} className="shrink-0 text-clapi" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            Después: {home.steps[1].text}
          </span>
          <span className="shrink-0 font-bold text-clapi">Ver ruta ({home.steps.length})</span>
        </Link>
      )}

      {offline && (
        <div className="mx-3 mt-2 flex items-center gap-2 rounded-xl border border-warn/50 bg-surface px-3 py-1.5 text-xs font-bold text-warn">
          <WifiOff size={14} className="shrink-0" aria-hidden />
          Sin conexión: puede estar desactualizado.
        </div>
      )}

      {turn ? (
        <OrderStep key={`${turn.id}:${turn.phase}`} trip={turn} moving={home.gps.moving} onDone={done} pinned={pinned === turn.id} onNote={() => { setPinned(null); setWriting({ tripId: turn.id, code: turn.code, note: turn.courierNote }); }} />
      ) : debtTurn ? (
        <DebtStep key={`debt:${debtTurn.id}`} debt={debtTurn} onDone={done} />
      ) : (
        <Idle waiting={hasRoute} />
      )}

      {writing && (
        <NoteEditor
          target={writing}
          onClose={() => setWriting(null)}
          onSaved={async (note) => {
            await refresh();
            setWriting(null);
            if (note) setPinned(writing.tripId);
          }}
        />
      )}

      {toast && <Toast key={toast.id} text={toast.text} big={toast.big} />}
    </div>
  );
}

function Idle({ waiting }: { waiting: boolean }) {
  const { home } = useCourierApp();
  const on = home?.courier.status === "available" || home?.courier.status === "busy";
  const Icon = waiting ? Clock : on ? Bike : Moon;

  return (
    <div className="animate-step-in flex flex-1 flex-col items-center justify-center px-5 pb-6">
      <Card className="flex w-full flex-col items-center py-8 text-center">
        <span
          className={`flex h-14 w-14 items-center justify-center rounded-2xl ${
            waiting ? "bg-warn-soft text-warn" : on ? "bg-clapi-soft text-clapi" : "bg-sunken text-ink-3"
          }`}
        >
          <Icon size={28} strokeWidth={2} aria-hidden />
        </span>
        <h2 className="mt-3.5 text-lg font-extrabold tracking-[-0.02em] text-ink">
          {waiting ? "Un momento" : on ? "Estás libre" : "Fuera de turno"}
        </h2>
        <p className="mt-1 max-w-[260px] text-xs leading-relaxed text-ink-2">
          {waiting
            ? "Cuando te toque tu siguiente paso aparecerá aquí automáticamente."
            : on
              ? "Cuando haya un pedido para ti, sonará aquí y verás tu ruta."
              : "Activa el interruptor «En turno» arriba para recibir pedidos."}
        </p>
      </Card>
    </div>
  );
}

export function CodeChip({ code }: { code: string }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-xl bg-gold px-2 py-1 text-sm font-extrabold leading-none tracking-tight text-clapi-deep">
      {code}
    </span>
  );
}

/** Evita repetir la zona si la dirección ya la incluye textualmente. */
function zoneAlreadyInAddress(address: string | null, zone: string | null): boolean {
  if (!address || !zone) return false;
  return address.toLowerCase().includes(zone.toLowerCase());
}

function OrderStep({
  trip,
  moving,
  onDone,
  pinned,
  onNote,
}: {
  trip: AppTrip;
  moving: boolean | null;
  onDone: (text: string, big?: boolean) => void;
  /** Le acaba de poner la nota: cae con su animación. */
  pinned: boolean;
  onNote: () => void;
}) {
  const { busy, run } = useCourierApp();
  const [pending, setPending] = useState<AppAction | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cardShown, setCardShown] = useState<boolean | null>(null);
  const now = useNow(1000);

  const errand = trip.kind === "errand";
  const toPickup = trip.delivery.address === null && !errand;
  const giveBack = trip.phase === "undelivered";
  const primary = trip.actions.find((a) => a.primary) ?? null;
  const others = trip.actions.filter((a) => !a.primary);
  const secondaryActions = others.filter((a) => a.id !== "decline");
  const declineAction = others.find((a) => a.id === "decline") ?? null;
  const readyAt = trip.pickup.readyAt ? new Date(trip.pickup.readyAt) : null;

  const isPickupPlace = toPickup || errand || giveBack;
  const place = isPickupPlace
    ? { point: trip.pickup.location, address: trip.pickup.address ?? trip.pickup.restaurant }
    : { point: trip.delivery.location, address: trip.delivery.address ?? trip.pickup.restaurant };
  const hasCoords = place.point !== null;
  const links = navigationLinks(place.point, place.address);
  const title = errand ? "Encargo" : giveBack ? "Devolver" : toPickup ? "Recoger" : "Entregar";

  async function perform(action: AppAction) {
    setPending(null);
    setError(null);
    setLeaving(true);
    const failed = await run({ action: action.id, tripId: trip.id });
    if (failed) {
      setLeaving(false);
      setError(failed);
      return;
    }
    onDone(doneText(action.id, trip.code), action.id === "delivered" || action.id === "gate");
  }

  // Siempre los dos teléfonos, el del lugar donde está primero: el del restaurante (para preguntar si ya está o avisar una demora) y el del cliente.
  const restaurantPhone = errand ? null : trip.pickup.phone;
  const customerPhone = errand && isPickupPlace ? null : trip.delivery.customerPhone;
  const restaurantContact = restaurantPhone ? [{ label: "Restaurante", phone: restaurantPhone, name: null }] : [];
  const customerContact = customerPhone ? [{ label: "Cliente", phone: customerPhone, name: trip.delivery.customerName }] : [];
  const contacts = isPickupPlace ? [...restaurantContact, ...customerContact] : [...customerContact, ...restaurantContact];

  // Lo que acaba de tocar se ve al instante; con la respuesta manda lo que dice el servidor.
  const card = cardShown ?? trip.money.datafono;
  const byCard = card || trip.money.method === "datafono";

  async function toggleCard() {
    setError(null);
    setCardShown(!card);
    const failed = await run({ action: "datafono", tripId: trip.id, on: !card });
    setCardShown(null);
    if (failed) setError(failed);
  }

  const readyText = !readyAt
    ? null
    : readyAt.getTime() > now
      ? `Listo ${clock(readyAt) ?? ""} (en ${Math.max(1, Math.round((readyAt.getTime() - now) / 60_000))} min)`
      : `Listo desde ${clock(readyAt) ?? ""}`;

  // Datos extra variables (sin duplicar dirección/zona)
  const extras: { label: string; value: string }[] = [];
  if (!errand && !giveBack) {
    // Antes de recoger: a dónde va, la dirección con el barrio. El cliente, su teléfono y las notas, hasta que recoja.
    if (toPickup && trip.delivery.place) extras.push({ label: "Entrega en", value: trip.delivery.place });
    if (toPickup && readyText) extras.push({ label: "Pedido", value: readyText });
    if (!toPickup) extras.push({ label: "Restaurante", value: trip.pickup.restaurant });
    if (!toPickup && trip.delivery.notes) {
      extras.push({ label: "Indicaciones", value: trip.delivery.notes });
    }
  }

  return (
    <section className={`flex flex-1 flex-col gap-2.5 p-3 ${leaving ? "animate-step-out" : "animate-step-in"}`}>
      <Card className="flex flex-col gap-2.5 !p-3">
        {/* Encabezado: fase + código amarillo */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="text-lg font-extrabold leading-none tracking-[-0.025em] text-ink">{title}</h1>
            <span className="truncate rounded-full border border-line px-2 py-0.5 text-[11px] font-semibold text-ink-2">{trip.phaseLabel}</span>
          </div>
          <CodeChip code={trip.code} />
        </div>

        {/* Alerta de tiempo compacta */}
        <TimingBar view={timingView(trip.timing, trip.phase, new Date(now), moving)} />

        {/* BLOQUE FIJO 1: Dirección + 1 botón de navegación (o Copiar dirección si no hay coords) */}
        <div className="flex items-center gap-2.5 rounded-2xl bg-canvas px-3 py-2.5 ring-1 ring-line">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <span className="mt-0.5 shrink-0 text-clapi">
              {isPickupPlace ? <Store size={16} aria-hidden /> : <MapPin size={16} aria-hidden />}
            </span>
            <div className="min-w-0 flex-1">
              {isPickupPlace ? (
                <>
                  <p className="text-[13px] font-bold leading-snug text-ink">{trip.pickup.restaurant}</p>
                  {trip.pickup.address && <p className="text-xs font-medium leading-snug text-ink-2">{trip.pickup.address}</p>}
                  {trip.pickup.detail && <p className="text-[11px] text-ink-3">{trip.pickup.detail}</p>}
                </>
              ) : (
                <>
                  <p className="text-[13px] font-bold leading-snug break-words text-ink">{trip.delivery.address}</p>
                  {trip.delivery.zone && !zoneAlreadyInAddress(trip.delivery.address, trip.delivery.zone) && (
                    <p className="text-[12px] font-medium text-ink-2">{trip.delivery.zone}</p>
                  )}
                </>
              )}
            </div>
          </div>
          <NavButtons waze={links.waze} maps={links.maps} hasCoords={hasCoords} address={place.address} />
        </div>

        {/* BLOQUE FIJO 2: Teléfonos del restaurante y del cliente (nombre opcional, cero espacio vacío si no viene) */}
        {contacts.map((c) => (
          <ContactPhoneRow key={c.label} label={c.label} phone={c.phone} name={c.name} />
        ))}

        {/* BLOQUE FIJO 3: la plata. Al recoger, su domicilio y el cobro lado a lado; al entregar, lo que cobra. */}
        {!errand && !giveBack && (
          <div className="flex divide-x divide-line rounded-2xl bg-canvas py-2 ring-1 ring-line">
            {toPickup && <Amount icon={Bike} label="Tu domicilio" value={pesos(trip.money.fee + (card ? trip.money.datafonoFee : 0))} />}
            {trip.money.collect !== null ? (
              <Amount
                icon={byCard ? CreditCard : Banknote}
                label={byCard ? "Cobrar con tarjeta" : "Cobrar en efectivo"}
                value={pesos(trip.money.collect)}
                wide={!toPickup}
              />
            ) : (
              <Amount icon={CheckCircle2} label="Pago del pedido" value={toPickup ? "Ya pagado" : "Ya pagado, no cobrar"} wide={!toPickup} />
            )}
          </div>
        )}

        {/* Aviso especial datáfono / encargo / devolución */}
        {toPickup && trip.money.needsDatafono && (
          <div className="flex items-center gap-1.5 rounded-xl border border-ink/25 px-2.5 py-1.5 text-xs font-bold text-ink">
            <CreditCard size={14} className="shrink-0" aria-hidden />
            Pide el datáfono en el restaurante.
          </div>
        )}

        {errand && trip.errandText && (
          <div className="rounded-xl bg-canvas px-3 py-2 text-xs leading-relaxed text-ink ring-1 ring-line">
            <span className="font-bold text-ink-2">Encargo: </span>
            {trip.errandText}
          </div>
        )}

        {giveBack && (
          <div className="flex items-center gap-2 rounded-xl border border-danger/50 px-3 py-2 text-xs font-bold text-danger">
            <Undo2 size={15} className="shrink-0" aria-hidden />
            El cliente no contestó: devuélvelo al restaurante.
          </div>
        )}

        {/* INFORMACIÓN EXTRA / VARIABLE: bloque ligero de líneas finas (sin cuadritos grandes) */}
        {extras.length > 0 && (
          <div className="flex flex-col gap-1 border-t border-line pt-2 text-xs">
            {extras.map((item) => (
              <div key={item.label} className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 font-semibold text-ink-3">{item.label}</span>
                <span className="min-w-0 text-right leading-snug font-semibold break-words text-ink">
                  {item.value}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Sin nota comparten la fila, para no quitarle espacio a los botones; la nota escrita va debajo, a todo el ancho. */}
        <div className={trip.courierNote ? "flex flex-col gap-1" : "flex gap-2"}>
          {!errand && !giveBack && trip.money.datafonoFee > 0 && (
            <DatafonoSwitch on={card} fee={trip.money.datafonoFee} disabled={busy} onToggle={() => void toggleCard()} />
          )}
          <OrderNote key={pinned ? "fresh" : "note"} note={trip.courierNote} fresh={pinned} onEdit={onNote} />
        </div>
      </Card>

      {/* Botones de acción inferiores ergonómicos y compactos */}
      <div className="mt-auto flex flex-col gap-1.5">
        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs font-bold text-danger">
            {error}
          </p>
        )}

        {primary && <HoldButton label={primary.label} disabled={busy} onComplete={() => void perform(primary)} />}

        {secondaryActions.length > 0 && (
          <div className={secondaryActions.length === 2 ? "grid grid-cols-2 gap-1.5" : "flex flex-col gap-1.5"}>
            {secondaryActions.map((action) =>
              HOLD.has(action.id) ? (
                <HoldButton key={action.id} label={action.label} variant="secondary" disabled={busy} onComplete={() => void perform(action)} />
              ) : (
                <button
                  key={action.id}
                  type="button"
                  disabled={busy}
                  onClick={() => (action.confirm ? setPending(action) : void perform(action))}
                  className="ease-ui h-10 w-full rounded-xl border border-line bg-surface px-2 text-xs font-bold text-ink active:bg-sunken disabled:opacity-60"
                >
                  {action.label}
                </button>
              ),
            )}
          </div>
        )}

        {declineAction && (
          <button
            type="button"
            disabled={busy}
            onClick={() => (declineAction.confirm ? setPending(declineAction) : void perform(declineAction))}
            className="ease-ui mx-auto h-8 rounded-xl px-4 text-xs font-semibold text-ink-3 hover:bg-danger-soft hover:text-danger active:opacity-75 disabled:opacity-50"
          >
            {declineAction.label}
          </button>
        )}
      </div>

      {pending && (
        <ConfirmSheet
          text={pending.confirm ?? pending.label}
          confirmLabel={pending.id !== "decline" ? "Sí, continuar" : toPickup ? "Sí, cancelarlo" : "Sí, avisar a la central"}
          cancelLabel={pending.id !== "decline" ? "Volver" : toPickup ? "No, lo hago" : "No"}
          danger={pending.id === "decline"}
          busy={busy}
          onConfirm={() => void perform(pending)}
          onCancel={() => setPending(null)}
        />
      )}
    </section>
  );
}

/**
 * «Datáfono»: lo marca el domiciliario cuando el cliente paga con tarjeta, al recoger o al entregar,
 * y lo puede quitar mientras el servicio siga abierto. Marcado, su domicilio suma el recargo.
 */
function DatafonoSwitch({ on, fee, disabled, onToggle }: { on: boolean; fee: number; disabled: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`Datáfono, suma ${pesos(fee)} a tu domicilio`}
      disabled={disabled}
      onClick={onToggle}
      className={`flex h-10 w-full items-center gap-2 rounded-xl px-2.5 text-left ring-1 transition-colors disabled:opacity-70 ${on ? "ring-ok" : "ring-line"}`}
    >
      <CreditCard size={16} className={`shrink-0 ${on ? "text-ok" : "text-ink-2"}`} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-xs leading-tight font-bold text-ink">Datáfono</span>
        <span className={`block text-[10px] leading-tight font-semibold tabular-nums ${on ? "text-ok" : "text-ink-3"}`}>+{pesos(fee)}</span>
      </span>
      <span className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? "bg-ok" : "bg-ink/20"}`} aria-hidden>
        <span className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${on ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}

/** Un valor con su nombre: arriba y abajo cuando van dos; en una sola línea (`wide`) cuando va solo. */
function Amount({ icon: Icon, label, value, wide = false }: { icon: typeof Bike; label: string; value: string; wide?: boolean }) {
  return (
    <div className={`flex min-w-0 flex-1 px-3 ${wide ? "items-center justify-between gap-3" : "flex-col gap-0.5"}`}>
      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-2">
        <Icon size={14} className="shrink-0" aria-hidden />
        {label}
      </span>
      <span className="text-sm font-extrabold tabular-nums text-ink">{value}</span>
    </div>
  );
}

function readablePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^57(?=3\d{9}$)/, "");
  return /^3\d{9}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : phone;
}

/** Teléfono compacto: nombre opcional sin dejar espacio vacío si no viene.*/
export function ContactPhoneRow({ label, phone, name }: { label: string; phone: string; name: string | null }) {
  return (
    <div className="flex items-center gap-2 rounded-2xl bg-canvas px-3 py-2 ring-1 ring-line">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[10px] font-bold uppercase tracking-wide text-ink-3">
          {label}
          {name ? ` · ${name}` : ""}
        </p>
        <p className="truncate text-[13px] font-semibold leading-tight tabular-nums text-ink">{readablePhone(phone)}</p>
      </div>
      <CopyPhone phone={phone} call={telHref(phone)} whatsapp={whatsappHref(phone)} />
    </div>
  );
}

const HOLD = new Set<string>(["delivered", "gate"]);

function doneText(action: string, code: string): string {
  switch (action) {
    case "going":
      return `Vas en camino a recoger el ${code}`;
    case "picked":
    case "picked_datafono":
    case "picked_plata":
      return `Pedido ${code} recogido`;
    case "delivered":
      return `Pedido ${code} entregado`;
    case "gate":
      return `Pedido ${code} en portería`;
    case "no_answer":
      return `Le avisamos a la central: el cliente del ${code} no contesta`;
    case "returned":
      return `Pedido ${code} devuelto al restaurante`;
    case "decline":
      return `Pedido ${code} cancelado: se le pasa a otra moto`;
    default:
      return "Listo";
  }
}

/** Tres colores llenos, para que con solo verlo sepa cómo va: verde a tiempo, amarillo ojo, rojo tarde. `--pulse` es el borde que pulsa. */
const TIMING_GREEN = "bg-[#047857] text-white";
const TIMING_YELLOW = "bg-[#f7b500] text-[#231a00] [--pulse:#f7b500]";
const TIMING_RED = "bg-danger text-white [--pulse:var(--danger)]";
const TIMING_STYLE: Record<TimingTone, string> = {
  ok: TIMING_GREEN,
  tight: TIMING_YELLOW,
  go: TIMING_YELLOW,
  late: TIMING_YELLOW,
  urgent: TIMING_RED,
};

function TimingBar({ view }: { view: ReturnType<typeof timingView> }) {
  if (!view) return null;
  const urgent = view.tone === "urgent";
  const Icon = view.tone === "late" || urgent ? AlertTriangle : Clock;

  return (
    <div
      className={`flex items-center gap-2.5 rounded-2xl px-3 py-2 ${TIMING_STYLE[view.tone]} ${view.blink ? "animate-border-pulse" : ""}`}
      role={urgent ? "alert" : "status"}
    >
      <Icon size={18} strokeWidth={2.3} className="shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-bold leading-tight">{view.title}</p>
        {view.detail && <p className="mt-0.5 text-[11px] font-medium leading-tight opacity-90">{view.detail}</p>}
      </div>
      {view.elapsed && (
        <div className="shrink-0 text-right leading-none">
          <p className="text-[15px] font-bold tabular-nums">{view.elapsed}</p>
          {view.elapsedLabel && <p className="mt-1 text-[10px] font-medium opacity-90">{view.elapsedLabel}</p>}
        </div>
      )}
    </div>
  );
}

function Toast({ text, big }: { text: string; big: boolean }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4" role="status" aria-live="polite">
      {big ? (
        <div className="animate-toast-in flex max-w-sm items-center gap-2.5 rounded-2xl bg-ok px-5 py-3.5 text-sm font-extrabold text-white shadow-xl ring-1 ring-white/25">
          <CheckCircle2 size={24} className="shrink-0" aria-hidden />
          {text}
        </div>
      ) : (
        <div className="animate-toast-in flex max-w-sm items-center gap-2 rounded-2xl bg-clapi-deep px-4 py-2.5 text-xs font-bold text-white shadow-xl ring-1 ring-white/15">
          <CheckCircle2 size={16} className="shrink-0 text-gold" aria-hidden />
          {text}
        </div>
      )}
    </div>
  );
}

function DebtStep({ debt, onDone }: { debt: AppDebt; onDone: (text: string, big?: boolean) => void }) {
  const { busy, run } = useCourierApp();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function done() {
    setError(null);
    setLeaving(true);
    const failed = await run({ action: "debt_done", debtId: debt.id });
    if (failed) {
      setLeaving(false);
      setError(failed);
      return;
    }
    onDone(`Listo: ${debt.label.toLowerCase()} devuelto en ${debt.restaurant}`);
  }

  return (
    <section className={`flex flex-1 flex-col gap-3 p-3 ${leaving ? "animate-step-out" : "animate-step-in"}`}>
      <Card className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-warn-soft text-warn">
            <Undo2 size={18} aria-hidden />
          </span>
          <div>
            <h1 className="text-lg font-extrabold tracking-[-0.02em] text-ink">Devolver pendiente</h1>
            <p className="text-xs font-semibold text-ink-3">{debt.codes || "Pendiente en ruta"}</p>
          </div>
        </div>
        <div className="rounded-xl bg-canvas p-3 ring-1 ring-line">
          <p className="text-base font-extrabold text-ink">{debt.restaurant}</p>
          <p className="text-xs font-medium text-ink-2">{debt.label}</p>
        </div>
      </Card>

      <div className="mt-auto flex flex-col gap-2">
        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs font-bold text-danger">
            {error}
          </p>
        )}
        <HoldButton label={debtCloseButtonTitle(debt.reason).replace(/^[^\p{L}]+/u, "")} disabled={busy} onComplete={() => void done()} />
      </div>
    </section>
  );
}
