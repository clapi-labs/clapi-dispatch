import { BRAND } from "@/lib/brand";

/**
 * La app del domiciliario instalable (`/m`): su propio ícono y nombre en la
 * pantalla de inicio, a pantalla completa, y un alcance aparte del tablero de
 * la central (`app/manifest.ts`, scope «/»). Lo pide el celular sin cookie. El
 * manifiesto de `app/` solo puede estar en la raíz, por eso va como ruta.
 */
export function GET() {
  const manifest = {
    id: "/m",
    name: `${BRAND.client.name} · Domiciliarios`,
    short_name: "Domiciliarios",
    description: `Pedidos, ruta y finanzas de los domiciliarios de ${BRAND.client.name}`,
    lang: "es-CO",
    start_url: "/m",
    scope: "/m/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f7f7f7",
    theme_color: "#532ce1",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=3600" } });
}
