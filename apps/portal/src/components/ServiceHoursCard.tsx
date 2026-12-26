"use client";

import { describeDays, nextOccurrence, specialDateNotice, type DaySchedule, type ServiceSchedule, type SpecialDate } from "@dispatch/shared/domain/service-hours";
import { bogotaDate, DAY_NAMES } from "@dispatch/shared/domain/week";
import { CalendarDays, Check, Clock, Megaphone, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "@/components/Modal";

type NoticeResult = { sent: string[]; failed: string[]; outside: { name: string; phone: string | null }[] };

const time =
  "ease-ui h-11 w-full min-w-0 rounded-xl bg-sunken px-2.5 text-sm outline-none focus:ring-2 focus:ring-clapi/40 sm:px-3.5";

/**
 * El horario de Express: desde qué hora se reciben servicios (para todos) y la
 * hora límite de los restaurantes que no tienen una propia. Puede ser el mismo
 * todos los días o cambiar en unos días («martes y jueves de tal a tal hora y
 * el resto de tal a tal»). El bot lo aplica desde el siguiente mensaje. El
 * cuadre semanal de las motos vence al terminar el turno del martes.
 */
export function ServiceHoursCard({ hours, onSaved }: { hours: ServiceSchedule; onSaved: (hours: ServiceSchedule) => void }) {
  const [form, setForm] = useState<ServiceSchedule>(hours);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [today] = useState(() => bogotaDate(Date.now()));
  /** La fecha especial por la que se pregunta si avisar, y el resultado del último aviso. */
  const [asking, setAsking] = useState<SpecialDate | null>(null);
  const [noticing, setNoticing] = useState(false);
  const [notice, setNotice] = useState<{ date: string; result: NoticeResult } | null>(null);

  /** Los días que no están en ningún horario por día: son los del horario de arriba. */
  const coveredDays = new Set(form.byDay.flatMap((g) => g.days));
  const generalDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => !coveredDays.has(d));
  const generalLabel = generalDays.length === 7 ? "Todos los días" : describeDays(generalDays).replace(/^./, (c) => c.toUpperCase());

  const dirty = JSON.stringify(form) !== JSON.stringify(hours);
  const complete =
    Boolean(form.opensAt && form.defaultDeadline) &&
    form.byDay.every((g) => g.days.length > 0 && g.opensAt && g.defaultDeadline) &&
    form.special.every((d) => d.date && (d.closed || (d.opensAt && d.defaultDeadline)));

  function change(index: number, next: Partial<DaySchedule>) {
    setForm({ ...form, byDay: form.byDay.map((g, i) => (i === index ? { ...g, ...next } : g)) });
  }

  function changeSpecial(index: number, next: Partial<SpecialDate>) {
    setForm({ ...form, special: form.special.map((d, i) => (i === index ? { ...d, ...next } : d)) });
  }

  async function notify(special: SpecialDate) {
    setNoticing(true);
    setError(null);
    const res = await fetch("/api/service-hours/notice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: special.date, yearly: !!special.yearly }),
    }).catch(() => null);
    setNoticing(false);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) {
      setError(data?.error ?? "No se pudo avisar. Intenta de nuevo.");
      return;
    }
    onSaved(data.schedule);
    setForm(data.schedule);
    setNotice({ date: special.date, result: data });
  }

  function toggleDay(index: number, day: number) {
    const group = form.byDay[index];
    const days = group.days.includes(day) ? group.days.filter((d) => d !== day) : [...group.days, day].sort((a, b) => a - b);
    change(index, { days });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const res = await fetch("/api/service-hours", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      setError(data?.error ?? "No se pudo guardar. Intenta de nuevo.");
      return;
    }
    const next = (await res.json()) as ServiceSchedule;
    onSaved(next);
    setForm(next);
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }

  return (
    <section className="card flex flex-col gap-4 p-4 sm:p-5">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <Clock size={16} className="text-clapi" /> Horario para pedir
      </p>

      {generalDays.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-ink-2">{generalLabel}</p>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-ink-3">Inicio de Express</span>
              <input type="time" value={form.opensAt} onChange={(e) => setForm({ ...form, opensAt: e.target.value })} className={time} />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-ink-3">Hora límite</span>
              <input type="time" value={form.defaultDeadline} onChange={(e) => setForm({ ...form, defaultDeadline: e.target.value })} className={time} />
            </label>
          </div>
        </div>
      )}

      {form.byDay.map((group, index) => {
        const takenByOthers = new Set(form.byDay.flatMap((g, i) => (i === index ? [] : g.days)));
        return (
          <div key={index} className="flex flex-col gap-3 rounded-xl border border-line p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Días de este horario">
                {DAY_NAMES.map((name, day) => {
                  const on = group.days.includes(day);
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      disabled={takenByOthers.has(day)}
                      onClick={() => toggleDay(index, day)}
                      title={takenByOthers.has(day) ? "Ya está en otro horario" : undefined}
                      className={`ease-ui h-9 min-w-11 rounded-lg px-2 text-xs font-semibold disabled:opacity-30 ${on ? "bg-clapi text-white" : "bg-sunken text-ink-2 can-hover:hover:bg-clapi-soft"}`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                aria-label="Quitar este horario"
                onClick={() => setForm({ ...form, byDay: form.byDay.filter((_, i) => i !== index) })}
                className="ease-ui flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-3 can-hover:hover:bg-sunken can-hover:hover:text-danger"
              >
                <Trash2 size={16} />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-ink-3">Inicio</span>
                <input type="time" value={group.opensAt} onChange={(e) => change(index, { opensAt: e.target.value })} className={time} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-ink-3">Hora límite</span>
                <input type="time" value={group.defaultDeadline} onChange={(e) => change(index, { defaultDeadline: e.target.value })} className={time} />
              </label>
            </div>
            {group.days.length > 0 && <p className="text-xs text-ink-3">{describeDays(group.days).replace(/^./, (c) => c.toUpperCase())}.</p>}
          </div>
        );
      })}

      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <CalendarDays size={16} className="text-clapi" /> Fechas especiales
        </p>
        <p className="text-xs text-ink-3">Un día con horario propio, o sin servicio (1 de enero, 24 de diciembre…): ese día manda esto, no el horario de la semana.</p>
        {form.special.map((d, index) => {
          const past = !d.yearly && d.date < today;
          const savedDate = hours.special.find((x) => x.date === d.date && !!x.yearly === !!d.yearly);
          const unchanged = savedDate && JSON.stringify(savedDate) === JSON.stringify(d);
          return (
            <div key={index} className={`flex flex-col gap-3 rounded-xl border border-line p-3 ${past ? "opacity-60" : ""}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs text-ink-3">Fecha</span>
                    <input type="date" value={d.date} onChange={(e) => changeSpecial(index, { date: e.target.value })} className={time} />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs text-ink-3">Para qué es (sale en el aviso)</span>
                    <input type="text" value={d.label ?? ""} maxLength={60} placeholder="Navidad, Año Nuevo…" onChange={(e) => changeSpecial(index, { label: e.target.value })} className={time} />
                  </label>
                </div>
                <button
                  type="button"
                  aria-label="Quitar esta fecha"
                  onClick={() => setForm({ ...form, special: form.special.filter((_, i) => i !== index) })}
                  className="ease-ui flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-3 can-hover:hover:bg-sunken can-hover:hover:text-danger"
                >
                  <Trash2 size={16} />
                </button>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-2">
                <input type="checkbox" checked={!!d.closed} onChange={(e) => changeSpecial(index, { closed: e.target.checked })} className="h-4 w-4 accent-clapi" />
                Sin servicio ese día
              </label>
              {!d.closed && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs text-ink-3">Inicio</span>
                    <input type="time" value={d.opensAt} onChange={(e) => changeSpecial(index, { opensAt: e.target.value })} className={time} />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs text-ink-3">Hora límite</span>
                    <input type="time" value={d.defaultDeadline} onChange={(e) => changeSpecial(index, { defaultDeadline: e.target.value })} className={time} />
                  </label>
                </div>
              )}
              <label className="flex items-center gap-2 text-xs text-ink-2">
                <input type="checkbox" checked={!!d.yearly} onChange={(e) => changeSpecial(index, { yearly: e.target.checked })} className="h-4 w-4 accent-clapi" />
                Se repite cada año
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-ink-3">
                  {past
                    ? "Ya pasó."
                    : d.notified
                      ? `Avisado el ${new Date(d.notified.at).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" })}: a ${d.notified.sent} restaurantes${d.notified.skipped ? `, sin poder avisar a ${d.notified.skipped}` : ""}.`
                      : "Sin avisar a los restaurantes."}
                </p>
                <button
                  type="button"
                  onClick={() => setAsking(d)}
                  disabled={!unchanged || past || noticing}
                  title={unchanged ? undefined : "Guarda el horario antes de avisar"}
                  className="ease-ui flex h-9 items-center gap-1.5 rounded-lg bg-sunken px-3 text-xs font-semibold text-ink-2 disabled:opacity-40 can-hover:hover:bg-clapi-soft"
                >
                  <Megaphone size={14} /> Avisar a los restaurantes
                </button>
              </div>
              {notice?.date === d.date && (
                <div className="rounded-lg bg-sunken px-3 py-2 text-xs text-ink-2">
                  <p className="font-semibold text-ink">Les llegó a {notice.result.sent.length} restaurantes.</p>
                  {notice.result.failed.length > 0 && <p className="mt-1">WhatsApp no entregó a: {notice.result.failed.join(", ")}.</p>}
                  {notice.result.outside.length > 0 && (
                    <p className="mt-1">
                      No se les pudo escribir (no han escrito en las últimas 24 horas), avísales por otro medio: {notice.result.outside.map((r) => r.name).join(", ")}.
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => setForm({ ...form, special: [...form.special, { date: today, opensAt: form.opensAt, defaultDeadline: form.defaultDeadline }] })}
          className="ease-ui flex h-10 w-fit items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-clapi can-hover:hover:bg-sunken"
        >
          <Plus size={16} /> Fecha especial
        </button>
      </div>

      {asking && (
        <ConfirmDialog
          title="¿Avisar a todos los restaurantes?"
          points={[specialDateNotice(asking, nextOccurrence(asking, today)), "Les llega a quienes escribieron en las últimas 24 horas; a los demás no se les puede escribir, y al terminar se muestra cuáles son."]}
          confirmLabel="Sí, avisar"
          tone="primary"
          onConfirm={() => notify(asking)}
          onClose={() => setAsking(null)}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setForm({ ...form, byDay: [...form.byDay, { days: [], opensAt: form.opensAt, defaultDeadline: form.defaultDeadline }] })}
          disabled={form.byDay.reduce((n, g) => n + g.days.length, 0) >= 7 || form.byDay.some((g) => g.days.length === 0)}
          className="ease-ui flex h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-clapi can-hover:hover:bg-sunken disabled:opacity-40"
        >
          <Plus size={16} /> Horario distinto para ciertos días
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!dirty || saving || !complete}
          className="ease-ui flex h-11 items-center justify-center gap-2 rounded-xl bg-clapi px-5 text-sm font-semibold text-white shadow-sm disabled:opacity-40"
        >
          {saving ? "Guardando…" : "Guardar"}
        </button>
      </div>
      <p className="text-xs text-ink-3">El cuadre semanal de las motos vence cuando termina el turno del martes: con la hora límite que tenga ese día.</p>
      {error && <p className="text-sm text-danger">{error}</p>}
      {saved && (
        <p className="flex items-center gap-1.5 text-sm text-ok">
          <Check size={16} /> Horario guardado
        </p>
      )}
    </section>
  );
}
