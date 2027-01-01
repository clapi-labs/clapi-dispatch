import {
  ambiguousAddress,
  buildExtractionPrompt,
  cleanCustomerName,
  deliveryLabel,
  DOUBTFUL_FIELDS,
  fixPaymentMethod,
  isForeignPhone,
  isUsablePhone,
  plusForeignPhone,
  withForeignPlus,
  looksLikeCancelRequest,
  looksLikeErrand,
  MAX_CLOCK_MIN,
  mentionsAnotherDay,
  mentionsCancelNotAsOrder,
  notADeliveryAddress,
  mergeDebtClaim,
  minutesUntilClock,
  parseDebtClaim,
  rescuePriceQuestion,
  separateDoor,
  type DebtClaim,
  type DoubtfulField,
  type Interpretation,
  type OrderDraft,
} from "@dispatch/shared";

import { env } from "../../env";
import { callOpenAi } from "./usage";
import type { DownloadedImage } from "@/services/whatsapp/client";

/** `confirms`: el restaurante aceptó el servicio cotizado (lo dice el modelo;
 *  el código igual verifica que haya una cotización que aceptar). */
/** `query`: el mensaje pregunta algo en vez de pedir (docs/BOT.md, consultas). */
/** `claim`: el restaurante reclama su plata o su datáfono, o avisa que cierra (#61). */
/** `intent`: «cotizar» si solo pregunta el precio, «pedir» si pide el servicio (null: ninguno). */
/** `errand`: pide que le compren o le traigan algo, no llevar su comida a un
 *  cliente (`byModel` lo vio el modelo, `byText` la red de seguridad en código);
 *  null si ninguno lo vio. Va a la central. */
/** `cancel`: pide cancelar un pedido ya creado (igual que `errand`: el modelo o
 *  la red en código). La cancela la central. */
export type ExtractionOutcome = {
  fields: Interpretation;
  query: "estado" | "cobertura" | null;
  claim?: DebtClaim | null;
  errand?: { byModel: boolean; byText: boolean } | null;
  cancel?: { byModel: boolean; byText: boolean } | null;
  intent: "cotizar" | "pedir" | null;
  confirms: boolean;
  confused: boolean;
  /** Alguna entrega es para otro día («para mañana»): no se despacha hoy. */
  otherDay?: boolean;
  failed: boolean;
};

function parseModelClaim(raw: unknown): DebtClaim | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const reason = r.motivo === "datafono" || r.motivo === "plata" ? r.motivo : null;
  const closing = r.cierra === true;
  if (!reason && !closing) return null;
  return { reason, closing };
}

const NOTHING: Interpretation = { origenRestaurante: null, entregas: [] };

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Lo que el modelo necesita saber del pedido en curso: los datos y la etapa,
 *  sin coordenadas ni ids internos. */
function knownForModel(known: OrderDraft) {
  return {
    etapa: known.etapa,
    soloPrecio: known.soloPrecio ?? false,
    origenRestaurante: known.origenRestaurante,
    entregas: known.entregas.map(({ direccionEntrega, direccionAlterna, barrio, detalleDireccion, esConjunto, telefonoCliente, nombreCliente, valorACobrar, metodoPago, listoEnMinutos, notas, dudas }) => ({
      direccionEntrega,
      ...(direccionAlterna ? { direccionAlterna } : {}),
      // Como el bot la nombró en sus mensajes: «el de la comuna 16» habla de esta.
      comoLaNombro: deliveryLabel({ barrio: barrio ?? null, direccionEntrega }),
      detalleDireccion,
      esConjunto,
      telefonoCliente,
      nombreCliente,
      valorACobrar,
      metodoPago,
      listoEnMinutos,
      notas,
      dudas: dudas ?? [],
    })),
  };
}

/**
 * El teléfono del cliente en la forma que se guarda: los 10 dígitos de un
 * celular colombiano, sin el indicativo («+57 300 5550101» → «3005550101»).
 * Uno de otro país con su indicativo («+49 1512 3456789») se guarda completo.
 * `doubtful` si no da 10 dígitos (le falta o le sobra uno, o es un fijo
 * viejo): se guarda igual, pero el restaurante lo confirma.
 */
export function customerPhone(raw: unknown): { phone: string | null; doubtful: boolean } {
  const foreign = typeof raw === "string" ? plusForeignPhone(raw) : null;
  if (foreign) return { phone: foreign, doubtful: false };
  let digits = typeof raw === "string" || typeof raw === "number" ? String(raw).replace(/\D/g, "") : "";
  if (digits.length === 12 && digits.startsWith("57")) digits = digits.slice(2);
  if (digits.length < 7) return { phone: null, doubtful: false };
  return { phone: digits, doubtful: digits.length !== 10 && !isForeignPhone(digits) };
}

/** Una entrega tal como la devolvió el modelo, validada campo por campo. */
export function parseDelivery(raw: Record<string, unknown>, now = new Date()): Interpretation["entregas"][number] {
  // «34.000» en una factura a veces llega como el número 34: nadie cobra
  // menos de mil pesos, así que va en miles.
  const valor =
    typeof raw.valorACobrar === "number"
      ? raw.valorACobrar > 0 && raw.valorACobrar < 1000
        ? Math.round(raw.valorACobrar * 1000)
        : raw.valorACobrar
      : typeof raw.valorACobrar === "string" && /\d/.test(raw.valorACobrar)
        ? Number(raw.valorACobrar.replace(/\D/g, ""))
        : null;
  // Una hora («para las 6 pm») la convierte el código, no el modelo; un pedido
  // para otro día no tiene tiempo de hoy.
  const forOtherDay = raw.otroDia === true;
  const byClock = forOtherDay || typeof raw.listoALas !== "string" ? null : minutesUntilClock(raw.listoALas, now);
  const listo = forOtherDay ? null : byClock ?? (typeof raw.listoEnMinutos === "number" && typeof raw.listoALas !== "string" ? Math.round(raw.listoEnMinutos) : null);
  const listoMax = byClock !== null ? MAX_CLOCK_MIN : MAX_LISTO_MIN;
  const phone = customerPhone(raw.telefonoCliente);
  // El valor y el pago no se le preguntan al restaurante: no se dudan.
  const doubts = Array.isArray(raw.dudas)
    ? raw.dudas.filter((k): k is DoubtfulField => (DOUBTFUL_FIELDS as readonly unknown[]).includes(k) && k !== "valorACobrar" && k !== "metodoPago")
    : [];
  if (phone.doubtful) doubts.push("telefonoCliente");
  // La torre y el apartamento pasan completos a la puerta, aunque el modelo los deje en la dirección.
  const notAddress = notADeliveryAddress(text(raw.direccionEntrega));
  const door = separateDoor({
    direccionEntrega: notAddress.not ? null : text(raw.direccionEntrega),
    detalleDireccion: text(raw.detalleDireccion) ?? notAddress.door,
    esConjunto: typeof raw.esConjunto === "boolean" ? raw.esConjunto : null,
  });
  // Sin tipo de vía («la 42 con 83») el mapa puede ubicarla en otro lado: se confirma.
  if (ambiguousAddress(door.direccionEntrega)) doubts.push("direccionEntrega");
  return {
    direccionEntrega: door.direccionEntrega,
    telefonoCliente: phone.phone,
    nombreCliente: cleanCustomerName(text(raw.nombreCliente)),
    valorACobrar: valor && valor > 0 ? valor : null,
    metodoPago: raw.metodoPago === "efectivo" || raw.metodoPago === "transferencia" || raw.metodoPago === "datafono" ? raw.metodoPago : null,
    listoEnMinutos: listo !== null && listo >= 0 && listo <= listoMax ? listo : null,
    notas: text(raw.notas),
    detalleDireccion: door.detalleDireccion,
    esConjunto: door.esConjunto,
    barrio: text(raw.barrio),
    direccionAlterna: text(raw.direccionAlterna),
    // Solo los nombres conocidos y que tengan un valor: dudar de un null no aporta.
    dudas: doubts.length ? [...new Set(doubts)] : null,
  };
}

const TIMEOUT_MS = 30_000; // una foto en alta resolución tarda más que un texto
const RETRY_DELAY_MS = 800;

/** Fallos que valen un segundo intento: red, tiempo agotado, 429 y 5xx. Un 4xx
 *  (llave mala, petición inválida) se repetiría igual. */
function isTransient(status: number) {
  return status === 429 || status >= 500;
}

/** "19:05": para que el modelo convierta "lista a las 7:40" en minutos. */
function horaCali() {
  return new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}

/** «miércoles 16 de diciembre de 2026»: sin la fecha, el modelo tomaba la de
 *  hoy («16 de Dic», 16/12) por otro día y borraba el tiempo. */
function fechaCali() {
  return new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date()).replace(",", "");
}

/** Más de 3 horas no es un domicilio que se esté pidiendo ahora: mejor repreguntar. */
const MAX_LISTO_MIN = 180;

/**
 * Una sola llamada con salida JSON forzada. Recibe lo ya capturado para que
 * el modelo sepa a qué campo pertenece un dato suelto ("3001234567" → el
 * teléfono que faltaba). Si OpenAI falla, devuelve `failed` y el llamador
 * conserva el borrador tal cual — un error de red no puede borrar el pedido.
 */
export async function interpretMessage(
  messageText: string,
  known: OrderDraft,
  images: DownloadedImage[] = [],
  { onRaw }: { onRaw?: (raw: unknown) => void } = {},
): Promise<ExtractionOutcome> {
  const prompt = `Hoy es ${fechaCali()}. Hora actual: ${horaCali()}\n\nDatos ya capturados:\n${JSON.stringify(knownForModel(known))}\n\nMensaje nuevo del restaurante:\n${messageText || "(sin texto)"}`;
  // Las fotos van como parte del mensaje nuevo: una captura del pedido se lee
  // igual que si la hubieran escrito.
  const userContent = images.length
    ? [
        { type: "text", text: `${prompt}\n\n(El restaurante adjuntó ${images.length === 1 ? "una imagen" : `${images.length} imágenes`}: léela${images.length === 1 ? "" : "s"} como parte del mensaje.)` },
        ...images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: "high" } })),
      ]
    : prompt;
  const body = JSON.stringify({
    model: images.length ? env.openai.visionModel : env.openai.chatModel,
    response_format: { type: "json_object" },
    temperature: 0,
    // Tope de la respuesta: un pedido con muchas entregas cabe de sobra. Si se
    // corta, el JSON no se puede leer y cuenta como falla de OpenAI.
    max_completion_tokens: 4000,
    messages: [
      { role: "system", content: buildExtractionPrompt() },
      { role: "user", content: userContent },
    ],
  });

  // Cada intento se mide aparte: el que se repite también se puede cobrar.
  const call = () => callOpenAi({ body, signal: AbortSignal.timeout(TIMEOUT_MS) }, images.length);

  try {
    let response: Response;
    try {
      response = await call();
      if (isTransient(response.status)) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      console.warn("[openai] falló, reintentando una vez:", error instanceof Error ? error.message : error);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      response = await call();
    }

    if (!response.ok) {
      console.error(`[openai] error ${response.status}: ${(await response.text()).slice(0, 200)}`);
      return { fields: NOTHING, query: null, intent: null, confirms: false, confused: false, failed: true };
    }

    const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = JSON.parse(data.choices?.[0]?.message?.content ?? "{}");
    // Lo que respondió el modelo antes de nuestras correcciones (para las evaluaciones).
    onRaw?.(raw);
    // El modelo marca «otro día» con solo ver una fecha («Hoy 16 de diciembre,
    // 7:30 pm», 16/12) y la hora se perdía. Sin otro día en el
    // texto, es para hoy y la hora cuenta. Con fotos manda el modelo.
    const sayToday = !images.length && !!messageText.trim() && !mentionsAnotherDay(messageText);
    const today = (e: Record<string, unknown>) => (sayToday && e.otroDia === true ? { ...e, otroDia: false } : e);

    // «Tarjeta» o «datáfono» es pagar con datáfono al recibir, no «ya pagado».
    const entregas = fixPaymentMethod<Interpretation["entregas"][number]>(
      Array.isArray(raw.entregas) ? raw.entregas.filter((e: unknown): e is Record<string, unknown> => !!e && typeof e === "object").map((e: Record<string, unknown>) => parseDelivery(today(e))) : [],
      messageText,
    );

    // El modelo quita el «+»: si el restaurante lo escribió, el número es de otro país y no se duda de él.
    const knownPhones = known.entregas.map((d) => d.telefonoCliente);
    for (const e of entregas) {
      if (!e.telefonoCliente) continue;
      const phone = withForeignPlus(e.telefonoCliente, messageText, knownPhones);
      if (phone === e.telefonoCliente || !isUsablePhone(phone)) continue;
      e.telefonoCliente = phone;
      e.dudas = e.dudas?.filter((k) => k !== "telefonoCliente") ?? null;
    }

    // Preguntar el precio a un conjunto por su nombre no es confuso: es una cotización.
    const rescue = rescuePriceQuestion(messageText, entregas, raw.confuso === true);
    entregas.splice(0, entregas.length, ...rescue.entregas);

    for (const e of entregas) {
      const real = e.dudas?.filter((k: DoubtfulField) => e[k] != null) ?? [];
      e.dudas = real.length ? real : null;
    }

    const claim = mergeDebtClaim(parseModelClaim(raw.reclamo), parseDebtClaim(messageText));
    // Basta con que uno de los dos lo vea: un encargo tomado como domicilio crea un viaje al revés.
    const errandByModel = raw.encargo === true;
    const errandByText = looksLikeErrand(messageText);
    // «Te cancelo por transferencia» es pagar: el modelo lo tomaba como cancelar (B-10, 12/12).
    const cancelByModel = raw.cancelar === true && !mentionsCancelNotAsOrder(messageText);
    const cancelByText = looksLikeCancelRequest(messageText);

    return {
      fields: {
        origenRestaurante: text(raw.origenRestaurante),
        nombreRestaurante: text(raw.nombreRestaurante),
        entregas,
        quitar: Array.isArray(raw.quitar) ? raw.quitar.filter((n: unknown): n is number => Number.isInteger(n)) : [],
      },
      query: raw.consulta === "estado" || raw.consulta === "cobertura" ? raw.consulta : null,
      claim,
      errand: errandByModel || errandByText ? { byModel: errandByModel, byText: errandByText } : null,
      cancel: cancelByModel || cancelByText ? { byModel: cancelByModel, byText: cancelByText } : null,
      intent: raw.intencion === "cotizar" || raw.intencion === "pedir" ? raw.intencion : rescue.rescued ? "cotizar" : null,
      confirms: raw.confirma === true,
      confused: rescue.confused && !claim,
      otherDay: !sayToday && Array.isArray(raw.entregas) && raw.entregas.some((e: unknown) => !!e && typeof e === "object" && (e as Record<string, unknown>).otroDia === true),
      failed: false,
    };
  } catch (error) {
    console.error("[openai] no se pudo extraer el pedido:", error instanceof Error ? error.message : error);
    return { fields: NOTHING, query: null, intent: null, confirms: false, confused: false, failed: true };
  }
}
