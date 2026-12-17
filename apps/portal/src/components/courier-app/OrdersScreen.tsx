"use client";

import type { AppDebt, AppTrip } from "@dispatch/shared/db";
import { agoShort, type AppAction, clock, navigationLinks, pesos, telHref } from "@dispatch/shared/domain/courier-app";
import { signalState } from "@dispatch/shared/domain/gps";
import { debtCloseButtonTitle } from "@dispatch/shared/domain/return-debts";
import { ChevronDown, MapPin, Phone, Store } from "lucide-react";
import { useState } from "react";

import { useNow } from "@/lib/use-now";

import { useCourierApp } from "./CourierProvider";
import { Avatar, Card, ConfirmSheet, Pill } from "./ui";

/**
 * «Pedidos»: lo que hace AHORA, con su botón, y debajo lo que sigue en el orden
 * de su ruta, sin botones. La ruta manda, no el domiciliario: así los tiempos
 * que se le prometieron al restaurante se cumplen.
 */
export function OrdersScreen() {
  const { home, offline } = useCourierApp();
  if (!home) return <p className="p-6 text-center text-sm text-ink-3">Cargando…</p>;

  const turn = home.trips.filter((t) => t.current);
  const first = home.steps[0] ?? null;
  const debtTurn = first?.kind === "B" ? (home.debts.find((d) => d.inRoute && d.canClose) ?? null) : null;
  // Lo que sigue: las paradas después de la de ahora.
  const later = home.steps.slice(first && (turn.some((t) => t.id === first.tripId) || debtTurn) ? 1 : 0);
  // Pedidos que todavía no le toca saber (esperan su turno): no están en la ruta.
  const waiting = home.trips.filter((t) => !t.current && !home.steps.some((s) => s.tripId === t.id));
  const debtsAside = home.debts.filter((d) => d !== debtTurn);
  const idle = turn.length === 0 && !debtTurn;

  return (
    <div className="flex flex-col gap-4 p-4">
      <Header />
      {offline && <p className="rounded-xl bg-warn-soft px-3 py-2 text-sm font-medium text-warn">Sin conexión: lo que ves puede estar desactualizado.</p>}
      {turn.map((trip) => (
        <section key={trip.id} className="flex flex-col gap-2">
          <h2 className="text-xs font-extrabold uppercase tracking-wider text-clapi">Ahora</h2>
          <OrderCard trip={trip} />
        </section>
      ))}
      {debtTurn && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-extrabold uppercase tracking-wider text-clapi">Ahora</h2>
          <DebtCard debt={debtTurn} />
        </section>
      )}
      {idle && (home.trips.length === 0 && home.debts.length === 0 ? <EmptyState /> : <WaitingCard />)}
      {later.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-bold">Luego, en este orden</h2>
          <Card className="flex flex-col gap-0 !p-0">
            {later.map((step, i) => (
              <StepRow key={step.key} n={i + 2 - (idle ? 1 : 0)} text={step.text} last={i === later.length - 1} />
            ))}
          </Card>
          <p className="text-xs text-ink-3">Sigue este orden: la app te marca cada paso cuando te toca.</p>
        </section>
      )}
      {waiting.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-bold">Después</h2>
          {waiting.map((trip) => (
            <NextCard key={trip.id} trip={trip} />
          ))}
        </section>
      )}
      {debtsAside.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-bold">Por devolver</h2>
          {debtsAside.map((debt) => (
            <DebtCard key={debt.id} debt={debt} />
          ))}
        </section>
      )}
    </div>
  );
}

function WaitingCard() {
  return (
    <Card className="py-8 text-center">
      <p className="text-3xl" aria-hidden>
        ⏳
      </p>
      <p className="mt-2 text-base font-bold">Ya tienes pedidos en tu ruta</p>
      <p className="mt-1 text-sm text-ink-2">Cuando sea tu turno aparece aquí con su botón.</p>
    </Card>
  );
}

/** Una parada de lo que sigue, numerada en el orden de la ruta. */
function StepRow({ n, text, last }: { n: number; text: string; last: boolean }) {
  return (
    <div className={`flex items-center gap-3 px-3.5 py-3 ${last ? "" : "border-b border-line"}`}>
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-clapi-soft text-sm font-extrabold text-clapi">{n}</span>
      <p className="min-w-0 flex-1 text-[15px] font-medium">{text}</p>
    </div>
  );
}

function Header() {
  const { home, busy, run } = useCourierApp();
  const [error, setError] = useState<string | null>(null);
  // La señal se vuelve a medir cada 5 s sin pedir nada: «hace 5 s» sigue corriendo.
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
    <header className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <Avatar name={courier.name} photo={courier.photo} size={56} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold">Hola, {courier.name.split(" ")[0]} 👋</p>
          <button
            type="button"
            onClick={toggle}
            disabled={busy || paused}
            aria-pressed={on}
            className={`ease-ui mt-1 flex h-10 w-full items-center justify-between rounded-full px-4 text-sm font-bold text-white disabled:opacity-70 ${paused ? "bg-danger" : on ? "bg-ok" : "bg-ink-3"}`}
          >
            <span>{paused ? "En pausa (la central)" : on ? "En turno" : "Fuera de turno"}</span>
            <span className={`flex h-6 w-11 items-center rounded-full bg-white/30 p-0.5 ${on ? "justify-end" : "justify-start"}`}>
              <span className="h-5 w-5 rounded-full bg-white" />
            </span>
          </button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
      <p className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium ${live ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger"}`}>
        <MapPin size={16} aria-hidden />
        {live
          ? `GPS enviando ubicación · ${agoShort(gps.updatedAt, now)}`
          : gps.updatedAt
            ? `Sin señal de GPS desde ${clock(gps.updatedAt)} · abre Traccar Client`
            : "GPS sin señal. Prende Traccar Client."}
      </p>
    </header>
  );
}

function EmptyState() {
  const { home } = useCourierApp();
  const on = home?.courier.status === "available";
  return (
    <Card className="py-10 text-center">
      <p className="text-4xl" aria-hidden>
        {on ? "🛵" : "😴"}
      </p>
      <p className="mt-3 text-base font-bold">{on ? "Estás libre" : "Estás fuera de turno"}</p>
      <p className="mt-1 text-sm text-ink-2">{on ? "Cuando haya un pedido para ti, suena aquí y te avisamos." : "Conéctate arriba para empezar a recibir pedidos."}</p>
    </Card>
  );
}

/** Una fila de dato con su ícono, para que se lea de un vistazo. */
function Line({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 text-[15px]">
      <span className="mt-0.5 shrink-0 text-clapi" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function OrderCard({ trip }: { trip: AppTrip }) {
  const { busy, run } = useCourierApp();
  const [pending, setPending] = useState<AppAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(30_000);

  const errand = trip.kind === "errand";
  const beforePickup = trip.delivery.address === null && !errand;
  const primary = trip.actions.find((a) => a.primary) ?? null;
  const others = trip.actions.filter((a) => !a.primary);
  const readyAt = trip.pickup.readyAt ? new Date(trip.pickup.readyAt) : null;
  const call = telHref(beforePickup ? trip.pickup.phone : trip.delivery.customerPhone);
  const destination = beforePickup ? { point: trip.pickup.location, address: trip.pickup.address ?? trip.pickup.restaurant } : { point: trip.delivery.location, address: trip.delivery.address ?? trip.pickup.restaurant };
  const links = navigationLinks(destination.point, destination.address);

  async function perform(action: AppAction) {
    setPending(null);
    setError(null);
    setError(await run({ action: action.id, tripId: trip.id }));
  }
  const choose = (action: AppAction) => (action.confirm ? setPending(action) : void perform(action));

  return (
    <Card className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-3xl font-extrabold tracking-tight">{trip.code}</h2>
        <Pill tone={trip.tone}>{errand ? "Encargo" : trip.phaseLabel}</Pill>
      </div>

      {errand ? (
        <>
          <Line icon={<Store size={18} />}>
            <p className="font-semibold">Para {trip.pickup.restaurant}</p>
            {trip.pickup.address && <p className="text-ink-2">{trip.pickup.address}</p>}
          </Line>
          {trip.errandText && <p className="rounded-xl bg-sunken px-3 py-2.5 text-[15px]">{trip.errandText}</p>}
        </>
      ) : (
        <>
          <Line icon={<Store size={18} />}>
            <p className="font-semibold">{trip.pickup.restaurant}</p>
            {beforePickup && trip.pickup.address && <p className="text-ink-2">{trip.pickup.address}</p>}
            {beforePickup && trip.pickup.detail && <p className="text-sm text-ink-3">{trip.pickup.detail}</p>}
          </Line>
          {beforePickup ? (
            <>
              {trip.delivery.zone && (
                <Line icon={<MapPin size={18} />}>
                  <p className="text-ink-2">
                    Entrega en <span className="font-semibold text-ink">{trip.delivery.zone}</span>
                  </p>
                </Line>
              )}
              {readyAt && <p className="text-sm font-semibold">{readyAt.getTime() > now ? `Listo ${clock(readyAt)}` : "Ya está listo para recoger"}</p>}
              {trip.money.needsDatafono && <p className="rounded-xl bg-gold-soft px-3 py-2 text-sm font-semibold text-gold-ink">💳 El cliente paga con tarjeta: pide el datáfono en el restaurante.</p>}
            </>
          ) : (
            <>
              <Line icon={<MapPin size={18} />}>
                <p className="font-semibold">{trip.delivery.address}</p>
                {trip.delivery.zone && <p className="text-sm text-ink-3">{trip.delivery.zone}</p>}
              </Line>
              {(trip.delivery.customerName || trip.delivery.customerPhone) && (
                <p className="text-[15px] text-ink-2">
                  {trip.delivery.customerName}
                  {trip.delivery.customerPhone ? ` · ${trip.delivery.customerPhone}` : ""}
                </p>
              )}
              {trip.delivery.notes && <p className="rounded-xl bg-sunken px-3 py-2.5 text-[15px]">{trip.delivery.notes}</p>}
            </>
          )}
          <p className={`rounded-xl px-3 py-2.5 text-[15px] font-semibold ${trip.money.collect !== null ? "bg-gold-soft text-gold-ink" : "bg-ok-soft text-ok"}`}>
            {trip.money.collect !== null ? `💵 Cobra al cliente ${pesos(trip.money.collect)}${trip.money.method === "datafono" ? " con datáfono" : ""}` : "✅ Ya está pagado: no le cobres al cliente"}
          </p>
        </>
      )}

      <p className="text-sm text-ink-2">
        Tu domicilio: <span className="font-bold text-ink">{pesos(trip.money.fee)}</span>, te lo paga el restaurante
      </p>

      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      {primary && (
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => choose(primary)} className="ease-ui h-12 flex-1 rounded-xl bg-clapi text-base font-bold text-white disabled:opacity-60">
            {primary.label}
          </button>
          {call && (
            <a href={call} className="ease-ui flex h-12 items-center justify-center gap-1.5 rounded-xl border-2 border-clapi px-4 text-base font-bold text-clapi">
              <Phone size={18} aria-hidden /> Llamar
            </a>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 text-sm">
        <a href={links.waze} target="_blank" rel="noreferrer" className="font-semibold text-clapi">
          Abrir en Waze
        </a>
        <a href={links.maps} target="_blank" rel="noreferrer" className="font-semibold text-clapi">
          Abrir en Google Maps
        </a>
      </div>

      {others.length > 0 && (
        <details className="group rounded-xl bg-sunken">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-3 text-sm font-semibold text-ink-2">
            Otras opciones
            <ChevronDown size={16} className="transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="flex flex-col gap-2 px-3 pb-3">
            {others.map((action) => (
              <button key={action.id} type="button" disabled={busy} onClick={() => choose(action)} className="h-11 rounded-xl bg-surface text-sm font-semibold text-ink disabled:opacity-60">
                {action.label}
              </button>
            ))}
          </div>
        </details>
      )}

      {pending && <ConfirmSheet text={pending.confirm ?? pending.label} confirmLabel="Sí, continuar" busy={busy} onConfirm={() => void perform(pending)} onCancel={() => setPending(null)} />}
    </Card>
  );
}

function NextCard({ trip }: { trip: AppTrip }) {
  return (
    <Card className="flex items-center justify-between gap-3 !p-3.5">
      <div className="min-w-0">
        <p className="text-lg font-extrabold">{trip.code}</p>
        <p className="truncate text-sm text-ink-2">{trip.kind === "errand" ? `Encargo para ${trip.pickup.restaurant}` : trip.pickup.restaurant}</p>
        <p className="truncate text-sm text-ink-3">{trip.kind === "errand" ? "Encargo" : (trip.pickup.address ?? trip.delivery.zone ?? "")}</p>
      </div>
      <Pill tone={trip.waiting ? "info" : trip.tone}>{trip.waiting ? "Después" : trip.phaseLabel}</Pill>
    </Card>
  );
}

function DebtCard({ debt }: { debt: AppDebt }) {
  const { busy, run } = useCourierApp();
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="flex flex-col gap-2.5 !p-3.5">
      <div>
        <p className="font-bold">
          {debt.reason === "datafono" ? "💳" : debt.reason === "plata" ? "💵" : "📦"} {debt.label} en {debt.restaurant}
        </p>
        {debt.codes && <p className="text-sm text-ink-3">{debt.codes}</p>}
      </div>
      {error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
      {debt.canClose ? (
        <button
          type="button"
          disabled={busy}
          onClick={async () => setError(await run({ action: "debt_done", debtId: debt.id }))}
          className="h-11 rounded-xl border-2 border-clapi text-sm font-bold text-clapi disabled:opacity-60"
        >
          {debtCloseButtonTitle(debt.reason).replace(/^[^\p{L}]+/u, "")}
        </button>
      ) : (
        <p className="text-sm text-ink-3">{debt.inRoute ? "Va en tu ruta: te toca después de lo de arriba." : "La central te dice cuándo pasar."}</p>
      )}
    </Card>
  );
}
