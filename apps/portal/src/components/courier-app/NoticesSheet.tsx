"use client";

import { clock } from "@dispatch/shared/domain/courier-app";
import { BellRing, X } from "lucide-react";
import { useEffect } from "react";

import { useCourierApp } from "./CourierProvider";

/**
 * «Avisos»: lo que se le avisó en el último día (cancelaciones, cambios, «comida lista», la
 * central…) con el texto completo. La notificación del celular se descarta o llega recortada;
 * aquí queda para volver a leerlo, y es lo que hay si no tiene avisos activados.
 */
export function NoticesSheet() {
  const { home, noticesOpen, setNoticesOpen, markNoticesSeen } = useCourierApp();
  useEffect(() => {
    if (noticesOpen) markNoticesSeen();
  }, [noticesOpen, markNoticesSeen]);
  if (!noticesOpen) return null;
  const notices = home?.notices ?? [];
  const close = () => setNoticesOpen(false);
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-clapi-deep/60 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label="Avisos" onClick={close}>
      <div
        className="mx-auto flex max-h-[80dvh] w-full max-w-md flex-col rounded-t-[24px] bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 shrink-0 rounded-full bg-line" aria-hidden />
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-extrabold text-ink">Avisos de hoy</h2>
          <button type="button" onClick={close} aria-label="Cerrar" className="flex h-8 w-8 items-center justify-center rounded-full bg-sunken text-ink-2">
            <X size={16} />
          </button>
        </div>
        {notices.length === 0 ? (
          <p className="py-6 text-center text-sm font-medium text-ink-2">Todavía no hay avisos. Aquí quedan las cancelaciones, los cambios y lo que diga la central.</p>
        ) : (
          <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain">
            {notices.map((n) => (
              <li key={n.id} className="rounded-2xl bg-sunken px-3.5 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm font-extrabold text-ink">{n.title}</p>
                  <p className="shrink-0 text-[11px] font-semibold tabular-nums text-ink-3">{clock(n.at)}</p>
                </div>
                <p className="mt-1 whitespace-pre-line text-[13px] leading-snug text-ink-2">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** El ícono de la cabecera: abre la lista y marca cuántos avisos no ha leído. */
export function NoticesButton() {
  const { unreadNotices, setNoticesOpen } = useCourierApp();
  return (
    <button
      type="button"
      onClick={() => setNoticesOpen(true)}
      aria-label={unreadNotices ? `Avisos, ${unreadNotices} sin leer` : "Avisos"}
      className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-white/15 focus-visible:outline-gold"
    >
      <BellRing size={16} aria-hidden />
      {unreadNotices > 0 && (
        <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-extrabold leading-none text-white">
          {unreadNotices > 9 ? "9+" : unreadNotices}
        </span>
      )}
    </button>
  );
}
