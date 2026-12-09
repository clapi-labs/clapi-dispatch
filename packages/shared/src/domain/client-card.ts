/**
 * La «tarjeta» del cliente: un mensaje que solo trae su nombre, su teléfono y
 * en cuánto está listo, una cosa por línea, como lo escriben los restaurantes:
 *
 *   Manuel
 *   3005550106
 *   En 10min
 *
 * Con los datos ya capturados delante, el modelo a veces devolvía el nombre o
 * el teléfono viejo en vez del que acababa de llegar (pruebas del 2/12: «José
 * 3005550101» dejó el teléfono anterior; «Manuel» dejó «Ana Gómez»), o
 * leía el nombre del cliente como el del restaurante. Lo que dice la tarjeta
 * manda: es lo último que escribió el restaurante.
 *
 * Solo se lee si TODAS las líneas son nombre, teléfono, tiempo o una etiqueta
 * («Teléfono:»). Una dirección, una nota o cualquier otra cosa: no es una
 * tarjeta y queda en manos del modelo.
 */

export type ClientCard = {
  nombreCliente: string | null;
  telefonoCliente: string | null;
  listoEnMinutos: number | null;
};

/** Minúsculas y sin tildes. */
function plain(s: string) {
  return s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

const PHONE = /^\+?(?:57)?(3\d{9})$/;
const LABEL = /^(?:nombre|cliente|telefono|tel|cel|celular|numero|whatsapp|wpp|contacto)\s*:?\s*/;
/** «en 10», «En 15min», «10 minutos», «20 Mon», «ok en 15 minutos». */
const TIME = /^(?:ok\s+|listo\s+|sale\s+|sale en\s+)?(?:en\s*)?(\d{1,3})\s*(?:min|mins|minuto|minutos|mon|m)?\.?$/;
const READY_NOW = /^(?:ya (?:esta|sale|salio)(?: list[oa])?|esta list[oa]|list[oa]|ya)\.?$/;
/** «Mauricio en 15min»: el nombre y el tiempo en la misma línea. */
const NAME_AND_TIME = /^(.+?)\s+(?:en\s*)?(\d{1,3})\s*(?:min|mins|minuto|minutos)\.?$/;

/** Palabras que no son de un nombre: direcciones, pagos, puertas, saludos. */
const NOT_NAME = new Set(
  (
    "calle cl cll carrera cra cr kr kra av avenida diagonal dg transversal tv autopista via barrio unidad conjunto edificio torre apto apartamento casa piso local bloque " +
    "porteria urbanizacion condominio residencial km efectivo nequi daviplata transferencia datafono tarjeta pago paga pagado cambio vuelto devuelta " +
    "hola buenas buenos dias tardes noches gracias porfa favor ok listo lista ya sale min minutos pedido domicilio domi moto servicio cliente " +
    "si no es una el la los las de del para con sin por y o salsa salsas pina rosada " +
    "dale vale okey bueno perfecto claro correcto exacto confirmo confirmado cancela cancelar nada ninguno ninguna urgente mejor espera"
  ).split(" "),
);

function nameOf(raw: string): string | null {
  const words = raw.trim().split(/\s+/);
  if (words.length > 4) return null;
  if (!words.every((w) => /^[\p{L}][\p{L}'.]*$/u.test(w) && w.replace(/\./g, "").length >= 2)) return null;
  if (words.some((w) => NOT_NAME.has(plain(w).replace(/\./g, "")))) return null;
  return words.join(" ");
}

export function parseClientCard(text: string | null | undefined): ClientCard | null {
  const lines = (text ?? "")
    .split(/\n+/)
    .map((l) => l.replace(/[*_~]/g, "").trim())
    .filter(Boolean);
  if (!lines.length || lines.length > 6) return null;

  const card: ClientCard = { nombreCliente: null, telefonoCliente: null, listoEnMinutos: null };
  const set = <K extends keyof ClientCard>(key: K, value: ClientCard[K]) => {
    // Dos nombres o dos teléfonos distintos: no se sabe cuál es, que lo lea el modelo.
    if (card[key] != null && card[key] !== value) return false;
    card[key] = value;
    return true;
  };

  for (const raw of lines) {
    const line = raw.normalize("NFC").replace(/[¡!¿?,;]/g, "").trim();
    const p = plain(line);
    const unlabeled = p.replace(LABEL, "");
    // Lo mismo sin la etiqueta, con sus mayúsculas y tildes (plain no cambia el largo de un texto en NFC).
    const original = line.slice(p.length - unlabeled.length).trim();
    const digits = unlabeled.replace(/[\s().-]/g, "");
    const phone = PHONE.exec(digits);
    if (phone) {
      if (!set("telefonoCliente", phone[1])) return null;
      continue;
    }
    const time = TIME.exec(unlabeled);
    if (time) {
      if (!set("listoEnMinutos", Number(time[1]))) return null;
      continue;
    }
    if (READY_NOW.test(unlabeled)) {
      if (!set("listoEnMinutos", 0)) return null;
      continue;
    }
    // Una etiqueta sola («Teléfono», «Cliente:») no dice nada.
    if (!unlabeled) continue;
    const both = NAME_AND_TIME.exec(original);
    if (both && nameOf(both[1])) {
      if (!set("nombreCliente", nameOf(both[1])) || !set("listoEnMinutos", Number(both[2]))) return null;
      continue;
    }
    const name = nameOf(original);
    if (name) {
      if (!set("nombreCliente", name)) return null;
      continue;
    }
    return null;
  }
  // Con un solo dato (solo «10 minutos», solo «Juan») el modelo lo hace bien: la tarjeta es para varios.
  const found = [card.nombreCliente, card.telefonoCliente, card.listoEnMinutos].filter((v) => v != null).length;
  return found >= 2 ? card : null;
}

/**
 * Un nombre solo («Hector», «Juanito»), en una línea: la respuesta a «¿me pasas
 * el nombre del cliente?». El modelo a veces no lo tomaba («Hector» no y
 * «Héctor» sí, 3/12). Quien llama lo usa solo si el nombre es lo único que falta.
 */
export function parseClientName(text: string | null | undefined): string | null {
  const lines = (text ?? "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  return nameOf(lines[0].normalize("NFC").replace(/[¡!¿?,;.*_~]/g, "").trim());
}
