"use client";

import type { AppDebt, AppTrip } from "@dispatch/shared/db";
import { type AppAction, clock, navigationLinks, pesos, telHref } from "@dispatch/shared/domain/courier-app";
import { signalState } from "@dispatch/shared/domain/gps";
import { debtCloseButtonTitle } from "@dispatch/shared/domain/return-debts";
import { MapPin, MapPinOff } from "lucide-react";
import { useState } from "react";

import { useNow } from "@/lib/use-now";

import { useCourierApp } from "./CourierProvider";
import { CopyPhone } from "./CopyPhone";
import { HoldButton } from "./HoldButton";
import { NavButtons } from "./NavButtons";
import { ConfirmSheet } from "./ui";

/**
 * «Pedidos»: una sola cosa en pantalla, lo que hace AHORA, con su botón. No se
 * ve la ruta ni lo que sigue: la ruta manda y el domiciliario solo sigue el
 * paso que le dicen (docs/APP-MOTORIZADOS.md, «La ruta manda»). Cuando lo
 * marca, el paso sale y entra el siguiente.
 */
export function OrdersScreen() {
  const { home, offline } = useCourierApp();
  if (!home) return <p className="p-6 text-center text-sm text-ink-3">Cargando…</p>;

  const turn = home.trips.find((t) => t.current) ?? null;
  const first = home.steps[0] ?? null;
  // Un pendiente de regreso solo se ve cuando es el paso de ahora: la ruta lo exige y sin verlo no podría seguir.
  const debtTurn = !turn && first?.kind === "B" ? (home.debts.find((d) => d.inRoute && d.canClose) ?? null) : null;
  const hasRoute = home.trips.length > 0 || home.steps.length > 0;

  return (
    <div className="flex flex-1 flex-col">
      <Header />
      {offline && <p className="mx-4 rounded-lg bg-warn-soft px-3 py-2 text-sm font-medium text-warn">Sin conexión: lo que ves puede estar desactualizado.</p>}
      {turn ? <OrderStep key={`${turn.id}:${turn.phase}`} trip={turn} /> : debtTurn ? <DebtStep key={`debt:${debtTurn.id}`} debt={debtTurn} /> : <Idle waiting={hasRoute} />}
    </div>
  );
}

function Header() {
  const { home, busy, run } = useCourierApp();
  const [error, setError] = useState<string | null>(null);
  const [gpsHelp, setGpsHelp] = useState(false);
  // La señal se vuelve a medir cada 5 s sin pedir nada.
  const now = useNow(5000);
  if (!home) return null;

  const { courier, gps } = home;
  const on = courier.status === "available" || courier.status === "busy";
  const paused = courier.status === "paused";
  const state = signalState({ lat: gps.updatedAt ? 0 : null, lng: gps.updatedAt ? 0 : null, locationUpdatedAt: gps.updatedAt, locationMoving: gps.moving }, now);
  const live = state === "live" || state === "still";

  async function toggle() {
    setError(null);
    setError(await run({ action: on ? "shift_off" : "shift_on" }));
  }

  return (
    <header className="px-4 pb-1 pt-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 truncate text-xl font-extrabold tracking-tight">{courier.name.split(" ")[0]}</p>
        <button
          type="button"
          onClick={toggle}
          disabled={busy || paused}
          aria-pressed={on}
          className={`ease-ui flex h-8 shrink-0 items-center gap-1.5 rounded-full pl-3 pr-1 text-xs font-bold text-white disabled:opacity-70 ${paused ? "bg-danger" : on ? "bg-ok" : "bg-ink-3"}`}
        >
          {paused ? "En pausa" : on ? "En turno" : "Fuera de turno"}
          <span className={`flex h-6 w-10 items-center rounded-full bg-white/30 p-0.5 ${on ? "justify-end" : "justify-start"}`}>
            <span className="h-5 w-5 rounded-full bg-white" />
          </span>
        </button>
        <span className="flex-1" />
        {live ? (
          <span className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-ok-soft px-2.5 text-xs font-bold text-ok" role="status">
            <MapPin size={15} aria-hidden /> GPS
          </span>
        ) : (
          <button type="button" onClick={() => setGpsHelp(true)} className="animate-gps-blink flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-danger px-2.5 text-xs font-bold text-white" role="alert">
            <MapPinOff size={15} aria-hidden /> Sin señal
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      {gpsHelp && (
        <ConfirmSheet
          text={`${gps.updatedAt ? `Tu celular no manda la ubicación desde las ${clock(gps.updatedAt)}.` : "Tu celular todavía no manda la ubicación."} Abre Traccar Client y revisa que esté prendido y con el GPS activo.`}
          confirmLabel="Entendido"
          busy={false}
          onConfirm={() => setGpsHelp(false)}
          onCancel={() => setGpsHelp(false)}
        />
      )}
    </header>
  );
}

function Idle({ waiting }: { waiting: boolean }) {
  const { home } = useCourierApp();
  const on = home?.courier.status === "available" || home?.courier.status === "busy";
  return (
    <div className="animate-step-in flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
      <p className="text-5xl" aria-hidden>
        {waiting ? "⏳" : on ? "🛵" : "😴"}
      </p>
      <p className="mt-4 text-xl font-extrabold">{waiting ? "Un momento" : on ? "Estás libre" : "Estás fuera de turno"}</p>
      <p className="mt-1.5 text-[15px] text-ink-2">
        {waiting ? "Cuando te toque tu siguiente paso aparece aquí." : on ? "Cuando haya un pedido para ti, suena aquí y te avisamos." : "Actívate arriba para empezar a recibir pedidos."}
      </p>
    </div>
  );
}

/** El código del pedido en un cuadrito amarillo, como lo ve en la central. */
function CodeChip({ code }: { code: string }) {
  return <span className="inline-flex shrink-0 items-center rounded-lg bg-gold px-2.5 py-1 text-xl font-extrabold leading-none text-[#1a1a1a]">{code}</span>;
}

/** «Recoge en:» / «Llévalo a:»: cada dato con su etiqueta en negrilla, como el mensaje de WhatsApp. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-[15px] leading-snug text-ink">
      <span className="font-bold">{label}</span> {children}
    </p>
  );
}

function OrderStep({ trip }: { trip: AppTrip }) {
  const { busy, run } = useCourierApp();
  const [pending, setPending] = useState<AppAction | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(30_000);

  const errand = trip.kind === "errand";
  const toPickup = trip.delivery.address === null && !errand;
  const giveBack = trip.phase === "undelivered";
  const primary = trip.actions.find((a) => a.primary) ?? null;
  const others = trip.actions.filter((a) => !a.primary);
  const readyAt = trip.pickup.readyAt ? new Date(trip.pickup.readyAt) : null;

  // Hacia dónde va ahora: el restaurante hasta que recoge, y después la entrega.
  const place = toPickup || errand || giveBack ? { point: trip.pickup.location, address: trip.pickup.address ?? trip.pickup.restaurant } : { point: trip.delivery.location, address: trip.delivery.address ?? trip.pickup.restaurant };
  const links = navigationLinks(place.point, place.address);
  const title = errand ? "Encargo" : giveBack ? "Devolver" : toPickup ? "Recoger" : "Entregar";

  async function perform(action: AppAction) {
    setPending(null);
    setError(null);
    // El paso empieza a salir en cuanto se marca; si no se pudo registrar, vuelve.
    setLeaving(true);
    const failed = await run({ action: action.id, tripId: trip.id });
    if (failed) {
      setLeaving(false);
      setError(failed);
    }
  }

  return (
    <section className={`flex flex-1 flex-col gap-4 px-4 pb-4 pt-3 ${leaving ? "animate-step-out" : "animate-step-in"}`}>
      <div className="flex items-center gap-3">
        <CodeChip code={trip.code} />
        <h1 className="text-3xl font-extrabold tracking-tight">{title}</h1>
      </div>

      <div>
        {errand || giveBack || toPickup ? (
          <>
            <p className="text-xl font-bold leading-tight">{trip.pickup.restaurant}</p>
            {trip.pickup.address && <p className="mt-0.5 text-[15px] text-ink-2">{trip.pickup.address}</p>}
            {trip.pickup.detail && <p className="text-sm text-ink-3">{trip.pickup.detail}</p>}
          </>
        ) : (
          <>
            <p className="text-xl font-bold leading-tight">{trip.delivery.address}</p>
            {trip.delivery.zone && <p className="mt-0.5 text-[15px] text-ink-2">{trip.delivery.zone}</p>}
          </>
        )}
      </div>

      <NavButtons waze={links.waze} maps={links.maps} />

      <div className="flex flex-col gap-2">
        {errand ? (
          trip.errandText && <Fact label="Lo que pidió:">{trip.errandText}</Fact>
        ) : toPickup ? (
          <>
            <Fact label="Está listo:">{!readyAt ? "el restaurante no dijo la hora." : readyAt.getTime() > now ? `a las ${clock(readyAt)}` : `ya, desde las ${clock(readyAt)}.`}</Fact>
            {trip.delivery.zone && <Fact label="Lo llevas a:">{trip.delivery.zone}</Fact>}
          </>
        ) : giveBack ? (
          <Fact label="El cliente no contestó:">devuélvelo al restaurante.</Fact>
        ) : (
          <>
            {(trip.delivery.customerName || trip.delivery.customerPhone) && (
              <Fact label="Cliente:">
                {trip.delivery.customerName}
                {trip.delivery.customerName && trip.delivery.customerPhone ? " · " : ""}
                {trip.delivery.customerPhone && <CopyPhone phone={trip.delivery.customerPhone} call={telHref(trip.delivery.customerPhone)} />}
              </Fact>
            )}
            {trip.delivery.notes && <Fact label="Indicaciones:">{trip.delivery.notes}</Fact>}
          </>
        )}

        {!errand && !giveBack && (
          <Fact label={trip.money.collect !== null ? "Cobra al cliente:" : "Pago:"}>
            {trip.money.collect !== null ? `${pesos(trip.money.collect)}${trip.money.method === "datafono" ? " con datáfono" : ""}` : "ya está pagado, no le cobres."}
          </Fact>
        )}
        {toPickup && trip.money.needsDatafono && <p className="text-[15px] font-bold">Pide el datáfono en el restaurante.</p>}
        <Fact label="Tu domicilio:">{pesos(trip.money.fee)}</Fact>
      </div>

      <div className="mt-auto flex flex-col gap-2.5 pt-2">
        {error && (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}
        {primary && <HoldButton label={primary.label} disabled={busy} onComplete={() => void perform(primary)} />}
        {others.length > 0 && (
          <div className="flex gap-2.5">
            {others.map((action) => (
              <button
                key={action.id}
                type="button"
                disabled={busy}
                onClick={() => (action.confirm ? setPending(action) : void perform(action))}
                className="ease-ui min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-surface px-2 py-1.5 text-[13px] font-semibold leading-tight text-ink-2 active:bg-sunken disabled:opacity-60"
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {pending && <ConfirmSheet text={pending.confirm ?? pending.label} confirmLabel="Sí, continuar" busy={busy} onConfirm={() => void perform(pending)} onCancel={() => setPending(null)} />}
    </section>
  );
}

/** El pendiente de regreso que la ruta pone de primero: sin verlo no podría seguir con lo demás. */
function DebtStep({ debt }: { debt: AppDebt }) {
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
    }
  }

  return (
    <section className={`flex flex-1 flex-col gap-4 px-4 pb-4 pt-3 ${leaving ? "animate-step-out" : "animate-step-in"}`}>
      <h1 className="text-3xl font-extrabold tracking-tight">Devolver</h1>
      <div>
        <p className="text-xl font-bold leading-tight">{debt.restaurant}</p>
        <p className="mt-0.5 text-[15px] text-ink-2">
          {debt.label}
          {debt.codes ? ` · ${debt.codes}` : ""}
        </p>
      </div>
      <div className="mt-auto flex flex-col gap-2.5 pt-2">
        {error && (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}
        <HoldButton label={debtCloseButtonTitle(debt.reason).replace(/^[^\p{L}]+/u, "")} disabled={busy} onComplete={() => void done()} />
      </div>
    </section>
  );
}
