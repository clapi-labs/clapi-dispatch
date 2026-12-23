import type { Metadata, Viewport } from "next";

import { InstallHint } from "@/components/courier-app/InstallHint";
import { BRAND } from "@/lib/brand";

/**
 * La app del domiciliario (docs/APP-MOTORIZADOS.md): otra cara del mismo portal,
 * pensada para el celular en la calle. No lleva el cascarón de la central; su
 * manifiesto tiene el alcance `/m/`, así que se instala aparte.
 */
export const metadata: Metadata = {
  title: `${BRAND.client.name} · Domiciliarios`,
  description: "Tus pedidos, tu ruta y tus finanzas",
  manifest: "/m/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Domiciliarios", statusBarStyle: "black-translucent" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0d0b14",
  // Siempre claro, aunque el celular tenga el modo oscuro (ver globals.css).
  colorScheme: "only light",
};

export default function CourierAppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <InstallHint />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
