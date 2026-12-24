/**
 * Cómo se presenta el bot con los restaurantes (issue #121):
 *
 * - **El saludo del día.** La primera respuesta del día a un restaurante va
 *   encabezada por «Buenos días», «Buenas tardes» o «Buenas noches», en el
 *   mismo mensaje, sin signos de exclamación ni el nombre del restaurante. Solo
 *   la primera vez que un número le escribe al bot, «…, bienvenido a Express
 *   Cali». Las siguientes respuestas del día no lo llevan. El día es el de Cali.
 * - **Un saludo suelto** («hola», «buenas tardes») se responde con «Buenas
 *   noches, ¿en qué te puedo ayudar?», sin pasar por OpenAI, sin sumar intentos
 *   y sin pasar el chat a la central.
 * - **Los saludos de después** van según la hora, sin el nombre del
 *   restaurante, y alternan entre varias formas para no sonar a máquina
 *   (`salutation`, `helpText`).
 * - **Un «gracias» o un «ok 👍» suelto no se responde** (`isBareThanks`): cada
 *   mensaje cuesta, y responderlo no aporta nada.
 * - **«¿Quién eres?»** se responde con la presentación de Clapi Solutions.
 *   Solo si lo preguntan.
 *
 * Todo es puro (sin red ni base) para poder probarlo solo.
 */

const CALI = "America/Bogota";
/** Cali no cambia de hora en el año: siempre UTC−5. */
const CALI_OFFSET = "-05:00";

export const IDENTITY_TEXT =
  "Soy un asistente implementado por Clapi Solutions, una empresa líder en automatizaciones que ayuda a Express Cali a mejorar sus flujos y tiempos de trabajo, agilizando la toma de servicios y brindando la mejor atención posible.";
export const IDENTITY_QUESTION = "¿En qué te puedo colaborar hoy?";

/** Las formas de decir lo mismo: el bot alterna entre ellas (`pick`). */
// Sin signos de exclamación: se ven de máquina.
export const SALUTATIONS = {
  dia: ["Buenos días", "Buen día", "Hola, buenos días"],
  tarde: ["Buenas tardes", "Hola, buenas tardes"],
  noche: ["Buenas noches", "Hola, buenas noches"],
} as const;
export const HELP_ASKS = ["¿en qué te puedo ayudar?", "¿en qué te ayudo?", "¿en qué te puedo colaborar?"] as const;
export const STILL_ON_ORDER = ["aquí sigo con tu pedido", "sigo pendiente de tu pedido"] as const;
export const SURE = ["Claro que sí", "Con gusto"] as const;

/** La fecha (AAAA-MM-DD) y la hora (0–23) en Cali. */
function caliClock(now: Date): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: CALI, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

/** La medianoche de hoy en Cali: desde ahí cuenta «el mismo día». */
export function startOfCaliDay(now: Date): Date {
  return new Date(`${caliClock(now).date}T00:00:00${CALI_OFFSET}`);
}

/** Mañana hasta las 11:59, tarde hasta las 18:59, noche desde las 19:00. */
type DayPart = keyof typeof SALUTATIONS;

function dayPart(now: Date): DayPart {
  const { hour } = caliClock(now);
  return hour < 12 ? "dia" : hour < 19 ? "tarde" : "noche";
}

/** El primer saludo del día. `firstEver`: el número nunca había hablado con
 *  el bot (un restaurante nuevo): solo entonces, la bienvenida. */
export function dayGreeting(now: Date, { firstEver = false } = {}): string {
  const part = { dia: "Buenos días", tarde: "Buenas tardes", noche: "Buenas noches" }[dayPart(now)];
  return firstEver ? `${part}, bienvenido a Express Cali` : part;
}

/**
 * Una de las formas, alternando: cambia de un minuto al siguiente y de un
 * chat a otro (`seed`: el chat), así dos respuestas seguidas no suenan
 * idénticas. Determinista: con la misma hora y el mismo chat, la misma.
 */
function pick<T>(list: readonly T[], now: Date, seed: number): T {
  const turn = Math.floor(now.getTime() / 60_000) + seed;
  return list[((turn % list.length) + list.length) % list.length];
}

/** «Buenas noches», «Buen día»: según la hora de Cali, sin nombre. */
export function salutation(now: Date, seed: number): string {
  return pick(SALUTATIONS[dayPart(now)], now, seed);
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Una frase después del saludo: «Buenas noches, ¿en qué te ayudo?». Si ya
 *  lleva el saludo del día encima (`greeted`), sin repetirlo. */
function afterSalutation(now: Date, seed: number, text: string, greeted: boolean) {
  return greeted ? capitalize(text) : `${salutation(now, seed)}, ${text}`;
}

/** La respuesta a un saludo suelto. */
export function helpText(now: Date, seed: number, { greeted = false } = {}): string {
  return afterSalutation(now, seed, pick(HELP_ASKS, now, seed), greeted);
}

/** Un saludo suelto con un pedido a medio armar. */
export function stillOnOrderText(now: Date, seed: number, { greeted = false } = {}): string {
  return afterSalutation(now, seed, `${pick(STILL_ON_ORDER, now, seed)}.`, greeted);
}

/** «Claro que sí», «Con gusto», alternando. */
export function sure(now: Date, seed: number): string {
  return pick(SURE, now, seed);
}

/** «¿Cómo hago un pedido?», «¿cómo funciona?», «¿qué datos te mando?». */
const HOW_IT_WORKS = [
  /\bcomo (?:hago|hacemos|puedo hacer|se hace|debo hacer|realizo|hacer) (?:un |el |los )?(?:pedido|domicilio|domi|servicio)/,
  /\bcomo (?:pido|se pide|solicito|puedo pedir|pedir) (?:un |el )?(?:pedido|domicilio|domi|servicio|moto)?/,
  /\bcomo (?:funciona|es el proceso|trabajan)\b/,
  /\bque (?:datos|informacion|info) (?:necesitas|necesitan|te (?:envio|mando|paso)|les (?:envio|mando|paso)|se necesita|debo (?:enviar|mandar))/,
];

export function asksHowItWorks(text: string): boolean {
  const words = plain(text);
  return HOW_IT_WORKS.some((p) => p.test(words));
}

/** ¿Es la primera respuesta del día? Sí, si nadie de nuestro lado (bot o
 *  central) le ha escrito desde la medianoche de Cali. */
export function firstOfDay(lastOutgoingAt: Date | null, now: Date): boolean {
  return !lastOutgoingAt || lastOutgoingAt < startOfCaliDay(now);
}

/** Minúsculas, sin tildes, sin emojis ni signos: para comparar frases cortas. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Las palabras de un saludo. Un mensaje que solo tiene estas no pide nada.
const GREETING_WORDS = new Set([
  "hola", "holi", "holis", "ola", "buenas", "buenos", "buena", "buen", "dias", "dia", "tardes", "tarde", "noches", "noche",
  "saludos", "saludo", "que", "mas", "hey", "alo", "como", "esta", "estas", "va", "todo", "bien", "bendiciones",
  "feliz", "senor", "senora", "senores", "amigo", "amiga", "veci", "vecino", "vecina", "parce", "don", "dona", "y", "a", "pues", "muy",
]);
// Al menos una de estas: «todo bien» solo no es un saludo.
const GREETING_KEYS = /\b(hola|holi|holis|ola|buenas|buenos|buena|buen|saludos|hey|alo|que mas|bendiciones)\b/;

/** «Hola», «buenas tardes», «buenos días, ¿cómo va?»: un saludo sin nada más. */
export function isBareGreeting(text: string): boolean {
  // «holaaa», «buenaaas»: las letras alargadas cuentan como una.
  const words = plain(text).replace(/(\p{L})\1+/gu, "$1");
  if (!words || words.length > 60) return false;
  return GREETING_KEYS.test(words) && words.split(" ").every((w) => GREETING_WORDS.has(w));
}

// Un agradecimiento o un «listo» que no pide nada.
const THANKS_WORDS = new Set([
  "gracias", "muchas", "muchisimas", "mil", "muy", "amable", "amables", "ok", "okey", "okay", "oki", "vale", "listo", "lista",
  "dale", "perfecto", "perfecta", "genial", "super", "excelente", "entendido", "de", "acuerdo", "claro", "igual", "usted", "ustedes",
  "ti", "tu", "para", "quedo", "atento", "atenta", "pendiente", "dios", "le", "les", "pague", "te", "por", "todo", "bueno", "bien",
]);
// Sin «listo»: «listo» solo puede ser el restaurante avisando que la comida ya está.
const THANKS_KEYS = /\b(gracias|ok|okey|okay|oki|vale|dale|perfecto|genial|super|excelente|entendido|de acuerdo|bendiciones|dios le pague)\b/;
// Solo agradecer: con un pedido a medio armar, «dale» o «listo» pueden ser
// confirmar, y eso lo decide el modelo.
const PURE_THANKS_WORDS = new Set(["gracias", "muchas", "muchisimas", "mil", "muy", "amable", "amables", "bendiciones", "dios", "le", "les", "pague", "igual", "para", "ti", "usted", "ustedes"]);
const PURE_THANKS_KEYS = /\b(gracias|bendiciones|dios le pague)\b/;

// Un agradecimiento que se alarga hablando de lo de hoy: «Muchas gracias express
// 🥭🙏🏻🛵 todos los domis de hoy» (21/12 pasó a la central por confuso). Solo con
// «gracias» adelante y estas palabras: lo que lleve otra cosa («gracias, ya está
// listo», «gracias, pasan por el dinero») lo lee el modelo, que puede traer algo.
const WARM_THANKS_WORDS = new Set([
  "los", "las", "el", "la", "todo", "todos", "todas", "hoy", "domi", "domis", "domicilio", "domicilios", "domiciliario", "domiciliarios",
  "servicio", "ayuda", "atencion", "trabajo", "equipo", "express", "expres", "clapi", "colaboracion", "dia", "noche", "tarde",
  "buen", "buena", "buenos", "buenas", "dias", "tardes", "noches", "bendecido", "bendecida", "bendiciones", "por", "de", "del", "al", "a",
]);

/**
 * «Gracias», «muchas gracias», «ok 👍», «listo, buenas noches», o solo un
 * 👍 o 🙏: no pide nada. `strict` (hay un pedido a medio armar): solo
 * agradecer, sin «ok», «listo» ni «dale», que pueden ser confirmar.
 */
export function isBareThanks(text: string, { strict = false } = {}): boolean {
  if (!text.trim()) return false;
  const words = plain(text).replace(/(\p{L})\1+/gu, "$1");
  // Solo emojis o signos («👍», «🙏🙏»).
  if (!words) return !strict && /\p{Extended_Pictographic}/u.test(text);
  if (words.length > 60) return false;
  const allowed = strict ? PURE_THANKS_WORDS : THANKS_WORDS;
  const keys = strict ? PURE_THANKS_KEYS : THANKS_KEYS;
  const list = words.split(" ");
  if (keys.test(words) && list.every((w) => allowed.has(w) || GREETING_WORDS.has(w))) return true;
  // Empieza dando las gracias y sigue con palabras de cortesía, sin cifras ni pedido.
  return /^(muchas |muchisimas |mil )?gracias\b/.test(words) && list.every((w) => allowed.has(w) || GREETING_WORDS.has(w) || WARM_THANKS_WORDS.has(w));
}

// Aceptar lo que se le mostró, con palabras: «Si», «Okk», «Perfecto», «Todo
// está bien», «Ya puede pasar el domi» (12/12: no tocaban el botón y el pedido
// no salía). Se comparan sin letras repetidas, como el mensaje: «correcto» queda «corecto».
const squeeze = (w: string) => w.replace(/(\p{L})\1+/gu, "$1");
const YES_WORDS = new Set(
  [
    "si", "ok", "okey", "okay", "oki", "dale", "listo", "lista", "perfecto", "perfecta", "correcto", "correcta", "confirmo", "confirmado",
    "confirmada", "claro", "vale", "de", "una", "acuerdo", "todo", "esta", "bien", "asi", "es", "ya", "puede", "pueden", "pasar", "enviar",
    "mandar", "envialo", "mandalo", "envien", "manden", "el", "la", "domi", "moto", "domiciliario", "por", "favor", "porfa", "porfavor",
    "gracias", "senor", "senora", "y", "pues", "bueno", "super", "exacto", "eso",
  ].map(squeeze),
);
const YES_KEYS = /\b(si|ok|okey|okay|oki|dale|listo|lista|perfect[oa]|corect[oa]|confirm(o|ad[oa])|claro|vale|de una|de acuerdo|esta bien|asi es|exacto|pueden? pasar|envialo|mandalo|envien|manden)\b/;

/** «Sí», «okk», «perfecto, correcto», «ya puede pasar el domi»: acepta, sin
 *  datos nuevos. Solo cuenta con el resumen del pedido ya mostrado. */
export function isPlainYes(text: string): boolean {
  const words = squeeze(plain(text));
  if (!words || words.length > 60) return false;
  return YES_KEYS.test(words) && words.split(" ").every((w) => YES_WORDS.has(w));
}

// Las formas de preguntar con quién se habla.
const WHO_PATTERNS = [
  /\bquien (eres|es usted|sos|habla|me (habla|escribe|responde|contesta)|esta (hablando|escribiendo|respondiendo))\b/,
  /\bcon quien (hablo|estoy hablando|me comunico|tengo el gusto|tengo el placer)\b/,
  /\b(eres|usted es|sos) (un |una )?(bot|robot|maquina|asistente|ia|inteligencia artificial|persona real|humano|humana|persona)\b/,
  // «es un bot?» solo al empezar: «el cliente es una persona mayor» no pregunta nada.
  /^(es|esto es) (un |una )?(bot|robot|maquina|asistente|ia)\b/,
  /\b(hablo|hablando|escribiendo) con (un |una )?(bot|robot|maquina|asistente|ia|persona real|humano|humana)\b/,
  /\bque (es esto|eres|es este numero|numero es este)\b/,
];

/** ¿Pregunta quién es, con quién habla o si es un bot? */
export function asksWhoIAm(text: string): boolean {
  const words = plain(text);
  return WHO_PATTERNS.some((p) => p.test(words));
}

/**
 * Lo que queda del mensaje sin la pregunta de quién es y sin el saludo: si no
 * queda nada, el mensaje solo preguntaba eso y no hay pedido que seguir.
 */
export function onlyAsksWhoIAm(text: string): boolean {
  let rest = plain(text);
  for (const p of WHO_PATTERNS) rest = rest.replace(new RegExp(p.source, "g"), " ");
  rest = rest.replace(/\s+/g, " ").trim();
  return !rest || isBareGreeting(rest) || rest.split(" ").every((w) => GREETING_WORDS.has(w) || ["perdon", "disculpa", "oye", "oiga", "pregunta", "una", "duda"].includes(w));
}

/** El saludo va encima de la respuesta, separado por una línea. */
export function withGreeting(greeting: string | null, text: string): string {
  return greeting ? `${greeting}\n\n${text}` : text;
}
