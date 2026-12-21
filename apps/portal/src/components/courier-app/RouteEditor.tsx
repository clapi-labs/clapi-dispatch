"use client";

import type { AppStep, AppTrip } from "@dispatch/shared/db";
import { clock } from "@dispatch/shared/domain/courier-app";
import { checkReorder } from "@dispatch/shared/domain/route-edit";
import { ArrowDown, ArrowUp, Lock, MapPin, RotateCcw, Store, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useNow } from "@/lib/use-now";

import { useCourierApp } from "./CourierProvider";

type Stop = { tipo: "R" | "C" | "B"; pedido: number };
type Eta = { arriveAt: string; waitMin: number; lateMin: number | null } | null;

const keyOf = (s: { tipo: string; pedido: number }) => `${s.tipo}:${s.pedido}`;
const stopOf = (step: AppStep): Stop => ({ tipo: step.kind as Stop["tipo"], pedido: Number(step.key.split(":")[1]) });

/** Lo que falta para que la comida esté lista: «lista ya», «lista 7:45 (en 12 min)». */
function readyLabel(readyAt: string | null, now: number): string | null {
  if (!readyAt) return null;
  const at = new Date(readyAt).getTime();
  if (at <= now) return "Lista ya";
  return `Lista ${clock(readyAt)} (en ${Math.max(1, Math.round((at - now) / 60_000))} min)`;
}

/**
 * «Mi ruta»: el sistema sugiere el orden y el domiciliario lo cambia con las flechas
 * (docs/APP-MOTORIZADOS.md, «La ruta sugerida»). Mientras lo mueve, cada parada dice a
 * qué hora llegaría, cuándo está lista la comida y si se pasa de lo prometido al
 * restaurante. No deja entregar antes de recoger. Al guardar, ese es el orden de todos.
 */
export function RouteEditor({ steps, trips, onClose, onSaved }: { steps: AppStep[]; trips: AppTrip[]; onClose: () => void; onSaved: (text: string) => void }) {
  const { home, refresh } = useCourierApp();
  const fixed = steps.filter((s) => !s.movable);
  const initial = useMemo(() => steps.filter((s) => s.movable), [steps]);
  const [order, setOrder] = useState<AppStep[]>(initial);
  // Las horas del orden que está probando; sin cambios, las del orden guardado.
  const [estimate, setEstimate] = useState<{ etas: Record<string, Eta>; endsAt: string | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = order.some((s, i) => s.key !== initial[i]?.key);
  const now = useNow(30_000);
  const request = useRef(0);

  // Con cada cambio, las horas de nuevo (por calle, en el servidor). Se ignora una respuesta vieja.
  useEffect(() => {
    if (!changed) return;
    const id = ++request.current;
    const timer = setTimeout(async () => {
      const res = await fetch("/api/m/ruta/estimar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stops: order.map(stopOf) }) }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { etas?: Record<string, Eta>; endsAt?: string | null } | null;
      if (id !== request.current || !data?.etas) return;
      setEstimate({ etas: data.etas, endsAt: data.endsAt ?? null });
    }, 250);
    return () => clearTimeout(timer);
  }, [order, changed]);
  const etas: Record<string, Eta> = changed ? (estimate?.etas ?? {}) : Object.fromEntries(initial.map((s) => [s.key, s.eta]));
  const endsAt = changed ? (estimate?.endsAt ?? null) : (home?.route.endsAt ?? null);

  const canPlace = (next: AppStep[]) => checkReorder(next.map(stopOf), next.map(stopOf)).ok;
  const move = (i: number, by: -1 | 1) => {
    const next = [...order];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    if (canPlace(next)) setOrder(next);
  };
  const movable = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= order.length) return false;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    return canPlace(next);
  };

  async function post(body: unknown, done: string) {
    setSaving(true);
    setError(null);
    const res = await fetch("/api/m/ruta/orden", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    setSaving(false);
    if (!res?.ok || !data?.ok) {
      setError(data?.error ?? "No pudimos guardar el orden. Intenta de nuevo.");
      await refresh();
      return;
    }
    await refresh();
    onSaved(done);
  }

  const code = (s: AppStep) => (s.tripId ? (trips.find((t) => t.id === s.tripId)?.code ?? null) : null);
  const trip = (s: AppStep) => (s.tripId ? (trips.find((t) => t.id === s.tripId) ?? null) : null);

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas" role="dialog" aria-modal aria-label="Mi ruta">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
        <div>
          <h1 className="text-lg font-extrabold tracking-[-0.02em] text-ink">Mi ruta</h1>
          <p className="text-xs font-semibold text-ink-3">
            {changed ? "Cambiaste el orden: revisa las horas y guarda" : home?.route.edited ? "Estás siguiendo tu orden" : "Orden sugerido por el sistema"}
          </p>
        </div>
        <button type="button" onClick={onClose} className="ease-ui flex h-10 w-10 items-center justify-center rounded-xl text-ink-2 active:bg-sunken" aria-label="Cerrar">
          <X size={20} aria-hidden />
        </button>
      </header>

      <ol className="flex flex-1 flex-col gap-2 overflow-y-auto p-3">
        {fixed.map((s) => (
          <li key={s.key} className="flex items-center gap-2.5 rounded-2xl bg-sunken px-3 py-2.5 text-sm font-bold text-ink-2">
            <Lock size={15} className="shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{s.text}</span>
            <span className="text-[11px] font-semibold text-ink-3">Va primero</span>
          </li>
        ))}
        {order.map((s, i) => {
          const eta = etas[s.key] ?? null;
          const t = trip(s);
          const Icon = s.kind === "R" ? Store : s.kind === "B" ? Undo2 : MapPin;
          const title = s.kind === "R" ? `Recoger en ${t?.pickup.restaurant ?? ""}` : s.kind === "B" ? s.text : `Entregar ${t?.delivery.place ?? t?.delivery.zone ?? ""}`;
          const ready = s.kind === "R" ? readyLabel(s.readyAt, now) : null;
          const late = eta?.lateMin != null && eta.lateMin > 0;
          return (
            <li key={s.key} className="flex items-stretch gap-2 rounded-2xl bg-surface p-2.5 shadow-[0_1px_3px_rgb(13_11_20/0.05),0_0_0_1px_var(--color-line)]">
              <span className="flex w-7 shrink-0 flex-col items-center justify-center gap-1">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-clapi text-[11px] font-extrabold text-white">{i + 1 + fixed.length}</span>
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <Icon size={14} className="shrink-0 text-clapi" aria-hidden />
                  {code(s) && <span className="rounded-md bg-gold px-1.5 text-[11px] font-extrabold text-clapi-deep">{code(s)}</span>}
                  <span className="text-[11px] font-bold uppercase tracking-wide text-ink-3">{s.kind === "R" ? "Recoger" : s.kind === "B" ? "Devolver" : "Entregar"}</span>
                </div>
                <p className="mt-0.5 truncate text-sm font-extrabold text-ink">{title}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                  {eta ? (
                    <span className={`rounded-full px-2 py-0.5 tabular-nums ${late ? "bg-danger-soft text-danger" : "bg-ok-soft text-ok"}`}>
                      Llegas {clock(eta.arriveAt)}
                      {late ? ` · ${eta.lateMin} min tarde` : ""}
                    </span>
                  ) : (
                    <span className="rounded-full bg-sunken px-2 py-0.5 text-ink-3">Sin hora (falta GPS o el punto)</span>
                  )}
                  {ready && <span className="rounded-full bg-sunken px-2 py-0.5 text-ink-2 tabular-nums">{ready}</span>}
                  {eta && eta.waitMin >= 2 && <span className="rounded-full bg-warn-soft px-2 py-0.5 text-warn">Esperas {eta.waitMin} min</span>}
                </div>
              </div>
              <div className="flex shrink-0 flex-col gap-1">
                <button
                  type="button"
                  disabled={!movable(i, -1) || saving}
                  onClick={() => move(i, -1)}
                  className="ease-ui flex h-9 w-11 items-center justify-center rounded-xl bg-clapi-soft text-clapi active:scale-95 disabled:opacity-30"
                  aria-label={`Subir ${title}`}
                >
                  <ArrowUp size={18} aria-hidden />
                </button>
                <button
                  type="button"
                  disabled={!movable(i, 1) || saving}
                  onClick={() => move(i, 1)}
                  className="ease-ui flex h-9 w-11 items-center justify-center rounded-xl bg-clapi-soft text-clapi active:scale-95 disabled:opacity-30"
                  aria-label={`Bajar ${title}`}
                >
                  <ArrowDown size={18} aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      </ol>

      <footer className="flex shrink-0 flex-col gap-2 border-t border-line bg-surface p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {endsAt && (
          <p className="text-center text-xs font-semibold text-ink-2">
            Terminas la ruta a las <strong className="tabular-nums text-ink">{clock(endsAt)}</strong>
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs font-bold text-danger">
            {error}
          </p>
        )}
        <button
          type="button"
          disabled={!changed || saving}
          onClick={() => void post({ stops: order.map(stopOf) }, "Guardamos tu orden: los tiempos van con él")}
          className="ease-ui h-12 w-full rounded-xl bg-clapi text-sm font-extrabold text-white active:scale-[0.98] disabled:opacity-40"
        >
          {saving ? "Guardando…" : "Guardar este orden"}
        </button>
        {changed ? (
          <button type="button" disabled={saving} onClick={() => setOrder(initial)} className="ease-ui h-9 text-xs font-bold text-ink-2">
            Deshacer cambios
          </button>
        ) : (
          home?.route.edited &&
          home.route.suggested && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void post({ suggested: true }, "Volviste a la ruta sugerida")}
              className="ease-ui flex h-9 items-center justify-center gap-1.5 text-xs font-bold text-clapi"
            >
              <RotateCcw size={14} aria-hidden />
              Volver a la ruta sugerida
            </button>
          )
        )}
      </footer>
    </div>
  );
}
