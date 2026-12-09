import type { Distribution } from "../domain/usage-stats";
import { usageHistory } from "./usage-history";

/**
 * El primer resultado de la medición, con los servicios que ya hay
 * (docs/METRICAS-Y-COSTOS.md, «Primer resultado»). Imprime una tabla lista para
 * pegar en la documentación: solo totales, ningún dato de un pedido. No cambia
 * nada en la base.
 *
 *   npm run costos:historial
 *   # en el servidor: deploy/usage-history.sh
 */

const n1 = (value: number | null) => (value === null ? "—" : value.toLocaleString("es-CO", { maximumFractionDigits: 1 }));

async function main() {
  const history = await usageHistory();
  const row = (label: string, d: Distribution, assumed: string) => `| ${label} | ${n1(d.average)} | ${n1(d.median)} | ${n1(d.p90)} | ${assumed} |`;
  console.log(
    [
      `Servicios pedidos por WhatsApp con mensajes guardados: ${history.services}. Con el comienzo del pedido, que son los que se cuentan: ${history.withStart}.`,
      "",
      "| Por servicio (mínimo reconstruido) | Promedio | Mediana | 90 % más alto | Supuesto |",
      "|---|---|---|---|---|",
      row("Mensajes que envía el bot", history.sentByBot, "10 a 15"),
      row("· al restaurante", history.sentToRestaurant, "—"),
      row("· al domiciliario", history.sentToCourier, "—"),
      row("Mensajes que envía la central", history.sentByCentral, "—"),
      row("Mensajes recibidos", history.received, "—"),
      "",
      `Pedidos con foto: ${history.withPhoto === null ? "—" : `${n1(history.withPhoto * 100)} %`} (supuesto: 30 %).`,
      "Llamadas y tokens de OpenAI, llamadas a Google y cobros de Meta: no se guardaban, no se pueden reconstruir.",
    ].join("\n"),
  );
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error("No se pudo reconstruir:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
