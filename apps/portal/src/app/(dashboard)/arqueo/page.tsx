"use client";

import { Building2, Check, ChevronLeft, ChevronRight, Download, Send, TrendingUp, X } from "lucide-react";
import { useEffect, useState } from "react";

import { parsePesos } from "@/components/ChargeAdjustDialog";
import { ConfirmDialog, Modal } from "@/components/Modal";
import { useTrips } from "@/components/TripsProvider";
import { BRAND } from "@/lib/brand";
import { formatCOP, initials, timeOfDay } from "@/lib/format";
import { buildWeeklyReportPdf, downloadPdf, reportFileName } from "@/lib/pdf";
import type { Settlement, SettlementRow } from "@/lib/types";
import { addDays, bogotaDate, DAY_NAMES, longDate, shortDate, weekdayIndex, weekRange, weekStart } from "@/lib/week";

const EMPTY: Settlement = { total: 0, surchargeTotal: 0, deliveredCount: 0, averageFee: 0, agencyRate: 0.1, agencyShare: 0, couriers: [] };

/** «semana» = el acumulado lunes–domingo; si no, un día `YYYY-MM-DD` de esa semana. */
type Tab = string;

export default function ArqueoPage() {
  const { trips } = useTrips();
  const [loaded, setLoaded] = useState<{ key: string; data: Settlement }>({ key: "", data: EMPTY });
  const [failed, setFailed] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [today, setToday] = useState(() => bogotaDate(Date.now()));
  const [week, setWeek] = useState(() => weekStart(bogotaDate(Date.now())));
  // Abre en el día de hoy: la semana completa confundía con lo del día.
  const [tab, setTab] = useState<Tab>(() => bogotaDate(Date.now()));
  // Se sube al marcar o quitar «Pagó»: recarga la semana con el cambio.
  const [reload, setReload] = useState(0);
  const [unpaying, setUnpaying] = useState<SettlementRow | null>(null);
  // Ajustes de la central sobre lo que debe una moto en la semana.
  const [adding, setAdding] = useState<SettlementRow | null>(null);
  const [removing, setRemoving] = useState<{ row: SettlementRow; id: number; label: string } | null>(null);
  const deliveredCount = trips.filter((t) => t.status === "delivered").length;
  const range = weekRange(week);
  const isCurrentWeek = week === weekStart(today);
  // Mientras llega lo de la semana o el día recién elegido se atenúa lo anterior; una entrega nueva no parpadea.
  const key = `${week}|${tab}`;
  const data = loaded.data;
  const loading = loaded.key !== key;

  // «Hoy» puede cambiar con la pantalla abierta (termina la jornada a la 1:30 a. m.).
  useEffect(() => {
    const id = setInterval(() => setToday(bogotaDate(Date.now())), 60_000);
    return () => clearInterval(id);
  }, []);

  // Se recalcula cada vez que hay una entrega nueva o se cambia de semana o de día:
  // el cierre se mueve solo mientras la operación corre.
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({ semana: week });
    if (tab !== "semana") query.set("dia", tab);
    fetch(`/api/settlement?${query}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: Settlement) => {
        if (!current) return;
        setLoaded({ key, data: body });
        setFailed(false);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [deliveredCount, week, tab, key, reload]);

  // Cuadre semanal (docs/FLUJO-DOMICILIARIO.md, «Cuadre semanal»).
  async function setPaid(row: SettlementRow, paid: boolean) {
    const res = await fetch("/api/settlement/paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ courierId: row.courierId, semana: week, paid }),
    }).catch(() => null);
    if (!res?.ok) setFailed(true);
    setReload((n) => n + 1);
  }

  function goToWeek(next: string) {
    setWeek(next);
    setTab("semana");
  }

  async function downloadReport() {
    setPdfBusy(true);
    try {
      // Siempre con los datos de toda la semana, aunque se esté viendo un solo día.
      const res = await fetch(`/api/settlement?${new URLSearchParams({ semana: week })}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      downloadPdf(buildWeeklyReportPdf((await res.json()) as Settlement, BRAND.client.name), reportFileName(week));
    } catch {
      setFailed(true);
    } finally {
      setPdfBusy(false);
    }
  }

  const rate = `${Math.round(data.agencyRate * 100)} %`;
  const isWeek = tab === "semana";
  const dayLabel = isWeek ? "" : tab === today ? "hoy" : `el ${longDate(tab).toLowerCase()}`;
  const days = data.days ?? [];
  // La columna de cuadre sale en la vista de la semana desde que cuenta el cuadre y ya terminó.
  const dues = isWeek ? data.couriers.filter((r) => r.dues && r.dues.status !== "open") : [];
  const showDues = dues.length > 0;
  const unpaid = dues.filter((r) => r.dues?.status !== "paid").length;
  const cols = showDues ? "md:grid-cols-[1fr_7rem_9rem_11rem_9rem]" : "md:grid-cols-[1fr_7rem_9rem_11rem]";

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 px-4 py-5 lg:px-8 lg:py-7">
      {/* Semana de lunes a domingo (hora de Colombia) y descarga del reporte. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => goToWeek(addDays(week, -7))} aria-label="Semana anterior" className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-white hover:bg-sunken">
            <ChevronLeft size={18} />
          </button>
          <div className="min-w-0 px-2 text-center">
            <p className="text-sm font-semibold">
              {shortDate(range.start)} – {shortDate(range.end)}
            </p>
            <p className="text-[11px] text-ink-3">{isCurrentWeek ? "Esta semana" : "Lunes a domingo"}</p>
          </div>
          <button type="button" onClick={() => goToWeek(addDays(week, 7))} disabled={isCurrentWeek} aria-label="Semana siguiente" className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-white hover:bg-sunken disabled:opacity-40">
            <ChevronRight size={18} />
          </button>
          {!isCurrentWeek && (
            <button type="button" onClick={() => goToWeek(weekStart(today))} className="ml-2 rounded-lg px-2.5 py-2 text-xs font-semibold text-clapi hover:bg-sunken">
              Esta semana
            </button>
          )}
        </div>
        <button type="button" onClick={downloadReport} disabled={pdfBusy} className="flex items-center gap-2 rounded-lg bg-clapi px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-60">
          <Download size={16} /> {pdfBusy ? "Generando…" : "Descargar PDF"}
        </button>
      </div>

      {/* Pestañas: la semana completa o un día. */}
      <div role="tablist" aria-label="Día de la semana" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:px-0">
        <button type="button" role="tab" aria-selected={isWeek} onClick={() => setTab("semana")} className={`shrink-0 rounded-xl border px-4 py-2 text-sm font-semibold ${isWeek ? "border-clapi bg-clapi text-white" : "border-line bg-white hover:bg-sunken"}`}>
          Semana
        </button>
        {range.days.map((d) => {
          const active = tab === d.date;
          const isToday = d.date === today;
          return (
            <button key={d.date} type="button" role="tab" aria-selected={active} onClick={() => setTab(d.date)} className={`shrink-0 rounded-xl border px-3.5 py-1.5 text-center ${active ? "border-clapi bg-clapi text-white" : isToday ? "border-clapi bg-white text-clapi" : "border-line bg-white hover:bg-sunken"}`}>
              <span className="block text-sm font-semibold">{DAY_NAMES[d.index]}</span>
              <span className={`block text-[11px] ${active ? "text-white/80" : "text-ink-3"}`}>{shortDate(d.date)}</span>
            </button>
          );
        })}
      </div>

      {failed && <p className="rounded-lg bg-red-50 px-4 py-2.5 text-sm text-red-700">No se pudo cargar el cierre. Reintenta en un momento.</p>}

      {/* Solo los domicilios del periodo: lo que generaron las motos y la parte de la agencia. */}
      <div className={`grid gap-3 sm:grid-cols-[3fr_2fr] ${loading ? "opacity-60" : ""}`}>
        <section className="relative overflow-hidden rounded-2xl bg-clapi p-5 text-white shadow-sm lg:p-6">
          <span className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
          <span className="absolute -bottom-16 right-16 h-32 w-32 rounded-full bg-white/5" />
          <p className="flex items-center gap-2 text-sm font-medium text-white/80">
            <TrendingUp size={16} /> Total generado {isWeek ? "en la semana" : dayLabel}
          </p>
          <p className="mt-1 text-4xl font-extrabold tracking-tight tabular-nums lg:text-5xl">{formatCOP(data.total)}</p>
          <p className="mt-2 text-sm text-white/80">
            {data.deliveredCount} domicilios entregados · promedio {formatCOP(data.averageFee)}
            {data.surchargeTotal > 0 && <> · incluye {formatCOP(data.surchargeTotal)} de recargos por datáfono</>}
          </p>
        </section>
        <section className="relative flex flex-col justify-center overflow-hidden rounded-2xl bg-gold p-5 text-clapi-deep shadow-sm lg:p-6">
          <span className="absolute -right-6 -top-12 h-52 w-8 rotate-45 bg-white/20" />
          <span className="absolute right-8 -top-12 h-52 w-5 rotate-45 bg-white/15" />
          <span className="absolute right-[4.5rem] -top-12 h-52 w-2.5 rotate-45 bg-white/10" />
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Building2 size={16} /> Para {BRAND.client.name} ({rate})
          </p>
          <p className="mt-1 text-3xl font-extrabold tracking-tight tabular-nums lg:text-4xl">{formatCOP(data.agencyShare + (data.adjustmentsTotal ?? 0))}</p>
          {/* Con ajustes de la central en la semana: el 10 % y los ajustes por separado. */}
          {data.adjustmentsTotal ? (
            <p className="mt-1 text-xs font-semibold tabular-nums">
              {formatCOP(data.agencyShare)} del {rate} · ajustes {signedCOP(data.adjustmentsTotal)}
            </p>
          ) : null}
        </section>
      </div>

      {/* El reporte del día a cada moto por WhatsApp: con el botón o solo al cierre. */}
      <CourierReportCard day={isWeek ? today : tab} dayLabel={isWeek || tab === today ? "hoy" : shortDate(tab)} couriers={isWeek ? null : data.couriers.length} rate={rate} />

      {/* Semana: el resumen compacto de lunes a domingo. */}
      {isWeek && (
        <section className={`card overflow-hidden ${loading ? "opacity-60" : ""}`}>
          <div className="border-b border-line px-5 py-4">
            <h2 className="text-sm font-semibold">Por día</h2>
          </div>
          <div className="hidden grid-cols-[1fr_7rem_9rem_11rem] gap-4 border-b border-line bg-sunken/60 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-ink-3 md:grid">
            <span>Día</span>
            <span className="text-right">Viajes</span>
            <span className="text-right">Generado</span>
            <span className="text-right">Agencia</span>
          </div>
          {days.map((d, i) => (
            <button key={d.date} type="button" onClick={() => setTab(d.date)} className={`flex w-full items-center justify-between gap-3 border-b border-line px-4 py-3 text-left text-sm last:border-0 hover:bg-sunken/60 md:grid md:grid-cols-[1fr_7rem_9rem_11rem] md:gap-4 md:px-5 ${d.date === today ? "font-semibold" : ""}`}>
              <span className="min-w-0">
                {DAY_NAMES[i]} <span className="text-ink-3">{shortDate(d.date)}</span>
                {d.date === today && <span className="ml-2 rounded bg-gold px-1.5 py-0.5 text-[10px] font-bold text-clapi-deep">HOY</span>}
              </span>
              {/* Celular: lo generado y, debajo, los viajes y la parte de la agencia. Escritorio: columnas. */}
              <span className="shrink-0 text-right md:hidden">
                <span className="block font-semibold tabular-nums">{formatCOP(d.total)}</span>
                <span className="block text-xs font-normal text-ink-3 tabular-nums">
                  {d.deliveredCount} {d.deliveredCount === 1 ? "viaje" : "viajes"} · agencia {formatCOP(d.agencyShare)}
                </span>
              </span>
              <span className="hidden text-right tabular-nums md:block">{d.deliveredCount}</span>
              <span className="hidden text-right tabular-nums md:block">{formatCOP(d.total)}</span>
              <span className="hidden text-right tabular-nums md:block">{formatCOP(d.agencyShare)}</span>
            </button>
          ))}
        </section>
      )}

      {/* Desglose por moto */}
      <section className={`card overflow-hidden ${loading ? "opacity-60" : ""}`}>
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 className="text-sm font-semibold">Por motorizado</h2>
          {showDues && (
            <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${unpaid ? "bg-danger-soft text-danger" : "bg-ok-soft text-ok"}`}>
              {unpaid ? `${unpaid} de ${dues.length} sin cuadrar` : "Todos cuadraron"}
            </span>
          )}
        </div>

        <div className={`hidden gap-4 border-b border-line bg-sunken/60 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-ink-3 md:grid ${cols}`}>
          <span>Motorizado</span>
          <span className="text-right">Viajes</span>
          <span className="text-right">Generado</span>
          <span className="text-right">Para la agencia</span>
          {showDues && <span className="text-right">Cuadre</span>}
        </div>

        {data.couriers.map((row) => (
          <div key={row.courierName} className={`border-b border-line px-5 py-4 last:border-0 md:grid md:items-center md:gap-4 ${cols}`}>
            <span className="flex items-center gap-3 font-semibold">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-clapi text-xs font-bold text-white">
                {initials(row.courierName)}
              </span>
              <span className="min-w-0 flex-1 truncate">{row.courierName}</span>
              {/* Celular: el cuadre a la derecha del nombre. */}
              {showDues && (
                <span className="md:hidden">
                  <DuesButton row={row} onPaid={() => setPaid(row, true)} onUndo={() => setUnpaying(row)} />
                </span>
              )}
            </span>

            {/* Celular: tres datos en fila debajo del nombre. Escritorio: columnas. */}
            <div className="mt-3 grid grid-cols-3 gap-2 md:contents">
              <span className="rounded-lg bg-sunken px-2.5 py-1.5 md:bg-transparent md:p-0 md:text-right">
                <span className="block text-[10px] font-semibold uppercase text-ink-3 md:hidden">Viajes</span>
                <span className="font-semibold tabular-nums">{row.deliveredCount}</span>
              </span>
              <span className="rounded-lg bg-sunken px-2.5 py-1.5 md:bg-transparent md:p-0 md:text-right">
                <span className="block text-[10px] font-semibold uppercase text-ink-3 md:hidden">Generado</span>
                <span className="font-semibold tabular-nums">{formatCOP(row.earned)}</span>
              </span>
              <span className="rounded-lg bg-sunken px-2.5 py-1.5 md:bg-transparent md:p-0 md:text-right">
                <span className="block text-[10px] font-semibold uppercase text-ink-3 md:hidden">Agencia {rate}</span>
                <span className="font-semibold tabular-nums">{formatCOP(row.toPay ?? row.agencyShare)}</span>
                {row.adjustments?.length ? <span className="block text-[11px] text-ink-3 tabular-nums">{formatCOP(row.agencyShare)} del {rate}</span> : null}
              </span>
            </div>
            {/* Escritorio: en su columna, antes de la fila de ajustes que ocupa todo el ancho. */}
            {showDues && (
              <span className="hidden justify-end md:flex">
                <DuesButton row={row} onPaid={() => setPaid(row, true)} onUndo={() => setUnpaying(row)} />
              </span>
            )}
            {/* Semana: los ajustes de la central sobre lo que debe, y agregar otro. */}
            {isWeek && row.courierId > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 md:col-span-full md:mt-0">
                {row.adjustments?.map((a) => (
                  <span key={a.id} className="flex items-center gap-1 rounded-lg bg-sunken px-2 py-1 text-xs">
                    <span className={`font-semibold tabular-nums ${a.amount < 0 ? "text-ok" : "text-danger"}`}>{signedCOP(a.amount)}</span>
                    <span className="text-ink-2">{a.reason}</span>
                    <button type="button" onClick={() => setRemoving({ row, id: a.id, label: `${signedCOP(a.amount)} · ${a.reason}` })} aria-label="Quitar ajuste" className="rounded p-0.5 text-ink-3 can-hover:hover:text-danger">
                      <X size={12} />
                    </button>
                  </span>
                ))}
                <button type="button" onClick={() => setAdding(row)} className="rounded-lg px-2 py-1 text-xs font-semibold text-clapi can-hover:hover:bg-sunken">
                  + Ajuste
                </button>
              </div>
            )}
          </div>
        ))}

        {data.couriers.length === 0 && (
          <p className="px-5 py-12 text-center text-sm text-ink-3">{isWeek ? "No hubo entregas cerradas esta semana." : `No hubo entregas cerradas ${dayLabel}.`}</p>
        )}
      </section>

      {adding && <AdjustmentDialog row={adding} week={week} onClose={() => setAdding(null)} onSaved={() => setReload((n) => n + 1)} />}

      {removing && (
        <ConfirmDialog
          title={`¿Quitar el ajuste de ${removing.row.courierName}?`}
          points={[removing.label]}
          confirmLabel="Sí, quitar"
          onConfirm={async () => {
            const res = await fetch(`/api/settlement/adjustments/${removing.id}`, { method: "DELETE" }).catch(() => null);
            if (!res?.ok) setFailed(true);
            setReload((n) => n + 1);
          }}
          onClose={() => setRemoving(null)}
        />
      )}

      {unpaying && (
        <ConfirmDialog
          title={`¿Quitar el pago de ${unpaying.courierName}?`}
          points={["La semana vuelve a quedar sin cuadrar.", "Si ya venció el plazo, no puede conectarse escribiendo hola."]}
          confirmLabel="Sí, quitar"
          onConfirm={() => setPaid(unpaying, false)}
          onClose={() => setUnpaying(null)}
        />
      )}
    </div>
  );
}

/**
 * «Reporte a domiciliarios»: le manda a cada moto que trabajó en la jornada su
 * resumen por WhatsApp (viajes, lo generado y la parte de la agencia). El
 * interruptor lo deja enviándose solo al cierre (1:30 a. m.).
 */
function CourierReportCard({ day, dayLabel, couriers, rate }: { day: string; dayLabel: string; couriers: number | null; rate: string }) {
  const [auto, setAuto] = useState<boolean | null>(null);
  const [savingAuto, setSavingAuto] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  // Con su día: al cambiar de día, el resultado del envío anterior ya no se muestra.
  const [outcome, setOutcome] = useState<{ day: string; tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const result = outcome?.day === day ? outcome : null;
  const setResult = (r: { tone: "ok" | "warn" | "error"; text: string } | null) => setOutcome(r ? { day, ...r } : null);

  useEffect(() => {
    fetch("/api/settlement/day-report", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { auto: boolean }) => setAuto(body.auto))
      .catch(() => setAuto(false));
  }, []);

  async function toggleAuto() {
    if (auto === null) return;
    setSavingAuto(true);
    const res = await fetch("/api/settlement/day-report", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ auto: !auto }) }).catch(() => null);
    if (res?.ok) setAuto(((await res.json()) as { auto: boolean }).auto);
    else setResult({ tone: "error", text: "No se pudo guardar el envío automático. Intenta de nuevo." });
    setSavingAuto(false);
  }

  async function send() {
    setSending(true);
    setResult(null);
    const res = await fetch("/api/settlement/day-report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dia: day }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { sent?: number; failed?: string[]; error?: string } | null;
    setSending(false);
    if (!res?.ok || !body) return setResult({ tone: "error", text: body?.error ?? "No se pudo enviar. Intenta de nuevo." });
    const sent = body.sent ?? 0;
    const failed = body.failed ?? [];
    if (!sent && !failed.length) return setResult({ tone: "warn", text: `No hubo viajes cerrados ${dayLabel === "hoy" ? "hoy" : `el ${dayLabel}`}: no se envió nada.` });
    const ok = `Enviado a ${sent} ${sent === 1 ? "domiciliario" : "domiciliarios"}.`;
    setResult(failed.length ? { tone: "warn", text: `${ok} Sin enviar: ${failed.join(", ")} (WhatsApp no lo aceptó; puede que no hayan escrito en 24 h).` } : { tone: "ok", text: ok });
  }

  const none = couriers === 0;
  return (
    <section className="card flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:gap-6">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-clapi-soft text-clapi">
          <Send size={18} />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Reporte a domiciliarios</h2>
          <p className="mt-0.5 text-xs text-ink-3">
            A cada moto por WhatsApp: la fecha, los viajes que completó, lo que generó y el {rate} para {BRAND.client.name}, con las gracias por su turno.
          </p>
          {result && (
            <p className={`mt-2 rounded-lg px-2.5 py-1.5 text-xs font-medium ${result.tone === "ok" ? "bg-ok-soft text-ok" : result.tone === "warn" ? "bg-gold/30 text-clapi-deep" : "bg-danger-soft text-danger"}`}>{result.text}</p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center lg:shrink-0">
        <button
          type="button"
          role="switch"
          aria-checked={!!auto}
          disabled={auto === null || savingAuto}
          onClick={() => void toggleAuto()}
          className="ease-ui flex items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-2 text-left disabled:opacity-60 can-hover:hover:bg-clapi-soft"
        >
          <span className="min-w-0">
            <span className="block text-xs font-semibold text-ink">Enviar solo al cierre</span>
            <span className="block text-[11px] text-ink-3">Cada noche a la 1:30 a. m.</span>
          </span>
          <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${auto ? "bg-clapi" : "bg-ink-3/40"}`}>
            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${auto ? "left-[18px]" : "left-0.5"}`} />
          </span>
        </button>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={sending || none}
          title={none ? "No hubo viajes cerrados ese día" : undefined}
          className="flex h-10 items-center justify-center gap-2 rounded-xl bg-clapi px-4 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
        >
          <Send size={15} /> {sending ? "Enviando…" : `Enviar reporte de ${dayLabel}`}
        </button>
      </div>

      {confirming && (
        <ConfirmDialog
          title={`¿Enviar el reporte de ${dayLabel}?`}
          points={[
            couriers ? `Le llega a ${couriers} ${couriers === 1 ? "domiciliario" : "domiciliarios"} por WhatsApp, uno por uno.` : "Le llega a cada moto que trabajó ese día, por WhatsApp.",
            `Con sus viajes, lo que generó y el ${rate} para ${BRAND.client.name}.`,
            "Si lo envías dos veces, les llega dos veces.",
          ]}
          confirmLabel="Sí, enviar"
          tone="primary"
          onConfirm={() => void send()}
          onClose={() => setConfirming(false)}
        />
      )}
    </section>
  );
}

/** «+2.000» o «−1.000». */
function signedCOP(n: number) {
  return `${n < 0 ? "−" : "+"}${formatCOP(Math.abs(n))}`;
}

/**
 * «+ Ajuste» (docs/INTERVENCION-MANUAL.md, «Ajustes en las cuentas»): suma o
 * resta a lo que la moto le debe a la agencia esa semana, con el motivo.
 */
function AdjustmentDialog({ row, week, onClose, onSaved }: { row: SettlementRow; week: string; onClose: () => void; onSaved: () => void }) {
  const [sign, setSign] = useState<1 | -1>(-1);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const pesos = parsePesos(value);
    if (!pesos) return setError("Escribe el valor en pesos.");
    if (!reason.trim()) return setError("Escribe el motivo.");
    setBusy(true);
    setError(null);
    const res = await fetch("/api/settlement/adjustments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ courierId: row.courierId, semana: week, amount: sign * pesos, reason: reason.trim() }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      onSaved();
      return onClose();
    }
    const data = await res?.json().catch(() => ({}));
    setError(typeof data?.error === "string" ? data.error : "No se pudo guardar. Intenta de nuevo.");
  }

  const field = "ease-ui h-10 w-full min-w-0 rounded-xl bg-sunken px-3 text-sm outline-none focus:ring-2 focus:ring-clapi/40";
  return (
    <Modal label={`Ajuste de ${row.courierName}`} onClose={onClose}>
      <p className="text-base font-semibold text-ink">Ajuste de {row.courierName}</p>
      <p className="-mt-2 text-xs text-ink-3">Sobre lo que le debe a la agencia esta semana ({formatCOP(row.toPay ?? row.agencyShare)}).</p>
      <div className="grid grid-cols-2 gap-1.5">
        {([
          [-1, "Debe menos"],
          [1, "Debe más"],
        ] as const).map(([s, label]) => (
          <button
            key={s}
            type="button"
            aria-pressed={sign === s}
            onClick={() => setSign(s)}
            className={`ease-ui h-9 rounded-xl text-sm font-semibold ${sign === s ? "bg-clapi text-white" : "bg-sunken text-ink-2 can-hover:hover:bg-clapi-soft"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        Valor
        <input value={value} onChange={(e) => setValue(e.target.value)} inputMode="numeric" placeholder="5.000" className={field} autoFocus />
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        Motivo
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Descuento, bono, corrección…" className={field} />
      </label>
      {error && <p className="text-xs font-medium text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="ease-ui h-10 flex-1 rounded-xl bg-sunken text-sm font-semibold text-ink-2">
          Volver
        </button>
        <button type="button" disabled={busy} onClick={() => void submit()} className="ease-ui h-10 flex-1 rounded-xl bg-clapi text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </Modal>
  );
}

/** «mar 09:40»: cuándo se marcó «Pagó». */
function paidLabel(iso: string) {
  return `${DAY_NAMES[weekdayIndex(bogotaDate(new Date(iso)))].toLowerCase()} ${timeOfDay(iso)}`;
}

/**
 * El cuadre de una moto en la semana: «Pagó» para marcarlo (en rojo si ya
 * venció el plazo) o, ya marcado, cuándo, y al tocarlo se puede quitar. Nada
 * para los administradores ni las semanas sin terminar.
 */
function DuesButton({ row, onPaid, onUndo }: { row: SettlementRow; onPaid: () => void; onUndo: () => void }) {
  const dues = row.dues;
  if (!dues || dues.status === "open") return null;
  if (dues.status === "paid") {
    return (
      <button type="button" onClick={onUndo} title="Tocar para quitar el pago" className="flex items-center gap-1 rounded-lg bg-ok-soft px-2.5 py-1.5 text-xs font-semibold text-ok can-hover:hover:brightness-95">
        <Check size={14} /> Pagó{dues.paidAt ? <span className="font-normal">· {paidLabel(dues.paidAt)}</span> : null}
      </button>
    );
  }
  const overdue = dues.status === "overdue";
  return (
    <span className="flex items-center gap-2">
      {overdue && <span className="text-xs font-semibold text-danger">Debe</span>}
      <button
        type="button"
        onClick={onPaid}
        title={overdue ? "Venció el plazo: no puede conectarse hasta que lo marques" : "Plazo hasta el miércoles 06:00"}
        className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${overdue ? "border-danger bg-danger-soft text-danger can-hover:hover:brightness-95" : "border-line bg-white text-ink-2 can-hover:hover:bg-sunken"}`}
      >
        Pagó
      </button>
    </span>
  );
}
