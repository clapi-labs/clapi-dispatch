"use client";

import { COURIER_NOTE_MAX } from "@dispatch/shared/domain/courier-app";
import { Pencil, Pin, StickyNote } from "lucide-react";
import { useState } from "react";

/** El pedido al que se le está escribiendo la nota. */
export type NoteTarget = { tripId: number; code: string; note: string | null };

const PAPER = "bg-[#fff3b0] text-[#4a3a00] shadow-[0_6px_14px_-6px_rgb(74_58_0/0.45)] ring-1 ring-[#e8d26a]/70";

/** El pin rojo que clava la nota, arriba a la izquierda. */
function PushPin({ dropping = false }: { dropping?: boolean }) {
  return (
    <span className="pointer-events-none absolute -top-2.5 left-3 z-10 -rotate-12" aria-hidden>
      <Pin size={20} strokeWidth={1.8} className={`fill-danger text-danger ${dropping ? "animate-pin-drop" : ""}`} />
    </span>
  );
}

/** La nota pegada al pedido con su pin, o el botón para ponerle una. `fresh`: la acaba de guardar, cae y el pin la clava. */
export function OrderNote({ note, fresh = false, onEdit }: { note: string | null; fresh?: boolean; onEdit: () => void }) {
  if (!note) {
    return (
      <button
        type="button"
        onClick={onEdit}
        className="ease-ui flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-ink-3/40 text-xs font-bold text-ink-2 active:bg-sunken"
      >
        <StickyNote size={14} aria-hidden />
        Agregar nota
      </button>
    );
  }
  return (
    <button type="button" onClick={onEdit} aria-label={`Editar nota: ${note}`} className="relative mt-3 block w-full text-left">
      <PushPin dropping={fresh} />
      <span className={`flex items-start gap-2 rounded-lg px-3 pt-4 pb-2.5 ${PAPER} ${fresh ? "animate-note-stick" : ""}`}>
        <span className="line-clamp-4 min-w-0 flex-1 text-[13px] leading-snug font-semibold break-words whitespace-pre-line">{note}</span>
        <Pencil size={13} className="mt-0.5 shrink-0 opacity-55" aria-hidden />
      </span>
    </button>
  );
}

/**
 * Escribir la nota, sobre el mismo papel. Va arriba de la pantalla para que el
 * teclado no la tape. Si no se pudo guardar, lo escrito no se pierde.
 */
export function NoteEditor({ target, onClose, onSaved }: { target: NoteTarget; onClose: () => void; onSaved: (note: string | null) => void | Promise<void> }) {
  const [text, setText] = useState(target.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = text.trim() !== (target.note ?? "");

  async function save() {
    if (!changed) return onClose();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/m/nota", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tripId: target.tripId, note: text }),
      });
      if (res.status === 401) {
        window.location.replace("/m/login");
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string; note?: string | null };
      if (res.ok) {
        await onSaved(data.note ?? null);
        return;
      }
      setError(data.error ?? "No se pudo guardar. Intenta de nuevo.");
    } catch {
      setError("Sin conexión: no se guardó. Intenta de nuevo.");
    }
    setSaving(false);
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start bg-clapi-deep/60 px-4 pt-[calc(3rem+env(safe-area-inset-top))] backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Nota del pedido ${target.code}`}
      // Un toque afuera la cierra solo si no hay nada escrito por perder.
      onClick={() => !changed && onClose()}
    >
      <div className="relative mx-auto w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <PushPin />
        <div className={`flex flex-col gap-2 rounded-xl p-4 pt-5 ${PAPER}`}>
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-extrabold">Nota del {target.code}</h2>
            <span className="text-[11px] font-semibold tabular-nums opacity-65">
              {text.length}/{COURIER_NOTE_MAX}
            </span>
          </div>
          {/* 16 px: con menos, el iPhone acerca la pantalla al escribir. */}
          <textarea
            autoFocus
            value={text}
            maxLength={COURIER_NOTE_MAX}
            rows={4}
            onChange={(e) => setText(e.target.value)}
            placeholder="Escribe lo que necesites recordar…"
            aria-label="Nota"
            className="w-full resize-none bg-transparent text-base leading-snug font-medium outline-none placeholder:text-[#4a3a00]/45"
          />
          <p className="text-[11px] font-medium opacity-65">La central también la ve.</p>
          {error && (
            <p role="alert" className="rounded-lg bg-danger-soft px-2.5 py-1.5 text-xs font-bold text-danger">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} disabled={saving} className="ease-ui h-11 flex-1 rounded-xl bg-white/60 text-sm font-bold active:scale-[0.98] disabled:opacity-60">
              Cancelar
            </button>
            <button type="button" onClick={() => void save()} disabled={saving} className="ease-ui h-11 flex-1 rounded-xl bg-clapi text-sm font-bold text-white active:scale-[0.98] disabled:opacity-60">
              {saving ? "Guardando…" : target.note && !text.trim() ? "Quitar nota" : "Guardar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
