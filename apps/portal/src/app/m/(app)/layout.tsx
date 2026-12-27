import { redirect } from "next/navigation";

import { CourierProvider } from "@/components/courier-app/CourierProvider";
import { IncomingNotice } from "@/components/courier-app/IncomingNotice";
import { IncomingOrder } from "@/components/courier-app/IncomingOrder";
import { NoticesSheet } from "@/components/courier-app/NoticesSheet";
import { PushBanner } from "@/components/courier-app/PushBanner";
import { TabBar } from "@/components/courier-app/TabBar";
import { currentCourier } from "@/lib/courier-auth";

/**
 * Todo lo de la app del domiciliario menos el login: sin sesión válida no se
 * pinta nada (esta carpeta no pasa por proxy.ts). Una sola barra de pestañas y
 * un solo sondeo de sus pedidos para las tres pantallas.
 */
export default async function CourierTabsLayout({ children }: { children: React.ReactNode }) {
  if ((await currentCourier()) === null) redirect("/m/login");
  return (
    <CourierProvider>
      <div className="mx-auto flex h-full max-w-md flex-col">
        <IncomingOrder />
        <IncomingNotice />
        <NoticesSheet />
        <PushBanner />
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">{children}</main>
        <TabBar />
      </div>
    </CourierProvider>
  );
}
