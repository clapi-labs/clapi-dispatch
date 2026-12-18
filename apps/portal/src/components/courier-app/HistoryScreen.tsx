"use client";

import type { AppHistoryItem, HistoryStatus } from "@dispatch/shared/db";
import { clock, pesos, telHref } from "@dispatch/shared/domain/courier-app";
import { Banknote, ChevronRight, CreditCard, MapPin, Search, Store, User, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";


import { CopyPhone } from "./CopyPhone";
import { Card, Pill } from "./ui";

const STATUS_META: Record<HistoryStatus, { label: string; tone: "ok" | "info" | "warn" | "danger" }> = {
  delivered: { label: "Entregado", tone: "ok" },
  gate: { label: "En portería", tone: "ok" },
  undelivered: { label: "No entregado", tone: "warn" },
  cancelled: { label: "Cancelado", tone: "danger" },
};

function readablePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^57(?=3\d{9}$)/, "");
  return /^3\d{9}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : phone;
}

/**
 * «Historial»: únicamente pedidos del día actual (entregados, en portería, no entregados y cancelados),
 * con buscador por código o restaurante y detalle completo en hoja inferior.
 */
export function HistoryScreen() {
  const [items, setItems] = useState<AppHistoryItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<AppHistoryItem | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/m/historial", { cache: "no-store" })
      .then((res) => {
        if (res.status === 401) {
          window.location.replace("/m/login");
          return null;
        }
        return res.ok ? (res.json() as Promise<AppHistoryItem[]>) : [];
      })
      .then((data) => {
        if (alive && data) setItems(data);
      })
      .catch(() => {
        if (alive) setItems([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    if (!items) return [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.code.toLowerCase().includes(q) || i.restaurant.toLowerCase().includes(q),
    );
  }, [items, query]);

  return (
    <div className="flex flex-1 flex-col">
      <header className="shrink-0 border-b border-white/10 bg-clapi-deep px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 text-white">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-extrabold tracking-[-0.02em]">Historial de hoy</h1>
          <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold text-gold tabular-nums">
            {items ? `${items.length} ${items.length === 1 ? "pedido" : "pedidos"}` : "…"}
          </span>
        </div>

        {/* Buscador rápido por código o restaurante */}
        <div className="relative mt-2.5">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-white/45" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por código (A-48) o restaurante…"
            aria-label="Buscar por código o restaurante"
            className="h-9 w-full rounded-xl bg-white/10 pr-8 pl-9 text-sm text-white placeholder:text-white/45 ring-1 ring-white/15 focus:bg-white/15 focus:ring-gold focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Limpiar búsqueda"
              className="absolute top-1/2 right-2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-white/60 hover:text-white"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </header>

      <div className="flex flex-1 flex-col gap-2.5 p-3">
        {!items ? (
          <div className="flex flex-col gap-2">
            <div className="h-16 animate-pulse rounded-2xl bg-surface ring-1 ring-line" />
            <div className="h-16 animate-pulse rounded-2xl bg-surface ring-1 ring-line" />
          </div>
        ) : filtered.length === 0 ? (
          <Card className="py-8 text-center">
            <p className="text-sm font-bold text-ink">{query ? "Sin coincidencias" : "Aún no tienes pedidos cerrados hoy"}</p>
            <p className="mt-1 text-xs text-ink-3">
              {query ? "Prueba con otro código o nombre de restaurante." : "Cuando entregues o canceles un pedido, aparecerá aquí."}
            </p>
          </Card>
        ) : (
          <Card className="flex flex-col divide-y divide-line !p-0">
            {filtered.map((item) => {
              const meta = STATUS_META[item.status];
              return (
                <button
                  key={`${item.id}-${item.at}`}
                  type="button"
                  onClick={() => setSelected(item)}
                  className="ease-ui flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-sunken"
                >
                  <span className="inline-flex shrink-0 items-center rounded-lg bg-gold px-2 py-1 text-xs font-extrabold text-clapi-deep">
                    {item.code}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-extrabold text-ink">{item.restaurant}</p>
                      <span className="shrink-0 text-[11px] font-medium text-ink-3 tabular-nums">{clock(item.at)}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Pill tone={meta.tone}>{meta.label}</Pill>
                      {item.collectAmount !== null && (
                        <span className="rounded-full bg-gold-soft px-2 py-0.5 text-[11px] font-bold text-gold-ink tabular-nums">
                          Cobro {pesos(item.collectAmount)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1 text-right">
                    <span className="text-sm font-extrabold tabular-nums text-clapi">{pesos(item.deliveryFee)}</span>
                    <ChevronRight size={16} className="text-ink-3" aria-hidden />
                  </div>
                </button>
              );
            })}
          </Card>
        )}
      </div>

      {/* Hoja de detalle completo del pedido */}
      {selected && <HistoryDetailSheet item={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function HistoryDetailSheet({ item, onClose }: { item: AppHistoryItem; onClose: () => void }) {
  const meta = STATUS_META[item.status];
  return (
    <div
      className="fixed inset-0 z-50 flex items-end bg-clapi-deep/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle del pedido ${item.code}`}
      onClick={onClose}
    >
      <div
        className="mx-auto flex w-full max-w-md flex-col gap-3 rounded-t-[24px] bg-surface p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto h-1 w-10 rounded-full bg-line" aria-hidden />

        {/* Encabezado detalle */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="rounded-xl bg-gold px-2.5 py-1 text-base font-extrabold text-clapi-deep">{item.code}</span>
            <Pill tone={meta.tone}>{meta.label}</Pill>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-ink-3 tabular-nums">{clock(item.at)}</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar detalle"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-sunken text-ink-2"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Restaurante y Dirección */}
        <div className="flex flex-col gap-2 rounded-2xl bg-canvas p-3 ring-1 ring-line">
          <div className="flex items-center gap-2">
            <Store size={15} className="shrink-0 text-clapi" aria-hidden />
            <p className="text-sm font-extrabold text-ink">{item.restaurant}</p>
          </div>
          <div className="flex items-start gap-2">
            <MapPin size={15} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
            <p className="text-xs font-medium leading-snug text-ink-2">{item.deliveryAddress}</p>
          </div>
        </div>

        {/* Cliente */}
        {(item.customerName || item.customerPhone) && (
          <div className="flex items-center gap-2 rounded-2xl bg-canvas px-3 py-2 ring-1 ring-line">
            <User size={15} className="shrink-0 text-ink-2" aria-hidden />
            <div className="min-w-0 flex-1">
              {item.customerName && <p className="truncate text-xs font-bold text-ink">{item.customerName}</p>}
              {item.customerPhone && <p className="text-sm font-extrabold tabular-nums text-ink">{readablePhone(item.customerPhone)}</p>}
            </div>
            {item.customerPhone && <CopyPhone phone={item.customerPhone} call={telHref(item.customerPhone)} />}
          </div>
        )}

        {/* Valores: Domicilio + Efectivo/Datáfono a cobrar */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-2xl bg-clapi-soft/75 px-3 py-2.5 ring-1 ring-clapi/15">
            <p className="text-[10px] font-bold uppercase tracking-wide text-ink-3">Valor domicilio</p>
            <p className="mt-0.5 text-lg font-extrabold tabular-nums text-clapi">{pesos(item.deliveryFee)}</p>
          </div>

          <div
            className={`rounded-2xl px-3 py-2.5 ring-1 ${
              item.collectAmount !== null ? "bg-gold-soft ring-gold/50" : "bg-canvas ring-line"
            }`}
          >
            <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-ink-3">
              {item.paymentMethod === "datafono" ? <CreditCard size={11} aria-hidden /> : <Banknote size={11} aria-hidden />}
              {item.collectAmount !== null
                ? item.paymentMethod === "datafono"
                  ? "Cobro datáfono"
                  : "Efectivo a cobrar"
                : "Pago del pedido"}
            </p>
            <p className="mt-0.5 text-lg font-extrabold tabular-nums text-ink">
              {item.collectAmount !== null ? pesos(item.collectAmount) : "Ya pagado"}
            </p>
          </div>
        </div>

        {item.notes && (
          <p className="rounded-xl bg-sunken px-3 py-2 text-xs leading-relaxed text-ink-2">
            <strong className="text-ink">Nota: </strong>
            {item.notes}
          </p>
        )}
      </div>
    </div>
  );
}
