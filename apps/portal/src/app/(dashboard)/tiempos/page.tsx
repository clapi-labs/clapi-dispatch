import { redirect } from "next/navigation";

import { isUserAdmin } from "@/lib/admin";

import { TiemposView } from "./TiemposView";

export const dynamic = "force-dynamic";

/** Solo los desarrolladores (las cuentas de `PORTAL_ADMIN_EMAILS`, `isUserAdmin`); los demás vuelven al tablero. */
export default async function TiemposPage() {
  if (!(await isUserAdmin())) redirect("/viajes");
  return <TiemposView />;
}
