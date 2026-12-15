/**
 * El formato de texto de WhatsApp, para pintar los mensajes del chat como se
 * verían en el celular: `*negrita*`, `_cursiva_`, `~tachado~`, `` `código` ``,
 * ```` ```bloque``` ````, listas con `- ` o `* `, citas con `> ` y enlaces.
 *
 * Aquí solo se interpreta el texto y se devuelve un árbol; `WhatsappText.tsx`
 * lo pinta. Las reglas siguen las de WhatsApp: la marca de apertura va al
 * comienzo o tras un espacio o signo, y pegada al texto (`* así*` no es
 * negrita); la de cierre va pegada al texto y antes de un espacio o signo
 * (`snake_case_name` no es cursiva); nada se extiende de una línea a otra.
 */

export type WaNode =
  | { type: "text"; text: string }
  | { type: "bold" | "italic" | "strike"; children: WaNode[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; text: string };

export type WaLine =
  | { kind: "line"; children: WaNode[] }
  /** Lista: la viñeta o el número ya viene en `marker`. */
  | { kind: "item"; marker: string; children: WaNode[] }
  | { kind: "quote"; children: WaNode[] }
  | { kind: "block"; text: string };

const MARKS: Record<string, "bold" | "italic" | "strike"> = { "*": "bold", _: "italic", "~": "strike" };
const WORD = /[\p{L}\p{N}]/u;
const URL_AT = /(?:https?:\/\/|www\.)[^\s<>]+/iy;
/** Lo que, al final de un enlace, es del texto y no de la dirección. */
const URL_TAIL = /[.,;:!?)\]}'"*_~]+$/;

function isSpace(ch: string | undefined) {
  return ch === undefined || /\s/.test(ch);
}

/** Dónde acaba el enlace que empieza en `i` (o -1 si ahí no hay uno). */
function urlEnd(text: string, i: number): number {
  URL_AT.lastIndex = i;
  const m = URL_AT.exec(text);
  if (!m) return -1;
  let url = m[0];
  // Un `)` final es de la dirección solo si dentro hay un `(` que lo abre.
  for (;;) {
    const tail = URL_TAIL.exec(url)?.[0];
    if (!tail) break;
    if (tail[0] === ")" && url.split("(").length >= url.split(")").length) break;
    url = url.slice(0, url.length - 1);
  }
  return /^(?:https?:\/\/|www\.)./i.test(url) ? i + url.length : -1;
}

/** El cierre de la marca `ch` abierta en `open`, o -1 si no tiene. */
function findClose(text: string, open: number, ch: string): number {
  for (let j = open + 2; j < text.length; j++) {
    const c = text[j];
    if (c === "\n") return -1;
    if (c !== ch) continue;
    if (isSpace(text[j - 1])) continue;
    if (WORD.test(text[j + 1] ?? "") && ch === "_") continue;
    if (text[j + 1] === ch) continue;
    return j;
  }
  return -1;
}

export function parseInline(text: string, links = true): WaNode[] {
  const out: WaNode[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ type: "text", text: buffer });
    buffer = "";
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const prev = text[i - 1];

    if (links && (ch === "h" || ch === "H" || ch === "w" || ch === "W") && (prev === undefined || !WORD.test(prev))) {
      const end = urlEnd(text, i);
      if (end > i) {
        flush();
        const shown = text.slice(i, end);
        out.push({ type: "link", href: /^www\./i.test(shown) ? `https://${shown}` : shown, text: shown });
        i = end;
        continue;
      }
    }

    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      const inner = close > i + 1 ? text.slice(i + 1, close) : "";
      if (inner && !inner.includes("\n")) {
        flush();
        out.push({ type: "code", text: inner });
        i = close + 1;
        continue;
      }
    }

    const kind = MARKS[ch];
    if (kind && (prev === undefined || !WORD.test(prev)) && !isSpace(text[i + 1]) && text[i + 1] !== ch) {
      const close = findClose(text, i, ch);
      if (close > i + 1) {
        flush();
        out.push({ type: kind, children: parseInline(text.slice(i + 1, close), links) });
        i = close + 1;
        continue;
      }
    }

    buffer += ch;
    i++;
  }
  flush();
  return out;
}

/** El mensaje entero, línea por línea. */
export function parseWhatsapp(text: string, links = true): WaLine[] {
  const lines: WaLine[] = [];
  const rows = text.replace(/\r\n?/g, "\n").split("\n");

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];

    if (row.trimStart().startsWith("```")) {
      // Bloque de código: hasta la línea que lo cierra, o hasta el final.
      const body = [row.trimStart().slice(3)];
      let end = -1;
      if (body[0].includes("```")) {
        end = r;
      } else {
        for (let k = r + 1; k < rows.length; k++) {
          if (rows[k].includes("```")) {
            end = k;
            break;
          }
        }
      }
      if (end >= r) {
        const raw = rows.slice(r, end + 1).join("\n");
        const open = raw.indexOf("```");
        const close = raw.indexOf("```", open + 3);
        const inner = raw.slice(open + 3, close).replace(/^\n|\n$/g, "");
        if (inner.trim()) {
          lines.push({ kind: "block", text: inner });
          r = end;
          continue;
        }
      }
    }

    const quote = /^>\s(.*)$/.exec(row);
    if (quote) {
      lines.push({ kind: "quote", children: parseInline(quote[1], links) });
      continue;
    }
    const item = /^([-*]|\d+\.)\s+(\S.*)$/.exec(row);
    if (item) {
      lines.push({ kind: "item", marker: /^\d/.test(item[1]) ? item[1] : "•", children: parseInline(item[2], links) });
      continue;
    }
    lines.push({ kind: "line", children: parseInline(row, links) });
  }
  return lines;
}
