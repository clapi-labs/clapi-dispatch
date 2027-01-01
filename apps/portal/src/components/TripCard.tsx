"use client";

import { errandElsewhere } from "@dispatch/shared/domain/errand";
import { isTripOpen, PHASE_LABEL, phaseSince, tripPhase, type TripPhase } from "@dispatch/shared/domain/phase";
import { CANCEL_REASONS, chargesOnCancel, NOT_RECEIVED_REASON } from "@dispatch/shared/domain/trip-cancel";
import { ArrowRightLeft, Bike, Check, CheckCircle2, ChevronDown, Clock, Hand, Pencil, Pin, Radar, ShoppingBag, TriangleAlert, X } from "lucide-react";
import { motion } from "motion/react";
import { memo, useState, type MouseEvent } from "react";

import { AssignDialog } from "@/components/AssignDialog";
import { ChargeAdjustDialog } from "@/components/ChargeAdjustDialog";
import { Modal } from "@/components/Modal";
import { PhoneLink } from "@/components/PhoneLink";
import type { DeliveryOutcome } from "@/components/TripsProvider";
import { formatCOP, initials, timeOfDay } from "@/lib/format";
import type { Trip } from "@/lib/types";
import { clock, useAfter, useNow } from "@/lib/use-now";

/**
 * El cronómetro de cada tarjeta y sus umbrales. Pendiente: lo que importa es
 * cuánto lleva sin moto (2 min ya es mucho). En ruta: cuánto lleva en la
 * calle desde que se asignó (prometemos 10-15 min de recogida, así que pasado
 * 25 algo anda mal).
 */
function Timer({ trip }: { trip: Trip }) {
  // Solo los que corren se actualizan cada segundo; un entregado no cambia.
  const now = useNow(trip.status === "pending" || trip.status === "en_route" ? 1000 : null);
  const pill = "tag gap-1.5 tabular-nums";
  if (trip.status === "pending") {
    const s = (now - new Date(trip.createdAt).getTime()) / 1000;
    // Con un plan del engine (moto elegida que espera su hora), el rojo cuenta desde esa hora: antes no es demora (K-05, 18/12).
    const since = Math.max(new Date(trip.createdAt).getTime(), trip.dispatchAt && trip.dispatchCourierName ? Date.parse(trip.dispatchAt) : 0);
    const tone = (now - since) / 1000 > 120 ? "tag-danger" : "tag-soft-warn";
    return <span className={`${pill} ${tone}`}>{clock(s)}</span>;
  }
  if (trip.status === "en_route" && trip.assignedAt) {
    const s = (now - new Date(trip.assignedAt).getTime()) / 1000;
    const tone = s > 35 * 60 ? "tag-danger" : s > 25 * 60 ? "tag-soft-warn" : "tag-soft-brand";
    return (
      <span className={`${pill} ${tone}`}>
        <span className="h-1.5 w-1.5 rounded-full bg-current" />
        {clock(s)}
      </span>
    );
  }
  if (trip.status === "delivered") {
    const at = trip.deliveredAt ? new Date(trip.deliveredAt) : null;
    return (
      <span className={`${pill} tag-soft-mute`}>
        <CheckCircle2 size={13} className="text-ok" />
        {at ? at.toLocaleTimeString("es-CO", { hour: "2-digit", hourCycle: "h23", minute: "2-digit" }) : "Finalizado"}
      </span>
    );
  }
  return null;
}

const PHASE_TONE: Record<TripPhase, string> = {
  pending: "tag-soft-warn",
  unread: "tag-soft-warn",
  read: "tag-soft-warn",
  going: "tag-soft-brand",
  at_pickup: "tag-soft-brand",
  carrying: "tag-soft-brand",
  at_delivery: "tag-soft-brand",
  waiting_customer: "tag-soft-warn",
  undelivered: "tag-soft-warn",
  delivered: "tag-soft-ok",
  // Resalta: es lo que el restaurante tiene que avisarle a su cliente.
  gate: "tag-soft-gold",
  cancelled: "tag-soft-mute",
};

/**
 * En qué va el servicio y hace cuánto (docs/FLUJO-DOMICILIARIO.md). En rojo
 * pasado el tiempo de esa fase, para que la central lo llame o le pase el pedido
 * a otra moto; «recordado» si el bot ya le insistió.
 */
function PhaseBadge({ trip, alert }: { trip: Trip; alert: boolean }) {
  const phase = tripPhase(trip);
  const since = phaseSince(trip);
  const closed = phase === "delivered" || phase === "gate";
  // Alcanza con cada 20 s: muestra minutos. Lo cerrado no cambia.
  const now = useNow(closed ? null : 20_000);
  const min = since && !closed ? Math.max(0, Math.floor((now - since.getTime()) / 60_000)) : null;
  const reminded = (phase === "unread" || phase === "read" ? trip.seenReminderAt : phase === "going" || phase === "at_pickup" ? trip.pickupReminderAt : null) ? " · recordado" : "";
  return (
    <span className={`tag ${alert ? "tag-danger" : PHASE_TONE[phase]}`}>
      {PHASE_LABEL[phase]}
      {phase === "carrying" && trip.leftDeliveryAt ? " · se fue sin marcar la entrega" : ""}
      {min !== null ? ` · ${min} min` : ""}
      {reminded}
    </span>
  );
}

/** Un encargo no tiene fases de domicilio: está sin moto, con su moto desde
 *  hace tanto, o terminado. Nunca en rojo: lo sigue la central por el chat. */
/** Pasó la hora que se le prometió al restaurante y la moto todavía no llega
 *  (#161): sin moto, o asignada y sin llegar. Se ve aunque nadie la mueva. */
function PromiseBadge({ trip }: { trip: Trip }) {
  const at = trip.promisedPickupAt ? Date.parse(trip.promisedPickupAt) : null;
  const late = useAfter(at);
  const phase = tripPhase(trip);
  if (!late || !(phase === "pending" || phase === "unread" || phase === "read" || phase === "going")) return null;
  return (
    <span className="tag tag-danger" title={`Se prometió en ${trip.promisedPickupMin} min`}>
      <TriangleAlert size={12} /> Promesa vencida
    </span>
  );
}

function ErrandBadge({ trip }: { trip: Trip }) {
  const going = trip.status === "en_route" && trip.assignedAt !== null;
  const now = useNow(going ? 20_000 : null);
  if (trip.status === "pending") return <span className={`tag ${PHASE_TONE.pending}`}>Por asignar</span>;
  if (going) {
    const min = Math.max(0, Math.floor((now - Date.parse(trip.assignedAt!)) / 60_000));
    return <span className={`tag ${PHASE_TONE.going}`}>En el encargo · {min} min</span>;
  }
  const phase = tripPhase(trip);
  return <span className={`tag ${PHASE_TONE[phase]}`}>{PHASE_LABEL[phase]}</span>;
}

const OUTCOMES: { label: string; outcome: DeliveryOutcome }[] = [
  { label: "Entregado", outcome: { place: "customer" } },
  { label: "En portería", outcome: { place: "gate" } },
];

/** Las mismas opciones que tiene el motorizado en WhatsApp, para cuando no pudo
 *  marcarlo él. El servicio termina al entregar: si tiene que volver por el
 *  datáfono o la plata, eso es un pendiente aparte (Pendientes). */
function DeliverDialog({ code, errand, onChoose, onClose }: { code: string; errand: boolean; onChoose: (outcome: DeliveryOutcome) => void; onClose: () => void }) {
  // Un encargo se entrega en el mismo restaurante: no hay portería.
  const outcomes = errand ? OUTCOMES.slice(0, 1) : OUTCOMES;
  return (
    <Modal label={`Marcar entrega de ${code}`} onClose={onClose}>
      <p className="text-base font-semibold text-ink">¿Cómo quedó {code}?</p>
      <div className="flex flex-col gap-2">
        {outcomes.map(({ label, outcome }) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              onClose();
              onChoose(outcome);
            }}
            className="ease-ui h-11 rounded-xl bg-clapi-soft px-3 text-left text-sm font-semibold text-clapi-ink can-hover:hover:bg-clapi can-hover:hover:text-white"
          >
            {label}
          </button>
        ))}
      </div>
      <button type="button" onClick={onClose} className="ease-ui h-10 rounded-xl bg-sunken text-sm font-semibold text-ink-2">
        Cancelar
      </button>
    </Modal>
  );
}

const FIELD = "ease-ui h-10 w-full min-w-0 rounded-xl bg-sunken px-3 text-sm outline-none focus:ring-2 focus:ring-clapi/40";

/**
 * Cancelar un viaje abierto (docs/INTERVENCION-MANUAL.md, «Cancelar»): el
 * motivo, si se cobra el domicilio y si se le avisa al restaurante. El cobro
 * viene marcado por la regla de la agencia (la moto ya salió del restaurante),
 * y la central lo puede cambiar. A la moto se le avisa siempre.
 */
function CancelTripDialog({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const errand = trip.kind === "errand";
  const withCourier = trip.courierId !== null;
  // Con el cliente sin contestar, lo normal es cancelar porque no lo recibió.
  const [choice, setChoice] = useState<string | null>(() => (trip.blockageKind === "customer_no_answer" ? NOT_RECEIVED_REASON : null));
  const [other, setOther] = useState("");
  const [charge, setCharge] = useState(() => withCourier && chargesOnCancel(trip));
  const [notifyRestaurant, setNotifyRestaurant] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = choice === "Otro" ? other.trim() : choice;
  const what = errand ? "el encargo" : "el pedido";
  const ruleHint = errand
    ? "Un encargo no marca recogida: decide tú si se cobra."
    : trip.pickedUpAt
      ? "La moto ya salió del restaurante: por regla se cobra."
      : "La moto no había salido del restaurante: por regla no se cobra.";

  async function submit() {
    if (!reason) return setError("Elige o escribe el motivo.");
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/trips/${trip.id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason, charge, notifyRestaurant }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return onClose();
    const data = await res?.json().catch(() => ({}));
    setError(typeof data?.error === "string" ? data.error : "No se pudo cancelar. Intenta de nuevo.");
  }

  return (
    <Modal label={`Cancelar ${what} ${trip.code}`} onClose={onClose}>
      <p className="text-base font-semibold text-ink">
        ¿Cancelar {what} {trip.code}?
      </p>

      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-semibold text-ink-2">Motivo</p>
        <div className="flex flex-wrap gap-1.5">
          {[...CANCEL_REASONS, "Otro"].map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={choice === r}
              onClick={() => setChoice(r)}
              className={`ease-ui rounded-full px-3 py-1.5 text-xs font-semibold ${choice === r ? "bg-clapi text-white" : "bg-sunken text-ink-2 can-hover:hover:bg-clapi-soft"}`}
            >
              {r}
            </button>
          ))}
        </div>
        {choice === "Otro" && <input value={other} onChange={(e) => setOther(e.target.value)} maxLength={300} placeholder="¿Qué pasó?" aria-label="Motivo" className={FIELD} autoFocus />}
      </div>

      {withCourier ? (
        <div className="flex flex-col gap-1 rounded-xl bg-sunken px-3 py-2.5">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={charge} onChange={(e) => setCharge(e.target.checked)} className="h-4 w-4 accent-clapi" />
            Cobrar el domicilio{trip.deliveryFee > 0 ? ` (${formatCOP(trip.deliveryFee)})` : ""}
          </label>
          <p className="text-xs leading-snug text-ink-3">{ruleHint} Lo cobrado cuenta en Finanzas para {trip.courierName ?? "la moto"}.</p>
        </div>
      ) : (
        <p className="text-xs leading-snug text-ink-3">Sigue sin moto: no se cobra nada.</p>
      )}

      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={notifyRestaurant} onChange={(e) => setNotifyRestaurant(e.target.checked)} className="h-4 w-4 accent-clapi" />
        Avisarle al restaurante
      </label>
      {withCourier && <p className="-mt-2 text-xs text-ink-3">A {trip.courierName ?? "la moto"} se le avisa siempre.</p>}

      {error && <p className="text-xs font-medium text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="ease-ui h-10 flex-1 rounded-xl bg-sunken text-sm font-semibold text-ink-2">
          Volver
        </button>
        <button type="button" disabled={busy} onClick={() => void submit()} className="ease-ui h-10 flex-1 rounded-xl bg-danger text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "Cancelando…" : "Cancelar"}
        </button>
      </div>
    </Modal>
  );
}

/**
 * La tarjeta no depende del reloj: solo el cronómetro (`Timer`) late cada
 * segundo. Antes la tarjeta entera, con su animación de `layout`, se volvía a
 * medir y dibujar cada segundo por cada viaje en pantalla. `memo`: si el viaje
 * no cambió, una actualización del tablero tampoco la toca.
 */
/** «+2.000» o «−1.000»: el signo siempre a la vista. */
function signedCOP(n: number) {
  return `${n < 0 ? "−" : "+"}${formatCOP(Math.abs(n))}`;
}

/**
 * De dónde sale el precio, para explicárselo a un restaurante: los km, lo de
 * la tabla por km y el ajuste de la zona de la entrega, o la regla
 * restaurante → zona que mandó. Lo ve solo la central; el restaurante solo ve
 * el total.
 */
function FareDetail({ trip }: { trip: Trip }) {
  const km = trip.distanceKm != null ? `${trip.distanceKm.toLocaleString("es-CO", { maximumFractionDigits: 1 })} km` : null;
  const split = trip.fareTablePrice != null;
  return (
    <dl className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-xl bg-sunken px-3 py-2 text-xs tabular-nums">
      {km && (
        <>
          <dt className="text-ink-3">Distancia</dt>
          <dd className="text-right">{km}</dd>
        </>
      )}
      {split && trip.fareRuleName ? (
        <>
          <dt className="text-ink-3">Regla {trip.fareRuleName}</dt>
          <dd className="text-right">manda</dd>
          <dt className="text-ink-3">Por km habría sido</dt>
          <dd className="text-right text-ink-3">{formatCOP(Math.max(0, trip.fareTablePrice! + (trip.fareAdjustment ?? 0)))}</dd>
        </>
      ) : split ? (
        <>
          <dt className="text-ink-3">Tabla por km</dt>
          <dd className="text-right">{formatCOP(trip.fareTablePrice!)}</dd>
          <dt className="text-ink-3">{trip.fareZoneName ? `Zona ${trip.fareZoneName}` : "Ajuste de zona"}</dt>
          <dd className="text-right">{trip.fareAdjustment ? signedCOP(trip.fareAdjustment) : "sin ajuste"}</dd>
        </>
      ) : (
        <>
          <dt className="text-ink-3">Precio</dt>
          <dd className="text-right text-ink-3">sin desglose (lo puso la central o es de antes)</dd>
        </>
      )}
      <dt className="font-semibold">Total</dt>
      <dd className="text-right font-semibold">{formatCOP(trip.deliveryFee)}</dd>
      {/* Lo pone el sistema al entregar si el cliente pagó con datáfono; no es del restaurante. */}
      {(trip.datafonoSurcharge ?? 0) > 0 && (
        <>
          <dt className="text-ink-3">Recargo datáfono</dt>
          <dd className="text-right">{signedCOP(trip.datafonoSurcharge!)}</dd>
        </>
      )}
    </dl>
  );
}

const CHARGE_LABEL = { domicilio: "Domicilio", recargo: "Recargo datáfono", cobro_cancelacion: "Cobro al cancelar" } as const;

/** Lo que la central corrigió a mano: de cuánto a cuánto, por qué y quién. */
function ChargeHistory({ trip }: { trip: Trip }) {
  if (!trip.chargeAdjustments?.length) return null;
  return (
    <ul className="flex w-full flex-col gap-1 rounded-xl border border-gold px-3 py-2 text-xs leading-snug text-ink">
      {trip.chargeAdjustments.map((a, i) => (
        <li key={i}>
          <span className="font-semibold">
            {CHARGE_LABEL[a.field]}: {formatCOP(a.before)} → {formatCOP(a.after)}
          </span>{" "}
          · {a.reason}
          {a.userName ? ` (${a.userName})` : ""}
        </li>
      ))}
    </ul>
  );
}

export const TripCard = memo(function TripCard({
  trip,
  focused = false,
  onDeliver,
  onAssign,
}: {
  trip: Trip;
  /** Se llegó a él desde una alerta del celular: se marca un momento. */
  focused?: boolean;
  onDeliver: (id: number, outcome: DeliveryOutcome) => void;
  onAssign: (id: number, courierId: number | null) => Promise<boolean>;
}) {
  const errand = trip.kind === "errand";
  const elsewhere = errand && errandElsewhere(trip);
  // Si el engine lo está aguantando a propósito, cuenta desde la hora de despachar.
  // Un encargo lo asigna la central cuando lo tenga acordado: no titila.
  const urgent = useAfter(trip.status === "pending" && !errand ? Math.max(Date.parse(trip.createdAt), trip.dispatchAt ? Date.parse(trip.dispatchAt) : 0) + 120_000 : null);
  const assignedFor8s = useAfter(trip.status === "en_route" && trip.assignedAt ? Date.parse(trip.assignedAt) + 8000 : null);
  const justAssigned = trip.status === "en_route" && trip.assignedAt !== null && !assignedFor8s;
  const [open, setOpen] = useState(false);
  const [confirmingDeliver, setConfirmingDeliver] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const phaseAlert = useAfter(trip.alertAt ? Date.parse(trip.alertAt) : null);
  const tag = [trip.distanceKm != null && `${Math.max(1, Math.round(trip.distanceKm))} km`, trip.deliveryFee > 0 && formatCOP(trip.deliveryFee)].filter(Boolean).join(" · ");

  // Toda la tarjeta abre el detalle, menos sus botones y enlaces, que hacen lo suyo.
  function toggle(e: MouseEvent) {
    if (!(e.target as HTMLElement).closest("a, button")) setOpen((v) => !v);
  }

  return (
    <motion.article
      layout="position"
      layoutId={`trip-${trip.id}`}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 380, damping: 32 }}
      id={`pedido-${trip.id}`}
      onClick={toggle}
      className={`card-line flex cursor-pointer flex-col gap-2.5 p-3.5 ${urgent || phaseAlert ? "animate-urgent" : ""} ${justAssigned ? "animate-assigned" : ""} ${
        focused ? "ring-2 ring-clapi ring-offset-2 ring-offset-canvas" : ""
      }`}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="rounded-full bg-gold px-2.5 py-0.5 text-sm font-bold tracking-tight text-clapi-deep">{trip.code}</span>
          {errand && (
            <span className="tag tag-line-ink text-[11px]">
              <ShoppingBag size={11} /> Encargo
            </span>
          )}
        </span>
        <Timer trip={trip} />
      </header>

      {/* Recorrido A → B: el conector sale del punto de recogida y llega al de entrega.
          En un encargo, A es lo que hay que comprar (la tienda la acuerda la central) y B, el mismo restaurante. */}
      <div className="flex flex-col">
        <div className="relative pb-3 pl-7">
          <span className="absolute left-0 top-0.5 h-4 w-4 rounded-full border-2 border-clapi bg-surface" />
          <span className="absolute bottom-0 left-[7px] top-5 w-0.5 rounded-full bg-linear-to-b from-clapi/30 to-clapi" />
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-3">{errand ? "Compra o trae" : "Recoge"}</p>
          {errand ? (
            <p className={`whitespace-pre-line text-sm leading-snug text-ink ${open ? "" : "line-clamp-3"}`}>{trip.notes ?? "Ver el chat del restaurante"}</p>
          ) : (
            <p className="text-sm font-semibold leading-snug">{trip.originRestaurantName}</p>
          )}
        </div>
        <div className="relative pl-7">
          <span className="absolute left-0 top-0.5 h-4 w-4 rounded-full bg-clapi" />
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-3">Entrega</p>
          {errand && !elsewhere ? (
            <p className="text-sm leading-snug text-ink">
              <span className="font-semibold">{trip.originRestaurantName}</span>
              {trip.deliveryAddress !== trip.originRestaurantName ? ` · ${trip.deliveryAddress}` : ""}
            </p>
          ) : (
            <p className="text-sm leading-snug text-ink">{trip.deliveryAddress}</p>
          )}
          {/* La central aprobó la dirección escrita: sin punto no hay Waze ni GPS en la entrega. Solo informa. */}
          {!errand && trip.deliveryLocation === null && (
            <p className="tag tag-soft-warn mt-1 text-[11px]">
              <TriangleAlert size={12} /> Sin ubicación en el mapa
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink-3">
          {tag && <span className="tag tag-mute tabular-nums">{tag}</span>}
          {/* La hora en que el restaurante dijo que estaría listo: así se ve sin abrir la tarjeta. */}
          {!errand && trip.readyAt && (
            <span title="Cuándo dijo el restaurante que estaría listo" className="tag tag-soft-brand tabular-nums">
              Listo {timeOfDay(trip.readyAt)}
            </span>
          )}
          {errand ? <ErrandBadge trip={trip} /> : <PhaseBadge trip={trip} alert={phaseAlert} />}
          {!errand && <PromiseBadge trip={trip} />}
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? "Ocultar información adicional" : "Ver información adicional"}
          className="ease-ui flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-3 can-hover:hover:text-clapi"
        >
          <ChevronDown size={16} className={`ease-ui ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      {/* Se abre con CSS y no con `motion`: solo crece este bloque y lo de abajo baja, nada más se reacomoda. */}
      <div
        inert={!open}
        className={`-mt-2.5 grid transition-[grid-template-rows,opacity] duration-200 ease-out ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col items-start gap-2 pt-2.5">
            {trip.status === "cancelled" && (
              <p className="rounded-xl bg-sunken px-3 py-2 text-xs leading-snug text-ink-2">
                <span className="font-semibold">Cancelado</span>
                {trip.cancelReason ? `: ${trip.cancelReason}` : ""}. {trip.cancelFee ? `Se cobró el domicilio (${formatCOP(trip.cancelFee)}).` : "Sin cobro."}
              </p>
            )}
            {trip.deliveryFee > 0 && <FareDetail trip={trip} />}
            <ChargeHistory trip={trip} />
            {/* Las indicaciones que el bot sacó del pedido: referencias del lugar, con cuánto paga, etc. */}
            {trip.notes && !errand && <p className="text-xs leading-snug text-ink">{trip.notes}</p>}
            {trip.courierNote && (
              <p className="flex w-full items-start gap-1.5 rounded-xl bg-gold-soft px-3 py-2 text-xs leading-snug text-ink">
                <Pin size={13} strokeWidth={2.4} className="mt-px shrink-0 text-danger" aria-hidden />
                <span className="min-w-0 break-words whitespace-pre-line">
                  <span className="font-semibold">Nota del domiciliario: </span>
                  {trip.courierNote}
                </span>
              </p>
            )}
            {!trip.notes && !trip.courierNote && !trip.customerPhone && trip.deliveryFee <= 0 && <span className="tag tag-mute font-normal">Sin información adicional</span>}
            {/* El teléfono y las acciones en una fila, todos del mismo alto. El cliente
                final no tiene chat con el bot: su número solo llama. */}
            <div className="flex w-full flex-wrap items-center gap-2">
              {trip.customerPhone && <PhoneLink phone={trip.customerPhone} name="Cliente" pill call line className="h-8! rounded-xl! px-3! text-xs!" />}
              {/* Siempre se puede pasar a otra moto, también con el pedido ya recogido: a quien sigue por WhatsApp, sin botón «Recogí», el GPS le marca solo la recogida. */}
              {trip.status === "en_route" && (
                <button
                  type="button"
                  onClick={() => setAssigning(true)}
                  className="btn-quiet ease-ui h-8 gap-1.5 rounded-xl px-3 text-xs font-semibold"
                >
                  <ArrowRightLeft size={13} /> Pasar a otra moto
                </button>
              )}
              {(trip.status === "delivered" || trip.status === "cancelled") && (
                <button
                  type="button"
                  onClick={() => setAdjusting(true)}
                  className="btn-quiet ease-ui h-8 gap-1.5 rounded-xl px-3 text-xs font-semibold"
                >
                  <Pencil size={13} /> Ajustar valor
                </button>
              )}
              {(trip.status === "pending" || isTripOpen(trip)) && (
                <button
                  type="button"
                  onClick={() => setCancelling(true)}
                  className="btn-quiet-danger ease-ui h-8 gap-1.5 rounded-xl px-3 text-xs font-semibold"
                >
                  <X size={13} /> Cancelar {errand ? "encargo" : "pedido"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Una sola línea: avatar, nombre, chat y llamada; al final, lo que le falta marcar. */}
      <footer className="flex flex-wrap items-center gap-x-2 gap-y-2 border-t border-gray-100 pt-2.5">
        {trip.courierName ? (
          <>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-clapi lg:h-8 lg:w-8 text-[11px] font-bold text-white">
              {initials(trip.courierName)}
            </span>
            <p className="min-w-[4.25rem] flex-1 text-xs font-medium leading-tight">{trip.courierName}</p>
            {/* Del motorizado no se muestra el número: un botón abre su chat y el otro lo llama. */}
            {trip.courierPhone && (
              <div className="flex shrink-0 items-center gap-1.5 text-ink-3">
                <PhoneLink phone={trip.courierPhone} name={trip.courierName} iconOnly line className="h-9! w-9! lg:h-8! lg:w-8!" />
                <PhoneLink phone={trip.courierPhone} name={trip.courierName} call iconOnly line className="h-9! w-9! lg:h-8! lg:w-8!" />
              </div>
            )}
          </>
        ) : (
          <DispatchStatus trip={trip} errand={errand} />
        )}

        {trip.status === "pending" && (
          <button
            type="button"
            onClick={() => setAssigning(true)}
            className="btn-solid ease-ui ml-auto h-8 shrink-0 gap-1.5 rounded-xl px-3 text-xs"
          >
            <Bike size={14} />
            Asignar
          </button>
        )}

        {trip.status === "en_route" && (
          <button
            type="button"
            onClick={() => setConfirmingDeliver(true)}
            className="btn-solid ease-ui ml-auto h-8 shrink-0 gap-1.5 rounded-xl px-3 text-xs"
          >
            <Check size={14} />
            Entregado
          </button>
        )}
      </footer>

      {confirmingDeliver && <DeliverDialog code={trip.code} errand={errand} onChoose={(outcome) => onDeliver(trip.id, outcome)} onClose={() => setConfirmingDeliver(false)} />}

      {cancelling && <CancelTripDialog trip={trip} onClose={() => setCancelling(false)} />}

      {adjusting && <ChargeAdjustDialog trip={trip} onClose={() => setAdjusting(false)} />}

      {assigning && <AssignDialog trip={trip} onAssign={(courierId) => onAssign(trip.id, courierId)} onClose={() => setAssigning(false)} />}
    </motion.article>
  );
});

/**
 * Qué pasa con un pedido sin moto. El engine espera a propósito a que la moto
 * elegida deba salir para llegar cuando la comida esté lista, y «Por asignar»
 * parecía una demora (10/12): se dice a quién y a qué hora se asigna.
 */
/** Qué pasa con un pedido que todavía no tiene moto: título corto y, debajo, el porqué. */
function dispatchInfo(trip: Trip, errand: boolean): { title: string; note: string | null; icon: "search" | "clock" | "hand" } {
  if (errand) return { title: "Asignación manual", note: "Lo asignas tú", icon: "hand" };
  if (trip.dispatchAt && trip.dispatchCourierName && Date.parse(trip.dispatchAt) > Date.now()) {
    const at = new Date(trip.dispatchAt).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/Bogota" });
    return { title: "Asignación programada", note: `Se asigna a ${trip.dispatchCourierName.trim().split(/\s+/)[0]} a las ${at}`, icon: "clock" };
  }
  return { title: "Buscando moto", note: trip.dispatchNote ?? "Revisando las motos libres…", icon: "search" };
}

/** El hueco de la moto en la tarjeta: un aro con el ícono (el que busca late) y, al lado, qué está pasando. */
function DispatchStatus({ trip, errand }: { trip: Trip; errand: boolean }) {
  const { title, note, icon } = dispatchInfo(trip, errand);
  const Icon = icon === "clock" ? Clock : icon === "hand" ? Hand : Radar;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-[1.5px] border-clapi text-clapi lg:h-8 lg:w-8">
        {icon === "search" && <span className="absolute inset-0 animate-ping rounded-full border-[1.5px] border-clapi/40" />}
        <Icon size={16} />
      </span>
      <span className="min-w-0">
        <span className="block text-xs font-semibold leading-tight text-ink">{title}</span>
        {note && <span className="block text-xs leading-snug text-ink-3">{note}</span>}
      </span>
    </div>
  );
}
