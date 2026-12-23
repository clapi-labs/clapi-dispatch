import { redirect } from "next/navigation";

import { LoginForm } from "@/components/courier-app/LoginForm";
import { currentCourier } from "@/lib/courier-auth";

export default async function CourierLoginPage() {
  if ((await currentCourier()) !== null) redirect("/m");
  return <LoginForm />;
}
