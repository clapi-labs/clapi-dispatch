import { PIN_ADDRESS, splitDoor } from "./extraction";

/**
 * La forma única de una dirección, para reconocerla se escriba como se escriba
 * (docs/DIRECCIONES-Y-ZONAS.md, «Directorio de direcciones»):
 *
 *   «Cra 5 #38-50», «carrera 5 No. 38 - 50», «kr5 38 50»  →  «KR 5 # 38-50»
 *
 * - `street`: vía con número (o avenida con nombre), placa y cuadrante, o el
 *   cruce de dos vías. La puerta (torre, apto, casa…) no entra, ni el barrio o
 *   la ciudad que vengan después de la placa.
 * - `name`: un lugar sin vía ni placa («Unidad Reserva Campestre»), sin tildes,
 *   sin mayúsculas y sin las palabras que lo anuncian («unidad», «conjunto»).
 *
 * Lo que tiene una vía pero no se deja leer con seguridad devuelve `null`: no
 * se adivina, porque dos direcciones distintas con la misma clave mandarían un
 * pedido al punto de la otra.
 */
export type AddressKey = { kind: "street" | "name"; key: string };

/** Quita tildes, pasa a minúsculas y deja solo letras, números, «#» y «-». */
function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/(?<![\p{L}])n[°ºo]\s*\.?(?=\s*\d)|\bnro\.?|\bnum(?:ero)?\.?(?=\s*\d)/gu, " # ")
    .replace(/[^\p{L}\p{N}#-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ROADS: [RegExp, string][] = [
  [/^(?:calle|calles|cale|cll|cl)$/, "CL"],
  [/^(?:carrera|carerra|carrrera|carreta|cra|cr|kra|kr|k|crr|kar)$/, "KR"],
  [/^(?:diagonal|diag|dg)$/, "DG"],
  [/^(?:transversal|transv|trans|tv|tr)$/, "TV"],
  [/^(?:avenida|avda|av)$/, "AV"],
  [/^(?:circular|cq)$/, "CQ"],
  [/^(?:autopista|aut)$/, "AU"],
];
const ROAD_WORDS = String.raw`calle|calles|cale|cll|cl|carrera|carerra|carrrera|carreta|cra|cr|kra|kr|k|crr|kar|diagonal|diag|dg|transversal|transv|trans|tv|tr|avenida|avda|av|circular|cq|autopista|aut`;

function roadCode(word: string): string | null {
  return ROADS.find(([re]) => re.test(word))?.[1] ?? null;
}

/** Cuadrantes: «sur», «oeste», «norte» («n», «nte», pegada al número en Cali: «Av 6N»), «este». */
const QUADRANT = String.raw`sur|oeste|oe|norte|nte|nt|n|este`;
function quadrantCode(word: string | undefined): string | null {
  if (!word) return null;
  if (word === "sur") return "SUR";
  if (word === "oeste" || word === "oe") return "OE";
  if (word === "este") return "ESTE";
  return "N";
}

/** Un número de vía o de placa con su letra y su bis: «5», «85C», «5 bis A», «38a». */
const NUMBER = String.raw`(\d{1,3})(?:\s?([a-h])(?![\p{L}]))?(?:\s?(bis)(?![\p{L}]))?(?:\s?([a-h])(?![\p{L}]))?`;

function numberPart(n: string, a?: string, bis?: string, b?: string) {
  return [String(Number(n)), a?.toUpperCase() ?? "", bis ? " BIS" : "", b ? ` ${b.toUpperCase()}` : ""].join("");
}

/** Entre dos números tiene que haber algo («98 # 42» no es «98 # 4-2»). */
const SEP = String.raw`(?:\s?[#-]\s?|\s)`;

// vía + número (+ cuadrante) + [#] + número de la placa (+ cuadrante) + - + metros (+ cuadrante)
const STREET_RE = new RegExp(
  String.raw`(?:^|\s)(${ROAD_WORDS})\s?${NUMBER}\s?(?:(${QUADRANT})(?![\p{L}]))?${SEP}${NUMBER}\s?(?:(${QUADRANT})(?![\p{L}]))?${SEP}(\d{1,3})(?![\p{N}])(?:\s(${QUADRANT})(?![\p{L}]))?`,
  "u",
);

// Una avenida con nombre: «Avenida Roosevelt # 30-10», «Av. Pasoancho #80-12».
const NAMED_AVENUE_RE = new RegExp(String.raw`(?:^|\s)(?:avenida|avda|av|autopista|via)\s((?:[\p{L}]+\s){1,3})#\s?${NUMBER}\s?-?\s?(\d{1,3})(?![\p{N}])(?:\s(${QUADRANT})(?![\p{L}]))?`, "u");

// El cruce: «Calle 5 con Carrera 38».
const CROSS_RE = new RegExp(String.raw`(?:^|\s)(${ROAD_WORDS})\s?${NUMBER}\s?(?:(${QUADRANT})(?![\p{L}]))?\s(?:con|y|x)\s(${ROAD_WORDS})\s?${NUMBER}\s?(?:(${QUADRANT})(?![\p{L}]))?(?![\p{N}])`, "u");

/** Hay una vía escrita con número: si no se deja leer, no es un nombre. */
const HAS_ROAD_RE = new RegExp(String.raw`(?:^|\s)(?:${ROAD_WORDS})\s?\d`, "u");

/** Palabras que anuncian un lugar o no lo distinguen: «unidad», «conjunto», «la», «cali». */
const NAME_NOISE = new Set([
  "unidad", "conjunto", "conj", "residencial", "urbanizacion", "urb", "condominio", "agrupacion", "ciudadela", "edificio", "edif",
  "de", "del", "la", "el", "los", "las", "y", "en", "barrio", "cali", "colombia",
]);

function quadrants(...words: (string | undefined)[]) {
  return [...new Set(words.map(quadrantCode).filter((q): q is string => !!q))].sort().join(" ");
}

function streetKey(text: string): string | null {
  const s = STREET_RE.exec(text);
  if (s) {
    const [, road, n1, a1, bis1, b1, q1, n2, a2, bis2, b2, q2, meters, q3] = s;
    const code = roadCode(road);
    if (!code) return null;
    const q = quadrants(q1, q2, q3);
    return `${code} ${numberPart(n1, a1, bis1, b1)} # ${numberPart(n2, a2, bis2, b2)}-${Number(meters)}${q ? ` ${q}` : ""}`;
  }
  const avenue = NAMED_AVENUE_RE.exec(text);
  if (avenue) {
    const [, name, n, a, bis, b, meters, q] = avenue;
    return `AV ${name.trim().toUpperCase()} # ${numberPart(n, a, bis, b)}-${Number(meters)}${q ? ` ${quadrantCode(q)}` : ""}`;
  }
  const cross = CROSS_RE.exec(text);
  if (cross) {
    const [, r1, n1, a1, bis1, b1, q1, r2, n2, a2, bis2, b2, q2] = cross;
    const c1 = roadCode(r1);
    const c2 = roadCode(r2);
    if (!c1 || !c2) return null;
    const one = `${c1} ${numberPart(n1, a1, bis1, b1)}${q1 ? ` ${quadrantCode(q1)}` : ""}`;
    const two = `${c2} ${numberPart(n2, a2, bis2, b2)}${q2 ? ` ${quadrantCode(q2)}` : ""}`;
    // «Calle 5 con Carrera 38» y «Carrera 38 con Calle 5» son la misma esquina.
    return [one, two].sort().join(" X ");
  }
  return null;
}

function nameKey(text: string): string | null {
  // «…, Cali, Valle del Cauca» al final es la ciudad, no el nombre; «Valle del Lili» sí lo es.
  const words = text
    .replace(/(?:\s(?:cali|colombia))*(?:\svalle(?:\sdel\scauca)?)?(?:\s(?:cali|colombia))*$/u, "").replace(/[#-]/g, " ").split(" ").filter((w) => w && !NAME_NOISE.has(w));
  // Una frase larga no es el nombre de un lugar: es un mensaje.
  if (!words.length || words.length > 6) return null;
  const key = words.join(" ");
  return key.replace(/[^\p{L}]/gu, "").length >= 4 ? key : null;
}

/** La clave de una dirección escrita, o `null` si no se puede leer con seguridad. */
export function canonicalAddress(address: string | null | undefined): AddressKey | null {
  if (!address || address === PIN_ADDRESS) return null;
  if (/https?:|maps\.app|goo\.gl/i.test(address)) return null;
  const text = plain(splitDoor(address, { all: true }).direccion);
  if (!text) return null;
  const street = streetKey(text);
  if (street) return { kind: "street", key: street };
  if (HAS_ROAD_RE.test(text) || /\d{1,3}\s?-\s?\d{1,3}/.test(text)) return null;
  const name = nameKey(text);
  return name ? { kind: "name", key: name } : null;
}
