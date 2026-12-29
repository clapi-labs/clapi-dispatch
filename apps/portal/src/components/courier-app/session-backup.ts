"use client";

/**
 * Copia de la sesión del domiciliario en el almacenamiento de la app, por si el
 * celular le borra la cookie (ver `/api/m/respaldo`). Si el navegador no deja
 * guardar, todo sigue como antes: pide el enlace.
 */

const KEY = "clapi-courier-restore";
const TRIED_KEY = "clapi-courier-restore-tried";
const RETRY_MS = 60_000;

export function readBackup(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearBackup() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

/** Guarda la copia de la sesión que está abierta ahora (cada vez que se abre la app, así queda con la cookie renovada). */
export async function saveBackup() {
  try {
    const res = await fetch("/api/m/respaldo", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { token?: string };
    if (data.token) localStorage.setItem(KEY, data.token);
  } catch {}
}

/**
 * Pide al servidor la cookie de vuelta con la copia guardada. true si quedó
 * dentro. Si la sesión ya no sirve borra la copia. No lo intenta dos veces en un
 * minuto (si la app entrara y volviera a salir, no daría vueltas).
 */
export async function restoreFromBackup(): Promise<boolean> {
  const token = readBackup();
  if (!token) return false;
  try {
    const last = Number(sessionStorage.getItem(TRIED_KEY));
    if (last && Date.now() - last < RETRY_MS) return false;
    sessionStorage.setItem(TRIED_KEY, String(Date.now()));
  } catch {}
  try {
    const res = await fetch("/api/m/restaurar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (res.ok) return true;
    if (res.status === 401) clearBackup();
  } catch {}
  return false;
}
