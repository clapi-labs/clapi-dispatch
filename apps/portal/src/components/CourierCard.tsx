"use client";

import { signalState } from "@dispatch/shared/domain/gps";
import { isTripOpen, PHASE_LABEL, tripPhase } from "@dispatch/shared/domain/phase";
import { Check, ChevronDown, Copy, Eye, LocateFixed, Power, PowerOff, Siren, Trash2, WifiOff } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { CourierDetails } from "@/components/CourierDetails";
import { ConfirmDialog } from "@/components/Modal";
import { PhoneLink } from "@/components/PhoneLink";
import { PhotoButton } from "@/components/PhotoButton";
import { useTrips } from "@/components/TripsProvider";
import { chatHref } from "@/lib/chat";
import { copyText } from "@/lib/clipboard";
import { COURIER_STATUS } from "@/lib/courier-status";
import { elapsedLabel, formatPhone, timeOfDay } from "@/lib/format";
import type { Courier } from "@/lib/types";

export function CourierCard({
  courier,
  now,
  onChange,
  onEmergency,
  onRemove,
  onPhoto,
  onAdmin,
  onPriority,
  onContact,
}: {
  courier: Courier;
  /** La hora con la que se calcula si la moto sigue «en vivo» (la página la avanza sola). */
  now: number;
  /** `waiveDues`: la central confirmó conectarla aunque debe el cuadre semanal. */
  onChange: (next: Courier["status"], opts?: { waiveDues?: boolean }) => void;
  onEmergency: (on: boolean) => void;
  onRemove: () => void;
  onPhoto: (photo: string | null) => Promise<void>;
  /** Marca o desmarca al administrador: exento del cuadre semanal y con prioridad en la asignación (#120). */
  onAdmin: (on: boolean) => Promise<void>;
  /** Marca o desmarca la prioridad en la asignación, sin ser administrador. */
  onPriority: (on: boolean) => Promise<void>;
  /** Cambia el nombre o el número; devuelve el error que mostrar, o null si guardó. */
  onContact: (name: string, phone: string) => Promise<string | null>;
}) {
  const status = COURIER_STATUS[courier.status];
  const { trips } = useTrips();
  // En un viaje, lo que importa es en qué va: se ve sin abrir «Ver más».
  const open = trips.filter((t) => t.courierId === courier.id && isTripOpen(t));
  const current = courier.status === "busy" ? open[open.length - 1] : undefined;
  const located = courier.lat != null && courier.lng != null;
  // En vivo, sin señal (con la hora de su última ubicación) o sin ubicación.
  const signal = signalState(courier, now);
  // «Sin configurar» es solo para la que todavía no tiene identificador de GPS.
  // Con identificador y sin ubicación es «sin señal»: las ubicaciones se borran
  // a las 24 horas, y eso no la desconfigura.
  const unconfigured = signal === "none" && !courier.hasGps;
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const off = courier.status === "offline";
  const emergency = courier.status === "paused";
  const [confirmingEmergency, setConfirmingEmergency] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [confirmingDues, setConfirmingDues] = useState(false);
  // Con muchos motorizados la tarjeta se queda en el resumen; el resto se abre a pedido.
  const [expanded, setExpanded] = useState(false);
  // En el celular, el GPS va en una etiqueta a la derecha, junto a los viajes de hoy; en pantalla grande, en su caja.
  const since = courier.locationUpdatedAt ? elapsedLabel(new Date(courier.locationUpdatedAt), new Date(now)) : null;
  const gpsShort = unconfigured ? "Sin configurar" : signal === "live" ? `En vivo${since ? ` · ${since}` : ""}` : signal === "still" ? `Quieto${since ? ` · ${since}` : ""}` : `Sin señal${signal !== "none" && since ? ` · ${since}` : ""}`;
  const gpsShortTone = unconfigured ? "bg-sunken text-ink-3" : signal === "live" || signal === "still" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn";

  return (
    <article className={`card flex flex-col gap-4 p-4 ${emergency ? "ring-2 ring-danger" : ""}`}>
      <div className="flex items-center gap-3">
        <span className="relative h-12 w-12 shrink-0">
          <PhotoButton name={courier.name} photo={courier.photo} className="h-12 w-12 bg-clapi text-sm text-white" onChange={onPhoto} />
          <span
            className={`pointer-events-none absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full ring-[3px] ring-surface ${status.dot}`}
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5 font-semibold">
            <span className="truncate">{courier.name}</span>
            {/* Admin de la agencia que también domicilia: exento del cuadre y preferido en empates (#120). */}
            {courier.isAdmin && (
              <span title="Admin: exento del cuadre semanal y con prioridad en la asignación" className="shrink-0 rounded-md bg-clapi-soft px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-clapi-ink">
                Admin
              </span>
            )}
            {courier.isPriority && !courier.isAdmin && (
              <span title="Prioridad en la asignación" className="shrink-0 rounded-md bg-clapi-soft px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-clapi-ink">
                Prioridad
              </span>
            )}
          </p>
          <div className="min-w-0">
          <span className={`mt-0.5 inline-block rounded-md px-2 py-0.5 text-xs font-semibold ${status.chip}`}>
            {current ? (
              <>
                {PHASE_LABEL[tripPhase(current)]} · <span className="whitespace-nowrap">{current.code}</span>
                {open.length > 1 ? ` · +${open.length - 1}` : ""}
              </>
            ) : (
              status.label
            )}
          </span>
          {/* Pendientes de regreso: lo que le debe a un restaurante. No lo deja ocupado. */}
          {courier.returnDebts && (
            <Link
              href="/pendientes"
              title="Pendientes de regreso"
              className="ml-1.5 mt-0.5 inline-block rounded-md bg-gold-soft px-2 py-0.5 text-xs font-semibold text-gold-ink can-hover:hover:brightness-95"
            >
              {[
                courier.returnDebts.datafono && `💳 ${courier.returnDebts.datafono > 1 ? `${courier.returnDebts.datafono} datáfonos` : "Datáfono"}`,
                courier.returnDebts.plata && `💵 Debe ${courier.returnDebts.plata > 1 ? `${courier.returnDebts.plata} pedidos` : "plata"}`,
                courier.returnDebts.pedido && `📦 Devolver ${courier.returnDebts.pedido > 1 ? `${courier.returnDebts.pedido} pedidos` : "pedido"}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Link>
          )}
          {/* Cuadre semanal vencido: no se conecta escribiendo hola hasta que la central marque «Pagó» en Finanzas. */}
          {courier.owesDues && (
            <Link
              href="/arqueo"
              title="Cuadre semanal pendiente"
              className="ml-1.5 mt-0.5 inline-block rounded-md bg-danger-soft px-2 py-0.5 text-xs font-semibold text-danger can-hover:hover:brightness-95"
            >
              Debe cuadre
            </Link>
          )}
          {/* Usa la app y no tiene los avisos activos: sin ellos solo se entera de un pedido con la app abierta. */}
          {courier.noAlerts && (
            <span title="No tiene los avisos activados en su celular: pídele que los active en la app" className="ml-1.5 mt-0.5 inline-block rounded-md bg-warn-soft px-2 py-0.5 text-xs font-semibold text-warn">
              Sin avisos
            </span>
          )}
          {courier.simulator && (
            <span className="ml-1.5 mt-0.5 inline-block rounded-md bg-clapi-soft px-2 py-0.5 text-xs font-semibold text-clapi-ink">
              {courier.simulator.role === "simulated"
                ? `🧪 Simulada${courier.simulator.partner ? ` · la controla ${courier.simulator.partner}` : ""}`
                : courier.simulator.role === "real"
                  ? "📡 Moto real con GPS · solo viajes de prueba"
                  : `🧪 Número de prueba${courier.simulator.partner ? ` · controla a ${courier.simulator.partner}` : " · libre"}`}
            </span>
          )}
          </div>
          {/* Celular: una fila aparte para que nada compita con el nombre ni con el estado. */}
          <div className="mt-2 flex items-center justify-between gap-2 sm:hidden">
            <a
              href={located && signal !== "none" ? `https://www.google.com/maps?q=${courier.lat},${courier.lng}` : undefined}
              target="_blank"
              rel="noreferrer"
              aria-disabled={!located || signal === "none"}
              className={`min-w-0 truncate whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ${gpsShortTone} ${located && signal !== "none" ? "" : "pointer-events-none"}`}
            >
              {gpsShort}
            </a>
            <span className="shrink-0 whitespace-nowrap" title="Viajes de hoy">
              <span className="text-xl font-extrabold tabular-nums leading-none">{courier.deliveriesThisShift}</span> <span className="text-[11px] text-ink-3">hoy</span>
            </span>
          </div>
        </div>
      </div>

      <div className="hidden grid-cols-2 gap-2 text-xs sm:grid">
        <div className="rounded-xl bg-sunken px-3 py-2">
          <p className="text-ink-3">Viajes hoy</p>
          <p className="text-base font-bold tabular-nums">{courier.deliveriesThisShift}</p>
        </div>
        {/* GPS por separado del turno (#53): siempre visible, esté o no conectado. */}
        <a
          href={located && signal !== "none" ? `https://www.google.com/maps?q=${courier.lat},${courier.lng}` : undefined}
          target="_blank"
          rel="noreferrer"
          aria-disabled={!located || signal === "none"}
          title={located && signal !== "none" ? "Abrir su última ubicación en el mapa" : undefined}
          className={`ease-ui flex flex-col justify-center rounded-xl px-3 py-2 ${
            unconfigured
              ? "pointer-events-none bg-sunken text-ink-3"
              : signal === "none"
                ? "pointer-events-none bg-warn-soft text-warn"
              : signal === "live" || signal === "still"
                ? "bg-ok-soft text-ok can-hover:hover:bg-ok can-hover:hover:text-white"
                : "bg-warn-soft text-warn can-hover:hover:bg-warn can-hover:hover:text-white"
          }`}
        >
          {unconfigured ? (
            <>
              <span className="flex items-center gap-1 text-sm font-semibold">
                <LocateFixed size={14} /> GPS sin configurar
              </span>
              <span className="text-[11px] opacity-80">Sin identificador</span>
            </>
          ) : signal === "none" ? (
            <>
              <span className="flex items-center gap-1 text-sm font-semibold">
                <WifiOff size={14} /> Sin señal
              </span>
              <span className="text-[11px] opacity-80">Sin reportes en las últimas 24 h</span>
            </>
          ) : signal === "live" ? (
            <>
              <span className="flex items-center gap-1.5 text-sm font-semibold">
                <span className="h-2 w-2 animate-pulse rounded-full bg-ok" /> En vivo
              </span>
              {courier.locationUpdatedAt && (
                <span className="text-[11px] opacity-80">hace {elapsedLabel(new Date(courier.locationUpdatedAt), new Date(now))}</span>
              )}
            </>
          ) : signal === "still" ? (
            <>
              <span className="flex items-center gap-1.5 text-sm font-semibold">
                <span className="h-2 w-2 rounded-full bg-ok" /> Quieto
              </span>
              {courier.locationUpdatedAt && (
                <span className="text-[11px] opacity-80">hace {elapsedLabel(new Date(courier.locationUpdatedAt), new Date(now))}</span>
              )}
            </>
          ) : (
            <>
              <span className="flex items-center gap-1 text-sm font-semibold">
                <WifiOff size={14} /> Sin señal
              </span>
              {courier.locationUpdatedAt && (
                <span className="text-[11px] opacity-80">
                  desde {timeOfDay(courier.locationUpdatedAt)} · hace {elapsedLabel(new Date(courier.locationUpdatedAt), new Date(now))}
                </span>
              )}
            </>
          )}
        </a>
      </div>

      {/* Su ruta, la misma que le llega por WhatsApp: los regresos al restaurante van como paradas. */}
      {courier.route && courier.route.length > 0 && (
        <div className="rounded-xl bg-sunken px-3 py-2 text-xs">
          <p className="mb-1 text-ink-3">Ruta</p>
          <ol className="flex flex-col gap-0.5">
            {courier.route.map((stop, i) => (
              <li key={i} className={`flex gap-1.5 ${i === 0 ? "font-semibold text-ink" : "text-ink-2"}`}>
                <span className="w-4 shrink-0 tabular-nums text-ink-3">{i + 1}.</span>
                <span className={stop.kind === "B" ? "text-gold-ink" : undefined}>
                  {stop.kind === "B" ? "↩ " : ""}
                  {stop.text}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Cómo responde al mensaje: para exigirle al que siempre se demora en salir. */}
      {courier.seenStats && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-ink-3" title="Últimos 7 días">
          <Eye size={12} className="shrink-0" />
          {courier.seenStats.avgMinutes != null ? (
            <span>
              Confirma en <strong className={courier.seenStats.avgMinutes > 3 ? "text-danger" : "text-ink-2"}>{courier.seenStats.avgMinutes} min</strong> en
              promedio ({courier.seenStats.confirmed} {courier.seenStats.confirmed === 1 ? "pedido" : "pedidos"})
            </span>
          ) : (
            <span>Sin confirmaciones</span>
          )}
          {courier.seenStats.reminders > 0 && (
            <span className="text-warn">
              · {courier.seenStats.reminders} {courier.seenStats.reminders === 1 ? "recordatorio" : "recordatorios"}
            </span>
          )}
          <span>· 7 días</span>
        </p>
      )}

      {/* El número solo se copia: para el chat y la llamada están los botones de abajo. */}
      <button
        type="button"
        onClick={async () => {
          if (await copyText(formatPhone(courier.phone).replace(/\s/g, ""))) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }
        }}
        title="Copiar el número"
        className="ease-ui -my-1 flex items-center gap-1.5 self-start rounded-md py-1 text-xs text-ink-3 can-hover:hover:text-clapi-ink"
      >
        {copied ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
        {copied ? "Copiado" : formatPhone(courier.phone)}
      </button>

      <div className="flex gap-2">
        {/* Donde estaba Activar / Pausar: abrir su chat en el portal o llamarlo. */}
        <PhoneLink phone={courier.phone} name={courier.name} iconOnly wide />
        <PhoneLink phone={courier.phone} name={courier.name} call iconOnly wide />
        {/* Encendido de ida y vuelta: verde si está conectado (tocar lo desconecta), apagado
            si no (tocar lo conecta). En emergencia no se toca. */}
        <button
          type="button"
          disabled={emergency}
          onClick={() => (off ? (courier.owesDues ? setConfirmingDues(true) : onChange("available")) : setConfirmingOff(true))}
          aria-label={off ? "Conectar" : "Desconectar"}
          title={off ? "Conectar" : "Desconectar"}
          className={`ease-ui flex h-10 w-10 items-center justify-center rounded-xl disabled:opacity-40 ${
            off
              ? "bg-sunken text-ink-3 can-hover:hover:bg-ok-soft can-hover:hover:text-ok"
              : "bg-ok-soft text-ok can-hover:hover:bg-danger-soft can-hover:hover:text-danger"
          }`}
        >
          {off ? <PowerOff size={15} /> : <Power size={15} />}
        </button>
        <button
          type="button"
          onClick={() => (emergency ? onEmergency(false) : setConfirmingEmergency(true))}
          aria-label={emergency ? "Quitar la emergencia" : "Marcar emergencia"}
          title={emergency ? "Quitar la emergencia" : "Marcar emergencia"}
          className={`ease-ui flex h-10 w-10 items-center justify-center rounded-xl ${
            emergency ? "bg-danger text-white" : "bg-sunken text-ink-3 can-hover:hover:bg-danger-soft can-hover:hover:text-danger"
          }`}
        >
          <Siren size={15} />
        </button>
        <button
          type="button"
          disabled={courier.status === "busy"}
          onClick={() => setConfirming(true)}
          aria-label="Quitar de la flota"
          className="ease-ui flex h-10 w-10 items-center justify-center rounded-xl bg-sunken text-ink-3 disabled:opacity-40 can-hover:hover:bg-danger-soft can-hover:hover:text-danger"
        >
          <Trash2 size={15} />
        </button>
      </div>

      {emergency && (
        <p className="-mt-1 rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger">
          No recibe pedidos y su bot está pausado.{" "}
          <Link href={chatHref(courier.phone)} className="font-semibold underline underline-offset-2">
            Abrir su chat
          </Link>
        </p>
      )}

      {confirmingOff && (
        <ConfirmDialog
          title={`¿Desconectar a ${courier.name}?`}
          points={[
            "No le llegan más pedidos.",
            ...(open.length ? ["Lo que no ha recogido se asigna a otra moto y termina lo que ya lleva."] : []),
            "Vuelve a conectarse cuando le escriba al bot, o tocando aquí el mismo botón.",
          ]}
          confirmLabel="Sí, desconectar"
          onConfirm={() => onChange("offline")}
          onClose={() => setConfirmingOff(false)}
        />
      )}

      {confirmingDues && (
        <ConfirmDialog
          title={`${courier.name} tiene pendiente el cuadre de la semana pasada. ¿Conectar igual?`}
          points={[
            "Recibe pedidos normalmente mientras siga en turno.",
            "Si se desconecta y vuelve a escribir activo, el bot le pide otra vez que cuadre.",
            "Al cuadrar, márcalo con «Pagó» en Finanzas.",
          ]}
          confirmLabel="Conectar igual"
          onConfirm={() => onChange("available", { waiveDues: true })}
          onClose={() => setConfirmingDues(false)}
        />
      )}

      {confirmingEmergency && (
        <ConfirmDialog
          title={`¿Marcar a ${courier.name} en emergencia?`}
          points={[
            "No le llegan más pedidos.",
            "El bot deja de responderle y su chat queda fijado arriba en Conversaciones.",
            "Lo que lleva sigue a su nombre: decide tú si reasignarlo.",
          ]}
          confirmLabel="Sí, marcar"
          onConfirm={() => onEmergency(true)}
          onClose={() => setConfirmingEmergency(false)}
        />
      )}

      {confirming && (
        <ConfirmDialog
          title={`¿Quitar a ${courier.name} de la flota?`}
          points={[
            "Deja de recibir viajes desde ya, y le llega un aviso por WhatsApp.",
            "Si escribe pidiendo volver, su chat te llega a Conversaciones.",
            "Sus viajes y su historial se conservan: si lo agregas de nuevo con el mismo número, vuelve con ellos.",
          ]}
          confirmLabel="Sí, quitarlo"
          onConfirm={onRemove}
          onClose={() => setConfirming(false)}
        />
      )}

      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="ease-ui -my-1 flex h-9 items-center justify-center gap-1 rounded-lg text-xs font-semibold text-ink-3 can-hover:hover:bg-sunken can-hover:hover:text-ink-2"
      >
        {expanded ? "Ver menos" : "Ver más"}
        <ChevronDown size={14} className={`ease-ui ${expanded ? "rotate-180" : ""}`} />
      </button>

      {expanded && <CourierDetails courier={courier} onAdmin={onAdmin} onPriority={onPriority} onContact={onContact} />}
    </article>
  );
}
