/** Un aviso de la pestaña «Avisos» de la app del domiciliario (`AppHome.notices`). */
export type NoticeLike = { id: number };

/**
 * Los avisos que acaban de llegar. La primera carga (`knownMax` nulo) solo
 * aprende lo que ya hay: abrir la app con avisos de antes no hace sonar nada.
 * El más nuevo va primero, como los trae el servidor.
 */
export function freshNotices<T extends NoticeLike>(knownMax: number | null, notices: readonly T[]): T[] {
  if (knownMax === null) return [];
  return notices.filter((n) => n.id > knownMax);
}

/** El número más alto entre los avisos; 0 si no hay. */
export function maxNoticeId(notices: readonly NoticeLike[]): number {
  return notices.reduce((max, n) => Math.max(max, n.id), 0);
}

/** Cuántos avisos no ha abierto: los más nuevos que el último que vio. */
export function unreadCount(notices: readonly NoticeLike[], seenId: number): number {
  return notices.filter((n) => n.id > seenId).length;
}
