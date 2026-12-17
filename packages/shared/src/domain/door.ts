/**
 * La puerta (torre, apartamento, portería) que el restaurante dice en una
 * respuesta o en el mismo mensaje del pedido, escrita como sea: «503d»,
 * «503-D», «D 503», «torre d 503», «106 torre 1», «la persona está en
 * portería». Siempre queda como «Torre D Apto 503»: la letra es la torre y el
 * número el apartamento (16/12: «503d» no se entendía y el bot volvía a pedirlo).
 */

const LINE_EDGES = /^[\s:;,.\-–]+|[\s.]+$/g;

/** «Portería» dicha en cualquier frase corta («La persona está en portería»,
 *  «espera abajo en la porteria»): es el lugar de entrega, no un nombre. */
const PORTERIA = /(?<![\p{L}\p{N}])porter[ií]a(?:\s+(\d{1,2}))?(?![\p{L}\p{N}])/iu;

/** «503d», «503 D», «503-D», «602 - b». */
const NUMBER_LETTER = /^(\d{3,4})\s*[-–]?\s*([a-h])$/i;
/** «D503», «D 503», «D-503», «T D 503». */
const LETTER_NUMBER = /^(?:(?:torre|bloque|bl|t|int|interior)\s*)?([a-h])\s*[-–]?\s*(\d{3,4})$/i;
/** «torre d 503», «torre D apto 503», «bloque c, apartamento 301». */
const TOWER_WORD_APTO = /^(?:torre|bloque|bl|interior|int)\s*\.?\s*([a-h])\s*[,.\-–]?\s*(?:(?:apto|apartamento|apt|ap)\s*\.?\s*#?\s*)?(\d{2,4})$/i;
/** «106 torre 1», «301 bloque c», «302 interior 5»: el apto antes de la torre. */
const APTO_THEN_TOWER = /^(\d{2,4}[a-z]?)\s*[,.\-–]?\s*(?:torre|bloque|bl|interior|int)\s*\.?\s*#?\s*([a-z0-9]{1,3})$/i;

const upper = (s: string) => s.toUpperCase();

/** La puerta que dice una línea, o `null`. */
function doorFromLine(raw: string): string | null {
  const line = raw.replace(LINE_EDGES, "").replace(/\s+/g, " ");
  if (!line || line.length > 60) return null;
  let m = APTO_THEN_TOWER.exec(line);
  if (m) return `Torre ${upper(m[2])} Apto ${upper(m[1])}`;
  m = TOWER_WORD_APTO.exec(line);
  if (m) return `Torre ${upper(m[1])} Apto ${m[2]}`;
  m = NUMBER_LETTER.exec(line);
  if (m) return `Torre ${upper(m[2])} Apto ${m[1]}`;
  m = LETTER_NUMBER.exec(line);
  if (m) return `Torre ${upper(m[1])} Apto ${m[2]}`;
  return null;
}

/**
 * La puerta que trae lo que escribió el restaurante, línea por línea (los
 * mensajes seguidos de un turno van uno por línea). `null` si ninguna línea es
 * una puerta. Una línea con otras cosas («Pendiente por el») no cuenta.
 */
export function doorFromReply(text: string | null | undefined): string | null {
  const lines = (text ?? "").split(/\n+/);
  for (const line of lines) {
    const door = doorFromLine(line);
    if (door) return door;
  }
  for (const line of lines) {
    const p = PORTERIA.exec(line);
    // Una frase corta sobre la portería; no una dirección larga que la nombra de paso.
    if (p && line.trim().length <= 80 && !/\d{4,}/.test(line)) return p[1] ? `Portería ${p[1]}` : "Portería";
  }
  return null;
}

/** El detalle de la entrega tiene la torre pero no el apto, y el texto lo dice
 *  completo («106 torre 1» → «Torre 1 Apto 106»): devuelve el completo. */
export function fullerDoor(current: string | null | undefined, text: string | null | undefined): string | null {
  if (!current?.trim()) return null;
  const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const line of (text ?? "").split(/\n+/)) {
    const door = doorFromLine(line);
    if (door && squash(door) !== squash(current) && squash(door).includes(squash(current).replace(/^torre/, "torre"))) return door;
    // «Torre 1» ya dicha y «106 torre 1» en el texto: el orden cambia, no las partes.
    const m = APTO_THEN_TOWER.exec(line.replace(LINE_EDGES, "").replace(/\s+/g, " "));
    if (m && squash(current) === squash(`torre ${m[2]}`)) return `Torre ${upper(m[2])} Apto ${upper(m[1])}`;
  }
  return null;
}
