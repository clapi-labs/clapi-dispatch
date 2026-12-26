"use client";

import type { AppFinance, AppHistoryItem } from "@dispatch/shared/db";
import { clock, pesos } from "@dispatch/shared/domain/courier-app";
import { shortDate } from "@dispatch/shared/domain/week";
import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";


import { Card, Pill } from "./ui";

type Range = "hoy" | "semana" | "mes";

const DUES: Record<AppFinance["dues"]["status"], { tone: "ok" | "info" | "warn" | "danger"; label: string }> = {
  open: { tone: "info", label: "Semana en curso" },
  pending: { tone: "warn", label: "Por cuadrar" },
  overdue: { tone: "danger", label: "Vencido: cuadra con la central" },
  paid: { tone: "ok", label: "Cuadrado" },
};

/** «Finanzas»: lo que generó hoy (con detalle de cada domicilio y cobro), la semana, el mes y lo de la agencia. */
export function FinanceScreen() {
  const [data, setData] = useState<AppFinance | null>(null);
  const [history, setHistory] = useState<AppHistoryItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<Range>("hoy");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [finRes, histRes] = await Promise.all([
          fetch("/api/m/finanzas", { cache: "no-store" }),
          fetch("/api/m/historial", { cache: "no-store" }).catch(() => null),
        ]);
        if (finRes.status === 401) {
          window.location.replace("/m/login");
          return;
        }
        if (!finRes.ok) throw new Error(String(finRes.status));
        const next = (await finRes.json()) as AppFinance;
        const hist = histRes && histRes.ok ? ((await histRes.json()) as AppHistoryItem[]) : [];
        if (alive) {
          setData(next);
          setHistory(hist);
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    const id = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!data) {
    return (
      <div className="flex flex-1 flex-col">
        <header className="shrink-0 border-b border-white/10 bg-clapi-deep px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 text-white">
          <h1 className="text-lg font-extrabold tracking-[-0.02em]">Mis finanzas</h1>
        </header>
        <p className="p-6 text-center text-sm text-ink-3">{failed ? "No se pudo cargar. Revisa tu conexión." : "Cargando…"}</p>
      </div>
    );
  }

  const byCode = new Map(history.map((h) => [h.code, h]));
  const hero =
    range === "hoy"
      ? { total: data.today.total, trips: data.today.trips, title: "Hoy generaste" }
      : range === "semana"
        ? { ...data.weekTotal, title: "Esta semana generaste" }
        : { ...data.month, title: "Este mes generaste" };
  const max = Math.max(1, ...data.days.map((d) => d.total));
  const due = DUES[data.dues.status];

  return (
    <div className="flex flex-1 flex-col">
      <header className="shrink-0 border-b border-white/10 bg-clapi-deep px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 text-white">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-lg font-extrabold tracking-[-0.02em]">Mis finanzas</h1>
          <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-semibold text-white/85">
            {shortDate(data.week.start)} – {shortDate(data.week.end)}
          </span>
        </div>
      </header>

      <div className="flex flex-col gap-3 p-3.5">
        {failed && (
          <div className="flex items-center gap-2 rounded-2xl bg-warn-soft px-3.5 py-2 text-xs font-bold text-warn ring-1 ring-warn/25">
            <WifiOff size={15} className="shrink-0" aria-hidden />
            Sin conexión: puede estar desactualizado.
          </div>
        )}

        <section className="rounded-[20px] bg-clapi p-4 text-white shadow-[0_8px_24px_rgb(83_44_225/0.28)]">
          <p className="text-[11px] font-bold uppercase tracking-wider text-white/75">{hero.title}</p>
          <p className="mt-0.5 text-3xl font-extrabold tracking-[-0.03em] tabular-nums">{pesos(hero.total)}</p>
          <p className="mt-1 inline-flex items-center rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-bold text-gold">
            {hero.trips} {hero.trips === 1 ? "domicilio" : "domicilios"}
          </p>
        </section>

        <div className="flex rounded-2xl bg-sunken p-1" role="tablist" aria-label="Período">
          {(["hoy", "semana", "mes"] as const).map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={range === r}
              onClick={() => setRange(r)}
              className={`ease-ui h-9 flex-1 rounded-xl text-xs font-bold capitalize ${
                range === r ? "bg-clapi text-white shadow-sm" : "text-ink-2 hover:text-ink"
              }`}
            >
              {r}
            </button>
          ))}
        </div>

        <Card className="!p-3.5">
          <div className="flex h-24 items-end justify-between gap-2" role="img" aria-label="Lo generado por día de esta semana">
            {data.days.map((d) => (
              <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
                <div className="flex h-16 w-full items-end">
                  <div
                    className={`w-full rounded-lg transition-all ${d.today ? "bg-gold" : "bg-clapi-soft"}`}
                    style={{ height: `${Math.max(d.total > 0 ? 12 : 5, (d.total / max) * 100)}%` }}
                  />
                </div>
                <span className={`text-[11px] ${d.today ? "font-extrabold text-ink" : "font-medium text-ink-3"}`}>{d.label}</span>
              </div>
            ))}
          </div>
        </Card>

        {range === "hoy" && (
          <Card className="flex flex-col divide-y divide-line !py-1">
            {data.today.lines.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-3">Todavía no tienes entregas hoy.</p>
            ) : (
              data.today.lines.map((l) => {
                const detail = byCode.get(l.code);
                return (
                  <div key={`${l.code}-${l.at}`} className="flex items-center justify-between gap-2.5 py-2.5">
                    <span className="shrink-0 rounded-lg bg-gold px-2 py-0.5 text-xs font-extrabold text-clapi-deep">{l.code}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-ink">
                        {detail?.restaurant ?? "Domicilio"}
                        <span className="ml-1.5 font-medium text-ink-3 tabular-nums">{clock(l.at)}</span>
                      </p>
                      <p className="text-[11px] font-medium text-ink-2">
                        {l.kind === "cancelado"
                          ? "Cancelado con cobro"
                          : detail?.collectAmount !== null && detail?.collectAmount !== undefined
                            ? `Cobro ${detail.paymentMethod === "datafono" ? "datáfono" : "efectivo"}: ${pesos(detail.collectAmount)}`
                            : "Pedido ya pagado"}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-extrabold tabular-nums text-clapi">{pesos(l.amount)}</p>
                      <p className="text-[10px] font-semibold text-ink-3">Domicilio</p>
                    </div>
                  </div>
                );
              })
            )}
          </Card>
        )}

        {range === "semana" && (
          <Card className="flex flex-col divide-y divide-line !py-1">
            {data.days.map((d) => (
              <div key={d.date} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className={d.today ? "font-extrabold text-clapi" : "font-semibold text-ink"}>{d.label}</span>
                <span className="flex-1 text-xs font-medium text-ink-3">
                  {d.trips} {d.trips === 1 ? "domicilio" : "domicilios"}
                </span>
                <span className="font-extrabold tabular-nums text-ink">{pesos(d.total)}</span>
              </div>
            ))}
          </Card>
        )}

        <Card className="flex flex-col gap-1.5 !bg-clapi-soft/75 !p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-bold uppercase tracking-wide text-ink-2">
              Para la agencia ({Math.round(data.agencyRate * 100)} %)
            </p>
            <Pill tone={due.tone}>{due.label}</Pill>
          </div>
          <p className="text-2xl font-extrabold tracking-[-0.02em] tabular-nums text-clapi">{pesos(data.agencyShare)}</p>
          <p className="text-xs leading-relaxed text-ink-2">
            Semana del {shortDate(data.week.start)} al {shortDate(data.week.end)}.{" "}
            {data.dues.status === "paid"
              ? "Ya está cuadrada."
              : `Se cuadra con la central hasta el ${new Date(data.dues.deadline).toLocaleDateString("es-CO", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  timeZone: "America/Bogota",
                })} a las ${new Date(data.dues.deadline).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" })}.`}
          </p>
          {data.adjustments.length > 0 && (
            <ul className="mt-1 flex flex-col gap-1 border-t border-line pt-2 text-xs">
              {data.adjustments.map((a) => (
                <li key={a.id} className="flex justify-between gap-3">
                  <span className="text-ink-2">{a.reason}</span>
                  <span className={`font-bold tabular-nums ${a.amount < 0 ? "text-danger" : ""}`}>
                    {a.amount < 0 ? "-" : "+"}
                    {pesos(Math.abs(a.amount))}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
