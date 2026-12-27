import { haversineKm, looksLikeMultiUnit, splitDoor } from "@dispatch/shared";
import { recordGeocodeUsage } from "@dispatch/shared/db";

import { env } from "../../env";
import { mapsLinkIn, resolveMapsLink } from "./maps-link";

export type LatLng = { lat: number; lng: number };

/**
 * - `found`: la dirección quedó ubicada con precisión de puerta (o casi).
 * - `not_found`: Google no la encontró, o solo ubicó la calle, el barrio o
 *   algo fuera del área. Es un dato que el restaurante puede corregir.
 * - `failed`: red, cupo agotado o llave mala. No es culpa del restaurante.
 * - `disabled`: no hay `GOOGLE_MAPS_API_KEY` configurada.
 */
export type GeocodeOutcome =
  /** `neighborhood`: el barrio según Google, para nombrar la entrega.
   *  `unit`: Google dice que ahí hay unidades (nombra un conjunto o edificio, o
   *  el punto es una unidad dentro de un predio): se piden torre y apto. */
  | {
      kind: "found";
      location: LatLng;
      neighborhood?: string | null;
      unit?: boolean;
      /** Se ubicó por un nombre (un conjunto, una clínica), sin vía ni placa:
       *  si cae fuera de zona no se rechaza, lo revisa la central. */
      byName?: boolean;
      /** El lugar que se eligió, como lo nombra Google («Conjunto Residencial
       *  Santa Clara, Cra 9 #8-76»): se le muestra al restaurante. */
      place?: string | null;
      /** Había varios lugares con ese nombre y se tomó el más cercano al
       *  restaurante: el restaurante lo confirma (❓). */
      guessed?: boolean;
      /** Lo encontró Places, no Geocoding (se cobra aparte). */
      fromPlaces?: boolean;
      /** Places confirmó que el conjunto que nombra la dirección está en ese punto. */
      placeChecked?: boolean;
      /** Google devolvió otra placa de la escrita («120-82» por «120-36»): el
       *  punto puede estar en otra cuadra. Si cae fuera de zona no se rechaza,
       *  lo revisa la central (Calle 46 # 120-36, 10/12). */
      otherPlate?: boolean;
    }
  | { kind: "not_found" }
  | { kind: "failed" }
  | { kind: "disabled" };

const TIMEOUT_MS = 5_000;

/** Cali con Yumbo y Jamundí. Sesga la búsqueda hacia acá y descarta un "Cra
 *  15 # 32-10" que Google ubique en otra ciudad. */
const AREA = { south: 3.2, west: -76.65, north: 3.6, east: -76.4 };

/** ROOFTOP = la puerta; RANGE_INTERPOLATED = entre dos números conocidos de la
 *  cuadra. GEOMETRIC_CENTER y APPROXIMATE son el centro de una calle o de un
 *  barrio: para medir quién llega primero, eso no sirve. La excepción es el
 *  cruce de dos calles («Calle 42 con Carrera 85C»): Google lo da como
 *  GEOMETRIC_CENTER, pero es la esquina, un punto exacto. */
const PRECISE = new Set(["ROOFTOP", "RANGE_INTERPOLATED"]);
/** Un predio con la vía y la placa escritas («Carrera 96 # 47-31») a veces sale
 *  como GEOMETRIC_CENTER: es el centro del predio, no de una calle ni de un
 *  barrio, y sirve igual (pruebas del 2/12: Iguaque y Cali Alto pasaban a la
 *  central por esto). Solo si el resultado trae los mismos números escritos. */
const BUILDING_TYPES = ["premise", "subpremise", "street_address"];
const precise = (r: GoogleGeocodeResult, address = "") =>
  PRECISE.has(r.geometry.location_type) ||
  !!r.types?.includes("intersection") ||
  (r.geometry.location_type === "GEOMETRIC_CENTER" && !!r.types?.some((t) => BUILDING_TYPES.includes(t)) && writesResultNumbers(r, address));

/** Un resultado que es una dirección, un edificio, un lugar o un cruce; no una calle ni un barrio. */
const PLACE_TYPES = ["street_address", "premise", "subpremise", "establishment", "point_of_interest", "intersection"];
const pinpoints = (r: GoogleGeocodeResult) => !r.types || r.types.some((t) => PLACE_TYPES.includes(t));

/** Dos resultados de la misma dirección a más de esto: hay dos lugares con esa
 *  placa (pasó con «Cl 52 # 3-29», en Salomia y a 4 km). No se elige: decide la central. */
const AMBIGUOUS_M = 500;
/** Si el conjunto que nombra la dirección queda a más de esto del punto de
 *  Geocoding, el punto de Geocoding es de otra parte. */
const PLACE_MISMATCH_M = 800;
const NAMED_PLACE_RE = /\b(?:conjunto|conj|unidad|residencial|urbanizacion|urb|condominio|edificio|edif|ciudadela|parcelacion|agrupacion)\b/;

/**
 * La dirección, además de la vía y la placa, nombra un conjunto o edificio
 * («Calle 50 # 96-44, Conjunto residencial Salamanca»). Ese nombre sirve para
 * comprobar el punto: Geocoding ubicó esa placa 2,8 km al sur, en Villa
 * Fátima, y el pedido iba a Valle del Lili (13/12).
 */
export function namesAPlace(address: string): boolean {
  const clean = plain(addressForMap(address));
  return NAMED_PLACE_RE.test(clean) && nameTokens(clean).size > 0;
}

/** Una placa que termina en «-00» («Calle 5 # 83-00») es «la cuadra», no una puerta: Google la pone donde quiere. */
const ZERO_PLATE_RE = /#\s*\d+[a-z]?\s*-\s*0{2}(?!\d)/;
const LANDMARK_RE = /\b(?:batallon|clinica|hospital|colegio|universidad|centro comercial|cc|sede|parque|estadio|terminal|fundacion|iglesia|cuartel|polideportivo|coliseo|club|entrada)\b/;

/**
 * La placa termina en «-00» y la dirección nombra un lugar («Entrada al
 * Batallón Pichincha / Calle 5 # 83-00»): Geocoding ubicó esa placa 3,7 km al
 * norte, en Tequendama, y el bot cotizó $15.000 (L'mangue, 18/12). Places con el
 * nombre del lugar sí lo encuentra, así que se contrasta como con un conjunto.
 */
export function namesALandmarkOnZeroPlate(address: string): boolean {
  const clean = plain(addressForMap(address));
  return ZERO_PLATE_RE.test(clean) && LANDMARK_RE.test(clean) && nameTokens(clean).size > 0;
}

type GoogleGeocodeResult = {
  formatted_address?: string;
  partial_match?: boolean;
  types?: string[];
  geometry: { location: LatLng; location_type: string };
  address_components?: { long_name: string; short_name?: string; types: string[] }[];
};

export type GoogleGeocodeResponse = {
  status: string;
  error_message?: string;
  results?: GoogleGeocodeResult[];
};

const B = String.raw`(?<![\p{L}\p{N}])`;
const E = String.raw`(?![\p{L}\p{N}])`;

/** Quita tildes y pasa a minúsculas para comparar nombres de municipios y vías. */
function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

/** Nombres de vías intermunicipales («Vía Cali - Jamundí», «Autopista Cali Yumbo»):
 *  mencionan otro municipio pero son una avenida dentro de Cali, no el municipio de destino. */
const ROAD_TO_MUNICIPALITY_RE = new RegExp(
  String.raw`${B}(?:v[ií]a|autopista|carretera|salida|camino|retorno|glorieta)\s+(?:antigua\s+|nueva\s+)?(?:(?:cali|jamund[ií]|yumbo|palmira|candelaria|dapa)\s*[-–/a]?\s*)+(?:jamund[ií]|yumbo|palmira|candelaria|dapa|cali)?${E}`,
  "giu",
);

type MunicipalitySpec = {
  key: string;
  label: string;
  pattern: RegExp;
  /** Tope geográfico opcional: Jamundí queda al sur del río Jamundí / límite con Cali (lat <= 3.32);
   *  Ciudad Pacífica y Bochalema en Cali están en lat >= 3.34. */
  bounds?: { maxLat?: number; minLat?: number };
};

const OTHER_MUNICIPALITIES: MunicipalitySpec[] = [
  {
    key: "jamundi",
    label: "Jamundí",
    pattern: new RegExp(String.raw`${B}(?:jamundi|alfaguara|ciudad\s+country|parques\s+de\s+castilla|potrerito|sachamate|portal\s+de\s+jamundi)${E}`, "iu"),
    bounds: { maxLat: 3.32 },
  },
  {
    key: "yumbo",
    label: "Yumbo",
    pattern: new RegExp(String.raw`${B}(?:yumbo|acopi|dapa|arroyohondo|mulalo|mengabravo)${E}`, "iu"),
  },
  {
    key: "candelaria",
    label: "Candelaria",
    pattern: new RegExp(String.raw`${B}(?:candelaria|juanchito|poblado\s+campestre|villagorgona|buchitolo|el\s+carmelo)${E}`, "iu"),
  },
  {
    key: "palmira",
    label: "Palmira",
    pattern: new RegExp(String.raw`${B}(?:palmira|rozo|la\s+dolores|palmaseca|amaime)${E}`, "iu"),
  },
  {
    key: "puerto tejada",
    label: "Puerto Tejada",
    pattern: new RegExp(String.raw`${B}puerto\s+tejada${E}`, "iu"),
  },
  {
    key: "dagua",
    label: "Dagua",
    pattern: new RegExp(String.raw`${B}dagua${E}`, "iu"),
  },
  {
    key: "la cumbre",
    label: "La Cumbre",
    pattern: new RegExp(String.raw`${B}la\s+cumbre${E}`, "iu"),
  },
  {
    key: "vijes",
    label: "Vijes",
    pattern: new RegExp(String.raw`${B}vijes${E}`, "iu"),
  },
];

/**
 * Si la dirección nombra otro municipio del área metropolitana (Jamundí, Yumbo,
 * Candelaria, Palmira…), devuelve cuál es para no forzar «Cali» en la consulta
 * ni aceptar un punto que Google ubique por error dentro de Cali.
 */
export function requestedMunicipality(address: string): MunicipalitySpec | null {
  const withoutRoads = plain(address).replace(ROAD_TO_MUNICIPALITY_RE, " ");
  for (const m of OTHER_MUNICIPALITIES) {
    if (m.pattern.test(withoutRoads)) return m;
  }
  return null;
}

const ROAD_PREFIX_RE = String.raw`(?:cal+e|cll?|car+e+r+a|cra?|kra?|kr|diagonal|dg|diag|transversal|tv|trans|transv|tr|avenida|avda|av)`;

/**
 * Corrige abreviaturas y tipeos de vía que Google no entiende («kra»/«kr»/«carerra» →
 * Carrera, «cale» → Calle) y pega la letra suelta de la vía («cra 85 c» → «cra 85C»).
 * Las abreviaturas estándar («Cra», «Cl», «Calle», «Carrera») se dejan tal cual.
 */
function normalizeRoadsForGoogle(address: string): string {
  return address
    // «Cl.» escrito a mano se lee «C1» (un uno por la ele): «C1 15 # 20-30» es la Calle 15.
    .replace(/^C1(?=\s+\d)/iu, "Calle")
    // «CRA 39 con 53-71»: con una placa con guion detrás, el «con» es el «#» (14/12: Google
    // no la leía como placa y devolvía la carrera entera, que se descarta). Un cruce de
    // verdad («Cra 39 con 53») no lleva guion y se deja.
    .replace(new RegExp(String.raw`(${B}${ROAD_PREFIX_RE}\.?\s*\d{1,3}\s?[a-h]?(?:\s+bis)?)\s+con\s+(\d{1,3}\s?[a-h]?\s*-\s*\d{1,3}${E})`, "giu"), "$1 # $2")
    .replace(new RegExp(String.raw`${B}(?:kra|kr|car+e+r+a)\.?(\s*\d)`, "giu"), (m, rest: string) =>
      /^carrera$/iu.test(m.slice(0, m.length - rest.length).replace(/\.$/, "")) ? m : `Carrera${rest}`,
    )
    .replace(new RegExp(String.raw`${B}(?:cale|calle{2,})\.?(\s*\d)`, "giu"), (_, rest: string) => `Calle${rest}`)
    .replace(
      new RegExp(
        String.raw`(${B}${ROAD_PREFIX_RE}\.?\s*\d{1,3})\s+([a-h])(?=\s*(?:#|no\.?|n[uú]mero|\bcon\b|bis|norte|nt|sur|oeste|oe|este|,|$))`,
        "giu",
      ),
      (_, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`,
    );
}

/**
 * Arma el texto que se manda a Google Geocoding:
 * - Separa «30#1-15» como «30 # 1-15» para que Google no ignore el número.
 * - Normaliza tipeos de vía («kra», «cale», «carerra») y letras sueltas («cra 85 c»).
 * - Si la dirección es de otro municipio («Calle 30#1-15 jamundi»), NO le pega
 *   «, Cali» al final (eso hacía que Google buscara la calle homónima dentro de
 *   Cali y la metiera en Ciudad Pacífica / Villa Fátima).
 */
export function buildGeocodeQuery(address: string): string {
  let clean = normalizeRoadsForGoogle(
    address
      .trim()
      .replace(/(\d|[a-zA-Z])\s*#\s*(\d)/g, "$1 # $2")
      .replace(/\s+/g, " "),
  );
  const other = requestedMunicipality(clean);
  if (other) {
    const trailingCity = new RegExp(String.raw`(?:,\s*|\s+)(${other.key})$`, "iu");
    if (trailingCity.test(plain(clean))) {
      clean = clean.replace(new RegExp(String.raw`(?:,\s*|\s+)[^\s,]+$`, "u"), `, ${other.label}`);
    } else if (!new RegExp(String.raw`${B}${other.key}${E}`, "iu").test(plain(clean))) {
      clean = `${clean}, ${other.label}`;
    }
    return /valle\s+del\s+cauca/iu.test(clean) ? clean : `${clean}, Valle del Cauca`;
  }
  // «…, Cali, Valle» ya dice la ciudad: no se le pega otra vez.
  clean = clean.replace(/(,\s*|\s+)cali\s*,\s*valle$/iu, "$1Cali");
  const endsWithCali = /(?:,\s*|\s+)cali(?:\s*,\s*valle\s+del\s+cauca)?$/iu.test(clean);
  return endsWithCali ? (/valle\s+del\s+cauca/iu.test(clean) ? clean : `${clean}, Valle del Cauca`) : `${clean}, Cali, Valle del Cauca`;
}

function insideArea({ lat, lng }: LatLng) {
  return lat >= AREA.south && lat <= AREA.north && lng >= AREA.west && lng <= AREA.east;
}

/** El municipio que reporta Google en `address_components` (`locality` o `administrative_area_level_2`). */
function resultMunicipalities(r: GoogleGeocodeResult): string[] {
  const names: string[] = [];
  for (const c of r.address_components ?? []) {
    if (c.types.includes("locality") || c.types.includes("administrative_area_level_2")) {
      names.push(plain(c.long_name));
    }
  }
  if (r.formatted_address) names.push(plain(r.formatted_address));
  return names;
}

function matchesMunicipality(r: GoogleGeocodeResult, expected: MunicipalitySpec | null): boolean {
  const reported = resultMunicipalities(r);
  if (expected) {
    if (expected.bounds?.maxLat !== undefined && r.geometry.location.lat > expected.bounds.maxLat) return false;
    if (expected.bounds?.minLat !== undefined && r.geometry.location.lat < expected.bounds.minLat) return false;
    // Si Google devolvió explícitamente Cali cuando pedían otro municipio, se descarta.
    const locality = r.address_components?.find((c) => c.types.includes("locality") || c.types.includes("administrative_area_level_2"));
    if (locality && /\bcali\b/.test(plain(locality.long_name))) return false;
    if (reported.length > 0) {
      return reported.some((name) => name.includes(expected.key));
    }
    return true;
  }
  // Si no pidió otro municipio (es Cali), descarta resultados que caigan en Jamundí, Yumbo, Palmira o Candelaria.
  const locality = r.address_components?.find((c) => c.types.includes("locality") || c.types.includes("administrative_area_level_2"));
  if (locality) {
    const loc = plain(locality.long_name);
    if (OTHER_MUNICIPALITIES.some((m) => new RegExp(String.raw`${B}${m.key}${E}`, "u").test(loc))) return false;
  }
  return true;
}

const WRITTEN_STREET_RE = new RegExp(
  String.raw`${B}${ROAD_PREFIX_RE}\.?\s*(\d{1,3})\s*[a-z]?(?:\s+(?:bis|norte|nt|sur|oeste|oe|este))?\s*(?:#|no\.?|n[uú]mero|\bcon\b(?:\s+${ROAD_PREFIX_RE}\.?)?)\s*(\d{1,3})`,
  "iu",
);

/**
 * Si la dirección escrita tiene calle y placa («Calle 30 # 1-15»), verifica que
 * el resultado de Google no sea otra vía inventada en el barrio (como devolver
 * «Calle 40» en Ciudad Pacífica cuando «Calle 30 # 1-15» no existe allá).
 */
function matchesWrittenStreet(r: GoogleGeocodeResult, address: string): boolean {
  const match = WRITTEN_STREET_RE.exec(plain(address));
  if (!match) return true;
  const [, mainNum, crossNum] = match;
  const components = r.address_components ?? [];
  const routeComp = components.find((c) => c.types.includes("route"));
  const streetNumComp = components.find((c) => c.types.includes("street_number"));
  if (!routeComp && !streetNumComp && !r.formatted_address) return true;

  const haystack = plain([routeComp?.long_name, routeComp?.short_name, streetNumComp?.long_name, r.formatted_address].filter(Boolean).join(" "));
  const hasMain = new RegExp(String.raw`(?<![0-9])${mainNum}(?![0-9])`, "u").test(haystack);
  const hasCross =
    streetNumComp !== undefined && new RegExp(String.raw`^${crossNum}(?![0-9])`, "u").test(plain(streetNumComp.long_name)) ||
    new RegExp(String.raw`(?:#|-\s*|\s)${crossNum}\s*-\s*\d`, "u").test(haystack);

  // Si Google marcó partial_match y ni siquiera coincide la vía principal, es un salto a otra calle.
  if (r.partial_match && !hasMain) return false;
  // La vía del resultado tiene número y es otra («Cra 94A #42-64» para «Carrera 97 # 42-10»):
  // coincidir en la placa no basta. Una vía con nombre propio (Av. Pasoancho) sí puede ser la escrita.
  // En una esquina pedida con «con» (`intersection`), Google puede devolver cualquiera de las dos vías en `route`.
  const routeNum = routeComp ? /(?<![0-9])(\d{1,3})(?![0-9])/u.exec(plain(routeComp.long_name))?.[1] : undefined;
  const isIntersection = !!r.types?.includes("intersection");
  const askedIntersection = /\bcon\b/iu.test(plain(address));
  if (routeNum && routeNum !== mainNum && !(isIntersection && askedIntersection && routeNum === crossNum)) return false;
  if (!askedIntersection && isIntersection && r.partial_match) return false;
  // La placa del resultado es otra («Cra 50 # 18-28» para «Cra 50 # 28-47»): misma vía,
  // otra cuadra. Google la devuelve como exacta, a más de un kilómetro, cuando el barrio
  // escrito lo atrae a otro lado. Una esquina pedida con «con» no tiene placa que comparar.
  const plate = resultPlateStart(r, mainNum);
  if (!askedIntersection && !isIntersection && plate && !plate.startsWith(crossNum) && !crossNum.startsWith(plate)) return false;
  return hasMain || hasCross;
}

/** El primer número de la placa del resultado («18 - 28» → «18»), de sus componentes o del comienzo de su dirección. */
function resultPlateStart(r: GoogleGeocodeResult, roadNum: string): string | null {
  const fromComponent = /^\d+/u.exec(plain(r.address_components?.find((c) => c.types.includes("street_number"))?.long_name ?? ""))?.[0];
  if (fromComponent) return fromComponent;
  const head = plain(r.formatted_address?.split(",")[0] ?? "").match(/\d+/gu) ?? [];
  return head.length >= 2 && head[0] === roadNum ? head[1] : null;
}

/** Los números de la vía y la placa del resultado («Carrera 95A», «42-141» → 95, 42, 141). */
function resultNumbers(r: GoogleGeocodeResult): string[] {
  const components = r.address_components ?? [];
  const route = components.find((c) => c.types.includes("route"))?.long_name;
  const plate = components.find((c) => c.types.includes("street_number"))?.long_name;
  if (!route || !plate) return [];
  return plain(`${route} ${plate}`).match(/\d+/gu) ?? [];
}

/** El texto trae, en orden, la vía y la placa del resultado aunque sin «#» («kra 95a 42 141»). */
function writesResultNumbers(r: GoogleGeocodeResult, address: string): boolean {
  const wanted = resultNumbers(r);
  if (wanted.length < 3) return false;
  const written = plain(address).match(/\d+/gu) ?? [];
  let i = 0;
  for (const n of written) if (n === wanted[i]) i++;
  return i === wanted.length;
}

/** ¿El resultado tiene la vía y la placa escritas? Por sus componentes o, si
 *  no los trae, por el comienzo de su dirección («Cl. 52 #3-29, Comuna 5»). */
function sharesWrittenPlate(r: GoogleGeocodeResult, address: string): boolean {
  if (writesResultNumbers(r, address)) return true;
  const head = plain(r.formatted_address?.split(",")[0] ?? "").match(/\d+/gu) ?? [];
  if (head.length < 3) return false;
  const written = plain(address).match(/\d+/gu) ?? [];
  let i = 0;
  for (const n of written) if (n === head[i]) i++;
  return i === head.length;
}

/** Sin vía y placa escritas («Unicentro», «Valle del Lili»), un resultado
 *  parcial es Google adivinando: «Valle del Lili» daba la clínica, «Bochalema»
 *  un local del barrio y «Univalle sede Meléndez» la sede de San Fernando.
 *  Con eso, también pasan a la central lugares que Google sí acertaba
 *  (Unicentro, la Javeriana): se prefiere eso a un punto inventado. */
function trustsPlace(r: GoogleGeocodeResult, address: string): boolean {
  return !r.partial_match || WRITTEN_STREET_RE.test(plain(address)) || writesResultNumbers(r, address);
}

/** Textos genéricos sin nombre propio ni número («Conjunto residencial», «Unidad», «Edificio»):
 *  Google inventa un conjunto cualquiera de la ciudad y lo devuelve como ROOFTOP exacto. */
const GENERIC_PLACE_ONLY_RE =
  /^(?:(?:el|la|los|las|un|una)\s+)?(?:unidad|conjunto|conj\.?|urbanizaci[oó]n|urb\.?|condominio|agrupaci[oó]n|ciudadela|edificio|edif\.?|torre|bloque|casa|apartamento|apto\.?|porter[ií]a)(?:\s+residencial)?(?:\s*,\s*cali)?$/iu;

export function isGenericPlaceOnly(address: string): boolean {
  const trimmed = address.trim();
  return trimmed.length > 0 && !/\d/.test(trimmed) && GENERIC_PLACE_ONLY_RE.test(trimmed);
}

/** Pura: decide con la respuesta de Google, sin red. */
export function interpretGeocode(data: GoogleGeocodeResponse, address = ""): GeocodeOutcome {
  if (isGenericPlaceOnly(address)) return { kind: "not_found" };
  if (data.status === "ZERO_RESULTS") return { kind: "not_found" };
  if (data.status !== "OK") return { kind: "failed" };
  const expected = requestedMunicipality(address);
  const plausible = (data.results ?? []).filter(
    (r) => insideArea(r.geometry.location) && matchesMunicipality(r, expected) && matchesWrittenStreet(r, address),
  );
  const best = plausible.find((r) => precise(r, address) && trustsPlace(r, address));
  if (!best) return { kind: "not_found" };
  // Otra dirección o lugar que también sirve, lejos de este: no se sabe cuál es.
  // El centro de una calle o de un barrio no cuenta como otro lugar. Si este
  // trae la vía y la placa escritas, solo cuenta otro con esa misma placa (dos
  // predios con «Cl 52 # 3-29»): un conjunto de la misma carrera en otra cuadra
  // no la vuelve dudosa («Carrera 118b # 52-101» y el «Kachipay» de la 119b # 60).
  const exact = writesResultNumbers(best, address);
  const otherPlace = plausible.some(
    (r) => r !== best && pinpoints(r) && (!exact || sharesWrittenPlate(r, address)) && haversineKm(r.geometry.location, best.geometry.location) * 1000 > AMBIGUOUS_M,
  );
  if (otherPlace) return { kind: "not_found" };
  const sub = best.address_components?.find((c) => c.types.includes("neighborhood") || c.types.includes("sublocality"))?.long_name ?? null;
  const neighborhood = expected ? (sub ? `${sub}, ${expected.label}` : expected.label) : sub;
  return {
    kind: "found",
    location: best.geometry.location,
    neighborhood,
    ...(namesAUnit(best) ? { unit: true } : {}),
    ...(differentPlate(best, address) ? { otherPlate: true } : {}),
  };
}

/** «120-36» de «Calle 46 # 120-36» (o de la placa de Google, «120-36»). */
const PLATE_RE = /(\d{1,3})\s*[a-z]?\s*-\s*(\d{1,3})(?!\d)/u;

/** La placa que devolvió Google no es la escrita: mismo cruce y otro número de casa. */
function differentPlate(r: GoogleGeocodeResult, address: string): boolean {
  const written = /#\s*(.+)$/u.exec(plain(address))?.[1];
  const wrote = written ? PLATE_RE.exec(written) : null;
  const plate = (r.address_components ?? []).find((c) => c.types.includes("street_number"))?.long_name;
  const got = plate ? PLATE_RE.exec(plain(plate)) : null;
  if (!wrote || !got) return false;
  return wrote[1] !== got[1] || wrote[2] !== got[2];
}

/**
 * ¿La respuesta de Google dice que el punto es de unidades? Si el resultado es
 * una unidad dentro de un predio (`subpremise`), o su dirección o el nombre del
 * predio nombran un conjunto, unidad o edificio. `premise` solo no cuenta:
 * Google también se lo pone a una casa.
 */
export function namesAUnit(r: GoogleGeocodeResult): boolean {
  if (r.types?.includes("subpremise")) return true;
  const names = [r.formatted_address, ...(r.address_components ?? []).filter((c) => c.types.some((t) => ["premise", "subpremise", "establishment", "point_of_interest"].includes(t))).map((c) => c.long_name)];
  return names.some((n) => looksLikeMultiUnit(n));
}

/**
 * Ubicación de mentira para pruebas y demostraciones sin Google
 * (`GEOCODE_SIMULADO=true`; el chat de prueba la usa por defecto). La misma
 * dirección cae siempre en el mismo punto, dentro de Cali (o en Jamundí si la
 * dirección pide Jamundí). Nunca en producción: el precio saldría inventado.
 */
function simulatedLocation(address: string): LatLng {
  let hash = 0;
  for (const ch of address.toLowerCase().replace(/\s+/g, " ").trim()) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const a = ((hash >>> 0) % 1000) / 1000;
  const b = (((hash >>> 10) >>> 0) % 1000) / 1000;
  const other = requestedMunicipality(address);
  if (other?.key === "jamundi") return { lat: 3.26 + (a - 0.5) * 0.02, lng: -76.54 + (b - 0.5) * 0.02 };
  if (other?.key === "yumbo") return { lat: 3.58 + (a - 0.5) * 0.02, lng: -76.49 + (b - 0.5) * 0.02 };
  return { lat: 3.37 + (a - 0.5) * 0.08, lng: -76.53 + (b - 0.5) * 0.06 };
}

/**
 * Lo que va al mapa: la dirección sin la puerta. La torre, el apartamento, la
 * casa o el local no ayudan a Google y lo confunden: con «Unidad Reserva
 * campestre, Torre 4 apto 803» devolvía el mismo punto que sin la torre, pero
 * marcado como parcial, y el bot lo descartaba.
 */
export function addressForMap(address: string): string {
  return splitDoor(address, { all: true }).direccion;
}

/** Conectores y palabras de «conjunto» al comienzo de un lugar: «unidad de», «conjunto residencial». */
const PLACE_PREFIX = /^(?:(?:la|el|los|las)\s+)?(unidad|conjunto|conj\.?|urbanizaci[oó]n|urb\.?|condominio|agrupaci[oó]n|ciudadela)\s+(?:residencial\s+)?(?:de\s+)?/iu;

/** Sectores/barrios conocidos que pueden quedar pegados al final sin coma después de quitar
 *  torre/apto del medio («reserva campestre torre 4 apto 803 pance» → «reserva campestre pance»). */
const TRAILING_SECTOR_RE =
  /\s+(pance|ciudad\s+jard[ií]n|valle\s+del\s+lili|bochalema|el\s+ingenio|caney|ciudad\s+mel[eé]ndez|mel[eé]ndez|ciudad\s+pac[ií]fica|capri|san\s+fernando|el\s+refugio|santa\s+anita|la\s+flora|granada|san\s+antonio)$/iu;

/**
 * Otras formas de nombrar el mismo lugar, para cuando Google no lo encuentra o
 * solo lo ubica como parcial: «unidad de reserva campestre» → «unidad reserva
 * campestre» → «reserva campestre». Solo para un lugar con nombre (sin calle y
 * placa) que empieza con unidad, conjunto, urbanización… (o cuando queda el
 * barrio pegado al final sin coma tras separar la puerta): una calle con
 * número no se reescribe, y un nombre sin esas palabras («Valle del Lili»,
 * «Bochalema») no tiene variantes: sigue pasando a la central.
 */
export function placeNameVariants(address: string): string[] {
  const clean = address.replace(/\s+/g, " ").trim();
  // Con números es una dirección («Conjunto Los Almendros, Cl. 15 Nte. #8»): no se reescribe.
  if (/\d/.test(clean) || isGenericPlaceOnly(clean)) return [];
  const variants: string[] = [];
  const m = PLACE_PREFIX.exec(clean);
  if (m) {
    // «unidad del Sol» → «unidad el Sol»: se quita el «de» de «del», no el artículo.
    const rest = clean.slice(m[0].length).trim().replace(/^del\s/iu, "el ");
    if (/[\p{L}\p{N}]{3,}/u.test(rest)) {
      variants.push(`${m[1].replace(/\.$/, "")} ${rest}`, rest);
    }
  } else if (!clean.includes(",")) {
    const sector = TRAILING_SECTOR_RE.exec(clean);
    if (sector) {
      const before = clean.slice(0, sector.index).trim();
      const words = before.split(/\s+/).filter(Boolean);
      const lastWord = plain(words[words.length - 1] ?? "");
      if (words.length >= 2 && !isGenericPlaceOnly(before) && !/^(?:de|del|la|el|los|las|sede|via|barrio|comuna|sector|parque)$/.test(lastWord)) {
        variants.push(`${before}, ${sector[1]}`);
      }
    }
  }
  return [...new Set(variants)].filter((v) => plain(v) !== plain(clean));
}

type GeocodeRequest = (address: string) => Promise<{ kind: "response"; data: GoogleGeocodeResponse } | { kind: "failed" } | { kind: "disabled" }>;

/** Una consulta a Google y lo que se decidió con ella. */
export type GeocodeAttempt = { address: string; query: string; data: GoogleGeocodeResponse; outcome: GeocodeOutcome };

export type GeocodeResolution = {
  outcome: GeocodeOutcome;
  /** Cada consulta que se hizo, la que decidió al final. */
  attempts: GeocodeAttempt[];
  /** El nombre con que se encontró, si no fue el escrito. */
  via: string | null;
};

/**
 * Ubica una dirección: sin la puerta y, si Google no la encuentra, con las
 * otras formas de nombrar el lugar (`placeNameVariants`). Cada forma pasa por
 * las mismas reglas (`interpretGeocode`): un resultado parcial sigue sin valer
 * si no trae la vía y la placa, así que «Valle del Lili» no se convierte en la
 * clínica. Una consulta más por cada variante, solo cuando la primera falla.
 */
export async function resolveGeocode(
  address: string,
  request: GeocodeRequest = requestGeocode,
  { near = null, places = requestPlaces }: { near?: LatLng | null; places?: PlacesRequest } = {},
): Promise<GeocodeResolution> {
  const clean = addressForMap(address);
  if (isGenericPlaceOnly(clean)) return { outcome: { kind: "not_found" }, attempts: [], via: null };
  const attempts: GeocodeAttempt[] = [];
  let via: string | null = null;
  let last: GeocodeOutcome = { kind: "not_found" };
  for (const [i, candidate] of [clean, ...placeNameVariants(clean)].entries()) {
    // Lo escrito no estuvo: antes de probar otras formas del nombre (que
    // convertían «Unidad Santa Clara» en una tienda de Colseguros), se busca
    // como lugar en Places, cerca del restaurante.
    if (i === 1) {
      const found = await placesStep(clean, near, places);
      if (found) return { outcome: found, attempts, via: clean };
    }
    const response = await request(candidate);
    if (response.kind !== "response") {
      // Sin respuesta en la primera: no se sabe nada. En una variante, se queda lo que ya se sabía.
      if (i === 0) return { outcome: response, attempts, via };
      continue;
    }
    const outcome = interpretGeocode(response.data, candidate);
    attempts.push({ address: candidate, query: buildGeocodeQuery(candidate), data: response.data, outcome });
    last = outcome;
    if (outcome.kind === "failed") return { outcome, attempts, via };
    if (outcome.kind === "found") {
      via = i === 0 ? null : candidate;
      // Sin vía ni placa escritas, el punto sale de un nombre.
      const byName = i > 0 || !WRITTEN_STREET_RE.test(plain(clean));
      // Con vía y placa y además el nombre del conjunto: Places lo comprueba.
      // Si el conjunto queda lejos del punto, vale el conjunto y el
      // restaurante lo confirma (❓); si coincide, se nombra el conjunto.
      if (!byName && (namesAPlace(clean) || namesALandmarkOnZeroPlate(clean))) {
        const answer = await placesAnswer(clean, near, places);
        const check = answer?.outcome;
        if (check?.kind === "found" && haversineKm(check.location, outcome.location) * 1000 > PLACE_MISMATCH_M) {
          // Places mismo lista, junto al punto de Geocoding, un lugar con la misma
          // placa: el punto está bien y el conjunto que eligió Places es otro (un
          // edificio que se llama como el barrio escrito, en vez del que está en
          // la misma placa, 26/12).
          if (answer && placesListsPlateAt(answer.data, clean, outcome.location)) {
            return { outcome: { ...outcome, placeChecked: true }, attempts, via };
          }
          console.warn(`[geocode] «${clean}»: Geocoding y Places difieren ${haversineKm(check.location, outcome.location).toFixed(1)} km; vale el conjunto`);
          return { outcome: { ...check, guessed: true }, attempts, via: clean };
        }
        if (check?.kind === "found") return { outcome: { ...outcome, place: outcome.place ?? check.place, placeChecked: true }, attempts, via };
      }
      return { outcome: byName ? { ...outcome, byName } : outcome, attempts, via };
    }
    if (i === 0 && !placeNameVariants(clean).length) {
      const found = await placesStep(clean, near, places);
      if (found) return { outcome: found, attempts, via: clean };
    }
  }
  // Con el barrio pegado, Google a veces mueve la placa a otra cuadra y esa respuesta se
  // descarta: se prueba otra vez solo con la vía y la placa, sin el barrio.
  const street = clean.split(",")[0]?.trim();
  if (last.kind === "not_found" && street && street !== clean && WRITTEN_STREET_RE.test(plain(street))) {
    const response = await request(street);
    if (response.kind === "response") {
      const outcome = interpretGeocode(response.data, street);
      attempts.push({ address: street, query: buildGeocodeQuery(street), data: response.data, outcome });
      if (outcome.kind === "found") return { outcome, attempts, via: street };
    }
  }
  return { outcome: last, attempts, via };
}

/** Lo que respondió Places y el lugar que se eligió con eso (si hubo uno). */
async function placesAnswer(address: string, near: LatLng | null, places: PlacesRequest): Promise<{ data: GooglePlacesResponse; outcome: GeocodeOutcome | null } | null> {
  const response = await places(address, near);
  if (response.kind !== "response") return null;
  const outcome = interpretPlaces(response.data, address, near);
  return { data: response.data, outcome: outcome.kind === "found" ? { ...outcome, fromPlaces: true } : null };
}

async function placesStep(address: string, near: LatLng | null, places: PlacesRequest): Promise<GeocodeOutcome | null> {
  return (await placesAnswer(address, near, places))?.outcome ?? null;
}

/** La placa de una dirección sin espacios ni signos («Calle 70 # 91B2-14» y «Cl 70 #91 B2-14» → «91b214»), o null si no trae. */
export function plateKey(address: string): string | null {
  const m = /#\s*(\d+(?:\s*[a-z]\d?)?)\s*[-–]\s*(\d+)/iu.exec(address);
  return m ? `${m[1]}${m[2]}`.replace(/\s+/g, "").toLowerCase() : null;
}

/**
 * ¿Places lista, a menos de `PLACE_MISMATCH_M` del punto de Geocoding, un lugar
 * cuya dirección tiene la misma placa que la escrita? Entonces el punto está
 * bien. Pide las dos cosas a la vez: un lugar cualquiera cerca no confirma nada
 * (junto a Villa Fátima hay de todo), y la misma placa lejos del punto es justo
 * el caso en que Geocoding se equivocó (Conjunto Salamanca, 13/12).
 */
export function placesListsPlateAt(data: GooglePlacesResponse, address: string, point: LatLng): boolean {
  const written = plateKey(address);
  if (!written) return false;
  return (data.places ?? []).some(
    (p) => p.location && plateKey(p.formattedAddress ?? "") === written && haversineKm({ lat: p.location.latitude, lng: p.location.longitude }, point) * 1000 <= PLACE_MISMATCH_M,
  );
}

/** Un solo intento: si Google no responde, quien llama decide (hoy: pasa el
 *  pedido a la central, no se cobra sin ubicación). */
export async function geocodeAddress(address: string, { near = null }: { near?: LatLng | null } = {}): Promise<GeocodeOutcome> {
  if (env.geocodeSimulated) return { kind: "found", location: simulatedLocation(addressForMap(address)) };
  // Un enlace de Google Maps: su punto, o el nombre del lugar que nombra.
  const link = mapsLinkIn(address);
  if (link) {
    const target = await resolveMapsLink(link);
    if (target.kind === "point") return { kind: "found", location: target.location, place: target.name };
    if (target.kind === "unknown") return { kind: "not_found" };
    const { outcome } = await resolveGeocode(target.name, requestGeocode, { near });
    return outcome.kind === "found" ? { ...outcome, byName: true, place: outcome.place ?? target.name } : outcome;
  }
  const { outcome, attempts } = await resolveGeocode(address, requestGeocode, { near });
  const failed = attempts.find((a) => a.outcome.kind === "failed");
  if (failed) console.error(`[geocode] ${failed.data.status}: ${failed.data.error_message ?? ""}`);
  return outcome;
}

/**
 * La consulta a Google, con la respuesta tal cual: `geocodeAddress` decide
 * con ella, y la medición de precisión (`address-bench.ts`) además la muestra.
 */
export async function requestGeocode(
  address: string,
): Promise<{ kind: "response"; data: GoogleGeocodeResponse } | { kind: "failed" } | { kind: "disabled" }> {
  const key = env.google.mapsApiKey;
  if (!key) return { kind: "disabled" };

  const params = new URLSearchParams({
    address: buildGeocodeQuery(address),
    components: "country:CO",
    bounds: `${AREA.south},${AREA.west}|${AREA.north},${AREA.east}`,
    region: "co",
    language: "es",
    key,
  });

  try {
    const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[geocode] error HTTP ${response.status}`);
      await recordGeocodeUsage({ ok: false, billable: false });
      return { kind: "failed" };
    }
    const data = (await response.json()) as GoogleGeocodeResponse;
    // Google cobra lo que responde, también si no encontró la dirección.
    const answered = data.status === "OK" || data.status === "ZERO_RESULTS";
    await recordGeocodeUsage({ ok: answered, billable: answered });
    return { kind: "response", data };
  } catch (error) {
    await recordGeocodeUsage({ ok: false, billable: false });
    console.error("[geocode] no se pudo consultar:", error instanceof Error ? error.message : error);
    return { kind: "failed" };
  }
}

// ---------------------------------------------------------------------------
// Places: los lugares con nombre que Geocoding no ubica
// ---------------------------------------------------------------------------

/** Lo que devuelve Places (Text Search, campos pedidos en `requestPlaces`). */
export type GooglePlacesResponse = {
  places?: { displayName?: { text: string }; formattedAddress?: string; location?: { latitude: number; longitude: number }; types?: string[] }[];
  error?: { message?: string; status?: string };
};

type PlacesRequest = (address: string, near: LatLng | null) => Promise<{ kind: "response"; data: GooglePlacesResponse } | { kind: "failed" } | { kind: "disabled" }>;

/** Centro de Cali: hacia dónde se sesga la búsqueda si no se sabe del restaurante. */
const CALI_CENTER: LatLng = { lat: 3.4372, lng: -76.5225 };
/** Hasta dónde se busca primero alrededor del restaurante (es un sesgo, no un límite). */
const PLACES_BIAS_M = 6_000;
/** Con varios lugares del mismo nombre, el más cercano al restaurante vale si
 *  está a menos de esto; si no, decide la central. */
const SAME_NAME_NEAR_KM = 5;

/** Palabras que no distinguen un lugar de otro: el tipo de lugar, la puerta, la vía, la ciudad. */
const PLACE_STOPWORDS = new Set(
  (
    "unidad conjunto conj residencial residencias urbanizacion urb condominio agrupacion ciudadela edificio edif torre torres apto apartamento casa bloque piso local " +
    "porteria entrada principal sede clinica hospital fundacion universidad colegio parcelacion centro comercial cc " +
    "la el los las de del y en a al por para con cali colombia jamundi yumbo km av avenida calle carrera cra cr cl cll kr via autopista barrio comuna urgencias " +
    "no numero"
  ).split(" "),
);

function nameTokens(text: string): Set<string> {
  const words = plain(text)
    .replace(/valle\s+del\s+cauca/gu, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !/\d/.test(w) && !PLACE_STOPWORDS.has(w));
  return new Set(words);
}

/** Cuántas palabras del nombre del lugar están en lo escrito, y qué parte de
 *  su nombre son: «Conjunto Residencial Santa Clara» para «Unidad Santa Clara»
 *  son 2 y 1; «Universidad Autónoma de Occidente» para «Universidad Autónoma», 1 y 0,5. */
function nameScore(display: string, written: Set<string>): { shared: number; ratio: number } {
  const own = nameTokens(display);
  let shared = 0;
  for (const t of own) if (written.has(t)) shared++;
  return { shared, ratio: own.size ? shared / own.size : 0 };
}

/**
 * Pura: decide con la respuesta de Places. Vale un lugar cuyo nombre esté en
 * lo escrito (al menos la mitad de sus palabras), dentro del área; gana el que
 * más palabras comparte. Si los
 * mejores son el mismo lugar (a menos de 500 m entre sí), ese. Si son lugares
 * distintos con el mismo nombre («Santa Clara» hay en Colseguros, en el norte
 * y en Valle del Lili), el más cercano al restaurante si está a menos de 5 km,
 * marcado para que el restaurante lo confirme; si no, nada (la central).
 */
export function interpretPlaces(data: GooglePlacesResponse, address: string, near: LatLng | null): GeocodeOutcome {
  const written = nameTokens(address);
  if (!written.size) return { kind: "not_found" };
  const expected = requestedMunicipality(address);
  const candidates = (data.places ?? [])
    .filter((p) => p.location && p.displayName?.text)
    .map((p, rank) => ({
      rank,
      name: p.displayName!.text,
      address: p.formattedAddress ?? "",
      location: { lat: p.location!.latitude, lng: p.location!.longitude },
      score: nameScore(p.displayName!.text, written),
    }))
    .filter((c) => c.score.shared > 0 && c.score.ratio >= 0.5 && insideArea(c.location) && (!expected || plain(c.address).includes(expected.key)));
  if (!candidates.length) return { kind: "not_found" };
  // Gana el que más palabras comparte («Océano Verde» sobre «Centro Comercial
  // Alfaguara» para «Parcelación Océano Verde, Alfaguara»), y entre esos el más completo.
  const most = Math.max(...candidates.map((c) => c.score.shared));
  const top = Math.max(...candidates.filter((c) => c.score.shared === most).map((c) => c.score.ratio));
  const best = candidates.filter((c) => c.score.shared === most && c.score.ratio === top);
  const first = best[0];
  const samePlace = best.every((c) => haversineKm(c.location, first.location) * 1000 <= AMBIGUOUS_M);
  let chosen = first;
  let guessed = false;
  if (!samePlace) {
    if (!near) return { kind: "not_found" };
    const byDistance = [...best].sort((a, b) => haversineKm(a.location, near) - haversineKm(b.location, near));
    if (haversineKm(byDistance[0].location, near) > SAME_NAME_NEAR_KM) return { kind: "not_found" };
    chosen = byDistance[0];
    guessed = true;
  }
  const street = chosen.address.split(",")[0]?.trim();
  const place = street && !plain(chosen.name).includes(plain(street)) ? `${chosen.name}, ${street}` : chosen.name;
  return { kind: "found", location: chosen.location, byName: true, place, ...(guessed ? { guessed } : {}), ...(looksLikeMultiUnit(chosen.name) ? { unit: true } : {}) };
}

/** La búsqueda en Places (Text Search), sesgada hacia el restaurante. */
export async function requestPlaces(
  address: string,
  near: LatLng | null,
): Promise<{ kind: "response"; data: GooglePlacesResponse } | { kind: "failed" } | { kind: "disabled" }> {
  const key = env.google.mapsApiKey;
  if (!key) return { kind: "disabled" };
  const center = near ?? CALI_CENTER;
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.location,places.types",
      },
      body: JSON.stringify({
        textQuery: buildGeocodeQuery(address),
        languageCode: "es",
        regionCode: "CO",
        pageSize: 5,
        locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: PLACES_BIAS_M } },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[places] error HTTP ${response.status}`);
      return { kind: "failed" };
    }
    return { kind: "response", data: (await response.json()) as GooglePlacesResponse };
  } catch (error) {
    console.error("[places] no se pudo consultar:", error instanceof Error ? error.message : error);
    return { kind: "failed" };
  }
}
