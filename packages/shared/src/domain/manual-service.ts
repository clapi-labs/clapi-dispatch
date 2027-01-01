/**
 * Servicio manual (docs/INTERVENCION-MANUAL.md, «Crear un servicio a mano»): la
 * central lo crea desde el chat de un restaurante cuando el bot se trabó. Aquí
 * está lo que no toca la base: validar lo que llena la central y leer un mensaje
 * del chat para rellenar el formulario.
 *
 * Nada de esto cotiza ni decide: el precio lo pone la central (el portal le
 * sugiere el de la tabla, que ella puede cambiar).
 */

import { isForeignPhone, isFullPhone, plusForeignPhone, type PaymentMethod } from "./extraction";

export type ManualServiceInput = {
  /** La dirección sin torre ni apartamento. */
  address: string;
  /** Torre y apto, casa, local: lo que va después de la dirección. */
  detail: string | null;
  /** Del cliente: los 10 dígitos, o completo con indicativo si es de otro país. */
  phone: string;
  name: string | null;
  /** En cuántos minutos está lista la comida; 0, ya lo está. Obligatorio: el domiciliario sale según eso. */
  readyInMinutes: number;
  /** El valor del domicilio, el que fijó la central. */
  price: number;
  payment: PaymentMethod | null;
  /** Lo que el domiciliario cobra al cliente, si algo. */
  collect: number | null;
  notes: string | null;
  /** Dónde queda la entrega, si el portal la ubicó. */
  location: { lat: number; lng: number } | null;
  neighborhood: string | null;
};

const PAYMENTS: readonly PaymentMethod[] = ["efectivo", "transferencia", "datafono"];

/** Los 10 dígitos de un teléfono de Colombia, o el número completo con indicativo si es de otro país (con el «+», de cualquiera); nada si no es ninguno. */
export function customerPhoneDigits(text: string): string | null {
  const foreign = plusForeignPhone(text);
  if (foreign) return foreign;
  const digits = text.replace(/\D/g, "").replace(/^57(?=\d{10}$)/, "");
  return isFullPhone(digits) || isForeignPhone(digits) ? digits : null;
}

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

const whole = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null);

function point(value: unknown): { lat: number; lng: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { lat, lng } = value as { lat?: unknown; lng?: unknown };
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/**
 * Lo que mandó el formulario, ya limpio, o el primer error en palabras de la
 * central. Los datos obligatorios son los mismos que pide el bot: dirección,
 * teléfono del cliente y el valor del domicilio (el tiempo y el nombre no).
 */
export function parseManualService(body: unknown): { ok: true; value: ManualServiceInput } | { ok: false; error: string } {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;

  const address = text(b.address, 200);
  if (!address) return { ok: false, error: "Falta la dirección de entrega" };

  const phone = typeof b.phone === "string" ? customerPhoneDigits(b.phone) : null;
  if (!phone) return { ok: false, error: "El teléfono del cliente tiene que ser de 10 dígitos (o, si es de otro país, completo con el + y el indicativo)" };

  const price = whole(b.price);
  if (price === null || price <= 0) return { ok: false, error: "Falta el valor del domicilio" };

  if (b.readyInMinutes === null || b.readyInMinutes === undefined) return { ok: false, error: "Falta en cuántos minutos está lista la comida" };
  const ready = whole(b.readyInMinutes);
  if (ready === null || ready < 0 || ready > 240) return { ok: false, error: "El tiempo de recogida tiene que ser de 0 a 240 minutos" };

  const payment = typeof b.payment === "string" && (PAYMENTS as readonly string[]).includes(b.payment) ? (b.payment as PaymentMethod) : null;
  const collect = whole(b.collect);

  return {
    ok: true,
    value: {
      address,
      detail: text(b.detail, 80),
      phone,
      name: text(b.name, 80),
      readyInMinutes: ready,
      price,
      payment,
      collect: collect !== null && collect > 0 ? collect : null,
      notes: text(b.notes, 600),
      location: point(b.location),
      neighborhood: text(b.neighborhood, 80),
    },
  };
}

// ---------------------------------------------------------------------------
// Rellenar el formulario desde un mensaje del chat
// ---------------------------------------------------------------------------

/** Lo que se pudo leer de un mensaje; solo vienen los campos que se encontraron. */
export type ParsedOrderText = Partial<{ address: string; detail: string; phone: string; name: string; payment: PaymentMethod; readyInMinutes: number }>;

/** `Etiqueta: valor`, con o sin asteriscos de WhatsApp (`*Cliente:* Ana`). */
const LABELED = /^[\s*_>•-]*([\p{L} ]{2,24}?)\s*[*_]*\s*[:=]\s*[*_]*\s*(.+?)\s*$/u;

// Sin \b al final: «CR12 # 34-56» y «Cl5» también son vías.
const STREET_WORD = /\b(?:carrera|cra|kra|kr|cr|calle|cll|cl|avenida|av|diagonal|diag|dg|transversal|trans|tv|circular|autopista)\.?\s*#?\s*\d/iu;

/** «Ya está», «listo ya», «ya sale»: la comida ya está lista. */
const READY_NOW = /^\s*(?:ya\s+est[aá](?:\s+list[oa]s?)?|list[oa]s?\s+ya|ya\s+(?:sale|sali[oó]|list[oa]s?)|ya)\s*[.!👍🙏]*\s*$/iu;
/** «en 10», «En 15 minutos está listo», «20 min», «listo en 5». */
const READY_IN = /(?:^|[\s,(])(?:en|dentro\s+de)\s+(\d{1,3})\s*(?:min(?:utos?)?|m)?(?![\d#-])|(?:^|[\s,(])(\d{1,3})\s*min(?:utos?)?\b/iu;

/** Los minutos que dice el mensaje para que esté lista, o nada. Solo de 0 a 120. */
function readyIn(lines: string[]): number | undefined {
  let found: number | undefined;
  for (const line of lines) {
    if (READY_NOW.test(line)) found = 0;
    else if (!STREET_WORD.test(line) || /min/i.test(line)) {
      const m = READY_IN.exec(line);
      const n = m ? Number(m[1] ?? m[2]) : NaN;
      if (Number.isFinite(n) && n <= 120) found = n;
    }
  }
  return found;
}
const MOBILE = /(?<!\d)(?:\+?57[\s.-]?)?(3\d{2})[\s.-]?(\d{3})[\s.-]?(\d{2})[\s.-]?(\d{2})(?!\d)/u;

function paymentIn(value: string): PaymentMethod | null {
  const v = value.toLowerCase();
  if (/transferencia|nequi|daviplata|bancolombia|davivienda|\bpse\b|ya (?:est[aá] )?pagad/.test(v)) return "transferencia";
  if (/dat[aá]fono|tarjeta/.test(v)) return "datafono";
  if (/efectivo|contra ?entrega|cancel[ao] en efectivo/.test(v)) return "efectivo";
  return null;
}

/**
 * Lee un mensaje del chat y devuelve lo que sirve para el formulario. Entiende
 * dos formas:
 *
 * - El ticket con etiquetas que algunos restaurantes mandan («Cliente:»,
 *   «Teléfono:», «Dirección:», «Pago:»).
 * - Una frase suelta («Soy Marta… es la dirección caserío de lili carrera
 *   12 número 34.56»): de ahí sale la dirección, desde la palabra «dirección»
 *   o desde la vía, y el celular si trae uno.
 *
 * No inventa: lo que no encuentra no viene, y la central lo escribe.
 */
export function parseOrderText(message: string): ParsedOrderText {
  const found: ParsedOrderText = {};
  const lines = message.split(/\r?\n/);

  for (const line of lines) {
    const m = LABELED.exec(line);
    if (!m) continue;
    const label = m[1].trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    const value = m[2].replace(/[*_]/g, "").trim();
    if (!value) continue;
    if (/^(cliente|nombre|nombre del cliente|para)$/.test(label)) found.name ??= value;
    else if (/^(telefono|tel|celular|cel|whatsapp|movil|contacto)$/.test(label)) found.phone ??= customerPhoneDigits(value) ?? undefined;
    else if (/^(direccion|dir|entrega|direccion de entrega)$/.test(label)) found.address ??= value;
    else if (/^(torre|apto|apartamento|casa|detalle|interior|unidad)$/.test(label)) found.detail ??= value;
    else if (/^(pago|metodo de pago|forma de pago|medio de pago)$/.test(label)) found.payment ??= paymentIn(value) ?? undefined;
  }
  // `undefined` no es un dato.
  for (const key of Object.keys(found) as (keyof ParsedOrderText)[]) if (found[key] === undefined) delete found[key];

  if (!found.phone) {
    const phone = MOBILE.exec(message);
    if (phone) found.phone = phone.slice(1).join("");
  }

  if (!found.address) {
    for (const line of lines) {
      if (!STREET_WORD.test(line)) continue;
      // «…es la dirección caserío de lili carrera 102…»: lo que va después de «dirección».
      const after = /direcci[oó]n\s*[:\-]?\s*(.+)$/iu.exec(line)?.[1];
      const fromStreet = STREET_WORD.exec(line);
      found.address = (after ?? (fromStreet ? line.slice(fromStreet.index) : line)).replace(/[.\s]+$/, "").trim();
      break;
    }
  }

  const ready = readyIn(lines);
  if (ready !== undefined) found.readyInMinutes = ready;

  const payment = found.payment ?? paymentIn(message);
  if (payment) found.payment = payment;
  return found;
}
