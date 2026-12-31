"use client";

import { signalState } from "@dispatch/shared/domain/gps";
import { Camera, CheckCircle2, Download, LogOut, MapPin, Navigation, Phone, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { BRAND } from "@/lib/brand";
import { useNow } from "@/lib/use-now";
import { canPromptInstall, isStandalone, onInstallChange, platform, promptInstall } from "@/lib/push";

import { useCourierApp } from "./CourierProvider";
import { PushCard } from "./PushCard";
import { type PreferredNav, forgetLocalPhoto, removePhoto, uploadPhoto, useLocalAvatar, usePreferredNav } from "./prefs";
import { clearBackup } from "./session-backup";
import { Avatar, BrandStripes, Card, ConfirmSheet, Pill } from "./ui";

const STATUS_BADGE = {
  available: { tone: "ok" as const, label: "En turno · Libre" },
  busy: { tone: "new" as const, label: "En turno · Con pedido" },
  paused: { tone: "danger" as const, label: "En pausa (central)" },
  offline: { tone: "warn" as const, label: "Fuera de turno" },
};

/** «573001112233» → «300 111 2233»: se lee y se dicta mejor. Lo que no es un celular colombiano va tal cual. */
function readablePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^57(?=3\d{9}$)/, "");
  return /^3\d{9}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : phone;
}

/** Reduce la foto elegida a un cuadrado liviano (256px) para guardarla sin pesar. */
function compressPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer la imagen"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Formato no compatible"));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Sin canvas"));
        const min = Math.min(img.width, img.height);
        const sx = (img.width - min) / 2;
        const sy = (img.height - min) / 2;
        ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/** Lo del navegador (instalada, se puede instalar, iPhone) no cambia con lo que pasa en la pantalla. */
const never = () => () => {};

export function ProfileScreen() {
  const { home, refresh } = useCourierApp();
  const now = useNow(5000);
  const [nav, setNav] = usePreferredNav();
  const [photo, setPhoto] = useLocalAvatar(home?.courier.photo ?? null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [photoNote, setPhotoNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const installed = useSyncExternalStore(never, isStandalone, () => false);
  const canInstall = useSyncExternalStore(onInstallChange, canPromptInstall, () => false);
  const isIos = useSyncExternalStore(never, () => platform() === "ios", () => false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!photoNote) return;
    const id = setTimeout(() => setPhotoNote(null), 2400);
    return () => clearTimeout(id);
  }, [photoNote]);

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSavingPhoto(true);
    try {
      const dataUrl = await compressPhoto(file);
      setPhoto(dataUrl);
      const saved = await uploadPhoto(dataUrl, refresh);
      setPhotoNote(saved ? { ok: true, text: "Foto actualizada" } : { ok: false, text: "No se pudo subir. Se intentará al abrir la app" });
    } catch {
      setPhotoNote({ ok: false, text: "No se pudo cargar esa imagen" });
    }
    setSavingPhoto(false);
  }

  async function onRemovePhoto() {
    setSavingPhoto(true);
    const removed = await removePhoto(refresh);
    setPhotoNote(removed ? { ok: true, text: "Foto eliminada" } : { ok: false, text: "No se pudo quitar. Intenta de nuevo" });
    setSavingPhoto(false);
  }

  async function logout() {
    setLoggingOut(true);
    clearBackup();
    forgetLocalPhoto();
    try {
      await fetch("/api/m/logout", { method: "POST" });
    } finally {
      window.location.replace("/m/login");
    }
  }

  const courier = home?.courier;
  // El mismo criterio del encabezado: la ubicación tiene que estar al día, no solo haber llegado alguna vez.
  const gps = home?.gps;
  const gpsState = gps ? signalState({ lat: gps.updatedAt ? 0 : null, lng: gps.updatedAt ? 0 : null, locationUpdatedAt: gps.updatedAt, locationMoving: gps.moving }, now) : null;
  const gpsOk = gpsState === "live" || gpsState === "still";
  const statusInfo = courier
    ? courier.endingShift
      ? { tone: "warn" as const, label: "Terminando turno" }
      : STATUS_BADGE[courier.status]
    : { tone: "info" as const, label: "Cargando…" };

  return (
    <div className="flex flex-1 flex-col">
      {/* Cabecera oscura consistente con Dispatch */}
      <header className="shrink-0 border-b border-white/10 bg-clapi-deep px-4 pt-[calc(0.9rem+env(safe-area-inset-top))] pb-4 text-white">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-extrabold tracking-[-0.02em]">Mi perfil</h1>
          <Pill tone={statusInfo.tone}>{statusInfo.label}</Pill>
        </div>
      </header>

      <div className="flex flex-1 flex-col gap-3.5 p-4">
        {/* Tarjeta de identidad y avatar editable */}
        <Card className="relative flex flex-col items-center overflow-hidden pt-11 pb-6 text-center">
          <div className="absolute inset-x-0 top-0 h-24">
            <BrandStripes wide />
          </div>
          <div className="relative">
            <Avatar name={courier?.name ?? "Domiciliario"} photo={photo} size={88} />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              aria-label="Cambiar foto de perfil"
              disabled={savingPhoto}
              className="ease-ui absolute right-0 bottom-0 flex h-9 w-9 items-center justify-center rounded-full bg-client text-white shadow-md ring-2 ring-surface active:scale-95"
            >
              <Camera size={17} strokeWidth={2.4} aria-hidden />
            </button>
            <input ref={fileRef} type="file" accept="image/*" onChange={onFileChange} className="hidden" />
          </div>

          <h2 className="mt-3.5 text-xl font-extrabold tracking-[-0.02em] text-ink">{courier?.name ?? "Cargando…"}</h2>
          <p className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink-2">
            {BRAND.client.logo && (
              // eslint-disable-next-line @next/next/no-img-element -- el logo del cliente, servido desde public/
              <img src={BRAND.client.logo} alt="" className="h-5 w-5 rounded-full object-contain" />
            )}
            Domiciliario de {BRAND.client.name}
          </p>

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={savingPhoto}
              className="ease-ui rounded-full bg-clapi-deep px-3.5 py-1.5 text-xs font-bold text-white active:scale-95"
            >
              {savingPhoto ? "Guardando…" : photo ? "Cambiar foto" : "Subir foto"}
            </button>
            {photo && (
              <button
                type="button"
                onClick={() => void onRemovePhoto()}
                disabled={savingPhoto}
                className="disabled:opacity-50 ease-ui inline-flex items-center gap-1 rounded-full bg-sunken px-3 py-1.5 text-xs font-semibold text-ink-2 hover:text-danger"
              >
                <Trash2 size={13} aria-hidden />
                Quitar
              </button>
            )}
          </div>

          {photoNote && (
            <p className={`mt-2.5 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${photoNote.ok ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger"}`}>
              {photoNote.ok && <CheckCircle2 size={13} aria-hidden />}
              {photoNote.text}
            </p>
          )}
        </Card>

        {/* Datos del domiciliario */}
        <Card className="flex flex-col divide-y divide-line !py-1">
          <div className="flex items-center gap-3 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sunken text-ink-2">
              <Phone size={17} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-3">Teléfono registrado</p>
              <p className="text-sm font-bold tabular-nums text-ink">{courier ? readablePhone(courier.phone) : "—"}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sunken text-ink-2">
              <MapPin size={17} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-3">Estado del GPS</p>
              <p className="text-sm font-bold text-ink">{gpsOk ? "Conectado (Traccar)" : home?.gps.updatedAt ? "Sin señal reciente" : "Sin reporte todavía"}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sunken text-ink-2">
              <ShieldCheck size={17} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-3">ID de motorizado</p>
              <p className="text-sm font-bold tabular-nums text-ink">#{courier?.id ?? "—"}</p>
            </div>
          </div>
        </Card>

        <PushCard />

        {/* Ajustes rápidos */}
        <Card className="flex flex-col gap-4">
          <h3 className="text-sm font-extrabold tracking-[-0.01em] text-ink">Ajustes rápidos</h3>

          {/* Navegación preferida */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-ink-2">
              <Navigation size={14} className="text-clapi" aria-hidden />
              App de navegación preferida
            </div>
            <div className="flex rounded-2xl bg-sunken p-1" role="radiogroup" aria-label="App de navegación preferida">
              {(
                [
                  { id: "waze", label: "Waze" },
                  { id: "maps", label: "Google Maps" },
                ] as { id: PreferredNav; label: string }[]
              ).map((opt) => {
                const active = nav === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setNav(opt.id)}
                    className={`ease-ui h-10 flex-1 rounded-xl text-sm font-bold ${
                      active ? "bg-clapi text-white shadow-sm" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Estado de instalación PWA */}
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-canvas p-3 ring-1 ring-line">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-clapi-soft text-clapi">
                <Smartphone size={17} aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-ink">App en el celular</p>
                <p className="text-xs text-ink-2">
                  {installed
                    ? "Instalada en pantalla de inicio"
                    : canInstall
                      ? "Lista para instalar con un toque"
                      : isIos
                        ? "Usa Compartir → Añadir a inicio"
                        : "Ábrela desde Chrome para instalar"}
                </p>
              </div>
            </div>
            {!installed && canInstall && (
              <button
                type="button"
                onClick={() => void promptInstall()}
                className="ease-ui inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-clapi px-3 text-xs font-bold text-white active:scale-95"
              >
                <Download size={14} aria-hidden />
                Instalar
              </button>
            )}
          </div>
        </Card>

        {/* Cerrar sesión */}
        <button
          type="button"
          onClick={() => setConfirmLogout(true)}
          className="ease-ui mt-auto flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-danger/25 bg-surface text-sm font-bold text-danger active:bg-danger-soft"
        >
          <LogOut size={17} aria-hidden />
          Cerrar sesión
        </button>
      </div>

      {confirmLogout && (
        <ConfirmSheet
          text="¿Quieres cerrar tu sesión en este celular? Para volver a entrar necesitarás tu enlace o código de acceso."
          confirmLabel="Sí, cerrar sesión"
          cancelLabel="Quedarme"
          danger
          busy={loggingOut}
          onConfirm={() => void logout()}
          onCancel={() => setConfirmLogout(false)}
        />
      )}
    </div>
  );
}
