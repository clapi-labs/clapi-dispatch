"use client";

import { ChartColumn, Download, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  bucketsTotal,
  peakHour,
  receivedMessages,
  sentMessages,
  SIGNAL_LABEL,
  totalCop,
  totalUsd,
  type Distribution,
  type Usage,
  type UsageSignal,
} from "@dispatch/shared";
import type { UsageReport } from "@dispatch/shared/db";

import { OUTCOME_LABEL } from "@/lib/cost-csv";
import { addDays, bogotaDate, shortDate } from "@/lib/week";

import { PricesCard } from "./PricesCard";

/**
 * Costos y volumen (docs/METRICAS-Y-COSTOS.md): cuánto cuesta cada servicio,
 * cuántos hay y dónde se le complica al bot. Solo conteos y costos.
 */

const number = (value: number, digits = 0) => value.toLocaleString("es-CO", { maximumFractionDigits: digits });
const usd = (value: number | null, digits = 2) =>
  value === null ? "—" : `US$ ${value.toLocaleString("es-CO", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const cop = (value: number | null) => (value === null ? "—" : `$ ${number(value)}`);
const plain = (value: number | null, digits = 1) => (value === null ? "—" : number(value, digits));
const minutes = (value: number | null) => (value === null ? "—" : `${number(value, 1)} min`);

type Range = { from: string; to: string };

function thisMonth(): Range {
  const today = bogotaDate(new Date());
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

function lastMonth(): Range {
  const to = addDays(thisMonth().from, -1);
  return { from: `${to.slice(0, 7)}-01`, to };
}

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="card flex min-w-0 flex-col gap-3 p-5">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint ? <p className="text-xs text-ink-3">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Tile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-ink-3">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
      {detail ? <p className="mt-0.5 text-xs text-ink-2">{detail}</p> : null}
    </div>
  );
}

/** La primera columna es texto; las demás, cifras. */
function Table({ head, rows }: { head: string[]; rows: { key: string; cells: string[]; strong?: boolean }[] }) {
  const align = (i: number) => (i === 0 ? "text-left" : "whitespace-nowrap pl-4 text-right tabular-nums");
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-surface">
          <tr>
            {head.map((title, i) => (
              <th key={title} scope="col" className={`pb-2 text-xs font-medium text-ink-3 ${align(i)}`}>
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, cells, strong }) => (
            <tr key={key} className={`border-t border-line ${strong ? "font-semibold" : ""}`}>
              {cells.map((cell, i) => (
                <td key={head[i]} className={`py-2 ${align(i)}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const spread = (key: string, d: Distribution, format: (value: number | null) => string) => ({
  key,
  cells: [key, format(d.average), format(d.median), format(d.p90)],
});

/** Servicios por hora del día, sumando los días del rango. */
function HoursChart({ hours }: { hours: { created: number; messages: number }[] }) {
  const max = Math.max(1, ...hours.map((h) => h.created));
  return (
    <div>
      <ul className="flex h-40 items-end gap-0.5 border-b border-line" aria-label="Servicios creados por hora del día">
        {hours.map((h, hour) => (
          <li
            key={hour}
            tabIndex={0}
            aria-label={`${hour}:00, ${h.created} servicios, ${number(h.messages)} mensajes`}
            className="group relative flex h-full flex-1 items-end justify-center focus-visible:outline-clapi"
          >
            <span className="w-full max-w-6 rounded-t bg-clapi group-hover:opacity-80" style={{ height: `${(h.created / max) * 100}%` }} />
            <span
              className={`pointer-events-none absolute top-0 z-10 hidden whitespace-nowrap rounded-lg bg-clapi-deep px-2 py-1 text-xs text-white group-hover:block group-focus:block ${
                hour < 4 ? "left-0" : hour > 19 ? "right-0" : ""
              }`}
            >
              <b>{h.created}</b> servicios · {number(h.messages)} mensajes · {hour}:00
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-1 flex gap-0.5 text-[11px] text-ink-3" aria-hidden>
        {hours.map((_, hour) => (
          <span key={hour} className="flex-1 text-center">
            {hour % 6 === 0 ? hour : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

const PROVIDERS: { name: string; usd: (u: Usage) => number; cop: (u: Usage) => number }[] = [
  { name: "WhatsApp", usd: (u) => u.waUsd, cop: (u) => u.waCop },
  { name: "OpenAI", usd: (u) => u.openaiUsd, cop: (u) => u.openaiCop },
  { name: "Google (estimado)", usd: (u) => u.googleUsd, cop: (u) => u.googleCop },
  { name: "Total", usd: totalUsd, cop: totalCop },
];

function Report({ report }: { report: UsageReport }) {
  const { total, usage, services, perService, times } = report;
  const hours = Array.from({ length: 24 }, (_, hour) =>
    report.days.reduce(
      (sum, { hours: day }) => ({ created: sum.created + day[hour].created, messages: sum.messages + day[hour].sent + day[hour].received }),
      { created: 0, messages: 0 },
    ),
  );
  const outcomes = Object.entries(services.outcomes) as [keyof typeof OUTCOME_LABEL, number][];
  const signals = Object.entries(services.signals) as [UsageSignal, number][];

  return (
    <>
      {total.unpriced > 0 ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <span>Faltan precios o la tasa a pesos: {number(total.unpriced, 1)} mensajes o llamadas no están en el costo. Complétalos abajo, en «Precios».</span>
        </p>
      ) : null}
      {services.created > services.measured ? (
        <p className="rounded-xl bg-sunken p-3 text-sm text-ink-2">
          {number(services.created - services.measured)} de {number(services.created)} servicios no tienen medición
          {report.since ? ` (se mide desde el ${shortDate(report.since)}, o su detalle ya se borró)` : ""}. No entran en los promedios.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Servicios" value={number(services.created)} detail={`${number(services.measured)} medidos`} />
        <Tile label="Costo total" value={cop(totalCop(total))} detail={usd(totalUsd(total))} />
        <Tile label="Costo por servicio (mediana)" value={cop(perService.cop.median)} detail={usd(perService.usd.median, 4)} />
        <Tile label="Con el gasto sin servicio repartido" value={cop(report.allInCop)} detail={`${usd(report.allInUsd, 4)} por servicio`} />
      </div>

      <Card title="En qué se fue" hint="Lo que costó cada cosa en estos días. Google se estima con las llamadas contadas; lo demás sale de lo que reportan Meta y OpenAI.">
        <Table
          head={["", "En servicios", "Posventa", "Sin servicio", "Total USD", "Total COP"]}
          rows={PROVIDERS.map((p) => ({
            key: p.name,
            strong: p.name === "Total",
            cells: [p.name, usd(p.usd(usage.service)), usd(p.usd(usage.postsale)), usd(p.usd(usage.none)), usd(p.usd(total)), cop(p.cop(total))],
          }))}
        />
      </Card>

      <Card title="Por servicio" hint="Servicios confirmados en estos días y ya medidos, con su posventa. No incluye el gasto sin servicio.">
        <Table
          head={["", "Promedio", "Mediana", "90 % más alto"]}
          rows={[
            spread("Costo en pesos", perService.cop, cop),
            spread("Costo en dólares", perService.usd, (v) => usd(v, 4)),
            spread("Mensajes", perService.messages, plain),
            spread("Mensajes con el restaurante", perService.messagesRestaurant, plain),
            spread("Mensajes con el domiciliario", perService.messagesCourier, plain),
            spread("Llamadas a OpenAI", perService.openaiCalls, plain),
            spread("Tokens de OpenAI", perService.tokens, (v) => plain(v, 0)),
            spread("Google: direcciones", perService.geocodeCalls, plain),
            spread("Google: rutas", perService.routeCalls, plain),
          ]}
        />
        <p className="text-xs text-ink-3">
          Con foto: {perService.withImage.average === null ? "—" : `${number(perService.withImage.average * 100, 1)} %`} de los servicios.
        </p>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Mensajes y llamadas">
          <Table
            head={["", "Cantidad"]}
            rows={[
              ["Mensajes enviados", sentMessages(total)],
              ["Mensajes recibidos", receivedMessages(total)],
              ["Cobrados por Meta", total.billed],
              ["· de servicio", total.billedService],
              ["· de utilidad", total.billedUtility],
              ["· de marketing", total.billedMarketing],
              ["Enviados sin informe de Meta", total.unreported],
              ["Tokens de entrada", total.inputTokens],
              ["Tokens en caché", total.cachedTokens],
              ["Tokens de salida", total.outputTokens],
              ["Llamadas a OpenAI sin tokens", total.openaiNoTokens],
              ["Rutas con OSRM porque Google falló", total.fallbackOsrm],
              ["Rutas en línea recta porque Google falló", total.fallbackStraight],
            ].map(([label, value]) => ({ key: String(label), cells: [String(label), number(Number(value), 1)] }))}
          />
        </Card>

        <div className="flex min-w-0 flex-col gap-5">
          <Card title="Cupo gratis de Google" hint={`Mes ${report.quotaMonth}`}>
            <Table
              head={["", "Usadas", "Gratis", "Quedan"]}
              rows={report.quota.map((q) => ({
                key: q.kind,
                cells: [q.kind === "geocode" ? "Direcciones" : "Rutas", number(q.used), plain(q.free, 0), plain(q.remaining, 0)],
              }))}
            />
          </Card>
          <Card title="Tiempos" hint="De los servicios medidos.">
            <Table
              head={["", "Promedio", "Mediana", "90 % más alto"]}
              rows={[
                spread("Primer mensaje → confirmado", times.toConfirm, minutes),
                spread("Confirmado → asignado", times.toAssign, minutes),
                spread("Asignado → recogido", times.toPickUp, minutes),
                spread("Recogido → entregado", times.toDeliver, minutes),
              ]}
            />
          </Card>
        </div>
      </div>

      <Card title="Cómo terminaron y dónde se complicó" hint="Cuántos servicios: uno puede estar en varias filas.">
        <Table
          head={["", "Servicios"]}
          rows={[
            ...outcomes.map(([outcome, n]) => ({ key: outcome, cells: [OUTCOME_LABEL[outcome], number(n)] })),
            { key: "central", strong: true, cells: ["Pasaron por la central", number(services.viaCentral)] },
            { key: "mistake", strong: true, cells: ["El bot se equivocó (o parece)", number(services.botMistake)] },
            { key: "postsale", strong: true, cells: ["Con posventa", number(services.postsale)] },
            ...signals.map(([signal, n]) => ({ key: signal, cells: [`· ${SIGNAL_LABEL[signal]}`, number(n)] })),
          ]}
        />
      </Card>

      <Card title="Servicios por hora del día" hint="Suma de todos los días del rango, hora de Cali. El detalle de cada día y hora está en la descarga «Horas».">
        <HoursChart hours={hours} />
      </Card>

      <Card title="Por día">
        <Table
          head={["Día", "Servicios", "Entregados", "Cancelados", "Restaurantes", "Motos", "Enviados", "Recibidos", "Cobrados", "Hora pico", "Sin servicio", "Costo"]}
          rows={report.days.map((day) => {
            const sum = bucketsTotal(day.usage);
            const peak = peakHour(day.hours);
            return {
              key: day.day,
              cells: [
                shortDate(day.day),
                ...[day.created, day.delivered, day.cancelled, day.restaurants, day.couriers, sentMessages(sum), receivedMessages(sum), sum.billed].map((n) => number(n)),
                peak ? `${peak.hour}:00 (${peak.created} serv., ${number(peak.messages)} msj.)` : "—",
                usd(totalUsd(day.usage.none)),
                usd(totalUsd(sum)),
              ],
            };
          })}
        />
      </Card>

      <Card title="Por restaurante">
        <Table
          head={["Restaurante", "Servicios", "Enviados", "Recibidos", "En servicios", "Sin servicio", "Total COP"]}
          rows={report.restaurants.map((r) => ({
            key: String(r.restaurantId),
            cells: [r.name, number(r.services), number(r.sent, 1), number(r.received, 1), usd(r.serviceUsd), usd(r.noneUsd), cop(r.cop)],
          }))}
        />
      </Card>
    </>
  );
}

const DOWNLOADS = [
  ["servicios", "Servicios"],
  ["dias", "Días"],
  ["horas", "Horas"],
  ["restaurantes", "Restaurantes"],
] as const;

const FIELD = "h-10 rounded-lg bg-sunken px-3 text-sm outline-none focus:ring-2 focus:ring-clapi/30";
const CHIP = "ease-ui flex h-10 items-center gap-1.5 rounded-lg bg-clapi-soft px-3 text-xs font-semibold text-clapi-ink can-hover:hover:brightness-95";

export function CostsView() {
  const [range, setRange] = useState<Range>(thisMonth);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Cambia al guardar un precio o al pedirlo: vuelve a calcular el reporte.
  const [version, setVersion] = useState(0);
  const query = `desde=${range.from}&hasta=${range.to}`;

  useEffect(() => {
    // Si cambia el rango, la respuesta del anterior ya no sirve.
    const abort = new AbortController();
    const load = async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/costos?${query}`, { cache: "no-store", signal: abort.signal });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error ?? `Error ${res.status}`);
        setReport(body as UsageReport);
        setError(null);
      } catch (e) {
        if (abort.signal.aborted) return;
        setReport(null);
        setError(e instanceof Error ? e.message : "No se pudo calcular el reporte");
      }
      if (!abort.signal.aborted) setLoading(false);
    };
    const start = setTimeout(() => void load(), 0);
    return () => {
      clearTimeout(start);
      abort.abort();
    };
  }, [query, version]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-5 lg:px-8 lg:py-7">
      <header className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-clapi-soft text-clapi-ink">
          <ChartColumn size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-semibold">Costos y volumen</h1>
          <p className="text-sm text-ink-3">Cuánto cuesta cada servicio y cuántos hay. Solo conteos y costos, nunca los mensajes.</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunken disabled:opacity-50"
          aria-label="Volver a calcular"
        >
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
        </button>
      </header>

      <div className="flex flex-wrap items-end gap-2">
        <button type="button" className={CHIP} onClick={() => setRange(thisMonth())}>
          Este mes
        </button>
        <button type="button" className={CHIP} onClick={() => setRange(lastMonth())}>
          Mes pasado
        </button>
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          Desde
          <input type="date" className={FIELD} value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          Hasta
          <input type="date" className={FIELD} value={range.to} min={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        <div className="flex flex-wrap gap-2 lg:ml-auto">
          {DOWNLOADS.map(([table, label]) => (
            <a key={table} className={CHIP} href={`/api/costos/csv?tabla=${table}&${query}`} download>
              <Download size={14} />
              {label}
            </a>
          ))}
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {report ? (
        <div className={`flex min-w-0 flex-col gap-5 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
          <Report report={report} />
        </div>
      ) : loading ? (
        <p className="text-sm text-ink-3">Calculando… Con un mes completo puede tardar unos segundos.</p>
      ) : null}

      <PricesCard onSaved={refresh} />
    </div>
  );
}
