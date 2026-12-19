/**
 * Dice que ya está lista, sin minutos ni hora: «ya está listo», «Esta listo»,
 * «listo ya», «ya sale», «pueden venir». Solo en una línea sin cifras: «ya está
 * listo en 10» lo lee el modelo. «Listo» solo es un «ok», no el tiempo; «Ya
 * está» sola en la línea sí es el tiempo (16/12: respondía a «¿en cuánto tiempo?»).
 */
export function saysReadyNow(text: string): boolean {
  const t = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  return t
    .split("\n")
    // El código de un pedido («K-16», «j 29») no es un tiempo: «K-16 listo para recoger» dice que está listo.
    .map((line) => line.replace(/(?<![a-z0-9])[a-z]\s?-?\s?\d{1,3}(?![a-z0-9])/g, " "))
    .some((line) => /^\s*ya\s+esta[\s.!👍🙏]*$/u.test(line) || (!/\d/.test(line) && READY_NOW.test(line)));
}

const READY_NOW =
  /(?<![a-z])(?:(?:ya\s+)?esta\s+list[oa]+s?|list[oa]+s?\s+ya|ya\s+(?:sale|salio|list[oa]+s?)|(?:ya\s+)?pueden?\s+(?:venir|pasar|recoger)(?:\s+ya)?|(?:pasar|recoger|venir)\s+ya|list[oa]+s?\s+para\s+(?:recoger|que\s+(?:lo\s+)?(?:recojan|pasen|vengan)|pasar)|(?:pedido|domicilio|domi)\s+list[oa]+s?)(?![a-z])/;
