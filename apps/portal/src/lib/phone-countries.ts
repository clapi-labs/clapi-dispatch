/**
 * Los países cuyos números se pueden registrar en Flota y Restaurantes. Casi
 * todos son de Colombia; los demás son domiciliarios de países vecinos. Los
 * números se guardan como los manda WhatsApp: el indicativo seguido del número,
 * solo dígitos ("584121234567").
 */
export const PHONE_COUNTRIES = [
  { code: "57", flag: "🇨🇴", name: "Colombia", example: "3001234567" },
  { code: "58", flag: "🇻🇪", name: "Venezuela", example: "4121234567" },
  { code: "593", flag: "🇪🇨", name: "Ecuador", example: "991234567" },
  { code: "51", flag: "🇵🇪", name: "Perú", example: "912345678" },
  { code: "507", flag: "🇵🇦", name: "Panamá", example: "61234567" },
] as const;

export type PhoneCountryCode = (typeof PHONE_COUNTRIES)[number]["code"];

export const DEFAULT_COUNTRY: PhoneCountryCode = "57";

/** El país de un número guardado. Sin indicativo reconocible (10 dígitos o un
 *  número de antes), Colombia. */
export function splitPhone(phone: string | null | undefined): { code: PhoneCountryCode; local: string } {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length <= 10) return { code: DEFAULT_COUNTRY, local: digits };
  // Los de tres dígitos primero: "593…" no es "59" ni nada más corto.
  const country = [...PHONE_COUNTRIES].sort((a, b) => b.code.length - a.code.length).find((c) => digits.startsWith(c.code));
  return country ? { code: country.code, local: digits.slice(country.code.length) } : { code: DEFAULT_COUNTRY, local: digits };
}

/** Indicativo + número, solo dígitos. El 0 de marcación nacional sobra con
 *  indicativo ("0991234567" en Ecuador es "593991234567"). Si escribieron el
 *  número completo con "+", manda lo que escribieron. */
export function joinPhone(code: PhoneCountryCode, local: string): string {
  if (local.trim().startsWith("+")) return local.replace(/\D/g, "");
  const digits = local.replace(/\D/g, "").replace(/^0+/, "");
  if (!digits) return "";
  return digits.startsWith(code) && digits.length > 10 ? digits : `${code}${digits}`;
}

/** Si el número está completo: un celular de Colombia tiene 10 dígitos; los
 *  de los vecinos, de 8 a 10 sin el indicativo. */
export function isCompletePhone(code: PhoneCountryCode, local: string): boolean {
  const digits = local.trim().startsWith("+") ? splitPhone(local).local : local.replace(/\D/g, "").replace(/^0+/, "");
  if (code === "57") return digits.length === 10 || (digits.length === 12 && digits.startsWith("57"));
  return digits.length >= 8 && digits.length <= 10;
}
