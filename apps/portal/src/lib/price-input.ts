/**
 * Un precio escrito a mano: «0,0125» y «0.0125» son lo mismo. Lo que puede ser
 * de miles («4.000», «1.234,5») no se adivina y devuelve `null`: un precio mal
 * leído queda en el historial y no se puede corregir.
 */
export function parsePrice(text: string): number | null {
  const clean = text.trim();
  if (!/^\d+([.,]\d+)?$/.test(clean)) return null;
  if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(clean)) return null;
  return Number(clean.replace(",", "."));
}
