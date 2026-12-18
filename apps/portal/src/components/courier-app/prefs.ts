"use client";

import { useSyncExternalStore } from "react";

export type PreferredNav = "waze" | "maps";

const NAV_KEY = "clapi-courier-nav";
const PHOTO_KEY = "clapi-courier-photo";

/** Lo que el domiciliario elige en este celular (app de mapas, foto) se guarda aquí; si el navegador no deja guardar, la app sigue con lo de por defecto. */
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

/** La foto que eligió en este celular; si no eligió, la que tiene la central. */
export function useLocalAvatar(serverPhoto: string | null): [string | null, (dataUrl: string | null) => void] {
  const local = useSyncExternalStore(subscribe, () => read(PHOTO_KEY), () => null);
  return [local ?? serverPhoto, (dataUrl) => write(PHOTO_KEY, dataUrl)];
}
