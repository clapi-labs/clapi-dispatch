import { redirect } from "next/navigation";

import { EnterWithLink } from "@/components/courier-app/EnterWithLink";
import { LoginForm } from "@/components/courier-app/LoginForm";

export const dynamic = "force-dynamic";

/** El enlace que el bot le manda por WhatsApp al domiciliario (docs/APP-MOTORIZADOS.md). */
export default async function EnterPage({ searchParams }: { searchParams: Promise<{ t?: string | string[] }> }) {
  const raw = (await searchParams).t;
  const token = typeof raw === "string" ? raw : "";
  if (!token) redirect("/m/login");
  return <EnterWithLink token={token} />;
}
