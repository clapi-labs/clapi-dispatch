"use client";

import type { AppHome, AppStep, AppTrip } from "@dispatch/shared/db";
import { clock, pesos } from "@dispatch/shared/domain/courier-app";
import { checkReorder } from "@dispatch/shared/domain/route-edit";
import { Bike, CheckCircle2, CreditCard, Flag, GripVertical, Lock, MapPin, RotateCcw, Store, Undo2, X } from "lucide-react";
import { Reorder, useDragControls } from "motion/react";
import { memo, useCallback, useEffect, useRef, useState } from "react";

import { playStepDone } from "@/lib/sound";
import { useNow } from "@/lib/use-now";

import { CourierHeader } from "./CourierHeader";
import { useCourierApp } from "./CourierProvider";
import { CodeChip, ContactPhoneRow } from "./OrdersScreen";
import { ConfirmSheet } from "./ui";

type Stop = { tipo: "R" | "C" | "B"; pedido: number };
const stopOf = (key: string): Stop => {
  const [tipo, pedido] = key.split(":");
  return { tipo: tipo as Stop["tipo"], pedido: Number(pedido) };
};
const valid = (keys: string[]) => checkReorder(keys.map(stopOf), keys.map(stopOf)).ok;

/** Cuánto hay que mantener presionada la agarradera antes de arrastrar: un toque de paso no mueve nada. */
const HOLD_MS = 220;
/** El ancho de la columna de la carretera. */
const ROAD_W = 44;

/** El alto de cada parada y el espacio entre ellas: más chicas con más paradas, para que hasta
 *  5 pedidos (10 paradas) quepan en la pantalla sin desplazarse. */
type Size = "normal" | "compact" | "tight";
const SIZE: Record<Size, { h: number; gap: number }> = { normal: { h: 70, gap: 8 }, compact: { h: 58, gap: 8 }, tight: { h: 48, gap: 6 } };
const sizeFor = (stops: number): Size => (stops > 8 ? "tight" : stops > 6 ? "compact" : "normal");

/**
 * «Ruta»: las paradas sobre una carretera, numeradas en el orden en que las va a hacer
 * (docs/APP-MOTORIZADOS.md, «La ruta sugerida»). El sistema sugiere el orden y el
 * domiciliario lo cambia arrastrando una parada: mantiene presionada la agarradera, la
 * mueve y al soltarla queda guardada, sin botón. Una entrega no pasa por encima de su
 * recogida. Tocar una parada abre su detalle (teléfono del restaurante, a dónde va, cobro,
 * cancelar si aún no la recogió).
 */
export function RouteScreen() {
  const { home, refresh } = useCourierApp();
  if (!home) {
    return (
      <div className="flex flex-1 flex-col">
        <CourierHeader />
        <div className="flex flex-1 flex-col gap-2 p-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-2xl bg-surface ring-1 ring-line" />
          ))}
        </div>
      </div>
    );
  }
  return <RouteView home={home} refresh={refresh} />;
}

function RouteView({ home, refresh }: { home: AppHome; refresh: () => Promise<void> }) {
  // Mientras arrastra o guarda, el orden que está probando; si no, el de la ruta.
  const [pending, setPending] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "warn" | "danger"; id: number } | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const now = useNow(30_000);
  const lastWarn = useRef(0);

  const fixed = home.steps.filter((s) => !s.movable);
  const saved = home.steps.filter((s) => s.movable).map((s) => s.key);
  const order = pending ?? saved;
  const byKey = new Map(home.steps.map((s) => [s.key, s]));
  const total = fixed.length + order.length;
  const size = sizeFor(total);
  const gap = SIZE[size].gap;
  const canDrag = order.length >= 2 && !saving;

  const say = useCallback((text: string, tone: "ok" | "warn" | "danger") => {
    const id = Date.now();
    setNotice({ text, tone, id });
    setTimeout(() => setNotice((n) => (n?.id === id ? null : n)), 2600);
  }, []);

  const reorder = (next: string[]) => {
    if (valid(next)) return setPending(next);
    // La entrega no pasa por encima de su recogida: la tarjeta se queda ahí y se le dice por qué, una vez.
    if (Date.now() - lastWarn.current > 2500) {
      lastWarn.current = Date.now();
      navigator.vibrate?.(30);
      say("Primero recoges y después entregas ese pedido", "warn");
    }
  };

  const post = useCallback(
    async (body: unknown, done: string) => {
      setSaving(true);
      const res = await fetch("/api/m/ruta/orden", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      await refresh();
      setPending(null);
      setSaving(false);
      if (!res?.ok || !data?.ok) return say(data?.error ?? "No pudimos guardar el orden. Intenta de nuevo.", "danger");
      playStepDone("soft");
      say(done, "ok");
    },
    [refresh, say],
  );

  // Lo último que se probó y lo guardado, en un ref: `drop` no cambia entre dibujos y las tarjetas no se redibujan por eso.
  const latest = useRef({ pending, saved });
  useEffect(() => {
    latest.current = { pending, saved };
  });
  const drop = useCallback(() => {
    const { pending, saved } = latest.current;
    if (!pending || pending.every((k, i) => k === saved[i])) return setPending(null);
    void post({ stops: pending.map(stopOf) }, "Ruta actualizada: los tiempos van con tu orden");
  }, [post]);

  const open = openKey ? byKey.get(openKey) : null;
  const openTrip = open?.tripId ? (home.trips.find((t) => t.id === open.tripId) ?? null) : null;

  return (
    <div className="flex flex-1 flex-col">
      <CourierHeader />

      <div className="flex items-start justify-between gap-2 px-4 pt-3 pb-1">
        <div>
          <h1 className="text-lg font-extrabold tracking-[-0.02em] text-ink">Tu ruta</h1>
          <p className="text-[11px] font-semibold text-ink-3">
            {order.length >= 2 ? "Mantén presionado ⠿ y arrastra para cambiar el orden" : "El orden en que haces tus paradas"}
          </p>
        </div>
        {total > 0 && (
          <span className={`mt-0.5 shrink-0 rounded-full px-2.5 py-1 text-[11px] font-extrabold ${home.route.edited ? "bg-gold-soft text-gold-ink" : "bg-clapi-soft text-clapi"}`}>
            {home.route.edited ? "Tu orden" : "Sugerida"}
          </span>
        )}
      </div>

      {total === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-clapi-soft text-clapi">
            <Bike size={28} aria-hidden />
          </span>
          <p className="mt-3 text-base font-extrabold text-ink">Sin paradas por ahora</p>
          <p className="mt-1 max-w-[240px] text-xs text-ink-2">Cuando tengas pedidos, aquí ves tu ruta y la puedes ordenar.</p>
        </div>
      ) : (
        <div className="relative flex-1 px-3 pb-3">
          <Endpoint kind="start" label={home.gps.updatedAt ? "Tú, ahora" : "Tú (sin GPS)"} />
          <div className="relative">
            <Road count={total} size={size} />
            <ol className="relative flex flex-col" style={{ gap }}>
              {fixed.map((s, i) => (
                <StopCard key={s.key} step={s} n={i + 1} trip={tripOf(home.trips, s)} size={size} now={now} locked onOpen={setOpenKey} />
              ))}
            </ol>
            <Reorder.Group as="ol" axis="y" values={order} onReorder={reorder} className="relative flex flex-col" style={{ gap, marginTop: fixed.length ? gap : 0 }}>
              {order.map((key, i) => {
                const s = byKey.get(key);
                if (!s) return null;
                return <DraggableStop key={key} value={key} disabled={!canDrag} onDrop={drop} step={s} n={fixed.length + i + 1} trip={tripOf(home.trips, s)} size={size} now={now} onOpen={setOpenKey} />;
              })}
            </Reorder.Group>
          </div>
          <Endpoint kind="end" label={home.route.endsAt ? `Terminas a las ${clock(home.route.endsAt)}` : "Fin de la ruta"} />

          {home.route.edited && home.route.suggested && !pending && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void post({ suggested: true }, "Volviste a la ruta sugerida")}
              className="ease-ui mx-auto mt-3 flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-clapi active:bg-clapi-soft disabled:opacity-50"
            >
              <RotateCcw size={14} aria-hidden />
              Volver a la ruta sugerida
            </button>
          )}
        </div>
      )}

      {open && <StopSheet step={open} trip={openTrip} onClose={() => setOpenKey(null)} onDone={(text) => say(text, "ok")} />}

      {notice && (
        <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4" role="status" aria-live="polite">
          <div
            key={notice.id}
            className={`animate-toast-in flex max-w-sm items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold shadow-xl ${
              notice.tone === "ok" ? "bg-clapi-deep text-white" : notice.tone === "warn" ? "bg-warn text-white" : "bg-danger text-white"
            }`}
          >
            <CheckCircle2 size={16} className="shrink-0" aria-hidden />
            {notice.text}
          </div>
        </div>
      )}
    </div>
  );
}

const tripOf = (trips: AppTrip[], s: AppStep) => (s.tripId ? (trips.find((t) => t.id === s.tripId) ?? null) : null);

/**
 * Una parada que se arrastra solo desde su agarradera y solo tras mantenerla presionada un
 * momento: así la pantalla se desplaza normal y un toque de paso no cambia el orden.
 */
const DraggableStop = memo(function DraggableStop({
  value,
  disabled,
  onDrop,
  ...card
}: { value: string; disabled: boolean; onDrop: () => void } & Omit<StopCardProps, "handle" | "locked">) {
  const controls = useDragControls();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [lifted, setLifted] = useState(false);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  return (
    <Reorder.Item
      as="li"
      value={value}
      dragListener={false}
      dragControls={controls}
      onDragEnd={() => {
        setLifted(false);
        onDrop();
      }}
      whileDrag={{ scale: 1.03, zIndex: 20, boxShadow: "0 12px 28px rgb(13 11 20 / 0.22)" }}
      // Solo se anima lo que se mueve (transform); nada de recalcular el diseño de toda la lista.
      layout="position"
      transition={{ type: "spring", stiffness: 700, damping: 45 }}
      className="relative rounded-2xl will-change-transform"
    >
      <StopCard
        {...card}
        lifted={lifted}
        handle={
          disabled ? null : (
            <span
              role="button"
              tabIndex={-1}
              aria-label="Mantén presionado y arrastra para mover esta parada"
              onPointerDown={(e) => {
                const event = e.nativeEvent;
                cancel();
                timer.current = setTimeout(() => {
                  timer.current = null;
                  setLifted(true);
                  navigator.vibrate?.(15);
                  controls.start(event);
                }, HOLD_MS);
              }}
              onPointerUp={cancel}
              onPointerCancel={cancel}
              onContextMenu={(e) => e.preventDefault()}
              className={`flex w-10 shrink-0 cursor-grab touch-none select-none items-center justify-center self-stretch rounded-xl text-ink-3 active:bg-clapi-soft active:text-clapi ${lifted ? "text-clapi" : ""}`}
            >
              <GripVertical size={20} aria-hidden />
            </span>
          )
        }
      />
    </Reorder.Item>
  );
});

const KIND = {
  R: { label: "Recoger", node: "bg-clapi text-white", text: "text-clapi", Icon: Store },
  C: { label: "Entregar", node: "bg-gold text-clapi-deep", text: "text-gold-ink", Icon: MapPin },
  W: { label: "Esperar", node: "bg-danger text-white", text: "text-danger", Icon: MapPin },
  V: { label: "Devolver", node: "bg-danger text-white", text: "text-danger", Icon: Undo2 },
  B: { label: "Devolver", node: "bg-warn text-white", text: "text-warn", Icon: Undo2 },
} as const;

/** Lo que falta para que la comida esté lista. */
function readyText(readyAt: string | null, now: number): string | null {
  if (!readyAt) return null;
  const at = new Date(readyAt).getTime();
  return at <= now ? "Lista ya" : `Lista en ${Math.max(1, Math.round((at - now) / 60_000))} min`;
}

type StopCardProps = {
  step: AppStep;
  n: number;
  trip: AppTrip | null;
  size: Size;
  now: number;
  locked?: boolean;
  lifted?: boolean;
  handle?: React.ReactNode;
  onOpen: (key: string) => void;
};

/** Se redibuja solo si cambia lo suyo: la app pregunta cada 4 s y al arrastrar se mueven todas. */
const StopCard = memo(function StopCard({ step, n, trip, size, now, locked = false, handle = null, onOpen }: StopCardProps) {
  const k = KIND[step.kind];
  const place = step.kind === "R" ? (trip?.pickup.restaurant ?? step.text) : step.kind === "C" ? (trip?.delivery.place ?? trip?.delivery.zone ?? step.text) : step.text;
  const eta = step.eta;
  const late = eta?.lateMin != null && eta.lateMin > 0;
  const ready = step.kind === "R" ? readyText(step.readyAt, now) : null;
  const compact = size !== "normal";
  const tight = size === "tight";

  return (
    <div className="flex items-stretch" style={{ height: SIZE[size].h }}>
      {/* El nodo sobre la carretera, con el número de la parada. */}
      <div className="flex shrink-0 items-center justify-center" style={{ width: ROAD_W }}>
        <span className={`relative z-10 flex items-center justify-center rounded-full text-[12px] font-extrabold shadow-[0_2px_6px_rgb(13_11_20/0.25)] ring-[3px] ring-surface ${k.node} ${tight ? "h-6 w-6 text-[11px]" : compact ? "h-7 w-7" : "h-8 w-8"}`}>
          {n}
        </span>
      </div>
      <div className="ml-1 flex min-w-0 flex-1 items-stretch rounded-2xl bg-surface shadow-[0_1px_3px_rgb(13_11_20/0.06),0_0_0_1px_var(--color-line)]">
        <button type="button" onClick={() => onOpen(step.key)} className={`flex min-w-0 flex-1 flex-col justify-center text-left active:bg-sunken/60 ${tight ? "gap-0 px-2.5 py-0.5" : "gap-0.5 px-3 py-1.5"}`}>
          <div className="flex items-center gap-1.5">
            {trip && <span className="rounded-md bg-gold px-1.5 text-[11px] font-extrabold leading-5 text-clapi-deep">{trip.code}</span>}
            <span className={`text-[11px] font-extrabold uppercase tracking-wide ${k.text}`}>{k.label}</span>
            {locked && <Lock size={12} className="text-ink-3" aria-label="Va primero" />}
            <span className="ml-auto pl-1 text-[13px] font-extrabold tabular-nums text-ink">{eta ? clock(eta.arriveAt) : "—"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className={`min-w-0 flex-1 truncate font-bold text-ink-2 ${compact ? "text-[12px]" : "text-[13px]"}`}>{place}</span>
            {late ? (
              <span className="shrink-0 rounded-full bg-danger-soft px-1.5 py-0.5 text-[10px] font-extrabold text-danger">{eta!.lateMin} min tarde</span>
            ) : ready ? (
              <span className="shrink-0 rounded-full bg-sunken px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-ink-2">{ready}</span>
            ) : null}
          </div>
        </button>
        {handle}
      </div>
    </div>
  );
});

/**
 * La carretera: una franja con curvas suaves entre parada y parada, con su línea del centro.
 * Va detrás de los nodos, que caen justo en ella. Las tarjetas tienen una altura fija para
 * que cada nodo quede en su punto.
 */
const Road = memo(function Road({ count, size }: { count: number; size: Size }) {
  const { h, gap } = SIZE[size];
  const step = h + gap;
  const height = count * step;
  const cx = ROAD_W / 2;
  const ys = Array.from({ length: count }, (_, i) => i * step + h / 2);
  let d = `M ${cx} -14 L ${cx} ${ys[0] ?? 0}`;
  ys.slice(1).forEach((y, i) => {
    const prev = ys[i];
    const bend = i % 2 === 0 ? 12 : -12;
    d += ` C ${cx + bend} ${prev + step / 3}, ${cx + bend} ${y - step / 3}, ${cx} ${y}`;
  });
  d += ` L ${cx} ${height + 14}`;
  return (
    <svg className="pointer-events-none absolute top-0 left-0" width={ROAD_W} height={height} viewBox={`0 0 ${ROAD_W} ${height}`} overflow="visible" aria-hidden>
      <path d={d} fill="none" stroke="rgb(13 11 20 / 0.10)" strokeWidth={20} strokeLinecap="round" transform="translate(1.5 2)" />
      <path d={d} fill="none" stroke="#3b3550" strokeWidth={18} strokeLinecap="round" />
      <path d={d} fill="none" stroke="#5b5474" strokeWidth={14} strokeLinecap="round" />
      <path d={d} fill="none" stroke="#f5c542" strokeWidth={1.6} strokeDasharray="5 6" strokeLinecap="round" />
    </svg>
  );
});

function Endpoint({ kind, label }: { kind: "start" | "end"; label: string }) {
  const Icon = kind === "start" ? Bike : Flag;
  return (
    <div className={`relative z-10 flex items-center ${kind === "start" ? "mb-2" : "mt-2"}`}>
      <div className="flex shrink-0 items-center justify-center" style={{ width: ROAD_W }}>
        <span className={`flex h-8 w-8 items-center justify-center rounded-xl shadow-[0_2px_6px_rgb(13_11_20/0.25)] ${kind === "start" ? "bg-clapi-deep text-gold" : "bg-ok text-white"}`}>
          <Icon size={16} aria-hidden />
        </span>
      </div>
      <span className="ml-1 text-xs font-extrabold text-ink-2">{label}</span>
    </div>
  );
}

/** El detalle de una parada: a dónde va, el teléfono del restaurante, el cobro y, si aún no la recogió, cancelarla. */
function StopSheet({ step, trip, onClose, onDone }: { step: AppStep; trip: AppTrip | null; onClose: () => void; onDone: (text: string) => void }) {
  const { busy, run } = useCourierApp();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decline = trip?.actions.find((a) => a.id === "decline") ?? null;
  const unpicked = !!trip && trip.delivery.address === null && trip.kind === "delivery";

  async function cancel() {
    if (!trip) return;
    setAsking(false);
    setError(null);
    const failed = await run({ action: "decline", tripId: trip.id });
    if (failed) return setError(failed);
    onClose();
    onDone(`Pedido ${trip.code} cancelado: se le pasa a otra moto`);
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/40" onClick={onClose}>
      <section className="animate-step-in flex max-h-[85dvh] flex-col gap-2.5 overflow-y-auto rounded-t-3xl bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal aria-label="Detalle de la parada">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] font-bold text-clapi">{KIND[step.kind].label}</p>
            <h2 className="truncate text-lg font-extrabold tracking-[-0.02em] text-ink">{trip?.pickup.restaurant ?? step.text}</h2>
          </div>
          <div className="flex items-center gap-1.5">
            {trip && <CodeChip code={trip.code} />}
            <button type="button" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-xl text-ink-2 active:bg-sunken" aria-label="Cerrar">
              <X size={18} aria-hidden />
            </button>
          </div>
        </div>

        {trip && (
          <div className="flex flex-col gap-1.5 rounded-xl bg-canvas p-2.5 ring-1 ring-line">
            {(unpicked || step.kind === "R") && trip.pickup.address && (
              <div className="flex items-start gap-2">
                <Store size={15} className="mt-0.5 shrink-0 text-clapi" aria-hidden />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-ink-3">Recoger en</p>
                  <p className="text-sm font-semibold text-ink">{trip.pickup.address}</p>
                  {trip.pickup.detail && <p className="text-xs text-ink-3">{trip.pickup.detail}</p>}
                </div>
              </div>
            )}
            {(trip.delivery.address ?? trip.delivery.place) && (
              <div className="flex items-start gap-2">
                <MapPin size={15} className="mt-0.5 shrink-0 text-clapi" aria-hidden />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-ink-3">Entrega en</p>
                  <p className="text-sm font-semibold text-ink">{trip.delivery.address ?? trip.delivery.place}</p>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-2">
          {step.eta && (
            <span>
              Llegas: <strong className="font-extrabold tabular-nums text-ink">{clock(step.eta.arriveAt)}</strong>
            </span>
          )}
          {step.readyAt && (
            <span>
              Lista: <strong className="font-bold tabular-nums text-ink">{clock(step.readyAt)}</strong>
            </span>
          )}
          {step.promisedAt && (
            <span>
              Prometido: <strong className="font-bold tabular-nums text-ink">{clock(step.promisedAt)}</strong>
            </span>
          )}
          {trip && (
            <span>
              Domicilio: <strong className="font-extrabold tabular-nums text-clapi">{pesos(trip.money.fee)}</strong>
            </span>
          )}
          {trip?.money.collect != null && (
            <span>
              Cobro: <strong className="font-extrabold tabular-nums text-ink">{pesos(trip.money.collect)}</strong>
            </span>
          )}
        </div>

        {unpicked && trip?.money.needsDatafono && (
          <div className="flex items-center gap-1.5 rounded-xl bg-gold-soft px-2.5 py-1.5 text-xs font-extrabold text-gold-ink ring-1 ring-gold/50">
            <CreditCard size={14} className="shrink-0" aria-hidden />
            Hay que pedir el datáfono en el restaurante.
          </div>
        )}

        {trip && unpicked && trip.pickup.phone && <ContactPhoneRow label="Restaurante" phone={trip.pickup.phone} name={null} />}
        {trip && !unpicked && trip.delivery.customerPhone && <ContactPhoneRow label="Cliente" phone={trip.delivery.customerPhone} name={trip.delivery.customerName} />}

        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs font-bold text-danger">
            {error}
          </p>
        )}

        {decline && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setAsking(true)}
            className="ease-ui mx-auto h-9 rounded-xl px-4 text-xs font-semibold text-ink-3 hover:bg-danger-soft hover:text-danger active:opacity-75 disabled:opacity-50"
          >
            {decline.label}
          </button>
        )}
      </section>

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
    </div>
  );
}
