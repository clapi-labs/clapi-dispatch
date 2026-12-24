"use client";

import { DEMAND_LABEL, DEMAND_LEVELS, type DemandConfig, type DemandLevel, type DemandMetrics, type DemandSignal } from "@dispatch/shared/domain/demand";
import { Ban, ChevronDown, Gauge, TrendingDown, TrendingUp } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { durationLabel, timeOfDay } from "@/lib/format";
import { useLive } from "@/lib/live";
import { useNow } from "@/lib/use-now";

/** Lo que devuelve GET /api/demanda. */
export type DemandData = {
  level: DemandLevel;
  since: string | null;
  measuredAt: string | null;
  pending: { to: DemandLevel; minutesLeft: number } | null;
  now: { metrics: DemandMetrics; signal: DemandSignal; summary: string };
  config: DemandConfig;
  changes:
    | { id: number; level: DemandLevel; previous: DemandLevel; at: string; metrics: DemandMetrics; config: DemandConfig; summary: string }[]
    | null;
  /** Hoy, los pedidos que no se recibieron porque ninguna moto llegaba en 40 min (#160). */
  rejected: { id: number; at: string; arrivalMin: number; retryMin: number; conversationId: number | null; restaurantName: string | null }[];
};

/** Más viejo que esto, la última medición no es de ahora: el worker no está corriendo. */
export const STALE_MS = 60_000;

export const LEVEL: Record<DemandLevel, { label: string; mode: string; dot: string; tone: string }> = {
  baja: { label: DEMAND_LABEL.baja, mode: "valle", dot: "bg-ok", tone: "text-ink" },
  normal: { label: DEMAND_LABEL.normal, mode: "normal", dot: "bg-ink-3", tone: "text-ink" },
  alta: { label: DEMAND_LABEL.alta, mode: "pico", dot: "bg-warn", tone: "text-ink" },
  muy_alta: { label: DEMAND_LABEL.muy_alta, mode: "pico", dot: "bg-danger", tone: "text-ink" },
};

const rises = (from: DemandLevel, to: DemandLevel) => DEMAND_LEVELS.indexOf(to) > DEMAND_LEVELS.indexOf(from);

/** La demanda en vivo, con o sin el registro de cambios. Se pone al día con
 *  los viajes, las asignaciones y cada cambio de nivel, y cada 15 s por las
 *  motos que se conectan o se desconectan. */
export function useDemand(withLog = false) {
  const [data, setData] = useState<DemandData | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    const res = await fetch(`/api/demanda${withLog ? "?registro=1" : ""}`, { cache: "no-store" }).catch(() => null);
    if (!res?.ok) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setData(await res.json());
  }, [withLog]);
  useLive(refresh, ["trips", "assignments", "demand_state", "demand_changes"]);
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 15_000);
    return () => clearInterval(id);
  }, [refresh]);
  return { data, failed, refresh };
}

/** «Sube a alta en 1 min si sigue así», «Baja a normal en 2 min si sigue así». */
export function pendingLabel(pending: DemandData["pending"], level: DemandLevel) {
  if (!pending) return null;
  const to = DEMAND_LABEL[pending.to].replace("Demanda ", "");
  const verb = rises(level, pending.to) ? `Sube a ${to}` : `Baja a ${to}`;
  return pending.minutesLeft <= 0 ? `${verb} ya` : `${verb} en ${pending.minutesLeft} min si sigue así`;
}

/** «2 pedidos no recibidos hoy (el último 20:40, Pizza Nona)». */
export function rejectedLabel(rejected: DemandData["rejected"]) {
  if (!rejected?.length) return null;
  const [last] = rejected;
  const who = last.restaurantName ? `, ${last.restaurantName}` : "";
  return `${rejected.length} ${rejected.length === 1 ? "pedido no recibido" : "pedidos no recibidos"} hoy por demanda (el último ${timeOfDay(last.at)}${who})`;
}

/**
 * Arriba del tablero de viajes: si la demanda está alta o baja. Cabe en una
 * línea también en el celular, junto al botón del mapa: ahí se ve solo el
 * nivel y, si los hay, un aviso de pedidos no recibidos o de que no se está
 * midiendo. Al tocarla se abre el porqué («5 pedidos esperando, 1 moto libre»),
 * desde cuándo, si va a cambiar y los pedidos que hoy no se recibieron porque
 * ninguna moto llegaba en 40 min. En el computador el porqué se ve sin tocar.
 */
export function DemandBar({ className = "" }: { className?: string }) {
  const { data } = useDemand();
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  if (!data) return <div className={`card-line h-10 ${className}`} />;

  const level = LEVEL[data.level];
  const stale = !data.measuredAt || now - Date.parse(data.measuredAt) > STALE_MS;
  const pending = pendingLabel(data.pending, data.level);
  const rejected = rejectedLabel(data.rejected);
  const since = data.since ? `hace ${durationLabel((now - Date.parse(data.since)) / 1000)}` : null;
  return (
    <div role="status" className={`card-line min-w-0 text-sm ${className}`} aria-label={`${level.label}: ${data.now.summary}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-full min-w-0 items-center gap-1.5 px-2.5 text-left sm:gap-3 sm:px-4"
      >
        {/* El nivel y, pegada, la flecha de hacia dónde va (sube, baja o se queda).  */}
        <span className="flex min-w-0 flex-1 items-center justify-center sm:flex-none sm:justify-start">
          <span className={`flex min-w-0 items-center gap-1.5 text-[13px] font-semibold ${level.tone}`}>
            <Gauge size={14} className="shrink-0" />
            <span className="truncate">{level.label}</span>
            {data.pending && (
              <span title={pending ?? undefined} className="shrink-0">
                {rises(data.level, data.pending.to) ? <TrendingUp size={14} strokeWidth={2.5} /> : <TrendingDown size={14} strokeWidth={2.5} />}
              </span>
            )}
          </span>
        </span>
        {/* El porqué, en una línea: en el celular no cabe y queda a un toque. */}
        <span className="hidden min-w-0 flex-1 truncate text-ink-2 sm:block">
          {data.now.summary}
          {since && <span className="text-ink-3"> · {since}</span>}
          {pending && <span className="font-medium text-ink"> · {pending}</span>}
        </span>
        {rejected && (
          <span title={rejected} className="flex shrink-0 items-center gap-1 text-xs font-bold text-danger">
            <Ban size={13} strokeWidth={2.5} />
            <span className="tabular-nums">{data.rejected.length}</span>
          </span>
        )}
        {stale && <span title="Sin medir: revisa el worker" className="h-2 w-2 shrink-0 rounded-full bg-danger" />}
        <ChevronDown size={16} className={`ease-ui shrink-0 text-ink-3 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul className="flex flex-col gap-1 border-t border-line px-3 py-2.5 text-ink-2 sm:px-4">
          <li>
            {data.now.summary}
            {since && <span className="text-ink-3"> · {since}</span>}
          </li>
          {pending && <li className="font-medium text-ink">{pending}</li>}
          {rejected && <li className="font-medium text-danger">{rejected}</li>}
          {stale && <li className="text-danger">Sin medir: revisa el worker</li>}
        </ul>
      )}
    </div>
  );
}
