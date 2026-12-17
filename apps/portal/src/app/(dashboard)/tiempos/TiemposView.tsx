"use client";

import { LATE_BUCKETS, type ChannelResult, type LateBucket, type PromiseReport } from "@dispatch/shared/domain/promise-report";
import { ChevronLeft, ChevronRight, Clock, Gauge, ShoppingBag, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";

import { addDays, bogotaDate, longDate } from "@/lib/week";

type Data = PromiseReport & { dia: string };

/** «máximo 10», «10 - 15», «20 min»…: el rango como se lo dijo el bot. */
const rangeLabel = (minutes: number) => (minutes <= 10 ? "Máximo 10 min" : minutes <= 15 ? "10 - 15 min" : `Unos ${minutes} min`);

const pct = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);
const min = (n: number | null) => (n === null ? "—" : `${n.toFixed(1).replace(".", ",")} min`);
const signed = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1).replace(".", ",")} min`);

function Card({ icon: Icon, title, hint, children }: { icon: typeof Clock; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="card flex flex-col gap-3 p-5">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Icon size={16} className="text-clapi-ink" />
          {title}
        </h2>
        <p className="mt-0.5 text-xs text-ink-3">{hint}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * Lo prometido contra lo real (#163): de los domicilios entregados un día, qué
 * parte llegó al restaurante dentro del tiempo que se le dijo antes de
 * confirmar, qué tan lejos quedó el cálculo y cuánto pasó la comida en la
 * maleta. Con esto se ajustan la escala, la velocidad y el margen. Solo la
 * ven los desarrolladores (`page.tsx`).
 */
export function TiemposView() {
  const today = bogotaDate(new Date());
  const [dia, setDia] = useState(today);
  const [loaded, setLoaded] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/tiempos?dia=${dia}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as Data;
        if (live) {
          setLoaded(body);
          setFailed(false);
        }
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [dia]);

  // Al cambiar de día, lo del día anterior no se muestra mientras llega el nuevo.
  const data = loaded?.dia === dia ? loaded : null;
  const onTime = data?.byRange.reduce((n, r) => n + r.onTime, 0) ?? 0;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5 px-4 py-5 lg:px-8 lg:py-7">
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={() => setDia(addDays(dia, -1))} aria-label="Día anterior" className="ease-ui flex h-10 w-10 items-center justify-center rounded-xl bg-sunken text-ink-2">
          <ChevronLeft size={18} />
        </button>
        <p className="text-sm font-semibold">{dia === today ? `Hoy · ${longDate(dia)}` : longDate(dia)}</p>
        <button
          type="button"
          onClick={() => setDia(addDays(dia, 1))}
          disabled={dia >= today}
          aria-label="Día siguiente"
          className="ease-ui flex h-10 w-10 items-center justify-center rounded-xl bg-sunken text-ink-2 disabled:opacity-40"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      {failed && <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-sm text-danger">No se pudieron leer los tiempos de ese día.</p>}
      {!data && !failed && <p className="text-sm text-ink-3">Cargando…</p>}

      {data && (
        <>
          <Card icon={Clock} title="Llegó a tiempo al restaurante" hint="Por el tiempo que se le dijo antes de confirmar. Cuenta «Llegué»; si no lo marcó, «Recogí».">
            {data.measured === 0 ? (
              <p className="text-sm text-ink-3">Ese día no hay domicilios entregados con tiempo dicho.</p>
            ) : (
              <>
                <p className="text-2xl font-semibold tabular-nums">
                  {pct(onTime, data.measured)} %<span className="ml-2 text-sm font-normal text-ink-3">{onTime} de {data.measured}</span>
                </p>
                <ul className="flex flex-col gap-2">
                  {data.byRange.map((r) => (
                    <li key={r.minutes} className="flex items-center gap-3 text-sm">
                      <span className="w-32 shrink-0 text-ink-2">{rangeLabel(r.minutes)}</span>
                      <span className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
                        <span className="block h-full rounded-full bg-clapi" style={{ width: `${pct(r.onTime, r.total)}%` }} />
                      </span>
                      <span className="w-24 shrink-0 text-right tabular-nums">
                        {pct(r.onTime, r.total)} % <span className="text-ink-3">({r.onTime}/{r.total})</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          <Card
            icon={Smartphone}
            title="Con la app o por WhatsApp"
            hint="Cuánto se pasó de la hora prometida al restaurante. «0–3» es lo que cubre el margen de la app. Cuenta un servicio como «app» si el domiciliario marcó algún paso desde ahí."
          >
            <ChannelTable app={data.byChannel.app} whatsapp={data.byChannel.whatsapp} />
          </Card>

          <Card icon={Gauge} title="Calculado contra real" hint="Minutos hasta que la moto llegó al restaurante, menos lo que calculó el engine al confirmar. Positivo: llegó después de lo calculado.">
            {data.estimateDiff.count === 0 ? (
              <p className="text-sm text-ink-3">Sin datos ese día.</p>
            ) : (
              <div className="flex flex-wrap gap-6 text-sm">
                <p>
                  <span className="block text-2xl font-semibold tabular-nums">{signed(data.estimateDiff.avg)}</span>
                  <span className="text-ink-3">en promedio</span>
                </p>
                <p>
                  <span className="block text-2xl font-semibold tabular-nums">{min(data.estimateDiff.avgAbs)}</span>
                  <span className="text-ink-3">de error, sin importar el signo ({data.estimateDiff.count} pedidos)</span>
                </p>
              </div>
            )}
          </Card>

          <Card icon={ShoppingBag} title="Tiempo en la maleta" hint="De «Recogí» a la entrega, y cuántos pedidos llevaba la moto al recogerlo.">
            {data.bag.count === 0 ? (
              <p className="text-sm text-ink-3">Sin datos ese día.</p>
            ) : (
              <>
                <p className="text-2xl font-semibold tabular-nums">
                  {min(data.bag.avgMin)}
                  <span className="ml-2 text-sm font-normal text-ink-3">en promedio ({data.bag.count} pedidos)</span>
                </p>
                <ul className="flex flex-col divide-y divide-line text-sm">
                  {data.bag.longest.map((b) => (
                    <li key={b.code} className="flex items-center justify-between gap-3 py-2">
                      <span className="font-medium">{b.code}</span>
                      <span className="text-ink-3">{b.load === null ? "" : `llevaba ${b.load}`}</span>
                      <span className="tabular-nums">{min(b.minutes)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

const BUCKET_LABEL: Record<LateBucket, string> = { early: "Antes", "0-3": "0–3 min", "3-5": "3–5 min", "5-10": "5–10 min", "10+": "Más de 10" };

/** De cada vía, qué parte llegó antes de lo prometido y qué parte se pasó, en tramos. */
function ChannelTable({ app, whatsapp }: { app: ChannelResult; whatsapp: ChannelResult }) {
  if (app.total + whatsapp.total === 0) return <p className="text-sm text-ink-3">Ese día no hay domicilios entregados con tiempo dicho.</p>;
  const row = (label: string, c: ChannelResult) => (
    <tr className="border-t border-line">
      <th scope="row" className="py-2 pr-3 text-left font-medium">
        {label} <span className="font-normal text-ink-3">({c.total})</span>
      </th>
      {LATE_BUCKETS.map((b) => (
        <td key={b} className="px-1 py-2 text-right tabular-nums">
          {c.total === 0 ? "–" : `${pct(c.buckets[b], c.total)} %`}
        </td>
      ))}
    </tr>
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[26rem] text-sm">
        <thead>
          <tr className="text-xs text-ink-3">
            <th />
            {LATE_BUCKETS.map((b) => (
              <th key={b} scope="col" className="px-1 pb-1 text-right font-medium">
                {BUCKET_LABEL[b]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {row("Con la app", app)}
          {row("Por WhatsApp", whatsapp)}
        </tbody>
      </table>
    </div>
  );
}
