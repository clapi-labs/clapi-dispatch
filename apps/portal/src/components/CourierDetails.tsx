"use client";

import { isTripOpen } from "@dispatch/shared/domain/phase";
import { Pencil, RotateCcw, Send } from "lucide-react";
import { useEffect, useState } from "react";

import { CourierAppAccess } from "@/components/CourierAppAccess";
import { ConfirmDialog } from "@/components/Modal";
import { PhoneInput } from "@/components/PhoneInput";
import { useTrips } from "@/components/TripsProvider";
import { durationLabel, elapsedLabel } from "@/lib/format";
import { isCompletePhone, joinPhone, splitPhone } from "@/lib/phone-countries";
import type { Courier, CourierProfile } from "@/lib/types";
import { useNow } from "@/lib/use-now";

function Heading({ children }: { children: React.ReactNode }) {
  return <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-3">{children}</p>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <dt className="shrink-0 text-ink-3">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium">{children || <span className="font-normal text-ink-3">Sin registrar</span>}</dd>
    </div>
  );
}

function ContactForm({ courier, onSave, onCancel }: { courier: Courier; onSave: (name: string, phone: string) => Promise<string | null>; onCancel: () => void }) {
  const [name, setName] = useState(courier.name);
  const [phone, setPhone] = useState(() => splitPhone(courier.phone));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = name.trim() !== "" && isCompletePhone(phone.code, phone.local);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!complete) return;
    setBusy(true);
    setError(null);
    // Si guardó, quien lo abrió ya cerró este formulario: solo queda algo que pintar si falló.
    const failed = await onSave(name.trim(), joinPhone(phone.code, phone.local));
    if (!failed) return;
    setBusy(false);
    setError(failed);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-[11px] text-ink-3">Nombre</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          className="ease-ui h-11 min-w-0 rounded-xl bg-sunken px-3.5 text-sm outline-none focus:ring-2 focus:ring-clapi/40"
        />
      </label>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[11px] text-ink-3">WhatsApp</span>
        <PhoneInput code={phone.code} local={phone.local} onChange={setPhone} />
      </div>
      {error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !complete} className="ease-ui h-10 flex-1 rounded-xl bg-clapi text-sm font-semibold text-white disabled:opacity-50">
          Guardar
        </button>
        <button type="button" onClick={onCancel} className="ease-ui h-10 rounded-xl bg-sunken px-4 text-sm font-semibold text-ink-2">
          Cancelar
        </button>
      </div>
    </form>
  );
}

function Switch({ on, busy, title, text, onClick }: { on: boolean; busy: boolean; title: string; text: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={busy}
      onClick={onClick}
      className="ease-ui flex w-full items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-2 text-left disabled:opacity-60 can-hover:hover:bg-clapi-soft"
    >
      <span className="min-w-0">
        <span className="block font-semibold text-ink">{title}</span>
        <span className="block text-[11px] text-ink-3">{text}</span>
      </span>
      <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-clapi" : "bg-ink-3/40"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </span>
    </button>
  );
}

/**
 * Lo que se despliega con "Ver más" en la tarjeta de Flota. El viaje en curso
 * y el ritmo salen de los viajes que el portal ya tiene cargados; el GPS y la
 * activación se piden recién acá, al abrir, para que una flota grande no
 * cargue la ficha de todos en cada sondeo.
 */
export function CourierDetails({
  courier,
  onAdmin,
  onPriority,
  onContact,
}: {
  courier: Courier;
  onAdmin: (on: boolean) => Promise<void>;
  onPriority: (on: boolean) => Promise<void>;
  /** Guarda el nombre y el número; devuelve el error que mostrar, o null si guardó. */
  onContact: (name: string, phone: string) => Promise<string | null>;
}) {
  const { trips, loaded } = useTrips();
  const now = new Date(useNow(30_000));
  const [profile, setProfile] = useState<CourierProfile | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [sendingGps, setSendingGps] = useState(false);
  const [gpsStatus, setGpsStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/couriers/${courier.id}/profile`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data: CourierProfile) => {
        if (cancelled) return;
        setProfile(data);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [courier.id, attempt]);

  async function createGpsId() {
    const res = await fetch(`/api/couriers/${courier.id}/gps`, { method: "POST" });
    if (!res.ok) return;
    const { gpsDeviceId } = (await res.json()) as { gpsDeviceId: string };
    setProfile((prev) => (prev ? { ...prev, gpsDeviceId } : prev));
  }

  async function sendGpsWhatsApp() {
    setSendingGps(true);
    setGpsStatus(null);
    const res = await fetch(`/api/couriers/${courier.id}/gps`, { method: "PUT" }).catch(() => null);
    setSendingGps(false);
    const data = (await res?.json().catch(() => ({}))) as { ok?: boolean; gpsDeviceId?: string; error?: string };
    if (data.gpsDeviceId) setProfile((prev) => (prev ? { ...prev, gpsDeviceId: data.gpsDeviceId } : prev));
    if (!res?.ok) {
      setGpsStatus({ ok: false, text: data.error ?? "No se pudo enviar por WhatsApp." });
      return;
    }
    setGpsStatus({ ok: true, text: "Enviado por WhatsApp ✅" });
  }

  async function save(name: string, phone: string) {
    const failed = await onContact(name, phone);
    if (!failed) setEditing(false);
    return failed;
  }

  // Admin (exento del cuadre y con prioridad, #120) y Prioridad (solo la prioridad). Activarlos
  // pide confirmar, con lo que cambia cada uno; quitarlos es directo.
  const [saving, setSaving] = useState<"admin" | "priority" | null>(null);
  const [savingFailed, setSavingFailed] = useState(false);
  const [confirming, setConfirming] = useState<"admin" | "priority" | null>(null);
  async function toggle(which: "admin" | "priority", on: boolean) {
    setSaving(which);
    setSavingFailed(false);
    await (which === "admin" ? onAdmin(on) : onPriority(on)).catch(() => setSavingFailed(true));
    setSaving(null);
  }
  const ask = (which: "admin" | "priority", on: boolean) => (on ? setConfirming(which) : toggle(which, false));

  const mine = trips.filter((t) => t.courierId === courier.id);
  const current = mine.find((t) => isTripOpen(t));
  // De asignado a entregado: lo que le toma un viaje completo.
  const times = mine.flatMap((t) => (t.status === "delivered" && t.assignedAt && t.deliveredAt ? [Date.parse(t.deliveredAt) - Date.parse(t.assignedAt)] : []));
  const average = times.length > 0 ? times.reduce((sum, ms) => sum + ms, 0) / times.length / 1000 : null;

  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4 text-xs">
      <section>
        <Heading>Asignación</Heading>
        <div className="flex flex-col gap-1.5">
          <Switch
            on={!!courier.isAdmin}
            busy={saving !== null}
            title="Admin"
            text="Exento del cuadre semanal y con prioridad en la asignación."
            onClick={() => ask("admin", !courier.isAdmin)}
          />
          <Switch
            on={!!courier.isPriority}
            busy={saving !== null}
            title="Prioridad"
            text="Se le prefiere un poco al asignar. Sigue pagando el cuadre."
            onClick={() => ask("priority", !courier.isPriority)}
          />
        </div>
        {savingFailed && <p className="mt-1.5 rounded-lg bg-danger-soft px-2.5 py-1.5 text-[11px] font-medium text-danger">No se pudo guardar. Intenta de nuevo.</p>}
        {confirming === "admin" && (
          <ConfirmDialog
            title={`¿Marcar a ${courier.name} como Admin?`}
            points={[
              "Queda exento del cuadre semanal: nunca se le bloquea ni se le desconecta por deber la semana.",
              "Tiene prioridad en la asignación: se le prefiere cuando está igual de cerca que otra moto.",
              "Es para quienes dirigen la agencia y también salen a domiciliar.",
            ]}
            confirmLabel="Sí, marcar Admin"
            tone="primary"
            onConfirm={() => toggle("admin", true)}
            onClose={() => setConfirming(null)}
          />
        )}
        {confirming === "priority" && (
          <ConfirmDialog
            title={`¿Darle prioridad a ${courier.name}?`}
            points={[
              "Se le prefiere un poco entre los domiciliarios cuando está igual de cerca que otra moto.",
              "No le quita un pedido a una moto mucho mejor ubicada.",
              "Sigue pagando el cuadre semanal como los demás.",
            ]}
            confirmLabel="Sí, dar prioridad"
            tone="primary"
            onConfirm={() => toggle("priority", true)}
            onClose={() => setConfirming(null)}
          />
        )}
      </section>

      {!courier.simulated && <CourierAppAccess courierId={courier.id} />}

      <section>
        <Heading>Viaje en curso</Heading>
        {!loaded ? (
          <p className="animate-pulse text-ink-3">Cargando…</p>
        ) : current ? (
          <div className="rounded-xl bg-clapi-soft px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-clapi-ink">
              <span className="font-mono font-semibold">{current.code}</span>
              {current.assignedAt && <span className="font-medium tabular-nums">{elapsedLabel(new Date(current.assignedAt), now)} en la calle</span>}
            </div>
            <p className="mt-1 truncate font-semibold">{current.originRestaurantName}</p>
            <p className="truncate text-ink-2">{current.deliveryAddress}</p>
          </div>
        ) : (
          <p className="text-ink-3">Sin viaje en curso</p>
        )}
      </section>

      <section>
        <Heading>Ritmo</Heading>
        <dl>
          <Row label="Promedio por entrega">
            {average !== null ? `${durationLabel(average)} · ${times.length} ${times.length === 1 ? "entrega" : "entregas"}` : <span className="font-normal text-ink-3">Sin entregas todavía</span>}
          </Row>
          <Row label="Último viaje recibido">
            {courier.lastAssignedAt ? `hace ${elapsedLabel(new Date(courier.lastAssignedAt), now)}` : <span className="font-normal text-ink-3">Aún no recibe viajes</span>}
          </Row>
        </dl>
      </section>

      {failed ? (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-danger-soft px-3 py-2 text-danger">
          No se pudo cargar la ficha.
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
            className="flex shrink-0 items-center gap-1 font-semibold"
          >
            <RotateCcw size={12} /> Reintentar
          </button>
        </div>
      ) : !profile ? (
        <p className="animate-pulse text-ink-3">Cargando ficha…</p>
      ) : editing ? (
        <ContactForm courier={courier} onSave={save} onCancel={() => setEditing(false)} />
      ) : (
        <>
          <section>
            <Heading>GPS</Heading>
            <dl>
              <Row label="Identificador">
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  {profile.gpsDeviceId ? (
                    <span className="font-mono">{profile.gpsDeviceId}</span>
                  ) : (
                    <button type="button" onClick={createGpsId} className="font-semibold text-clapi-ink underline underline-offset-2">
                      Generar
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={sendingGps}
                    onClick={sendGpsWhatsApp}
                    className="ease-ui inline-flex items-center gap-1 rounded-lg bg-clapi-soft px-2.5 py-1 text-[11px] font-semibold text-clapi-ink disabled:opacity-50 can-hover:hover:bg-clapi can-hover:hover:text-white"
                  >
                    <Send size={11} /> {sendingGps ? "Enviando…" : "Enviar por WhatsApp"}
                  </button>
                </span>
              </Row>
              <Row label="Activación">
                {profile.onboardingCompletedAt && profile.gpsConsentAt ? (
                  <span className="text-ok">Activa · datos autorizados</span>
                ) : profile.onboardingCompletedAt ? (
                  <span className="font-normal text-ink-3">🧪 Número de prueba (sin activación)</span>
                ) : profile.gpsConsentAt ? (
                  <span className="text-warn">Autorizó datos · falta señal GPS</span>
                ) : (
                  <span className="font-normal text-ink-3">Pendiente (al escribir «hola»)</span>
                )}
              </Row>
            </dl>
            {gpsStatus && (
              <p className={`mt-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${gpsStatus.ok ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger"}`}>
                {gpsStatus.text}
              </p>
            )}
          </section>

          <button
            type="button"
            onClick={() => setEditing(true)}
            className="ease-ui flex h-9 items-center justify-center gap-1.5 rounded-lg bg-sunken font-semibold text-ink-2 can-hover:hover:bg-clapi-soft can-hover:hover:text-clapi-ink"
          >
            <Pencil size={13} /> Editar nombre o número
          </button>
        </>
      )}
    </div>
  );
}
