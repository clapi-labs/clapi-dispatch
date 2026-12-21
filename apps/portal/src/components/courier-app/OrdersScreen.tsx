"use client";

import type { AppDebt, AppStep, AppTrip } from "@dispatch/shared/db";
import { type AppAction, clock, navigationLinks, pesos, telHref } from "@dispatch/shared/domain/courier-app";
import { timingView, type TimingTone } from "@dispatch/shared/domain/courier-timing";
import { debtCloseButtonTitle } from "@dispatch/shared/domain/return-debts";
import { AlertTriangle, ArrowUpDown, Banknote, Bike, CheckCircle2, Clock, CreditCard, MapPin, Moon, Store, Undo2, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";

import { playStepDone } from "@/lib/sound";
import { useNow } from "@/lib/use-now";

import { CourierHeader } from "./CourierHeader";
import { useCourierApp } from "./CourierProvider";
import { CopyPhone } from "./CopyPhone";
import { HoldButton } from "./HoldButton";
import { NavButtons } from "./NavButtons";
import { RouteEditor } from "./RouteEditor";
import { Card, ConfirmSheet } from "./ui";

/**
 * «Pedidos»: vista compacta de cero scroll en móvil.
 * Bloques fijos prioritarios: Dirección (+ 1 botón de navegación si hay coords),
 * Teléfono (copiar/llamar) y Valor/Cobro; información variable en un bloque ligero sin cuadritos.
 */
export function OrdersScreen() {
  const { home, offline } = useCourierApp();
  const [toast, setToast] = useState<{ text: string; id: number; big: boolean } | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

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
    setSelectedKey(null);
    setToast({ text, id: Date.now(), big });
    playStepDone(big ? "big" : "soft");
  };

  const turn = home.trips.find((t) => t.current) ?? null;
  const first = home.steps[0] ?? null;
  const debtTurn = !turn && first?.kind === "B" ? (home.debts.find((d) => d.inRoute && d.canClose) ?? null) : null;
  const hasRoute = home.trips.length > 0 || home.steps.length > 0;

  // Una parada de más adelante que toca para mirarla: solo lectura, el paso de ahora no cambia.
  const previewStep = selectedKey && selectedKey !== first?.key ? (home.steps.find((st) => st.key === selectedKey) ?? null) : null;
  const previewTrip = previewStep?.tripId ? (home.trips.find((t) => t.id === previewStep.tripId) ?? null) : null;
  const previewing = previewStep && previewTrip && turn ? { step: previewStep, trip: previewTrip, turn } : null;

  return (
    <div className="flex flex-1 flex-col">
      <CourierHeader />

      {home.trips.length >= 2 && (
        <RouteStrip
          steps={home.steps}
          trips={home.trips}
          debts={home.debts}
          activeKey={previewing ? previewing.step.key : (first?.key ?? null)}
          onSelect={(key) => setSelectedKey(key === first?.key ? null : key)}
          edited={home.route.edited}
          onEdit={home.steps.filter((st) => st.movable).length >= 2 ? () => setEditing(true) : null}
        />
      )}

      {editing && (
        <RouteEditor
          steps={home.steps}
          trips={home.trips}
          onClose={() => setEditing(false)}
          onSaved={(text) => {
            setEditing(false);
            done(text);
          }}
        />
      )}

      {offline && (
        <div className="mx-3 mt-2 flex items-center gap-2 rounded-xl bg-warn-soft px-3 py-1.5 text-xs font-bold text-warn ring-1 ring-warn/25">
          <WifiOff size={14} className="shrink-0" aria-hidden />
          Sin conexión: puede estar desactualizado.
        </div>
      )}

      {previewing ? (
        <StepPreview
          trip={previewing.trip}
          step={previewing.step}
          currentCode={previewing.turn.code}
          onBack={() => setSelectedKey(null)}
          onReorder={() => setEditing(true)}
          onDone={done}
        />
      ) : turn ? (
        <OrderStep key={`${turn.id}:${turn.phase}`} trip={turn} moving={home.gps.moving} onDone={done} />
      ) : debtTurn ? (
        <DebtStep key={`debt:${debtTurn.id}`} debt={debtTurn} onDone={done} />
      ) : (
        <Idle waiting={hasRoute} />
      )}

      {toast && <Toast key={toast.id} text={toast.text} big={toast.big} />}
    </div>
  );
}

const STOP_LABEL: Record<AppStep["kind"], string> = { R: "Recoger", C: "Entregar", W: "Entregar", V: "Devolver", B: "Devolver" };

/** Barra de la ruta, de izquierda a derecha y en su orden: «A-51 Recoger», «A-52 Recoger», «A-51 Entregar»… */
function RouteStrip({
  steps,
  trips,
  debts,
  activeKey,
  onSelect,
  edited,
  onEdit,
}: {
  steps: AppStep[];
  trips: AppTrip[];
  debts: AppDebt[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  edited: boolean;
  onEdit: (() => void) | null;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
      <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" role="tablist" aria-label="Paradas de tu ruta">
        {steps.map((st, i) => {
          const selected = st.key === activeKey;
          const code = st.tripId ? trips.find((t) => t.id === st.tripId)?.code : (debts.find((d) => d.inRoute)?.codes ?? null);
          const first = i === 0;
          return (
            <button
              key={st.key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onSelect(st.key)}
              className={`ease-ui flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-extrabold tracking-tight ${
                selected ? "bg-clapi text-white shadow-[0_2px_6px_rgb(83_44_225/0.3)]" : "bg-sunken text-ink-2 hover:text-ink"
              }`}
            >
              {first && <span className={`h-1.5 w-1.5 rounded-full ${selected ? "bg-gold" : "bg-clapi"}`} aria-hidden />}
              {code && <span>{code}</span>}
              <span className={`text-[11px] font-semibold ${selected ? "text-white/85" : "text-ink-3"}`}>{STOP_LABEL[st.kind]}</span>
            </button>
          );
        })}
      </div>
      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          className="ease-ui flex h-7 shrink-0 items-center gap-1 rounded-full bg-clapi-soft px-2.5 text-xs font-extrabold text-clapi active:scale-95"
          aria-label={edited ? "Mi ruta: estás siguiendo tu orden" : "Mi ruta: cambiar el orden"}
        >
          <ArrowUpDown size={13} aria-hidden />
          {edited ? "Tu orden" : "Ordenar"}
        </button>
      )}
    </div>
  );
}

/**
 * Una parada de más adelante, para mirarla: lo fundamental del pedido y, si todavía no lo recogió,
 * «Cancelar pedido». Pasa mucho que miran el otro pedido y dicen «a ese no puedo»: pueden soltarlo
 * sin esperar a que les toque. El paso de ahora no cambia.
 */
function StepPreview({
  trip,
  step,
  currentCode,
  onBack,
  onReorder,
  onDone,
}: {
  trip: AppTrip;
  step: AppStep;
  currentCode: string;
  onBack: () => void;
  onReorder: () => void;
  onDone: (text: string, big?: boolean) => void;
}) {
  const kind = step.kind;
  const { busy, run } = useCourierApp();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decline = trip.actions.find((a) => a.id === "decline") ?? null;
  const readyAt = trip.pickup.readyAt ? new Date(trip.pickup.readyAt) : null;
  // Sin recoger todavía: ve de dónde sale y a dónde va. Ya recogido, solo lo que le falta (entrega o devolución).
  const unpicked = trip.delivery.address === null && trip.kind === "delivery";
  const title = kind === "R" ? "Siguiente recogida" : kind === "V" ? "Siguiente devolución" : "Siguiente entrega";
  const from = unpicked || kind === "R" || kind === "V" ? trip.pickup.address : null;
  const to = unpicked || (kind !== "R" && kind !== "V") ? (trip.delivery.address ?? trip.delivery.place) : null;

  async function cancel() {
    setAsking(false);
    setError(null);
    const failed = await run({ action: "decline", tripId: trip.id });
    if (failed) setError(failed);
    else onDone(`Pedido ${trip.code} cancelado: se le pasa a otra moto`);
  }

  return (
    <section className="animate-step-in flex flex-1 flex-col gap-2.5 p-3">
      <Card className="flex flex-col gap-2.5 !p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-bold text-clapi">{title}</p>
            <h2 className="text-lg font-extrabold tracking-[-0.02em] text-ink">{trip.pickup.restaurant}</h2>
          </div>
          <CodeChip code={trip.code} />
        </div>

        {(from || to) && (
          <div className="flex flex-col gap-1.5 rounded-xl bg-canvas p-2.5 ring-1 ring-line">
            {from && (
              <div className="flex items-start gap-2">
                <Store size={15} className="mt-0.5 shrink-0 text-clapi" aria-hidden />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-ink-3">Recoger en</p>
                  <p className="text-sm font-semibold text-ink">{from}</p>
                  {trip.pickup.detail && <p className="text-xs text-ink-3">{trip.pickup.detail}</p>}
                </div>
              </div>
            )}
            {to && (
              <div className="flex items-start gap-2">
                <MapPin size={15} className="mt-0.5 shrink-0 text-clapi" aria-hidden />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-ink-3">Entrega en</p>
                  <p className="text-sm font-semibold text-ink">{to}</p>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-2 text-xs text-ink-2">
          <span>
            Domicilio: <strong className="font-extrabold tabular-nums text-clapi">{pesos(trip.money.fee)}</strong>
          </span>
          {trip.money.collect !== null && (
            <span>
              Cobro: <strong className="font-extrabold tabular-nums text-ink">{pesos(trip.money.collect)}</strong>
            </span>
          )}
          {unpicked && readyAt && (
            <span>
              Listo: <strong className="font-bold tabular-nums text-ink">{clock(readyAt)}</strong>
            </span>
          )}
          {step.eta && (
            <span>
              Llegarías: <strong className="font-bold tabular-nums text-ink">{clock(step.eta.arriveAt)}</strong>
            </span>
          )}
        </div>

        {unpicked && trip.pickup.phone && <ContactPhoneRow label="Restaurante" phone={trip.pickup.phone} name={trip.pickup.restaurant} />}

        {unpicked && trip.money.needsDatafono && (
          <div className="flex items-center gap-1.5 rounded-xl bg-gold-soft px-2.5 py-1.5 text-xs font-extrabold text-gold-ink ring-1 ring-gold/50">
            <CreditCard size={14} className="shrink-0" aria-hidden />
            Hay que pedir el datáfono en el restaurante.
          </div>
        )}

        <p className="rounded-xl bg-sunken px-3 py-2 text-xs font-medium text-ink-2">
          Ahora te toca <strong className="text-ink">{currentCode}</strong>. Si te conviene hacer esta parada antes, cámbiala de orden en tu ruta.
        </p>

        {step.movable && (
          <button
            type="button"
            onClick={onReorder}
            className="ease-ui flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-clapi-soft text-sm font-bold text-clapi active:scale-[0.98]"
          >
            <ArrowUpDown size={15} aria-hidden />
            Cambiar el orden de mi ruta
          </button>
        )}

        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs font-bold text-danger">
            {error}
          </p>
        )}

        <button type="button" onClick={onBack} className="ease-ui h-10 w-full rounded-xl bg-clapi text-sm font-bold text-white active:scale-[0.98]">
          Volver a {currentCode}
        </button>

        {decline && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setAsking(true)}
            className="ease-ui mx-auto h-8 rounded-xl px-4 text-xs font-semibold text-ink-3 hover:bg-danger-soft hover:text-danger active:opacity-75 disabled:opacity-50"
          >
            {decline.label}
          </button>
        )}
      </Card>

      {asking && decline && (
        <ConfirmSheet
          text={decline.confirm ?? decline.label}
          confirmLabel="Sí, cancelarlo"
          cancelLabel="No, lo hago"
          danger
          busy={busy}
          onConfirm={() => void cancel()}
          onCancel={() => setAsking(false)}
        />
      )}
    </section>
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

function CodeChip({ code }: { code: string }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-xl bg-gold px-2.5 py-1 text-base font-extrabold leading-none tracking-tight text-clapi-deep shadow-xs">
      {code}
    </span>
  );
}

/** Evita repetir la zona si la dirección ya la incluye textualmente. */
function zoneAlreadyInAddress(address: string | null, zone: string | null): boolean {
  if (!address || !zone) return false;
  return address.toLowerCase().includes(zone.toLowerCase());
}

function OrderStep({ trip, moving, onDone }: { trip: AppTrip; moving: boolean | null; onDone: (text: string, big?: boolean) => void }) {
  const { busy, run } = useCourierApp();
  const [pending, setPending] = useState<AppAction | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  // Al recoger, el del restaurante (para preguntar si ya está o avisar una demora); al entregar, el del cliente.
  const contactPhone = isPickupPlace ? (errand ? null : trip.pickup.phone) : trip.delivery.customerPhone;

  const readyText = !readyAt
    ? null
    : readyAt.getTime() > now
      ? `Listo ${clock(readyAt) ?? ""} (en ${Math.max(1, Math.round((readyAt.getTime() - now) / 60_000))} min)`
      : `Listo desde ${clock(readyAt) ?? ""}`;

  // Datos extra variables (sin duplicar dirección/zona)
  const extras: { label: string; value: string; highlight?: boolean }[] = [];
  if (!errand && !giveBack) {
    // Antes de recoger: a dónde va, la dirección con el barrio. El cliente, su teléfono y las notas, hasta que recoja.
    if (toPickup && trip.delivery.place) extras.push({ label: "Entrega en", value: trip.delivery.place });
    if (toPickup && trip.money.collect !== null) {
      extras.push({
        label: trip.money.method === "datafono" ? "Cobro datáfono" : "Cobro efectivo",
        value: pesos(trip.money.collect),
        highlight: true,
      });
    }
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
            <h1 className="text-[21px] font-extrabold leading-none tracking-[-0.025em] text-ink">{title}</h1>
            <span className="truncate rounded-full bg-clapi-soft px-2 py-0.5 text-[11px] font-bold text-clapi">{trip.phaseLabel}</span>
          </div>
          <CodeChip code={trip.code} />
        </div>

        {/* Alerta de tiempo compacta */}
        <TimingBar view={timingView(trip.timing, trip.phase, new Date(now), moving)} />

        {/* BLOQUE FIJO 1: Dirección + 1 botón de navegación (o Copiar dirección si no hay coords) */}
        <div className="flex flex-col gap-2 rounded-2xl bg-canvas p-2.5 ring-1 ring-line">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-clapi-soft text-clapi">
              {isPickupPlace ? <Store size={16} aria-hidden /> : <MapPin size={16} aria-hidden />}
            </span>
            <div className="min-w-0 flex-1">
              {isPickupPlace ? (
                <>
                  <p className="text-[15px] font-extrabold leading-snug tracking-[-0.01em] text-ink">{trip.pickup.restaurant}</p>
                  {trip.pickup.address && <p className="text-[13px] font-medium leading-snug text-ink-2">{trip.pickup.address}</p>}
                  {trip.pickup.detail && <p className="text-[11px] text-ink-3">{trip.pickup.detail}</p>}
                </>
              ) : (
                <>
                  <p className="text-[15px] font-extrabold leading-snug tracking-[-0.01em] text-ink">{trip.delivery.address}</p>
                  {trip.delivery.zone && !zoneAlreadyInAddress(trip.delivery.address, trip.delivery.zone) && (
                    <p className="text-[12px] font-medium text-ink-2">{trip.delivery.zone}</p>
                  )}
                </>
              )}
            </div>
          </div>
          <NavButtons waze={links.waze} maps={links.maps} hasCoords={hasCoords} address={place.address} />
        </div>

        {/* BLOQUE FIJO 2: Teléfono (nombre opcional, cero espacio vacío si no viene) */}
        {contactPhone && (
          <ContactPhoneRow label={isPickupPlace ? "Restaurante" : "Cliente"} phone={contactPhone} name={isPickupPlace ? null : trip.delivery.customerName} />
        )}

        {/* BLOQUE FIJO 3: Valor del domicilio (Recoger) o Cobro en efectivo (Entregar) */}
        {!errand && !giveBack && (
          <div className="flex items-center justify-between gap-2 rounded-2xl bg-canvas px-3 py-2 ring-1 ring-line">
            {toPickup ? (
              <>
                <div className="flex items-center gap-2">
                  <Banknote size={16} className="shrink-0 text-clapi" aria-hidden />
                  <span className="text-xs font-bold text-ink-2">Tu domicilio</span>
                </div>
                <div className="flex items-center gap-2.5">
                  {readyText && <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold text-ink-2 tabular-nums">{readyText}</span>}
                  <span className="text-lg font-extrabold tracking-tight tabular-nums text-clapi">{pesos(trip.money.fee)}</span>
                </div>
              </>
            ) : trip.money.collect !== null ? (
              <div className="flex w-full items-center justify-between gap-2 rounded-xl bg-gold-soft px-2.5 py-1.5 ring-1 ring-gold/50">
                <div className="flex items-center gap-1.5">
                  {trip.money.method === "datafono" ? (
                    <CreditCard size={15} className="shrink-0 text-gold-ink" aria-hidden />
                  ) : (
                    <Banknote size={15} className="shrink-0 text-gold-ink" aria-hidden />
                  )}
                  <span className="text-xs font-extrabold text-gold-ink">
                    Cobrar {trip.money.method === "datafono" ? "con datáfono" : "en efectivo"}
                  </span>
                </div>
                <span className="text-lg font-extrabold tracking-tight tabular-nums text-ink">{pesos(trip.money.collect)}</span>
              </div>
            ) : (
              <>
                <span className="text-xs font-bold text-ink-2">Pago del pedido</span>
                <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-bold text-ok">Ya pagado · No cobrar</span>
              </>
            )}
          </div>
        )}

        {/* Aviso especial datáfono / encargo / devolución */}
        {toPickup && trip.money.needsDatafono && (
          <div className="flex items-center gap-1.5 rounded-xl bg-gold-soft px-2.5 py-1.5 text-xs font-extrabold text-gold-ink ring-1 ring-gold/50">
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
          <div className="flex items-center gap-2 rounded-xl bg-danger-soft px-3 py-2 text-xs font-bold text-danger">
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
                <span className={`text-right leading-snug ${item.highlight ? "font-extrabold tabular-nums text-ink" : "font-semibold text-ink-2"}`}>
                  {item.value}
                </span>
              </div>
            ))}
          </div>
        )}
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

function readablePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^57(?=3\d{9}$)/, "");
  return /^3\d{9}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : phone;
}

/** Teléfono compacto: nombre opcional sin dejar espacio vacío si no viene. */
function ContactPhoneRow({ label, phone, name }: { label: string; phone: string; name: string | null }) {
  return (
    <div className="flex items-center gap-2 rounded-2xl bg-canvas px-3 py-2 ring-1 ring-line">
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-bold uppercase tracking-wide text-ink-3">
          {label}
          {name ? ` · ${name}` : ""}
        </p>
        <p className="truncate text-[16px] font-extrabold leading-tight tabular-nums text-ink">{readablePhone(phone)}</p>
      </div>
      <CopyPhone phone={phone} call={telHref(phone)} />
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

const TIMING_STYLE: Record<TimingTone, string> = {
  ok: "bg-ok-soft text-ok ring-1 ring-ok/25",
  tight: "bg-warn-soft text-warn ring-1 ring-warn/30",
  go: "bg-warn-soft text-warn ring-1 ring-warn/30",
  late: "bg-danger-soft text-danger ring-1 ring-danger/30",
  urgent: "bg-danger text-white shadow-xs",
};

function TimingBar({ view }: { view: ReturnType<typeof timingView> }) {
  if (!view) return null;
  const isAlert = view.tone === "late" || view.tone === "urgent";
  const Icon = isAlert ? AlertTriangle : Clock;

  return (
    <div
      className={`flex items-center gap-2.5 rounded-2xl px-3 py-2 ${TIMING_STYLE[view.tone]} ${view.blink ? "animate-border-pulse" : ""}`}
      role={view.tone === "urgent" ? "alert" : "status"}
    >
      <Icon size={16} strokeWidth={2.3} className="shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-extrabold leading-tight">{view.title}</p>
        {view.detail && <p className="text-[11px] font-medium leading-tight opacity-90">{view.detail}</p>}
      </div>
      {view.elapsed && (
        <div className="shrink-0 border-l border-current/20 pl-2.5 text-right leading-none">
          <p className="text-lg font-extrabold tracking-tight tabular-nums">{view.elapsed}</p>
          {view.elapsedLabel && <p className="mt-0.5 text-[9px] font-bold uppercase tracking-wide opacity-80">{view.elapsedLabel}</p>}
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
