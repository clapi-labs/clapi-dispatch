"use client";

import { useSyncExternalStore } from "react";

export type PreferredNav = "waze" | "maps";

const NAV_KEY = "clapi-courier-nav";
const PHOTO_KEY = "clapi-courier-photo";

/** Lo que el domiciliario elige en este celular (la app de mapas) se guarda aquí, y la foto mientras sube; si el navegador no deja guardar, la app sigue con lo de por defecto. */
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("storage", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
  listeners.forEach((fn) => fn());
}

export function usePreferredNav(): [PreferredNav, (v: PreferredNav) => void] {
  const saved = useSyncExternalStore(subscribe, () => read(NAV_KEY), () => null);
  return [saved === "maps" ? "maps" : "waze", (v) => write(NAV_KEY, v)];
}

/** La foto que eligió y todavía no sube; si no hay, la guardada en el servidor (la misma que ve la central). */
export function useLocalAvatar(serverPhoto: string | null): [string | null, (dataUrl: string | null) => void] {
  const local = useSyncExternalStore(subscribe, () => read(PHOTO_KEY), () => null);
  return [local ?? serverPhoto, (dataUrl) => write(PHOTO_KEY, dataUrl)];
}

async function postPhoto(photo: string | null): Promise<boolean> {
  try {
    const res = await fetch("/api/m/foto", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photo }) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Sube la foto y, ya guardada, quita la copia de este celular. Si falla, la
 * copia se queda y se intenta otra vez al abrir la app. `refresh` trae el enlace nuevo antes de
 * quitarla, para que no se vea la anterior.
 */
export async function uploadPhoto(photo: string, refresh: () => Promise<void>): Promise<boolean> {
  if (!(await postPhoto(photo))) return false;
  await refresh();
  // Si mientras subía eligió otra, esa sigue pendiente.
  if (read(PHOTO_KEY) === photo) write(PHOTO_KEY, null);
  return true;
}

/** Sube la que quedó solo en este celular: sin señal, o de cuando solo se guardaba aquí. */
export async function uploadPendingPhoto(refresh: () => Promise<void>): Promise<void> {
  const photo = read(PHOTO_KEY);
  if (photo) await uploadPhoto(photo, refresh);
}

/** Quita la foto en el servidor y en este celular. */
export async function removePhoto(refresh: () => Promise<void>): Promise<boolean> {
  if (!(await postPhoto(null))) return false;
  write(PHOTO_KEY, null);
  await refresh();
  return true;
}

/** Al cerrar sesión: la foto pendiente no puede quedarle a otro que entre en este celular. */
export function forgetLocalPhoto() {
  write(PHOTO_KEY, null);
}
