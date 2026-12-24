import { canonicalAddress, GRID_OUTLIER_M, gridDeviation, haversineKm, type GridReference } from "@dispatch/shared";
import { addressId, findAddress, gridReferences, markForReview, recordAddressLookup, rememberAddress, resolvedAddress, type AddressReview, type DirectoryKey } from "@dispatch/shared/db";

import { env } from "@/env";
import { addressForMap, isGenericPlaceOnly, namesAPlace, requestedMunicipality, type GeocodeOutcome, type LatLng } from "@/services/google/geocode";

/**
 * El directorio de direcciones en el bot (docs/DIRECCIONES-Y-ZONAS.md,
 * «Directorio de direcciones»): antes de Google se busca la dirección ya
 * ubicada, escrita de cualquier forma; lo que Google ubica, o el pin del
 * restaurante, se guarda para la próxima.
 */

/** Places busca un nombre a 6 km del restaurante: un nombre guardado más lejos puede ser otro lugar. */
const NAME_NEAR_KM = 6;
/** Más allá de esto de lo que dicen sus vecinas de la malla, el punto es dudoso (`GRID_OUTLIER_M`). */
const GRID_FAR_M = GRID_OUTLIER_M;

/** La clave de una dirección escrita, con su municipio. Un barrio suelto
 *  («Pance», «Valle del Lili») no es un punto: no tiene clave. */
export function directoryKey(address: string | null | undefined): DirectoryKey | null {
  if (!address) return null;
  const key = canonicalAddress(address);
  if (!key) return null;
  const text = addressForMap(address);
  if (key.kind === "name" && isGenericPlaceOnly(text)) return null;
  return { ...key, municipality: requestedMunicipality(address)?.key ?? "cali", text };
}

/** La dirección ya ubicada, como si la hubiera dado Google. */
export async function knownAddress(address: string, near: LatLng | null): Promise<(GeocodeOutcome & { kind: "found"; trusted?: boolean }) | null> {
  const key = directoryKey(address);
  if (!key) return null;
  try {
    const row = await findAddress(key);
    if (!row?.location) return null;
    // «Santa Clara» hay en varios barrios: el guardado sirve solo cerca de este restaurante.
    if (row.kind === "name" && near && haversineKm(row.location, near) > NAME_NEAR_KM) return null;
    // Una placa que Geocoding ubicó sin comprobar el conjunto que se nombra
    // ahora: se vuelve a ubicar con la comprobación (13/12: la Calle 50 # 96-44
    // quedó guardada en Villa Fátima y se reusó).
    if (row.source === "google" && !row.place && !row.byName && namesAPlace(address)) return null;
    return {
      kind: "found",
      location: row.location,
      neighborhood: row.neighborhood,
      ...(row.unit ? { unit: true } : {}),
      ...(row.byName ? { byName: true } : {}),
      place: row.place,
      // Un punto que confirmaron las entregas o la central (o el pin del restaurante) no se vuelve a dudar: el de Google, sí.
      ...(row.source !== "google" ? { trusted: true } : {}),
    };
  } catch (error) {
    console.error("[direcciones] no se pudo consultar el directorio:", error);
    return null;
  }
}

/** Lo que Google ubicó, para no volver a preguntarle (30 días, sus condiciones).
 *  Un lugar adivinado entre varios con el mismo nombre no se guarda. */
export async function rememberGeocode(address: string, outcome: GeocodeOutcome): Promise<void> {
  if (outcome.kind !== "found" || outcome.guessed || env.geocodeSimulated) return;
  const key = directoryKey(address);
  if (!key) return;
  try {
    await rememberAddress(key, {
      location: outcome.location,
      source: "google",
      place: outcome.place,
      neighborhood: outcome.neighborhood,
      unit: outcome.unit,
      byName: outcome.byName,
    });
  } catch (error) {
    console.error("[direcciones] no se pudo guardar en el directorio:", error);
  }
}

/**
 * La fila del directorio de una entrega que se confirma. Si el punto es el
 * pin que mandó el restaurante, se guarda como suyo (no vence); solo con vía
 * y placa: un pin con un nombre suelto puede ser de cualquier parte del lugar.
 */
export async function tripAddressId(address: string, pin: LatLng | null): Promise<number | null> {
  const key = directoryKey(address);
  if (!key) return null;
  try {
    if (pin && key.kind === "street") return await rememberAddress(key, { location: pin, source: "pin" });
    return await addressId(key);
  } catch (error) {
    console.error("[direcciones] no se pudo enlazar la dirección del viaje:", error);
    return null;
  }
}

/** La central ya dijo que esa dirección no es válida («Direcciones»): no se busca en Google. */
export async function invalidAddress(address: string): Promise<boolean> {
  const key = directoryKey(address);
  if (!key) return false;
  try {
    return !!(await resolvedAddress(key))?.invalidAt;
  } catch (error) {
    console.error("[direcciones] no se pudo consultar el directorio:", error);
    return false;
  }
}

/** La deja en «Direcciones» para que la central la ubique. */
export async function flagAddress(address: string, reason: AddressReview): Promise<void> {
  const key = directoryKey(address);
  if (!key || env.geocodeSimulated) return;
  try {
    await markForReview(await addressId(key), reason);
  } catch (error) {
    console.error("[direcciones] no se pudo marcar para revisión:", error);
  }
}

/** De dónde salió el punto de una entrega escrita, para «Cómo va aprendiendo». */
export async function noteLookup(outcome: GeocodeOutcome, { fromDirectory = false } = {}): Promise<void> {
  if (env.geocodeSimulated) return;
  const kind = fromDirectory
    ? "directory"
    : outcome.kind === "found"
      ? outcome.fromPlaces
        ? "places"
        : "google"
      : outcome.kind === "not_found"
        ? "not_found"
        : "failed";
  try {
    await recordAddressLookup(kind);
  } catch (error) {
    console.error("[direcciones] no se pudo anotar la consulta:", error);
  }
}

/** Los puntos confirmados en la puerta se leen de la base cada tanto, no en cada consulta. */
const REFERENCES_TTL_MS = 10 * 60_000;
let references: { at: number; list: GridReference[] } | null = null;

/** Para las pruebas: olvida los puntos leídos. */
export function resetGridReferences() {
  references = null;
}

async function gridReferenceList(now = Date.now()): Promise<GridReference[]> {
  if (references && now - references.at < REFERENCES_TTL_MS) return references.list;
  const list = await gridReferences();
  references = { at: now, list };
  return list;
}

/**
 * ¿Google (o un punto suyo guardado) ubicó la dirección lejos de donde caen las
 * direcciones parecidas de la malla de calles? Si sí, no se cotiza con ese punto:
 * lo mira la central (Calle 56 # 109-105: 10 km; «Calle 48 # 94-80» a 4 km cobró
 * $15.000 en vez de $5.000). Devuelve los kilómetros de diferencia, o `null` si
 * está donde se espera o no hay con qué comparar.
 */
export async function farFromGrid(address: string, location: LatLng): Promise<number | null> {
  if (env.geocodeSimulated) return null;
  const key = directoryKey(address);
  if (!key || key.kind !== "street") return null;
  try {
    const deviation = gridDeviation(key.key, location, await gridReferenceList(), address);
    return deviation && deviation.meters > GRID_FAR_M ? deviation.meters / 1000 : null;
  } catch (error) {
    console.error("[direcciones] no se pudo comparar con la malla:", error);
    return null;
  }
}
