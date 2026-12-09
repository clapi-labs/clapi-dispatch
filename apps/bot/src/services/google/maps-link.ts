/**
 * Un enlace de Google Maps como dirección («https://maps.app.goo.gl/…»): el
 * restaurante comparte la ubicación del cliente así en vez de con un pin. Antes
 * el bot buscaba el enlace como si fuera texto, no lo encontraba y la central
 * lo cotizaba a ojo (pruebas del 2/12, A-79). Se abre el enlace corto y se
 * leen las coordenadas; si solo trae el nombre del lugar, ese nombre se busca.
 */

import type { LatLng } from "./geocode";

const LINK_RE = /\bhttps?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)\S*/i;

/** El enlace de Maps que trae el texto, si trae uno. */
export function mapsLinkIn(text: string | null | undefined): string | null {
  return LINK_RE.exec(text ?? "")?.[0] ?? null;
}

export type MapsLinkTarget = { kind: "point"; location: LatLng; name: string | null } | { kind: "name"; name: string } | { kind: "unknown" };

const inRange = (lat: number, lng: number) => Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** Pura: lo que dice una URL larga de Maps. El pin exacto (`!3d…!4d…`) gana al
 *  centro de la vista (`@lat,lng`). */
export function readMapsUrl(url: string): MapsLinkTarget {
  let decoded = url;
  try {
    decoded = decodeURIComponent(url.replace(/\+/g, " "));
  } catch {
    // Un % suelto: se lee tal cual.
  }
  const name = /\/maps\/place\/([^/@?]+)/.exec(decoded)?.[1]?.trim() || null;
  const named = name && !/^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/.test(name) ? name : null;
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll|destination|daddr)=(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/,
    /\/maps\/place\/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
  ];
  for (const re of patterns) {
    const m = re.exec(decoded);
    if (m && inRange(Number(m[1]), Number(m[2]))) return { kind: "point", location: { lat: Number(m[1]), lng: Number(m[2]) }, name: named };
  }
  // «q=Unicentro Cali»: un texto para buscar.
  const query = /[?&]q=([^&]+)/.exec(decoded)?.[1]?.trim();
  if (named) return { kind: "name", name: named };
  if (query && /\p{L}/u.test(query)) return { kind: "name", name: query };
  return { kind: "unknown" };
}

const TIMEOUT_MS = 5_000;

/** Abre el enlace (los cortos redirigen a la URL larga) y lo lee. */
export async function resolveMapsLink(link: string, fetcher: typeof fetch = fetch): Promise<MapsLinkTarget> {
  const direct = readMapsUrl(link);
  if (direct.kind !== "unknown") return direct;
  let url = link;
  try {
    // Hasta 3 saltos: maps.app.goo.gl → google.com/maps/… (a veces pasa por consent).
    for (let i = 0; i < 3; i++) {
      const response = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      const next = response.headers.get("location");
      if (!next) break;
      url = new URL(next, url).toString();
      const read = readMapsUrl(url);
      if (read.kind !== "unknown") return read;
    }
  } catch (error) {
    console.error("[maps-link] no se pudo abrir:", error instanceof Error ? error.message : error);
  }
  return { kind: "unknown" };
}
