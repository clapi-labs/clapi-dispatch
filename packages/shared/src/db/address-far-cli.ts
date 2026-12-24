import { flagContradictedAddresses } from "./addresses";

/**
 * Pone en «Direcciones» las direcciones cuyas paradas de entrega ya
 * contradecían su punto (a más de 1 km y fuera del restaurante) antes de que
 * existiera el motivo «lejos». No cambia ningún punto: solo las deja en la
 * lista de la central. Sin `--aplicar` muestra cuáles serían.
 *
 *   npm run direcciones:lejanas              # solo mira
 *   npm run direcciones:lejanas -- --aplicar # las pone en revisión
 *
 * Se puede correr más de una vez: lo que ya está en revisión no se repite.
 */
async function main() {
  const apply = process.argv.includes("--aplicar");
  const flagged = await flagContradictedAddresses({ apply });
  for (const f of flagged) console.log(`${String(f.id).padStart(5)}  ${String(f.stops).padStart(2)} parada(s)  hasta ${String(f.meters).padStart(5)} m  ${f.text}`);
  console.log(`${flagged.length} dirección(es)${apply ? " puestas en revisión." : ". Con --aplicar se ponen en «Direcciones»."}`);
  process.exit(0);
}

void main();
