import { redirect } from "next/navigation";

import { isUserAdmin } from "@/lib/admin";

import { CostsView } from "./CostsView";

export const dynamic = "force-dynamic";

/** Solo `PORTAL_ADMIN_EMAILS` (`lib/admin.ts`); los demás vuelven al tablero. */
export default async function CostosPage() {
  if (!(await isUserAdmin())) redirect("/viajes");
  return <CostsView />;
}
