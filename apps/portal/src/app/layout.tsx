import type { Metadata, Viewport } from "next";
import { Sora } from "next/font/google";

import { BRAND } from "@/lib/brand";
import "./globals.css";

// La tipografía de la guía de marca. next/font la descarga al compilar y la
// sirve desde el mismo dominio: el navegador no le pide nada a Google.
const sora = Sora({ subsets: ["latin"], display: "swap", variable: "--font-sora" });

export const metadata: Metadata = {
  title: `${BRAND.client.name} · Central de despachos`,
  description: `Viajes en vivo — tecnología ${BRAND.platform.name}`,
  // Instalado en el iPhone desde «Agregar a inicio»: a pantalla completa, con
  // el ícono y el nombre de Clapi. Android los toma de app/manifest.ts.
  appleWebApp: { capable: true, title: "Clapi", statusBarStyle: "black-translucent" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Sin zoom: la plataforma se usa como una app, y así iOS tampoco acerca la pantalla al tocar un campo.
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0d0b14",
  // Siempre claro, aunque el celular tenga el modo oscuro (ver globals.css).
  colorScheme: "only light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={sora.variable} style={{ "--client": BRAND.client.primary } as React.CSSProperties}>
      <body>{children}</body>
    </html>
  );
}
