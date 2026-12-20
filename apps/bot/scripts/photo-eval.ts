/**
 * Evaluación de la lectura de fotos de pedidos contra OpenAI de verdad: la
 * misma llamada del bot (prompt, modelo y foto ampliada si es chica) sobre
 * capturas reales con lo que dicen anotado a mano. Mide cada campo dos veces:
 * lo que leyó el modelo y lo que quedó después de nuestras correcciones
 * (puerta, nombre, teléfono). Así se sabe si un error es de la lectura o del
 * código que viene después.
 *
 * Las fotos tienen datos reales de clientes y no van en el repo: viven en una
 * carpeta aparte (LECTURA_FOTOS_DIR, por defecto ~/clapi-lectura-fotos) con un
 * casos.json:
 *
 *   [{ "id": "delicias-001", "archivo": "delicias/0001.webp", "texto": "Listo",
 *      "esperado": { "via": "kr 80a 40 15", "puerta": ["torre 3", "apto 112"],
 *                    "lugar": "los pinos", "telefono": "3001234567",
 *                    "nombre": "Ana", "valor": 19500 } }]
 *
 * `via` es la dirección reducida a tipo de vía y números (Calle → cl,
 * Carrera/Cra/Kr → kr, Avenida → av, Diagonal → dg, Transversal → tv); null si
 * la foto no trae calle (o no es un pedido). `telefono` null: no debe leer
 * ninguno (una foto de la comida, de una fachada). `puerta` son los pedazos que deben quedar en la puerta
 * y `lugar` el conjunto o barrio que debe aparecer en algún lado. Un campo que
 * no se anota no se mide.
 *
 *   npm run bot:eval:fotos                     # todas, una vuelta
 *   npm run bot:eval:fotos -- 3                # tres vueltas
 *   npm run bot:eval:fotos -- 1 delicias       # solo los casos cuyo id empieza así
 *   OPENAI_VISION_MODEL=gpt-4o-mini npm run bot:eval:fotos   # con otro modelo
 *
 * No va en CI: gasta la llave y el modelo no siempre responde igual. Se
 * detiene solo antes de pasar LECTURA_TOPE_USD (por defecto 1 dólar), con lo
 * que cuesta una foto en cada modelo (las instrucciones del pedido y la foto
 * de un ticket). Correr un modelo a la vez: en paralelo la cuenta se queda
 * sin cupo y las lecturas fallan.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";

import { emptyDraft } from "@dispatch/shared";

import { imageForModel } from "../src/services/media/compress";
import { interpretMessage } from "../src/services/openai/extract";

type Expected = {
  via?: string | null;
  puerta?: string[];
  lugar?: string;
  telefono?: string | null;
  nombre?: string;
  valor?: number | null;
};
type Case = { id: string; archivo: string; texto?: string; esperado: Expected };
type Reading = { direccion: string; puerta: string; telefono: string | null; nombre: string | null; valor: number | null };

/** Dólares por foto, aproximados por lo alto: unos 6.000 tokens de instrucciones
 *  más la foto (en gpt-4o-mini una foto cuenta como ~37.000 tokens). */
const USD_PER_PHOTO: Record<string, number> = { "gpt-4o-mini": 0.008, "gpt-4.1-mini": 0.004, "gpt-4.1": 0.018, "gpt-4o": 0.022 };
const BUDGET_USD = Number(process.env.LECTURA_TOPE_USD) || 1;

const DIR = process.env.LECTURA_FOTOS_DIR ?? join(homedir(), "clapi-lectura-fotos");
const MIME: Record<string, string> = { ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

const plain = (t: string) =>
  t
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9ñ]+/g, " ")
    .trim();

const VIA: [RegExp, string][] = [
  [/^(calle|cll|cl|clle)$/, "cl"],
  [/^(carrera|cra|crr|cr|kra|kr|k|crs|carerra)$/, "kr"],
  [/^(avenida|av|avda)$/, "av"],
  [/^(diagonal|dg|diag)$/, "dg"],
  [/^(transversal|tv|transv|trans|tr)$/, "tv"],
];

/** «Cra. 83a N° 46-85» → «kr 83a 46 85»: el tipo de vía y los tres números. */
export function viaKey(address: string): string | null {
  const words = plain(address.replace(/(\d)\s*([a-z])\b/gi, "$1$2")).split(" ");
  for (let i = 0; i < words.length; i++) {
    const via = VIA.find(([re]) => re.test(words[i]))?.[1];
    if (!via) continue;
    const nums = words.slice(i + 1).filter((w) => !/^(n|no|bis|sur|norte|oeste|este)$/.test(w));
    const parts: string[] = [];
    for (const w of nums) {
      if (/^\d+[a-z]?$/.test(w)) parts.push(w);
      else if (/^[a-z]\d?$/.test(w) && parts.length) parts[parts.length - 1] += w;
      else break;
      if (parts.length === 3) break;
    }
    if (parts.length >= 2) return [via, ...parts].join(" ");
  }
  return null;
}

/** «Torre G», «apto 203» → piezas comparables: «torre g», «apto 203». */
const DOOR_WORDS: [RegExp, string][] = [
  [/^(apartamento|apto|apt|ap)$/, "apto"],
  [/^(torre|t)$/, "torre"],
  [/^(bloque|bl)$/, "bloque"],
  [/^(casa|cs)$/, "casa"],
  [/^(interior|int)$/, "interior"],
];
function doorPieces(text: string): string {
  return plain(text)
    .split(" ")
    .map((w) => DOOR_WORDS.find(([re]) => re.test(w))?.[1] ?? w)
    .join(" ");
}

function score(reading: Reading, want: Expected): string[] {
  const misses: string[] = [];
  const all = `${reading.direccion} ${reading.puerta}`;
  if (want.via !== undefined) {
    const got = viaKey(reading.direccion) ?? viaKey(all);
    if ((got ?? null) !== (want.via ?? null)) misses.push(`vía: «${got ?? "—"}» en vez de «${want.via ?? "—"}»`);
  }
  for (const piece of want.puerta ?? []) {
    if (!` ${doorPieces(reading.puerta)} `.includes(` ${doorPieces(piece)} `)) misses.push(`puerta sin «${piece}» («${reading.puerta}»)`);
  }
  if (want.lugar && !plain(all).includes(plain(want.lugar))) misses.push(`sin «${want.lugar}»`);
  if (want.telefono !== undefined && (reading.telefono ?? null) !== want.telefono) misses.push(`teléfono ${reading.telefono ?? "—"} en vez de ${want.telefono ?? "—"}`);
  if (want.nombre !== undefined && plain(reading.nombre ?? "") !== plain(want.nombre)) misses.push(`nombre «${reading.nombre ?? "—"}» en vez de «${want.nombre}»`);
  if (want.valor !== undefined && (reading.valor ?? null) !== want.valor) misses.push(`valor ${reading.valor ?? "—"} en vez de ${want.valor ?? "—"}`);
  return misses;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const digits = (v: unknown) => {
  const d = typeof v === "string" || typeof v === "number" ? String(v).replace(/\D/g, "") : "";
  return d.length === 12 && d.startsWith("57") ? d.slice(2) : d || null;
};

async function main() {
  const rounds = Math.max(1, Number(process.argv[2]) || 1);
  const only = process.argv[3];
  const cases = (JSON.parse(await readFile(join(DIR, "casos.json"), "utf8")) as Case[]).filter((c) => !only || c.id.startsWith(only));
  const tally = { model: 0, final: 0, runs: 0, broken: 0, failed: 0 };
  const fields = new Map<string, { model: number; final: number }>();

  const model = process.env.OPENAI_VISION_MODEL ?? "gpt-4.1-mini";
  const perPhoto = USD_PER_PHOTO[model];
  if (!perPhoto) throw new Error(`No sé cuánto cuesta una foto en ${model}: agrégalo a USD_PER_PHOTO`);
  let spent = 0;
  console.log(`${model}: ${cases.length * rounds} fotos, ~$${(cases.length * rounds * perPhoto).toFixed(2)} (tope $${BUDGET_USD})`);

  for (let round = 1; round <= rounds; round++) {
    for (const c of cases) {
      if (spent + perPhoto > BUDGET_USD) {
        console.log(`\nSe llegó al tope de $${BUDGET_USD}: se detiene.`);
        process.exitCode = 1;
        break;
      }
      spent += perPhoto;
      const bytes = await readFile(join(DIR, c.archivo));
      const file = await imageForModel({ mimeType: MIME[extname(c.archivo).toLowerCase()] ?? "image/jpeg", bytes });
      let raw: Record<string, unknown> = {};
      const out = await interpretMessage(c.texto ?? "", emptyDraft(), [{ mimeType: file.mimeType, base64: file.bytes.toString("base64") }], {
        onRaw: (r) => (raw = (r ?? {}) as Record<string, unknown>),
      });
      if (out.failed) {
        tally.failed++;
        console.log(`✗ ${c.id}: OpenAI falló`);
        continue;
      }
      tally.runs++;
      const rawFirst = ((Array.isArray(raw.entregas) ? raw.entregas[0] : null) ?? {}) as Record<string, unknown>;
      const final = out.fields.entregas[0];
      const model: Reading = {
        direccion: str(rawFirst.direccionEntrega),
        puerta: str(rawFirst.detalleDireccion),
        telefono: digits(rawFirst.telefonoCliente),
        nombre: str(rawFirst.nombreCliente) || null,
        valor: typeof rawFirst.valorACobrar === "number" ? rawFirst.valorACobrar : null,
      };
      const ours: Reading = {
        direccion: final?.direccionEntrega ?? "",
        puerta: final?.detalleDireccion ?? "",
        telefono: final?.telefonoCliente ?? null,
        nombre: final?.nombreCliente ?? null,
        valor: final?.valorACobrar ?? null,
      };
      const byModel = score(model, c.esperado);
      const byUs = score(ours, c.esperado);
      for (const m of byModel) bump(fields, m.split(/[ :]/)[0], "model");
      for (const m of byUs) bump(fields, m.split(/[ :]/)[0], "final");
      if (!byModel.length) tally.model++;
      if (!byUs.length) tally.final++;
      // Lo leyó bien y nuestro código lo dañó: eso es lo más urgente.
      const broken = !byModel.length && byUs.length;
      if (broken) tally.broken++;
      if (!byUs.length && !byModel.length) {
        console.log(`✓ ${c.id}`);
        continue;
      }
      console.log(`${broken ? "⚠" : "✗"} ${c.id}${rounds > 1 ? ` (vuelta ${round})` : ""}`);
      console.log(`    modelo: ${model.direccion} · ${model.puerta || "—"}${byModel.length ? `\n      ${byModel.join("\n      ")}` : "  (bien)"}`);
      console.log(`    final:  ${ours.direccion} · ${ours.puerta || "—"}${byUs.length ? `\n      ${byUs.join("\n      ")}` : "  (bien)"}`);
    }
  }

  const pct = (n: number) => `${Math.round((100 * n) / Math.max(1, tally.runs))}%`;
  console.log(`\nGasto aproximado: $${spent.toFixed(2)}`);
  console.log(`${tally.runs} lecturas · modelo bien ${tally.model} (${pct(tally.model)}) · final bien ${tally.final} (${pct(tally.final)}) · dañadas por el código ${tally.broken}${tally.failed ? ` · ${tally.failed} sin respuesta de OpenAI` : ""}`);
  for (const [field, n] of [...fields].sort()) console.log(`  ${field.padEnd(10)} modelo ${n.model} · final ${n.final}`);
  if (tally.final < tally.runs || tally.failed) process.exitCode = 1;
}

function bump(map: Map<string, { model: number; final: number }>, field: string, which: "model" | "final") {
  const n = map.get(field) ?? { model: 0, final: 0 };
  n[which]++;
  map.set(field, n);
}

void main();
