"use client";

import { useState } from "react";

import { Modal } from "@/components/Modal";
import { formatCOP } from "@/lib/format";
import type { Trip } from "@/lib/types";

const FIELD = "ease-ui h-10 w-full min-w-0 rounded-xl bg-sunken px-3 text-sm outline-none focus:ring-2 focus:ring-clapi/40";

/** «8.000» o «$ 8.000» → 8000; vacío o sin números → null. */
export function parsePesos(text: string): number | null {
  const digits = text.replace(/\D/g, "");
  return digits ? Number(digits) : null;
}

/**
 * «Ajustar valor» de un viaje (docs/INTERVENCION-MANUAL.md, «Ajustes en las
 * cuentas»): el domicilio y el recargo por datáfono de uno entregado, o lo
 * cobrado al cancelar. Pide el motivo; queda el rastro con el valor de antes.
 */
export function ChargeAdjustDialog({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const cancelled = trip.status === "cancelled";
  const delivered = trip.status === "delivered";
  const [fee, setFee] = useState(String(cancelled ? (trip.cancelFee ?? 0) : trip.deliveryFee));
  const [surcharge, setSurcharge] = useState(String(trip.datafonoSurcharge ?? 0));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const feeValue = parsePesos(fee);
    const surchargeValue = parsePesos(surcharge);
    if (feeValue === null || (delivered && surchargeValue === null)) return setError("Escribe los valores en pesos (0 si no se cobra).");
    if (!reason.trim()) return setError("Escribe el motivo del ajuste.");
    setBusy(true);
    setError(null);
    const body = cancelled ? { cancelFee: feeValue } : delivered ? { deliveryFee: feeValue, datafonoSurcharge: surchargeValue } : { deliveryFee: feeValue };
    const res = await fetch(`/api/trips/${trip.id}/charge`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, reason: reason.trim() }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return onClose();
    const data = await res?.json().catch(() => ({}));
    setError(typeof data?.error === "string" ? data.error : "No se pudo ajustar. Intenta de nuevo.");
  }

  return (
    <Modal label={`Ajustar valor de ${trip.code}`} onClose={onClose}>
      <p className="text-base font-semibold text-ink">Ajustar valor de {trip.code}</p>

      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        {cancelled ? "Lo cobrado al cancelar" : "Domicilio"}
        <input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="numeric" className={FIELD} autoFocus />
      </label>
      {delivered && (
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
          Recargo por datáfono
          <input value={surcharge} onChange={(e) => setSurcharge(e.target.value)} inputMode="numeric" className={FIELD} />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        Motivo
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="¿Por qué se ajusta?" className={FIELD} />
      </label>
      <p className="text-xs leading-snug text-ink-3">
        Finanzas toma el valor nuevo{trip.courierName ? ` para ${trip.courierName}` : ""}. Queda anotado quién lo cambió y el valor de antes
        {cancelled ? "" : ` (${formatCOP(trip.deliveryFee)})`}.
      </p>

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
