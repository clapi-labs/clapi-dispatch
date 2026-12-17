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
    .some((line) => /^\s*ya\s+esta[\s.!👍🙏]*$/u.test(line) || (!/\d/.test(line) && /(?<![a-z])(?:(?:ya\s+)?esta\s+list[oa]+s?|list[oa]+s?\s+ya|ya\s+(?:sale|salio|list[oa]+s?)|pueden\s+(?:venir|pasar|recoger))(?![a-z])/.test(line)));
}
