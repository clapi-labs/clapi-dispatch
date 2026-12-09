import { parseYmd } from "@/lib/week";

/** Más de un año de una vez no se pide: son muchas filas. */
const MAX_DAYS = 366;

/** El rango del reporte de costos (`?desde=&hasta=`, AAAA-MM-DD de Cali, los
 *  dos días incluidos), o qué está mal. */
export function costRange(params: URLSearchParams): { from: string; to: string } | { error: string } {
  const from = params.get("desde") ?? "";
  const to = params.get("hasta") ?? "";
  if (!parseYmd(from) || !parseYmd(to)) return { error: "«desde» y «hasta» son fechas AAAA-MM-DD" };
  if (from > to) return { error: "«desde» no puede ser después de «hasta»" };
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_DAYS) return { error: "El rango es de un año a lo sumo" };
  return { from, to };
}
