"use client";

import type { AppFinance } from "@dispatch/shared/db";
import { clock, pesos } from "@dispatch/shared/domain/courier-app";
import { shortDate } from "@dispatch/shared/domain/week";
import { useEffect, useState } from "react";

import { Card, Pill } from "./ui";

type Range = "hoy" | "semana" | "mes";

const DUES: Record<AppFinance["dues"]["status"], { tone: "ok" | "info" | "warn" | "danger"; label: string }> = {
  open: { tone: "info", label: "Semana en curso" },
  pending: { tone: "warn", label: "Por cuadrar" },
  overdue: { tone: "danger", label: "Vencido: cuadra con la central" },
  paid: { tone: "ok", label: "Cuadrado" },
};

/** «Finanzas»: lo que generó hoy, la semana y el mes, viaje por viaje, y lo que le toca a la agencia. */
export function FinanceScreen() {
  const [data, setData] = useState<AppFinance | null>(null);
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<Range>("hoy");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/m/finanzas", { cache: "no-store" });
        if (res.status === 401) {
          window.location.replace("/m/login");
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as AppFinance;
        if (alive) {
          setData(next);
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

  if (!data) return <p className="p-6 text-center text-sm text-ink-3">{failed ? "No se pudo cargar. Revisa tu conexión." : "Cargando…"}</p>;

  const hero = range === "hoy" ? { total: data.today.total, trips: data.today.trips, title: "Hoy generaste" } : range === "semana" ? { ...data.weekTotal, title: "Esta semana generaste" } : { ...data.month, title: "Este mes generaste" };
  const max = Math.max(1, ...data.days.map((d) => d.total));
  const due = DUES[data.dues.status];

  return (
    <div className="flex flex-col gap-4 p-4">
      <h1 className="text-lg font-bold">Mis finanzas</h1>
      {failed && <p className="rounded-xl bg-warn-soft px-3 py-2 text-sm font-medium text-warn">Sin conexión: puede estar desactualizado.</p>}

      <section className="rounded-3xl bg-clapi p-5 text-white shadow-md">
        <p className="text-sm font-semibold text-white/80">{hero.title}</p>
        <p className="mt-1 text-4xl font-extrabold tracking-tight">{pesos(hero.total)}</p>
        <p className="mt-1 text-sm text-white/80">
          {hero.trips} {hero.trips === 1 ? "domicilio" : "domicilios"}
        </p>
      </section>

      <div className="flex rounded-full bg-sunken p-1" role="tablist" aria-label="Período">
        {(["hoy", "semana", "mes"] as const).map((r) => (
          <button
            key={r}
            type="button"
            role="tab"
            aria-selected={range === r}
            onClick={() => setRange(r)}
            className={`ease-ui h-9 flex-1 rounded-full text-sm font-bold capitalize ${range === r ? "bg-clapi text-white" : "text-ink-2"}`}
          >
            {r}
          </button>
        ))}
      </div>

      <Card>
        <div className="flex h-28 items-end justify-between gap-2" role="img" aria-label="Lo generado por día de esta semana">
          {data.days.map((d) => (
            <div key={d.date} className="flex flex-1 flex-col items-center gap-1.5">
              <div className="flex h-20 w-full items-end">
                <div className={`w-full rounded-md ${d.today ? "bg-gold" : "bg-clapi-soft"}`} style={{ height: `${Math.max(d.total > 0 ? 10 : 4, (d.total / max) * 100)}%` }} />
              </div>
              <span className={`text-[11px] ${d.today ? "font-bold text-ink" : "text-ink-3"}`}>{d.label}</span>
            </div>
          ))}
        </div>
      </Card>

      {range === "hoy" && (
        <Card className="flex flex-col divide-y divide-line !py-1">
          {data.today.lines.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-3">Todavía no tienes entregas hoy.</p>
          ) : (
            data.today.lines.map((l) => (
              <div key={`${l.code}-${l.at}`} className="flex items-center justify-between gap-3 py-3 text-[15px]">
                <span className="font-bold">{l.code}</span>
                <span className="flex-1 text-sm text-ink-3">
                  {clock(l.at)}
                  {l.kind === "cancelado" ? " · cancelado con cobro" : ""}
                </span>
                <span className="font-bold">{pesos(l.amount)}</span>
              </div>
            ))
          )}
        </Card>
      )}
      {range === "semana" && (
        <Card className="flex flex-col divide-y divide-line !py-1">
          {data.days.map((d) => (
            <div key={d.date} className="flex items-center justify-between gap-3 py-3 text-[15px]">
              <span className={d.today ? "font-bold" : ""}>{d.label}</span>
              <span className="flex-1 text-sm text-ink-3">{d.trips} {d.trips === 1 ? "domicilio" : "domicilios"}</span>
              <span className="font-bold">{pesos(d.total)}</span>
            </div>
          ))}
        </Card>
      )}

      <Card className="flex flex-col gap-2 !bg-clapi-soft">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink-2">Para la agencia esta semana ({Math.round(data.agencyRate * 100)} %)</p>
          <Pill tone={due.tone}>{due.label}</Pill>
        </div>
        <p className="text-2xl font-extrabold">{pesos(data.agencyShare)}</p>
        <p className="text-xs text-ink-3">
          Semana del {shortDate(data.week.start)} al {shortDate(data.week.end)}. {data.dues.status === "paid" ? "Ya está cuadrada." : `Se cuadra con la central antes del ${new Date(data.dues.deadline).toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: "America/Bogota" })}.`}
        </p>
        {data.adjustments.length > 0 && (
          <ul className="mt-1 flex flex-col gap-1 border-t border-line pt-2 text-sm">
            {data.adjustments.map((a) => (
              <li key={a.id} className="flex justify-between gap-3">
                <span className="text-ink-2">{a.reason}</span>
                <span className={`font-bold ${a.amount < 0 ? "text-danger" : ""}`}>{a.amount < 0 ? "-" : "+"}{pesos(Math.abs(a.amount))}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
