/**
 * Evaluación de «señalar un pedido de arriba» contra OpenAI de verdad: cuando el
 * restaurante cita el mensaje de un pedido que cotizó antes y escribe «este
 * confirmado en 10», el bot le da al modelo ese mensaje junto con lo que dice
 * ahora (`order.ts`, `resume`). Aquí se comprueba que el modelo saque de ahí el
 * pedido completo y el tiempo correcto, sin tomarlo por una cancelación, una
 * consulta o un mensaje confuso. No va en CI porque gasta la llave y el modelo
 * puede cambiar de respuesta. Correrlo al cambiar el prompt o el modelo:
 *
 *   npm run bot:eval:citas            # una vuelta
 *   npm run bot:eval:citas -- 3       # tres vueltas
 *
 * Termina con error si algún caso falla en alguna vuelta. Los restaurantes,
 * clientes, teléfonos y direcciones son inventados; las frases son las que usan
 * los restaurantes de verdad al señalar un pedido.
 */
import { emptyDraft } from "@dispatch/shared";

import { interpretMessage } from "../src/services/openai/extract";

type Case = {
  id: string;
  /** El mensaje del pedido que el restaurante señala. */
  cited: string;
  /** Lo que escribe al señalarlo. */
  says: string;
  /** Las cifras de la dirección que debe salir («99-45-200»). */
  address: string;
  /** El tiempo: minutos, 0 si ya está listo, null si no lo dice. */
  ready: number | null;
  /** El teléfono del cliente, si el mensaje señalado lo trae. */
  phone?: string;
};

const FULL = "Camila Rojas / 3001112233 / Carrera 99A #45-200 torre 1 apto 805 / Torta negra";
const NO_PHONE = "Carrera 99A #45-200 torre 1 apto 805, Camila Rojas";
const TEMPLATE = "Para confirmar tu pedido🛵💨 me compartes por favor🙏🏻✅\nNombre: Camila Rojas\n# de celular: 3001112233\nDirección: Carrera 99A #45-200\nTorre/apto/casa: torre 1 apto 805";

const CASES: Case[] = [
  { id: "C1 solo este + tiempo", cited: FULL, says: "Por ahora solo este, en 10 minutos", address: "99-45-200", ready: 10, phone: "3001112233" },
  { id: "C2 confirmado + recoger", cited: FULL, says: "Confirmado ✅ pueden recoger en 15", address: "99-45-200", ready: 15, phone: "3001112233" },
  { id: "C3 este ya está listo", cited: FULL, says: "este ya está listo", address: "99-45-200", ready: 0, phone: "3001112233" },
  { id: "C4 listo", cited: FULL, says: "Listo", address: "99-45-200", ready: 0, phone: "3001112233" },
  { id: "C5 solo minutos", cited: FULL, says: "10 min", address: "99-45-200", ready: 10, phone: "3001112233" },
  { id: "C6 este confirmado en 20", cited: FULL, says: "este confirmado en 20 pueden pasar", address: "99-45-200", ready: 20, phone: "3001112233" },
  { id: "C7 ya está", cited: FULL, says: "ya esta", address: "99-45-200", ready: 0, phone: "3001112233" },
  { id: "C8 sin teléfono, lo da ahora", cited: NO_PHONE, says: "en 10, el cel es 3004445566", address: "99-45-200", ready: 10, phone: "3004445566" },
  { id: "C9 sale en + nota", cited: FULL, says: "Sale en 15 minutos y es pizza familiar", address: "99-45-200", ready: 15, phone: "3001112233" },
  { id: "C10 plantilla del cliente", cited: TEMPLATE, says: "Confirmo para recoger en 20min ✅", address: "99-45-200", ready: 20, phone: "3001112233" },
  { id: "C11 solo señala, sin tiempo", cited: FULL, says: "Solo este", address: "99-45-200", ready: null, phone: "3001112233" },
  { id: "C12 sin teléfono ni tiempo", cited: NO_PHONE, says: "este", address: "99-45-200", ready: null },
  { id: "C13 por favor pueden pasar", cited: FULL, says: "Pueden pasar por este en 5 minutos porfa", address: "99-45-200", ready: 5, phone: "3001112233" },
];

const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").replace(/^57(?=\d{10}$)/, "");
const addressDigits = (s: string | null | undefined) => (s?.split(/[,·]/)[0].match(/\d+/g) ?? []).join("-");

async function run(round: number) {
  const failures: string[] = [];
  for (const c of CASES) {
    const out = await interpretMessage(`${c.cited}\n${c.says}`.trim(), emptyDraft());
    const first = out.fields.entregas[0];
    const problems: string[] = [];
    if (out.failed) problems.push("el modelo falló");
    if (out.fields.entregas.length !== 1) problems.push(`salieron ${out.fields.entregas.length} entregas`);
    if (!first || !addressDigits(first.direccionEntrega).includes(c.address)) problems.push(`dirección «${first?.direccionEntrega ?? "ninguna"}»`);
    if ((first?.listoEnMinutos ?? null) !== c.ready) problems.push(`tiempo ${first?.listoEnMinutos ?? "ninguno"} (esperado ${c.ready ?? "ninguno"})`);
    if (c.phone && digits(first?.telefonoCliente) !== c.phone) problems.push(`teléfono ${first?.telefonoCliente ?? "ninguno"}`);
    if (out.cancel) problems.push("lo tomó por cancelar");
    if (out.confused) problems.push("lo marcó confuso");
    if (out.errand) problems.push("lo tomó por un encargo");
    console.log(`${problems.length ? "✗" : "✓"} [${round}] ${c.id}${problems.length ? ` → ${problems.join("; ")}` : ""}`);
    if (problems.length) failures.push(`${c.id}: ${problems.join("; ")}`);
  }
  return failures;
}

async function main() {
  const rounds = Math.max(1, Number(process.argv[2]) || 1);
  const failures: string[] = [];
  for (let i = 1; i <= rounds; i++) failures.push(...(await run(i)));
  console.log(failures.length ? `\n${failures.length} fallos` : "\nTodos los casos bien");
  if (failures.length) process.exit(1);
}

void main();
