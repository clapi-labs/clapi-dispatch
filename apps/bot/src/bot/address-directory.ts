import { canonicalAddress, haversineKm } from "@dispatch/shared";
import { addressId, findAddress, markForReview, recordAddressLookup, rememberAddress, resolvedAddress, type AddressReview, type DirectoryKey } from "@dispatch/shared/db";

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
export async function knownAddress(address: string, near: LatLng | null): Promise<(GeocodeOutcome & { kind: "found" }) | null> {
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
