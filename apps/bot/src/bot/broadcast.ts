import { db, listRestaurants, normalizePhone, schema } from "@dispatch/shared/db";

import { conversationForOutbound } from "@/db/queries/conversation";
import { say } from "@/bot/messaging";

/** WhatsApp solo entrega texto libre dentro de las 24 horas del último mensaje del restaurante (con margen). */
const WINDOW_MS = (23 * 60 + 55) * 60_000;
const BATCH = 5;

export type BroadcastResult = {
  /** A quiénes les llegó. */
  sent: string[];
  /** A quiénes se les intentó y WhatsApp lo rechazó. */
  failed: string[];
  /** Sin la ventana de 24 horas abierta (o sin teléfono): no se les intenta; la central les avisa por otro medio. */
  outside: { name: string; phone: string | null }[];
};

/**
 * Un mismo aviso a todos los restaurantes activos (el botón de las fechas
 * especiales, antes `deploy/enviar-aviso.sh`). Sale como un mensaje más del bot:
 * queda en el hilo del restaurante y no interviene su chat. Solo a quien
 * escribió en las últimas 24 horas; a los demás no se les intenta.
 */
export async function broadcastToRestaurants(text: string, now = new Date()): Promise<BroadcastResult> {
  const [restaurants, conversations] = await Promise.all([listRestaurants(), db.select().from(schema.conversations)]);
  const byPhone = new Map(conversations.map((c) => [normalizePhone(c.phone).slice(-10), c] as const));

  const result: BroadcastResult = { sent: [], failed: [], outside: [] };
  const reachable: { name: string; phone: string }[] = [];
  for (const r of restaurants.filter((x) => x.active)) {
    const conversation = r.phone ? byPhone.get(normalizePhone(r.phone).slice(-10)) : undefined;
    const open = conversation?.lastInboundAt && now.getTime() - conversation.lastInboundAt.getTime() < WINDOW_MS;
    if (r.phone && conversation && open) reachable.push({ name: r.name, phone: conversation.phone });
    else result.outside.push({ name: r.name, phone: r.phone ?? null });
  }

  for (let i = 0; i < reachable.length; i += BATCH) {
    await Promise.all(
      reachable.slice(i, i + BATCH).map(async ({ name, phone }) => {
        const conversation = await conversationForOutbound(phone);
        const sent = await say(conversation.id, phone, text);
        (sent.ok ? result.sent : result.failed).push(name);
      }),
    );
  }
  return result;
}
