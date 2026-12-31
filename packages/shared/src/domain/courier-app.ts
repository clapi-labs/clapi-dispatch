import { isBeforePickup, type TripPhase } from "./phase";

/**
 * Lo que el domiciliario ve y puede hacer en la app web (`/m` en el portal,
 * docs/APP-MOTORIZADOS.md): las mismas fases y los mismos pasos que los
 * botones de WhatsApp (docs/FLUJO-DOMICILIARIO.md), dichos para quien está en
 * la calle. Pura y sin base: la usan el portal, para pintar, y el bot, para
 * validar cada toque.
 */

/** Cada cosa que puede tocar en un pedido. Son los botones de WhatsApp. */
export type AppActionId = "going" | "picked" | "picked_datafono" | "picked_plata" | "delivered" | "gate" | "no_answer" | "returned" | "decline";

export const APP_ACTION_IDS: readonly AppActionId[] = ["going", "picked", "picked_datafono", "picked_plata", "delivered", "gate", "no_answer", "returned", "decline"];

/** Lo que se le dice al conectarse sin avisos en el celular; la app lo reconoce para ofrecer el botón de activarlos. */
export const NEEDS_PUSH_MESSAGE = "Para ponerte en turno activa las alertas: así te suena cada pedido nuevo, aunque la app esté cerrada.";

export function isAppActionId(value: unknown): value is AppActionId {
  return typeof value === "string" && (APP_ACTION_IDS as readonly string[]).includes(value);
}

export type AppAction = {
  id: AppActionId;
  label: string;
  /** El paso que sigue; los demás van como opciones secundarias. */
  primary: boolean;
  /** Pide confirmar antes: lo que no se puede deshacer o avisa a otros. */
  confirm: string | null;
};

export type AppTone = "new" | "info" | "ok" | "warn" | "danger";

/** Cómo se llama cada fase para quien conduce, y de qué color va su etiqueta. */
export const APP_PHASE: Record<TripPhase, { label: string; tone: AppTone }> = {
  pending: { label: "Por asignar", tone: "info" },
  unread: { label: "Pedido nuevo", tone: "new" },
  read: { label: "Pedido nuevo", tone: "new" },
  going: { label: "En camino a recoger", tone: "warn" },
  at_pickup: { label: "En la recogida", tone: "warn" },
  carrying: { label: "Llevando el pedido", tone: "info" },
  at_delivery: { label: "En la entrega", tone: "info" },
  waiting_customer: { label: "Esperando al cliente", tone: "danger" },
  undelivered: { label: "Devolver el pedido", tone: "danger" },
  delivered: { label: "Entregado", tone: "ok" },
  gate: { label: "En portería", tone: "ok" },
  cancelled: { label: "Cancelado", tone: "danger" },
};

/** Los datos del cliente (nombre, teléfono, indicaciones y el punto en el mapa) solo desde que
 *  tiene el pedido en la mano, como el mensaje 2 de WhatsApp. Antes, solo a dónde va: la
 *  dirección con el barrio, como texto (`delivery.place`). */
export function revealsCustomer(phase: TripPhase): boolean {
  return phase === "carrying" || phase === "at_delivery" || phase === "waiting_customer" || phase === "undelivered";
}

/** «Calle 16 # 100-50 · Apto 402, Ciudad Jardín»: la dirección con el barrio, sin repetirlo si ya viene en ella. */
export function deliveryPlace(address: string | null, zone: string | null): string | null {
  const place = address?.trim();
  if (!place) return null;
  const area = zone?.trim();
  return area && !place.toLowerCase().includes(area.toLowerCase()) ? `${place}, ${area}` : place;
}

/** Hay que cobrarle al cliente al entregar: en efectivo o con datáfono. */
export function needsCollection(trip: { paymentMethod: string | null; valueToCollect: number | null }): boolean {
  if (trip.paymentMethod === "transferencia") return false;
  return trip.paymentMethod === "efectivo" || trip.paymentMethod === "datafono" || (trip.valueToCollect ?? 0) > 0;
}

const ACTION: Record<AppActionId, Omit<AppAction, "primary">> = {
  going: { id: "going", label: "Voy en camino", confirm: null },
  picked: { id: "picked", label: "Ya recogí", confirm: null },
  picked_datafono: { id: "picked_datafono", label: "Recogí y llevo el datáfono", confirm: null },
  picked_plata: { id: "picked_plata", label: "Recogí y quedé debiendo la comida", confirm: null },
  delivered: { id: "delivered", label: "Entregado", confirm: null },
  gate: { id: "gate", label: "Lo dejé en portería", confirm: "¿Lo dejaste en portería? Se le avisa al restaurante." },
  no_answer: { id: "no_answer", label: "El cliente no contesta", confirm: "¿El cliente no contesta? Se le avisa a la central." },
  returned: { id: "returned", label: "Ya devolví el pedido", confirm: null },
  decline: { id: "decline", label: "Cancelar pedido", confirm: "¿No vas a hacer este pedido? Se le pasa a otra moto." },
};

/** Cancelar con el pedido ya en la mano no lo suelta: lo resuelve la central. */
const DECLINE_PICKED: Omit<AppAction, "primary"> = {
  id: "decline",
  label: "Cancelar pedido",
  confirm: "Ya recogiste este pedido: no se puede pasar a otra moto. ¿Le avisamos a la central para que te contacte?",
};

function actions(primary: AppActionId, rest: AppActionId[]): AppAction[] {
  return [primary, ...rest].map((id) => ({ ...ACTION[id], primary: id === primary }));
}

/**
 * Lo que puede tocar en un pedido en esa fase: el paso que sigue y, debajo, lo
 * mínimo. Antes de recoger, solo «Ya recogí» (si lleva datáfono o queda
 * debiendo lo resuelve con la central): «en camino» lo marca el GPS cuando se
 * acerca al restaurante, no un botón. «Cancelar pedido» en todo el camino:
 * antes de recoger lo pasa a otra moto; después, avisa a la central.
 */
export function appActionsFor(phase: TripPhase, kind: "delivery" | "errand"): AppAction[] {
  // Un encargo termina con un solo toque.
  if (kind === "errand") return phase === "delivered" || phase === "cancelled" ? [] : actions("delivered", []);
  const decline = (picked: boolean): AppAction => ({ ...(picked ? DECLINE_PICKED : ACTION.decline), primary: false });
  if (isBeforePickup(phase)) return [...actions("picked", []), decline(false)];
  if (phase === "carrying" || phase === "at_delivery") return [...actions("delivered", ["gate", "no_answer"]), decline(true)];
  if (phase === "waiting_customer") return [...actions("delivered", ["gate"]), decline(true)];
  if (phase === "undelivered") return actions("returned", []);
  return [];
}

/**
 * Un pedido que todavía no le toca (viene más adelante en la ruta) solo se puede
 * cancelar, y solo antes de recoger: a veces lo miran y dicen «a ese no puedo».
 * No tiene más botones: lo demás espera a su turno. Cancelar no es un paso de la
 * ruta, por eso el servidor lo acepta fuera de turno.
 */
export function appActionsOutOfTurn(phase: TripPhase, kind: "delivery" | "errand"): AppAction[] {
  if (kind !== "delivery" || !isBeforePickup(phase)) return [];
  return appActionsFor(phase, kind).filter((a) => a.id === "decline");
}

/** El servidor revisa cada toque contra la fase de ahora: un toque tardío (otro
 *  celular, la central ya lo marcó) no hace nada. */
export function canDo(phase: TripPhase, kind: "delivery" | "errand", action: AppActionId): boolean {
  if (appActionsFor(phase, kind).some((a) => a.id === action)) return true;
  // Lo que la pantalla ya no muestra sigue valiendo: recoger declarando datáfono o deuda, y
  // «Voy en camino» de una app que quedó abierta con la versión anterior.
  if (kind === "delivery" && action === "going") return phase === "unread" || phase === "read";
  return kind === "delivery" && isBeforePickup(phase) && (action === "picked" || action === "picked_datafono" || action === "picked_plata");
}

// ---------------------------------------------------------------------------
// El orden de la ruta
// ---------------------------------------------------------------------------

/** Una parada de la ruta, como la deja `knownCourierRoute`: recoger, entregar, esperar, devolver o regresar al restaurante. */
export type TurnStop = { tipo: "R" | "C" | "W" | "V" | "B"; pedido: number };

/**
 * La app solo deja marcar la primera parada que le falta. El orden lo sugiere el
 * algoritmo, pero el domiciliario lo puede cambiar en «Ruta» (`domain/route-edit.ts`):
 * primero reordena y luego marca, así los tiempos siempre van con el orden que hace.
 * Pura: el portal la usa para pintar y el bot para negar el toque fuera de turno.
 */
export function tripInTurn(route: readonly TurnStop[], tripId: number): boolean {
  const first = route[0];
  return !!first && first.tipo !== "B" && first.pedido === tripId;
}

/** Es el turno de un regreso al restaurante: su parada es la primera. `groupIds`: todos los pendientes del grupo. */
export function debtInTurn(route: readonly TurnStop[], groupIds: readonly number[]): boolean {
  const first = route[0];
  return !!first && first.tipo === "B" && groupIds.includes(first.pedido);
}

/** Un pendiente que no está en la ruta (la plata que la central todavía no pidió pasar a pagar) solo se cierra con la ruta vacía: no lo saca de su camino. */
export function debtFree(route: readonly TurnStop[], groupIds: readonly number[]): boolean {
  return route.length === 0 || debtInTurn(route, groupIds);
}

/** Lo que se le dice cuando toca algo que no es lo que sigue. `next`: la línea de la parada que sí toca. */
export function outOfTurnMessage(next: string | null): string {
  return next
    ? `Todavía no te toca: ahora ${next.charAt(0).toLowerCase()}${next.slice(1)}. Si te conviene hacer otra antes, cambia el orden en «Ruta».`
    : "Todavía no te toca ese pedido: la central te avisa cuando sea su turno.";
}

/**
 * Lo único que le llega por WhatsApp a quien usa la app con «reemplaza a
 * WhatsApp»: una línea que lo manda a abrirla. El pedido, la ruta y los botones
 * están en la app. Sin la dirección del portal (`url` vacía) no lleva enlace.
 */
export function appPingText(trip: { code: string; kind: "delivery" | "errand" }, phase: TripPhase, url: string): string {
  const open = url ? `Ábrelo en la app: ${url}` : "Ábrelo en la app de Clapi.";
  if (trip.kind === "errand") return `🛍️ Tienes un encargo ${trip.code}. ${open}`;
  if (phase === "undelivered") return `📦 ${trip.code}: tienes que devolver el pedido. ${open}`;
  return `🛵 Pedido nuevo ${trip.code}. ${open}`;
}

/** La hora que ve el motorizado: «7:40 p. m.», en Colombia. */
export function clock(date: Date | string | null | undefined): string | null {
  if (!date) return null;
  return new Date(date).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Bogota" }).replace(/\s/g, " ");
}

/** «hace 5 s», «hace 3 min», «hace 2 h»: cuánto pasó desde la última señal del GPS. */
export function agoShort(from: Date | string | null | undefined, now = Date.now()): string | null {
  if (!from) return null;
  const seconds = Math.max(0, Math.round((now - new Date(from).getTime()) / 1000));
  if (seconds < 60) return `hace ${seconds} s`;
  if (seconds < 3600) return `hace ${Math.round(seconds / 60)} min`;
  return `hace ${Math.round(seconds / 3600)} h`;
}

/** Cuánto cabe en la nota de un pedido: unas pocas líneas, no un texto largo. */
export const COURIER_NOTE_MAX = 200;

/** La nota como se guarda: sin espacios ni líneas de sobra; vacía es quitarla. `undefined` si no es un texto o no cabe. */
export function cleanCourierNote(note: unknown): string | null | undefined {
  if (note === null) return null;
  if (typeof note !== "string") return undefined;
  const text = note.replace(/\r\n?/g, "\n").replace(/\n{2,}/g, "\n").trim();
  return text.length > COURIER_NOTE_MAX ? undefined : text || null;
}

/** «$ 86.000». */
export function pesos(n: number): string {
  return `$${new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(Math.round(n))}`;
}

/** El número con su indicativo, solo dígitos. Diez dígitos son de Colombia, salvo que traiga el «+» de otro país. */
function internationalDigits(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 7) return null;
  return digits.length === 10 && !phone!.trim().startsWith("+") ? `57${digits}` : digits;
}

/** El teléfono de WhatsApp (`573001234567`) como enlace de llamada. */
export function telHref(phone: string | null | undefined): string | null {
  const digits = internationalDigits(phone);
  return digits && `tel:+${digits}`;
}

/** El chat de WhatsApp con ese número: para escribirle o llamarlo por ahí (los de otro país). */
export function whatsappHref(phone: string | null | undefined): string | null {
  const digits = internationalDigits(phone);
  return digits && `https://wa.me/${digits}`;
}

/** Waze, o el mapa del celular si no hay punto. */
export function navigationLinks(point: { lat: number; lng: number } | null, address: string) {
  const q = encodeURIComponent(address);
  return {
    waze: point ? `https://waze.com/ul?ll=${point.lat},${point.lng}&navigate=yes` : `https://waze.com/ul?q=${q}&navigate=yes`,
    maps: point ? `https://www.google.com/maps/dir/?api=1&destination=${point.lat},${point.lng}` : `https://www.google.com/maps/dir/?api=1&destination=${q}`,
  };
}
